import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { HEALTH, HOST_ID, MAX_FRAME_BYTES, PROTOCOL, RelayRoom, SHA256_HEX, relayRoute } from './relay-core.mjs';

async function openRegistrations(stateFile) {
  let records = new Map();
  let pendingWrite = Promise.resolve();
  if (stateFile) {
    stateFile = resolve(stateFile);
    const existing = await readFile(stateFile, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    const stored = JSON.parse(existing);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid relay state file');
    for (const [id, value] of Object.entries(stored)) {
      if (!HOST_ID.test(id) || typeof value?.hostSecretHash !== 'string' || typeof value.clientAuthHash !== 'string' ||
          !SHA256_HEX.test(value.hostSecretHash) || !SHA256_HEX.test(value.clientAuthHash)) {
        throw new Error('Invalid relay state file');
      }
      records.set(id, { hostSecretHash: value.hostSecretHash.toLowerCase(), clientAuthHash: value.clientAuthHash.toLowerCase() });
    }
    await mkdir(dirname(stateFile), { recursive: true });
  }

  return {
    read: (id) => records.get(id),
    write(id, registration) {
      const operation = pendingWrite.then(async () => {
        const next = stateFile ? new Map(records) : records;
        if (registration) next.set(id, registration);
        else next.delete(id);
        if (stateFile) {
          const temporary = `${stateFile}.${randomBytes(8).toString('hex')}.tmp`;
          try {
            await writeFile(temporary, JSON.stringify(Object.fromEntries(next)), { flag: 'wx', mode: 0o600, flush: true });
            await rename(temporary, stateFile);
          } catch (error) {
            await rm(temporary, { force: true }).catch(() => {});
            throw error;
          }
        }
        records = next;
      });
      pendingWrite = operation.catch(() => {});
      return operation;
    },
  };
}

export async function startRelayServer({
  host = process.env.HOST || '0.0.0.0',
  port = Number(process.env.PORT ?? 8787),
  stateFile = process.env.RELAY_STATE_FILE,
} = {}) {
  const registrations = await openRegistrations(stateFile);
  const rooms = new Map();
  const webSockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
    handleProtocols: (offered) => offered.has(PROTOCOL) ? PROTOCOL : false,
  });
  const alive = new WeakSet();
  const server = createServer((request, response) => {
    const url = requestURL(request);
    if (url?.pathname === '/health' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(HEALTH));
      return;
    }
    const route = url ? relayRoute(url) : { status: 400, message: 'Invalid request' };
    const status = route.status === 200 ? 426 : route.status;
    const headers = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (status === 426) headers.Upgrade = 'websocket';
    response.writeHead(status, headers);
    response.end(route.message ?? 'WebSocket upgrade required');
  });

  server.on('upgrade', (request, socket, head) => {
    const url = requestURL(request);
    const route = url ? relayRoute(url) : { status: 400, message: 'Invalid request' };
    if (route.status !== 200) {
      const reason = route.status === 404 ? 'Not Found' : 'Bad Request';
      socket.once('error', () => socket.destroy());
      socket.end(`HTTP/1.1 ${route.status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }

    webSockets.handleUpgrade(request, socket, head, (ws) => {
      const { hostId, role } = route;
      let room = rooms.get(hostId);
      if (!room) {
        room = new RelayRoom(hostId, {
          read: () => registrations.read(hostId),
          write: (registration) => registrations.write(hostId, registration),
          sha256Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
          timingSafeEqual,
          newConnId: () => `c-${randomBytes(16).toString('hex')}`,
          onError: () => console.error('Relay room operation failed'),
        });
        rooms.set(hostId, room);
      }
      const prune = () => {
        if (room.idle && rooms.get(hostId) === room) rooms.delete(hostId);
      };
      const disconnect = () => {
        room.disconnect(ws);
        prune();
      };
      room.connect(ws, role);
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
      ws.on('message', (data, binary) => {
        void room.message(ws, binary ? null : data.toString('utf8'), data.length).then(prune);
      });
      ws.once('error', disconnect);
      ws.once('close', disconnect);
    });
  });

  server.listen(port, host);
  await once(server, 'listening');
  const heartbeat = setInterval(() => {
    for (const ws of webSockets.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, 25_000);
  heartbeat.unref();

  let closing;
  return {
    server,
    port: server.address().port,
    close() {
      closing ??= (async () => {
        clearInterval(heartbeat);
        for (const ws of webSockets.clients) ws.terminate();
        await Promise.all([
          new Promise((resolveClosed) => server.close(resolveClosed)),
          new Promise((resolveClosed) => webSockets.close(resolveClosed)),
          ...Array.from(rooms.values(), (room) => room.drained),
        ]);
      })();
      return closing;
    },
  };
}

function requestURL(request) {
  try {
    return new URL(request.url, 'http://relay.local');
  } catch {
    return null;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const relay = await startRelayServer();
  const { address, port } = relay.server.address();
  console.log(`Hermes Remote Relay listening on ${address}:${port}`);
  process.once('SIGINT', relay.close);
  process.once('SIGTERM', relay.close);
}
