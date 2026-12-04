import { startHeartbeat } from './heartbeat.ts';

export type RpcFrame = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: any;
};

export type RpcTransport = {
  send(data: string): void;
  close(): void;
  isOpen(): boolean;
  onMessage?: (data: string) => void;
  onClose?: () => void;
};

export type RpcHeartbeatOptions = { enabled?: boolean; intervalMs?: number; deadlineMs?: number };

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type FrameListener = (frame: RpcFrame) => void;
const OPEN = 1;

export class RpcSocket {
  private transport: RpcTransport;
  private heartbeat: RpcHeartbeatOptions;
  private nextId = 1;
  private heartbeatSequence = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Set<FrameListener>();
  private closeListeners = new Set<() => void>();
  private closed = false;
  private lastLivenessAt = Date.now();
  private stopHeartbeat?: () => void;
  private heartbeatSupported = false;
  private replayEpoch: string | null = null;
  private workingSessions = new Set<string>();
  private probeFailures = 0;
  private verifying?: Promise<boolean>;
  private reprobe?: ReturnType<typeof setTimeout>;
  /** @deprecated use onClosed(); kept for callers that assign a single handler */
  public onClose?: () => void;

  private constructor(transport: RpcTransport, heartbeat: RpcHeartbeatOptions = {}) {
    this.transport = transport;
    this.heartbeat = heartbeat;
    transport.onClose = () => this.handleClose();
    transport.onMessage = (text) => this.handleFrame(text);
    this.updateHeartbeat();
  }

