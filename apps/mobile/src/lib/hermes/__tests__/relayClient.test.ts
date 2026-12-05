import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchRelayImageDataUri, resolveImageSource } from '../media.ts';
import {
  closeRelayClient, getActiveRelayClient, getOrOpenRelayClient, RelayClientConnection,
} from '../relayClient.ts';
import { RpcSocket } from '../rpc.ts';
import { relayTestHost as hostId, relayTestToken as token, startMockRelay } from './relayMock.ts';

test('relay authenticates once and multiplexes encrypted RPC, HTTP, and ping over the shared connection', async (t) => {
  const server = await startMockRelay(t);
  const options = { relayUrl: server.relayUrl, hostId, token };
  t.after(() => closeRelayClient('gateway'));
  const pending = getOrOpenRelayClient('gateway', options);
  assert.equal(pending, getOrOpenRelayClient('gateway', options));
  const relay = await pending;
  assert.equal(relay, getActiveRelayClient('gateway'));
  assert.equal(relay.hostOnline, true);
  assert.equal(relay.connId, 'connection-1');

  const socket = RpcSocket.fromTransport(await relay.openRpcTransport());
  const [result, response] = await Promise.all([
    socket.request('runtime.describe'),
    relay.httpRequest({ method: 'POST', path: '/api/host/upload', bodyBase64: 'dGV4dA==' }),
    relay.pingEndToEnd(),
  ]);
  assert.equal(socket.getReplayEpoch(), 'host-epoch');
  assert.equal(socket.getHeartbeatSupported(), true);
  assert.deepEqual(result, { method: 'runtime.describe' });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString()), {
    path: '/api/host/upload',
    bodyBase64: 'dGV4dA==',
  });
  await assert.rejects(relay.openRpcTransport(), /already in use/);

  const conn = { via: 'relay' as const, gatewayId: 'gateway', hostId, token, relayUrl: server.relayUrl };
  const rawImage = 'D:/my images/result.png';
  assert.equal(resolveImageSource(rawImage, conn)?.relayPath, '/api/host/file?path=D%3A%2Fmy%20images%2Fresult.png');
  assert.equal(await fetchRelayImageDataUri(rawImage, conn), 'data:image/png;base64,aW1hZ2U=');
  assert.equal(await fetchRelayImageDataUri('https://external.example/api/host/file?path=private.png', conn), null);
  assert.equal(server.connections(), 1);
  assert.ok(server.wire.slice(1).every((message) => !message.includes(token) && !message.includes('/api/host/')));

  socket.close();
  await relay.pingEndToEnd();
  assert.equal(server.rpcCloses(), 1);
  assert.equal(relay.isOpen, true);
});

test('host presence changes close virtual RPC and reject outstanding work while keeping the outer socket open', async (t) => {
  const server = await startMockRelay(t);
  const relay = await RelayClientConnection.connect({ relayUrl: server.relayUrl, hostId, token });
  t.after(() => relay.close());
  const socket = RpcSocket.fromTransport(await relay.openRpcTransport());
  const states: boolean[] = [];
  relay.onHostOnline((online) => states.push(online));
  const request = relay.httpRequest({ method: 'GET', path: '/hang' });
  server.hostOnline(false);
  await assert.rejects(request, /offline/);
  assert.equal(socket.isOpen, false);
  assert.equal(relay.isOpen, true);
  assert.equal(relay.hostOnline, false);
  await assert.rejects(relay.pingEndToEnd(), /offline/);
  await new Promise<void>((resolve) => {
    const unsubscribe = relay.onHostOnline((online) => {
      if (online) {
        unsubscribe();
        resolve();
      }
    });
    server.hostOnline(true);
  });
  await relay.pingEndToEnd();
  assert.deepEqual(states, [false, true]);
  const pending = relay.httpRequest({ method: 'GET', path: '/hang' });
  const closed = new Promise<Error>((resolve) => relay.onClose(resolve));
  relay.close();
  await assert.rejects(pending, /closed/);
  assert.match((await closed).message, /closed/);
});

test('a repeated host_online clears old virtual RPC and pending requests so the replacement host can open RPC', async (t) => {
  const server = await startMockRelay(t);
  const relay = await RelayClientConnection.connect({ relayUrl: server.relayUrl, hostId, token });
  t.after(() => relay.close());
  const socket = RpcSocket.fromTransport(await relay.openRpcTransport());
  const pending = relay.httpRequest({ method: 'GET', path: '/hang' });

  server.hostOnline(true);
  await assert.rejects(pending, /Relay host reconnected/);
  assert.equal(socket.isOpen, false);
  assert.equal(relay.hostOnline, true);
  assert.equal(relay.isOpen, true);

  const replacement = RpcSocket.fromTransport(await relay.openRpcTransport());
  assert.deepEqual(await replacement.request('runtime.describe'), { method: 'runtime.describe' });
  assert.equal(server.connections(), 1);
  replacement.close();
});

for (const rejectCode of [4401, 4404]) {
  test(`relay reports close code ${rejectCode} on a rejected hello`, async (t) => {
    const server = await startMockRelay(t, { rejectCode });
    await assert.rejects(
      RelayClientConnection.connect({ relayUrl: server.relayUrl, hostId, token }),
      new RegExp(String(rejectCode)),
    );
  });
}

test('relay keepalive sends a cleartext ping on the outer socket', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const server = await startMockRelay(t);
  const relay = await RelayClientConnection.connect({ relayUrl: server.relayUrl, hostId, token });
  t.after(() => relay.close());
  t.mock.timers.tick(15_000);
  await relay.pingEndToEnd();
  assert.ok(server.wire.includes('ping'));
});
