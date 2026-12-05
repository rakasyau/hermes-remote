import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { loadOrCreateBridgeState, revokeRelayHost, startBridge } from '../../../../scripts/lan-bridge.mts';
import { connectRemote, PROTOCOL, TICKET_PREFIX } from '../connect.ts';
import { deriveRelayKeys, E2EESession } from '../e2ee.ts';
import { DEFAULT_RELAY_URL } from '../relayClient.ts';

function withIsolatedHermesEnv<T>(tmpDir: string, fn: () => Promise<T> | T): Promise<T> {
  const oldHome = process.env.HERMES_HOME;
  const oldRelay = process.env.HERMES_RELAY_URL;
  const oldDefaultRelay = process.env.HERMES_DEFAULT_RELAY_URL;
  process.env.HERMES_HOME = tmpDir;
  delete process.env.HERMES_RELAY_URL;
  delete process.env.HERMES_DEFAULT_RELAY_URL;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (oldHome === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = oldHome;
      if (oldRelay === undefined) delete process.env.HERMES_RELAY_URL;
      else process.env.HERMES_RELAY_URL = oldRelay;
      if (oldDefaultRelay === undefined) delete process.env.HERMES_DEFAULT_RELAY_URL;
      else process.env.HERMES_DEFAULT_RELAY_URL = oldDefaultRelay;
    });
}

function cleanupTmpDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY') throw err;
  }
}

function legacyHermesBin(tmpDir: string, wsPort: number): string {
  const mockScript = path.join(tmpDir, 'mock-hermes.mjs');
  fs.writeFileSync(
    mockScript,
    [
      'const args = process.argv.slice(2);',
      'if (args[0] === "gateway" && args[1] === "tickets") {',
      '  process.stderr.write("hermes gateway: \'tickets\' is not a `hermes gateway` command.\\n");',
      '  process.exit(2);',
      '}',
      'if (args[0] === "gateway" && args[1] === "attach") {',
      `  const wsUrl = "ws://127.0.0.1:${wsPort}/api/ws";`,
      `  const ticket = "legacy_attach_ticket_43_chars_0123456789abc";`,
      '  process.stdout.write(JSON.stringify({',
      '    state: "ready",',
      '    url: wsUrl,',
      '    protocol: "hermes-gateway-v1",',
      '    protocols: ["hermes-gateway-v1", "hermes-gateway-ticket." + ticket],',
      '    ticket,',
      '  }) + "\\n");',
      '  process.exit(0);',
      '}',
      'process.exit(1);',
    ].join('\n'),
    'utf8',
  );

  let mockBin = path.join(tmpDir, 'mock-hermes');
  if (process.platform === 'win32') {
    mockBin = path.join(tmpDir, 'mock-hermes.cmd');
    fs.writeFileSync(
      mockBin,
      `@echo off\r\n"${process.execPath}" "${mockScript}" %*\r\n`,
      'utf8',
    );
  } else {
    fs.writeFileSync(
      mockBin,
      `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  return mockBin;
}

test('bridge supports legacy attach and tears down both direct sockets on a missed pong', { timeout: 15000 }, async (t) => {
  const seenProtocols: string[][] = [];
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
  });

  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const wsPort = (wss.address() as { port: number }).port;

  wss.on('connection', (socket, req) => {
    const rawProto = String(req.headers['sec-websocket-protocol'] || '');
    seenProtocols.push(rawProto.split(',').map((s) => s.trim()).filter(Boolean));
    socket.on('message', (data) => {
      try {
        const frame = JSON.parse(String(data));
        if (frame?.id !== undefined) {
          socket.send(JSON.stringify({
            jsonrpc: '2.0',
            id: frame.id,
            result: { ok: true, mode: 'legacy-attach-fallback' },
          }));
        }
      } catch {
        // ignore non-json test frames
      }
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-compat-test-'));
  try {
    await withIsolatedHermesEnv(tmpDir, async () => {
      const mockBin = legacyHermesBin(tmpDir, wsPort);
      const TOKEN = 'compat-bridge-secret-token';
      const bridge = await startBridge({ host: '127.0.0.1', port: 0, token: TOKEN, hermesBin: mockBin, clearRelayUrl: true });
      const baseUrl = `http://127.0.0.1:${bridge.port}`;

      try {
        const t0 = Date.now();
        const healthRes = await fetch(`${baseUrl}/health`);
        const elapsedMs = Date.now() - t0;
        assert.equal(healthRes.status, 200);
        assert.ok(elapsedMs < 2000, `/health should respond fast, took ${elapsedMs}ms`);
        let health = await healthRes.json() as {
          ok?: boolean;
          service?: string;
          hermesActive?: boolean;
          hermesChecking?: boolean;
        };
        assert.equal(health.ok, true);
        assert.equal(health.service, 'hermes-remote-bridge');
        const waitDeadline = Date.now() + 3000;
        while (health.hermesChecking && Date.now() < waitDeadline) {
          await new Promise((r) => setTimeout(r, 50));
          const poll = await fetch(`${baseUrl}/health`);
          health = await poll.json() as typeof health;
        }
        assert.equal(health.hermesActive, true);

    const rpc = await connectRemote(baseUrl, 'bearer', TOKEN, 10000);
    try {
      const reply = await rpc.request('runtime.describe', {}) as { ok?: boolean; mode?: string };
      assert.deepEqual(reply, { ok: true, mode: 'legacy-attach-fallback' });
      assert.ok(seenProtocols.length >= 1);
      assert.ok(seenProtocols[0].includes(`${TICKET_PREFIX}legacy_attach_ticket_43_chars_0123456789abc`));
    } finally {
      rpc.close();
    }

    const ticketResponse = await fetch(baseUrl + '/api/auth/ws-ticket', {
      method: 'POST', headers: { authorization: 'Bearer ' + TOKEN },
    });
    const { ticket } = await ticketResponse.json() as { ticket: string };
    t.mock.timers.enable({ apis: ['setInterval'] });
    const upstreamConnection = once(wss, 'connection');
    const client = new WebSocket(baseUrl.replace(/^http/, 'ws') + '/api/ws',
      [PROTOCOL, TICKET_PREFIX + ticket], { autoPong: false });
    const clientOpen = once(client, 'open');
    const [upstream] = await upstreamConnection as [WebSocket];
    await clientOpen;

    const pings = Promise.all([once(client, 'ping'), once(upstream, 'ping')]);
    t.mock.timers.tick(20_000);
    await pings;
    const closed = Promise.all([once(client, 'close'), once(upstream, 'close')]);
    t.mock.timers.tick(20_000);
    assert.deepEqual((await closed).map(([code]) => code), [1006, 1006]);
  } finally {
    await bridge.close();
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
    });
  } finally {
    cleanupTmpDir(tmpDir);
  }
});