  private handleFrame(text: string) {
    let frame: RpcFrame;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!frame || typeof frame !== 'object') return;
    this.lastLivenessAt = Date.now();
    this.probeFailures = 0;
    clearTimeout(this.reprobe);
    this.reprobe = undefined;
    if (frame.method === 'event') {
      const event = frame.params;
      if (event?.type === 'gateway.ready') {
        this.replayEpoch = event.payload?.replay_epoch ?? null;
        this.heartbeatSupported = event.payload?.heartbeat === true;
        this.updateHeartbeat();
      }
      if (typeof event?.session_id === 'string') {
        if (event.type === 'message.start') this.workingSessions.add(event.session_id);
        if (event.type === 'message.complete' || event.type === 'message.error') this.workingSessions.delete(event.session_id);
      }
    }
    const isResponse = frame.method === undefined && (frame.result !== undefined || frame.error !== undefined);
    if (isResponse && typeof frame.id === 'string' && frame.id.startsWith('hb-')) return;
    const entry = isResponse && typeof frame.id === 'number' ? this.pending.get(frame.id) : undefined;
    if (entry && typeof frame.id === 'number') {
      this.pending.delete(frame.id);
      clearTimeout(entry.timer);
      if (frame.error) {
        entry.reject(Object.assign(new Error(frame.error.message || JSON.stringify(frame.error)), { code: frame.error.code }));
      } else {
        entry.resolve(frame.result);
      }
      return;
    }
    for (const listener of [...this.listeners]) {
      try { listener(frame); } catch (error) { console.warn('[hermes] frame listener failed', error); }
    }
  }

  private updateHeartbeat() {
    const enabled = this.heartbeat.enabled ?? this.heartbeatSupported;
    if (!enabled) {
      this.stopHeartbeat?.();
      this.stopHeartbeat = undefined;
      return;
    }
    if (this.stopHeartbeat || this.closed) return;
    this.stopHeartbeat = startHeartbeat({
      ...this.heartbeat,
      lastLivenessAt: () => this.lastLivenessAt,
      ping: () => this.send({ jsonrpc: '2.0', id: `hb-${++this.heartbeatSequence}`, method: 'gateway.ping', params: {} }),
      close: () => this.close(),
    });
  }

  private handleClose() {
    if (this.closed) return;
    this.closed = true;
    this.stopHeartbeat?.();
    clearTimeout(this.reprobe);
    this.transport.onMessage = undefined;
    this.transport.onClose = undefined;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('koneksi gateway terputus'));
    }
    this.pending.clear();
    this.onClose?.();
    for (const listener of [...this.closeListeners]) listener();
  }

  static fromTransport(transport: RpcTransport, options?: RpcHeartbeatOptions): RpcSocket {
    return new RpcSocket(transport, options);
  }

  static connect(url: string, protocols: string[], timeoutMs = 15000, signal?: AbortSignal): Promise<RpcSocket> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) throw new Error('WebSocket connect aborted');
      const ws = new WebSocket(url, protocols);
      let settled = false;
      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const fail = (message: string) => {
        if (settled) return;
        cleanup();
        try { ws.close(); } catch {}
        reject(new Error(message));
      };
      const abort = () => fail('WebSocket connect aborted');
      const timer = setTimeout(() => fail(`websocket connect timed out (${url})`), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      ws.onopen = () => {
        if (settled) return;
        cleanup();
        const transport: RpcTransport = {
          send: (data) => ws.send(data),
          close: () => ws.close(),
          isOpen: () => ws.readyState === OPEN,
        };
        ws.onmessage = (event) => transport.onMessage?.(String(event.data));
        ws.onclose = () => transport.onClose?.();
        resolve(RpcSocket.fromTransport(transport));
      };
      ws.onerror = (event: any) => {
        const detail = event?.message ? `: ${event.message}` : '';
        fail(`websocket error${detail} (${url})`);
      };
      ws.onclose = (event) => {
        const code = event?.code ? ` code ${event.code}` : '';
        const reason = event?.reason ? ` ${event.reason}` : '';
        fail(`websocket ditutup sebelum terbuka${code}${reason}`);
      };
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.transport.isOpen();
  }

  getReplayEpoch(): string | null { return this.replayEpoch; }
  getHeartbeatSupported(): boolean { return this.heartbeatSupported; }

  async pingAlive(timeoutMs = 3500): Promise<boolean> {
    if (!this.isOpen) return false;
    const startedAt = Date.now();
    const fallbackBudget = this.heartbeatSupported ? 0 : Math.min(1000, Math.floor(timeoutMs / 2));
    try {
      await this.request('gateway.ping', {}, timeoutMs - fallbackBudget);
      return this.isOpen;
    } catch (error) {
      // A JSON-RPC error (including -32601) is an acknowledgement from the gateway.
      if (!this.isOpen) return false;
      if (error instanceof Error && 'code' in error) return true;
      const remaining = timeoutMs - (Date.now() - startedAt);
      if (fallbackBudget <= 0 || remaining <= 0) return false;
      try {
        await this.request('runtime.describe', {}, remaining);
        return this.isOpen;
      } catch (fallbackError) {
        return this.isOpen && fallbackError instanceof Error && 'code' in fallbackError;
      }
    }
  }

  verifyAlive(timeoutMs = 3500, { isBusy, consecutiveFailures }: {
    isBusy?: boolean;
    consecutiveFailures?: number;
  } = {}): Promise<boolean> {
    if (!this.isOpen) return Promise.resolve(false);
    if (this.verifying) return this.verifying;
    const lastAlive = this.lastLivenessAt;
    this.verifying = this.pingAlive(timeoutMs).then((alive) => {
      if (!this.isOpen) return false;
      if (alive || this.lastLivenessAt > lastAlive) return true;
      this.probeFailures = consecutiveFailures ?? this.probeFailures + 1;
      if ((isBusy ?? this.workingSessions.size > 0) && this.probeFailures < 2) {
        this.reprobe ??= setTimeout(() => {
          this.reprobe = undefined;
          void this.verifyAlive(timeoutMs, { isBusy });
        }, 3000);
        return true;
      }
      this.close();
      return false;
    }).finally(() => { this.verifying = undefined; });
    return this.verifying;
  }

  private send(frame: RpcFrame, onError?: (error: unknown) => void): void {
    if (!this.isOpen) throw new Error('koneksi gateway terputus');
    const data = JSON.stringify(frame);
    try {
      this.transport.send(data);
    } catch (error) {
      onError?.(error);
      this.close();
      throw error;
    }
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 30000): Promise<any> {
    if (!this.isOpen) return Promise.reject(new Error('koneksi gateway terputus'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params }, reject);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  /** Answer a server-initiated request frame (approval, clarify, sudo, secret, ...). */
  respond(id: number | string, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result });
  }

  /** Reject a server-initiated request this client cannot handle, so the gateway does not wait. */
  respondError(id: number | string, code: number, message: string): void {
    if (!this.isOpen) return;
    this.send({ jsonrpc: '2.0', id, error: { code, message } });
  }

  onFrame(listener: FrameListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  onClosed(listener: () => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  close(): void {
    try { this.transport.close(); } catch {}
    this.handleClose();
  }
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
