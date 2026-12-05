export const PROTOCOL = 'hermes-relay-v1';
export const MAX_FRAME_BYTES = 24 * 1024 * 1024;
export const MAX_CLIENTS = 32;
export const HEALTH = { ok: true, service: 'hermes-remote-relay', version: '1.0.0' };
export const HOST_ID = /^[A-Za-z0-9_-]{4,64}$/;
export const SHA256_HEX = /^[a-f0-9]{64}$/i;

const OPEN = 1;
const encoder = new TextEncoder();

/** @typedef {{ hostSecretHash: string, clientAuthHash: string }} Registration */
/** @typedef {'host' | 'client'} Role */
/** @typedef {{ role: Role, hostId: string, authed: boolean, connId?: string }} Session */
/** @typedef {{ readyState: number, bufferedAmount?: number, send(data: string): void, close(code: number, reason: string): void }} RelaySocket */

/** @param {URL} url */
export function relayRoute(url) {
  /** @type {Role | null} */
  const role = url.pathname === '/relay/host' ? 'host' : url.pathname === '/relay/client' ? 'client' : null;
  if (!role) return { status: /** @type {const} */ (404), message: 'Not found' };
  const hostId = url.searchParams.get('hostId');
  if (!hostId || !HOST_ID.test(hostId)) return { status: /** @type {const} */ (400), message: 'Invalid hostId' };
  return { status: /** @type {const} */ (200), role, hostId };
}

/** @param {string | null | undefined} header */
export function offersRelayProtocol(header) {
  return header?.split(',').some((value) => value.trim() === PROTOCOL) ?? false;
}

/** @param {Uint8Array} bytes */
export function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {string} value */
export async function webSha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * @param {string} left
 * @param {string} right
 * @param {(left: Uint8Array, right: Uint8Array) => boolean} timingSafeEqual
 */
export function equalSha256Hex(left, right, timingSafeEqual) {
  if (!SHA256_HEX.test(left) || !SHA256_HEX.test(right)) return false;
  return timingSafeEqual(hexToBytes(left), hexToBytes(right));
}

/** @param {string} hex */
function hexToBytes(hex) {
  return Uint8Array.from({ length: 32 }, (_, index) => Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16));
}

/** @template {RelaySocket} Socket */
export class RelayRoom {
  /** @type {Map<Socket, Session>} */
  #sessions = new Map();
  /** @type {Map<string, Socket>} */
  #clients = new Map();
  /** @type {Socket | undefined} */
  #host;
  #queue = Promise.resolve();
  #pending = 0;
  #pendingBytes = 0;

  /**
   * @param {string} hostId
   * @param {{
   *   read(): Registration | undefined | Promise<Registration | undefined>,
   *   write(registration: Registration | undefined): void | Promise<void>,
   *   sha256Hex(value: string): string | Promise<string>,
   *   timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean,
   *   newConnId(): string,
   *   saveSession?(socket: Socket, session: Session | null): void,
   *   onError?(): void,
   * }} options
   */
  constructor(hostId, options) {
    this.hostId = hostId;
    this.options = options;
  }

  get idle() {
    return this.#sessions.size === 0 && this.#pending === 0;
  }

  get drained() {
    return this.#queue;
  }

  /** @param {Socket} socket @param {Role} role */
  connect(socket, role) {
    const session = { role, hostId: this.hostId, authed: false };
    this.options.saveSession?.(socket, session);
    this.#sessions.set(socket, session);
  }

