import { Platform } from 'react-native';
import {
  connectLocal,
  connectSmartRemote,
  DEFAULT_BRIDGE_PORT,
  discoverHostById,
  directGatewayUrls,
  probeHost,
  uniqueUrls,
  type ProbeResult,
  type SmartConnection,
} from './connect';
import { closeRelayClient, setSecureRandomBytesProvider } from './relayClient';
import type { GatewayConfig, NetworkVia } from './types';

setSecureRandomBytesProvider(async (size) => {
  const { getRandomBytesAsync } = await import('expo-crypto');
  return getRandomBytesAsync(size);
});

export { mergeGatewayEndpoints, normalizeBaseUrl, parseAttachJson, parsePairingLink, PROTOCOL } from './connect';

const INDEX_KEY = 'hermes-remote.gateways.v1';
const tokenKey = (id: string) => `hermes-remote.token.${id}`;
const activeRoutes = new Map<string, { activeUrl?: string; via: NetworkVia }>();

export function getActiveGatewayRoute(id: string) {
  return activeRoutes.get(id);
}

export function setActiveGatewayRoute(id: string, route?: { activeUrl?: string; via: NetworkVia }): void {
  if (route) activeRoutes.set(id, route);
  else activeRoutes.delete(id);
}

/** expo-secure-store has no web implementation; the preview build uses localStorage. */
const store = {
  async get(key: string): Promise<string | null> {
    if (Platform.OS === 'web') return globalThis.localStorage?.getItem(key) ?? null;
    return (await import('expo-secure-store')).getItemAsync(key);
  },
  async set(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') { globalThis.localStorage?.setItem(key, value); return; }
    return (await import('expo-secure-store')).setItemAsync(key, value);
  },
  async remove(key: string): Promise<void> {
    if (Platform.OS === 'web') { globalThis.localStorage?.removeItem(key); return; }
    return (await import('expo-secure-store')).deleteItemAsync(key);
  },
};

export async function loadGateways(): Promise<GatewayConfig[]> {
  const raw = await store.get(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as GatewayConfig[]).filter((g) => g && g.id && g.baseUrl) : [];
  } catch {
    return [];
  }
}

export async function saveGateways(list: GatewayConfig[]): Promise<void> {
  await store.set(INDEX_KEY, JSON.stringify(list));
}

export async function setToken(id: string, token: string | null): Promise<void> {
  closeRelayClient(id);
  if (token) await store.set(tokenKey(id), token);
  else await store.remove(tokenKey(id));
}

export async function getToken(id: string): Promise<string | null> {
  return store.get(tokenKey(id));
}

async function localIpAddress(): Promise<string | null> {
  try { return await (await import('expo-network')).getIpAddressAsync(); } catch { return null; }
}

function bridgePortOf(urls: string[]): number {
  for (const raw of urls) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.port) {
        const num = Number(parsed.port);
        if (Number.isInteger(num) && num > 0 && num <= 65535) return num;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return DEFAULT_BRIDGE_PORT;
}

export async function probeGateway(config: GatewayConfig): Promise<ProbeResult> {
  const token = config.kind === 'remote' ? await getToken(config.id) : null;
  const direct = await probeHost(config, token);
  if (direct.state !== 'offline' || config.kind !== 'remote' || !config.hostId) {
    return direct;
  }
  const localIp = await localIpAddress();
  const port = bridgePortOf(directGatewayUrls(config));
  const found = await discoverHostById(config.hostId, localIp, port);
  if (!found) return direct;
  const refreshed = await probeHost(
    {
      ...config,
      baseUrl: found.origin,
      urls: uniqueUrls([found.origin, ...(config.urls || [])]),
    },
    token,
  );
  return refreshed.state === 'offline' ? direct : refreshed;
}

export async function connectGateway(
  config: GatewayConfig,
  signal?: AbortSignal,
): Promise<Omit<SmartConnection, 'activeUrl'> & { activeUrl?: string }> {
  if (config.kind === 'local') {
    if (!config.ticket) {
      throw new Error('Ticket attach sudah terpakai/kedaluwarsa. Jalankan lagi `hermes gateway attach --json` dan tambahkan ulang gateway ini.');
    }
    return { socket: await connectLocal(config.baseUrl, config.ticket, undefined, signal), via: 'local' };
  }
  const token = await getToken(config.id);
  if (config.authMode !== 'none' && !token) {
    throw new Error('Token belum diisi untuk gateway ini. Hapus lalu tambahkan lagi dengan token.');
  }
  try {
    return await connectSmartRemote(config, token, undefined, signal);
  } catch (primaryErr) {
    if (!config.hostId || signal?.aborted) throw primaryErr;
    const localIp = await localIpAddress();
    const port = bridgePortOf(directGatewayUrls(config));
    const found = await discoverHostById(config.hostId, localIp, port, undefined, signal);
    if (!found) throw primaryErr;
    const urls = uniqueUrls([found.origin, config.baseUrl, ...(config.urls || [])]);
    return connectSmartRemote({ ...config, baseUrl: found.origin, urls }, token, undefined, signal);
  }
}
