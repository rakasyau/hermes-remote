import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { classifyUrl, uniqueUrls } from './connect';
import { connectGateway, loadGateways, probeGateway, saveGateways, setToken } from './gateways';
import { RpcSocket } from './rpc';
import type { GatewayConfig, HostStatus } from './types';

type GatewayContextValue = {
  gateways: GatewayConfig[];
  statuses: Record<string, HostStatus>;
  ready: boolean;
  activeId: string | null;
  activeGateway: GatewayConfig | null;
  error: string | null;
  addGateway: (config: GatewayConfig, token?: string) => Promise<string>;
  removeGateway: (id: string) => Promise<void>;
  selectGateway: (id: string) => void;
  setGatewayProfile: (id: string, profile?: string) => Promise<void>;
  connect: (id: string) => Promise<RpcSocket>;
  disconnect: (id: string) => void;
  getConnection: (id: string) => RpcSocket | null;
  refreshStatuses: () => Promise<void>;
  clearError: () => void;
};

const GatewayContext = createContext<GatewayContextValue | null>(null);

export function GatewayProvider({ children }: { children: React.ReactNode }) {
  const [gateways, setGateways] = useState<GatewayConfig[]>([]);
  const [statuses, setStatuses] = useState<Record<string, HostStatus>>({});
  const [ready, setReady] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gatewaysRef = useRef<GatewayConfig[]>([]);
  const connections = useRef(new Map<string, RpcSocket>());
  const inflight = useRef(new Map<string, Promise<RpcSocket>>());
  const probingRef = useRef(false);

  const commit = useCallback(async (next: GatewayConfig[]) => {
    gatewaysRef.current = next;
    setGateways(next);
    await saveGateways(next);
  }, []);

  const mergeEndpoints = useCallback(async (id: string, activeUrl?: string, syncedUrls?: string[]) => {
    const current = gatewaysRef.current.find((g) => g.id === id);
    if (!current) return;
    const mergedUrls = uniqueUrls([activeUrl, ...(syncedUrls || []), current.baseUrl, ...(current.urls || [])]);
    const nextBase = activeUrl || current.baseUrl;
    const sameBase = nextBase === current.baseUrl;
    const sameUrls =
      mergedUrls.length === (current.urls || []).length &&
      mergedUrls.every((u, idx) => u === current.urls?.[idx]);
    if (sameBase && sameUrls) return;
    await commit(
      gatewaysRef.current.map((g) => (g.id === id ? { ...g, baseUrl: nextBase, urls: mergedUrls } : g)),
    );
  }, [commit]);

  const refreshStatuses = useCallback(async () => {
    if (probingRef.current) return;
    const list = gatewaysRef.current;
    if (list.length === 0) return;

    probingRef.current = true;
    setStatuses((prev) => {
      const next = { ...prev };
      for (const g of list) {
        if (!next[g.id]) next[g.id] = { state: 'checking' };
      }
      return next;
    });

    try {
      await Promise.all(
        list.map(async (gateway) => {
          const result = await probeGateway(gateway);
          setStatuses((prev) => ({
            ...prev,
            [gateway.id]: {
              state: result.state,
              activeUrl: result.activeUrl,
              via: result.via,
              latencyMs: result.latencyMs,
              checkedAt: result.checkedAt,
              detail: result.detail,
            },
          }));
          if (result.activeUrl || result.syncedUrls) {
            await mergeEndpoints(gateway.id, result.activeUrl, result.syncedUrls);
          }
        }),
      );
    } finally {
      probingRef.current = false;
    }
  }, [mergeEndpoints]);

  useEffect(() => {
    loadGateways()
      .then((list) => {
        gatewaysRef.current = list;
        setGateways(list);
        setActiveId((current) => (current && list.some((g) => g.id === current) ? current : (list[0]?.id ?? null)));
      })
      .catch((e) => setError(String(e)))
      .finally(() => setReady(true));
    const sockets = connections.current;
    return () => {
      for (const socket of sockets.values()) socket.close();
      sockets.clear();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    refreshStatuses().catch(() => {});
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') refreshStatuses().catch(() => {});
    });
    const timer = setInterval(() => {
      refreshStatuses().catch(() => {});
    }, 15000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [ready, refreshStatuses]);

  const addGateway = useCallback(async (config: GatewayConfig, token?: string): Promise<string> => {
    const existing = config.hostId
      ? gatewaysRef.current.find((g) => g.hostId === config.hostId)
      : undefined;
    const effectiveId = existing?.id || config.id;
    const mergedUrls = config.kind === 'remote'
      ? uniqueUrls([config.baseUrl, ...(config.urls || []), existing?.baseUrl, ...(existing?.urls || [])])
      : undefined;

    const merged: GatewayConfig = {
      ...existing,
      ...config,
      id: effectiveId,
      urls: mergedUrls && mergedUrls.length ? mergedUrls : config.urls,
    };

    if (token !== undefined) await setToken(effectiveId, token || null);
    await commit([...gatewaysRef.current.filter((g) => g.id !== effectiveId), merged]);
    setActiveId(effectiveId);
    // Probe immediately so the card reflects live status right away
    probeGateway(merged)
      .then((res) => {
        setStatuses((prev) => ({
          ...prev,
          [effectiveId]: {
            state: res.state,
            activeUrl: res.activeUrl,
            via: res.via,
            latencyMs: res.latencyMs,
            checkedAt: res.checkedAt,
            detail: res.detail,
          },
        }));
      })
      .catch(() => {});
    return effectiveId;
  }, [commit]);

  const removeGateway = useCallback(async (id: string) => {
    connections.current.get(id)?.close();
    connections.current.delete(id);
    const next = gatewaysRef.current.filter((g) => g.id !== id);
    await commit(next);
    await setToken(id, null);
    setStatuses((prev) => {
      const { [id]: _removed, ...rest } = prev;
      return rest;
    });
    setActiveId((current) => (current === id ? (next[0]?.id ?? null) : current));
  }, [commit]);

  const selectGateway = useCallback((id: string) => {
    setActiveId(id);
  }, []);

  const setGatewayProfile = useCallback(async (id: string, profile?: string) => {
    const clean = profile?.trim() || undefined;
    await commit(gatewaysRef.current.map((g) => (g.id === id ? { ...g, profile: clean } : g)));
  }, [commit]);

  const connect = useCallback(async (id: string) => {
    const existing = connections.current.get(id);
    if (existing?.isOpen) return existing;
    if (existing) connections.current.delete(id);
    const pending = inflight.current.get(id);
    if (pending) return pending;
    const config = gatewaysRef.current.find((g) => g.id === id);
    if (!config) throw new Error('gateway tidak ditemukan');
    setError(null);
    const attempt = (async () => {
      try {
        const { socket, activeUrl, syncedUrls } = await connectGateway(config);
        socket.onClosed(() => {
          if (connections.current.get(id) === socket) connections.current.delete(id);
        });
        connections.current.set(id, socket);
        setActiveId(id);
        setStatuses((prev) => ({
          ...prev,
          [id]: {
            state: 'online',
            activeUrl: activeUrl || config.baseUrl,
            via: classifyUrl(activeUrl || config.baseUrl),
            checkedAt: Date.now(),
          },
        }));
        if (config.kind === 'local' && config.ticket) {
          const { ticket: _used, ...rest } = config;
          await commit(gatewaysRef.current.map((g) => (g.id === id ? rest : g)));
        } else if (activeUrl || syncedUrls) {
          await mergeEndpoints(id, activeUrl, syncedUrls);
        }
        return socket;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        throw e;
      } finally {
        inflight.current.delete(id);
      }
    })();
    inflight.current.set(id, attempt);
    return attempt;
  }, [commit, mergeEndpoints]);

  const disconnect = useCallback((id: string) => {
    connections.current.get(id)?.close();
    connections.current.delete(id);
    setActiveId((current) => (current === id ? null : current));
  }, []);

  const getConnection = useCallback((id: string) => {
    const socket = connections.current.get(id);
    return socket?.isOpen ? socket : null;
  }, []);
  const clearError = useCallback(() => setError(null), []);

  const activeGateway = useMemo(
    () => gateways.find((g) => g.id === activeId) ?? gateways[0] ?? null,
    [gateways, activeId],
  );

  const value = useMemo(() => ({
    gateways, statuses, ready, activeId, activeGateway, error,
    addGateway, removeGateway, selectGateway, setGatewayProfile,
    connect, disconnect, getConnection, refreshStatuses, clearError,
  }), [gateways, statuses, ready, activeId, activeGateway, error, addGateway, removeGateway, selectGateway, setGatewayProfile, connect, disconnect, getConnection, refreshStatuses, clearError]);

  return <GatewayContext.Provider value={value}>{children}</GatewayContext.Provider>;
}

export function useGateways(): GatewayContextValue {
  const ctx = useContext(GatewayContext);
  if (!ctx) throw new Error('useGateways must be used inside GatewayProvider');
  return ctx;
}
