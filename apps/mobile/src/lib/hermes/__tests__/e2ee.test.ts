import assert from 'node:assert/strict';
import test from 'node:test';
import { base64ToBytes, bytesToBase64, deriveRelayKeys, E2EESession } from '../e2ee.ts';

test('deriveRelayKeys isolates relay auth from token and e2eeKey', () => {
  const a = deriveRelayKeys('super-secret-token-123456', 'host-alpha');
  const b = deriveRelayKeys('super-secret-token-123456', 'host-beta');
  assert.notEqual(a.relayAuthToken, 'super-secret-token-123456');
  assert.equal(a.e2eeKey.length, 32);
  assert.notEqual(a.relayAuthToken, b.relayAuthToken);
  assert.notDeepEqual(a.e2eeKey, b.e2eeKey);
  assert.notEqual(a.clientAuthHash, a.relayAuthToken);
});

test('E2EESession roundtrips client <-> host and blocks replay, tampering, and wrong direction', () => {
  const client = new E2EESession({ hostId: 'host-1', token: 'tok-abcdef0123456789', direction: 'c2h' });
  const host = new E2EESession({ hostId: 'host-1', token: 'tok-abcdef0123456789', direction: 'h2c' });

  const env1 = client.sealJson({ ch: 'rpc', op: 'open', token: 'tok-abcdef0123456789' });
  assert.deepEqual(host.openJson(env1), { ch: 'rpc', op: 'open', token: 'tok-abcdef0123456789' });

  // Replay of already-decrypted envelope is rejected
  assert.throws(() => host.openJson(env1), /replay/i);

  // Opposite-direction reflection is rejected due to direction-bound AAD
  assert.throws(() => client.openJson(env1));

  // Tampered ciphertext is rejected by GCM tag
  const bytes = base64ToBytes(env1.d);
  bytes[0] ^= 0xff;
  assert.throws(() => host.openJson({ n: env1.n, d: bytesToBase64(bytes) }));

  // Host -> Client direction roundtrips cleanly
  const env2 = host.sealJson({ ch: 'http_res', id: '1', status: 200 });
  assert.deepEqual(client.openJson(env2), { ch: 'http_res', id: '1', status: 200 });
});

test('E2EESession fails on mismatched token or hostId', () => {
  const client = new E2EESession({ hostId: 'host-1', token: 'tok-abcdef0123456789', direction: 'c2h' });
  const wrongTokenHost = new E2EESession({ hostId: 'host-1', token: 'wrong-token-0123456', direction: 'h2c' });
  const wrongHostIdHost = new E2EESession({ hostId: 'host-2', token: 'tok-abcdef0123456789', direction: 'h2c' });

  const env = client.sealText('hello hermes');
  assert.throws(() => wrongTokenHost.openText(env));
  assert.throws(() => wrongHostIdHost.openText(env));
});
