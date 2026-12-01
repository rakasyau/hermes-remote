/**
 * Platform-independent connection & multi-network failover helpers
 * (no React Native imports), shared between the mobile app and CLI scripts.
 */
import { cleanCode } from './pairing.ts';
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
    const host = new URL(url.replace(/^ws/i, 'http')).hostname.toLowerCase();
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
}): string {
  const cleanUrls = uniqueUrls(opts.urls);
  if (cleanUrls.length === 0) throw new Error('Minimal satu URL diperlukan untuk link pairing');
  const params = new URLSearchParams();
  params.set('urls', cleanUrls.join(','));
  params.set('url', cleanUrls[0]);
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
  if (urls.length === 0) throw new Error('link pairing tidak berisi url');
  const token = params.get('token') || '';
  const auth = params.get('auth');
  return {
    url: urls[0],
    urls,
    token,
    name: params.get('name') || undefined,
    hostId: params.get('hostId') || undefined,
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

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`gateway tidak menjawab dalam ${Math.round(timeoutMs / 1000)} detik (${url})`);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`tidak bisa menghubungi ${url}: ${message}`);
  } finally {
    clearTimeout(timer);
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
  };
  if (!data.token) throw new Error('Bridge tidak mengembalikan token');
  const urls = uniqueUrls([origin, ...(Array.isArray(data.urls) ? data.urls : [])]);
  return {
    hostId: String(data.hostId || origin),
    name: String(data.name || origin),
    token: data.token,
    urls: urls.length ? urls : [origin],
    authMode: data.authMode || 'bearer',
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

export type ProbeResult = HostStatus & {
  syncedUrls?: string[];
  syncedName?: string;
  syncedHostId?: string;
};

/** Probe all candidate URLs for a paired host in parallel and pick the fastest reachable route. */
export async function probeHost(
  config: GatewayConfig,
  token: string | null,
  timeoutMs = 3500,
): Promise<ProbeResult> {
  if (config.kind === 'local') {
    return {
      state: config.ticket ? 'online' : 'offline',
      via: 'local',
      checkedAt: Date.now(),
    };
  }

  const candidates = uniqueUrls([config.baseUrl, ...(config.urls || [])]);
  if (candidates.length === 0) {
    return { state: 'offline', checkedAt: Date.now(), detail: 'URL kosong' };
  }

  const probeOrigin = async (origin: string, limitMs: number): Promise<ProbeResult> => {
    const t0 = Date.now();
    const res = await fetchWithTimeout(`${origin}/health`, {}, limitMs);
    const latencyMs = Date.now() - t0;
    const data = await res.json().catch(() => null) as {
      service?: string;
      hostId?: string;
      name?: string;
      hermesActive?: boolean;
      hermesChecking?: boolean;
    } | null;

    if (data?.service === 'hermes-remote-bridge') {
      if (config.hostId && data.hostId && data.hostId !== config.hostId) {
        throw new Error('wrong host');
      }
      let syncedUrls: string[] | undefined;
      if (token || config.authMode === 'none') {
        try {
          const epRes = await fetchWithTimeout(
            `${origin}/api/auth/endpoints`,
            { method: 'GET', headers: buildAuthHeaders(config.authMode, token) },
            1500,
          );
          if (epRes.ok) {
            const ep = await epRes.json() as { urls?: string[] };
            if (Array.isArray(ep?.urls) && ep.urls.length > 0) {
              syncedUrls = uniqueUrls([origin, ...ep.urls]);
            }
          }
        } catch {
          // ignore endpoint sync failure during health check
        }
      }
      return {
        state: data.hermesActive === false && !data.hermesChecking ? 'hermes_stopped' : 'online',
        activeUrl: origin,
        via: classifyUrl(origin),
        latencyMs,
        checkedAt: Date.now(),
        syncedUrls,
        syncedName: data.name,
        syncedHostId: data.hostId,
      };
    }

    if (res.status < 500) {
      return {
        state: 'online',
        activeUrl: origin,
        via: classifyUrl(origin),
        latencyMs,
        checkedAt: Date.now(),
      };
    }
    throw new Error(`HTTP ${res.status}`);
  };

  try {
    return await probeOrigin(candidates[0], Math.min(1500, timeoutMs));
  } catch {
    if (candidates.length > 1) {
      try {
        return await Promise.any(candidates.slice(1).map((origin) => probeOrigin(origin, timeoutMs)));
      } catch {
        // fall through to offline
      }
    }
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
): Promise<DiscoveredHost | null> {
  if (!hostId) return null;
  const candidates = lanCandidatesForSubnet(localIp, port);
  const batchSize = 40;
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize);
    const results = await Promise.allSettled(
      batch.map(async (origin): Promise<DiscoveredHost | null> => {
        const res = await fetchWithTimeout(`${origin}/health`, {}, timeoutMs);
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
  timeoutMs = 45000,
): Promise<RpcSocket> {
  const origin = normalizeBaseUrl(baseUrl);
  const headers = buildAuthHeaders(authMode, token);

  const response = await fetchWithTimeout(`${origin}/api/auth/ws-ticket`, { method: 'POST', headers, body: '{}' }, timeoutMs);
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const hint = response.status === 401 || response.status === 403 ? ' — periksa token & mode auth' : '';
    throw new Error(`ws-ticket ditolak (${response.status})${hint}: ${body.slice(0, 160)}`);
  }
  const payload = await response.json() as { ticket?: string };
  if (!payload.ticket) throw new Error('gateway tidak mengembalikan socket ticket');
  return RpcSocket.connect(toWsUrl(origin), [PROTOCOL, ticketProtocol(payload.ticket)], timeoutMs);
}

/** Probe multi-network candidate URLs and connect using the fastest active route with fallback. */
export async function connectSmartRemote(
  config: GatewayConfig,
  token: string | null,
  timeoutMs = 45000,
): Promise<{ socket: RpcSocket; activeUrl: string; syncedUrls?: string[] }> {
  const candidates = uniqueUrls([config.baseUrl, ...(config.urls || [])]);
  if (candidates.length === 0) throw new Error('URL gateway kosong');

  let ordered = candidates;
  let syncedUrls: string[] | undefined;

  if (candidates.length > 1) {
    const probe = await probeHost(config, token, 3000);
    if (probe.syncedUrls) syncedUrls = probe.syncedUrls;
    if (probe.activeUrl) {
      ordered = [probe.activeUrl, ...candidates.filter((u) => u !== probe.activeUrl)];
    }
  }

  let firstError: Error | null = null;
  for (const origin of ordered) {
    try {
      const socket = await connectRemote(origin, config.authMode, token, timeoutMs);
      return { socket, activeUrl: origin, syncedUrls };
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      if (!firstError) firstError = err;
    }
  }
  throw firstError || new Error('Gagal terhubung ke semua jalur gateway');
}

/** Dial a gateway directly with a ticket from `hermes gateway attach --json` (same machine only). */
export async function connectLocal(wsUrl: string, ticket: string, timeoutMs = 15000): Promise<RpcSocket> {
  try {
    return await RpcSocket.connect(wsUrl, [PROTOCOL, ticketProtocol(ticket)], timeoutMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint = isLoopbackUrl(wsUrl)
      ? ' — URL 127.0.0.1 hanya bisa diakses dari komputer itu sendiri. Dari HP, jalankan `npm run bridge` di komputer lalu scan QR / masukkan kode pairing.'
      : '';
    throw new Error(`${message}. Ticket attach hanya sekali pakai & kedaluwarsa 30 detik${hint}`);
  }
}
