/**
 * Platform-independent End-to-End Encryption (E2EE) and relay key derivation
 * shared between the mobile client and the PC host bridge.
 *
 * The relay server never receives `token` or `e2eeKey` — it only verifies
 * `sha256Hex(relayAuthToken)` and forwards opaque AES-256-GCM envelopes.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export type RelayDirection = 'c2h' | 'h2c';

export type E2EEEnvelope = {
  n: string;
  d: string;
};

export type DerivedRelayKeys = {
  relayAuthToken: string;
  clientAuthHash: string;
  e2eeKey: Uint8Array;
};

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const MAX_SAFE_COUNTER = 0x1fffffffffffff; // 2^53 - 1
const MAX_TRACKED_PREFIXES = 64;

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(triplet >> 18) & 63];
    out += B64_CHARS[(triplet >> 12) & 63];
    out += has1 ? B64_CHARS[(triplet >> 6) & 63] : '=';
    out += has2 ? B64_CHARS[triplet & 63] : '=';
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]+/g, '');
  if (!clean) return new Uint8Array(0);
  if (clean.length % 4 !== 0) throw new Error('Invalid base64 length');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i]);
    const c1 = B64_CHARS.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === '=' ? 0 : B64_CHARS.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === '=' ? 0 : B64_CHARS.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Error('Invalid base64 character');
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[p++] = (triplet >> 16) & 0xff;
    if (clean[i + 2] !== '=') out[p++] = (triplet >> 8) & 0xff;
    if (clean[i + 3] !== '=') out[p++] = triplet & 0xff;
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sha256Hex(value: string | Uint8Array): string {
  const raw = typeof value === 'string' ? utf8ToBytes(value) : value;
  return bytesToHex(sha256(raw));
}

export function defaultRandomBytes(len: number): Uint8Array {
  const csprng = globalThis.crypto?.getRandomValues?.bind(globalThis.crypto);
  if (!csprng) {
    throw new Error('Secure CSPRNG (crypto.getRandomValues) is unavailable');
  }
  const buf = new Uint8Array(len);
  csprng(buf);
  return buf;
}

/**
 * Derive domain-separated relay edge auth & end-to-end encryption keys
 * from the paired bearer token and hostId.
 */
export function deriveRelayKeys(token: string, hostId: string): DerivedRelayKeys {
  const cleanToken = String(token || '').trim();
  const cleanHostId = String(hostId || '').trim();
  if (!cleanToken) throw new Error('Relay E2EE requires a non-empty pairing token');
  if (!cleanHostId) throw new Error('Relay E2EE requires a non-empty hostId');

  const authBytes = hmac(
    sha256,
    utf8ToBytes(`hermes-relay-auth-v1|${cleanHostId}`),
    utf8ToBytes(cleanToken),
  );
  const relayAuthToken = bytesToBase64Url(authBytes);
  const clientAuthHash = sha256Hex(relayAuthToken);
  const e2eeKey = hkdf(
    sha256,
    utf8ToBytes(cleanToken),
    utf8ToBytes(`hermes-e2ee-salt-v1|${cleanHostId}`),
    utf8ToBytes('hermes-relay-e2ee-v1'),
    32,
  );
  return { relayAuthToken, clientAuthHash, e2eeKey };
}

function encodeNonce(prefix4: Uint8Array, counter: number): Uint8Array {
  if (!Number.isSafeInteger(counter) || counter < 1 || counter > MAX_SAFE_COUNTER) {
    throw new Error('E2EE counter out of safe range');
  }
  const nonce = new Uint8Array(12);
  nonce.set(prefix4, 0);
  const hi = Math.floor(counter / 0x100000000);
  const lo = counter >>> 0;
  nonce[4] = (hi >>> 24) & 0xff;
  nonce[5] = (hi >>> 16) & 0xff;
  nonce[6] = (hi >>> 8) & 0xff;
  nonce[7] = hi & 0xff;
  nonce[8] = (lo >>> 24) & 0xff;
  nonce[9] = (lo >>> 16) & 0xff;
  nonce[10] = (lo >>> 8) & 0xff;
  nonce[11] = lo & 0xff;
  return nonce;
}

