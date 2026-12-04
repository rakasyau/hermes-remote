/**
 * Host-side file operations through the paired bridge.
 * The phone sends only names/base64; the bridge writes under ~/.hermes/remote-uploads.
 */
import { getActiveGatewayRoute, getToken } from './gateways';
import { findDirectGatewayRoute } from './connect';
import { base64ToBytes, bytesToBase64 } from './e2ee';
import { getActiveRelayClient, getOrOpenRelayClient } from './relayClient';
import type { GatewayConfig } from './types';

export type HostEntry = { name: string; path: string; isDir: boolean };
export type HostDirListing = { path: string; parent: string | null; roots: string[]; entries: HostEntry[] };
export type HostUpload = { path: string; name: string; mime: string; size: number };

function headersFor(config: GatewayConfig, token: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.authMode === 'bearer' && token) headers.Authorization = `Bearer ${token}`;
  if (config.authMode === 'session' && token) headers['X-Hermes-Session-Token'] = token;
  return headers;
}

async function bridgeFetch<T>(
  config: GatewayConfig,
  path: string,
  { method, body }: { method: 'GET' | 'POST'; body?: string },
  timeoutMs = 8000,
): Promise<T> {
  const token = await getToken(config.id);
  const headers = headersFor(config, token);
  const route = getActiveGatewayRoute(config.id);
  const { relayUrl, hostId } = config;
  const relayOptions = relayUrl && hostId && token ? { relayUrl, hostId, token } : undefined;
  const activeRelay = getActiveRelayClient(config.id);
  const canUseRelay = Boolean(relayOptions);
  const requestRelay = async (): Promise<T> => {
    if (!relayOptions) throw new Error('Relay belum dikonfigurasi');
    const relay = activeRelay?.isOpen && activeRelay.matches(relayOptions)
      ? activeRelay : await getOrOpenRelayClient(config.id, { ...relayOptions, timeoutMs: 3500 });
    const response = await relay.httpRequest({
      method,
      path,
      headers,
      bodyBase64: body === undefined ? undefined : bytesToBase64(new TextEncoder().encode(body)),
      timeoutMs,
    });
    let data;
    try { data = JSON.parse(new TextDecoder().decode(base64ToBytes(response.bodyBase64))); } catch { /* report the HTTP status */ }
    return checkResponse<T>(response.status, data);
  };
  if (route?.via === 'relay' && activeRelay?.hostOnline && canUseRelay) return requestRelay();

  let origin: string;
  try {
    origin = await findDirectGatewayRoute(route?.activeUrl && route.via !== 'relay'
      ? { ...config, baseUrl: route.activeUrl, urls: [config.baseUrl, ...(config.urls || [])] }
      : config);
  } catch (error) {
    if (canUseRelay) return requestRelay();
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), method === 'GET' ? Math.min(3000, timeoutMs) : timeoutMs);
  let status: number;
  let data: { ok?: boolean; error?: string } | null;
  try {
    const response = await fetch(`${origin}${path}`, { method, headers, body, signal: controller.signal });
    status = response.status;
    data = await response.json().catch(() => null);
  } catch (error) {
    // A write can succeed even if its response is lost.
    if (method === 'GET' && canUseRelay) return requestRelay();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return checkResponse<T>(status, data);
}

function checkResponse<T>(status: number, data: { ok?: boolean; error?: string } | null | undefined): T {
  if (status < 200 || status >= 300 || !data || data.ok === false) {
    throw new Error(data?.error || `Bridge menolak permintaan (${status})`);
  }
  return data as T;
}

export async function listHostDirs(config: GatewayConfig, path?: string): Promise<HostDirListing> {
  const query = path ? `?path=${encodeURIComponent(path)}` : '';
  const data = await bridgeFetch<any>(config, `/api/host/dirs${query}`, { method: 'GET' });
  return {
    path: String(data.path || ''),
    parent: data.parent ? String(data.parent) : null,
    roots: Array.isArray(data.roots) ? data.roots.map(String) : [],
    entries: Array.isArray(data.entries) ? data.entries : [],
  };
}

export async function mkdirHostFolder(config: GatewayConfig, parent: string, name: string): Promise<string> {
  const data = await bridgeFetch<any>(config, '/api/host/mkdir', {
    method: 'POST',
    body: JSON.stringify({ parent, name }),
  });
  return String(data.path || '');
}

export async function uploadHostFile(
  config: GatewayConfig,
  file: { name: string; mime: string; base64: string },
): Promise<HostUpload> {
  const data = await bridgeFetch<any>(config, '/api/host/upload', {
    method: 'POST',
    body: JSON.stringify(file),
  }, 30000);
  return {
    path: String(data.path || ''),
    name: String(data.name || file.name),
    mime: String(data.mime || file.mime),
    size: Number(data.size || 0),
  };
}
