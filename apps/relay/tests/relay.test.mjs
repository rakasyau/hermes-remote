import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { MAX_CLIENTS, MAX_FRAME_BYTES, PROTOCOL, webSha256Hex } from '../src/relay-core.mjs';
import { startRelayServer } from '../src/node-server.mjs';

const hostId = 'host_abcd';
const hostSecret = 'test-host-secret-0123456789';
const authToken = 'test-derived-relay-token';
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const clientAuthHash = sha256(authToken);

async function start(t, options) {
  const relay = await startRelayServer({ host: '127.0.0.1', port: 0, stateFile: '', ...options });
  t.after(relay.close);
  return relay;
}

function openSocket(relay, path, protocols) {
  return new WebSocket(`ws://127.0.0.1:${relay.port}${path}`, protocols, { handshakeTimeout: 3000 });
}

async function connect(relay, role, id = hostId, protocols) {
  const ws = openSocket(relay, `/relay/${role}?hostId=${id}`, protocols);
  const inbox = new EventEmitter();
  const messages = [];
  const signal = () => AbortSignal.timeout(3000);
  const closed = new Promise((resolve) => ws.once('close', (code, reason) => resolve([code, reason.toString()])));
  ws.on('message', (value) => {
    const text = value.toString();
    messages.push(text === 'pong' ? text : JSON.parse(text));
    inbox.emit('message');
  });
  ws.on('error', (error) => inbox.emit('socketError', error));
  await once(ws, 'open', { signal: signal() });
  return {
    ws,
    send: (frame) => ws.send(JSON.stringify(frame)),
    async next() {
      if (messages.length === 0) await once(inbox, 'message', { signal: signal() });
      return messages.shift();
    },
    async closed() {
      const timeout = signal();
      return Promise.race([closed, once(timeout, 'abort').then(() => { throw timeout.reason; })]);
    },
    async ping() {
      ws.send('ping');
      assert.equal(await this.next(), 'pong');
    },
  };
}

async function hostHello(relay, overrides = {}) {
  const id = overrides.hostId ?? hostId;
  const host = await connect(relay, 'host', id);
  host.send({ t: 'host_hello', hostId, hostSecret, clientAuthHash, ...overrides });
  return host;
}

async function clientHello(relay, overrides = {}) {
  const id = overrides.hostId ?? hostId;
  const client = await connect(relay, 'client', id);
  client.send({ t: 'client_hello', hostId, authToken, ...overrides });
  return client;
}

async function registerHost(relay, id = hostId) {
  const host = await hostHello(relay, { hostId: id });
  assert.deepEqual(await host.next(), { t: 'host_ready', hostId: id, clientCount: 0 });
  return host;
}

async function readyClient(client, hostOnline, id = hostId) {
  const ready = await client.next();
  assert.match(ready.connId, /^c-[a-f0-9]+$/);
  assert.deepEqual(ready, { t: 'relay_ready', hostId: id, connId: ready.connId, hostOnline });
  return ready.connId;
}

