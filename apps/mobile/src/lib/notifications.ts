import { NativeModules } from 'react-native';
import { sanitizeTerminalText } from '../components/transcript/ansi';
import { promptFromCanonicalEvent, promptFromServerRequest } from './hermes/prompts';
import type { RpcFrame } from './hermes/rpc';
import type { Language } from './i18nCore';

export type LocalNotificationPayload = {
  id: string;
  channel: 'input_needed' | 'process_done';
  title: string;
  body: string;
  deepLink: string;
};

type NativeNotifications = {
  hasNotificationPermission(): Promise<boolean>;
  requestNotificationPermission(): Promise<boolean>;
  showLocalNotification(payload: LocalNotificationPayload): Promise<boolean>;
  cancelLocalNotification(id: string): Promise<void>;
  cancelAllLocalNotifications(): Promise<void>;
};

function nativeNotifications(): NativeNotifications | null {
  return (NativeModules as Record<string, NativeNotifications> | undefined)?.HermesNotifications ?? null;
}

export function isNotificationsSupported(): boolean {
  return nativeNotifications() !== null;
}

export async function hasNotificationPermission(): Promise<boolean> {
  return await nativeNotifications()?.hasNotificationPermission() ?? false;
}

export async function requestNotificationPermission(): Promise<boolean> {
  return await nativeNotifications()?.requestNotificationPermission() ?? false;
}

export async function showLocalNotification(payload: LocalNotificationPayload): Promise<boolean> {
  return await nativeNotifications()?.showLocalNotification(payload) ?? false;
}

export async function cancelLocalNotification(id: string): Promise<void> {
  await nativeNotifications()?.cancelLocalNotification(id);
}

export async function cancelAllLocalNotifications(): Promise<void> {
  await nativeNotifications()?.cancelAllLocalNotifications();
}

export function buildSessionDeepLink(gatewayId: string, sessionId: string): string {
  return `hermesremote://session/${encodeURIComponent(gatewayId)}/${encodeURIComponent(sessionId)}`;
}

type PendingInputNotification = { id: string; sessionId: string; aliases: string[]; approval: boolean };

export type NotificationFrameContext = {
  gatewayId: string;
  lang: Language;
  appState: string | null;
  focusedGatewayId?: string | null;
  focusedSessionId?: string | null;
  activeSessions: Map<string, number>;
  sessionTitles: Map<string, string>;
  pendingInputNotifications?: Map<string, PendingInputNotification>;
};

export type NotificationFrameAction =
  | { action: 'notify'; notification: LocalNotificationPayload; isFocusedInForeground: boolean }
  | { action: 'cancel'; notificationId: string; additionalNotificationIds?: string[] };

const scope = (gatewayId: string, key: string) => `${encodeURIComponent(gatewayId)}:${encodeURIComponent(key)}`;
const inputId = (gatewayId: string, id: string) => `input:${scope(gatewayId, id)}`;

function idText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function snippet(value: unknown): string {
  const text = typeof value === 'string' ? sanitizeTerminalText(value).replace(/\s+/g, ' ').trim() : '';
  const characters = [...text];
  return characters.length > 160 ? `${characters.slice(0, 159).join('')}…` : text;
}

