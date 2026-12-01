import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { RpcLike } from '../lib/hermes/sessionModel';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

type CapSection = 'skills' | 'plugins' | 'mcp';

type SkillItem = {
  name: string;
  category: string;
  description: string;
  source?: string;
  installed?: boolean;
};

type PluginItem = {
  key: string;
  name: string;
  version: string;
  enabled: boolean;
  tools: number;
  hooks: number;
  commands: number;
  error: string;
};

type McpItem = {
  name: string;
  transport: string;
  source: string;
  enabled: boolean;
  status: string;
  urlOrCmd: string;
};

function normalizeSkills(payload: any): SkillItem[] {
  const out: SkillItem[] = [];
  const raw = payload?.skills ?? payload?.items ?? payload?.results ?? [];
  const pushEntry = (entry: any, category = 'general') => {
    if (typeof entry === 'string') {
      out.push({ name: entry, category, description: '' });
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    const name = String(entry.name || entry.slug || entry.id || '');
    if (!name) return;
    out.push({
      name,
      category: String(entry.category || category || 'general'),
      description: String(entry.description || entry.summary || ''),
      source: entry.source ? String(entry.source) : undefined,
      installed: typeof entry.installed === 'boolean' ? entry.installed : undefined,
    });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) pushEntry(item);
  } else if (raw && typeof raw === 'object') {
    for (const [category, entries] of Object.entries(raw)) {
      if (Array.isArray(entries)) {
        for (const item of entries) pushEntry(item, category);
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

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
  const [inspected, setInspected] = useState<{ name: string; content: string } | null>(null);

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
        const res = await conn.request('plugins.list', { ...profileParam }) as any;
        const list = (Array.isArray(res?.plugins) ? res.plugins : []).map((p: any) => ({
          key: String(p?.key || p?.name || ''),
          name: String(p?.name || p?.key || ''),
          version: String(p?.version || ''),
          enabled: Boolean(p?.enabled),
          tools: Number(p?.tools || 0),
          hooks: Number(p?.hooks || 0),
          commands: Number(p?.commands || 0),
          error: String(p?.error || ''),
        })).filter((p: PluginItem) => p.name);
        setPlugins(list);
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
  }, [profileParam, rpc, section]);

  useEffect(() => {
    const timer = setTimeout(() => { loadSection(section).catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [loadSection, section]);

  const inspectSkill = async (skillName: string) => {
    setBusyId(skillName);
    setError('');
    try {
      const conn = await rpc();
      const res = await conn.request('skills.manage', { action: 'inspect', name: skillName, ...profileParam }) as any;
      const body = String(res?.content || res?.skill?.content || res?.description || res?.summary || JSON.stringify(res, null, 2));
      setInspected({ name: skillName, content: body });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const searchHub = async () => {
    const needle = query.trim();
    if (!needle) return;
    setLoading(true);
    setError('');
    try {
      const conn = await rpc();
      const res = await conn.request('skills.manage', { action: 'search', query: needle, ...profileParam });
      setHubResults(normalizeSkills(res));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const installSkill = async (skillName: string) => {
    setBusyId(skillName);
    setError('');
    try {
      const conn = await rpc();
      await conn.request('skills.manage', { action: 'install', name: skillName, ...profileParam });
      setNotice(tx(`Skill ${skillName} dipasang.`, `Skill ${skillName} installed.`));
      setHubMode(false);
      await loadSection('skills');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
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
        await conn.request('reload.mcp', { ...profileParam });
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
      await conn.request('plugins.manage', { action: 'toggle', name: plugin.key, ...profileParam });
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

  return (
    <View style={styles.screen}>
      <View style={styles.toolbar}>
        <Text style={styles.heading} accessibilityRole="header">{tx('Kemampuan', 'Capabilities')}</Text>
        <View style={styles.toolbarActions}>
          {section === 'skills' ? (
            <Pressable
              onPress={() => { setHubMode((v) => !v); setNotice(''); }}
              style={[styles.secondaryBtn, hubMode && styles.secondaryActive]}
              accessibilityRole="button"
            >
              <Text style={[styles.secondaryText, hubMode && { color: theme.accent }]}>
                {hubMode ? tx('Terpasang', 'Installed') : tx('Cari Hub', 'Search Hub')}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => (section === 'plugins' ? loadSection('plugins') : reloadSkillsOrMcp())}
            disabled={busyId === '__reload__'}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel={tx('Muat ulang', 'Reload')}
          >
            {busyId === '__reload__'
              ? <ActivityIndicator size="small" color={theme.accent} />
              : <Ionicons name="refresh-outline" size={17} color={theme.muted} />}
          </Pressable>
        </View>
      </View>

      <View style={styles.segmentRow}>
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
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[styles.segmentBtn, active && styles.segmentBtnActive]}
            >
              <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      {section === 'skills' ? (
        <View style={styles.searchRow}>
          <Ionicons name="search" size={15} color={theme.dim} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => { if (hubMode) searchHub().catch(() => {}); }}
            placeholder={hubMode ? tx('Cari skill di Hub lalu tekan enter…', 'Search Hub skills then press enter…') : tx('Filter skill…', 'Filter skills…')}
            placeholderTextColor={theme.dim}
            style={styles.searchInput}
            returnKeyType="search"
            autoCapitalize="none"
            autoCorrect={false}
          />
          {hubMode ? (
            <Pressable onPress={() => searchHub()} style={styles.inlineSearchBtn} accessibilityRole="button">
              <Text style={styles.inlineSearchText}>{tx('Cari', 'Search')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {error ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {loading ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 28 }} />
      ) : section === 'skills' ? (
        <FlatList
          data={filteredSkills}
          keyExtractor={(item) => `${item.category}:${item.name}`}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => loadSection('skills')} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => (hubMode ? installSkill(item.name) : inspectSkill(item.name))}
              disabled={busyId === item.name}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surfaceHover }]}
            >
              <View style={styles.rowBody}>
                <View style={styles.titleLine}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.badge}>{item.category}</Text>
                </View>
                {item.description ? <Text style={styles.rowDesc} numberOfLines={2}>{item.description}</Text> : null}
              </View>
              {busyId === item.name ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : hubMode ? (
                <Text style={styles.installText}>{tx('Pasang', 'Install')}</Text>
              ) : (
                <Ionicons name="chevron-forward" size={15} color={theme.dim} />
              )}
            </Pressable>
          )}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {hubMode ? tx('Ketik kata kunci lalu tekan Cari.', 'Enter keywords then tap Search.') : tx('Belum ada skill ditemukan.', 'No skills found.')}
            </Text>
          }
        />
      ) : section === 'plugins' ? (
        <FlatList
          data={plugins}
          keyExtractor={(item) => item.key}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => loadSection('plugins')} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <View style={styles.row}>
              <View style={styles.rowBody}>
                <View style={styles.titleLine}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text>
                  {item.version ? <Text style={styles.badge}>v{item.version}</Text> : null}
                </View>
                <Text style={styles.rowMeta}>
                  {`${item.tools} ${tx('tool', 'tools')} · ${item.hooks} ${tx('hook', 'hooks')} · ${item.commands} ${tx('perintah', 'cmds')}`}
                </Text>
                {item.error ? <Text style={styles.rowError} numberOfLines={2}>{item.error}</Text> : null}
              </View>
              <Pressable
                onPress={() => togglePlugin(item)}
                disabled={busyId === item.key}
                style={[styles.toggleBtn, item.enabled ? styles.toggleOn : styles.toggleOff]}
                accessibilityRole="button"
              >
                <Text style={[styles.toggleText, { color: item.enabled ? theme.ok : theme.muted }]}>
                  {busyId === item.key ? '…' : item.enabled ? tx('Aktif', 'Active') : tx('Nonaktif', 'Disabled')}
                </Text>
              </Pressable>
            </View>
          )}
          ListEmptyComponent={<Text style={styles.empty}>{tx('Belum ada plugin terpasang.', 'No plugins installed.')}</Text>}
        />
      ) : (
        <FlatList
          data={mcpServers}
          keyExtractor={(item) => item.name}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => loadSection('mcp')} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <View style={styles.row}>
              <View style={styles.rowBody}>
                <View style={styles.titleLine}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{item.name}</Text>
                  <Text style={styles.badge}>{item.transport}</Text>
                </View>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {[item.source, item.urlOrCmd].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Text style={[styles.badge, { color: item.enabled ? theme.ok : theme.dim, borderColor: item.enabled ? theme.ok : theme.border }]}>
                {item.enabled ? (item.status === 'connected' ? tx('Terhubung', 'Connected') : item.status || tx('Aktif', 'Enabled')) : tx('Nonaktif', 'Disabled')}
              </Text>
            </View>
          )}
          ListEmptyComponent={<Text style={styles.empty}>{tx('Belum ada server MCP terkonfigurasi.', 'No MCP servers configured.')}</Text>}
        />
      )}

      <Modal visible={Boolean(inspected)} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setInspected(null)}>
        <SafeAreaView style={styles.modalRoot} edges={['top', 'bottom', 'left', 'right']}>
          <View style={styles.modal}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle} numberOfLines={1}>{inspected?.name || tx('Detail skill', 'Skill detail')}</Text>
              <Pressable onPress={() => setInspected(null)} accessibilityRole="button" accessibilityLabel={tx('Tutup', 'Close')}>
                <Ionicons name="close" size={22} color={theme.muted} />
              </Pressable>
            </View>
            <ScrollView style={styles.modalBody}>
              <Text style={styles.modalCode}>{inspected?.content}</Text>
            </ScrollView>
          </View>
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
  secondaryBtn: {
    paddingHorizontal: 10, minHeight: 32, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  secondaryActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  secondaryText: { color: theme.text, fontSize: 12, fontWeight: '600' },
  iconBtn: {
    width: 34, height: 34, borderRadius: theme.radiusSmall, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center',
  },
  segmentRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 10 },
  segmentBtn: {
    paddingHorizontal: 14, paddingVertical: 7, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  segmentBtnActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  segmentText: { color: theme.muted, fontSize: 13, fontWeight: '500' },
  segmentTextActive: { color: theme.accent, fontWeight: '600' },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8,
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, paddingHorizontal: 10, minHeight: 38,
  },
  searchInput: { flex: 1, color: theme.text, fontSize: 13, paddingVertical: 8 },
  inlineSearchBtn: {
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, backgroundColor: theme.accent,
  },
  inlineSearchText: { color: theme.bg, fontSize: 12, fontWeight: '700' },
  errorBox: { marginHorizontal: 16, marginBottom: 8, padding: 10, borderWidth: 1, borderColor: theme.danger, borderRadius: theme.radiusSmall },
  errorText: { color: theme.danger, fontSize: 12 },
  notice: { color: theme.ok, fontSize: 11, marginHorizontal: 16, marginBottom: 8 },
  list: { paddingHorizontal: 14, paddingBottom: 24 },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { color: theme.text, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  badge: {
    color: theme.muted, fontSize: 11, borderWidth: 1, borderColor: theme.border,
    borderRadius: 999, paddingHorizontal: 7, paddingVertical: 1,
  },
  rowDesc: { color: theme.muted, fontSize: 12, lineHeight: 17 },
  rowMeta: { color: theme.dim, fontSize: 11 },
  rowError: { color: theme.danger, fontSize: 11 },
  installText: { color: theme.accent, fontSize: 12, fontWeight: '600' },
  toggleBtn: {
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, minWidth: 74, alignItems: 'center',
  },
  toggleOn: { borderColor: theme.ok, backgroundColor: theme.surface },
  toggleOff: { borderColor: theme.border, backgroundColor: theme.surfaceAlt },
  toggleText: { fontSize: 12, fontWeight: '600' },
  empty: { color: theme.muted, fontSize: 13, textAlign: 'center', paddingVertical: 32 },
  modalRoot: { flex: 1, backgroundColor: theme.bg },
  modal: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 14 },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  modalTitle: { color: theme.text, fontSize: 17, fontWeight: '600', flex: 1 },
  modalBody: { flex: 1, backgroundColor: theme.surface, borderRadius: theme.radiusSmall, borderWidth: 1, borderColor: theme.border, padding: 12 },
  modalCode: { color: theme.text, fontSize: 12, lineHeight: 18, fontFamily: theme.mono },
});
