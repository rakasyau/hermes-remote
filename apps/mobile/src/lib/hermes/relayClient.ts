import { defaultRandomBytes, deriveRelayKeys, E2EESession } from './e2ee.ts';
import { startHeartbeat } from './heartbeat.ts';
import type { RpcTransport } from './rpc.ts';

export const RELAY_PROTOCOL = 'hermes-relay-v1';
/** Default public E2EE relay URL for Option 1 zero-config cross-network UX (opt out via `hermes remote relay off`). */
export const DEFAULT_RELAY_URL = 'https://hermes-remote-relay.rakasyauqiferdian.workers.dev';
const OPEN = 1;

let fallbackRandomBytes: ((size: number) => Promise<Uint8Array>) | undefined;

export function setSecureRandomBytesProvider(provider: (size: number) => Promise<Uint8Array>): void {
  fallbackRandomBytes = provider;
}

export async function secureRandomBytes(size: number): Promise<Uint8Array> {
  if (typeof globalThis.crypto?.getRandomValues === 'function') return defaultRandomBytes(size);
  if (fallbackRandomBytes) return fallbackRandomBytes(size);
  throw new Error('Secure CSPRNG (crypto.getRandomValues) is unavailable');
}

export function normalizeRelayUrl(raw: string): string {
  const url = new URL(raw.trim().replace(/^ws(s?):\/\//i, 'http$1://'));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid relay URL');
  }
  return url.origin;
}

export type RelayClientOptions = {
  relayUrl: string;
  hostId: string;
  token: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type RelayHttpRequest = {
  method: string;
  path: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
  timeoutMs?: number;
};

export type RelayHttpResponse = {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
};

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

function pendingCall<T>(timeoutMs: number, message: string, start: (call: Pending<T>) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    const call: Pending<T> = {
      resolve: (data) => { clearTimeout(timer); resolve(data); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    };
    try {
      start(call);
    } catch (error) {
      call.reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

class RelayRpcTransport implements RpcTransport {
  private relay: RelayClientConnection;
  private listener?: (data: string) => void;
  private queued: string[] = [];
  onClose?: () => void;
  opened = false;

  constructor(relay: RelayClientConnection) {
    this.relay = relay;
  }

  get onMessage() { return this.listener; }
  set onMessage(listener: ((data: string) => void) | undefined) {
    this.listener = listener;
    const queued = this.queued.splice(0);
    if (listener) for (const data of queued) listener(data);
  }

  receive(data: string) {
    if (this.listener) this.listener(data);
    else if (this.queued.length < 64) this.queued.push(data);
    else this.close();
  }

  send(data: string) { this.relay.sendRpc(this, data); }
  close() { this.relay.closeRpc(this); }
  isOpen() { return this.opened && this.relay.isOpen; }

  finish() {
    this.opened = false;
    this.queued = [];
    this.onClose?.();
  }
}

export class RelayClientConnection {
  private options: RelayClientOptions;
  private ws: WebSocket;
  readonly relayUrl: string;
  readonly hostId: string;
  connId: string | null = null;
  hostOnline = false;
  private session: E2EESession;
  private lastPongAt = Date.now();
  private stopHeartbeat?: () => void;
  private handshake?: Pending<RelayClientConnection>;
  private rpc?: RelayRpcTransport;
  private rpcOpening?: Pending<RpcTransport>;
  private lastPing = 0;
  private nextId = 0;
  private httpCalls = new Map<string, Pending<RelayHttpResponse>>();
  private pings = new Map<number, Pending<void>>();
  private closeListeners = new Set<(error: Error) => void>();
  private hostListeners = new Set<(online: boolean) => void>();
  private closed = false;

  private constructor(options: RelayClientOptions, prefix: Uint8Array, ws: WebSocket) {
    this.options = options;
    this.ws = ws;
    this.relayUrl = normalizeRelayUrl(options.relayUrl);
    this.hostId = options.hostId.trim();
    this.session = new E2EESession({ hostId: this.hostId, token: options.token, direction: 'c2h', randomBytes: () => prefix });
    ws.onopen = () => {
      try {
        const authToken = deriveRelayKeys(options.token, this.hostId).relayAuthToken;
        this.sendOuter(JSON.stringify({ t: 'client_hello', hostId: this.hostId, authToken }));
      } catch { /* sendOuter closes on failure */ }
    };
    ws.onmessage = (event) => this.handleMessage(event.data);
    ws.onclose = ({ code, reason }) => {
      this.finish(new Error(`Relay closed (${code})${reason ? `: ${reason}` : ''}`));
    };
  }

  static async connect(options: RelayClientOptions): Promise<RelayClientConnection> {
    const { token, signal, timeoutMs = 8000 } = options;
    const hostId = options.hostId.trim();
    const relayUrl = normalizeRelayUrl(options.relayUrl);
    if (signal?.aborted) throw new Error('Relay connection aborted');
    if (!hostId || !token.trim()) throw new Error('Relay requires hostId and a pairing token');
    const prefix = await secureRandomBytes(4);
    if (signal?.aborted) throw new Error('Relay connection aborted');
    const wsUrl = `${relayUrl.replace(/^http/, 'ws')}/relay/client?hostId=${encodeURIComponent(hostId)}`;
    const ws = new WebSocket(wsUrl, [RELAY_PROTOCOL]);
    const client = new RelayClientConnection({ ...options, relayUrl, hostId }, prefix, ws);
    const abort = () => client.close(new Error('Relay connection aborted'));
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return await pendingCall(timeoutMs, 'Relay handshake timed out', (call) => { client.handshake = call; });
    } catch (error) {
      client.close();
      throw error;
    } finally {
      client.handshake = undefined;
      signal?.removeEventListener('abort', abort);
    }
  }

  get isOpen(): boolean {
    return !this.closed && this.connId !== null && this.ws.readyState === OPEN;
  }

  get hasRpc(): boolean { return this.rpc !== undefined; }

  matches({ relayUrl, hostId, token }: RelayClientOptions): boolean {
    return this.relayUrl === normalizeRelayUrl(relayUrl) && this.hostId === hostId.trim() && this.options.token === token;
  }

  onHostOnline(listener: (online: boolean) => void): () => void {
    this.hostListeners.add(listener);
    return () => { this.hostListeners.delete(listener); };
  }

  onClose(listener: (error: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  private setHostOnline(online: boolean) {
    if (this.hostOnline === online) return;
    this.hostOnline = online;
    if (!online) this.rejectHostCalls(new Error('Relay host is offline'));
    for (const listener of this.hostListeners) {
      try { listener(online); } catch (error) { console.warn('[hermes] relay host listener failed', error); }
    }
  }

  private handleMessage(data: unknown) {
    if (this.closed || typeof data !== 'string') return;
    if (data === 'pong') {
      this.lastPongAt = Date.now();
      return;
    }
    try {
      const outer = JSON.parse(data);
      if (!outer || typeof outer !== 'object') return;
      if (outer.t === 'relay_ready' && this.connId === null) {
        if (outer.hostId !== this.hostId || typeof outer.connId !== 'string' || !outer.connId) {
          this.close(new Error('Invalid relay handshake'));
          return;
        }
        this.connId = outer.connId;
        this.setHostOnline(outer.hostOnline === true);
        this.lastPongAt = Date.now();
        this.stopHeartbeat = startHeartbeat({
          ping: () => this.sendOuter('ping'),
          close: () => this.close(new Error('Relay heartbeat timed out')),
          lastLivenessAt: () => this.lastPongAt,
        });
        this.handshake?.resolve(this);
      } else if (this.isOpen && outer.hostId === this.hostId && (outer.t === 'host_online' || outer.t === 'host_offline')) {
        const online = outer.t === 'host_online';
        if (online && this.hostOnline) this.rejectHostCalls(new Error('Relay host reconnected'));
        this.setHostOnline(online);
      } else if (this.isOpen && outer.t === 'e2ee_drop' && outer.reason === 'host_offline') {
        this.setHostOnline(false);
      } else if (this.isOpen && this.hostOnline && outer.t === 'e2ee') {
        this.receiveInner(this.session.openJson(outer));
      }
    } catch {
      // Invalid ciphertext and replayed frames cannot settle a pending request.
    }
  }

  private receiveInner(frame: any) {
    if (frame?.ch === 'rpc') {
      if (frame.op === 'opened' && this.rpc && this.rpcOpening) {
        this.rpc.opened = true;
        this.rpcOpening.resolve(this.rpc);
        this.rpcOpening = undefined;
      } else if (frame.op === 'frame' && typeof frame.data === 'string') {
        this.rpc?.receive(frame.data);
      } else if (frame.op === 'closed' || frame.op === 'error') {
        this.finishRpc(new Error(frame.message || frame.reason || `Relay RPC closed (${frame.status ?? frame.code ?? 'unknown'})`));
      }
    } else if (frame?.ch === 'http_res' && typeof frame.status === 'number' && typeof frame.bodyBase64 === 'string') {
      this.httpCalls.get(frame.id)?.resolve({ status: frame.status, headers: frame.headers ?? {}, bodyBase64: frame.bodyBase64 });
    } else if (frame?.ch === 'pong' && typeof frame.ts === 'number') {
      this.pings.get(frame.ts)?.resolve();
    }
  }

  private sendOuter(data: string) {
    try {
      this.ws.send(data);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private sendInner(frame: object) {
    if (!this.isOpen || !this.hostOnline) throw new Error('Relay host is offline');
    this.sendOuter(JSON.stringify({ t: 'e2ee', ...this.session.sealJson(frame) }));
  }

  async openRpcTransport(timeoutMs = 8000, signal?: AbortSignal): Promise<RpcTransport> {
    if (this.rpc) throw new Error('Relay RPC is already in use');
    if (!this.isOpen || !this.hostOnline) throw new Error('Relay host is offline');
    if (signal?.aborted) throw new Error('Relay RPC open aborted');
    const rpc = new RelayRpcTransport(this);
    this.rpc = rpc;
    const abort = () => this.rpcOpening?.reject(new Error('Relay RPC open aborted'));
    signal?.addEventListener('abort', abort, { once: true });
    try {
      return await pendingCall(timeoutMs, 'Relay RPC open timed out', (call) => {
        this.rpcOpening = call;
        this.sendInner({ ch: 'rpc', op: 'open', token: this.options.token });
      });
    } catch (error) {
      // There is no request ID on RPC open. A late acknowledgement must never open another socket.
      if (this.rpc === rpc) this.close();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  sendRpc(rpc: RpcTransport, data: string) {
    if (this.rpc !== rpc || !rpc.isOpen()) throw new Error('Relay RPC is closed');
    this.sendInner({ ch: 'rpc', op: 'frame', data });
  }

  closeRpc(rpc: RpcTransport) {
    if (this.rpc !== rpc || !this.rpc.opened) return;
    const current = this.rpc;
    current.finish();
    try { this.sendInner({ ch: 'rpc', op: 'close' }); } catch { this.close(); }
  }

  async httpRequest({ method, path, headers, bodyBase64, timeoutMs = 8000 }: RelayHttpRequest): Promise<RelayHttpResponse> {
    const id = String(++this.nextId);
    try {
      return await pendingCall(timeoutMs, 'Relay HTTP request timed out', (call) => {
        this.httpCalls.set(id, call);
        this.sendInner({ ch: 'http', id, method, path, headers, bodyBase64 });
      });
    } finally {
      this.httpCalls.delete(id);
    }
  }

  async pingEndToEnd(timeoutMs = 3500, signal?: AbortSignal): Promise<void> {
    const ts = this.lastPing = Math.max(Date.now(), this.lastPing + 1);
    const abort = () => this.pings.get(ts)?.reject(new Error('Relay ping aborted'));
    try {
      if (signal?.aborted) throw new Error('Relay ping aborted');
      signal?.addEventListener('abort', abort, { once: true });
      return await pendingCall(timeoutMs, 'Relay host ping timed out', (call) => {
        this.pings.set(ts, call);
        this.sendInner({ ch: 'ping', ts });
      });
    } finally {
      signal?.removeEventListener('abort', abort);
      this.pings.delete(ts);
    }
  }

  private finishRpc(error: Error) {
    this.rpcOpening?.reject(error);
    this.rpcOpening = undefined;
    const rpc = this.rpc;
    this.rpc = undefined;
    rpc?.finish();
  }

  private rejectHostCalls(error: Error) {
    this.finishRpc(error);
    for (const call of this.httpCalls.values()) call.reject(error);
    for (const call of this.pings.values()) call.reject(error);
    this.httpCalls.clear();
    this.pings.clear();
  }

  private finish(error: Error) {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat?.();
    this.handshake?.reject(error);
    this.rejectHostCalls(error);
    this.setHostOnline(false);
    for (const listener of this.closeListeners) {
      try { listener(error); } catch (cause) { console.warn('[hermes] relay close listener failed', cause); }
    }
    this.closeListeners.clear();
    this.hostListeners.clear();
  }

  close(error = new Error('Relay connection closed')) {
    this.finish(error);
    try { this.ws.close(); } catch {}
  }
}

type RelaySlot = {
  options?: RelayClientOptions;
  pending?: AbortController;
  connection: Promise<RelayClientConnection>;
  active?: RelayClientConnection;
};
const clients = new Map<string, RelaySlot>();

export function getActiveRelayClient(gatewayId: string): RelayClientConnection | undefined {
  const client = clients.get(gatewayId)?.active;
  return client?.isOpen ? client : undefined;
}

export function setActiveRelayClient(gatewayId: string, client: RelayClientConnection) {
  const old = clients.get(gatewayId);
  if (old?.active === client) return;
  clients.set(gatewayId, { active: client, connection: Promise.resolve(client) });
  client.onClose(() => {
    if (clients.get(gatewayId)?.active === client) clients.delete(gatewayId);
  });
  old?.pending?.abort();
  old?.active?.close();
}

export function getOrOpenRelayClient(gatewayId: string, options: RelayClientOptions): Promise<RelayClientConnection> {
  const slot = clients.get(gatewayId);
  if (slot?.active?.isOpen && slot.active.matches(options)) return slot.connection;
  if (slot?.options && normalizeRelayUrl(slot.options.relayUrl) === normalizeRelayUrl(options.relayUrl)
      && slot.options.hostId.trim() === options.hostId.trim() && slot.options.token === options.token) {
    return slot.connection;
  }
  closeRelayClient(gatewayId);
  const pending = new AbortController();
  const connection = RelayClientConnection.connect({ ...options, signal: pending.signal }).then((client) => {
    if (clients.get(gatewayId)?.pending !== pending) {
      client.close();
      throw new Error('Relay connection aborted');
    }
    setActiveRelayClient(gatewayId, client);
    return client;
  }).catch((error) => {
    if (clients.get(gatewayId)?.pending === pending) clients.delete(gatewayId);
    throw error;
  });
  clients.set(gatewayId, { options, connection, pending });
  return connection;
}

export function closeRelayClient(gatewayId: string): void {
  const slot = clients.get(gatewayId);
  clients.delete(gatewayId);
  slot?.pending?.abort();
  slot?.active?.close();
}
