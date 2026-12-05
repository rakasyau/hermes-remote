/**
 * Platform-independent connection & multi-network failover helpers
 * (no React Native imports), shared between the mobile app and CLI scripts.
 */
import { base64ToBytes } from './e2ee.ts';
import { cleanCode } from './pairing.ts';
import { getActiveRelayClient, normalizeRelayUrl, RelayClientConnection, setActiveRelayClient } from './relayClient.ts';
import { RpcSocket } from './rpc.ts';
import type { AuthMode, GatewayConfig, HostStatus, NetworkVia } from './types.ts';

export const PROTOCOL = 'hermes-gateway-v1';
export const TICKET_PREFIX = 'hermes-gateway-ticket.';
export const PAIR_SCHEME = 'hermesremote://pair';
export const DEFAULT_BRIDGE_PORT = 8765;
export const ticketProtocol = (ticket: string) => `${TICKET_PREFIX}${ticket}`;

/**
 * Accepts what people actually paste: `192.168.1.5:8765`, `http://host/`,
 * `ws://host:8765/api/ws`, … and returns a clean http(s) origin.
 */
export function normalizeBaseUrl(raw: string): string {
  let value = raw.trim();
  if (!value) throw new Error('URL gateway kosong');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  value = value.replace(/^ws(s?):\/\//i, 'http$1://');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`URL tidak valid: ${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL harus http(s)://, ws(s):// atau host:port');
  }
  const path = parsed.pathname.replace(/\/api\/ws\/?$/, '').replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${path}`;
}

export function uniqueUrls(list: (string | undefined | null)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (!item || !item.trim()) continue;
    try {
      const normalized = normalizeBaseUrl(item);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    } catch {
      // ignore invalid entries
    }
  }
  return out;
}

export function toWsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '').replace(/^http/i, 'ws')}/api/ws`;
}

export function classifyUrl(url: string): NetworkVia {
  try {
    const parsed = new URL(url.replace(/^ws/i, 'http'));
    if (/\/relay\/client\/?$/.test(parsed.pathname)) return 'relay';
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '10.0.2.2') {
      return 'local';
    }
    if (host.endsWith('.ts.net')) return 'tailscale';
    const parts = host.split('.').map(Number);
    if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return 'tailscale';
      if (parts[0] === 192 && parts[1] === 168) return 'lan';
      if (parts[0] === 10) return 'lan';
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return 'lan';
    }
    return 'public';
  } catch {
    return 'public';
  }
}

export function isLoopbackUrl(url: string): boolean {
  return classifyUrl(url) === 'local';
}

export function buildPairingLink(opts: {
  urls: string[];
  token: string;
  name?: string;
  hostId?: string;
  auth?: AuthMode;
  relayUrl?: string;
}): string {
  const cleanUrls = uniqueUrls(opts.urls);
  const relayUrl = opts.relayUrl ? normalizeRelayUrl(opts.relayUrl) : undefined;
  if (cleanUrls.length === 0 && !relayUrl) throw new Error('Minimal satu URL diperlukan untuk link pairing');
  const params = new URLSearchParams();
  if (cleanUrls.length > 0) {
    params.set('urls', cleanUrls.join(','));
    params.set('url', cleanUrls[0]);
  }
  if (relayUrl) params.set('relay', relayUrl);
  params.set('token', opts.token);
  if (opts.name) params.set('name', opts.name);
  if (opts.hostId) params.set('hostId', opts.hostId);
  params.set('auth', opts.auth || 'bearer');
  return `${PAIR_SCHEME}?${params.toString()}`;
}

/**
 * Pairing link printed by `npm run bridge` / QR code:
 * `hermesremote://pair?urls=...&url=...&token=...&name=PC&hostId=...`.
 * Returns null when `raw` is not a pairing link.
 */
