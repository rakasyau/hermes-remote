export type RpcFrame = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: any;
};

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type FrameListener = (frame: RpcFrame) => void;

const OPEN = 1;

/** Minimal JSON-RPC 2.0 client for the `hermes-gateway-v1` WebSocket. */
export class RpcSocket {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<FrameListener>();
  private closeListeners = new Set<() => void>();
  private closed = false;
  /** @deprecated use onClosed(); kept for callers that assign a single handler */
  public onClose?: () => void;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event: any) => {
      let frame: RpcFrame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const isResponse = frame.method === undefined && (frame.result !== undefined || frame.error !== undefined);
      if (isResponse && typeof frame.id === 'number' && this.pending.has(frame.id)) {
        const entry = this.pending.get(frame.id)!;
        this.pending.delete(frame.id);
        clearTimeout(entry.timer);
        if (frame.error) {
          entry.reject(new Error(frame.error.message || JSON.stringify(frame.error)));
        } else {
          entry.resolve(frame.result);
        }
        return;
      }
      for (const listener of [...this.listeners]) {
        try { listener(frame); } catch (error) { console.warn('[hermes] frame listener failed', error); }
      }
    };
    ws.onerror = () => { /* the close event that follows does the cleanup */ };
    ws.onclose = () => this.handleClose();
  }

  private handleClose() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('koneksi gateway terputus'));
    }
    this.pending.clear();
    this.onClose?.();
    for (const listener of [...this.closeListeners]) listener();
  }

  static connect(url: string, protocols: string[], timeoutMs = 15000): Promise<RpcSocket> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url, protocols);
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(new Error(message));
      };
      const timer = setTimeout(() => fail(`websocket connect timed out (${url})`), timeoutMs);
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new RpcSocket(ws));
      };
      ws.onerror = (event: any) => {
        const detail = event?.message ? `: ${event.message}` : '';
        fail(`websocket error${detail} (${url})`);
      };
      ws.onclose = (event: any) => {
        const code = event?.code ? ` code ${event.code}` : '';
        const reason = event?.reason ? ` ${event.reason}` : '';
        fail(`websocket ditutup sebelum terbuka${code}${reason}`);
      };
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.ws.readyState === OPEN;
  }

  async verifyAlive(timeoutMs = 3500): Promise<boolean> {
    if (!this.isOpen) return false;
    try {
      await this.request('runtime.describe', {}, timeoutMs);
      return true;
    } catch {
      this.close();
      return false;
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
        this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Answer a server-initiated request frame (approval, clarify, sudo, secret, ...). */
  respond(id: number | string, result: unknown): void {
    if (!this.isOpen) throw new Error('koneksi gateway terputus');
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, result }));
  }

  /** Reject a server-initiated request this client cannot handle, so the gateway does not wait. */
  respondError(id: number | string, code: number, message: string): void {
    if (!this.isOpen) return;
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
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
    try { this.ws.close(); } catch {}
    this.handleClose();
  }
}

export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