export function classifyNotificationFrame(frame: RpcFrame, ctx: NotificationFrameContext): NotificationFrameAction | null {
  const event = frame.method === 'event';
  const request = !event && frame.method && frame.id !== undefined;
  if (!event && !request) return null;

  const params = frame.params ?? {};
  const type = event ? params.type : frame.method;
  const payload = event ? params.payload ?? {} : params;
  const sid = idText(params.session_id || payload.session_id || payload.gateway_session_id);
  const gatewayId = ctx.gatewayId;
  const sessionKey = scope(gatewayId, sid);
  const en = ctx.lang === 'en';

  if (event && (type === 'clarify.settled' || type === 'approval.settled'
    || type === 'approval.cancelled' || type === 'request.cancel')) {
    const ids: string[] = type === 'approval.cancelled' && Array.isArray(payload.request_ids)
      ? payload.request_ids.map(idText).filter(Boolean)
      : [idText(payload.prompt_id ?? payload.request_id ?? payload.id ?? params.id)].filter(Boolean);
    const notificationIds = new Set<string>();
    const unmatchedIds = new Set(ids);
    const prefix = `input:${encodeURIComponent(gatewayId)}:`;
    for (const entry of ctx.pendingInputNotifications?.values() ?? []) {
      if (!entry.id.startsWith(prefix)) continue;
      const matchesId = ids.some((id) => entry.aliases.includes(id));
      const matchesSession = type === 'approval.cancelled' && !ids.length && entry.approval && entry.sessionId === sid;
      if (!matchesId && !matchesSession) continue;
      for (const alias of entry.aliases) unmatchedIds.delete(alias);
      notificationIds.add(entry.id);
      ctx.pendingInputNotifications?.delete(entry.id);
    }
    for (const id of unmatchedIds) notificationIds.add(inputId(gatewayId, id));
    const [notificationId, ...additionalNotificationIds] = notificationIds;
    return notificationId ? { action: 'cancel', notificationId, ...(additionalNotificationIds.length ? { additionalNotificationIds } : {}) } : null;
  }

  if (!sid) return null;
  if (type === 'session.title' || type === 'session.info') {
    const title = snippet(payload.title || payload.info?.title);
    if (title) ctx.sessionTitles.set(sessionKey, title);
    return null;
  }
  if (
    type === 'message.start' ||
    type === 'tool.start' ||
    type === 'subagent.start' ||
    type === 'thinking.delta' ||
    type === 'reasoning.delta' ||
    type === 'message.delta' ||
    type === 'tool.generating' ||
    type === 'tool.progress' ||
    type === 'agent.step'
  ) {
    ctx.activeSessions.set(sessionKey, Date.now());
    return null;
  }

  const isFocusedInForeground = ctx.appState === 'active' && ctx.focusedGatewayId === gatewayId && ctx.focusedSessionId === sid;
  const deepLink = buildSessionDeepLink(gatewayId, sid);
  const prompt = event
    ? promptFromCanonicalEvent(type, payload, sid, 0, ctx.lang)
    : promptFromServerRequest(frame.method!, frame.id!, payload, sid, ctx.lang);
  if (prompt) {
    const aliases = [idText(prompt.frameId), idText(prompt.promptId)].filter(Boolean);
    const prefix = `input:${encodeURIComponent(gatewayId)}:`;
    const existing = [...(ctx.pendingInputNotifications?.values() ?? [])].find((entry) =>
      entry.id.startsWith(prefix) && entry.sessionId === sid && aliases.some((alias) => entry.aliases.includes(alias)),
    );
    const id = existing?.id ?? inputId(gatewayId, idText(prompt.frameId ?? prompt.promptId ?? sid));
    ctx.pendingInputNotifications?.set(id, {
      id,
      aliases: [...new Set([...(existing?.aliases ?? []), ...aliases])],
      sessionId: sid,
      approval: prompt.kind === 'approval',
    });
    return {
      action: 'notify',
      isFocusedInForeground,
      notification: {
        id,
        channel: 'input_needed',
        title: en ? 'Hermes needs your input' : 'Hermes membutuhkan jawaban',
        body: snippet(prompt.questions?.[0]?.question || prompt.command || prompt.description),
        deepLink,
      },
    };
  }

  if (type === 'message.complete') {
    if (!ctx.activeSessions.delete(sessionKey)) return null;
  } else if (type !== 'background.complete' && type !== 'subagent.complete') {
    return null;
  }
  if (isFocusedInForeground) return null;

  const taskId = idText(payload.task_id ?? payload.subagent_id ?? payload.child_session_id);
  const title = ctx.sessionTitles.get(sessionKey);
  return {
    action: 'notify',
    isFocusedInForeground,
    notification: {
      id: `done:${sessionKey}:${type}${taskId ? `:${encodeURIComponent(taskId)}` : ''}`,
      channel: 'process_done',
      title: title || (en ? 'Hermes finished' : 'Hermes selesai'),
      body: snippet(payload.text || payload.preview || payload.summary)
        || (en ? 'Open the session to see the result.' : 'Buka sesi untuk melihat hasilnya.'),
      deepLink,
    },
  };
}
