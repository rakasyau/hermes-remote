const RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 15000, 20000];

export function createReconnectScheduler(canRetry: (id: string) => boolean, onScheduled: (id: string) => void) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const attempts = new Map<string, number>();

  const schedule = (id: string, retry: () => Promise<unknown>) => {
    if (!canRetry(id) || timers.has(id)) return;
    const attempt = attempts.get(id) ?? 0;
    const base = RECONNECT_DELAYS[attempt];
    onScheduled(id);
    const delay = Math.min(20_000, Math.round(base * (0.9 + Math.random() * 0.2))) + Math.round(Math.random() * 500);
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      if (!canRetry(id)) {
        attempts.delete(id);
        return;
      }
      attempts.set(id, Math.min(attempt + 1, RECONNECT_DELAYS.length - 1));
      void retry().catch(() => {});
    }, delay));
  };

  return {
    schedule,
    isRetrying: (id: string) => timers.has(id) || attempts.has(id),
    clear(id: string) {
      clearTimeout(timers.get(id));
      timers.delete(id);
      attempts.delete(id);
    },
    reset() {
      const scheduled = [...timers.keys()];
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      attempts.clear();
      return scheduled;
    },
    async run<T>(id: string, connect: () => Promise<T>, retry: () => Promise<unknown>): Promise<T> {
      try {
        return await connect();
      } catch (error) {
        schedule(id, retry);
        throw error;
      }
    },
  };
}

type NetworkChange = { type?: string; isConnected?: boolean; isInternetReachable?: boolean };
type NetworkSource = {
  addNetworkStateListener?: (listener: (state: NetworkChange) => void) => { remove(): void };
};

export function subscribeToNetworkRecovery(
  recover: () => void,
  load: () => Promise<NetworkSource> = () => import('expo-network'),
): () => void {
  let disposed = false;
  let subscription: { remove(): void } | undefined;
  void load().then((network) => {
    if (disposed) return;
    let previous: string | undefined;
    subscription = network.addNetworkStateListener?.((state) => {
      const current = `${state.type}:${state.isConnected}:${state.isInternetReachable}`;
      if (!disposed && current !== previous) recover();
      previous = current;
    });
  }).catch(() => {});
  return () => {
    disposed = true;
    subscription?.remove();
  };
}
