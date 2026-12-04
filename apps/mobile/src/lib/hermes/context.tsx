import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { classifyUrl, uniqueUrls } from './connect';
import { connectGateway, loadGateways, probeGateway, saveGateways, setToken } from './gateways';
import type { RpcFrame, RpcSocket } from './rpc';
import type { GatewayConfig, GatewayConnectionState, HostStatus } from './types';

type GatewayFrameListener = (gatewayId: string, frame: RpcFrame) => void;

type GatewayContextValue = {
  gateways: GatewayConfig[];
  statuses: Record<string, HostStatus>;
  connectionStates: Record<string, GatewayConnectionState>;
  socketEpoch: number;
  ready: boolean;
  activeId: string | null;
  activeGateway: GatewayConfig | null;
  error: string | null;
  addGateway: (config: GatewayConfig, token?: string) => Promise<string>;
  removeGateway: (id: string) => Promise<void>;
  selectGateway: (id: string) => void;
  setGatewayProfile: (id: string, profile?: string) => Promise<void>;
  connect: (id: string) => Promise<RpcSocket>;
  ensureConnected: (id?: string) => Promise<RpcSocket | null>;
  subscribeGatewayFrames: (listener: GatewayFrameListener) => () => void;
  disconnect: (id: string) => void;
  getConnection: (id: string) => RpcSocket | null;
  refreshStatuses: () => Promise<void>;
  clearError: () => void;
};

const GatewayContext = createContext<GatewayContextValue | null>(null);
const RECONNECT_DELAYS = [1500, 3000, 6000, 12000, 12000];

