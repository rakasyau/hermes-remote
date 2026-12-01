import * as Network from 'expo-network';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  connectLocal,
  connectSmartRemote,
  DEFAULT_BRIDGE_PORT,
  discoverHostById,
  probeHost,
  uniqueUrls,
  type ProbeResult,
} from './connect';
import { RpcSocket } from './rpc';
import type { GatewayConfig } from './types';

export { normalizeBaseUrl, parseAttachJson, parsePairingLink, PROTOCOL } from './connect';

const INDEX_KEY = 'hermes-remote.gateways.v1';
const tokenKey = (id: string) => `hermes-remote.token.${id}`;

/** expo-secure-store has no web implementation; the preview build uses localStorage. */
const store = {
  async get(key: string): Promise<string | null> {
    if (Platform.OS === 'web') return globalThis.localStorage?.getItem(key) ?? null;
    return SecureStore.getItemAsync(key);
  },
  async set(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') { globalThis.localStorage?.setItem(key, value); return; }
    return SecureStore.setItemAsync(key, value);
  },
  async remove(key: string): Promise<void> {
    if (Platform.OS === 'web') { globalThis.localStorage?.removeItem(key); return; }
    return SecureStore.deleteItemAsync(key);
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
  if (token) await store.set(tokenKey(id), token);
  else await store.remove(tokenKey(id));
}

export async function getToken(id: string): Promise<string | null> {
  return store.get(tokenKey(id));
}

function bridgePortOf(urls: (string | undefined)[]): number {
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
  const localIp = await Network.getIpAddressAsync().catch(() => null);
  const port = bridgePortOf([config.baseUrl, ...(config.urls || [])]);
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
): Promise<{ socket: RpcSocket; activeUrl?: string; syncedUrls?: string[] }> {
  if (config.kind === 'local') {
    if (!config.ticket) {
      throw new Error('Ticket attach sudah terpakai/kedaluwarsa. Jalankan lagi `hermes gateway attach --json` dan tambahkan ulang gateway ini.');
    }
    return { socket: await connectLocal(config.baseUrl, config.ticket) };
  }
  const token = await getToken(config.id);
  if (config.authMode !== 'none' && !token) {
    throw new Error('Token belum diisi untuk gateway ini. Hapus lalu tambahkan lagi dengan token.');
  }
  try {
    return await connectSmartRemote(config, token);
  } catch (primaryErr) {
    if (!config.hostId) throw primaryErr;
    const localIp = await Network.getIpAddressAsync().catch(() => null);
    const port = bridgePortOf([config.baseUrl, ...(config.urls || [])]);
    const found = await discoverHostById(config.hostId, localIp, port);
    if (!found) throw primaryErr;
    const urls = uniqueUrls([found.origin, config.baseUrl, ...(config.urls || [])]);
    return connectSmartRemote({ ...config, baseUrl: found.origin, urls }, token);
  }
}
