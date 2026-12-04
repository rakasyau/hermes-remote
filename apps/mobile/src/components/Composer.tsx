import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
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
import { paneStyles } from './ui';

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
  const showSteer = busy && Boolean(onSteer) && (text.trim().length > 0 || steering);
  const attachDisabled = uploading || busy;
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
                accessibilityRole="button"
                accessibilityLabel={tx(`Hapus ${file.name}`, `Remove ${file.name}`)}
                onPress={() => removeAttachment(idx)}
                style={({ pressed }) => [paneStyles.iconButton, pressed && paneStyles.pressed]}
              >
                <Ionicons name="close" size={16} color={theme.muted} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      {slashSuggestions.length > 0 ? (
        <View style={styles.slashList}>
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.slashScroll}>
            {slashSuggestions.map(([cmd, desc], index) => (
              <Pressable
                key={cmd}
                accessibilityRole="button"
                onPress={() => setText(`${cmd} `)}
                style={({ pressed }) => [
                  styles.slashRow, index > 0 && styles.slashDivider, pressed && paneStyles.pressed,
                ]}
              >
                <Text style={styles.slashCmd} numberOfLines={1}>{cmd}</Text>
                <Text style={styles.slashDesc} numberOfLines={2}>{desc}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}

      <View style={styles.composer}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={
            busy
              ? tx('Arahkan tugas berjalan atau hentikan…', 'Steer active response or stop…')
              : tx('Tulis pesan atau /perintah…', 'Write a message or /command…')
          }
          placeholderTextColor={theme.dim}
          selectionColor={theme.accent}
          underlineColorAndroid="transparent"
          accessibilityLabel={tx('Ketik pesan untuk Hermes', 'Message input for Hermes')}
          style={styles.input}
          multiline
          maxLength={8000}
        />

        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx('Lampirkan file atau gambar', 'Attach file or image')}
            accessibilityState={{ disabled: attachDisabled, busy: uploading }}
            onPress={attach}
            disabled={attachDisabled}
            style={({ pressed }) => [paneStyles.iconButton, paneStyles.outline, pressed && paneStyles.pressed, attachDisabled && styles.disabled]}
          >
            {uploading
              ? <ActivityIndicator color={theme.muted} size="small" />
              : <Ionicons name="attach-outline" size={22} color={attachDisabled ? theme.dim : theme.text} />}
          </Pressable>

          <View style={styles.modelSlot}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx('Pilih model dan penalaran', 'Choose model and reasoning')}
              accessibilityValue={{ text: modelLabel }}
              onPress={openModels}
              style={({ pressed }) => [styles.modelButton, pressed && paneStyles.pressed]}
            >
              <Ionicons name="sparkles-outline" size={15} color={theme.muted} />
              <Text style={styles.modelText} numberOfLines={1}>{modelLabel}</Text>
              <Ionicons name="chevron-down" size={13} color={theme.dim} />
            </Pressable>
          </View>

          {showSteer ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx('Arahkan respons yang berjalan', 'Steer active response')}
              accessibilityState={{ disabled: steering, busy: steering }}
              onPress={steer}
              disabled={steering}
              style={({ pressed }) => [paneStyles.iconButton, styles.send, pressed && styles.actionPressed]}
            >
              {steering
                ? <ActivityIndicator color={theme.bg} size="small" />
                : <Ionicons name="return-down-forward" size={18} color={theme.bg} />}
            </Pressable>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={busy ? tx('Hentikan balasan', 'Stop response') : tx('Kirim pesan', 'Send message')}
            accessibilityState={{ disabled: !busy && !canSend }}
            onPress={busy ? onInterrupt : send}
            disabled={!busy && !canSend}
            style={({ pressed }) => [
              paneStyles.iconButton, styles.send, busy && styles.stop,
              !busy && !canSend && styles.sendDisabled, pressed && styles.actionPressed,
            ]}
          >
            <Ionicons name={busy ? 'stop' : 'arrow-up'} size={21} color={busy ? theme.dangerText : canSend ? theme.bg : theme.dim} />
          </Pressable>
        </View>
      </View>

      <Modal visible={pickerOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setPickerOpen(false)}>
        <SafeAreaView style={styles.sheetRoot} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.sheet}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>{tx('Model & penalaran', 'Model & reasoning')}</Text>
                <Pressable
                  onPress={() => setPickerOpen(false)}
                  accessibilityRole="button"
                  accessibilityLabel={tx('Tutup pemilih model', 'Close model picker')}
                  style={({ pressed }) => [paneStyles.iconButton, pressed && paneStyles.pressed]}
                >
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
                        hitSlop={5}
                        style={({ pressed }) => [paneStyles.filterChip, active && paneStyles.filterActive, pressed && styles.actionPressed]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active, disabled: reasoningBusy }}
                      >
                        <Text style={[paneStyles.filterText, active && paneStyles.filterTextActive]}>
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
                selectionColor={theme.accent}
                underlineColorAndroid="transparent"
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.search}
              />

              {confirmPending ? (
                <View style={styles.confirmBox} accessibilityRole="alert">
                  <Text style={styles.confirmText}>{confirmPending.message}</Text>
                  <View style={styles.confirmActions}>
                    <Pressable onPress={() => setConfirmPending(null)} style={styles.confirmCancel} accessibilityRole="button">
                      <Text style={styles.confirmCancelText}>{tx('Batal', 'Cancel')}</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => chooseModel(
                        { model: confirmPending.model, provider: confirmPending.provider },
                        confirmPending.confirmToken,
                      )}
                      style={styles.confirmProceed}
                      accessibilityRole="button"
                    >
                      <Text style={styles.confirmProceedText}>{tx('Konfirmasi', 'Confirm')}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {modelError ? <Text style={styles.error} accessibilityRole="alert">{modelError}</Text> : null}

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
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [styles.modelRow, pressed && paneStyles.pressed]}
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
    flexDirection: 'row', alignItems: 'center', gap: 6,
    maxWidth: '100%', borderWidth: 1, borderColor: theme.border,
    backgroundColor: theme.surface, borderRadius: theme.radiusSmall, paddingLeft: 10,
  },
  chipText: { color: theme.text, fontSize: 12, maxWidth: 150, flexShrink: 1 },
  chipSize: { color: theme.dim, fontSize: 11 },
  slashList: {
    marginBottom: 8, borderRadius: theme.radius, borderWidth: 1,
    borderColor: theme.borderStrong, backgroundColor: theme.surfaceElevated,
  },
  slashScroll: { maxHeight: 192, borderRadius: theme.radius, overflow: 'hidden' },
  slashRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48,
    paddingHorizontal: 12, paddingVertical: 8,
  },
  slashDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.borderStrong },
  slashCmd: { color: theme.accentText, fontSize: 13, fontWeight: '600', fontFamily: theme.mono, maxWidth: '45%' },
  slashDesc: { color: theme.muted, fontSize: 13, flex: 1 },
  error: { color: theme.dangerText, backgroundColor: theme.dangerSoft, padding: 10, borderRadius: theme.radiusSmall, fontSize: 13, marginBottom: 8 },
  composer: {
    gap: 4, borderWidth: 1, borderColor: theme.borderStrong, borderRadius: theme.radius,
    backgroundColor: theme.surface, paddingHorizontal: 8, paddingBottom: 8,
  },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disabled: { opacity: 0.6 },
  input: {
    minHeight: 44, maxHeight: 128, color: theme.text, textAlignVertical: 'top',
    fontSize: 15, paddingHorizontal: 4, paddingVertical: 8,
  },
  modelSlot: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  modelButton: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 48, maxWidth: '100%',
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt,
  },
  modelText: { color: theme.text, fontSize: 12, fontWeight: '500', flexShrink: 1 },
  send: { backgroundColor: theme.accent },
  stop: { backgroundColor: theme.dangerSoft, borderWidth: 1, borderColor: theme.danger },
  sendDisabled: { backgroundColor: theme.surfaceAlt, borderWidth: 1, borderColor: theme.border },
  actionPressed: { opacity: 0.76 },
  sheetRoot: { flex: 1, backgroundColor: theme.bg },
  sheet: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16, paddingTop: 14 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sheetTitle: { color: theme.text, fontSize: 18, fontWeight: '600', flexShrink: 1 },
  reasoningBox: { marginBottom: 12, gap: 6 },
  reasoningLabel: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  reasoningRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 5 },
  search: {
    borderWidth: 1, borderColor: theme.border, borderRadius: 10,
    backgroundColor: theme.surface, color: theme.text, padding: 11, fontSize: 14, marginBottom: 10, minHeight: 48,
  },
  confirmBox: {
    marginBottom: 10, padding: 10, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.warn, backgroundColor: theme.warnSoft, gap: 8,
  },
  confirmText: { color: theme.text, fontSize: 12 },
  confirmActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  confirmCancel: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt, minHeight: 48, justifyContent: 'center',
  },
  confirmCancelText: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  confirmProceed: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall, backgroundColor: theme.accent,
    minHeight: 48, justifyContent: 'center',
  },
  confirmProceedText: { color: theme.bg, fontSize: 12, fontWeight: '700' },
  modelRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 12, paddingHorizontal: 6, borderRadius: 8, minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  modelName: { color: theme.text, fontSize: 14 },
  modelMeta: { color: theme.dim, fontSize: 11, marginTop: 2 },
  empty: { color: theme.muted, textAlign: 'center', marginTop: 30, fontSize: 13 },
});
