/**
 * Host-side file operations through the paired bridge.
 * The phone sends only names/base64; the bridge writes under ~/.hermes/remote-uploads.
 */
import { getToken } from './gateways';
import { normalizeBaseUrl } from './connect';
import type { GatewayConfig } from './types';

export type HostEntry = { name: string; path: string; isDir: boolean };
export type HostDirListing = { path: string; parent: string | null; roots: string[]; entries: HostEntry[] };
export type HostUpload = { path: string; name: string; mime: string; size: number };

async function headersFor(config: GatewayConfig): Promise<Record<string, string>> {
  const token = await getToken(config.id);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.authMode === 'bearer' && token) headers.Authorization = `Bearer ${token}`;
  if (config.authMode === 'session' && token) headers['X-Hermes-Session-Token'] = token;
  return headers;
}

async function bridgeFetch<T>(
  config: GatewayConfig,
  path: string,
  init: RequestInit,
  timeoutMs = 8000,
): Promise<T> {
  const candidates = Array.from(new Set([config.baseUrl, ...(config.urls || [])].map((u) => normalizeBaseUrl(u))));
  let lastError: Error | null = null;
  for (const origin of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${origin}${path}`, {
        ...init,
        headers: { ...(await headersFor(config)), ...(init.headers || {}) },
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({})) as any;
      if (!response.ok || data?.ok === false) {
        throw new Error(data?.error || `Bridge menolak permintaan (${response.status})`);
      }
      return data as T;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('Bridge tidak terjangkau');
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
