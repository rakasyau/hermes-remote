import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { buildPairingLink, connectSmartRemote, discoverHostById, mergeGatewayEndpoints, parsePairingLink, probeHost, testPairingConnection } from '../connect.ts';
import { closeRelayClient, getActiveRelayClient, getOrOpenRelayClient } from '../relayClient.ts';
import type { GatewayConfig } from '../types.ts';
import { relayTestHost as hostId, relayTestToken as token, startMockRelay } from './relayMock.ts';

test('discoverHostById locates a running bridge with matching hostId over loopback', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        service: 'hermes-remote-bridge',
        hostId: 'host-reboot-1234',
        name: 'Workstation',
        hermesActive: true,
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const found = await discoverHostById('host-reboot-1234', null, port, 1200);
    assert.deepEqual(found, {
      origin: `http://127.0.0.1:${port}`,
      hermesActive: true,
      name: 'Workstation',
    });

    const missing = await discoverHostById('different-host-id', null, port, 1200);
    assert.equal(missing, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const lan = 'http://192.168.1.88:8765';
const tailnet = 'https://workstation.example.ts.net';
const config: GatewayConfig = {
  kind: 'remote', id: 'gateway', name: 'Workstation', baseUrl: lan, urls: [tailnet], hostId, authMode: 'bearer',
};

test('pairing links round-trip a relay origin and support a relay-only host', () => {
  const relayUrl = 'https://relay.example';
  const link = buildPairingLink({ urls: [lan, tailnet], token, hostId, relayUrl });
  const parsed = parsePairingLink(link);
  assert.equal(parsed?.relayUrl, relayUrl);
  assert.deepEqual(parsed?.urls, [lan, tailnet]);
  assert.equal(parsePairingLink(buildPairingLink({ urls: [lan], token, hostId }))?.relayUrl, undefined);
  const relayOnly = parsePairingLink(buildPairingLink({ urls: [], token, hostId, relayUrl }));
  assert.equal(relayOnly?.url, relayUrl);
  assert.deepEqual(relayOnly?.urls, []);
});

test('endpoint synchronization prunes stale LAN addresses and preserves the active route', () => {
  const relayUrl = 'https://relay.example';
  const current = 'http://192.168.1.45:8765';
  const reported = 'http://192.168.1.101:8765';
  const publicUrl = 'https://public.example';
  const saved = { ...config, urls: [tailnet, publicUrl], relayUrl };
  assert.deepEqual(mergeGatewayEndpoints(saved, current, [reported, relayUrl]), {
    ...saved, baseUrl: current, urls: [current, reported, tailnet, publicUrl],
  });
  assert.ok(mergeGatewayEndpoints(saved, current).urls?.includes(lan));
});

test('endpoint sync normalizes an advertised relay and distinguishes a clear from an older bridge', async (t) => {
  let endpoints: { relayUrl?: string | null; urls?: string[] } = { relayUrl: ' wss://relay.example/relay/client ', urls: [lan] };
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/api/auth/endpoints')) {
      assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`);
      return Response.json({ hostId, ...endpoints });
    }
    return Response.json({ service: 'hermes-remote-bridge', hostId, relayUrl: null });
  });
  const direct = { ...config, urls: [] };
  const sync = async () => (await probeHost(direct, token, 1000)).endpointDetails;
  const added = await sync();
  assert.deepEqual(added, { syncedHostId: hostId, syncedRelayUrl: 'https://relay.example', syncedUrls: [lan] });
  const saved = mergeGatewayEndpoints(direct, lan, added?.syncedUrls, added?.syncedRelayUrl);
  assert.equal(saved.relayUrl, 'https://relay.example');

  endpoints = { urls: [lan] };
  const legacy = await sync();
  assert.equal(legacy?.syncedRelayUrl, undefined);
  assert.equal(mergeGatewayEndpoints(saved, lan, legacy?.syncedUrls, legacy?.syncedRelayUrl).relayUrl, saved.relayUrl);

  endpoints = { relayUrl: 'not a URL', urls: [lan] };
  const invalid = await sync();
  assert.equal(invalid?.syncedRelayUrl, undefined);
  assert.deepEqual(invalid?.syncedUrls, [lan]);

  endpoints = { relayUrl: null };
  const cleared = await sync();
  assert.equal(cleared?.syncedRelayUrl, null);
  const directOnly = mergeGatewayEndpoints(saved, lan, cleared?.syncedUrls, cleared?.syncedRelayUrl);
  assert.equal(Object.hasOwn(directOnly, 'relayUrl'), false);
  assert.equal(directOnly.baseUrl, lan);
  const relayOnly = { ...saved, baseUrl: saved.relayUrl!, urls: [] };
  assert.deepEqual(mergeGatewayEndpoints(relayOnly, undefined, undefined, cleared?.syncedRelayUrl), {
    ...direct, baseUrl: '', urls: [],
  });
});

function hangUntilAbort(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
  });
}

test('probe starts LAN first, verifies the tailnet host, and cancels LAN without waiting for endpoint sync', async (t) => {
  const started: string[] = [];
  let lanSignal: AbortSignal | null | undefined;
  const endpoints = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    started.push(input);
    if (input.startsWith(lan)) {
      lanSignal = init?.signal;
      return hangUntilAbort(lanSignal);
    }
    if (input.endsWith('/api/auth/endpoints')) return endpoints.promise;
    return Response.json({ service: 'hermes-remote-bridge', hostId, hermesActive: true });
  });
  const result = await probeHost(config, token, 1000);
  assert.equal(result.state, 'online');
  assert.equal(result.activeUrl, tailnet);
  assert.equal(result.via, 'tailscale');
  assert.deepEqual(started, [`${lan}/health`, `${tailnet}/health`, `${tailnet}/api/auth/endpoints`]);
  assert.equal(lanSignal?.aborted, true);
  endpoints.resolve(Response.json({ urls: [tailnet, lan] }));
  assert.deepEqual(await result.endpointSync, [tailnet, lan]);
});

test('a wrong host cannot win the connection race or receive a bridge token', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const peer of server.clients) peer.terminate();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const realWebSocket = WebSocket;
  t.mock.method(globalThis, 'WebSocket', function (url: string, protocols: string[]) {
    assert.equal(url, 'wss://workstation.example.ts.net/api/ws');
    return new realWebSocket(`ws://127.0.0.1:${address.port}`, protocols);
  });
  const calls: string[] = [];
  const endpoints = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    calls.push(input);
    if (input === `${lan}/health`) return Response.json({ service: 'hermes-remote-bridge', hostId: 'different-host' });
    if (input.endsWith('/api/auth/endpoints')) return endpoints.promise;
    if (input.endsWith('/api/auth/ws-ticket')) {
      assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${token}`);
      return Response.json({ ticket: 'ticket' });
    }
    return Response.json({ service: 'hermes-remote-bridge', hostId, hermesActive: true });
  });
  const connection = await connectSmartRemote(config, token, 1000);
  t.after(() => connection.socket.close());
  assert.equal(connection.socket.isOpen, true);
  assert.equal(connection.via, 'tailscale');
  assert.deepEqual(calls, [
    `${lan}/health`, `${tailnet}/health`, `${tailnet}/api/auth/ws-ticket`, `${tailnet}/api/auth/endpoints`,
  ]);
  endpoints.resolve(Response.json({ urls: [tailnet] }));
  assert.deepEqual(await connection.endpointSync, [tailnet]);
});

test('dead LAN and blocked tailnet ticket cannot hold up a verified E2EE relay route', async (t) => {
  const relay = await startMockRelay(t);
  const routes = { ...config, relayUrl: relay.relayUrl };
  t.after(() => closeRelayClient(routes.id));
  const signals: AbortSignal[] = [];
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    calls.push(input);
    if (input === `${tailnet}/health`) return Response.json({ service: 'hermes-remote-bridge', hostId });
    if (init?.signal) signals.push(init.signal);
    return hangUntilAbort(init?.signal);
  });
  const result = await connectSmartRemote(routes, token, 1200);
  assert.equal(result.via, 'relay');
  assert.equal(result.activeUrl, relay.relayUrl);
  assert.equal(getActiveRelayClient(routes.id), result.relayClient);
  assert.deepEqual(await result.socket.request('runtime.describe'), { method: 'runtime.describe' });
  assert.deepEqual(calls, [`${lan}/health`, `${tailnet}/health`, `${tailnet}/api/auth/ws-ticket`]);
  assert.ok(signals.length === 2 && signals.every((signal) => signal.aborted));
  assert.deepEqual(await result.endpointSync, [lan]);

  const relayOnly = { ...routes, baseUrl: relay.relayUrl, urls: [] };
  const probe = await probeHost(relayOnly, token, 800);
  assert.equal(probe.via, 'relay');
  assert.equal(relay.connections(), 1);
});

test('the total route budget aborts a network request that never settles', async (t) => {
  let signal: AbortSignal | null | undefined;
  t.mock.method(globalThis, 'fetch', (_: string, init: RequestInit) => {
    signal = init.signal;
    return new Promise(() => {});
  });
  await assert.rejects(connectSmartRemote({ ...config, urls: [] }, token, 30), /timed out/);
  assert.equal(signal?.aborted, true);
});

test('authentication failures take precedence over a refused loopback URL', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (input.startsWith('http://127.0.0.1:')) throw new Error('ECONNREFUSED');
    if (input.endsWith('/health')) return Response.json({ service: 'hermes-remote-bridge', hostId });
    return new Response('Unauthorized', { status: 401 });
  });
  await assert.rejects(connectSmartRemote({ ...config, baseUrl: 'http://127.0.0.1:8765' }, token, 800), /ws-ticket ditolak \(401\)/);
});

test('direct health has its own timeout and leaves room for cold ticket minting and WebSocket upgrade', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const route = { ...config, baseUrl: tailnet, urls: [] };
  let healthy = false;
  const ticketStarted = Promise.withResolvers<void>();
  const upgradeStarted = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/health')) {
      if (!healthy) return hangUntilAbort(init?.signal);
      return Response.json({ service: 'hermes-remote-bridge', hostId });
    }
    if (input.endsWith('/api/auth/endpoints')) return Response.json({ urls: [tailnet] });
    ticketStarted.resolve();
    return new Promise<Response>((resolve) => setTimeout(() => resolve(Response.json({ ticket: 'cold' })), 12_000));
  });
  t.mock.method(globalThis, 'WebSocket', function () {
    const socket = { readyState: 0, onopen: undefined as (() => void) | undefined, close() { this.readyState = 3; } };
    setTimeout(() => {
      socket.readyState = 1;
      socket.onopen?.();
    }, 1000);
    upgradeStarted.resolve();
    return socket;
  });
  const healthCheck = assert.rejects(connectSmartRemote(route, token), /timed out after 4500 ms/);
  t.mock.timers.tick(4500);
  await healthCheck;

  healthy = true;
  const pending = connectSmartRemote(route, token);
  await ticketStarted.promise;
  t.mock.timers.tick(12_000);
  await upgradeStarted.promise;
  t.mock.timers.tick(1000);
  const { socket, endpointSync } = await pending;
  assert.equal(socket.isOpen, true);
  assert.deepEqual(await endpointSync, [tailnet]);
  socket.close();
});

test('RPC reuses an E2EE relay tunnel opened for file requests', async (t) => {
  const server = await startMockRelay(t);
  const routes = { ...config, baseUrl: server.relayUrl, urls: [], relayUrl: server.relayUrl };
  t.after(() => closeRelayClient(routes.id));
  const relay = await getOrOpenRelayClient(routes.id, { relayUrl: server.relayUrl, hostId, token });
  await relay.httpRequest({ method: 'GET', path: '/api/host/dirs' });
  const connection = await connectSmartRemote(routes, token, 1000);
  assert.equal(connection.relayClient, relay);
  assert.equal(server.connections(), 1);
  connection.socket.close();
});

test('testPairingConnection closes its probe socket and relay tunnel cleanly', async (t) => {
  const server = await startMockRelay(t);
  const probe = { ...config, id: 'probe', baseUrl: server.relayUrl, urls: [], relayUrl: server.relayUrl };
  const verified = await testPairingConnection(probe, token, 1000);
  assert.equal(verified.activeUrl, server.relayUrl);
  assert.deepEqual(verified.syncedUrls, [lan]);
  assert.equal(getActiveRelayClient('probe'), undefined);
});

test('direct manual pairing learns the relay address and Host ID from health when endpoints are unavailable', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const peer of server.clients) peer.terminate();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  server.on('connection', (peer) => {
    peer.on('message', (data) => {
      const frame = JSON.parse(String(data));
      assert.equal(frame.method, 'runtime.describe');
      peer.send(JSON.stringify({ id: frame.id, result: {} }));
    });
  });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/health')) {
      return Response.json({ service: 'hermes-remote-bridge', hostId, relayUrl: 'wss://relay.example/relay/client' });
    }
    if (url.endsWith('/api/auth/ws-ticket')) return Response.json({ ticket: 'manual' });
    return new Response(null, { status: 404 });
  });
  const verified = await testPairingConnection({ ...config, baseUrl, urls: [], hostId: undefined }, token, 1000, true);
  assert.equal(verified.activeUrl, baseUrl);
  assert.equal(verified.syncedHostId, hostId);
  assert.equal(verified.syncedRelayUrl, 'https://relay.example');
});