test('serves health and validates HTTP and WebSocket routes', async (t) => {
  const relay = await start(t);
  const base = `http://127.0.0.1:${relay.port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'hermes-remote-relay', version: '1.0.0' });
  for (const [path, status] of [['/missing', 404], ['/relay/host', 400], ['/relay/client?hostId=%2Fbad', 400], ['/relay/host?hostId=abc', 400]]) {
    assert.equal((await fetch(base + path)).status, status);
    const ws = openSocket(relay, path);
    await assert.rejects(once(ws, 'open', { signal: AbortSignal.timeout(3000) }), new RegExp(`Unexpected server response: ${status}`));
  }
  assert.equal((await fetch(`${base}/relay/host?hostId=${hostId}`)).status, 426);
  const peer = await connect(relay, 'client', hostId, ['other-protocol', PROTOCOL]);
  assert.equal(peer.ws.protocol, PROTOCOL);
});

test('registers a host and accepts an uppercase client hash from the mobile derivation', async (t) => {
  const relay = await start(t);
  assert.equal(await webSha256Hex(authToken), clientAuthHash);
  const host = await hostHello(relay, { clientAuthHash: clientAuthHash.toUpperCase() });
  assert.deepEqual(await host.next(), { t: 'host_ready', hostId, clientCount: 0 });
  const client = await clientHello(relay);
  const connId = await readyClient(client, true);
  assert.deepEqual(await host.next(), { t: 'client_open', c: connId });
});

test('rejects malformed hello frames and unauthenticated E2EE forwarding', async (t) => {
  const relay = await start(t);
  for (const field of [{ hostSecret: 'too-short' }, { clientAuthHash: 'f'.repeat(63) }, { clientAuthHash: 'g'.repeat(64) }]) {
    const host = await hostHello(relay, field);
    assert.equal((await host.next()).code, 'invalid_hello');
    assert.equal((await host.closed())[0], 4400);
  }
  const peer = await connect(relay, 'host');
  peer.send({ t: 'host_hello', hostId: 'other_host', hostSecret, clientAuthHash });
  assert.equal((await peer.next()).code, 'invalid_hello');
  assert.equal((await peer.closed())[0], 4400);
  const unauthenticated = await connect(relay, 'client');
  unauthenticated.send({ t: 'e2ee', n: 'nonce', d: 'opaque' });
  assert.deepEqual(await unauthenticated.next(), { t: 'error', code: 'unauthorized', message: 'Unauthorized' });
  assert.equal((await unauthenticated.closed())[0], 4401);
});

test('rejects the wrong host secret without replacing the active host', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const wrong = await hostHello(relay, { hostSecret: `${hostSecret}-wrong` });
  assert.deepEqual(await wrong.next(), { t: 'error', code: 'unauthorized', message: 'Invalid host secret' });
  assert.equal((await wrong.closed())[0], 4401);
  const connId = await readyClient(await clientHello(relay), true);
  assert.deepEqual(await host.next(), { t: 'client_open', c: connId });
});

test('rejects client hello for an unregistered room and wrong or empty tokens', async (t) => {
  const relay = await start(t);
  const unregistered = await clientHello(relay);
  assert.deepEqual(await unregistered.next(), { t: 'error', code: 'host_not_registered', message: 'Host not registered' });
  assert.equal((await unregistered.closed())[0], 4404);
  await registerHost(relay);
  for (const token of ['wrong', '']) {
    const unauthorized = await clientHello(relay, { authToken: token });
    assert.deepEqual(await unauthorized.next(), { t: 'error', code: 'unauthorized', message: 'Unauthorized' });
    assert.equal((await unauthorized.closed())[0], 4401);
  }
});

test('replaces the host, updates the client hash and preserves existing clients', async (t) => {
  const relay = await start(t);
  const original = await registerHost(relay);
  const client = await clientHello(relay);
  const connId = await readyClient(client, true);
  assert.deepEqual(await original.next(), { t: 'client_open', c: connId });
  const rotatedToken = 'rotated-token';
  const replacement = await hostHello(relay, { clientAuthHash: sha256(rotatedToken) });
  assert.deepEqual(await replacement.next(), { t: 'host_ready', hostId, clientCount: 1 });
  assert.deepEqual(await original.closed(), [4000, 'Replaced by newer host connection']);
  assert.deepEqual(await client.next(), { t: 'host_offline', hostId });
  assert.deepEqual(await client.next(), { t: 'host_online', hostId });
  await client.ping();
  const oldToken = await clientHello(relay);
  assert.equal((await oldToken.next()).code, 'unauthorized');
  assert.equal((await oldToken.closed())[0], 4401);
  const newClient = await clientHello(relay, { authToken: rotatedToken });
  const newConnId = await readyClient(newClient, true);
  assert.deepEqual(await replacement.next(), { t: 'client_open', c: newConnId });
  client.send({ t: 'e2ee', n: 'n', d: 'd' });
  assert.deepEqual(await replacement.next(), { t: 'e2ee', c: connId, n: 'n', d: 'd' });
});

test('notifies offline and online, accepts clients offline, and drops offline data', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const client = await clientHello(relay);
  await readyClient(client, true);
  host.ws.close(1000);
  assert.deepEqual(await client.next(), { t: 'host_offline', hostId });
  const second = await clientHello(relay);
  await readyClient(second, false);
  second.send({ t: 'e2ee', n: 'n', d: 'd' });
  assert.deepEqual(await second.next(), { t: 'e2ee_drop', reason: 'host_offline' });
  const reconnected = await hostHello(relay);
  assert.deepEqual(await reconnected.next(), { t: 'host_ready', hostId, clientCount: 2 });
  assert.deepEqual(await client.next(), { t: 'host_online', hostId });
  assert.deepEqual(await second.next(), { t: 'host_online', hostId });
});

test('responds to plain-text ping before and after authentication', async (t) => {
  const relay = await start(t);
  const host = await connect(relay, 'host');
  const client = await connect(relay, 'client');
  await host.ping();
  await client.ping();
  host.send({ t: 'host_hello', hostId, hostSecret, clientAuthHash });
  assert.equal((await host.next()).t, 'host_ready');
  client.send({ t: 'client_hello', hostId, authToken });
  await readyClient(client, true);
  assert.equal((await host.next()).t, 'client_open');
  await host.ping();
  await client.ping();
});

test('forwards opaque data only to the intended host or client and reports client close', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const otherHost = await registerHost(relay, 'other_host');
  const client = await clientHello(relay);
  const firstId = await readyClient(client, true);
  const second = await clientHello(relay);
  const secondId = await readyClient(second, true);
  const other = await clientHello(relay, { hostId: 'other_host' });
  const otherId = await readyClient(other, true, 'other_host');
  assert.notEqual(firstId, secondId);
  assert.deepEqual(await host.next(), { t: 'client_open', c: firstId });
  assert.deepEqual(await host.next(), { t: 'client_open', c: secondId });
  assert.deepEqual(await otherHost.next(), { t: 'client_open', c: otherId });

  const n = 'opaque non-base64 nonce / "';
  const d = 'opaque \u0000 ciphertext 🌍';
  client.send({ t: 'e2ee', c: secondId, n, d, extra: 'ignored' });
  assert.deepEqual(await host.next(), { t: 'e2ee', c: firstId, n, d });
  await otherHost.ping();
  host.send({ t: 'e2ee', c: secondId, n, d, extra: 'ignored' });
  assert.deepEqual(await second.next(), { t: 'e2ee', n, d });
  host.send({ t: 'e2ee', c: otherId, n, d });
  await host.ping();
  await Promise.all([client.ping(), other.ping()]);
  second.ws.terminate();
  assert.deepEqual(await host.next(), { t: 'client_closed', c: secondId });
  client.ws.close();
  assert.deepEqual(await host.next(), { t: 'client_closed', c: firstId });
});

test('enforces the authenticated client cap and frees the slot on disconnect', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const clients = [];
  for (let i = 0; i < MAX_CLIENTS; i += 1) {
    const client = await clientHello(relay);
    const id = await readyClient(client, true);
    assert.deepEqual(await host.next(), { t: 'client_open', c: id });
    clients.push({ client, id });
  }
  const excess = await clientHello(relay);
  assert.deepEqual(await excess.next(), { t: 'error', code: 'room_full', message: 'Relay room is full' });
  assert.equal((await excess.closed())[0], 1013);
  const { client, id } = clients.pop();
  client.ws.close();
  assert.deepEqual(await host.next(), { t: 'client_closed', c: id });
  const newId = await readyClient(await clientHello(relay), true);
  assert.deepEqual(await host.next(), { t: 'client_open', c: newId });
});

test('enforces the 24 MiB UTF-8 message limit and rejects binary WebSocket data', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const client = await clientHello(relay);
  const connId = await readyClient(client, true);
  assert.equal((await host.next()).t, 'client_open');
  const n = '🤝';
  const e2ee = { t: 'e2ee', n, d: '' };
  const d = 'z'.repeat(MAX_FRAME_BYTES - Buffer.byteLength(JSON.stringify(e2ee)));
  client.send({ ...e2ee, d });
  const forwarded = await host.next();
  assert.equal(forwarded.c, connId);
  assert.equal(forwarded.n, n);
  assert.equal(forwarded.d, d);
  client.send({ ...e2ee, d: `${d}z` });
  assert.equal((await client.closed())[0], 1009);
  assert.deepEqual(await host.next(), { t: 'client_closed', c: connId });
  const binary = await clientHello(relay);
  const binaryId = await readyClient(binary, true);
  assert.equal((await host.next()).t, 'client_open');
  binary.ws.send(Buffer.from('ping'));
  assert.equal((await binary.next()).code, 'invalid_frame');
  assert.equal((await binary.closed())[0], 1003);
  assert.deepEqual(await host.next(), { t: 'client_closed', c: binaryId });
});

test('revokes the registration and disconnects all attached clients', async (t) => {
  const relay = await start(t);
  const host = await registerHost(relay);
  const clients = [await clientHello(relay), await clientHello(relay)];
  for (const client of clients) await readyClient(client, true);
  host.send({ t: 'host_revoke' });
  for (const client of clients) {
    assert.deepEqual(await client.next(), { t: 'error', code: 'revoked', message: 'Host unpaired' });
    assert.equal((await client.closed())[0], 4401);
  }
  assert.equal((await host.closed())[0], 1000);
  const noPairing = await clientHello(relay);
  assert.equal((await noPairing.next()).code, 'host_not_registered');
  assert.equal((await noPairing.closed())[0], 4404);
  const newHost = await hostHello(relay, { hostSecret: `${hostSecret}-new` });
  assert.deepEqual(await newHost.next(), { t: 'host_ready', hostId, clientCount: 0 });
});

test('persists concurrent room registrations and revocation across restarts', async (t) => {
  const relayRoot = fileURLToPath(new URL('../', import.meta.url));
  const dir = await mkdtemp(join(relayRoot, '.relay-test-'));
  const stateFile = join(dir, 'state.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const relay = await start(t, { stateFile });
  await Promise.all([registerHost(relay), registerHost(relay, 'other_host')]);
  await relay.close();
  const record = { hostSecretHash: sha256(hostSecret), clientAuthHash };
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), { [hostId]: record, other_host: record });

  const restarted = await start(t, { stateFile });
  const impostor = await hostHello(restarted, { hostSecret: `${hostSecret}-wrong` });
  assert.equal((await impostor.next()).code, 'unauthorized');
  assert.equal((await impostor.closed())[0], 4401);
  const offline = await clientHello(restarted);
  await readyClient(offline, false);
  const other = await clientHello(restarted, { hostId: 'other_host' });
  await readyClient(other, false, 'other_host');
  const host = await hostHello(restarted);
  assert.deepEqual(await host.next(), { t: 'host_ready', hostId, clientCount: 1 });
  assert.deepEqual(await offline.next(), { t: 'host_online', hostId });
  host.send({ t: 'host_revoke' });
  assert.equal((await offline.next()).code, 'revoked');
  assert.equal((await host.closed())[0], 1000);
  await restarted.close();
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), { other_host: record });

  const final = await start(t, { stateFile });
  const removed = await clientHello(final);
  assert.equal((await removed.next()).code, 'host_not_registered');
  assert.equal((await removed.closed())[0], 4404);
  await readyClient(await clientHello(final, { hostId: 'other_host' }), false, 'other_host');
});
