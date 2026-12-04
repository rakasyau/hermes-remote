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
  assert.equal(getActiveRelayClient('probe'), undefined);
});
