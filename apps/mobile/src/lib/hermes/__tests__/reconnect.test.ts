import assert from 'node:assert/strict';
import test from 'node:test';
import { createReconnectScheduler, createWifiHostDiscovery, subscribeToNetworkRecovery } from '../reconnect.ts';
import { RpcSocket, type RpcFrame, type RpcTransport } from '../rpc.ts';

function rpcPair() {
  const sent: RpcFrame[] = [];
  let open = true;
  const transport: RpcTransport = {
    isOpen: () => open,
    send: (message) => { sent.push(JSON.parse(message)); },
    close: () => { open = false; transport.onClose?.(); },
  };
  const receive = (frame: RpcFrame) => transport.onMessage?.(JSON.stringify(frame));
  return { socket: RpcSocket.fromTransport(transport), transport, sent, receive };
}

function ready(receive: (frame: RpcFrame) => void) {
  receive({ method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: true, replay_epoch: 'process-a' } } });
}

test('gateway.ready enables gateway.ping every 15s and closes after 45s without evidence of life', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 100 });
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  t.mock.timers.tick(15_000);
  assert.deepEqual(sent, []);

  ready(receive);
  assert.equal(socket.getReplayEpoch(), 'process-a');
  assert.equal(socket.getHeartbeatSupported(), true);
  t.mock.timers.tick(14_999);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  assert.deepEqual(sent[0], { jsonrpc: '2.0', id: 'hb-1', method: 'gateway.ping', params: {} });
  t.mock.timers.tick(15_000);
  assert.equal(sent.length, 2);
  assert.equal(socket.isOpen, true);
  t.mock.timers.tick(15_000);
  assert.equal(socket.isOpen, false);
});

test('one late Doze tick re-probes and a queued reply or event renews liveness', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  ready(receive);

  const advance = (wallMs: number) => {
    now += wallMs;
    t.mock.timers.tick(15_000);
  };
  advance(15_000);
  advance(75_000);
  assert.equal(socket.isOpen, true);
  assert.equal(sent.length, 2);
  receive({ id: sent[1].id, error: { code: -32601, message: 'method not found' } });
  advance(15_000);
  receive({ method: 'event', params: { type: 'message.delta' } });
  advance(15_000);
  advance(15_000);
  assert.equal(socket.isOpen, true);
  advance(15_000);
  assert.equal(socket.isOpen, false);
});

test('first late tick still closes on a subsequent unanswered tick', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  ready(receive);
  for (const ms of [15_000, 75_000]) {
    now += ms;
    t.mock.timers.tick(15_000);
  }
  assert.equal(sent.length, 2);
  assert.equal(socket.isOpen, true);
  now += 75_000;
  t.mock.timers.tick(15_000);
  assert.equal(socket.isOpen, false);
});

test('gateway.ping treats an old gateway -32601 reply as alive', async (t) => {
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  const probing = socket.pingAlive();
  assert.equal(sent[0].method, 'gateway.ping');
  receive({ id: sent[0].id, error: { code: -32601, message: 'method not found' } });
  assert.equal(await probing, true);
  assert.equal(sent.length, 1);
});

test('an older gateway that ignores ping can answer runtime.describe within the probe budget', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  const probing = socket.pingAlive(100);
  t.mock.timers.tick(50);
  await Promise.resolve();
  assert.deepEqual(sent.map((frame) => frame.method), ['gateway.ping', 'runtime.describe']);
  receive({ id: sent[1].id, result: {} });
  assert.equal(await probing, true);
});

test('a busy turn defers one failed probe and forces close after the bounded re-probe', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100 });
  const { socket, sent, receive } = rpcPair();
  t.after(() => socket.close());
  ready(receive);
  receive({ method: 'event', params: { type: 'message.start', session_id: 'session-a' } });
  const first = socket.verifyAlive(20);
  t.mock.timers.tick(20);
  assert.equal(await first, true);
  assert.equal(socket.isOpen, true);
  t.mock.timers.tick(3000);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(20);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(socket.isOpen, false);
});

