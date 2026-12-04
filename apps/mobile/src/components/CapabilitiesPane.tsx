import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  inspectInstalledOrHubSkill,
  installHubSkill,
  loadPluginsList,
  normalizeSkills,
  reloadMcpServers,
  searchOrBrowseHubSkills,
  togglePluginState,
  type PluginItem,
  type SkillInspectResult,
  type SkillItem,
} from '../lib/hermes/capabilities';
import type { RpcLike } from '../lib/hermes/sessionModel';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';
import { TranscriptMessage } from './TranscriptMessage';
import { Button, Empty, PaneError, PaneSearch, Pill, paneStyles } from './ui';

type CapSection = 'skills' | 'plugins' | 'mcp';

type McpItem = {
  name: string;
  transport: string;
  source: string;
  enabled: boolean;
  status: string;
  urlOrCmd: string;
};

type InspectedSkillModal = SkillInspectResult & {
  item: SkillItem;
  fromHub: boolean;
};

export function CapabilitiesPane({
  profile,
  rpc,
}: {
  profile?: string;
  rpc: () => Promise<RpcLike>;
}) {
  const { tx } = useI18n();
  const [section, setSection] = useState<CapSection>('skills');
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [hubMode, setHubMode] = useState(false);
  const [hubResults, setHubResults] = useState<SkillItem[]>([]);
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [mcpServers, setMcpServers] = useState<McpItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [inspected, setInspected] = useState<InspectedSkillModal | null>(null);
  const [showRawSkill, setShowRawSkill] = useState(false);

  const profileParam = useMemo(() => (profile ? { profile } : {}), [profile]);

  const loadSection = useCallback(async (target: CapSection = section) => {
    setLoading(true);
    setError('');
    try {
      const conn = await rpc();
      if (target === 'skills') {
        const res = await conn.request('skills.manage', { action: 'list', ...profileParam });
        setSkills(normalizeSkills(res));
      } else if (target === 'plugins') {
        setPlugins(await loadPluginsList(conn, profile));
      } else {
        const res = await conn.request('mcp.servers.list', { ...profileParam }) as any;
        const list = (Array.isArray(res?.servers) ? res.servers : []).map((m: any) => ({
          name: String(m?.name || ''),
          transport: String(m?.transport || 'stdio'),
          source: String(m?.source || 'config'),
          enabled: m?.enabled !== false,
          status: String(m?.status || (m?.connected ? 'connected' : '')),
          urlOrCmd: String(m?.url || m?.command || ''),
        })).filter((m: McpItem) => m.name);
        setMcpServers(list);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [profile, profileParam, rpc, section]);

  useEffect(() => {
    const timer = setTimeout(() => { loadSection(section).catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [loadSection, section]);

  const fetchHub = useCallback(async (searchText: string) => {
    setLoading(true);
    setError('');
    try {
      const conn = await rpc();
      setHubResults(await searchOrBrowseHubSkills(conn, searchText, profile));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [profile, rpc]);

  const inspectSkill = async (skill: SkillItem, fromHub: boolean) => {
    const busyKey = skill.identifier || skill.name;
    setBusyId(busyKey);
    setError('');
    try {
      const conn = await rpc();
      const detail = await inspectInstalledOrHubSkill(conn, skill, { hubMode: fromHub, profile });
      const fallbackBody = tx(
        'Skill ini terpasang dan siap dipakai. Belum ada detail SKILL.md tambahan.',
        'This skill is installed and ready to use. No additional SKILL.md details found.',
      );
      setShowRawSkill(false);
      setInspected({
        ...detail,
        content: detail.content || detail.description || fallbackBody,
        rawContent: detail.rawContent || detail.description || fallbackBody,
        item: skill,
        fromHub,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const installSkill = async (skill: SkillItem) => {
    const busyKey = skill.identifier || skill.name;
    setBusyId(busyKey);
    setError('');
    try {
      const conn = await rpc();
      await installHubSkill(conn, skill, profile);
      setNotice(tx(`Skill ${skill.name} dipasang.`, `Skill ${skill.name} installed.`));
      setInspected(null);
      setHubMode(false);
      await loadSection('skills');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const toggleHubMode = () => {
    const nextHub = !hubMode;
    setHubMode(nextHub);
    setNotice('');
    setError('');
    if (nextHub && hubResults.length === 0) {
      fetchHub(query).catch(() => {});
    }
  };

  const reloadSkillsOrMcp = async () => {
    setBusyId('__reload__');
    setError('');
    setNotice('');
    try {
      const conn = await rpc();
      if (section === 'skills') {
        await conn.request('skills.reload', { ...profileParam });
        setNotice(tx('Daftar skill dimuat ulang.', 'Skills reloaded.'));
      } else if (section === 'mcp') {
        await reloadMcpServers(conn);
        setNotice(tx('Server MCP dimuat ulang.', 'MCP servers reloaded.'));
      }
      await loadSection(section);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const togglePlugin = async (plugin: PluginItem) => {
    setBusyId(plugin.key);
    setError('');
    try {
      const conn = await rpc();
      await togglePluginState(conn, plugin, profile);
      await loadSection('plugins');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const filteredSkills = useMemo(() => {
    const list = hubMode ? hubResults : skills;
    const needle = query.trim().toLowerCase();
    if (!needle || hubMode) return list;
    return list.filter((s) => `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(needle));
  }, [hubMode, hubResults, query, skills]);

  const refreshSection = () => section === 'skills' && hubMode ? fetchHub(query) : loadSection(section);
  const reload = () => section === 'plugins' || (section === 'skills' && hubMode) ? refreshSection() : reloadSkillsOrMcp();

  return (
    <View style={styles.screen}>
      <View style={paneStyles.toolbar}>
        <Text style={paneStyles.heading} accessibilityRole="header">{tx('Kemampuan', 'Capabilities')}</Text>
        <View style={paneStyles.toolbarActions}>
          {section === 'skills' ? (
            <Pressable
              onPress={toggleHubMode}
              style={({ pressed }) => [styles.secondaryBtn, hubMode && paneStyles.filterActive, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Text style={[styles.secondaryText, hubMode && paneStyles.filterTextActive]}>
                {hubMode ? tx('Terpasang', 'Installed') : tx('Cari Hub', 'Search Hub')}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={reload}
            disabled={loading || busyId === '__reload__'}
            hitSlop={4}
            style={({ pressed }) => [paneStyles.iconButton, paneStyles.outline, pressed && paneStyles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={tx('Muat ulang', 'Reload')}
            accessibilityState={{ busy: loading || busyId === '__reload__', disabled: loading || busyId === '__reload__' }}
          >
            {loading || busyId === '__reload__'
              ? <ActivityIndicator size="small" color={theme.accent} />
              : <Ionicons name="refresh-outline" size={17} color={theme.muted} />}
          </Pressable>
        </View>
      </View>

      <View style={paneStyles.filterRow}>
        {([
          ['skills', 'Skills'],
          ['plugins', tx('Plugin', 'Plugins')],
          ['mcp', 'MCP'],
        ] as [CapSection, string][]).map(([id, label]) => {
          const active = section === id;
          return (
            <Pressable
              key={id}
              onPress={() => { setSection(id); setNotice(''); setError(''); }}
              hitSlop={5}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [paneStyles.filterChip, active && paneStyles.filterActive, pressed && styles.pressed]}
            >
              <Text style={[paneStyles.filterText, active && paneStyles.filterTextActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      {section === 'skills' ? (
        <PaneSearch
          value={query}
          onChangeText={setQuery}
          onSubmit={hubMode ? () => fetchHub(query) : undefined}
          placeholder={hubMode ? tx('Cari skill di Hub lalu tekan enter…', 'Search Hub skills then press enter…') : tx('Filter skill…', 'Filter skills…')}
          label={hubMode ? tx('Cari skill di Hub', 'Search Hub skills') : tx('Filter skill', 'Filter skills')}
        />
      ) : null}

      {error && !inspected ? <PaneError message={error} onRetry={refreshSection} /> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {loading ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 28 }} />
      ) : section === 'skills' ? (
        <FlatList
          data={filteredSkills}
          keyExtractor={(item) => `${item.category}:${item.identifier || item.name}`}
          contentContainerStyle={paneStyles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={() => (hubMode ? fetchHub(query) : loadSection('skills'))}
              tintColor={theme.accent}
            />
          }
          renderItem={({ item }) => {
            const busyKey = item.identifier || item.name;
            const isBusy = busyId === busyKey;
            return (
              <View style={styles.row}>
                <Pressable
                  onPress={() => inspectSkill(item, hubMode)}
                  disabled={isBusy}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isBusy, busy: isBusy }}
                  style={({ pressed }) => [styles.skillMain, pressed && paneStyles.pressed]}
                >
                  <View style={styles.rowBody}>
                    <View style={styles.titleLine}>
                      <Text style={styles.rowTitle} numberOfLines={2}>{item.name}</Text>
                      <Pill text={item.category} />
                    </View>
                    {item.description ? <Text style={styles.rowDesc} numberOfLines={2}>{item.description}</Text> : null}
                  </View>
                  {!hubMode && !isBusy ? <Ionicons name="chevron-forward" size={17} color={theme.dim} /> : null}
                </Pressable>
                {isBusy ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : hubMode ? (
                  <Pressable
                    onPress={() => installSkill(item)}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityLabel={tx(`Pasang ${item.name}`, `Install ${item.name}`)}
                    style={({ pressed }) => [styles.secondaryBtn, paneStyles.filterActive, pressed && styles.pressed]}
                  >
                    <Text style={[styles.secondaryText, paneStyles.filterTextActive]}>{tx('Pasang', 'Install')}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          }}
          ListEmptyComponent={error ? undefined : (
            <Empty text={hubMode ? tx('Ketik kata kunci lalu tekan Cari.', 'Enter keywords then tap Search.') : tx('Belum ada skill ditemukan.', 'No skills found.')} />
          )}
        />
      ) : section === 'plugins' ? (
        <FlatList
          data={plugins}
          keyExtractor={(item) => item.key}
          contentContainerStyle={paneStyles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => loadSection('plugins')} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <View style={styles.row}>
              <View style={styles.rowBody}>
                <View style={styles.titleLine}>
                  <Text style={styles.rowTitle} numberOfLines={2}>{item.name}</Text>
                  {item.version ? <Pill text={`v${item.version}`} /> : null}
                </View>
                {item.description ? <Text style={styles.rowDesc} numberOfLines={2}>{item.description}</Text> : null}
                <Text style={styles.rowMeta}>
                  {`${item.tools} ${tx('tool', 'tools')} · ${item.hooks} ${tx('hook', 'hooks')} · ${item.commands} ${tx('perintah', 'cmds')}`}
                </Text>
                {item.error ? <Text style={styles.rowError} numberOfLines={2}>{item.error}</Text> : null}
              </View>
              <Pressable
                onPress={() => togglePlugin(item)}
                disabled={busyId === item.key}
                style={({ pressed }) => [styles.secondaryBtn, item.enabled && styles.toggleOn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityState={{ disabled: busyId === item.key, busy: busyId === item.key }}
                hitSlop={4}
              >
                <Text style={[styles.secondaryText, { color: item.enabled ? theme.ok : theme.muted }]}>
                  {busyId === item.key ? '…' : item.enabled ? tx('Aktif', 'Active') : tx('Nonaktif', 'Disabled')}
                </Text>
              </Pressable>
            </View>
          )}
          ListEmptyComponent={error ? undefined : <Empty text={tx('Belum ada plugin terpasang.', 'No plugins installed.')} />}
        />
      ) : (
        <FlatList
          data={mcpServers}
          keyExtractor={(item) => item.name}
          contentContainerStyle={paneStyles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => loadSection('mcp')} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <View style={styles.row}>
              <View style={styles.rowBody}>
                <View style={styles.titleLine}>
                  <Text style={styles.rowTitle} numberOfLines={2}>{item.name}</Text>
                  <Pill text={item.transport} />
                </View>
                <Text style={styles.rowMeta} numberOfLines={2}>
                  {[item.source, item.urlOrCmd].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Pill
                tone={item.enabled ? (item.status === 'connected' ? 'ok' : 'accent') : 'muted'}
                text={item.enabled ? (item.status === 'connected' ? tx('Terhubung', 'Connected') : item.status || tx('Aktif', 'Enabled')) : tx('Nonaktif', 'Disabled')}
              />
            </View>
          )}
          ListEmptyComponent={error ? undefined : <Empty text={tx('Belum ada server MCP terkonfigurasi.', 'No MCP servers configured.')} />}
        />
      )}

      <Modal visible={Boolean(inspected)} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setInspected(null)}>
        <SafeAreaView style={styles.modalRoot} edges={['top', 'bottom', 'left', 'right']}>
          <View style={styles.modal}>
            <View style={styles.modalHeader}>
              <View style={styles.modalTitleCol}>
                <Text style={styles.modalTitle} numberOfLines={2}>{inspected?.name || tx('Detail skill', 'Skill detail')}</Text>
                {inspected?.source ? <Text style={styles.modalSub}>{inspected.source}</Text> : null}
              </View>
              <View style={styles.modalHeaderActions}>
                <Pressable
                  onPress={() => setShowRawSkill((v) => !v)}
                  style={({ pressed }) => [styles.secondaryBtn, pressed && styles.pressed]}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryText}>{showRawSkill ? tx('Rapi', 'Formatted') : 'Raw'}</Text>
                </Pressable>
                {inspected?.fromHub ? (
                  <Button
                    label={tx('Pasang', 'Install')}
                    onPress={() => installSkill(inspected.item)}
                    loading={busyId === (inspected.item.identifier || inspected.item.name)}
                  />
                ) : null}
                <Pressable
                  onPress={() => setInspected(null)}
                  accessibilityRole="button"
                  accessibilityLabel={tx('Tutup', 'Close')}
                  style={({ pressed }) => [paneStyles.iconButton, pressed && paneStyles.pressed]}
                >
                  <Ionicons name="close" size={22} color={theme.muted} />
                </Pressable>
              </View>
            </View>
            {inspected?.description ? (
              <Text style={styles.modalDesc}>{inspected.description}</Text>
            ) : null}
            {inspected && error ? <PaneError message={error} /> : null}
            <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
              {showRawSkill ? (
                <Text style={styles.modalCode} selectable>{inspected?.rawContent}</Text>
              ) : (
                <TranscriptMessage
                  item={{ key: `skill-doc-${inspected?.name || 'x'}`, role: 'assistant', text: inspected?.content || '' }}
                />
              )}
            </ScrollView>
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  secondaryBtn: {
    paddingHorizontal: 12, paddingVertical: 6, minHeight: 48, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.borderStrong, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center', flexShrink: 1,
  },
  secondaryText: { color: theme.text, fontSize: 13, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  pressed: { opacity: 0.76 },
  notice: { color: theme.ok, fontSize: 13, marginHorizontal: 16, marginBottom: 8 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 4,
    borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  skillMain: {
    flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8,
    minHeight: 48, borderRadius: theme.radiusSmall,
  },
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  titleLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 },
  rowTitle: { color: theme.text, fontSize: 15, fontWeight: '600', flexShrink: 1 },
  rowDesc: { color: theme.muted, fontSize: 13 },
  rowMeta: { color: theme.dim, fontSize: 12 },
  rowError: { color: theme.dangerText, fontSize: 12, backgroundColor: theme.dangerSoft, borderRadius: theme.radiusSmall, padding: 8 },
  toggleOn: { borderColor: '#325640', backgroundColor: theme.okSoft },
  modalRoot: { flex: 1, backgroundColor: theme.bg },
  modal: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14 },
  modalHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8 },
  modalTitleCol: { flex: 1, minWidth: 110 },
  modalTitle: { color: theme.text, fontSize: 17, fontWeight: '600' },
  modalSub: { color: theme.dim, fontSize: 11, marginTop: 2 },
  modalHeaderActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  modalDesc: { color: theme.muted, fontSize: 13, marginBottom: 10 },
  modalBody: { flex: 1, backgroundColor: theme.surface, borderRadius: theme.radiusSmall, borderWidth: 1, borderColor: theme.border },
  modalBodyContent: { padding: 12, paddingBottom: 24 },
  modalCode: { color: theme.text, fontSize: 12, lineHeight: 18, fontFamily: theme.mono },
});