export function GatewayProvider({ children }: { children: React.ReactNode }) {
  const [gateways, setGateways] = useState<GatewayConfig[]>([]);
  const [statuses, setStatuses] = useState<Record<string, HostStatus>>({});
  const [connectionStates, setConnectionStates] = useState<Record<string, GatewayConnectionState>>({});
  const [socketEpoch, setSocketEpoch] = useState(0);
  const [ready, setReady] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gatewaysRef = useRef<GatewayConfig[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const appStateRef = useRef(AppState.currentState);
  const connections = useRef(new Map<string, RpcSocket>());
  const inflight = useRef(new Map<string, Promise<RpcSocket>>());
  const frameListeners = useRef(new Set<GatewayFrameListener>());
  const manualDisconnects = useRef(new Set<string>());
  const retryTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const retryAttempts = useRef(new Map<string, number>());
  const probingRef = useRef(false);

  const selectGateway = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  const setConnectionState = useCallback((id: string, state: GatewayConnectionState) => {
    setConnectionStates((current) => current[id] === state ? current : { ...current, [id]: state });
  }, []);

  const clearRetry = useCallback((id: string) => {
    clearTimeout(retryTimers.current.get(id));
    retryTimers.current.delete(id);
    retryAttempts.current.delete(id);
  }, []);

  const subscribeGatewayFrames = useCallback((listener: GatewayFrameListener) => {
    frameListeners.current.add(listener);
    return () => { frameListeners.current.delete(listener); };
  }, []);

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
    let disposed = false;
    loadGateways()
      .then((list) => {
        if (disposed) return;
        gatewaysRef.current = list;
        setGateways(list);
        const current = activeIdRef.current;
        selectGateway(current && list.some((g) => g.id === current) ? current : (list[0]?.id ?? null));
      })
      .catch((e) => { if (!disposed) setError(String(e)); })
      .finally(() => { if (!disposed) setReady(true); });
    const sockets = connections.current;
    const pending = inflight.current;
    const timers = retryTimers.current;
    const attempts = retryAttempts.current;
    return () => {
      disposed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      attempts.clear();
      pending.clear();
      for (const [id, socket] of sockets) {
        sockets.delete(id);
        socket.close();
      }
    };
  }, [selectGateway]);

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
    manualDisconnects.current.delete(effectiveId);
    await commit([...gatewaysRef.current.filter((g) => g.id !== effectiveId), merged]);
    selectGateway(effectiveId);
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
  }, [commit, selectGateway]);

  const stopConnection = useCallback((id: string) => {
    manualDisconnects.current.add(id);
    clearRetry(id);
    inflight.current.delete(id);
    const socket = connections.current.get(id);
    connections.current.delete(id);
    socket?.close();
  }, [clearRetry]);

  const removeGateway = useCallback(async (id: string) => {
    stopConnection(id);
    const next = gatewaysRef.current.filter((g) => g.id !== id);
    const saved = commit(next);
    if (activeIdRef.current === id) selectGateway(next[0]?.id ?? null);
    setConnectionStates((prev) => {
      const { [id]: _removed, ...rest } = prev;
      return rest;
    });
    manualDisconnects.current.delete(id);
    await saved;
    await setToken(id, null);
    setStatuses((prev) => {
      const { [id]: _removed, ...rest } = prev;
      return rest;
    });
  }, [commit, selectGateway, stopConnection]);

  const setGatewayProfile = useCallback(async (id: string, profile?: string) => {
    const clean = profile?.trim() || undefined;
    await commit(gatewaysRef.current.map((g) => (g.id === id ? { ...g, profile: clean } : g)));
  }, [commit]);

  const openConnection = useCallback(async function open(id: string): Promise<RpcSocket> {
    function scheduleReconnect() {
      if (appStateRef.current !== 'active' || (activeIdRef.current ?? gatewaysRef.current[0]?.id) !== id
        || manualDisconnects.current.has(id) || retryTimers.current.has(id) || connections.current.has(id)) return;
      const attemptNumber = retryAttempts.current.get(id) ?? 0;
      const delay = RECONNECT_DELAYS[attemptNumber];
      if (delay === undefined) {
        setConnectionState(id, 'offline');
        return;
      }
      setConnectionState(id, 'reconnecting');
      retryTimers.current.set(id, setTimeout(() => {
        retryTimers.current.delete(id);
        if (appStateRef.current !== 'active' || (activeIdRef.current ?? gatewaysRef.current[0]?.id) !== id) {
          retryAttempts.current.delete(id);
          if (!inflight.current.has(id)) setConnectionState(id, 'offline');
          return;
        }
        retryAttempts.current.set(id, attemptNumber + 1);
        void open(id).catch(scheduleReconnect);
      }, delay));
    }

    const existing = connections.current.get(id);
    if (existing?.isOpen) return existing;
    if (existing) existing.close();
    const pending = inflight.current.get(id);
    if (pending) return pending;
    const config = gatewaysRef.current.find((g) => g.id === id);
    if (!config) throw new Error('gateway tidak ditemukan');
    const retrying = retryAttempts.current.has(id) || retryTimers.current.has(id);
    setConnectionState(id, retrying ? 'reconnecting' : 'connecting');
    setError(null);
    const attempt: Promise<RpcSocket> = Promise.resolve().then(async () => {
      try {
        const { socket, activeUrl, syncedUrls } = await connectGateway(config);
        if (inflight.current.get(id) !== attempt || !socket.isOpen) {
          socket.close();
          throw new Error('koneksi gateway terputus');
        }
        const unsubscribe = socket.onFrame((frame) => {
          for (const listener of [...frameListeners.current]) {
            try { listener(id, frame); } catch (error) { console.warn('[hermes] gateway frame listener failed', error); }
          }
        });
        socket.onClosed(() => {
          unsubscribe();
          if (connections.current.get(id) !== socket) return;
          connections.current.delete(id);
          setSocketEpoch((epoch) => epoch + 1);
          setConnectionState(id, 'offline');
          scheduleReconnect();
        });
        connections.current.set(id, socket);
        clearRetry(id);
        setConnectionState(id, 'connected');
        setSocketEpoch((epoch) => epoch + 1);
        setStatuses((prev) => ({
          ...prev,
          [id]: {
            state: 'online',
            activeUrl: activeUrl || config.baseUrl,
            via: classifyUrl(activeUrl || config.baseUrl),
            checkedAt: Date.now(),
          },
        }));
        try {
          if (config.kind === 'local' && config.ticket) {
            const { ticket: _used, ...rest } = config;
            await commit(gatewaysRef.current.map((g) => (g.id === id ? rest : g)));
          } else if (activeUrl || syncedUrls) {
            await mergeEndpoints(id, activeUrl, syncedUrls);
          }
        } catch (e) {
          if (connections.current.get(id) === socket) setError(String(e));
        }
        if (!socket.isOpen) throw new Error('koneksi gateway terputus');
        return socket;
      } catch (e) {
        if (inflight.current.get(id) === attempt) {
          setConnectionState(id, retryTimers.current.has(id) ? 'reconnecting' : 'offline');
          setError(e instanceof Error ? e.message : String(e));
        }
        throw e;
      } finally {
        if (inflight.current.get(id) === attempt) inflight.current.delete(id);
      }
    });
    inflight.current.set(id, attempt);
    return attempt;
  }, [clearRetry, commit, mergeEndpoints, setConnectionState]);

  const connect = useCallback(async (id: string) => {
    const existing = connections.current.get(id);
    if (existing?.isOpen) return existing;
    manualDisconnects.current.delete(id);
    const previouslyActive = activeIdRef.current;
    const socket = await openConnection(id);
    if (activeIdRef.current === previouslyActive) selectGateway(id);
    return socket;
  }, [openConnection, selectGateway]);

  const ensureConnected = useCallback(async (id?: string): Promise<RpcSocket | null> => {
    const targetId = id ?? activeIdRef.current ?? gatewaysRef.current[0]?.id;
    if (!targetId || manualDisconnects.current.has(targetId)) return null;
    const socket = connections.current.get(targetId);
    if (socket?.isOpen && await socket.verifyAlive(3500) && socket.isOpen) {
      setConnectionState(targetId, 'connected');
      return socket;
    }
    if (manualDisconnects.current.has(targetId) || !gatewaysRef.current.some((g) => g.id === targetId)) return null;
    try {
      return await openConnection(targetId);
    } catch {
      return null;
    }
  }, [openConnection, setConnectionState]);

  const targetId = activeId ?? gateways[0]?.id;
  useEffect(() => {
    if (ready && targetId) void ensureConnected(targetId);
  }, [ready, targetId, ensureConnected]);

  useEffect(() => {
    if (!ready) return;
    appStateRef.current = AppState.currentState;
    void refreshStatuses().catch(() => {});
    const sub = AppState.addEventListener('change', (nextState) => {
      const wasActive = appStateRef.current === 'active';
      appStateRef.current = nextState;
      if (nextState === 'active' && wasActive) return;
      for (const [id, timer] of retryTimers.current) {
        clearTimeout(timer);
        if (!inflight.current.has(id)) setConnectionState(id, 'offline');
      }
      retryTimers.current.clear();
      if (nextState !== 'active') return;
      retryAttempts.current.clear();
      void refreshStatuses().catch(() => {});
      void ensureConnected();
    });
    const timer = setInterval(() => {
      if (appStateRef.current === 'active') void refreshStatuses().catch(() => {});
    }, 15000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [ready, refreshStatuses, ensureConnected, setConnectionState]);

  const disconnect = useCallback((id: string) => {
    stopConnection(id);
    setConnectionState(id, 'idle');
    if (activeIdRef.current === id) selectGateway(null);
  }, [selectGateway, setConnectionState, stopConnection]);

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
    gateways, statuses, connectionStates, socketEpoch, ready, activeId, activeGateway, error,
    addGateway, removeGateway, selectGateway, setGatewayProfile,
    connect, ensureConnected, subscribeGatewayFrames, disconnect, getConnection, refreshStatuses, clearError,
  }), [gateways, statuses, connectionStates, socketEpoch, ready, activeId, activeGateway, error, addGateway, removeGateway, selectGateway, setGatewayProfile, connect, ensureConnected, subscribeGatewayFrames, disconnect, getConnection, refreshStatuses, clearError]);

  return <GatewayContext.Provider value={value}>{children}</GatewayContext.Provider>;
}

export function useGateways(): GatewayContextValue {
  const ctx = useContext(GatewayContext);
  if (!ctx) throw new Error('useGateways must be used inside GatewayProvider');
  return ctx;
}
