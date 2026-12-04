import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useGateways } from '../lib/hermes/context';
import { useI18n } from '../lib/i18n';
import {
  cancelLocalNotification,
  classifyNotificationFrame,
  hasNotificationPermission,
  isNotificationsSupported,
  requestNotificationPermission,
  showLocalNotification,
  type LocalNotificationPayload,
} from '../lib/notifications';

const KEY_ENABLED = 'hermes.notifications.enabled.v1';
const KEY_ASKED = 'hermes.notifications.asked.v1';

export type InAppNotificationAlert = LocalNotificationPayload & {
  gatewayId: string;
  sessionId: string;
};

type NotificationContextValue = {
  supported: boolean;
  permissionGranted: boolean;
  enabled: boolean;
  setEnabled: (next: boolean) => Promise<void>;
  requestPermission: () => Promise<boolean>;
  setFocusedSession: (gatewayId: string | null, sessionId: string | null) => void;
  activeAlert: InAppNotificationAlert | null;
  dismissAlert: () => void;
};

const NotificationContext = createContext<NotificationContextValue | null>(null);

async function readStore(key: string): Promise<string | null> {
  if (Platform.OS === 'web') return null;
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function writeStore(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await SecureStore.setItemAsync(key, value);
  } catch {
    // ignore storage errors in tests / restricted runtimes
  }
}

