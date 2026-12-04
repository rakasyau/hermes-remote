import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { WebSocketServer } from 'ws';
import { deriveRelayKeys, E2EESession } from '../e2ee.ts';
import { RELAY_PROTOCOL } from '../relayClient.ts';

export const relayTestHost = 'host-test-42';
export const relayTestToken = 'paired-bearer-secret';

export async function startMockRelay(t: TestContext, { rejectCode }: { rejectCode?: number } = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const client of server.clients) client.terminate();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const relayUrl = `http://127.0.0.1:${address.port}`;
  const wire: string[] = [];
  const httpPaths: string[] = [];
  let connects = 0;
  let closedRpc = 0;

  server.on('connection', (peer, request) => {
    connects += 1;
    assert.equal(request.url, `/relay/client?hostId=${encodeURIComponent(relayTestHost)}`);
    assert.equal(peer.protocol, RELAY_PROTOCOL);
    const host = new E2EESession({ hostId: relayTestHost, token: relayTestToken, direction: 'h2c' });
    const send = (inner: unknown) => peer.send(JSON.stringify({ t: 'e2ee', ...host.sealJson(inner) }));
    peer.on('message', (message) => {
      const raw = String(message);
      wire.push(raw);
      if (raw === 'ping') return peer.send('pong');
      const outer = JSON.parse(raw);
      if (outer.t === 'client_hello') {
        assert.deepEqual(outer, {
          t: 'client_hello',
          hostId: relayTestHost,
          authToken: deriveRelayKeys(relayTestToken, relayTestHost).relayAuthToken,
        });
        if (rejectCode) return peer.close(rejectCode, 'Rejected');
        peer.send(JSON.stringify({ t: 'relay_ready', hostId: relayTestHost, connId: 'connection-1', hostOnline: true }));
        return;
      }
      assert.equal(outer.t, 'e2ee');
      const inner = host.openJson<any>(outer);
      if (inner.ch === 'ping') {
        send({ ch: 'pong', ts: inner.ts });
      } else if (inner.ch === 'rpc' && inner.op === 'open') {
        assert.equal(inner.token, relayTestToken);
        send({ ch: 'rpc', op: 'opened' });
        send({ ch: 'rpc', op: 'frame', data: JSON.stringify({
          method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: true, replay_epoch: 'host-epoch' } },
        }) });
      } else if (inner.ch === 'rpc' && inner.op === 'frame') {
        const rpc = JSON.parse(inner.data);
        send({ ch: 'rpc', op: 'frame', data: JSON.stringify({ id: rpc.id, result: { method: rpc.method } }) });
      } else if (inner.ch === 'rpc' && inner.op === 'close') {
        closedRpc += 1;
        send({ ch: 'rpc', op: 'closed', code: 1000 });
      } else if (inner.ch === 'http') {
        httpPaths.push(inner.path);
        if (inner.path === '/hang') return;
        const isImage = inner.path.startsWith('/api/host/file?');
        if (isImage) assert.equal(inner.headers?.Authorization, `Bearer ${relayTestToken}`);
        const body = isImage ? 'aW1hZ2U=' : Buffer.from(JSON.stringify(inner.path === '/api/auth/endpoints'
          ? { urls: ['http://192.168.1.88:8765'] }
          : { path: inner.path, bodyBase64: inner.bodyBase64 })).toString('base64');
        send({
          ch: 'http_res', id: inner.id, status: 200,
          headers: { 'content-type': isImage ? 'image/png' : 'application/json' },
          bodyBase64: body,
        });
      }
    });
  });

  return {
    relayUrl,
    wire,
    httpPaths,
    connections: () => connects,
    rpcCloses: () => closedRpc,
    hostOnline(online: boolean) {
      for (const peer of server.clients) {
        peer.send(JSON.stringify({ t: online ? 'host_online' : 'host_offline', hostId: relayTestHost }));
      }
    },
  };
}
