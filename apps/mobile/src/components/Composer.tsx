import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  MAX_ATTACHMENT_BYTES,
  detachAttachment,
  formatBytes,
  uploadAttachment,
  type UploadedAttachment,
} from '../lib/hermes/attachments';
import type { RpcSocket } from '../lib/hermes/rpc';
import {
  fetchModelOptions,
  pickSessionModel,
  pickSessionReasoning,
  type ModelProviderRow,
  type ReasoningEffort,
} from '../lib/hermes/sessionModel';
import type { GatewayConfig } from '../lib/hermes/types';
import { useI18n } from '../lib/i18n';
import { KeyboardShiftView } from '../lib/useKeyboardInset';
import { theme } from '../theme';

type Props = {
  rpc: RpcSocket | null;
  ensureRpc?: () => Promise<RpcSocket | null>;
  gateway?: GatewayConfig;
  sessionId: string;
  revision: number;
  generation: number;
  model?: string;
  provider?: string;
  reasoning?: ReasoningEffort | null;
  busy: boolean;
  skillsTick?: number;
  keyboardVisible?: boolean;
  onSend: (text: string, attachments: UploadedAttachment[]) => Promise<void> | void;
  onSteer?: (text: string) => Promise<void> | void;
  onInterrupt: () => void;
  onModelChange?: (model: string, provider: string, revision?: number, generation?: number) => void;
  onReasoningChange?: (effort: ReasoningEffort | null, revision?: number, generation?: number) => void;
};

type ModelRow = {
  provider: string;
  providerName: string;
  model: string;
  label: string;
  free: boolean;
  authenticated: boolean;
};

type ConfirmPending = {
  model: string;
  provider: string;
  confirmToken: string;
  message: string;
};

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsDataURL(blob);
  });
}

async function readPickedAssetBase64(asset: DocumentPicker.DocumentPickerAsset): Promise<string> {
  if (Platform.OS === 'web') {
    const webFile = (asset as { file?: Blob }).file;
    if (webFile) return blobToBase64(webFile);
    const resp = await fetch(asset.uri);
    const blob = await resp.blob();
    return blobToBase64(blob);
  }
  const file = new File(asset.uri);
  return file.base64();
}

function flattenProviders(providers: ModelProviderRow[], freeTag: string): ModelRow[] {
  const rows: ModelRow[] = [];
  for (const p of providers) {
    for (const model of p.models) {
      const short = model.split('/').pop() || model;
      const free = model.includes(':free');
      rows.push({
        provider: p.slug,
        providerName: p.name,
        model,
        label: free ? `${short.replace(':free', '')} · ${freeTag}` : short,
        free,
        authenticated: p.authenticated,
      });
    }
  }
  return rows;
}