export function parsePairingLink(raw: string): {
  url: string;
  urls: string[];
  token: string;
  name?: string;
  hostId?: string;
  auth?: AuthMode;
  relayUrl?: string;
} | null {
  const value = raw.trim();
  if (!value.toLowerCase().startsWith('hermesremote://')) return null;
  const query = value.includes('?') ? value.slice(value.indexOf('?') + 1) : '';
  const params = new URLSearchParams(query);
  const multi = (params.get('urls') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const single = params.get('url') || '';
  const urls = uniqueUrls([...multi, single]);
  const relay = params.get('relay');
  const relayUrl = relay ? normalizeRelayUrl(relay) : undefined;
  const url = urls[0] || relayUrl;
  if (!url) throw new Error('link pairing tidak berisi url');
  const token = params.get('token') || '';
  const auth = params.get('auth');
  return {
    url,
    urls,
    token,
    name: params.get('name') || undefined,
    hostId: params.get('hostId') || undefined,
    ...(relayUrl ? { relayUrl } : {}),
    auth: auth === 'bearer' || auth === 'session' || auth === 'none' ? auth : undefined,
  };
}

/** Parse the JSON line printed by `hermes gateway attach --json`. */
export function parseAttachJson(raw: string): { baseUrl: string; ticket: string } {
  let data: any;
  try {
    data = JSON.parse(raw.trim().split(/\r?\n/).pop() || '{}');
  } catch {
    throw new Error('JSON attach tidak valid — tempel satu baris penuh dari `hermes gateway attach --json`');
  }
  const url = String(data.url || '');
  if (!/^wss?:\/\//.test(url)) throw new Error('attach JSON tidak berisi url ws://');
  const protocols: string[] = Array.isArray(data.protocols) ? data.protocols : [];
  const ticket = data.ticket
    ? String(data.ticket)
    : protocols.find((p) => p.startsWith(TICKET_PREFIX))?.slice(TICKET_PREFIX.length) || '';
  if (!ticket) throw new Error('attach JSON tidak berisi ticket');
  return { baseUrl: url, ticket };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (signal?.aborted) throw new Error(`Gateway request aborted (${url})`);
    if (controller.signal.aborted) throw new Error(`Gateway request timed out after ${timeoutMs} ms (${url})`);
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    throw new Error(`tidak bisa menghubungi ${url}: ${message}${cause}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function buildAuthHeaders(authMode: AuthMode, token: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authMode === 'bearer' && token) headers.Authorization = `Bearer ${token}`;
  if (authMode === 'session' && token) headers['X-Hermes-Session-Token'] = token;
  return headers;
}

export type PairRedeemResult = {
  hostId: string;
  name: string;
  token: string;
  urls: string[];
  authMode: AuthMode;
  relayUrl?: string;
};

/** Redeem a persistent pairing code against a known bridge origin. */
export async function redeemPairCode(
  baseUrl: string,
  code: string,
  timeoutMs = 6000,
): Promise<PairRedeemResult> {
  const origin = normalizeBaseUrl(baseUrl);
  const response = await fetchWithTimeout(
    `${origin}/api/auth/pair-code`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: cleanCode(code) }),
    },
    timeoutMs,
  );
  if (response.status === 401) {
    throw new Error('Kode pairing salah');
  }
  if (response.status === 429) {
    throw new Error('Terlalu banyak percobaan, tunggu sebentar');
  }
  if (!response.ok) {
    throw new Error(`Pairing gagal (${response.status})`);
  }
  const data = await response.json() as {
    hostId?: string;
    name?: string;
    token?: string;
    urls?: string[];
    authMode?: AuthMode;
    relayUrl?: string;
  };
  if (!data.token) throw new Error('Bridge tidak mengembalikan token');
  const urls = uniqueUrls([origin, ...(Array.isArray(data.urls) ? data.urls : [])]);
  return {
    hostId: String(data.hostId || origin),
    name: String(data.name || origin),
    token: data.token,
    urls: urls.length ? urls : [origin],
    authMode: data.authMode || 'bearer',
    ...(data.relayUrl ? { relayUrl: normalizeRelayUrl(data.relayUrl) } : {}),
  };
}

/**
 * Scan loopback/emulator/local Wi-Fi `/24` subnet for active Hermes Remote Bridges,
 * then redeem the 8-char LAN pairing code against the matching host.
 */
export async function discoverAndRedeemLanCode(
  code: string,
  localIp: string | null,
  port = DEFAULT_BRIDGE_PORT,
): Promise<PairRedeemResult> {
  const candidates: string[] = [`http://127.0.0.1:${port}`, `http://10.0.2.2:${port}`];
  const match = localIp?.trim().match(/^(\d+\.\d+\.\d+)\.(\d+)$/);
  if (match) {
    const subnet = match[1];
    const selfLast = Number(match[2]);
    for (let i = 1; i <= 254; i++) {
      if (i === selfLast) continue;
      candidates.push(`http://${subnet}.${i}:${port}`);
    }
  }

  const foundOrigins: string[] = [];
  const batchSize = 40;
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map(async (origin) => {
        const res = await fetchWithTimeout(`${origin}/health`, {}, 700);
        if (!res.ok) return null;
        const data = await res.json().catch(() => null) as { service?: string } | null;
        return data?.service === 'hermes-remote-bridge' ? origin : null;
      }),
    );
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) foundOrigins.push(r.value);
    }
  }

  if (foundOrigins.length === 0) {
    throw new Error(
      'Komputer Hermes tidak ditemukan di jaringan lokal. Pastikan Bridge aktif di komputer, atau gunakan Scan QR / Kode 15 karakter (lintas jaringan).',
    );
  }

  let lastErr: Error | null = null;
  for (const origin of foundOrigins) {
    try {
      return await redeemPairCode(origin, code);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr || new Error('Kode pairing tidak cocok dengan bridge mana pun di jaringan lokal');
}

type EndpointDetails = {
  syncedUrls?: string[];
  syncedRelayUrl?: string | null;
  syncedHostId?: string;
};

type EndpointSync = EndpointDetails & {
  endpointSync?: Promise<string[] | undefined>;
  endpointDetails?: Promise<EndpointDetails | undefined>;
};

export type ProbeResult = HostStatus & EndpointSync & { syncedName?: string };

type Route = { url: string; via: NetworkVia };
const ROUTE_STAGGER_MS = 150;
const ATTEMPT_BUDGET_MS = 15_000;
const CONNECT_BUDGET_MS = 18_000;
const HEALTH_BUDGET_MS = 4500;

export function directGatewayUrls(config: GatewayConfig): string[] {
  let relayUrl: string | undefined;
  try { if (config.relayUrl) relayUrl = normalizeRelayUrl(config.relayUrl); } catch { /* ignore malformed relay URL */ }
  return uniqueUrls([config.baseUrl, ...(config.urls || [])])
    .filter((url) => new URL(url).origin !== relayUrl && classifyUrl(url) !== 'relay');
}

export function mergeGatewayEndpoints(
  config: GatewayConfig,
  activeUrl?: string,
  syncedUrls?: string[],
  syncedRelayUrl?: string | null,
): GatewayConfig {
  const routes = directGatewayUrls(config).filter((url) => !syncedUrls || classifyUrl(url) !== 'lan');
  const urls = directGatewayUrls({ ...config, baseUrl: activeUrl ?? '', urls: [...(syncedUrls ?? []), ...routes] });
  const next = { ...config, urls };
  if (syncedRelayUrl === null) delete next.relayUrl;
  else if (syncedRelayUrl) next.relayUrl = syncedRelayUrl;
  next.urls = directGatewayUrls({ ...next, baseUrl: '' });
  next.baseUrl = next.urls[0] ?? next.relayUrl ?? '';
  return next;
}

function gatewayRoutes(config: GatewayConfig, token: string | null): Route[] {
  const routes = directGatewayUrls(config).map((url) => ({ url, via: classifyUrl(url) }));
  if (config.relayUrl && knownHostId(config) && token) {
    try { routes.push({ url: normalizeRelayUrl(config.relayUrl), via: 'relay' }); } catch { /* other routes can still work */ }
  }
  return routes;
}

function routeErrorPriority(error: Error, route: Route): number {
  const remote = route.via === 'local' ? 0 : 1;
  if (/wrong host|ws-ticket ditolak|unauthorized|certificate|TLS|SSL|relay closed \(44\d\d\)/i.test(error.message)) return 4 + remote;
  if (/timed out|host is offline|bridge health check failed/i.test(error.message)) return 2 + remote;
  return remote;
}

function raceRoutes<T>(
  routes: Route[],
  budgetMs: number,
  attempt: (route: Route, timeoutMs: number, signal: AbortSignal) => Promise<T>,
  discard?: (result: T) => void,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error('Gateway connection aborted'));
  if (!routes.length) return Promise.reject(new Error('URL gateway kosong'));
  return new Promise((resolve, reject) => {
    const hasNearbyRoute = routes.some(({ via }) => via === 'lan' || via === 'local');
    const controllers = routes.map(() => new AbortController());
    const timers: ReturnType<typeof setTimeout>[] = [];
    let failure: { error: Error; priority: number } | undefined;
    let remaining = routes.length;
    let finished = false;
    const stop = (winner = -1) => {
      finished = true;
      for (const timer of timers) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controllers.forEach((controller, index) => { if (index !== winner) controller.abort(); });
    };
    const abort = () => {
      stop();
      reject(new Error('Gateway connection aborted'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    timers.push(setTimeout(() => {
      stop();
      reject(new Error('Gateway connection timed out'));
    }, budgetMs));
    const startedAt = Date.now();
    routes.forEach((route, index) => {
      const controller = controllers[index];
      const start = () => {
        const timeoutMs = Math.min(ATTEMPT_BUDGET_MS, Math.max(1, budgetMs - (Date.now() - startedAt)));
        const fail = (cause: unknown) => {
          if (finished || controller.signal.aborted) return;
          const error = cause instanceof Error ? cause : new Error(String(cause));
          const priority = routeErrorPriority(error, route);
          if (!failure || priority > failure.priority) failure = { error, priority };
          if (--remaining === 0) {
            stop();
            reject(failure.error);
          }
        };
        const timer = setTimeout(() => {
          fail(new Error(`Gateway route timed out (${route.url})`));
          controller.abort();
        }, timeoutMs);
        timers.push(timer);
        void attempt(route, timeoutMs, controller.signal).then((result) => {
          if (finished || controller.signal.aborted) {
            discard?.(result);
            throw new Error('Gateway route timed out');
          }
          stop(index);
          resolve(result);
        }).catch(fail).finally(() => clearTimeout(timer));
      };
      if (hasNearbyRoute && route.via !== 'lan' && route.via !== 'local') {
        timers.push(setTimeout(start, Math.min(ROUTE_STAGGER_MS, Math.floor(budgetMs / 2))));
      } else {
        start();
      }
    });
  });
}

type BridgeHealth = {
  service?: string;
  hostId?: string;
  name?: string;
  hermesActive?: boolean;
  hermesChecking?: boolean;
  relayUrl?: unknown;
};

function knownHostId(config: GatewayConfig): string | undefined {
  // Earlier pair redemption used the origin as a placeholder if the bridge omitted hostId.
  return /^https?:\/\//i.test(config.hostId ?? '') ? undefined : config.hostId;
}

async function readBridgeHealth(origin: string, hostId: string | undefined, timeoutMs: number, signal?: AbortSignal) {
  const response = await fetchWithTimeout(`${origin}/health`, {}, timeoutMs, signal);
  const data = await response.json().catch(() => null) as BridgeHealth | null;
  if (!response.ok || data?.service !== 'hermes-remote-bridge') {
    if (!hostId && response.status < 500) return null;
    throw new Error(`Bridge health check failed (${response.status})`);
  }
  if (hostId && data.hostId !== hostId) throw new Error('Wrong host');
  return data;
}

export function findDirectGatewayRoute(config: GatewayConfig, timeoutMs = 1800): Promise<string> {
  const routes = directGatewayUrls(config).map((url) => ({ url, via: classifyUrl(url) }));
  return raceRoutes(routes, timeoutMs, async ({ url }, limit, signal) => {
    await readBridgeHealth(url, knownHostId(config), limit, signal);
    return url;
  });
}

function parseSyncedRelayUrl(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && value.trim()) {
    try { return normalizeRelayUrl(value); } catch { /* ignore invalid relay metadata */ }
  }
}

function syncEndpoints(config: GatewayConfig, token: string | null, origin: string, relayClient?: RelayClientConnection): EndpointSync {
  if (!token && config.authMode !== 'none') return {};
  const endpointDetails = (async (): Promise<EndpointDetails | undefined> => {
    try {
      const headers = buildAuthHeaders(config.authMode, token);
      const path = '/api/auth/endpoints';
      let data: { urls?: unknown; hostId?: unknown; relayUrl?: unknown };
      if (relayClient) {
        const res = await relayClient.httpRequest({ method: 'GET', path, headers, timeoutMs: 1500 });
        if (res.status !== 200) return undefined;
        data = JSON.parse(new TextDecoder().decode(base64ToBytes(res.bodyBase64)));
      } else {
        const res = await fetchWithTimeout(`${origin}${path}`, { method: 'GET', headers }, 1500);
        if (!res.ok) return undefined;
        data = await res.json();
      }
      if (!data || typeof data !== 'object') return;
      const hostId = typeof data.hostId === 'string' ? data.hostId.trim() : '';
      if (hostId && knownHostId(config) && hostId !== config.hostId) return;
      return {
        syncedUrls: Array.isArray(data.urls) ? uniqueUrls(data.urls.filter((url) => typeof url === 'string')) : undefined,
        syncedRelayUrl: parseSyncedRelayUrl(data.relayUrl),
        syncedHostId: hostId || undefined,
      };
    } catch { /* endpoint sync is optional */ }
  })();
  return { endpointDetails, endpointSync: endpointDetails.then((details) => details?.syncedUrls) };
}

/** Probe candidate routes without waiting for endpoint discovery. */
export async function probeHost(
  config: GatewayConfig,
  token: string | null,
  timeoutMs = 5500,
): Promise<ProbeResult> {
  if (config.kind === 'local') return { state: config.ticket ? 'online' : 'offline', via: 'local', checkedAt: Date.now() };
  try {
    const result = await raceRoutes<ProbeResult>(gatewayRoutes(config, token), timeoutMs, async ({ url, via }, limit, signal) => {
      const startedAt = Date.now();
      let health: BridgeHealth | null = null;
      if (via === 'relay') {
        const options = { relayUrl: url, hostId: config.hostId!, token: token!, timeoutMs: limit, signal };
        const active = getActiveRelayClient(config.id);
        const reusable = active?.matches(options) ? active : undefined;
        const relay = reusable ?? await RelayClientConnection.connect(options);
        const abort = () => { if (!reusable) relay.close(); };
        signal.addEventListener('abort', abort, { once: true });
        try {
          if (signal.aborted) throw new Error('Relay probe aborted');
          await relay.pingEndToEnd(Math.max(1, limit - (Date.now() - startedAt)), signal);
        } finally {
          signal.removeEventListener('abort', abort);
          if (!reusable) relay.close();
        }
      } else {
        health = await readBridgeHealth(url, knownHostId(config), limit, signal);
      }
      return {
        state: health?.hermesActive === false && !health.hermesChecking ? 'hermes_stopped' : 'online',
        activeUrl: url,
        via,
        latencyMs: Date.now() - startedAt,
        checkedAt: Date.now(),
        syncedName: health?.name,
        syncedHostId: health?.hostId,
      };
    });
    if (result.via !== 'relay' && result.activeUrl) Object.assign(result, syncEndpoints(config, token, result.activeUrl));
    return result;
  } catch {
    return { state: 'offline', checkedAt: Date.now(), detail: 'Tidak terjangkau' };
  }
}

export type DiscoveredHost = {
  origin: string;
  hermesActive: boolean;
  name?: string;
};

function lanCandidatesForSubnet(localIp: string | null, port: number): string[] {
  const candidates: string[] = [`http://127.0.0.1:${port}`, `http://10.0.2.2:${port}`];
  const match = localIp?.trim().match(/^(\d+\.\d+\.\d+)\.(\d+)$/);
  if (match) {
    const subnet = match[1];
    const selfLast = Number(match[2]);
    for (let i = 1; i <= 254; i++) {
      if (i === selfLast) continue;
      candidates.push(`http://${subnet}.${i}:${port}`);
    }
  }
  return candidates;
}

/**
 * Scan loopback / emulator / local `/24` subnet for a paired host matching `hostId`.
 * Lets previously paired phones reconnect automatically when the PC's DHCP IP changes after reboot.
 */
export async function discoverHostById(
  hostId: string,
  localIp: string | null,
  port = DEFAULT_BRIDGE_PORT,
  timeoutMs = 700,
  signal?: AbortSignal,
): Promise<DiscoveredHost | null> {
  if (!hostId) return null;
  const candidates = lanCandidatesForSubnet(localIp, port);
  const batchSize = 40;
  for (let i = 0; i < candidates.length; i += batchSize) {
    if (signal?.aborted) return null;
    const batch = candidates.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map(async (origin): Promise<DiscoveredHost | null> => {
        const res = await fetchWithTimeout(`${origin}/health`, {}, timeoutMs, signal);
        if (!res.ok) return null;
        const data = await res.json().catch(() => null) as {
          service?: string;
          hostId?: string;
          hermesActive?: boolean;
          hermesChecking?: boolean;
          name?: string;
        } | null;
        if (data?.service === 'hermes-remote-bridge' && data?.hostId === hostId) {
          return {
            origin,
            hermesActive: data.hermesActive !== false || Boolean(data.hermesChecking),
            name: data.name,
          };
        }
        return null;
      }),
    );
    if (signal?.aborted) return null;
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value) return r.value;
    }
  }
  return null;
}