  /** @param {Socket} socket @param {Session} session */
  restore(socket, session) {
    if (session.hostId !== this.hostId || this.#sessions.has(socket)) return;
    if (session.authed) {
      if (session.role === 'host') {
        if (this.#host) return;
        this.#host = socket;
      } else if (session.connId && !this.#clients.has(session.connId)) {
        this.#clients.set(session.connId, socket);
      } else {
        return;
      }
    }
    this.#sessions.set(socket, session);
  }

  /** @param {Socket} socket */
  disconnect(socket) {
    const session = this.#sessions.get(socket);
    if (!session) return;
    this.#sessions.delete(socket);
    if (this.#host === socket) {
      this.#host = undefined;
      this.#broadcast({ t: 'host_offline', hostId: this.hostId });
    } else if (session.connId && this.#clients.get(session.connId) === socket) {
      this.#clients.delete(session.connId);
      this.#send(this.#host, { t: 'client_closed', c: session.connId });
    }
  }

  /** @param {Socket} socket @param {string | ArrayBuffer | null} data @param {number} [byteLength] */
  message(socket, data, byteLength) {
    if (!this.#sessions.has(socket) || socket.readyState !== OPEN) return Promise.resolve();
    if (data === 'ping') {
      this.#send(socket, 'pong');
      return Promise.resolve();
    }
    const size = byteLength ?? (typeof data === 'string' ? encoder.encode(data).byteLength : data?.byteLength ?? 0);
    if (size > MAX_FRAME_BYTES) {
      this.#reject(socket, 1009, 'frame_too_large', 'Message is too large');
      return Promise.resolve();
    }
    if (typeof data !== 'string') {
      this.#reject(socket, 1003, 'invalid_frame', 'Expected a text message');
      return Promise.resolve();
    }
    if (this.#pending >= 128 || this.#pendingBytes + size > 2 * MAX_FRAME_BYTES) {
      this.#reject(socket, 1013, 'room_busy', 'Relay room is busy');
      return Promise.resolve();
    }

    // Serialize authentication and revocation through their storage writes.
    this.#pending += 1;
    this.#pendingBytes += size;
    this.#queue = this.#queue.then(() => this.#handle(socket, data)).catch(() => {
      this.options.onError?.();
      this.#reject(socket, 1011, 'internal_error', 'Relay error');
    }).finally(() => {
      this.#pending -= 1;
      this.#pendingBytes -= size;
    });
    return this.#queue;
  }

  /** @param {Socket} socket @param {string} data */
  async #handle(socket, data) {
    const session = this.#sessions.get(socket);
    if (!session || socket.readyState !== OPEN) return;
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      return this.#reject(socket, 4400, 'invalid_frame', 'Invalid JSON');
    }
    if (!frame || typeof frame !== 'object' || typeof frame.t !== 'string') {
      return this.#reject(socket, 4400, 'invalid_frame', 'Invalid message');
    }
    if (!session.authed) {
      if (frame.t !== `${session.role}_hello`) return this.#reject(socket, 4401, 'unauthorized', 'Unauthorized');
      if (frame.hostId !== this.hostId) return this.#reject(socket, 4400, 'invalid_hello', 'Invalid hostId');
      const registration = await this.options.read();
      if (session.role === 'host') await this.#hostHello(socket, frame, registration);
      else await this.#clientHello(socket, frame, registration);
      return;
    }
    if (socket === this.#host && frame.t === 'host_revoke') return this.#revoke(socket);
    if (frame.t !== 'e2ee' || typeof frame.n !== 'string' || typeof frame.d !== 'string') {
      return this.#reject(socket, 4400, 'invalid_frame', 'Invalid message');
    }
    if (socket === this.#host) {
      if (typeof frame.c !== 'string') return this.#reject(socket, 4400, 'invalid_frame', 'Invalid client ID');
      this.#send(this.#clients.get(frame.c), { t: 'e2ee', n: frame.n, d: frame.d });
    } else if (session.connId && !this.#send(this.#host, { t: 'e2ee', c: session.connId, n: frame.n, d: frame.d })) {
      this.#send(socket, { t: 'e2ee_drop', reason: 'host_offline' });
    }
  }

