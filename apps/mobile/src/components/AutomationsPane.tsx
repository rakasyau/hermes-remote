import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { buildCronSubmitParams } from '../lib/hermes/capabilities';
import type { RpcLike } from '../lib/hermes/sessionModel';
import { useI18n } from '../lib/i18n';
import { KeyboardShiftView } from '../lib/useKeyboardInset';
import { theme } from '../theme';

type CronJob = {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
};

export function AutomationsPane({
  profile,
  rpc,
}: {
  profile?: string;
  rpc: () => Promise<RpcLike>;
}) {
  const { tx } = useI18n();
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('0 9 * * *');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  const presets = [
    { label: tx('Tiap hari 09:00', 'Daily 09:00'), value: '0 9 * * *' },
    { label: tx('Tiap 6 jam', 'Every 6h'), value: '0 */6 * * *' },
    { label: tx('Senin 08:00', 'Mon 08:00'), value: '0 8 * * 1' },
  ];

  const profileParam = useMemo(() => (profile ? { profile } : {}), [profile]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const conn = await rpc();
      const res = await conn.request('cron.manage', {
        action: 'list',
        include_disabled: true,
        ...profileParam,
      }) as any;
      const rawList = Array.isArray(res?.jobs) ? res.jobs : Array.isArray(res?.crons) ? res.crons : [];
      const parsed: CronJob[] = rawList.map((row: any, index: number) => ({
        id: String(row?.job_id || row?.id || row?.name || `job-${index}`),
        name: String(row?.name || row?.job_id || row?.id || ''),
        schedule: String(row?.schedule || row?.cron || row?.expression || ''),
        prompt: String(row?.prompt || row?.prompt_preview || row?.task || row?.message || ''),
        enabled: row?.enabled !== false && row?.paused !== true && row?.state !== 'paused',
        lastRun: row?.last_run_at || row?.last_run ? String(row?.last_run_at || row?.last_run) : undefined,
        nextRun: row?.next_run_at || row?.next_run ? String(row?.next_run_at || row?.next_run) : undefined,
      })).filter((j: CronJob) => j.name);
      setJobs(parsed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [profileParam, rpc]);

  useEffect(() => {
    const timer = setTimeout(() => { load().catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const submitJob = async () => {
    if (!name.trim() || !schedule.trim() || !prompt.trim()) {
      setFormError(tx('Nama, jadwal cron, dan prompt wajib diisi.', 'Name, cron schedule, and prompt are required.'));
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const conn = await rpc();
      const jobName = name.trim();
      await conn.request('cron.manage', {
        action: 'add',
        name: jobName,
        schedule: schedule.trim(),
        prompt: prompt.trim(),
        ...profileParam,
      });
      setCreateOpen(false);
      setName('');
      setPrompt('');
      setNotice(tx(`Jadwal ${jobName} dibuat.`, `Schedule ${jobName} created.`));
      await load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const runNow = async (job: CronJob) => {
    setBusyName(job.id);
    setError('');
    setNotice('');
    try {
      const conn = await rpc();
      await conn.request('cron.submit', buildCronSubmitParams(job.id));
      setNotice(tx(`Jadwal "${job.name}" dijalankan sekarang.`, `Running schedule "${job.name}" now.`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  };

  const togglePause = async (job: CronJob) => {
    setBusyName(job.id);
    setError('');
    try {
      const conn = await rpc();
      await conn.request('cron.manage', {
        action: job.enabled ? 'pause' : 'resume',
        name: job.id || job.name,
        ...profileParam,
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  };

  const removeJob = async (job: CronJob) => {
    setBusyName(job.id);
    setError('');
    try {
      const conn = await rpc();
      await conn.request('cron.manage', { action: 'remove', name: job.id || job.name, ...profileParam });
      setConfirmRemove(null);
      setNotice(tx(`Jadwal "${job.name}" dihapus.`, `Schedule "${job.name}" deleted.`));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyName(null);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={styles.toolbar}>
        <Text style={styles.heading} accessibilityRole="header">{tx('Otomasi', 'Automations')}</Text>
        <View style={styles.toolbarActions}>
          <Pressable onPress={() => load()} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={tx('Muat ulang', 'Reload')}>
            <Ionicons name="refresh-outline" size={17} color={theme.muted} />
          </Pressable>
          <Pressable
            onPress={() => { setFormError(''); setCreateOpen(true); }}
            style={({ pressed }) => [styles.primaryButton, pressed && { opacity: 0.8 }]}
            accessibilityRole="button"
            accessibilityLabel={tx('Jadwal baru', 'New schedule')}
          >
            <Ionicons name="add" size={16} color={theme.bg} />
            <Text style={styles.primaryText}>{tx('Jadwal baru', 'New schedule')}</Text>
          </Pressable>
        </View>
      </View>

      {error ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {loading && jobs.length === 0 ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 28 }} />
      ) : (
        <FlatList
          data={jobs}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.accent} />}
          renderItem={({ item }) => {
            const busy = busyName === item.id;
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <Text style={styles.jobName} numberOfLines={1}>{item.name}</Text>
                  <Text style={[styles.stateBadge, { color: item.enabled ? theme.ok : theme.warn, borderColor: item.enabled ? theme.ok : theme.warn }]}>
                    {item.enabled ? tx('Aktif', 'Active') : tx('Dijeda', 'Paused')}
                  </Text>
                </View>
                <Text style={styles.cronExpr}>{item.schedule || '—'}</Text>
                {item.prompt ? <Text style={styles.prompt} numberOfLines={2}>{item.prompt}</Text> : null}
                <View style={styles.cardActions}>
                  <Pressable onPress={() => runNow(item)} disabled={busy} style={styles.actionBtn}>
                    <Ionicons name="play-outline" size={14} color={theme.accent} />
                    <Text style={[styles.actionText, { color: theme.accent }]}>{tx('Jalankan', 'Run')}</Text>
                  </Pressable>
                  <Pressable onPress={() => togglePause(item)} disabled={busy} style={styles.actionBtn}>
                    <Ionicons name={item.enabled ? 'pause-outline' : 'play-skip-forward-outline'} size={14} color={theme.text} />
                    <Text style={styles.actionText}>{item.enabled ? tx('Jeda', 'Pause') : tx('Aktifkan', 'Resume')}</Text>
                  </Pressable>
                  {confirmRemove === item.id ? (
                    <>
                      <Pressable onPress={() => removeJob(item)} disabled={busy} style={styles.dangerBtn}>
                        <Text style={styles.dangerText}>{tx('Ya, hapus', 'Yes, delete')}</Text>
                      </Pressable>
                      <Pressable onPress={() => setConfirmRemove(null)} style={styles.actionBtn}>
                        <Text style={styles.actionText}>{tx('Batal', 'Cancel')}</Text>
                      </Pressable>
                    </>
                  ) : (
                    <Pressable onPress={() => setConfirmRemove(item.id)} disabled={busy} style={styles.actionBtn}>
                      <Ionicons name="trash-outline" size={14} color={theme.danger} />
                      <Text style={[styles.actionText, { color: theme.danger }]}>{tx('Hapus', 'Delete')}</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBlock}>
              <Ionicons name="time-outline" size={26} color={theme.dim} />
              <Text style={styles.emptyTitle}>{tx('Belum ada jadwal otomatis', 'No scheduled jobs yet')}</Text>
              <Text style={styles.emptySub}>
                {tx('Buat cron job untuk menjalankan prompt Hermes secara berkala.', 'Create a cron job to run Hermes prompts on a schedule.')}
              </Text>
            </View>
          }
        />
      )}

      <Modal visible={createOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setCreateOpen(false)}>
        <SafeAreaView style={styles.modalRoot} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{tx('Jadwal otomasi baru', 'New automation schedule')}</Text>
              <Pressable onPress={() => setCreateOpen(false)} accessibilityRole="button" accessibilityLabel={tx('Tutup', 'Close')}>
                <Ionicons name="close" size={22} color={theme.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
              <Text style={styles.fieldLabel}>{tx('Nama jadwal', 'Schedule name')}</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder={tx('mis. ringkasan-pagi', 'e.g. morning-digest')}
                placeholderTextColor={theme.dim}
                style={styles.input}
                autoCapitalize="none"
              />

              <Text style={styles.fieldLabel}>{tx('Jadwal cron', 'Cron schedule')}</Text>
              <TextInput
                value={schedule}
                onChangeText={setSchedule}
                placeholder="0 9 * * *"
                placeholderTextColor={theme.dim}
                style={[styles.input, { fontFamily: theme.mono }]}
                autoCapitalize="none"
              />
              <View style={styles.presetRow}>
                {presets.map((p) => (
                  <Pressable key={p.value} onPress={() => setSchedule(p.value)} style={styles.presetChip}>
                    <Text style={styles.presetText}>{p.label}</Text>
                  </Pressable>
                ))}
              </View>

              <Text style={styles.fieldLabel}>{tx('Prompt / tugas', 'Prompt / task')}</Text>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder={tx('Tulis instruksi untuk dijalankan Hermes…', 'Write instructions for Hermes to run…')}
                placeholderTextColor={theme.dim}
                style={[styles.input, styles.multiline]}
                multiline
              />

              {formError ? <Text style={styles.errorText}>{formError}</Text> : null}

              <Pressable
                onPress={submitJob}
                disabled={saving}
                style={[styles.submitBtn, saving && { opacity: 0.5 }]}
                accessibilityRole="button"
              >
                {saving
                  ? <ActivityIndicator size="small" color={theme.bg} />
                  : <Text style={styles.primaryText}>{tx('Simpan jadwal', 'Save schedule')}</Text>}
              </Pressable>
            </ScrollView>
          </KeyboardShiftView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  toolbar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8,
  },
  heading: { color: theme.text, fontSize: 18, fontWeight: '600' },
  toolbarActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBtn: {
    width: 34, height: 34, borderRadius: theme.radiusSmall, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center',
  },
  primaryButton: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: theme.accent, borderRadius: theme.radiusSmall,
    paddingHorizontal: 12, minHeight: 36, justifyContent: 'center',
  },
  primaryText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  errorBox: { marginHorizontal: 16, marginBottom: 8, padding: 10, borderWidth: 1, borderColor: theme.danger, borderRadius: theme.radiusSmall },
  errorText: { color: theme.danger, fontSize: 12 },
  notice: { color: theme.ok, fontSize: 11, marginHorizontal: 16, marginBottom: 8 },
  list: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  card: {
    padding: 12, borderRadius: theme.radius, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface, gap: 6,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  jobName: { color: theme.text, fontSize: 14, fontWeight: '600', flex: 1 },
  stateBadge: { fontSize: 11, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  cronExpr: { color: theme.accent, fontSize: 12, fontFamily: theme.mono },
  prompt: { color: theme.muted, fontSize: 12, lineHeight: 17 },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt,
  },
  actionText: { color: theme.text, fontSize: 12, fontWeight: '500' },
  dangerBtn: {
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.radiusSmall, backgroundColor: theme.danger,
  },
  dangerText: { color: theme.bg, fontSize: 12, fontWeight: '700' },
  emptyBlock: { alignItems: 'center', paddingVertical: 40, gap: 6 },
  emptyTitle: { color: theme.text, fontSize: 14, fontWeight: '600' },
  emptySub: { color: theme.muted, fontSize: 12, textAlign: 'center', maxWidth: 260 },
  modalRoot: { flex: 1, backgroundColor: theme.bg },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  modalScroll: { padding: 16, gap: 10, paddingBottom: 32 },
  modalTitle: { color: theme.text, fontSize: 17, fontWeight: '600' },
  fieldLabel: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 4 },
  input: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14,
  },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  presetChip: {
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  presetText: { color: theme.muted, fontSize: 11 },
  submitBtn: {
    marginTop: 8, backgroundColor: theme.accent, borderRadius: theme.radiusSmall,
    minHeight: 42, alignItems: 'center', justifyContent: 'center',
  },
});
