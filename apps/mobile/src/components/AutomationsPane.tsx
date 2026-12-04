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
import { Button, Card, PaneError, PaneSearch, Pill, paneStyles } from './ui';

type CronJob = {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
};

type JobFilter = 'all' | 'active' | 'paused';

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
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<JobFilter>('all');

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

  const filters: { id: JobFilter; label: string }[] = [
    { id: 'all', label: tx('Semua', 'All') },
    { id: 'active', label: tx('Aktif', 'Active') },
    { id: 'paused', label: tx('Dijeda', 'Paused') },
  ];
  const visibleJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs.filter((job) => {
      if (filter !== 'all' && job.enabled !== (filter === 'active')) return false;
      return !needle || [job.name, job.schedule, job.prompt].some((text) => text.toLowerCase().includes(needle));
    });
  }, [filter, jobs, query]);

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

  const openCreate = () => {
    setFormError('');
    setCreateOpen(true);
  };

  return (
    <View style={styles.screen}>
      <View style={paneStyles.toolbar}>
        <Text style={paneStyles.heading} accessibilityRole="header">{tx('Otomasi', 'Automations')}</Text>
        <View style={paneStyles.toolbarActions}>
          <Pressable
            onPress={load}
            disabled={loading}
            hitSlop={4}
            style={({ pressed }) => [paneStyles.iconButton, paneStyles.outline, pressed && paneStyles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Muat ulang', 'Reload')}
            accessibilityState={{ disabled: loading, busy: loading }}
          >
            <Ionicons name="refresh-outline" size={18} color={loading ? theme.dim : theme.muted} />
          </Pressable>
          <Pressable
            onPress={openCreate}
            style={({ pressed }) => [paneStyles.primaryButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Jadwal baru', 'New schedule')}
          >
            <Ionicons name="add" size={16} color={theme.bg} />
            <Text style={paneStyles.primaryText}>{tx('Jadwal baru', 'New schedule')}</Text>
          </Pressable>
        </View>
      </View>

      <PaneSearch
        value={query}
        onChangeText={setQuery}
        label={tx('Cari otomasi', 'Search automations')}
        placeholder={tx('Cari nama, jadwal, atau prompt…', 'Search name, schedule, or prompt…')}
      />
      <View style={paneStyles.filterRow}>
        {filters.map(({ id, label }) => {
          const selected = id === filter;
          return (
            <Pressable
              key={id}
              onPress={() => setFilter(id)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              hitSlop={5}
              style={({ pressed }) => [paneStyles.filterChip, selected && paneStyles.filterActive, pressed && styles.pressed]}
            >
              <Text style={[paneStyles.filterText, selected && paneStyles.filterTextActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      {error ? <PaneError message={error} onRetry={load} /> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {loading && jobs.length === 0 ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 28 }} />
      ) : (
        <FlatList
          data={visibleJobs}
          keyExtractor={(item) => item.id}
          contentContainerStyle={paneStyles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.accent} />}
          renderItem={({ item }) => {
            const busy = busyName === item.id;
            return (
              <Card style={styles.card}>
                <View style={styles.cardTop}>
                  <Text style={styles.jobName} numberOfLines={2}>{item.name}</Text>
                  <Pill text={item.enabled ? tx('Aktif', 'Active') : tx('Dijeda', 'Paused')} tone={item.enabled ? 'ok' : 'warn'} />
                </View>
                <Text style={styles.cronExpr}>{item.schedule || '—'}</Text>
                {item.prompt ? <Text style={styles.prompt} numberOfLines={2}>{item.prompt}</Text> : null}
                <View style={styles.cardActions}>
                  <Pressable
                    onPress={() => runNow(item)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy, busy }}
                    style={({ pressed }) => [styles.actionBtn, (pressed || busy) && styles.pressed]}
                  >
                    <Ionicons name="play-outline" size={16} color={theme.accentText} />
                    <Text style={[styles.actionText, { color: theme.accentText }]}>{tx('Jalankan', 'Run')}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => togglePause(item)}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: busy }}
                    style={({ pressed }) => [styles.actionBtn, (pressed || busy) && styles.pressed]}
                  >
                    <Ionicons name={item.enabled ? 'pause-outline' : 'play-skip-forward-outline'} size={16} color={theme.text} />
                    <Text style={styles.actionText}>{item.enabled ? tx('Jeda', 'Pause') : tx('Aktifkan', 'Resume')}</Text>
                  </Pressable>
                  {confirmRemove === item.id ? (
                    <>
                      <Button label={tx('Ya, hapus', 'Yes, delete')} onPress={() => removeJob(item)} disabled={busy} tone="danger" />
                      <Button label={tx('Batal', 'Cancel')} onPress={() => setConfirmRemove(null)} tone="ghost" />
                    </>
                  ) : (
                    <Pressable
                      onPress={() => setConfirmRemove(item.id)}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: busy }}
                      style={({ pressed }) => [styles.actionBtn, (pressed || busy) && styles.pressed]}
                    >
                      <Ionicons name="trash-outline" size={16} color={theme.dangerText} />
                      <Text style={[styles.actionText, { color: theme.dangerText }]}>{tx('Hapus', 'Delete')}</Text>
                    </Pressable>
                  )}
                </View>
              </Card>
            );
          }}
          ListEmptyComponent={error ? undefined : (
            <Card style={paneStyles.empty}>
              <Text style={paneStyles.emptyTitle}>
                {query.trim()
                  ? tx('Jadwal tidak ditemukan', 'No matching schedules')
                  : filter === 'active'
                    ? tx('Tidak ada jadwal aktif', 'No active schedules')
                    : filter === 'paused'
                      ? tx('Tidak ada jadwal yang dijeda', 'No paused schedules')
                      : tx('Belum ada jadwal otomatis', 'No scheduled jobs yet')}
              </Text>
              {query.trim() ? (
                <Button label={tx('Hapus pencarian', 'Clear search')} onPress={() => setQuery('')} tone="ghost" />
              ) : filter !== 'all' ? (
                <Button label={tx('Tampilkan semua jadwal', 'Show all schedules')} onPress={() => setFilter('all')} tone="ghost" />
              ) : (
                <>
                  <Text style={paneStyles.emptyText}>{tx('Buat cron job untuk menjalankan prompt Hermes secara berkala.', 'Create a cron job to run Hermes prompts on a schedule.')}</Text>
                  <Button label={tx('Jadwal baru', 'New schedule')} onPress={openCreate} tone="ghost" />
                </>
              )}
            </Card>
          )}
        />
      )}

      <Modal visible={createOpen} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setCreateOpen(false)}>
        <SafeAreaView style={styles.modalRoot} edges={['top', 'bottom', 'left', 'right']}>
          <KeyboardShiftView>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{tx('Jadwal otomasi baru', 'New automation schedule')}</Text>
              <Pressable
                onPress={() => setCreateOpen(false)}
                accessibilityRole="button"
                accessibilityLabel={tx('Tutup', 'Close')}
                style={({ pressed }) => [paneStyles.iconButton, pressed && paneStyles.pressed]}
              >
                <Ionicons name="close" size={22} color={theme.muted} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalScroll} keyboardShouldPersistTaps="handled">
              <Text style={styles.fieldLabel}>{tx('Nama jadwal', 'Schedule name')}</Text>
              <TextInput
                value={name}
                onChangeText={setName}
                accessibilityLabel={tx('Nama jadwal', 'Schedule name')}
                placeholder={tx('mis. ringkasan-pagi', 'e.g. morning-digest')}
                placeholderTextColor={theme.dim}
                underlineColorAndroid="transparent"
                selectionColor={theme.accent}
                style={styles.input}
                autoCapitalize="none"
              />

              <Text style={styles.fieldLabel}>{tx('Jadwal cron', 'Cron schedule')}</Text>
              <TextInput
                value={schedule}
                onChangeText={setSchedule}
                accessibilityLabel={tx('Jadwal cron', 'Cron schedule')}
                placeholder="0 9 * * *"
                placeholderTextColor={theme.dim}
                underlineColorAndroid="transparent"
                selectionColor={theme.accent}
                style={[styles.input, { fontFamily: theme.mono }]}
                autoCapitalize="none"
              />
              <View style={styles.presetRow}>
                {presets.map(({ label, value }) => {
                  const selected = schedule === value;
                  return (
                    <Pressable
                      key={value}
                      onPress={() => setSchedule(value)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      hitSlop={5}
                      style={({ pressed }) => [paneStyles.filterChip, selected && paneStyles.filterActive, pressed && styles.pressed]}
                    >
                      <Text style={[paneStyles.filterText, selected && paneStyles.filterTextActive]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldLabel}>{tx('Prompt / tugas', 'Prompt / task')}</Text>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                accessibilityLabel={tx('Prompt / tugas', 'Prompt / task')}
                placeholder={tx('Tulis instruksi untuk dijalankan Hermes…', 'Write instructions for Hermes to run…')}
                placeholderTextColor={theme.dim}
                underlineColorAndroid="transparent"
                selectionColor={theme.accent}
                style={[styles.input, styles.multiline]}
                multiline
              />

              {formError ? <Text style={styles.formError} accessibilityRole="alert">{formError}</Text> : null}
              <Button label={tx('Simpan jadwal', 'Save schedule')} onPress={submitJob} loading={saving} />
            </ScrollView>
          </KeyboardShiftView>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  notice: { color: theme.ok, fontSize: 13, marginHorizontal: 16, marginBottom: 8 },
  card: { gap: 8 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  jobName: { color: theme.text, fontSize: 15, fontWeight: '600', flex: 1, minWidth: 0 },
  cronExpr: { color: theme.accentText, fontSize: 12, fontFamily: theme.mono },
  prompt: { color: theme.muted, fontSize: 13 },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  actionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.radiusSmall, minHeight: 48,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt,
  },
  actionText: { color: theme.text, fontSize: 13, fontWeight: '500', flexShrink: 1 },
  pressed: { opacity: 0.76 },
  modalRoot: { flex: 1, backgroundColor: theme.bg },
  modalHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.border, gap: 8,
  },
  modalScroll: { padding: 16, gap: 10, paddingBottom: 32 },
  modalTitle: { color: theme.text, fontSize: 18, fontWeight: '600', flexShrink: 1 },
  fieldLabel: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 4 },
  input: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, minHeight: 48,
  },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 5 },
  formError: { color: theme.dangerText, backgroundColor: theme.dangerSoft, padding: 12, borderRadius: theme.radiusSmall, fontSize: 13 },
});