test('/pair-local only serves loopback Host values and rejects all forwarding headers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-pair-local-'));
  try {
    await withIsolatedHermesEnv(tmpDir, async () => {
  const bridge = await startBridge({
    host: '127.0.0.1', port: 0, token: 'pair-local-test-token', hermesBin: 'missing-hermes-bin', clearRelayUrl: true,
  });
  const request = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: bridge.port, path: '/pair-local', headers, setHost: false,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
  try {
    const endpoints = await fetch(`http://127.0.0.1:${bridge.port}/api/auth/endpoints`, {
      headers: { authorization: 'Bearer pair-local-test-token' },
    });
    assert.equal(endpoints.status, 200);
    assert.equal((await endpoints.json()).relayUrl, null);
    for (const host of ['127.0.0.1:' + bridge.port, 'localhost', '[::1]:8765']) {
      assert.equal(await request({ host }), 200, host);
    }
    for (const host of ['example.com', 'localhost.example.com', '127.0.0.2', '127.0.0.1@evil.test', '127.0.0.1:99999']) {
      assert.equal(await request({ host }), 403, host);
    }
    assert.equal(await request({}), 403, 'Missing Host');
    for (const header of ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip']) {
      assert.equal(await request({ host: 'localhost', [header]: '' }), 403, header);
    }
  } finally {
    await bridge.close();
  }
    });
  } finally {
    cleanupTmpDir(tmpDir);
  }
});