  /** @param {Socket} socket @param {{ hostSecret?: unknown, clientAuthHash?: unknown }} frame @param {Registration} [registration] */
  async #hostHello(socket, frame, registration) {
    const { hostSecret, clientAuthHash } = frame;
    if (typeof hostSecret !== 'string' || hostSecret.length < 16 ||
        typeof clientAuthHash !== 'string' || !SHA256_HEX.test(clientAuthHash)) {
      return this.#reject(socket, 4400, 'invalid_hello', 'Invalid host credentials');
    }
    const hostSecretHash = await this.options.sha256Hex(hostSecret);
    if (registration && !equalSha256Hex(hostSecretHash, registration.hostSecretHash, this.options.timingSafeEqual)) {
      return this.#reject(socket, 4401, 'unauthorized', 'Invalid host secret');
    }
    if (socket.readyState !== OPEN) return;
    const normalizedHash = clientAuthHash.toLowerCase();
    if (registration?.clientAuthHash !== normalizedHash) {
      await this.options.write({ hostSecretHash, clientAuthHash: normalizedHash });
    }
    if (socket.readyState !== OPEN) return;

    const previous = this.#host;
    this.#host = undefined;
    if (previous) {
      this.#close(previous, 4000, 'Replaced by newer host connection');
      this.#broadcast({ t: 'host_offline', hostId: this.hostId });
    }
    this.#authenticate(socket, { role: 'host', hostId: this.hostId, authed: true });
    this.#host = socket;
    if (this.#send(socket, { t: 'host_ready', hostId: this.hostId, clientCount: this.#clients.size })) {
      this.#broadcast({ t: 'host_online', hostId: this.hostId });
    }
  }

  /** @param {Socket} socket @param {{ authToken?: unknown }} frame @param {Registration} [registration] */
  async #clientHello(socket, frame, registration) {
    if (!registration) return this.#reject(socket, 4404, 'host_not_registered', 'Host not registered');
    const { authToken } = frame;
    if (typeof authToken !== 'string' || !authToken || !equalSha256Hex(
      await this.options.sha256Hex(authToken), registration.clientAuthHash, this.options.timingSafeEqual,
    )) {
      return this.#reject(socket, 4401, 'unauthorized', 'Unauthorized');
    }
    if (socket.readyState !== OPEN) return;
    if (this.#clients.size >= MAX_CLIENTS) return this.#reject(socket, 1013, 'room_full', 'Relay room is full');
    let connId;
    do {
      connId = this.options.newConnId();
    } while (this.#clients.has(connId));
    this.#authenticate(socket, { role: 'client', hostId: this.hostId, authed: true, connId });
    if (this.#send(socket, { t: 'relay_ready', hostId: this.hostId, connId, hostOnline: this.#host?.readyState === OPEN })) {
      this.#clients.set(connId, socket);
      this.#send(this.#host, { t: 'client_open', c: connId });
    }
  }

  /** @param {Socket} socket */
  async #revoke(socket) {
    await this.options.write(undefined);
    this.#host = undefined;
    for (const client of this.#clients.values()) this.#reject(client, 4401, 'revoked', 'Host unpaired');
    this.#close(socket, 1000, 'Host unpaired');
  }

  /** @param {Socket} socket @param {Session} session */
  #authenticate(socket, session) {
    this.options.saveSession?.(socket, session);
    this.#sessions.set(socket, session);
  }

  /** @param {object} frame */
  #broadcast(frame) {
    for (const client of this.#clients.values()) this.#send(client, frame);
  }

  /** @param {Socket | undefined} socket @param {object | string} frame */
  #send(socket, frame) {
    if (!socket || socket.readyState !== OPEN) return false;
    if ((socket.bufferedAmount ?? 0) >= 2 * MAX_FRAME_BYTES) {
      this.#close(socket, 1013, 'Relay peer is too slow');
      return false;
    }
    try {
      socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
      return true;
    } catch {
      this.#close(socket, 1011, 'Relay error');
      return false;
    }
  }

  /** @param {Socket} socket @param {number} status @param {string} code @param {string} message */
  #reject(socket, status, code, message) {
    this.#send(socket, { t: 'error', code, message });
    this.#close(socket, status, message);
  }

  /** @param {Socket} socket @param {number} code @param {string} reason */
  #close(socket, code, reason) {
    if (socket.readyState === OPEN) {
      this.options.saveSession?.(socket, null);
      socket.close(code, reason);
    }
    this.disconnect(socket);
  }
}
