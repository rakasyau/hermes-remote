import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPairingLink,
  connectRemote,
  connectSmartRemote,
  parsePairingLink,
  probeHost,
  redeemPairCode,
} from '../src/lib/hermes/connect.ts';
import {
  decodeBytesBase32,
  decodePairInput,
  encodeDirectPairCode,
  encodeLanPairCode,
} from '../src/lib/hermes/pairing.ts';
import { newId } from '../src/lib/hermes/rpc.ts';
import { deleteSession } from '../src/lib/hermes/sessions.ts';
import type { GatewayConfig } from '../src/lib/hermes/types.ts';
import { startBridge } from './lan-bridge.mts';

const TOKEN = 'test-bridge-secret-token';
const bridge = await startBridge({ host: '127.0.0.1', port: 0, token: TOKEN, clearRelayUrl: true });
const url = `http://127.0.0.1:${bridge.port}`;

try {
  // 1) /health reports bridge identity & live Hermes status (waiting for cold startup check to settle)
  let health: any = null;
  for (let i = 0; i < 30; i++) {
    const healthRes = await fetch(`${url}/health`);
    assert.equal(healthRes.status, 200);
    health = await healthRes.json();
    if (!health.hermesChecking) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  assert.equal(health.service, 'hermes-remote-bridge');
  assert.equal(health.hostId, bridge.hostId);
  assert.equal(health.hermesActive, true, 'expected local Hermes gateway to be active');
  console.log('/health bridge + hermesActive OK');

  // 2) Pairing code encode/decode round-trip (8-char LAN, 15-char default port, 18-char custom port)
  const secretBytes = decodeBytesBase32(bridge.pairSecret, 5);
  const lanCode = encodeLanPairCode(secretBytes);
  assert.equal(lanCode, bridge.lanCode);
  const decodedLan = decodePairInput(lanCode.toLowerCase());
  assert.deepEqual(decodedLan, { kind: 'lan', code: bridge.pairSecret });

  const code15 = encodeDirectPairCode('100.64.0.42', 8765, secretBytes);
  assert.equal(code15.replace(/-/g, '').length, 15);
  const dec15 = decodePairInput(code15);
  assert.deepEqual(dec15, { kind: 'direct', url: 'http://100.64.0.42:8765', code: bridge.pairSecret });

  const code18 = encodeDirectPairCode('127.0.0.1', bridge.port, secretBytes);
  assert.equal(code18.replace(/-/g, '').length, 18);
  const dec18 = decodePairInput(code18);
  assert.deepEqual(dec18, { kind: 'direct', url, code: bridge.pairSecret });
  console.log('pairing code round-trip (8 / 15 / 18 chars) OK');

  // 3) Multi-URL pairing link round-trip
  const multiLink = buildPairingLink({
    urls: [url, 'https://test-host.tailnet-example.ts.net'],
    token: TOKEN,
    name: 'PC-Test',
    hostId: bridge.hostId,
    auth: 'bearer',
  });
  const parsed = parsePairingLink(multiLink);
  assert.ok(parsed, 'parsePairingLink returned null');
  assert.equal(parsed.url, url);
  assert.deepEqual(parsed.urls, [url, 'https://test-host.tailnet-example.ts.net']);
  assert.equal(parsed.token, TOKEN);
  assert.equal(parsed.name, 'PC-Test');
  assert.equal(parsed.hostId, bridge.hostId);
  assert.equal(parsed.auth, 'bearer');
  console.log('multi-URL pairing link round-trip OK');

  // 4) Redeem pairing code TWICE (verifies persistent non-expiring pairing code)
  const redeemed1 = await redeemPairCode(url, bridge.lanCode);
  assert.equal(redeemed1.hostId, bridge.hostId);
  assert.equal(redeemed1.token, TOKEN);
  assert.ok(redeemed1.urls.includes(url));

  const redeemed2 = await redeemPairCode(url, bridge.lanCode);
  assert.equal(redeemed2.token, TOKEN);
  console.log('persistent non-expiring code redeem (2x) OK');

  // 5) Wrong code 401 -> 429 rate-limit after 5 failed attempts
  const badCode = bridge.pairSecret === '00000000' ? '11111111' : '00000000';
  let saw401 = false;
  try {
    await redeemPairCode(url, badCode);
  } catch (e) {
    assert.ok((e as Error).message.includes('salah'), `expected wrong-code error, got: ${(e as Error).message}`);
    saw401 = true;
  }
  assert.ok(saw401);
  for (let i = 0; i < 4; i++) {
    await redeemPairCode(url, badCode).catch(() => {});
  }
  let saw429 = false;
  try {
    await redeemPairCode(url, badCode);
  } catch (e) {
    assert.ok((e as Error).message.includes('Terlalu banyak'), `expected 429 rate-limit error, got: ${(e as Error).message}`);
    saw429 = true;
  }
  assert.ok(saw429);
  console.log('pair-code wrong (401) & rate-limit (429) OK');

  // 6) Wrong bearer token must be rejected with 401
  let rejected = false;
  try {
    const bad = await connectRemote(url, 'bearer', 'wrong-token');
    bad.close();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    assert.ok(msg.includes('401'), `expected 401 rejection, got: ${msg}`);
    rejected = true;
  }
  assert.ok(rejected, 'wrong token should have failed');
  console.log('auth rejection (401) OK');

  // 7) Multi-network probeHost + connectSmartRemote failover (dead port first, live bridge second)
  const failoverConfig: GatewayConfig = {
    id: 'gw-failover',
    name: 'Failover Test',
    kind: 'remote',
    baseUrl: 'http://127.0.0.1:1',
    urls: ['http://127.0.0.1:1', url],
    hostId: bridge.hostId,
    authMode: 'bearer',
  };
  const probe = await probeHost(failoverConfig, TOKEN);
  assert.equal(probe.state, 'online');
  assert.equal(probe.activeUrl, url);
  assert.equal(probe.via, 'local');
  const syncedUrls = probe.syncedUrls ?? await probe.endpointSync;
  assert.ok(Array.isArray(syncedUrls) && syncedUrls.includes(url));
  console.log('multi-network probeHost failover + endpoint sync OK');

  const { socket: rpc1, activeUrl } = await connectSmartRemote(failoverConfig, TOKEN);
  assert.equal(activeUrl, url);
  let sid = '';
  try {
    const describe = await rpc1.request('runtime.describe', {});
    assert.ok(Array.isArray(describe?.capabilities), 'runtime.describe missing capabilities');
    console.log('runtime.describe OK, capabilities:', describe.capabilities.length);

    const [live, stored] = await Promise.all([
      rpc1.request('session.list', { limit: 10, scope: 'live' }),
      rpc1.request('session.list', { limit: 10, scope: 'stored' }),
    ]);
    assert.ok(Array.isArray(live?.sessions) && Array.isArray(stored?.sessions));
    console.log('session.list OK, live:', live.sessions.length, 'stored:', stored.sessions.length);

    const created = await rpc1.request('session.create', { source: 'gui', title: 'Smoke Bridge' });
    sid = created?.session_id || created?.stored_session_id;
    assert.ok(sid, 'session.create missing session_id');

    const snap = await rpc1.request('session.resume', { session_id: sid, display_projection: true });
    assert.equal(typeof snap?.execution_generation, 'number', 'session.resume missing execution_generation');

    const interrupted = await rpc1.request('session.interrupt', {
      session_id: sid,
      execution_generation: snap.execution_generation,
    });
    assert.ok(interrupted, 'session.interrupt with generation failed');
    console.log('session.interrupt with execution_generation OK');

    let streamed = '';
    let finalText = '';
    let completed = false;
    let done: () => void = () => {};
    rpc1.onFrame((frame) => {
      if (frame.method !== 'event' || frame.params?.session_id !== sid) return;
      const type = String(frame.params?.type || '');
      const payload = frame.params?.payload || {};
      if (type === 'message.delta' && typeof payload.text === 'string') streamed += payload.text;
      if (type === 'message.complete') {
        if (typeof payload.text === 'string') finalText = payload.text;
        completed = true;
        done();
      }
    });

    await rpc1.request('prompt.submit', {
      session_id: sid,
      text: 'Balas hanya: OK',
      submission_id: newId(),
    });

    await Promise.race([
      new Promise<void>((resolve) => {
        if (completed) resolve();
        else done = resolve;
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('bridge turn timeout')), 90000)),
    ]);

    const reply = streamed || finalText;
    assert.ok(reply.trim().length > 0, 'assistant reply was empty');
    console.log('prompt.submit + streaming OK:', JSON.stringify(reply.slice(0, 120)));
  } finally {
    rpc1.close();
  }

  // 8) Reconnect with failoverConfig & verify persisted history
  const { socket: rpc2 } = await connectSmartRemote(failoverConfig, TOKEN);
  try {
    const snap2 = await rpc2.request('session.resume', { session_id: sid, display_projection: true });
    const count = (snap2?.messages || []).length;
    assert.ok(count >= 2, `expected >= 2 persisted messages after reconnect, got ${count}`);
    console.log('reconnect + persisted history OK, messages:', count);
    await deleteSession(rpc2, sid).catch(() => {});
  } finally {
    rpc2.close();
  }

  // 9) Authenticated host image streaming (/api/host/file)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-img-smoke-'));
  try {
    const samplePng = path.join(tmpDir, 'sample.png');
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(samplePng, pngBytes);

    const sampleJson = path.join(tmpDir, 'secret.json');
    fs.writeFileSync(sampleJson, '{"secret":true}', 'utf8');

    const unauthRes = await fetch(`${url}/api/host/file?path=${encodeURIComponent(samplePng)}`);
    assert.equal(unauthRes.status, 401);

    const okRes = await fetch(`${url}/api/host/file?path=${encodeURIComponent(samplePng)}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'image/png');
    const fetchedBuf = Buffer.from(await okRes.arrayBuffer());
    assert.deepEqual(fetchedBuf, pngBytes);

    const nonImgRes = await fetch(`${url}/api/host/file?path=${encodeURIComponent(sampleJson)}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(nonImgRes.status, 403);

    const missingRes = await fetch(`${url}/api/host/file?path=${encodeURIComponent(path.join(tmpDir, 'missing.png'))}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(missingRes.status, 404);
    console.log('/api/host/file image streaming + auth + guards OK');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('BRIDGE_SMOKE_OK');
} finally {
  await bridge.close();
}