export function Composer({
  rpc,
  ensureRpc,
  gateway,
  sessionId,
  revision,
  generation,
  model,
  provider,
  reasoning = null,
  busy,
  skillsTick = 0,
  keyboardVisible = false,
  onSend,
  onSteer,
  onInterrupt,
  onModelChange,
  onReasoningChange,
}: Props) {
  const { tx, lang } = useI18n();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [steering, setSteering] = useState(false);
  const [error, setError] = useState('');

  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [rawProviders, setRawProviders] = useState<ModelProviderRow[]>([]);
  const [modelBusy, setModelBusy] = useState(false);
  const [reasoningBusy, setReasoningBusy] = useState(false);
  const [modelError, setModelError] = useState('');
  const [confirmPending, setConfirmPending] = useState<ConfirmPending | null>(null);

  const [commands, setCommands] = useState<[string, string][]>([]);
  const loadedTickRef = useRef(-1);
  const profile = gateway?.profile;

  const efforts: { value: ReasoningEffort | null; label: string }[] = [
    { value: null, label: tx('Otomatis', 'Auto') },
    { value: 'low', label: tx('Rendah', 'Low') },
    { value: 'medium', label: tx('Sedang', 'Medium') },
    { value: 'high', label: tx('Tinggi', 'High') },
  ];

  const fallbackCommands: [string, string][] = useMemo(() => [
    ['/new', tx('Mulai sesi baru', 'Start new session')],
    ['/compact', tx('Ringkas riwayat konteks', 'Summarize context history')],
    ['/compress', tx('Kompres konteks sesi', 'Compress session context')],
    ['/reset', tx('Bersihkan riwayat sesi', 'Clear session history')],
    ['/help', tx('Lihat daftar perintah', 'Show command list')],
  ], [tx]);

  const getActiveRpc = useCallback(async (): Promise<RpcSocket | null> => {
    if (rpc?.isOpen) return rpc;
    if (ensureRpc) return ensureRpc();
    return rpc;
  }, [ensureRpc, rpc]);

  useEffect(() => {
    if (!rpc?.isOpen) return;
    if (commands.length > 0 && loadedTickRef.current === skillsTick) return;
    let alive = true;
    const timer = setTimeout(() => {
      rpc.request('commands.catalog', profile ? { profile } : {})
        .then((res: any) => {
          if (!alive) return;
          loadedTickRef.current = skillsTick;
          const pairs = Array.isArray(res?.pairs)
            ? res.pairs.filter((pair: unknown): pair is [string, string] =>
              Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string')
            : [];
          if (pairs.length > 0) setCommands(pairs);
        })
        .catch(() => {});
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [commands.length, profile, rpc, skillsTick]);

  const slashSuggestions = useMemo(() => {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith('/') || /\s/.test(trimmed)) return [];
    const pool = commands.length > 0 ? commands : fallbackCommands;
    const needle = trimmed.toLowerCase();
    return pool.filter(([cmd]) => cmd.toLowerCase().startsWith(needle)).slice(0, 6);
  }, [commands, fallbackCommands, text]);

  const modelRows = useMemo(
    () => flattenProviders(rawProviders, lang === 'en' ? 'free' : 'gratis'),
    [rawProviders, lang],
  );

  const attach = useCallback(async () => {
    if (uploading || busy) return;
    setError('');
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled || !result.assets?.length) return;
      const activeRpc = await getActiveRpc();
      if (!activeRpc) throw new Error(tx('Belum terhubung ke gateway.', 'Not connected to gateway.'));

      setUploading(true);
      const uploaded: UploadedAttachment[] = [];
      for (const asset of result.assets) {
        const size = Number(asset.size || 0);
        if (size > MAX_ATTACHMENT_BYTES) {
          throw new Error(tx(
            `${asset.name}: melebihi batas ${formatBytes(MAX_ATTACHMENT_BYTES)}`,
            `${asset.name}: exceeds ${formatBytes(MAX_ATTACHMENT_BYTES)} limit`,
          ));
        }
        const base64 = await readPickedAssetBase64(asset);
        uploaded.push(await uploadAttachment(activeRpc, {
          sessionId,
          name: asset.name || tx('berkas', 'file'),
          mimeType: asset.mimeType,
          size: size || undefined,
          uri: asset.uri,
          base64,
          profile,
        }));
      }
      setAttachments((current) => [...current, ...uploaded]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }, [busy, getActiveRpc, profile, sessionId, tx, uploading]);

  const removeAttachment = useCallback((index: number) => {
    const target = attachments[index];
    setAttachments((current) => current.filter((_, idx) => idx !== index));
    if (target && rpc?.isOpen) {
      detachAttachment(rpc, {
        sessionId,
        attachment: target,
        profile,
      }).catch(() => {});
    }
  }, [attachments, profile, rpc, sessionId]);

  const openModels = useCallback(async () => {
    setPickerOpen(true);
    setModelError('');
    setConfirmPending(null);
    setModelBusy(true);
    try {
      const activeRpc = await getActiveRpc();
      const options = await fetchModelOptions(activeRpc, {
        sessionId,
        profile,
      });
      setRawProviders(options.providers);
    } catch (e) {
      setModelError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelBusy(false);
    }
  }, [getActiveRpc, profile, sessionId]);

  const chooseModel = useCallback(async (row: { model: string; provider: string }, confirm?: string) => {
    setModelBusy(true);
    setModelError('');
    try {
      const activeRpc = await getActiveRpc();
      const outcome = await pickSessionModel(activeRpc, {
        sessionId,
        model: row.model,
        provider: row.provider,
        expectedRevision: revision,
        expectedGeneration: generation,
        confirm,
        profile,
        autoRetryFences: true,
      });
      if (outcome.status === 'confirm_required') {
        setConfirmPending({
          model: outcome.model,
          provider: outcome.provider,
          confirmToken: outcome.confirmToken,
          message: outcome.message,
        });
        return;
      }
      setConfirmPending(null);
      if (outcome.status === 'applied' || outcome.status === 'deferred') {
        onModelChange?.(outcome.model, outcome.provider, outcome.revision, outcome.generation);
      }
      setPickerOpen(false);
    } catch (e) {
      setModelError(e instanceof Error ? e.message : String(e));
    } finally {
      setModelBusy(false);
    }
  }, [generation, getActiveRpc, onModelChange, profile, revision, sessionId]);

  const chooseReasoning = useCallback(async (effort: ReasoningEffort | null) => {
    setReasoningBusy(true);
    setModelError('');
    try {
      const activeRpc = await getActiveRpc();
      const outcome = await pickSessionReasoning(activeRpc, {
        sessionId,
        effort,
        expectedRevision: revision,
        expectedGeneration: generation,
        profile,
        autoRetryFences: true,
      });
      onReasoningChange?.(outcome.effort, outcome.revision, outcome.generation);
    } catch (e) {
      setModelError(e instanceof Error ? e.message : String(e));
    } finally {
      setReasoningBusy(false);
    }
  }, [generation, getActiveRpc, onReasoningChange, profile, revision, sessionId]);

  const send = useCallback(async () => {
    const value = text.trim();
    const files = attachments;
    if ((!value && files.length === 0) || busy || uploading) return;
    setError('');
    setText('');
    setAttachments([]);
    try {
      await onSend(value, files);
    } catch (e) {
      setText(value);
      setAttachments(files);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [attachments, busy, onSend, text, uploading]);

  const steer = useCallback(async () => {
    const value = text.trim();
    if (!value || !busy || !onSteer || steering) return;
    setError('');
    setSteering(true);
    try {
      await onSteer(value);
      setText('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSteering(false);
    }
  }, [busy, onSteer, steering, text]);

  const filtered = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return modelRows;
    return modelRows.filter((row) => `${row.provider} ${row.providerName} ${row.model}`.toLowerCase().includes(q));
  }, [modelRows, modelQuery]);

  const canSend = !busy && !uploading && (text.trim().length > 0 || attachments.length > 0);
  const canSteer = busy && Boolean(onSteer) && text.trim().length > 0 && !steering;
  const freeSuffix = lang === 'en' ? ' · free' : ' · gratis';
  const modelLabel = model ? model.split('/').pop()?.replace(':free', freeSuffix) : 'Model';
  const wrapBottom = keyboardVisible ? 8 : Math.max(10, insets.bottom);

  return (
    <View style={[styles.wrap, { paddingBottom: wrapBottom }]}>
      {attachments.length > 0 ? (
        <View style={styles.chips}>
          {attachments.map((file, idx) => (
            <View key={`${file.kind}-${file.name}-${idx}`} style={styles.chip}>
              <Ionicons
                name={file.kind === 'image' ? 'image-outline' : 'document-outline'}
                size={13}
                color={theme.accent}
              />
              <Text style={styles.chipText} numberOfLines={1}>{file.name}</Text>
              <Text style={styles.chipSize}>{formatBytes(file.size)}</Text>
              <Pressable
                accessibilityLabel={tx(`Hapus ${file.name}`, `Remove ${file.name}`)}
                onPress={() => removeAttachment(idx)}
                hitSlop={6}
              >
                <Ionicons name="close" size={14} color={theme.muted} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {slashSuggestions.length > 0 ? (
        <View style={styles.slashList}>
          {slashSuggestions.map(([cmd, desc]) => (
            <Pressable
              key={cmd}
              onPress={() => setText(`${cmd} `)}
              style={({ pressed }) => [styles.slashRow, pressed && { backgroundColor: theme.surfaceHover }]}
            >
              <Text style={styles.slashCmd}>{cmd}</Text>
              <Text style={styles.slashDesc} numberOfLines={1}>{desc}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.composer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx('Lampirkan file atau gambar', 'Attach file or image')}
          onPress={attach}
          disabled={uploading || busy}
          style={[styles.iconButton, (uploading || busy) && styles.disabled]}
        >
          {uploading
            ? <ActivityIndicator color={theme.muted} size="small" />
            : <Ionicons name="attach-outline" size={20} color={theme.muted} />}
        </Pressable>

        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={
            busy
              ? tx('Arahkan tugas berjalan atau hentikan…', 'Steer active response or stop…')
              : tx('Tulis pesan atau /perintah…', 'Write a message or /command…')
          }
          placeholderTextColor={theme.dim}
          accessibilityLabel={tx('Ketik pesan untuk Hermes', 'Message input for Hermes')}
          style={styles.input}
          multiline
          maxLength={8000}
        />

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx('Pilih model dan penalaran', 'Choose model and reasoning')}
          onPress={openModels}
          style={styles.modelButton}
        >
          <Ionicons name="sparkles-outline" size={13} color={theme.muted} />
          <Text style={styles.modelText} numberOfLines={1}>{modelLabel}</Text>
          <Ionicons name="chevron-down" size={12} color={theme.dim} />
        </Pressable>

        {canSteer ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx('Arahkan respons yang berjalan', 'Steer active response')}
            onPress={steer}
            disabled={steering}
            style={styles.steerBtn}
          >
            {steering
              ? <ActivityIndicator color={theme.bg} size="small" />
              : <Ionicons name="return-down-forward" size={16} color={theme.bg} />}
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={busy ? tx('Hentikan balasan', 'Stop response') : tx('Kirim pesan', 'Send message')}
          onPress={busy ? onInterrupt : send}
          disabled={!busy && !canSend}
          style={[styles.send, busy ? styles.stop : null, !busy && !canSend ? styles.sendDisabled : null]}
        >
          <Ionicons
            name={busy ? 'stop' : 'arrow-up'}
            size={18}
            color={busy ? theme.text : '#FFFFFF'}
          />
        </Pressable>
      </View>

      <Modal visible={pickerOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPickerOpen(false)}>
        <SafeAreaView style={styles.sheetRoot} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.sheet}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>{tx('Model & penalaran', 'Model & reasoning')}</Text>
                <Pressable onPress={() => setPickerOpen(false)} accessibilityLabel={tx('Tutup pemilih model', 'Close model picker')}>
                  <Ionicons name="close" size={22} color={theme.muted} />
                </Pressable>
              </View>

              <View style={styles.reasoningBox}>
                <Text style={styles.reasoningLabel}>{tx('Tingkat penalaran sesi', 'Session reasoning effort')}</Text>
                <View style={styles.reasoningRow}>
                  {efforts.map((item) => {
                    const active = reasoning === item.value;
                    return (
                      <Pressable
                        key={String(item.value ?? 'auto')}
                        onPress={() => chooseReasoning(item.value)}
                        disabled={reasoningBusy}
                        style={[styles.reasoningChip, active && styles.reasoningChipActive]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                      >
                        <Text style={[styles.reasoningText, active && styles.reasoningTextActive]}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <TextInput
                value={modelQuery}
                onChangeText={setModelQuery}
                placeholder={tx('Cari model atau provider…', 'Search model or provider…')}
                placeholderTextColor={theme.dim}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.search}
              />

              {confirmPending ? (
                <View style={styles.confirmBox} accessibilityRole="alert">
                  <Text style={styles.confirmText}>{confirmPending.message}</Text>
                  <View style={styles.confirmActions}>
                    <Pressable onPress={() => setConfirmPending(null)} style={styles.confirmCancel}>
                      <Text style={styles.confirmCancelText}>{tx('Batal', 'Cancel')}</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => chooseModel(
                        { model: confirmPending.model, provider: confirmPending.provider },
                        confirmPending.confirmToken,
                      )}
                      style={styles.confirmProceed}
                    >
                      <Text style={styles.confirmProceedText}>{tx('Konfirmasi', 'Confirm')}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {modelError ? <Text style={styles.error}>{modelError}</Text> : null}

              {modelBusy && modelRows.length === 0 ? (
                <ActivityIndicator color={theme.accent} style={{ marginTop: 24 }} />
              ) : (
                <FlatList
                  data={filtered}
                  keyExtractor={(row) => `${row.provider}/${row.model}`}
                  keyboardShouldPersistTaps="handled"
                  renderItem={({ item }) => {
                    const active = item.model === model && (!provider || item.provider === provider);
                    return (
                      <Pressable
                        onPress={() => chooseModel(item)}
                        style={({ pressed }) => [styles.modelRow, pressed && { backgroundColor: theme.surfaceHover }]}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={styles.modelName} numberOfLines={1}>{item.label}</Text>
                          <Text style={styles.modelMeta} numberOfLines={1}>
                            {item.providerName}
                            {item.free ? freeSuffix : ''}
                            {item.authenticated ? '' : tx(' · butuh login', ' · sign-in required')}
                          </Text>
                        </View>
                        {active ? <Ionicons name="checkmark" size={18} color={theme.accent} /> : null}
                      </Pressable>
                    );
                  }}
                  ListEmptyComponent={modelBusy ? undefined : <Text style={styles.empty}>{tx('Model tidak ditemukan.', 'No models found.')}</Text>}
                  contentContainerStyle={{ paddingBottom: 30 }}
                />
              )}
            </View>
          </KeyboardShiftView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderTopWidth: 1,
    borderTopColor: theme.border,
    backgroundColor: theme.panel,
    paddingHorizontal: 10,
    paddingTop: 8,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    maxWidth: '100%', borderWidth: 1, borderColor: theme.border,
    backgroundColor: theme.surface, borderRadius: 7, paddingHorizontal: 8, paddingVertical: 5,
  },
  chipText: { color: theme.text, fontSize: 11, maxWidth: 150 },
  chipSize: { color: theme.dim, fontSize: 10 },
  slashList: {
    marginBottom: 8, borderRadius: theme.radiusSmall, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface, overflow: 'hidden',
  },
  slashRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 10, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  slashCmd: { color: theme.accent, fontSize: 12, fontWeight: '600', fontFamily: theme.mono },
  slashDesc: { color: theme.muted, fontSize: 12, flex: 1 },
  error: { color: theme.danger, fontSize: 11, marginBottom: 6, paddingHorizontal: 2 },
  composer: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 6,
    borderWidth: 1, borderColor: theme.borderStrong, borderRadius: 14,
    backgroundColor: theme.surface, padding: 6,
  },
  iconButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  disabled: { opacity: 0.45 },
  input: {
    flex: 1, minHeight: 34, maxHeight: 130, color: theme.text,
    fontSize: 14, lineHeight: 20, paddingHorizontal: 4, paddingTop: 6, paddingBottom: 6,
  },
  modelButton: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    maxWidth: 120, paddingHorizontal: 7, paddingVertical: 6, borderRadius: 8,
  },
  modelText: { color: theme.muted, fontSize: 10, maxWidth: 80 },
  steerBtn: {
    width: 32, height: 32, borderRadius: 9, backgroundColor: theme.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  send: {
    width: 32, height: 32, borderRadius: 9, backgroundColor: theme.accent,
    alignItems: 'center', justifyContent: 'center',
  },
  stop: { backgroundColor: theme.surfaceAlt, borderWidth: 1, borderColor: theme.borderStrong },
  sendDisabled: { opacity: 0.35 },
  sheetRoot: { flex: 1, backgroundColor: theme.bg },
  sheet: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16, paddingTop: 14 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sheetTitle: { color: theme.text, fontSize: 18, fontWeight: '600' },
  reasoningBox: { marginBottom: 12, gap: 6 },
  reasoningLabel: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  reasoningRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  reasoningChip: {
    paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  reasoningChipActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  reasoningText: { color: theme.muted, fontSize: 12, fontWeight: '500' },
  reasoningTextActive: { color: theme.accent, fontWeight: '600' },
  search: {
    borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    backgroundColor: theme.surface, color: theme.text, padding: 11, fontSize: 14, marginBottom: 10,
  },
  confirmBox: {
    marginBottom: 10, padding: 10, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.warn, backgroundColor: theme.surface, gap: 8,
  },
  confirmText: { color: theme.text, fontSize: 12 },
  confirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  confirmCancel: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt,
  },
  confirmCancelText: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  confirmProceed: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall, backgroundColor: theme.accent },
  confirmProceedText: { color: theme.bg, fontSize: 12, fontWeight: '700' },
  modelRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 11, paddingHorizontal: 6, borderRadius: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  modelName: { color: theme.text, fontSize: 14 },
  modelMeta: { color: theme.dim, fontSize: 11, marginTop: 2 },
  empty: { color: theme.muted, textAlign: 'center', marginTop: 30, fontSize: 13 },
});