function parseSessionDeepLink(deepLink: string): { gatewayId: string; sessionId: string } {
  const match = /^hermesremote:\/\/session\/([^/]+)\/([^/?#]+)/.exec(deepLink);
  if (!match) return { gatewayId: '', sessionId: '' };
  return {
    gatewayId: decodeURIComponent(match[1]),
    sessionId: decodeURIComponent(match[2]),
  };
}

export function HermesNotificationProvider({ children }: { children: React.ReactNode }) {
  const { gateways, ready, subscribeGatewayFrames } = useGateways();
  const { lang } = useI18n();
  const supported = isNotificationsSupported();

  const [permissionGranted, setPermissionGranted] = useState(false);
  const [enabled, setEnabledState] = useState(true);
  const [activeAlert, setActiveAlert] = useState<InAppNotificationAlert | null>(null);

  const enabledRef = useRef(true);
  const langRef = useRef(lang);
  const appStateRef = useRef(AppState.currentState);
  const focusedRef = useRef<{ gatewayId: string | null; sessionId: string | null }>({
    gatewayId: null,
    sessionId: null,
  });
  const activeSessionsRef = useRef(new Map<string, number>());
  const sessionTitlesRef = useRef(new Map<string, string>());
  const pendingInputRef = useRef(
    new Map<string, { id: string; sessionId: string; aliases: string[]; approval: boolean }>(),
  );
  const askedPromptRef = useRef(false);

  useEffect(() => { langRef.current = lang; }, [lang]);
  useEffect(() => { enabledRef.current = enabled; }, [enabled]);

  useEffect(() => {
    let alive = true;
    readStore(KEY_ENABLED).then((raw) => {
      if (!alive || raw === null) return;
      const val = raw !== '0';
      enabledRef.current = val;
      setEnabledState(val);
    });
    if (supported) {
      hasNotificationPermission().then((ok) => {
        if (alive) setPermissionGranted(ok);
      }).catch(() => {});
    }
    return () => { alive = false; };
  }, [supported]);

  useEffect(() => {
    if (!supported) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      appStateRef.current = nextState;
      if (nextState === 'active') {
        hasNotificationPermission().then(setPermissionGranted).catch(() => {});
      }
    });
    return () => sub.remove();
  }, [supported]);

  useEffect(() => {
    if (!supported || !ready || gateways.length === 0 || askedPromptRef.current) return;
    askedPromptRef.current = true;
    let alive = true;
    readStore(KEY_ASKED).then(async (asked) => {
      if (!alive || asked === '1') return;
      await writeStore(KEY_ASKED, '1');
      const already = await hasNotificationPermission();
      if (!alive) return;
      if (already) {
        setPermissionGranted(true);
        return;
      }
      const granted = await requestNotificationPermission();
      if (alive) setPermissionGranted(granted);
    }).catch(() => {});
    return () => { alive = false; };
  }, [supported, ready, gateways.length]);

  const requestPermission = useCallback(async () => {
    if (!supported) return false;
    const granted = await requestNotificationPermission();
    setPermissionGranted(granted);
    return granted;
  }, [supported]);

  const setEnabled = useCallback(async (next: boolean) => {
    enabledRef.current = next;
    setEnabledState(next);
    await writeStore(KEY_ENABLED, next ? '1' : '0');
    if (next && supported) {
      const ok = await hasNotificationPermission();
      if (!ok) {
        const granted = await requestNotificationPermission();
        setPermissionGranted(granted);
      } else {
        setPermissionGranted(true);
      }
    }
  }, [supported]);

  const dismissAlert = useCallback(() => {
    setActiveAlert(null);
  }, []);

  const setFocusedSession = useCallback((gatewayId: string | null, sessionId: string | null) => {
    focusedRef.current = { gatewayId, sessionId };
    if (!gatewayId || !sessionId) return;
    setActiveAlert((cur) => (cur && cur.gatewayId === gatewayId && cur.sessionId === sessionId ? null : cur));
    const prefix = `input:${encodeURIComponent(gatewayId)}:`;
    for (const [id, entry] of pendingInputRef.current) {
      if (id.startsWith(prefix) && entry.sessionId === sessionId) {
        pendingInputRef.current.delete(id);
        void cancelLocalNotification(id).catch(() => {});
      }
    }
    const donePrefix = `done:${encodeURIComponent(gatewayId)}:${encodeURIComponent(sessionId)}:`;
    for (const suffix of ['message.complete', 'background.complete', 'subagent.complete']) {
      void cancelLocalNotification(`${donePrefix}${suffix}`).catch(() => {});
    }
  }, []);

  useEffect(() => {
    return subscribeGatewayFrames((gatewayId, frame) => {
      const action = classifyNotificationFrame(frame, {
        gatewayId,
        lang: langRef.current,
        appState: appStateRef.current ?? null,
        focusedGatewayId: focusedRef.current.gatewayId,
        focusedSessionId: focusedRef.current.sessionId,
        activeSessions: activeSessionsRef.current,
        sessionTitles: sessionTitlesRef.current,
        pendingInputNotifications: pendingInputRef.current,
      });
      if (!action) return;

      if (action.action === 'cancel') {
        const ids = [action.notificationId, ...(action.additionalNotificationIds ?? [])];
        for (const id of ids) {
          void cancelLocalNotification(id).catch(() => {});
        }
        setActiveAlert((cur) => (cur && ids.includes(cur.id) ? null : cur));
        return;
      }

      if (!enabledRef.current) return;

      const { notification, isFocusedInForeground } = action;
      if (isFocusedInForeground) {
        if (notification.channel === 'input_needed' && Platform.OS !== 'web') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        }
        return;
      }

      void showLocalNotification(notification).catch(() => {});
      if (appStateRef.current === 'active') {
        const parsed = parseSessionDeepLink(notification.deepLink);
        if (parsed.gatewayId && parsed.sessionId) {
          setActiveAlert({ ...notification, ...parsed });
        }
      }
    });
  }, [subscribeGatewayFrames]);

  const value = useMemo<NotificationContextValue>(() => ({
    supported,
    permissionGranted,
    enabled,
    setEnabled,
    requestPermission,
    setFocusedSession,
    activeAlert,
    dismissAlert,
  }), [supported, permissionGranted, enabled, setEnabled, requestPermission, setFocusedSession, activeAlert, dismissAlert]);

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useHermesNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    return {
      supported: false,
      permissionGranted: false,
      enabled: true,
      setEnabled: async () => {},
      requestPermission: async () => false,
      setFocusedSession: () => {},
      activeAlert: null,
      dismissAlert: () => {},
    };
  }
  return ctx;
}