test('send failures close RPC immediately and clear pending work', async () => {
  const { socket, transport } = rpcPair();
  const pending = socket.request('pending');
  transport.send = () => { throw new Error('socket send failed'); };
  assert.throws(() => socket.respond('server-ask', {}), /send failed/);
  await assert.rejects(pending, /koneksi gateway terputus/);
  assert.equal(socket.isOpen, false);

  const next = rpcPair();
  next.transport.send = transport.send;
  await assert.rejects(next.socket.request('request'), /koneksi gateway terputus|send failed/);
  assert.equal(next.socket.isOpen, false);
});

test('cold connection failure arms retry and foreground backoff stays capped without giving up', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  t.mock.method(Math, 'random', () => 0.5);
  let foreground = true;
  let attempts = 0;
  let scheduled = 0;
  const retries = createReconnectScheduler(() => foreground, () => { scheduled += 1; });
  const connect = (): Promise<void> => retries.run('host', async () => {
    attempts += 1;
    throw new Error('offline');
  }, connect);

  await assert.rejects(connect(), /offline/);
  assert.equal(scheduled, 1);
  for (const [index, base] of [1000, 2000, 4000, 8000, 15000, 20000, 20000, 20000].entries()) {
    t.mock.timers.tick(base + 249);
    assert.equal(attempts, index + 1);
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.equal(attempts, index + 2);
    assert.equal(scheduled, index + 2);
  }
  foreground = false;
  t.mock.timers.tick(21_000);
  assert.equal(attempts, 9);
});

test('a Wi-Fi to cellular or VPN change cancels waiting and recovers immediately', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  let refreshes = 0;
  let emit: (state: { type?: string; isConnected?: boolean }) => void = () => {};
  let removed = false;
  const retries = createReconnectScheduler(() => true, () => {});
  const connect = (): Promise<void> => retries.run('host', async () => {
    attempts += 1;
    throw new Error('offline');
  }, connect);
  const unsubscribe = subscribeToNetworkRecovery(() => {
    retries.reset();
    void connect().catch(() => {});
    refreshes += 1;
  }, async () => ({
    addNetworkStateListener: (listener) => {
      emit = listener;
      return { remove: () => { removed = true; } };
    },
  }));
  await assert.rejects(connect(), /offline/);
  emit({ type: 'WIFI', isConnected: true });
  emit({ type: 'WIFI', isConnected: true });
  emit({ type: 'CELLULAR', isConnected: true });
  emit({ type: 'VPN', isConnected: true });
  assert.equal(attempts, 4);
  assert.equal(refreshes, 3);
  unsubscribe();
  assert.equal(removed, true);
  emit({ type: 'WIFI' });
  assert.equal(attempts, 4);
  await Promise.resolve();
  retries.reset();
});

test('host discovery skips cellular and shares one Wi-Fi scan across callers', async (t) => {
  let type = 'CELLULAR';
  let addressReads = 0;
  let scans = 0;
  const started = Promise.withResolvers<void>();
  const health = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === 'http://192.168.88.2:8765/health') {
      scans += 1;
      started.resolve();
      return health.promise;
    }
    return new Response(null, { status: 404 });
  });
  const discover = createWifiHostDiscovery(async () => ({
    NetworkStateType: { WIFI: 'WIFI' },
    getNetworkStateAsync: async () => ({ type, isConnected: true }),
    getIpAddressAsync: async () => { addressReads += 1; return '192.168.88.1'; },
    addNetworkStateListener: () => ({ remove() {} }),
  }));

  assert.equal(await discover('host', 8765), null);
  assert.equal(addressReads, 0);

  type = 'WIFI';
  const caller = new AbortController();
  const cancelled = discover('host', 8765, caller.signal);
  const pending = discover('host', 8765);
  await started.promise;
  caller.abort();
  assert.equal(await cancelled, null);
  health.resolve(Response.json({ service: 'hermes-remote-bridge', hostId: 'host' }));
  assert.equal((await pending)?.origin, 'http://192.168.88.2:8765');
  assert.equal(addressReads, 1);
  assert.equal(scans, 1);
});