test('relay defaults, overrides, credential rotation and opt-out persist as expected', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-relay-state-'));
  try {
    await withIsolatedHermesEnv(tmpDir, () => {
      const stateFile = path.join(tmpDir, 'remote-bridge.json');
      const seedState = () => fs.writeFileSync(stateFile, JSON.stringify({
        hostId: 'relay-test-host', token: 'relay-test-state-token', pairSecret: 'ABCDEFGH',
      }));
      seedState();
      assert.equal(loadOrCreateBridgeState().relayUrl, DEFAULT_RELAY_URL ? new URL(DEFAULT_RELAY_URL).origin : undefined);

      seedState();
      process.env.HERMES_DEFAULT_RELAY_URL = ' https://default.example.com/ ';
      assert.equal(loadOrCreateBridgeState().relayUrl, 'https://default.example.com');

      seedState();
      process.env.HERMES_RELAY_URL = 'https://relay.example.com/';
      const first = loadOrCreateBridgeState();
      assert.equal(first.relayUrl, 'https://relay.example.com');
      assert.match(first.relayHostSecret || '', /^[a-f0-9]{64}$/);
      process.env.HERMES_RELAY_URL = 'https://changed.example.com';
      assert.deepEqual(loadOrCreateBridgeState(), first);
      const rotated = loadOrCreateBridgeState({ newToken: true });
      assert.notEqual(rotated.relayHostSecret, first.relayHostSecret);
      assert.notEqual(rotated.token, first.token);
      assert.notEqual(rotated.hostId, first.hostId);

      loadOrCreateBridgeState({ clearRelayUrl: true });
      const disabled = loadOrCreateBridgeState();
      assert.equal(disabled.relayDisabled, true);
      assert.equal(disabled.relayUrl, undefined);
      const overridden = loadOrCreateBridgeState({ relayUrl: 'ws://127.0.0.1:12345/' });
      assert.equal(overridden.relayUrl, 'ws://127.0.0.1:12345');
      assert.equal(overridden.relayDisabled, undefined);
      assert.deepEqual(loadOrCreateBridgeState(), overridden);
    });
  } finally {
    cleanupTmpDir(tmpDir);
  }
});

