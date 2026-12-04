import { Ionicons } from '@expo/vector-icons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Composer } from '../../../components/Composer';
import { useHermesNotifications } from '../../../components/HermesNotificationProvider';
import { HermesThinkingIndicator } from '../../../components/HermesThinkingIndicator';
import { PromptSheetCard } from '../../../components/PromptSheetCard';
import { TranscriptMessage } from '../../../components/TranscriptMessage';
import { TranscriptToolGroup } from '../../../components/TranscriptToolGroup';
import { sanitizeTerminalText } from '../../../components/transcript/ansi';
import { groupTranscriptItems, type DisplayTranscriptEntry } from '../../../components/transcript/grouping';
import { normalizeHistoryRows, toolMetaFromEvent } from '../../../components/transcript/normalize';
import { HermesStatusBar } from '../../../components/hermes';
import { Button } from '../../../components/ui';
import { composePromptText, submitAttachments, type UploadedAttachment } from '../../../lib/hermes/attachments';
import { useGateways } from '../../../lib/hermes/context';
import { getToken } from '../../../lib/hermes/gateways';
import type { MediaConnectionInfo } from '../../../lib/hermes/media';
import {
  promptFromCanonicalEvent,
  promptFromServerRequest,
  promptsFromResumeSnapshot,
  submitPromptAnswer,
  type PromptSubmission,
} from '../../../lib/hermes/prompts';
import { newId, type RpcFrame, RpcSocket } from '../../../lib/hermes/rpc';
import type { ReasoningEffort } from '../../../lib/hermes/sessionModel';
import {
  branchSession,
  compressSession,
  deleteSession,
  renameSession,
  resetSession,
} from '../../../lib/hermes/sessions';
import type { ChatMessage, PendingPrompt } from '../../../lib/hermes/types';
import { useI18n } from '../../../lib/i18n';
import { TranscriptMediaProvider } from '../../../lib/mediaContext';
import { distanceFromBottom, shouldShowScrollToBottom } from '../../../lib/scrollBottom';
import { KeyboardShiftView, useKeyboardInset } from '../../../lib/useKeyboardInset';
import { theme } from '../../../theme';

type SessionMenuMode = 'actions' | 'rename' | 'confirmReset' | 'confirmDelete';

function upsertPending(list: PendingPrompt[], item: PendingPrompt): PendingPrompt[] {
  const itemFrame = item.frameId !== undefined ? String(item.frameId) : undefined;
  const index = list.findIndex((p) => {
    const pFrame = p.frameId !== undefined ? String(p.frameId) : undefined;
    return p.key === item.key
      || (item.promptId !== undefined && (p.promptId === item.promptId || pFrame === item.promptId))
      || (itemFrame !== undefined && (pFrame === itemFrame || p.promptId === itemFrame));
  });
  if (index < 0) return [...list, item];
  const existing = list[index];
  const keepExistingQuestions = (existing.questions?.length ?? 0) > (item.questions?.length ?? 0);
  const merged: PendingPrompt = {
    ...existing,
    ...item,
    key: existing.frameId !== undefined && item.frameId === undefined ? existing.key : item.key,
    frameId: item.frameId ?? existing.frameId,
    fromOpenRequest: item.frameId !== undefined ? item.fromOpenRequest : existing.fromOpenRequest,
    promptId: item.promptId ?? existing.promptId,
    executionGeneration: item.executionGeneration ?? existing.executionGeneration,
    questions: keepExistingQuestions ? existing.questions : (item.questions ?? existing.questions),
    questionIds: keepExistingQuestions ? existing.questionIds : (item.questionIds ?? existing.questionIds),
    choices: keepExistingQuestions ? existing.choices : (item.choices.length > 0 ? item.choices : existing.choices),
    answers: (existing.answers || item.answers)
      ? { ...(existing.answers ?? {}), ...(item.answers ?? {}) }
      : undefined,
  };
  const copy = [...list];
  copy[index] = merged;
  return copy;
}

function parseReasoning(value: unknown): ReasoningEffort | null {
  return value === 'low' || value === 'medium' || value === 'high' ? value : null;
}

