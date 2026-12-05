import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { directGatewayUrls, uniqueUrls } from './connect';
import {
  connectGateway, getActiveGatewayRoute, loadGateways, mergeGatewayEndpoints, probeGateway,
  saveGateways, setActiveGatewayRoute, setToken,
} from './gateways';
import { createReconnectScheduler, subscribeToNetworkRecovery } from './reconnect';
import { closeRelayClient, setActiveRelayClient } from './relayClient';
import type { RpcFrame, RpcSocket } from './rpc';
import type { GatewayConfig, GatewayConnectionState, HostStatus, NetworkVia } from './types';

type GatewayFrameListener = (gatewayId: string, frame: RpcFrame) => void;

type GatewayContextValue = {
  gateways: GatewayConfig[];
  statuses: Record<string, HostStatus>;
  connectionStates: Record<string, GatewayConnectionState>;
  socketEpoch: number;
  ready: boolean;
  activeId: string | null;
  activeGateway: GatewayConfig | null;
  activeVia?: NetworkVia;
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
  getActiveVia: (id: string) => NetworkVia | undefined;
  refreshStatuses: () => Promise<void>;
  clearError: () => void;
};

const GatewayContext = createContext<GatewayContextValue | null>(null);
const getActiveVia = (id: string) => getActiveGatewayRoute(id)?.via;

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
  const inflight = useRef(new Map<string, { promise: Promise<RpcSocket>; controller: AbortController }>());
  const frameListeners = useRef(new Set<GatewayFrameListener>());
  const manualDisconnects = useRef(new Set<string>());
  const probeGeneration = useRef(0);
  const savedGateways = useRef(Promise.resolve());

  const selectGateway = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  const setConnectionState = useCallback((id: string, state: GatewayConnectionState) => {
    setConnectionStates((current) => current[id] === state ? current : { ...current, [id]: state });
  }, []);

  const retries = useMemo(() => createReconnectScheduler(
    (id) => appStateRef.current === 'active' && (activeIdRef.current ?? gatewaysRef.current[0]?.id) === id
      && !manualDisconnects.current.has(id) && !connections.current.has(id) && !inflight.current.has(id),
    (id) => setConnectionState(id, 'reconnecting'),
  ), [setConnectionState]);

  const subscribeGatewayFrames = useCallback((listener: GatewayFrameListener) => {
    frameListeners.current.add(listener);
    return () => { frameListeners.current.delete(listener); };
  }, []);

  const commit = useCallback(async (next: GatewayConfig[]) => {
    gatewaysRef.current = next;
    setGateways(next);
    const saved = savedGateways.current.catch(() => {}).then(() => saveGateways(next));
    savedGateways.current = saved;
    await saved;
  }, []);

  const mergeEndpoints = useCallback(async (
    id: string,
    activeUrl?: string,
    syncedUrls?: string[],
    syncedRelayUrl?: string | null,
    syncedHostId?: string,
  ) => {
    const current = gatewaysRef.current.find((g) => g.id === id);
    if (!current) return;
    const route = getActiveGatewayRoute(id);
    const preferred = route && route.via !== 'relay' ? route.activeUrl : activeUrl;
    const next = mergeGatewayEndpoints(current, preferred, syncedUrls, syncedRelayUrl);
    if (syncedHostId && (!current.hostId || /^https?:\/\//i.test(current.hostId))) next.hostId = syncedHostId;
    if (next.baseUrl === current.baseUrl && next.relayUrl === current.relayUrl && next.hostId === current.hostId
      && JSON.stringify(next.urls) === JSON.stringify(current.urls)) return;
    await commit(gatewaysRef.current.map((g) => g.id === id ? next : g));
  }, [commit]);

  const pendingStatus = useRef<Promise<void> | null>(null);
  const refreshStatuses = useCallback(async (force = false) => {
    if (pendingStatus.current && !force) return pendingStatus.current;
    const list = gatewaysRef.current;
    if (list.length === 0) return;

    const generation = ++probeGeneration.current;
    setStatuses((prev) => {
      const next = { ...prev };
      for (const g of list) {
        if (!next[g.id]) next[g.id] = { state: 'checking' };
      }
      return next;
    });

    const task = Promise.all(
      list.map(async (gateway) => {
        const result = await probeGateway(gateway);
        if (probeGeneration.current !== generation || !gatewaysRef.current.some((g) => g.id === gateway.id)) return;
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
        const directUrl = result.via !== 'relay' && gateway.kind === 'remote' ? result.activeUrl : undefined;
        void Promise.resolve(result.endpointDetails).then((details) => {
          const { syncedUrls, syncedRelayUrl } = { ...result, ...details };
          const syncedHostId = details?.syncedHostId ?? result.syncedHostId;
          if (probeGeneration.current === generation && (directUrl || syncedUrls || syncedRelayUrl !== undefined || syncedHostId)) {
            return mergeEndpoints(gateway.id, directUrl, syncedUrls, syncedRelayUrl, syncedHostId);
          }
        }).catch(() => {});
      }),
    ).then(() => {});
    pendingStatus.current = task;
    try {
      await task;
    } finally {
      if (pendingStatus.current === task) pendingStatus.current = null;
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
    const configs = gatewaysRef;
    return () => {
      disposed = true;
      probeGeneration.current += 1;
      retries.reset();
      for (const { controller } of pending.values()) controller.abort();
      pending.clear();
      for (const [id, socket] of sockets) {
        sockets.delete(id);
        setActiveGatewayRoute(id);
        socket.close();
      }
      for (const config of configs.current) closeRelayClient(config.id);
    };
  }, [retries, selectGateway]);

  const teardownGateway = useCallback((id: string) => {
    retries.clear(id);
    inflight.current.get(id)?.controller.abort();
    inflight.current.delete(id);
    const socket = connections.current.get(id);
    connections.current.delete(id);
    setActiveGatewayRoute(id);
    socket?.close();
    closeRelayClient(id);
  }, [retries]);

  const addGateway = useCallback(async (config: GatewayConfig, token?: string): Promise<string> => {
    const existing = config.hostId
      ? gatewaysRef.current.find((g) => g.hostId === config.hostId)
      : undefined;
    const effectiveId = existing?.id || config.id;
    const mergedUrls = config.kind === 'remote'
      ? uniqueUrls([...directGatewayUrls(config), ...(existing ? directGatewayUrls(existing) : [])])
      : undefined;

    const merged: GatewayConfig = {
      ...existing,
      ...config,
      id: effectiveId,
      urls: mergedUrls && mergedUrls.length ? mergedUrls : config.urls,
    };

    // Abort stale pre-pair sockets/retries so subsequent connect(id) uses the updated config.
    teardownGateway(effectiveId);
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
  }, [commit, selectGateway, teardownGateway]);

  const stopConnection = useCallback((id: string) => {
    manualDisconnects.current.add(id);
    teardownGateway(id);
  }, [teardownGateway]);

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
    const existing = connections.current.get(id);
    if (existing?.isOpen) return existing;
    if (existing) existing.close();
    const pending = inflight.current.get(id);
    if (pending) return pending.promise;
    const config = gatewaysRef.current.find((g) => g.id === id);
    if (!config) throw new Error('gateway tidak ditemukan');
    setConnectionState(id, retries.isRetrying(id) ? 'reconnecting' : 'connecting');
    setError(null);

    const controller = new AbortController();
    const scheduleReconnect = () => retries.schedule(id, () => open(id));
    const promise = retries.run(id, async () => {
      // Register the attempt before a synchronous connection failure can settle it.
      await Promise.resolve();
      try {
        const result = await connectGateway(config, controller.signal);
        const { socket, activeUrl, via, relayClient, endpointDetails } = result;
        if (inflight.current.get(id)?.controller !== controller || !socket.isOpen) {
          socket.close();
          relayClient?.close();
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
          setActiveGatewayRoute(id);
          setSocketEpoch((epoch) => epoch + 1);
          setConnectionState(id, 'offline');
          scheduleReconnect();
        });
        connections.current.set(id, socket);
        if (relayClient) setActiveRelayClient(id, relayClient);
        else closeRelayClient(id);
        setActiveGatewayRoute(id, { activeUrl, via });
        retries.clear(id);
        setConnectionState(id, 'connected');
        setSocketEpoch((epoch) => epoch + 1);
        setStatuses((prev) => ({
          ...prev,
          [id]: { state: 'online', activeUrl: activeUrl || config.baseUrl, via, checkedAt: Date.now() },
        }));
        if (config.kind === 'local' && config.ticket) {
          try {
            await commit(gatewaysRef.current.map((g) => g.id === id && g.ticket === config.ticket
              ? { ...g, ticket: undefined }
              : g));
          } catch (e) {
            if (connections.current.get(id) === socket) setError(String(e));
          }
        } else {
          const directUrl = via !== 'relay' ? activeUrl : undefined;
          if (directUrl || endpointDetails || result.syncedUrls || result.syncedRelayUrl !== undefined || result.syncedHostId) {
            void Promise.resolve(endpointDetails).then((details) => {
              const { syncedUrls, syncedRelayUrl, syncedHostId } = { ...result, ...details };
              if (connections.current.get(id) === socket) {
                return mergeEndpoints(id, directUrl, syncedUrls, syncedRelayUrl, syncedHostId);
              }
            }).catch((e) => {
              if (connections.current.get(id) === socket) setError(String(e));
            });
          }
        }
        if (!socket.isOpen) throw new Error('koneksi gateway terputus');
        return socket;
      } catch (e) {
        if (inflight.current.get(id)?.controller === controller) {
          setConnectionState(id, 'offline');
          setError(e instanceof Error ? e.message : String(e));
        }
        throw e;
      } finally {
        if (inflight.current.get(id)?.controller === controller) inflight.current.delete(id);
      }
    }, () => open(id));
    inflight.current.set(id, { promise, controller });
    return promise;
  }, [commit, mergeEndpoints, retries, setConnectionState]);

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

    const clearBackoff = () => {
      for (const id of retries.reset()) {
        if (!inflight.current.has(id)) setConnectionState(id, 'offline');
      }
    };
    const recover = (networkChanged: boolean) => {
      clearBackoff();
      if (networkChanged) {
        const id = activeIdRef.current ?? gatewaysRef.current[0]?.id;
        if (id) {
          inflight.current.get(id)?.controller.abort();
          inflight.current.delete(id);
        }
      }
      void ensureConnected();
      void refreshStatuses(true).catch(() => {});
    };

    const sub = AppState.addEventListener('change', (nextState) => {
      const wasActive = appStateRef.current === 'active';
      appStateRef.current = nextState;
      if (nextState === 'active' && !wasActive) recover(false);
      if (nextState !== 'active') clearBackoff();
    });
    const unsubscribeNetwork = subscribeToNetworkRecovery(() => {
      if (appStateRef.current === 'active') recover(true);
    });
    const timer = setInterval(() => {
      if (appStateRef.current !== 'active') return;
      void refreshStatuses().catch(() => {});
      const id = activeIdRef.current ?? gatewaysRef.current[0]?.id;
      if (id && !retries.isRetrying(id)) void ensureConnected(id);
    }, 15_000);
    return () => {
      unsubscribeNetwork();
      sub.remove();
      clearInterval(timer);
    };
  }, [ready, refreshStatuses, ensureConnected, retries, setConnectionState]);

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

  const activeVia = activeGateway ? getActiveVia(activeGateway.id) : undefined;
  const value = useMemo(() => ({
    gateways, statuses, connectionStates, socketEpoch, ready, activeId, activeGateway, activeVia, error,
    addGateway, removeGateway, selectGateway, setGatewayProfile,
    connect, ensureConnected, subscribeGatewayFrames, disconnect, getConnection, getActiveVia, refreshStatuses, clearError,
  }), [gateways, statuses, connectionStates, socketEpoch, ready, activeId, activeGateway, activeVia, error, addGateway, removeGateway, selectGateway, setGatewayProfile, connect, ensureConnected, subscribeGatewayFrames, disconnect, getConnection, refreshStatuses, clearError]);

  return <GatewayContext.Provider value={value}>{children}</GatewayContext.Provider>;
}

export function useGateways(): GatewayContextValue {
  const ctx = useContext(GatewayContext);
  if (!ctx) throw new Error('useGateways must be used inside GatewayProvider');
  return ctx;
}