/** `POST /api/auth/ws-ticket`, then dial `/api/ws` with the one-use ticket (Hermes webapp / bridge). */
export async function connectRemote(
  baseUrl: string,
  authMode: AuthMode,
  token: string | null,
  timeoutMs = 8000,
  signal?: AbortSignal,
): Promise<RpcSocket> {
  const origin = normalizeBaseUrl(baseUrl);
  const headers = buildAuthHeaders(authMode, token);
  const startedAt = Date.now();

  const response = await fetchWithTimeout(`${origin}/api/auth/ws-ticket`, { method: 'POST', headers, body: '{}' }, timeoutMs, signal);
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const hint = response.status === 401 || response.status === 403 ? ' — periksa token & mode auth' : '';
    throw new Error(`ws-ticket ditolak (${response.status})${hint}: ${body.slice(0, 160)}`);
  }
  const payload = await response.json() as { ticket?: string };
  if (!payload.ticket) throw new Error('gateway tidak mengembalikan socket ticket');
  const remaining = timeoutMs - (Date.now() - startedAt);
  if (remaining <= 0) throw new Error('Gateway route timed out');
  return RpcSocket.connect(toWsUrl(origin), [PROTOCOL, ticketProtocol(payload.ticket)], remaining, signal);
}

export type SmartConnection = EndpointSync & {
  socket: RpcSocket;
  activeUrl: string;
  via: NetworkVia;
  relayClient?: RelayClientConnection;
};