function decodeCounter(nonce: Uint8Array): { prefixKey: string; counter: number } {
  if (nonce.length !== 12) throw new Error('Invalid E2EE nonce length');
  const prefixKey = bytesToHex(nonce.subarray(0, 4));
  const hi =
    ((nonce[4] << 24) >>> 0) +
    (nonce[5] << 16) +
    (nonce[6] << 8) +
    nonce[7];
  const lo =
    ((nonce[8] << 24) >>> 0) +
    (nonce[9] << 16) +
    (nonce[10] << 8) +
    nonce[11];
  const counter = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(counter) || counter < 1) {
    throw new Error('Invalid E2EE counter');
  }
  return { prefixKey, counter };
}

function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export class E2EESession {
  private readonly hostId: string;
  private readonly key: Uint8Array;
  private readonly sendAad: Uint8Array;
  private readonly recvAad: Uint8Array;
  private readonly prefix: Uint8Array;
  private sendCounter = 0;
  private seenCounters = new Map<string, number>();

  constructor(opts: {
    hostId: string;
    token: string;
    direction: RelayDirection;
    randomBytes?: (len: number) => Uint8Array;
  }) {
    this.hostId = String(opts.hostId || '').trim();
    if (!this.hostId) throw new Error('E2EE session requires hostId');
    this.key = deriveRelayKeys(opts.token, this.hostId).e2eeKey;
    const recvDirection: RelayDirection = opts.direction === 'c2h' ? 'h2c' : 'c2h';
    this.sendAad = utf8ToBytes(`hermes-relay-e2ee-v1:${this.hostId}:${opts.direction}`);
    this.recvAad = utf8ToBytes(`hermes-relay-e2ee-v1:${this.hostId}:${recvDirection}`);
    const rng = opts.randomBytes ?? defaultRandomBytes;
    const rand = rng(4);
    if (rand.length !== 4) throw new Error('E2EE prefix RNG must return 4 bytes');
    this.prefix = new Uint8Array(rand);
  }

  sealBytes(plaintext: Uint8Array): E2EEEnvelope {
    this.sendCounter += 1;
    const nonce = encodeNonce(this.prefix, this.sendCounter);
    const sealed = gcm(this.key, nonce, this.sendAad).encrypt(plaintext);
    return {
      n: bytesToBase64(nonce),
      d: bytesToBase64(sealed),
    };
  }

  sealText(text: string): E2EEEnvelope {
    return this.sealBytes(utf8ToBytes(text));
  }

  sealJson(payload: unknown): E2EEEnvelope {
    return this.sealText(JSON.stringify(payload));
  }

  openBytes(envelope: E2EEEnvelope): Uint8Array {
    if (!envelope || typeof envelope.n !== 'string' || typeof envelope.d !== 'string') {
      throw new Error('Malformed E2EE envelope');
    }
    const nonce = base64ToBytes(envelope.n);
    const ciphertext = base64ToBytes(envelope.d);
    if (ciphertext.length < 16) throw new Error('Ciphertext too short');
    const { prefixKey, counter } = decodeCounter(nonce);
    const prevCounter = this.seenCounters.get(prefixKey) ?? 0;
    if (counter <= prevCounter) {
      throw new Error('E2EE replay detected');
    }
    const plaintext = gcm(this.key, nonce, this.recvAad).decrypt(ciphertext);
    if (!this.seenCounters.has(prefixKey) && this.seenCounters.size >= MAX_TRACKED_PREFIXES) {
      const oldest = this.seenCounters.keys().next().value;
      if (oldest !== undefined) this.seenCounters.delete(oldest);
    }
    this.seenCounters.set(prefixKey, counter);
    return plaintext;
  }

  openText(envelope: E2EEEnvelope): string {
    return utf8Decode(this.openBytes(envelope));
  }

  openJson<T = unknown>(envelope: E2EEEnvelope): T {
    return JSON.parse(this.openText(envelope)) as T;
  }
}