test('endpoint sync returns during a Tailscale probe and picks up Tailscale after startup', { timeout: 5000 }, async (t) => {
  type ProbeCallback = (error: Error | null, stdout: string) => void;
  const probes: { args: string[]; callback: ProbeCallback }[] = [];
  const originalExecFile = childProcess.execFile;
  const mock = t.mock.method(childProcess, 'execFile', (...args: unknown[]) => {
    if (typeof args[0] === 'string' && /^tailscale(\.exe)?$/i.test(path.basename(args[0]))) {
      probes.push({ args: args[1] as string[], callback: args[3] as ProbeCallback });
      return;
    }
    return Reflect.apply(originalExecFile, childProcess, args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-tailscale-'));
  const token = 'tailscale-test-token';
  try {
    await withIsolatedHermesEnv(tmpDir, async () => {
      const bridge = await startBridge({ port: 0, token, hermesBin: 'missing-hermes-bin', clearRelayUrl: true });
      const getEndpoints = async () => {
        const res = await fetch(`http://127.0.0.1:${bridge.port}/api/auth/endpoints`, {
          headers: { authorization: 'Bearer ' + token },
        });
        assert.equal(res.status, 200);
        return (await res.json()).urls as string[];
      };
      try {
        const magicDns = `http://example.ts.net:${bridge.port}`;
        assert.deepEqual(probes.map((probe) => probe.args), [['status', '--json']]);
        assert.ok(!(await getEndpoints()).includes(magicDns));
        assert.ok(!(await getEndpoints()).includes(magicDns));
        assert.equal(probes.length, 1);
        const self = { DNSName: 'example.ts.net.' };
        probes[0].callback(null, JSON.stringify({ BackendState: 'Stopped', Self: self }));
        await new Promise(setImmediate);

        t.mock.timers.tick(5000);
        assert.deepEqual(probes[1].args, ['status', '--json']);
        probes[1].callback(null, JSON.stringify({ BackendState: 'Running', Self: self }));
        await new Promise(setImmediate);
        assert.deepEqual(probes[2].args, ['funnel', 'status', '--json']);
        probes[2].callback(new Error('Funnel is unavailable'), '');
        await new Promise(setImmediate);
        assert.deepEqual(probes[3].args, ['serve', 'status', '--json']);
        probes[3].callback(null, `http://127.0.0.1:${bridge.port}`);
        await new Promise(setImmediate);

        const urls = await getEndpoints();
        assert.ok(urls.includes(magicDns));
        assert.ok(urls.includes('https://example.ts.net'));
        assert.equal(probes.length, 4);
      } finally {
        await bridge.close();
      }
    });
  } finally {
    cleanupTmpDir(tmpDir);
  }
});

test('outbound relay authenticates and tunnels E2EE RPC and bridge HTTP', { timeout: 15000 }, async () => {
  const urlFor = (server: WebSocketServer) => 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await Promise.all([once(relay, 'listening'), once(gateway, 'listening')]);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-relay-tunnel-'));
  const token = 'ephemeral-bridge-relay-test-token';
  let bridge: Awaited<ReturnType<typeof startBridge>> | undefined;
  const registration = new Promise<{ socket: WebSocket; url: string; hello: any }>((resolve) => {
    relay.once('connection', (socket, req) => {
      socket.once('message', (data) => {
        resolve({ socket, url: req.url || '', hello: JSON.parse(String(data)) });
      });
    });
  });
  const closeServer = (server: WebSocketServer) => {
    for (const socket of server.clients) socket.terminate();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  };
  try {
    await withIsolatedHermesEnv(tmpDir, async () => {
    const gatewayPort = (gateway.address() as { port: number }).port;
    bridge = await startBridge({
      host: '127.0.0.1', port: 0, token, hermesBin: legacyHermesBin(tmpDir, gatewayPort), relayUrl: urlFor(relay),
    });
    const { socket, url, hello } = await registration;
    const hostId = bridge.hostId;
    assert.equal(url, '/relay/host?hostId=' + hostId);
    assert.equal(socket.protocol, 'hermes-relay-v1');
    assert.equal(hello.t, 'host_hello');
    assert.equal(hello.hostId, hostId);
    assert.match(hello.hostSecret, /^[a-f0-9]{64}$/);
    assert.equal(hello.clientAuthHash, deriveRelayKeys(token, hostId).clientAuthHash);
    assert.equal(Object.hasOwn(hello, 'token'), false);
    assert.equal(bridge.relayConnected, false);
    assert.equal(new URL(bridge.pairLinks[0]).searchParams.get('relay'), urlFor(relay));

    const sendOuter = (value: unknown) => socket.send(JSON.stringify(value));
    const client = new E2EESession({ hostId, token, direction: 'c2h' });
    const receive = async () => {
      const [data] = await once(socket, 'message');
      const envelope = JSON.parse(String(data));
      assert.equal(envelope.t, 'e2ee');
      assert.equal(envelope.c, 'phone');
      return client.openJson<Record<string, any>>(envelope);
    };
    const send = (frame: unknown) => sendOuter({ t: 'e2ee', c: 'phone', ...client.sealJson(frame) });
    const exchange = (frame: unknown) => {
      const response = receive();
      send(frame);
      return response;
    };
    sendOuter({ t: 'host_ready', hostId });
    sendOuter({ t: 'client_open', c: 'phone' });
    assert.deepEqual(await exchange({ ch: 'ping', ts: 42 }), { ch: 'pong', ts: 42 });
    assert.equal(bridge.relayConnected, true);

    const directBase = 'http://127.0.0.1:' + bridge.port;
    const health = await (await fetch(directBase + '/health')).json() as Record<string, unknown>;
    assert.equal(health.relayConnected, true);
    assert.equal(health.relayUrl, urlFor(relay));
    const requestHttp = (id: string, method: string, path: string, headers?: Record<string, string>, body?: unknown) =>
      exchange({ ch: 'http', id, method, path, headers, bodyBase64: body && Buffer.from(JSON.stringify(body)).toString('base64') });
    assert.equal((await requestHttp('pair', 'GET', '/pair-local', { host: '127.0.0.1' })).status, 404);
    assert.equal((await requestHttp('unauthorized', 'GET', '/api/auth/endpoints')).status, 401);
    const auth = { Authorization: 'Bearer ' + token };
    const endpoints = await requestHttp('endpoints', 'GET', '/api/auth/endpoints', auth);
    assert.equal(endpoints.status, 200);
    assert.equal(endpoints.id, 'endpoints');
    assert.equal(endpoints.headers['content-type'], 'application/json');
    const endpointsJson = JSON.parse(Buffer.from(endpoints.bodyBase64, 'base64').toString());
    assert.equal(endpointsJson.relayUrl, urlFor(relay));
    assert.deepEqual(endpointsJson, await (await fetch(directBase + '/api/auth/endpoints', { headers: auth })).json());
    assert.equal((await requestHttp('traversal', 'POST', '/api/host/mkdir', auth, { parent: tmpDir, name: '../escape' })).status, 400);
    assert.equal((await requestHttp('bad-upload', 'POST', '/api/host/upload', auth, { name: '..' })).status, 400);
    assert.equal((await requestHttp('mkdir', 'POST', '/api/host/mkdir', auth, { parent: tmpDir, name: 'phone' })).status, 200);
    const dirs = await requestHttp('dirs', 'GET', '/api/host/dirs?path=' + encodeURIComponent(tmpDir), auth);
    assert.deepEqual(JSON.parse(Buffer.from(dirs.bodyBase64, 'base64').toString()).entries.map((e: { name: string }) => e.name), ['phone']);
    const image = Buffer.from([0, 255, 82, 69, 76, 65, 89]);
    const imagePath = path.join(tmpDir, 'test.png');
    fs.writeFileSync(imagePath, image);
    const imageRoute = '/api/host/file?path=' + encodeURIComponent(imagePath);
    const file = await requestHttp('image', 'GET', imageRoute, auth);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/png');
    assert.deepEqual(Buffer.from(file.bodyBase64, 'base64'), image);
    const head = await requestHttp('head', 'HEAD', imageRoute, auth);
    assert.equal(head.headers['content-length'], String(image.length));
    assert.equal(head.bodyBase64, '');
    fs.truncateSync(imagePath, 14 * 1024 * 1024);
    assert.equal((await requestHttp('large-image', 'GET', imageRoute, auth)).status, 413);

    const denied = await exchange({ ch: 'rpc', op: 'open', token: 'bad-token' });
    assert.equal(denied.op, 'error');
    assert.equal(denied.status, 401);
    assert.deepEqual(await exchange({ ch: 'rpc', op: 'frame', data: 'stale frame' }),
      { ch: 'rpc', op: 'closed', code: 1006, reason: 'RPC session is not open' });
    const upstream = once(gateway, 'connection');
    assert.deepEqual(await exchange({ ch: 'rpc', op: 'open', token }), { ch: 'rpc', op: 'opened' });
    const [gatewaySocket, upgrade] = await upstream as [WebSocket, http.IncomingMessage];
    assert.equal(gatewaySocket.protocol, PROTOCOL);
    assert.match(String(upgrade.headers['sec-websocket-protocol']), /hermes-gateway-ticket\.legacy_attach_ticket_/);
    gatewaySocket.on('message', (data) => gatewaySocket.send(String(data).toUpperCase()));
    assert.deepEqual(await exchange({ ch: 'rpc', op: 'frame', data: 'test frame' }),
      { ch: 'rpc', op: 'frame', data: 'TEST FRAME' });

    const closed = receive();
    gatewaySocket.close(4001, 'gateway restarted');
    assert.deepEqual(await closed, { ch: 'rpc', op: 'closed', code: 4001, reason: 'gateway restarted' });
    const replacement = once(gateway, 'connection');
    assert.equal((await exchange({ ch: 'rpc', op: 'open', token })).op, 'opened');
    const [reopened] = await replacement as [WebSocket];
    const upstreamClosed = once(reopened, 'close');
    sendOuter({ t: 'client_closed', c: 'phone' });
    await upstreamClosed;

    await bridge.close();
    relay.once('connection', (revokeSocket) => {
      revokeSocket.once('message', (data) => {
        assert.deepEqual(JSON.parse(String(data)), hello);
        revokeSocket.send(JSON.stringify({ t: 'host_ready', hostId }));
        revokeSocket.once('message', (request) => {
          assert.deepEqual(JSON.parse(String(request)), { t: 'host_revoke' });
          revokeSocket.close(1000, 'Host unpaired');
        });
      });
    });
    assert.equal(await revokeRelayHost({ hostId, token, pairSecret: bridge.pairSecret, relayUrl: urlFor(relay), relayHostSecret: hello.hostSecret }), true);
    bridge = undefined;
    });
  } finally {
    await bridge?.close();
    await Promise.all([closeServer(relay), closeServer(gateway)]);
    cleanupTmpDir(tmpDir);
  }
});