/** Race verified direct and relay routes with a short head start for the local network. */
export async function connectSmartRemote(
  config: GatewayConfig,
  token: string | null,
  timeoutMs = CONNECT_BUDGET_MS,
  signal?: AbortSignal,
): Promise<SmartConnection> {
  const result = await raceRoutes<SmartConnection>(gatewayRoutes(config, token), timeoutMs, async ({ url, via }, limit, signal) => {
    const startedAt = Date.now();
    const remaining = () => Math.max(1, limit - (Date.now() - startedAt));
    if (via === 'relay') {
      const options = { relayUrl: url, hostId: config.hostId!, token: token!, timeoutMs: limit, signal };
      const active = getActiveRelayClient(config.id);
      const reusable = active?.hostOnline && !active.hasRpc && active.matches(options) ? active : undefined;
      const relayClient = reusable ?? await RelayClientConnection.connect(options);
      try {
        const socket = RpcSocket.fromTransport(await relayClient.openRpcTransport(remaining(), signal));
        if (!socket.isOpen) throw new Error('Relay RPC closed');
        return { socket, activeUrl: url, via, relayClient };
      } catch (error) {
        if (!reusable) relayClient.close();
        throw error;
      }
    }
    const hostId = knownHostId(config);
    if (hostId) await readBridgeHealth(url, hostId, Math.min(HEALTH_BUDGET_MS, remaining()), signal);
    const socket = await connectRemote(url, config.authMode, token, remaining(), signal);
    return { socket, activeUrl: url, via };
  }, ({ socket, relayClient }) => {
    socket.close();
    if (relayClient && getActiveRelayClient(config.id) !== relayClient) relayClient.close();
  }, signal);

  if (signal?.aborted) {
    result.socket.close();
    if (result.relayClient && getActiveRelayClient(config.id) !== result.relayClient) result.relayClient.close();
    throw new Error('Gateway connection aborted');
  }
  const relay = result.relayClient;
  if (relay) {
    if (!getActiveRelayClient(config.id)?.hasRpc) setActiveRelayClient(config.id, relay);
    result.socket.onClosed(() => {
      if (getActiveRelayClient(config.id) !== relay) relay.close();
    });
  }
  return { ...result, ...syncEndpoints(config, token, result.activeUrl, result.relayClient) };
}