export default function ChatScreen() {
  const { tx, lang } = useI18n();
  const { gatewayId, sessionId } = useLocalSearchParams<{ gatewayId: string; sessionId: string }>();
  const sid = useMemo(() => decodeURIComponent(String(sessionId || '')), [sessionId]);
  const insets = useSafeAreaInsets();
  const { keyboardVisible, keyboardHeight } = useKeyboardInset();
  const {
    connect,
    ensureConnected,
    getConnection,
    getActiveVia,
    gateways,
    connectionStates,
    socketEpoch,
    ready,
  } = useGateways();
  const { setFocusedSession } = useHermesNotifications();
  const gateway = gateways.find((g) => g.id === gatewayId);
  const gwBaseUrl = gateway?.baseUrl;
  const gwAuthMode = gateway?.authMode;
  const gwHostId = gateway?.hostId;
  const gwRelayUrl = gateway?.relayUrl;
  const activeVia = gatewayId ? getActiveVia(gatewayId) : undefined;
  const [gatewayToken, setGatewayToken] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (!gatewayId) return;
    getToken(gatewayId)
      .then((tok) => {
        if (alive) setGatewayToken(tok);
      })
      .catch(() => {
        if (alive) setGatewayToken(null);
      });
    return () => {
      alive = false;
    };
  }, [gatewayId]);

  const mediaConn = useMemo<MediaConnectionInfo | null>(() => {
    if (!gwBaseUrl && !gwRelayUrl) return null;
    return {
      baseUrl: gwBaseUrl,
      authMode: gwAuthMode,
      token: gatewayToken,
      gatewayId,
      hostId: gwHostId,
      relayUrl: gwRelayUrl,
      via: activeVia,
    };
  }, [gwBaseUrl, gwAuthMode, gatewayToken, gatewayId, gwHostId, gwRelayUrl, activeVia]);
  const profileRef = useRef<string | undefined>(undefined);
  useEffect(() => { profileRef.current = gateway?.profile; }, [gateway?.profile]);

  const langRef = useRef(lang);
  useEffect(() => { langRef.current = lang; }, [lang]);

  const [rpc, setRpc] = useState<RpcSocket | null>(null);
  const rpcRef = useRef<RpcSocket | null>(null);
  const resumeInflightRef = useRef<Promise<RpcSocket | null> | null>(null);
  useEffect(() => { rpcRef.current = rpc; }, [rpc]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<PendingPrompt[]>([]);
  const [submittingPromptKeys, setSubmittingPromptKeys] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [busyStartedAt, setBusyStartedAt] = useState<number | undefined>();
  const [thinkingPhase, setThinkingPhase] = useState('');
  const [thinkingDetail, setThinkingDetail] = useState('');
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveNotice, setLiveNotice] = useState('');
  const [skillsCatalogTick, setSkillsCatalogTick] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [status, setStatus] = useState('');
  const [title, setTitle] = useState('');
  const [cwd, setCwd] = useState('');
  const [generation, setGeneration] = useState(0);
  const [revision, setRevision] = useState(0);
  const [model, setModel] = useState<string | undefined>();
  const [provider, setProvider] = useState<string | undefined>();
  const [reasoning, setReasoning] = useState<ReasoningEffort | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMode, setMenuMode] = useState<SessionMenuMode>('actions');
  const [renameDraft, setRenameDraft] = useState('');
  const [menuBusy, setMenuBusy] = useState(false);
  const [menuError, setMenuError] = useState('');
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);

  const listRef = useRef<FlatList<DisplayTranscriptEntry>>(null);
  const liveReasoningRef = useRef('');
  const displayEntries = useMemo(() => groupTranscriptItems(messages), [messages]);
  const messagesCountRef = useRef(0);
  useEffect(() => { messagesCountRef.current = messages.length; }, [messages.length]);
  const generationRef = useRef<number>(0);
  const revisionRef = useRef<number>(0);
  const lastSeqRef = useRef<number>(0);
  const replayEpochRef = useRef<string | null>(null);
  useEffect(() => {
    lastSeqRef.current = 0;
    replayEpochRef.current = null;
  }, [sid]);
  const disposedRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const scrollOffsetRef = useRef(0);
  const layoutHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const stickToBottomRef = useRef(true);
  const userDraggingRef = useRef(false);
  const jumpingRef = useRef(false);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesLenRef = useRef(0);

  const syncScrollMetrics = useCallback((countOverride?: number) => {
    const count = countOverride ?? messagesLenRef.current;
    const shouldShow = shouldShowScrollToBottom({
      contentHeight: contentHeightRef.current,
      layoutHeight: layoutHeightRef.current,
      offsetY: scrollOffsetRef.current,
      messageCount: count,
    });
    setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
    if (!shouldShow) {
      setHasUnseenBelow((prev) => (prev ? false : prev));
      if (!userDraggingRef.current) {
        stickToBottomRef.current = true;
      }
    }
  }, []);

  useEffect(() => {
    messagesLenRef.current = displayEntries.length;
    syncScrollMetrics(displayEntries.length);
  }, [displayEntries.length, syncScrollMetrics]);

  useEffect(() => {
    return () => {
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    };
  }, []);

  const scrollToBottom = useCallback((animated = true) => {
    const list = listRef.current;
    if (!list) return;
    stickToBottomRef.current = true;
    jumpingRef.current = true;
    userDraggingRef.current = false;
    setShowScrollBottom(false);
    setHasUnseenBelow(false);

    const dist = distanceFromBottom(
      contentHeightRef.current,
      layoutHeightRef.current,
      scrollOffsetRef.current,
    );
    const useAnim = animated && dist < 1800;
    const count = messagesLenRef.current;
    if (count > 0) {
      try {
        list.scrollToIndex({ index: count - 1, viewPosition: 1, animated: useAnim });
      } catch {
        // Virtualized item not measured yet; scrollToEnd + onScrollToIndexFailed + settle timers handle it
      }
    }
    list.scrollToEnd({ animated: useAnim });

    if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
    jumpTimerRef.current = setTimeout(() => {
      listRef.current?.scrollToEnd({ animated: false });
      jumpTimerRef.current = setTimeout(() => {
        jumpingRef.current = false;
        if (stickToBottomRef.current) {
          listRef.current?.scrollToEnd({ animated: false });
        }
        syncScrollMetrics();
      }, 140);
    }, useAnim ? 260 : 80);
  }, [syncScrollMetrics]);

  useEffect(() => {
    if (!keyboardVisible || !stickToBottomRef.current) return;
    const id = requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    return () => cancelAnimationFrame(id);
  }, [keyboardVisible]);

  const adoptGeneration = useCallback((value: unknown, force = false) => {
    if (typeof value === 'number' && Number.isFinite(value) && (force || value > generationRef.current)) {
      generationRef.current = value;
      setGeneration(value);
    }
  }, []);

  const adoptRevision = useCallback((value: unknown, force = false) => {
    if (typeof value === 'number' && Number.isFinite(value) && (force || value > revisionRef.current)) {
      revisionRef.current = value;
      setRevision(value);
    }
  }, []);

  const append = useCallback((message: ChatMessage) => {
    setMessages((current) => [...current, message]);
    requestAnimationFrame(() => scrollToBottom(true));
  }, [scrollToBottom]);

  const startTurnProgress = useCallback((phase: string) => {
    setBusy(true);
    setBusyStartedAt((prev) => prev ?? Date.now());
    setThinkingPhase(phase);
  }, []);

  const clearTurnProgress = useCallback(() => {
    setBusy(false);
    setBusyStartedAt(undefined);
    setThinkingPhase('');
    setThinkingDetail('');
    liveReasoningRef.current = '';
    setLiveReasoning('');
  }, []);

  const handleFrame = useCallback((frame: RpcFrame, targetSid: string) => {
    const en = langRef.current === 'en';
    const scrollOrFlag = () => {
      if (stickToBottomRef.current) {
        requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
      } else {
        setHasUnseenBelow(true);
      }
    };
    const appendActivity = (activity: NonNullable<ChatMessage['activity']>, fallbackText = '') => {
      const text = sanitizeTerminalText(fallbackText || [activity.title, activity.detail].filter(Boolean).join(': ')).trim();
      setMessages((current) => [
        ...current,
        { key: `act-${newId()}`, role: 'system', text, activity },
      ]);
      scrollOrFlag();
    };

    if (frame.method === 'event') {
      const type = String(frame.params?.type || '');
      if (type === 'gateway.ready') {
        const nextEpoch = frame.params?.payload?.replay_epoch;
        if (typeof nextEpoch === 'string' && nextEpoch) {
          if (replayEpochRef.current && replayEpochRef.current !== nextEpoch) {
            lastSeqRef.current = 0;
          }
          replayEpochRef.current = nextEpoch;
        }
        return;
      }
      if (type === 'request.cancel') {
        const reqId = frame.params?.payload?.id ?? frame.params?.payload?.request_id ?? frame.params?.id;
        if (reqId !== undefined) {
          setPending((current) => current.filter((p) => p.frameId === undefined || String(p.frameId) !== String(reqId)));
        }
        return;
      }
      const eventSession = frame.params?.session_id;
      if (eventSession && eventSession !== targetSid) return;
      if (typeof frame.params?.seq === 'number' && Number.isFinite(frame.params.seq)) {
        if (frame.params.seq > lastSeqRef.current) {
          lastSeqRef.current = frame.params.seq;
        }
      }

      const payload = frame.params?.payload || {};
      const gen = frame.params?.execution_generation ?? payload.execution_generation;
      adoptGeneration(gen);
      adoptRevision(frame.params?.revision ?? payload.revision);

      if (type === 'message.start') {
        liveReasoningRef.current = '';
        setLiveReasoning('');
        setThinkingDetail('');
        startTurnProgress(en ? 'Thinking…' : 'Sedang berpikir…');
        setStatus(en ? 'Hermes is working…' : 'Hermes sedang bekerja…');
        scrollOrFlag();
      } else if (type === 'thinking.delta' || type === 'agent.step') {
        startTurnProgress(en ? 'Thinking…' : 'Sedang berpikir…');
        setStatus(en ? 'Hermes is thinking…' : 'Hermes sedang berpikir…');
        if (typeof payload.text === 'string' && payload.text) {
          const chunk = sanitizeTerminalText(payload.text);
          if (chunk.trim()) {
            liveReasoningRef.current += chunk;
            setLiveReasoning(liveReasoningRef.current);
          }
        }
      } else if (type === 'reasoning.delta') {
        startTurnProgress(en ? 'Reasoning…' : 'Sedang menalar…');
        setStatus(en ? 'Hermes is reasoning…' : 'Hermes sedang menalar…');
        if (typeof payload.text === 'string' && payload.text) {
          const chunk = sanitizeTerminalText(payload.text);
          if (chunk) {
            liveReasoningRef.current += chunk;
            setLiveReasoning(liveReasoningRef.current);
          }
        }
      } else if (type === 'reasoning.available') {
        startTurnProgress(en ? 'Reasoning…' : 'Sedang menalar…');
      } else if (type === 'tool.generating') {
        const toolHint = sanitizeTerminalText(String(payload.tool_name || payload.name || '')).trim();
        startTurnProgress(
          toolHint
            ? (en ? `Preparing ${toolHint}…` : `Menyiapkan ${toolHint}…`)
            : (en ? 'Preparing tool…' : 'Menyiapkan tool…'),
        );
        setStatus(en ? 'Hermes is preparing a tool…' : 'Hermes sedang menyiapkan tool…');
      } else if (type === 'message.delta') {
        if (payload.text === null) {
          setMessages((current) => current.map((m) => (m.streaming ? { ...m, streaming: false } : m)));
          return;
        }
        const chunk = payload.text;
        if (typeof chunk !== 'string' || !chunk) return;
        startTurnProgress(en ? 'Writing reply…' : 'Menulis jawaban…');
        setStatus(en ? 'Hermes is replying…' : 'Hermes sedang menjawab…');
        const reasoningSnap = liveReasoningRef.current.trim();
        setMessages((current) => {
          const copy = [...current];
          const index = copy.findIndex((m) => m.streaming);
          if (index < 0) {
            copy.push({
              key: `a-${newId()}`,
              role: 'assistant',
              text: chunk,
              streaming: true,
              ...(reasoningSnap ? { reasoning: reasoningSnap } : {}),
            });
            return copy;
          }
          copy[index] = {
            ...copy[index],
            text: copy[index].text + chunk,
            ...(reasoningSnap && !copy[index].reasoning ? { reasoning: reasoningSnap } : {}),
          };
          return copy;
        });
        if (!stickToBottomRef.current) setHasUnseenBelow(true);
      } else if (type === 'message.interim') {
        if (typeof payload.text === 'string' && payload.text) {
          const clean = sanitizeTerminalText(payload.text);
          if (!clean) return;
          startTurnProgress(en ? 'Writing reply…' : 'Menulis jawaban…');
          const reasoningSnap = liveReasoningRef.current.trim();
          setMessages((current) => {
            const index = current.findIndex((m) => m.streaming);
            if (index < 0) {
              return [
                ...current,
                {
                  key: `a-${newId()}`,
                  role: 'assistant',
                  text: clean,
                  streaming: true,
                  ...(reasoningSnap ? { reasoning: reasoningSnap } : {}),
                },
              ];
            }
            const copy = [...current];
            const prev = copy[index];
            copy[index] = { ...prev, text: prev.text ? `${prev.text}\n${clean}` : clean };
            return copy;
          });
          if (!stickToBottomRef.current) setHasUnseenBelow(true);
        }
      } else if (type === 'tool.start') {
        const meta = toolMetaFromEvent('tool.start', payload);
        if (!meta) return;
        const toolKey = `t-${payload.tool_id || payload.tool_call_id || newId()}`;
        startTurnProgress(en ? `Running ${meta.name}…` : `Menjalankan ${meta.name}…`);
        setThinkingDetail(meta.context || '');
        setStatus(en ? `Running ${meta.name}…` : `Menjalankan ${meta.name}…`);
        setMessages((current) => [
          ...current.map((m) => (m.streaming ? { ...m, streaming: false } : m)),
          { key: toolKey, role: 'tool', text: '', tool: meta },
        ]);
        scrollOrFlag();
      } else if (type === 'tool.progress') {
        const line = sanitizeTerminalText(String(payload.line || payload.message || payload.text || '')).trim();
        if (line) {
          const preview = line.split(/\r?\n/)[0]?.slice(0, 120) || '';
          if (preview) setThinkingDetail(preview);
        }
        const id = String(payload.tool_id || payload.tool_call_id || '');
        if (id && line) {
          const toolKey = `t-${id}`;
          setMessages((current) => current.map((m) => {
            if (m.role !== 'tool' || m.key !== toolKey || !m.tool) return m;
            const prevDetail = m.tool.detail ? `${m.tool.detail}\n` : '';
            return { ...m, tool: { ...m.tool, detail: `${prevDetail}${line}` } };
          }));
        }
      } else if (type === 'tool.complete') {
        const meta = toolMetaFromEvent('tool.complete', payload);
        if (!meta) return;
        const id = String(payload.tool_id || payload.tool_call_id || '');
        const toolKey = `t-${id}`;
        setThinkingPhase(en ? 'Analyzing results…' : 'Menganalisis hasil…');
        setThinkingDetail('');
        setMessages((current) => {
          const exists = id && current.some((m) => m.role === 'tool' && m.key === toolKey);
          if (!exists) {
            return [...current, { key: id ? toolKey : `t-${newId()}`, role: 'tool', text: meta.detail || '', tool: meta }];
          }
          return current.map((m) => {
            if (m.role !== 'tool' || m.key !== toolKey) return m;
            return {
              ...m,
              text: meta.detail || '',
              tool: { ...(m.tool || { name: meta.name }), ...meta },
            };
          });
        });
      } else if (type === 'message.complete') {
        const finalReasoning = sanitizeTerminalText(
          String(payload.reasoning || payload.reasoning_content || liveReasoningRef.current || ''),
        ).trim();
        clearTurnProgress();
        setStatus(sanitizeTerminalText(String(payload.error || payload.failure_reason || '')));
        setMessages((current) => {
          const lastIndex = current.findIndex((m) => m.streaming);
          if (lastIndex >= 0) {
            const copy = [...current];
            const last = copy[lastIndex];
            const rawFallback = !payload.response_reused && typeof payload.text === 'string' ? payload.text : '';
            const useTransformed = Boolean(payload.response_transformed && typeof payload.text === 'string' && payload.text.trim());
            const cleanText = useTransformed
              ? sanitizeTerminalText(payload.text)
              : (sanitizeTerminalText(last.text) || sanitizeTerminalText(rawFallback));
            copy[lastIndex] = {
              ...last,
              text: cleanText,
              streaming: false,
              ...(finalReasoning ? { reasoning: finalReasoning } : {}),
            };
            return copy;
          }
          if (!payload.response_reused && typeof payload.text === 'string' && payload.text) {
            const cleanText = sanitizeTerminalText(payload.text);
            if (cleanText) {
              return [
                ...current,
                {
                  key: `f-${newId()}`,
                  role: 'assistant',
                  text: cleanText,
                  ...(finalReasoning ? { reasoning: finalReasoning } : {}),
                },
              ];
            }
          }
          return current;
        });
        if (!stickToBottomRef.current) setHasUnseenBelow(true);
      } else if (type === 'review.summary') {
        const detail = sanitizeTerminalText(String(payload.text || payload.summary || '')).trim();
        if (detail) {
          appendActivity({
            kind: 'review',
            tone: 'ok',
            title: en ? 'Self-improvement review' : 'Evaluasi mandiri & skill',
            detail,
          }, detail);
        }
      } else if (type === 'plugin.card') {
        const cardTitle = sanitizeTerminalText(String(payload.title || payload.plugin || 'Plugin')).trim();
        const detail = sanitizeTerminalText(String(payload.body || payload.text || payload.summary || '')).trim();
        const tone = payload.tone === 'error' ? 'error' : payload.tone === 'warn' ? 'warn' : 'info';
        if (cardTitle || detail) {
          appendActivity({
            kind: 'plugin',
            tone,
            title: cardTitle || 'Plugin',
            ...(detail ? { detail } : {}),
          });
        }
      } else if (type === 'agent.print') {
        const detail = sanitizeTerminalText(String(payload.text || payload.message || '')).trim();
        if (detail) {
          appendActivity({
            kind: 'notice',
            tone: 'info',
            title: 'Hermes',
            detail,
          }, detail);
        }
      } else if (type === 'background.complete' || type === 'btw.complete') {
        const bgTitle = type === 'btw.complete'
          ? (en ? 'Side note (/btw)' : 'Catatan samping (/btw)')
          : (en ? 'Background task finished' : 'Tugas latar selesai');
        const detail = sanitizeTerminalText(
          String(payload.result_text || payload.text || payload.summary || payload.title || ''),
        ).trim();
        appendActivity({
          kind: 'background',
          tone: payload.is_error ? 'error' : 'ok',
          title: bgTitle,
          ...(detail ? { detail } : {}),
        });
      } else if (type === 'subagent.start') {
        const goal = sanitizeTerminalText(String(payload.goal || payload.name || '')).trim();
        startTurnProgress(en ? 'Running subagent…' : 'Menjalankan subagent…');
        if (goal) setThinkingDetail(goal.slice(0, 120));
      } else if (type === 'subagent.progress') {
        const detail = sanitizeTerminalText(String(payload.message || payload.text || payload.status || '')).trim();
        if (detail) setThinkingDetail(detail.split(/\r?\n/)[0]?.slice(0, 120) || '');
      } else if (type === 'subagent.complete') {
        const goal = sanitizeTerminalText(String(payload.goal || payload.name || '')).trim();
        const detail = sanitizeTerminalText(String(payload.summary || payload.result_text || '')).trim();
        const subTitle = en
          ? `Subagent finished${goal ? `: ${goal}` : ''}`
          : `Subagent selesai${goal ? `: ${goal}` : ''}`;
        appendActivity({
          kind: 'subagent',
          tone: payload.is_error ? 'error' : 'ok',
          title: subTitle,
          ...(detail ? { detail } : {}),
        });
      } else if (type === 'skills.changed') {
        setSkillsCatalogTick((n) => n + 1);
      } else if (type === 'notification.show') {
        const note = sanitizeTerminalText(String(payload.text || payload.message || '')).trim();
        if (note) setLiveNotice(note);
      } else if (type === 'notification.clear') {
        setLiveNotice('');
      } else if (type === 'session.title') {
        const nextTitle = typeof payload.title === 'string' ? payload.title : typeof payload.text === 'string' ? payload.text : '';
        if (nextTitle.trim()) setTitle(nextTitle.trim());
      } else if (type === 'session.info') {
        const info = payload.info && typeof payload.info === 'object' ? payload.info : payload;
        if (typeof info.title === 'string' && info.title.trim()) setTitle(info.title.trim());
        if (typeof info.model === 'string' && info.model) setModel(info.model);
        if (typeof info.provider === 'string') setProvider(info.provider);
        if (typeof info.cwd === 'string') setCwd(info.cwd);
        if ('reasoning_effort' in info || 'effort' in info) {
          setReasoning(parseReasoning(info.reasoning_effort ?? info.effort));
        }
      } else if (type === 'status.update' || type === 'notice') {
        const note = sanitizeTerminalText(String(payload.message || payload.status || payload.text || '')).trim();
        if (note) {
          setStatus(note);
          if (type === 'status.update') {
            setThinkingDetail(note.split(/\r?\n/)[0]?.slice(0, 120) || '');
          } else if (!/connection|reconnect|koneksi|terputus/i.test(note)) {
            appendActivity({ kind: 'notice', tone: 'info', title: 'Info', detail: note }, note);
          }
        }
      } else if (type === 'approval.request' || type === 'clarify.request') {
        const item = promptFromCanonicalEvent(type, payload, targetSid, generationRef.current, langRef.current);
        if (item) {
          setPending((current) => upsertPending(current, item));
          setThinkingPhase(
            item.kind === 'clarify'
              ? (en ? 'Waiting for your input…' : 'Menunggu jawaban kamu…')
              : (en ? 'Waiting for approval…' : 'Menunggu persetujuan…'),
          );
          scrollOrFlag();
        }
      } else if (type === 'approval.settled' || type === 'clarify.settled') {
        const promptId = payload.prompt_id ? String(payload.prompt_id) : '';
        if (promptId) {
          setPending((current) => current.filter((p) => p.promptId !== promptId && String(p.frameId) !== promptId));
        }
      } else if (type === 'approval.cancelled') {
        const ids: string[] = Array.isArray(payload.request_ids) ? payload.request_ids.map(String) : [];
        if (ids.length > 0) {
          setPending((current) => current.filter((p) => !p.promptId || !ids.includes(p.promptId)));
        } else {
          setPending((current) => current.filter((p) => !(p.kind === 'approval' && p.sessionId === targetSid)));
        }
      } else if (type === 'error') {
        setStatus(sanitizeTerminalText(String(payload.message || 'error')));
        clearTurnProgress();
      }
      return;
    }

    if (frame.method && frame.id !== undefined) {
      const payload = frame.params || {};
      if (payload.session_id && payload.session_id !== targetSid) return;
      const item = promptFromServerRequest(frame.method, frame.id, payload, targetSid, langRef.current);
      if (item) {
        setPending((current) => upsertPending(current, item));
        setThinkingPhase(
          item.kind === 'clarify'
            ? (en ? 'Waiting for your input…' : 'Menunggu jawaban kamu…')
            : item.kind === 'approval'
              ? (en ? 'Waiting for approval…' : 'Menunggu persetujuan…')
              : (en ? 'Waiting for response…' : 'Menunggu input…'),
        );
        scrollOrFlag();
      }
    }
  }, [adoptGeneration, adoptRevision, clearTurnProgress, startTurnProgress]);

  const connectAndResume = useCallback(async (): Promise<RpcSocket | null> => {
    if (!gatewayId || !sid) return null;
    cleanupRef.current?.();
    cleanupRef.current = null;
    const en = langRef.current === 'en';

    setReconnecting(true);
    try {
      const socket = getConnection(gatewayId) || await connect(gatewayId);
      if (disposedRef.current) return null;

      setRpc(socket);
      const unlistenFrame = socket.onFrame((frame) => handleFrame(frame, sid));
      const unlistenClose = socket.onClosed(() => {
        if (disposedRef.current) return;
        setRpc(null);
        clearTurnProgress();
        setStatus(en ? 'Connection interrupted — reconnecting…' : 'Koneksi terputus — menyambung ulang…');
      });
      cleanupRef.current = () => {
        unlistenFrame();
        unlistenClose();
      };

      const socketEpochValue = socket.getReplayEpoch();
      const canTryWarmReplay =
        messagesCountRef.current > 0
        && lastSeqRef.current > 0
        && Boolean(socketEpochValue)
        && replayEpochRef.current === socketEpochValue;

      if (canTryWarmReplay) {
        try {
          const [warmSnapshot, since] = await Promise.all([
            socket.request('session.resume', {
              session_id: sid,
              omit_messages: true,
              ...(profileRef.current ? { profile: profileRef.current } : {}),
            }, 10_000) as Promise<any>,
            socket.request('session.events.since', {
              session_id: sid,
              last_seen: lastSeqRef.current,
            }, 10_000) as Promise<any>,
          ]);
          if (disposedRef.current) return null;
          if (
            since
            && since.truncated !== true
            && since.snapshot_required !== true
            && since.epoch === replayEpochRef.current
            && Array.isArray(since.events)
          ) {
            adoptGeneration(warmSnapshot?.execution_generation, true);
            adoptRevision(Number(warmSnapshot?.revision ?? 0), true);
            if (warmSnapshot?.info?.title || warmSnapshot?.title) {
              setTitle(String(warmSnapshot?.info?.title || warmSnapshot?.title || ''));
            }
            if (warmSnapshot?.info?.cwd || warmSnapshot?.cwd) {
              setCwd(String(warmSnapshot?.info?.cwd || warmSnapshot?.cwd || ''));
            }
            if (warmSnapshot?.info?.model || warmSnapshot?.model) {
              setModel(warmSnapshot?.info?.model || warmSnapshot?.model || undefined);
            }
            if (warmSnapshot?.info?.provider) setProvider(warmSnapshot.info.provider);
            if ('reasoning_effort' in (warmSnapshot?.info ?? warmSnapshot ?? {})) {
              setReasoning(parseReasoning(warmSnapshot?.info?.reasoning_effort ?? warmSnapshot?.reasoning_effort));
            }
            for (const ev of since.events) {
              if (!ev || typeof ev !== 'object') continue;
              if (typeof ev.seq === 'number' && ev.seq <= lastSeqRef.current) continue;
              handleFrame({ method: 'event', params: ev }, sid);
            }
            if (typeof since.latest_seq === 'number' && since.latest_seq > lastSeqRef.current) {
              lastSeqRef.current = since.latest_seq;
            }
            const hydrated = promptsFromResumeSnapshot(
              {
                ...warmSnapshot,
                open_requests: Array.isArray(since.open_requests) ? since.open_requests : warmSnapshot?.open_requests,
              },
              sid,
              generationRef.current,
              langRef.current,
            );
            setPending(hydrated);
            const warmRunning = Boolean(warmSnapshot?.running);
            if (warmRunning) {
              startTurnProgress(en ? 'Hermes is working…' : 'Hermes sedang bekerja…');
            } else {
              clearTurnProgress();
            }
            setStatus(warmRunning ? (en ? 'Hermes is running…' : 'Hermes sedang berjalan…') : '');
            return socket;
          }
        } catch {
          // Fall back cleanly to full snapshot resume below.
        }
      }

      const snapshot = await socket.request('session.resume', {
        session_id: sid,
        display_projection: true,
        ...(profileRef.current ? { profile: profileRef.current } : {}),
      }) as any;
      if (disposedRef.current) return null;

      replayEpochRef.current = socket.getReplayEpoch() ?? (typeof snapshot?.replay_epoch === 'string' ? snapshot.replay_epoch : null);
      if (typeof snapshot?.latest_seq === 'number' && Number.isFinite(snapshot.latest_seq)) {
        lastSeqRef.current = snapshot.latest_seq;
      } else {
        lastSeqRef.current = 0;
      }

      adoptGeneration(snapshot?.execution_generation, true);
      adoptRevision(Number(snapshot?.revision ?? 0), true);
      setTitle(String(snapshot?.info?.title || snapshot?.title || ''));
      setCwd(String(snapshot?.info?.cwd || snapshot?.cwd || ''));
      setModel(snapshot?.info?.model || snapshot?.model || undefined);
      setProvider(snapshot?.info?.provider || undefined);
      setReasoning(parseReasoning(snapshot?.info?.reasoning_effort ?? snapshot?.reasoning_effort));

      const sourceRows = Array.isArray(snapshot?.display_messages) ? snapshot.display_messages : (snapshot?.messages || []);
      stickToBottomRef.current = true;
      setShowScrollBottom(false);
      setHasUnseenBelow(false);
      setMessages(normalizeHistoryRows(sourceRows));

      const running = Boolean(snapshot?.running);
      setLiveNotice('');
      if (running) {
        liveReasoningRef.current = '';
        setLiveReasoning('');
        setThinkingDetail('');
        startTurnProgress(en ? 'Hermes is working…' : 'Hermes sedang bekerja…');
      } else {
        clearTurnProgress();
      }
      setStatus(running ? (en ? 'Hermes is running…' : 'Hermes sedang berjalan…') : '');

      const hydrated = promptsFromResumeSnapshot(snapshot, sid, generationRef.current, langRef.current);
      setPending(hydrated);
      if (hydrated.length > 0 && running) {
        setThinkingPhase(
          hydrated[0].kind === 'clarify'
            ? (en ? 'Waiting for your input…' : 'Menunggu jawaban kamu…')
            : (en ? 'Waiting for approval…' : 'Menunggu persetujuan…'),
        );
      }

      requestAnimationFrame(() => scrollToBottom(false));
      return socket;
    } catch (e) {
      if (!disposedRef.current) {
        setStatus(e instanceof Error ? e.message : String(e));
      }
      return null;
    } finally {
      if (!disposedRef.current) setReconnecting(false);
    }
  }, [gatewayId, sid, connect, getConnection, handleFrame, adoptGeneration, adoptRevision, scrollToBottom, startTurnProgress, clearTurnProgress]);

  const resumeSessionSafe = useCallback((): Promise<RpcSocket | null> => {
    if (resumeInflightRef.current) return resumeInflightRef.current;
    const task = connectAndResume().finally(() => {
      if (resumeInflightRef.current === task) resumeInflightRef.current = null;
    });
    resumeInflightRef.current = task;
    return task;
  }, [connectAndResume]);

  useEffect(() => {
    if (!gatewayId || !sid) return;
    setFocusedSession(gatewayId, sid);
    return () => setFocusedSession(null, null);
  }, [gatewayId, sid, setFocusedSession]);

  useEffect(() => {
    disposedRef.current = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (ready) {
      timer = setTimeout(() => { void resumeSessionSafe(); }, 0);
    }
    return () => {
      if (timer) clearTimeout(timer);
      disposedRef.current = true;
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [ready, resumeSessionSafe]);

  useEffect(() => {
    if (!ready || !gatewayId) return;
    const liveConn = getConnection(gatewayId);
    if (liveConn?.isOpen && rpcRef.current !== liveConn) {
      void resumeSessionSafe();
    }
  }, [ready, gatewayId, socketEpoch, getConnection, resumeSessionSafe]);

  useEffect(() => {
    if (!ready || !gatewayId) return;
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' || disposedRef.current) return;
      ensureConnected(gatewayId)
        .then((sock) => {
          if (disposedRef.current) return;
          if (!rpcRef.current?.isOpen || (sock && rpcRef.current !== sock)) {
            void resumeSessionSafe();
          }
        })
        .catch(() => {});
    });
    return () => sub.remove();
  }, [ready, gatewayId, ensureConnected, resumeSessionSafe]);

  const send = async (value: string, attachments: UploadedAttachment[]) => {
    const activeRpc = rpc?.isOpen ? rpc : await connectAndResume();
    if (!activeRpc) throw new Error(tx('Koneksi terputus — coba lagi', 'Connection lost — try again'));

    const profileParam = profileRef.current ? { profile: profileRef.current } : {};
    const trimmed = value.trim();

    if (attachments.length === 0 && /^\/[a-zA-Z0-9_-]+(\s+.*)?$/.test(trimmed)) {
      append({ key: `u-${newId()}`, role: 'user', text: trimmed });
      setStatus(tx(`Menjalankan ${trimmed.split(/\s+/)[0]}…`, `Running ${trimmed.split(/\s+/)[0]}…`));
      try {
        const res = await activeRpc.request('slash.exec', {
          session_id: sid,
          command: trimmed,
          ...profileParam,
        }) as any;
        const reply = sanitizeTerminalText(String(res?.output || res?.message || res?.text || res?.reply || ''));
        if (reply) append({ key: `s-${newId()}`, role: 'system', text: reply });
        setStatus('');
        if (res?.refresh || res?.mutated) await connectAndResume();
        return;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/-32601|method not found|unsupported/i.test(msg)) {
          setStatus(msg);
          throw e;
        }
      }
    }

    const attachmentTags = attachments
      .filter((a) => a.kind !== 'image' || !a.path)
      .map((a) => (
        a.kind === 'image'
          ? `[${tx('gambar', 'image')}: ${a.name}]`
          : `[${tx('berkas', 'file')}: ${a.name}]`
      ))
      .join('\n');
    const localImages = attachments
      .filter((a) => a.kind === 'image' && Boolean(a.path))
      .map((a) => a.path as string);
    const localText = [trimmed, attachmentTags].filter(Boolean).join('\n\n');
    append({
      key: `u-${newId()}`,
      role: 'user',
      text: localText,
      ...(localImages.length ? { images: localImages } : {}),
    });

    const wireText = composePromptText(trimmed, attachments);
    const wireImages = submitAttachments(attachments);

    try {
      liveReasoningRef.current = '';
      setLiveReasoning('');
      setThinkingDetail('');
      startTurnProgress(tx('Mengirim ke Hermes…', 'Sending to Hermes…'));
      setStatus(tx('Mengirim…', 'Sending…'));
      await activeRpc.request('prompt.submit', {
        session_id: sid,
        text: wireText,
        submission_id: newId(),
        ...(wireImages.length ? { attachments: wireImages } : {}),
        ...profileParam,
      });
    } catch (e) {
      clearTurnProgress();
      const message = e instanceof Error ? e.message : String(e);
      setStatus(message);
      throw e;
    }
  };

  const steer = async (value: string) => {
    const activeRpc = rpc?.isOpen ? rpc : await connectAndResume();
    if (!activeRpc) throw new Error(tx('Koneksi terputus — coba lagi', 'Connection lost — try again'));
    const trimmed = value.trim();
    if (!trimmed) return;
    const profileParam = profileRef.current ? { profile: profileRef.current } : {};
    try {
      await activeRpc.request('session.steer', {
        session_id: sid,
        execution_generation: generationRef.current,
        text: trimmed,
        ...profileParam,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes('stale_generation')) throw e;
      const snap = await activeRpc.request('session.resume', {
        session_id: sid,
        omit_messages: true,
        ...profileParam,
      }) as any;
      adoptGeneration(snap?.execution_generation, true);
      await activeRpc.request('session.steer', {
        session_id: sid,
        execution_generation: generationRef.current,
        text: trimmed,
        ...profileParam,
      });
    }
    append({ key: `u-${newId()}`, role: 'user', text: `[${tx('arahan', 'steer')}] ${trimmed}` });
    setStatus(tx('Mengirim arahan…', 'Sending steer…'));
  };

  const interrupt = async () => {
    if (!rpc?.isOpen) return;
    const profileParam = profileRef.current ? { profile: profileRef.current } : {};
    try {
      await rpc.request('session.interrupt', {
        session_id: sid,
        execution_generation: generationRef.current,
        ...profileParam,
      });
      clearTurnProgress();
      setStatus(tx('Dihentikan', 'Stopped'));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('stale_generation')) {
        try {
          const snap = await rpc.request('session.resume', {
            session_id: sid,
            omit_messages: true,
            ...profileParam,
          }) as any;
          adoptGeneration(snap?.execution_generation, true);
          await rpc.request('session.interrupt', {
            session_id: sid,
            execution_generation: generationRef.current,
            ...profileParam,
          });
          clearTurnProgress();
          setStatus(tx('Dihentikan', 'Stopped'));
          return;
        } catch (retryErr) {
          setStatus(retryErr instanceof Error ? retryErr.message : String(retryErr));
          return;
        }
      }
      setStatus(msg);
    }
  };

  const answer = async (item: PendingPrompt, submission: PromptSubmission, qid?: string) => {
    const activeRpc = rpcRef.current?.isOpen ? rpcRef.current : await resumeSessionSafe();
    if (!activeRpc?.isOpen) {
      setStatus(tx('Koneksi terputus — mencoba menyambung ulang…', 'Connection lost — attempting reconnect…'));
      return;
    }
    setSubmittingPromptKeys((cur) => ({ ...cur, [item.key]: true }));
    try {
      const result = await submitPromptAnswer(activeRpc, item, submission, {
        qid,
        profile: profileRef.current,
        onAdoptGeneration: (g) => adoptGeneration(g, true),
      });
      if (result.resolved) {
        setPending((current) => current.filter((p) => p.key !== item.key));
        if (busy) {
          setThinkingPhase(tx('Melanjutkan proses…', 'Continuing…'));
        }
      } else if (result.lockedAnswers) {
        setPending((current) =>
          current.map((p) => (p.key === item.key ? { ...p, answers: result.lockedAnswers } : p)),
        );
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmittingPromptKeys((cur) => {
        const { [item.key]: _done, ...rest } = cur;
        return rest;
      });
    }
  };

  const runMenuAction = async (action: () => Promise<void>) => {
    setMenuBusy(true);
    setMenuError('');
    try {
      await action();
    } catch (e) {
      setMenuError(e instanceof Error ? e.message : String(e));
    } finally {
      setMenuBusy(false);
    }
  };

  const activelyStreamingProse = useMemo(
    () => messages.some((m) => m.role === 'assistant' && m.streaming && m.text.trim().length > 0),
    [messages],
  );

  const renderItem = ({ item }: { item: DisplayTranscriptEntry }) => {
    if (item.kind === 'tool_group') {
      return <TranscriptToolGroup tools={item.tools} />;
    }
    return <TranscriptMessage item={item.item} style={styles.transcript} />;
  };

  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      <Stack.Screen
        options={{
          title: title || 'Chat',
          headerLeft: !router.canGoBack()
            ? () => (
                <Pressable
                  onPress={() => router.replace('/workspace')}
                  accessibilityRole="button"
                  accessibilityLabel={tx('Kembali ke workspace', 'Back to workspace')}
                  hitSlop={8}
                  style={styles.headerBtn}
                >
                  <Ionicons name="arrow-back" size={22} color={theme.text} />
                </Pressable>
              )
            : undefined,
          headerRight: () => (
            <Pressable
              onPress={() => {
                setMenuMode('actions');
                setRenameDraft(title);
                setMenuError('');
                setMenuOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={tx('Menu sesi', 'Session menu')}
              hitSlop={8}
              style={styles.headerBtn}
            >
              <Ionicons name="ellipsis-horizontal" size={20} color={theme.text} />
            </Pressable>
          ),
        }}
      />

      <KeyboardShiftView style={styles.keyboard}>
        {!rpc ? (
          reconnecting || (gatewayId && (connectionStates[gatewayId] === 'reconnecting' || connectionStates[gatewayId] === 'connecting')) ? (
            <View style={styles.reconnectingBar} testID="session-reconnecting-bar">
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={styles.reconnectingText}>
                {tx('Menyambung ulang otomatis…', 'Reconnecting automatically…')}
              </Text>
            </View>
          ) : (
            <View style={styles.reconnectBar}>
              <Text style={styles.reconnectText}>{tx('Terputus dari gateway', 'Disconnected from gateway')}</Text>
              <Button label={tx('Sambung ulang', 'Reconnect')} onPress={() => resumeSessionSafe()} compact />
            </View>
          )
        ) : null}

        <View style={styles.listArea}>
          <TranscriptMediaProvider value={mediaConn}>
            <FlatList
              ref={listRef}
              data={displayEntries}
              keyExtractor={(item) => item.key}
              renderItem={renderItem}
              keyboardShouldPersistTaps="handled"
              scrollEventThrottle={16}
              onLayout={(e) => {
                layoutHeightRef.current = e.nativeEvent.layout.height;
                if (stickToBottomRef.current && !userDraggingRef.current && messagesLenRef.current > 0) {
                  listRef.current?.scrollToEnd({ animated: false });
                } else {
                  syncScrollMetrics();
                }
              }}
              onContentSizeChange={(_w, h) => {
                contentHeightRef.current = h;
                if ((jumpingRef.current || stickToBottomRef.current) && !userDraggingRef.current && messagesLenRef.current > 0) {
                  listRef.current?.scrollToEnd({ animated: false });
                } else {
                  syncScrollMetrics();
                }
              }}
              onScrollBeginDrag={() => {
                userDraggingRef.current = true;
                jumpingRef.current = false;
                if (jumpTimerRef.current) {
                  clearTimeout(jumpTimerRef.current);
                  jumpTimerRef.current = null;
                }
              }}
              onScrollEndDrag={() => {
                userDraggingRef.current = false;
                syncScrollMetrics();
              }}
              onMomentumScrollEnd={() => {
                userDraggingRef.current = false;
                syncScrollMetrics();
              }}
              onScroll={(e) => {
                const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
                const prevOffset = scrollOffsetRef.current;
                scrollOffsetRef.current = contentOffset.y;
                layoutHeightRef.current = layoutMeasurement.height;
                contentHeightRef.current = contentSize.height;
                const shouldShow = shouldShowScrollToBottom({
                  contentHeight: contentSize.height,
                  layoutHeight: layoutMeasurement.height,
                  offsetY: contentOffset.y,
                  messageCount: messagesLenRef.current,
                });
                if (!jumpingRef.current) {
                  if (shouldShow && (userDraggingRef.current || contentOffset.y < prevOffset - 2)) {
                    stickToBottomRef.current = false;
                  } else if (!shouldShow) {
                    stickToBottomRef.current = true;
                  }
                }
                setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
                if (!shouldShow) {
                  setHasUnseenBelow((prev) => (prev ? false : prev));
                }
              }}
              onScrollToIndexFailed={(info) => {
                const approx = Math.max(0, info.averageItemLength * info.index);
                listRef.current?.scrollToOffset({ offset: approx, animated: false });
                setTimeout(() => {
                  listRef.current?.scrollToEnd({ animated: false });
                }, 60);
              }}
              contentContainerStyle={[styles.list, displayEntries.length === 0 && !busy && styles.listEmpty]}
              ListHeaderComponent={(
                <>
                  <HermesStatusBar cells={[
                    { label: tx('sesi', 'session'), value: sid.slice(-8) },
                    { label: tx('pesan', 'msgs'), value: String(messages.length) },
                    { label: tx('penalaran', 'reasoning'), value: reasoning || undefined },
                    { label: 'gen', value: generation ? String(generation) : undefined },
                  ]} />
                  {status ? <Text style={styles.status}>{status}</Text> : null}
                </>
              )}
              ListFooterComponent={(
                <>
                  {liveNotice ? (
                    <View style={styles.liveNoticeBanner} testID="hermes-live-notice">
                      <Text style={styles.liveNoticeText}>{liveNotice}</Text>
                    </View>
                  ) : null}
                  {busy && !activelyStreamingProse ? (
                    <HermesThinkingIndicator
                      phaseLabel={
                        pending.length > 0
                          ? (pending[0].kind === 'clarify'
                              ? tx('Menunggu jawaban kamu…', 'Waiting for your input…')
                              : tx('Menunggu persetujuan…', 'Waiting for approval…'))
                          : (thinkingPhase || tx('Sedang berpikir…', 'Thinking…'))
                      }
                      detailText={thinkingDetail}
                      reasoningText={liveReasoning}
                      startedAt={busyStartedAt}
                    />
                  ) : null}
                </>
              )}
              ListEmptyComponent={!reconnecting && !busy ? (
                <View style={styles.emptyChat}>
                  <Text style={styles.emptyChatTitle}>
                    {tx('Mulai percakapan dengan Hermes', 'Start a conversation with Hermes')}
                  </Text>
                  <Text style={styles.emptyChatSub} numberOfLines={2}>
                    {[cwd, model].filter(Boolean).join(' · ') || tx('Tulis pesan atau /help untuk perintah.', 'Write a message or /help for commands.')}
                  </Text>
                </View>
              ) : undefined}
            />
          </TranscriptMediaProvider>

          {showScrollBottom ? (
            <View style={styles.scrollBottomWrap} pointerEvents="box-none">
              <Pressable
                onPress={() => scrollToBottom(true)}
                accessibilityRole="button"
                accessibilityLabel={tx('Ke paling bawah percakapan', 'Scroll to bottom of conversation')}
                testID="scroll-to-bottom-button"
                hitSlop={8}
                style={({ pressed }) => [
                  styles.scrollBottomBtn,
                  hasUnseenBelow && styles.scrollBottomBtnActive,
                  pressed && styles.scrollBottomBtnPressed,
                ]}
              >
                {hasUnseenBelow ? <View style={styles.scrollBottomDot} /> : null}
                <Ionicons
                  name="arrow-down"
                  size={15}
                  color={hasUnseenBelow ? theme.accent : theme.text}
                />
                <Text style={[styles.scrollBottomText, hasUnseenBelow && styles.scrollBottomTextActive]}>
                  {hasUnseenBelow ? tx('Pesan baru', 'New messages') : tx('Ke bawah', 'Bottom')}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {pending.map((item) => (
          <PromptSheetCard
            key={item.key}
            prompt={item}
            submitting={Boolean(submittingPromptKeys[item.key])}
            onSubmit={(submission, qid) => answer(item, submission, qid)}
          />
        ))}

        <Composer
          rpc={rpc}
          ensureRpc={resumeSessionSafe}
          gateway={gateway}
          sessionId={sid}
          revision={revision}
          generation={generation}
          model={model}
          provider={provider}
          reasoning={reasoning}
          busy={busy}
          skillsTick={skillsCatalogTick}
          keyboardVisible={keyboardVisible}
          onSend={send}
          onSteer={steer}
          onInterrupt={interrupt}
          onModelChange={(nextModel, nextProvider, nextRevision, nextGeneration) => {
            setModel(nextModel);
            setProvider(nextProvider);
            adoptRevision(nextRevision);
            adoptGeneration(nextGeneration);
          }}
          onReasoningChange={(effort, nextRevision, nextGeneration) => {
            setReasoning(effort);
            adoptRevision(nextRevision);
            adoptGeneration(nextGeneration);
          }}
        />
      </KeyboardShiftView>

      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => { if (!menuBusy) setMenuOpen(false); }}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => { if (!menuBusy) setMenuOpen(false); }} />
          <View style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 8), marginBottom: keyboardHeight }]}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle} numberOfLines={1}>{title || tx('Detail sesi', 'Session details')}</Text>
              <Pressable
                onPress={() => { if (!menuBusy) setMenuOpen(false); }}
                accessibilityRole="button"
                accessibilityLabel={tx('Tutup', 'Close')}
                hitSlop={8}
              >
                <Ionicons name="close" size={20} color={theme.muted} />
              </Pressable>
            </View>

            <View style={styles.infoBox}>
              <Text style={styles.infoLine} numberOfLines={1}>{`ID: ${sid}`}</Text>
              {cwd ? <Text style={styles.infoLine} numberOfLines={1} ellipsizeMode="head">{`${tx('Folder', 'Folder')}: ${cwd}`}</Text> : null}
              <Text style={styles.infoLine} numberOfLines={1}>
                {`Model: ${model || 'default'} · rev ${revision} · gen ${generation}`}
              </Text>
            </View>

            {menuError ? <Text style={styles.menuError}>{menuError}</Text> : null}

            {menuMode === 'actions' ? (
              <View style={styles.menuList}>
                <Pressable onPress={() => setMenuMode('rename')} style={styles.menuRow}>
                  <Ionicons name="create-outline" size={18} color={theme.text} />
                  <Text style={styles.menuText}>{tx('Ubah judul sesi', 'Rename session')}</Text>
                </Pressable>
                <Pressable
                  disabled={menuBusy}
                  onPress={() => runMenuAction(async () => {
                    const conn = rpc?.isOpen ? rpc : await connectAndResume();
                    if (!conn) throw new Error(tx('Gateway terputus.', 'Gateway disconnected.'));
                    await compressSession(conn, {
                      sessionId: sid,
                      expectedRevision: revisionRef.current,
                      expectedGeneration: generationRef.current,
                      profile: profileRef.current,
                    });
                    setMenuOpen(false);
                    await connectAndResume();
                  })}
                  style={styles.menuRow}
                >
                  <Ionicons name="contract-outline" size={18} color={theme.text} />
                  <Text style={styles.menuText}>{tx('Ringkas konteks sesi', 'Compress context')}</Text>
                </Pressable>
                <Pressable
                  disabled={menuBusy}
                  onPress={() => runMenuAction(async () => {
                    const conn = rpc?.isOpen ? rpc : await connectAndResume();
                    if (!conn) throw new Error(tx('Gateway terputus.', 'Gateway disconnected.'));
                    const { branchedSessionId } = await branchSession(conn, {
                      sessionId: sid,
                      expectedRevision: revisionRef.current,
                      expectedGeneration: generationRef.current,
                      title: title ? `${title} (${tx('cabang', 'branch')})` : tx('Cabang sesi', 'Branched session'),
                      profile: profileRef.current,
                    });
                    setMenuOpen(false);
                    router.push(`/session/${gatewayId}/${encodeURIComponent(branchedSessionId)}`);
                  })}
                  style={styles.menuRow}
                >
                  <Ionicons name="git-branch-outline" size={18} color={theme.text} />
                  <Text style={styles.menuText}>{tx('Cabangkan sesi', 'Branch session')}</Text>
                </Pressable>
                <Pressable onPress={() => setMenuMode('confirmReset')} style={styles.menuRow}>
                  <Ionicons name="refresh-outline" size={18} color={theme.warn} />
                  <Text style={[styles.menuText, { color: theme.warn }]}>{tx('Reset riwayat sesi', 'Reset session history')}</Text>
                </Pressable>
                <Pressable onPress={() => setMenuMode('confirmDelete')} style={styles.menuRow}>
                  <Ionicons name="trash-outline" size={18} color={theme.danger} />
                  <Text style={[styles.menuText, { color: theme.danger }]}>{tx('Hapus sesi', 'Delete session')}</Text>
                </Pressable>
              </View>
            ) : null}

            {menuMode === 'rename' ? (
              <View style={styles.menuSub}>
                <TextInput
                  value={renameDraft}
                  onChangeText={setRenameDraft}
                  placeholder={tx('Judul sesi', 'Session title')}
                  placeholderTextColor={theme.dim}
                  style={styles.sheetInput}
                  autoFocus
                />
                <View style={styles.menuActions}>
                  <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                    <Text style={styles.secondaryText}>{tx('Kembali', 'Back')}</Text>
                  </Pressable>
                  <Pressable
                    disabled={menuBusy || !renameDraft.trim()}
                    onPress={() => runMenuAction(async () => {
                      const conn = rpc?.isOpen ? rpc : await connectAndResume();
                      if (!conn) throw new Error(tx('Gateway terputus.', 'Gateway disconnected.'));
                      const cleanTitle = renameDraft.trim();
                      await renameSession(conn, {
                        sessionId: sid,
                        expectedRevision: revisionRef.current,
                        title: cleanTitle,
                        profile: profileRef.current,
                      });
                      setTitle(cleanTitle);
                      setMenuOpen(false);
                    })}
                    style={[styles.primaryBtn, (menuBusy || !renameDraft.trim()) && { opacity: 0.5 }]}
                  >
                    <Text style={styles.primaryText}>{menuBusy ? tx('Menyimpan…', 'Saving…') : tx('Simpan', 'Save')}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {menuMode === 'confirmReset' ? (
              <View style={styles.menuSub}>
                <Text style={styles.confirmCopy}>{tx('Reset semua pesan pada sesi ini?', 'Reset all messages in this session?')}</Text>
                <View style={styles.menuActions}>
                  <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                    <Text style={styles.secondaryText}>{tx('Batal', 'Cancel')}</Text>
                  </Pressable>
                  <Pressable
                    disabled={menuBusy}
                    onPress={() => runMenuAction(async () => {
                      const conn = rpc?.isOpen ? rpc : await connectAndResume();
                      if (!conn) throw new Error(tx('Gateway terputus.', 'Gateway disconnected.'));
                      await resetSession(conn, {
                        sessionId: sid,
                        expectedRevision: revisionRef.current,
                        expectedGeneration: generationRef.current,
                        profile: profileRef.current,
                      });
                      setMenuOpen(false);
                      await connectAndResume();
                    })}
                    style={styles.dangerBtn}
                  >
                    <Text style={styles.dangerText}>{menuBusy ? tx('Mereset…', 'Resetting…') : tx('Ya, reset', 'Yes, reset')}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {menuMode === 'confirmDelete' ? (
              <View style={styles.menuSub}>
                <Text style={styles.confirmCopy}>{tx('Hapus sesi ini secara permanen?', 'Permanently delete this session?')}</Text>
                <View style={styles.menuActions}>
                  <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                    <Text style={styles.secondaryText}>{tx('Batal', 'Cancel')}</Text>
                  </Pressable>
                  <Pressable
                    disabled={menuBusy}
                    onPress={() => runMenuAction(async () => {
                      const conn = rpc?.isOpen ? rpc : await connectAndResume();
                      if (!conn) throw new Error(tx('Gateway terputus.', 'Gateway disconnected.'));
                      await deleteSession(conn, {
                        sessionId: sid,
                        expectedRevision: revisionRef.current,
                        expectedGeneration: generationRef.current,
                        profile: profileRef.current,
                      });
                      setMenuOpen(false);
                      router.back();
                    })}
                    style={styles.dangerBtn}
                  >
                    <Text style={styles.dangerText}>{menuBusy ? tx('Menghapus…', 'Deleting…') : tx('Ya, hapus', 'Yes, delete')}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  keyboard: { flex: 1 },
  listArea: { flex: 1, position: 'relative' },
  headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  reconnectingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: theme.accentSoft,
    borderBottomWidth: 1,
    borderColor: '#3A5B91',
  },
  reconnectingText: { color: theme.accentText, fontSize: 12, fontWeight: '600' },
  reconnectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: theme.surfaceAlt,
    borderBottomWidth: 1,
    borderColor: theme.border,
  },
  reconnectText: { color: theme.dangerText, fontSize: 12, fontWeight: '700' },
  list: { padding: 14, paddingBottom: 24 },
  listEmpty: { flexGrow: 1 },
  scrollBottomWrap: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    left: 16,
    alignItems: 'center',
  },
  scrollBottomBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.borderStrong,
    backgroundColor: 'rgba(17, 21, 27, 0.94)',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
  },
  scrollBottomBtnActive: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  scrollBottomBtnPressed: {
    opacity: 0.85,
  },
  scrollBottomDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: theme.accent,
  },
  scrollBottomText: {
    color: theme.text,
    fontSize: 12,
    fontWeight: '700',
  },
  scrollBottomTextActive: {
    color: theme.accent,
  },
  status: { color: theme.accent, fontSize: 11, marginTop: 8, marginBottom: 4, textAlign: 'center' },
  liveNoticeBanner: {
    backgroundColor: theme.surfaceAlt,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 10,
  },
  liveNoticeText: { color: theme.text, fontSize: 12, lineHeight: 17 },
  emptyChat: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 24, gap: 6 },
  emptyChatTitle: { color: theme.text, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  emptyChatSub: { color: theme.dim, fontSize: 12, textAlign: 'center', lineHeight: 18 },
  transcript: { marginBottom: 12 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: theme.panel, borderTopLeftRadius: 16, borderTopRightRadius: 16,
    borderTopWidth: 1, borderColor: theme.border, padding: 16, gap: 10,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  sheetTitle: { color: theme.text, fontSize: 15, fontWeight: '600', flex: 1 },
  infoBox: {
    padding: 10, borderRadius: theme.radiusSmall, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface, gap: 3,
  },
  infoLine: { color: theme.muted, fontSize: 11, fontFamily: theme.mono },
  menuError: { color: theme.danger, fontSize: 12 },
  menuList: { gap: 2 },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 6 },
  menuText: { color: theme.text, fontSize: 14, fontWeight: '500' },
  menuSub: { gap: 10 },
  sheetInput: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14,
  },
  menuActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  secondaryBtn: {
    paddingHorizontal: 14, minHeight: 36, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  secondaryText: { color: theme.text, fontSize: 13, fontWeight: '500' },
  primaryBtn: {
    paddingHorizontal: 14, minHeight: 36, borderRadius: theme.radiusSmall,
    backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center',
  },
  primaryText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  confirmCopy: { color: theme.text, fontSize: 13, lineHeight: 19 },
  dangerBtn: {
    paddingHorizontal: 14, minHeight: 36, borderRadius: theme.radiusSmall,
    backgroundColor: theme.danger, alignItems: 'center', justifyContent: 'center',
  },
  dangerText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
});