/** Verify pairing credentials against candidate direct/relay routes without keeping a probe session open. */
export async function testPairingConnection(
  config: GatewayConfig,
  token: string | null,
  timeoutMs = CONNECT_BUDGET_MS,
  verifyRuntime = false,
): Promise<EndpointDetails & { activeUrl: string; via: NetworkVia }> {
  const { activeUrl, via, endpointDetails, socket, relayClient } = await connectSmartRemote(config, token, timeoutMs);
  try {
    const health = via !== 'relay' && (!knownHostId(config) || !config.relayUrl)
      ? readBridgeHealth(activeUrl, knownHostId(config), Math.min(1500, timeoutMs)).catch(() => null)
      : undefined;
    if (verifyRuntime) await socket.request('runtime.describe', {}, 15_000);
    const [details, bridge] = await Promise.all([endpointDetails, health]);
    return {
      activeUrl,
      via,
      ...details,
      syncedHostId: details?.syncedHostId ?? (typeof bridge?.hostId === 'string' ? bridge.hostId.trim() || undefined : undefined),
      syncedRelayUrl: details?.syncedRelayUrl === undefined
        ? (parseSyncedRelayUrl(bridge?.relayUrl) ?? undefined)
        : details.syncedRelayUrl,
    };
  } finally {
    socket.close();
    relayClient?.close();
  }
}

/** Dial a gateway directly with a ticket from `hermes gateway attach --json` (same machine only). */
export async function connectLocal(wsUrl: string, ticket: string, timeoutMs = 15000, signal?: AbortSignal): Promise<RpcSocket> {
  try {
    return await RpcSocket.connect(wsUrl, [PROTOCOL, ticketProtocol(ticket)], timeoutMs, signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint = isLoopbackUrl(wsUrl)
      ? ' — URL 127.0.0.1 hanya bisa diakses dari komputer itu sendiri. Dari HP, jalankan `npm run bridge` di komputer lalu scan QR / masukkan kode pairing.'
      : '';
    throw new Error(`${message}. Ticket attach hanya sekali pakai & kedaluwarsa 30 detik${hint}`);
  }
}
