import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HostFolderPicker } from './HostFolderPicker';
import { ProjectCard } from './ProjectCard';
import { ProjectCreateSheet } from './ProjectCreateSheet';
import { HermesStatusBar } from './hermes';
import {
  addProjectFolder, createGeneralSession, createSessionInProject, deleteProject,
  filterSessions, loadProjectSessions, loadProjectTree, paginate,
  projectSessionPath, searchProjects, setActiveProject,
  type ProjectNode, type ProjectSession, type ProjectTree, type RpcLike,
} from '../lib/hermes/projects';
import type { GatewayConfig } from '../lib/hermes/types';
import { formatRelativeTime, useI18n } from '../lib/i18n';
import { theme } from '../theme';

const PAGE_SIZE = 20;

function ProjectSessions({
  project, profile, gateway, rpc, onOpenSession, onNewSession, creating, onCreateFolder, onRefreshTree, onDeletedProject, onBack,
}: {
  project: ProjectNode;
  profile?: string;
  gateway?: GatewayConfig;
  rpc: () => Promise<RpcLike>;
  onOpenSession: (sessionId: string) => void;
  onNewSession: () => void;
  creating: boolean;
  onCreateFolder: () => void;
  onRefreshTree: () => void;
  onDeletedProject: (projectId: string) => void;
  /** Phone layout only: return to the project list. */
  onBack?: () => void;
}) {
  const { tx, lang } = useI18n();
  const [rows, setRows] = useState<ProjectSession[]>([]);
  const [total, setTotal] = useState(project.sessionCount);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const connection = await rpc();
      const result = await loadProjectSessions(connection, project.id, { sessionLimit: 1000, profile });
      setRows(result.sessions);
      setTotal(result.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [project.id, profile, rpc]);

  useEffect(() => {
    const timer = setTimeout(() => { load().catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const filtered = useMemo(() => filterSessions(rows, query), [rows, query]);
  const paged = paginate(filtered, page, PAGE_SIZE);
  const rootPath = projectSessionPath(project);
  const canStartSession = Boolean(rootPath || project.isHome);
  const editableProject = !project.isHome && !project.isAuto;

  const handleAddFolder = async (pickedPath: string) => {
    setFolderPickerOpen(false);
    setBusyAction(true);
    setError('');
    try {
      const connection = await rpc();
      await addProjectFolder(connection, project.id, pickedPath, { profile });
      onRefreshTree();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteProject = async () => {
    setBusyAction(true);
    setError('');
    try {
      const connection = await rpc();
      await deleteProject(connection, project.id, profile);
      setConfirmDelete(false);
      onDeletedProject(project.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  };

  const projectDisplayName = project.isHome ? tx('Tanpa proyek', 'No project') : project.name;

  return (
    <View style={styles.detail}>
      <View style={styles.detailHeader}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel={tx('Kembali ke daftar proyek', 'Back to projects list')}
            hitSlop={8}
            style={styles.backButton}
          >
            <Ionicons name="chevron-back" size={18} color={theme.text} />
            <Text style={styles.backText}>{tx('Proyek', 'Projects')}</Text>
          </Pressable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.detailTitle} numberOfLines={1} accessibilityRole="header">
            {projectDisplayName}
          </Text>
          <Text style={styles.detailPath} numberOfLines={1} ellipsizeMode="head">
            {rootPath || tx('Tidak terikat folder di komputer', 'Not bound to a computer folder')}
          </Text>
        </View>
        {editableProject && gateway ? (
          <Pressable
            onPress={() => setFolderPickerOpen(true)}
            disabled={busyAction}
            accessibilityRole="button"
            accessibilityLabel={tx(`Tambah folder ke ${project.name}`, `Add folder to ${project.name}`)}
            style={({ pressed }) => [styles.iconActionButton, pressed && { opacity: 0.75 }]}
          >
            <Ionicons name="folder-open-outline" size={16} color={theme.muted} />
          </Pressable>
        ) : null}
        {editableProject ? (
          <Pressable
            onPress={() => setConfirmDelete((v) => !v)}
            disabled={busyAction}
            accessibilityRole="button"
            accessibilityLabel={tx(`Hapus proyek ${project.name}`, `Delete project ${project.name}`)}
            style={({ pressed }) => [styles.iconActionButton, pressed && { opacity: 0.75 }]}
          >
            <Ionicons name="trash-outline" size={16} color={confirmDelete ? theme.danger : theme.muted} />
          </Pressable>
        ) : null}
        <Pressable
          onPress={onNewSession}
          disabled={!canStartSession || creating}
          accessibilityRole="button"
          accessibilityLabel={tx(`Sesi baru di ${projectDisplayName}`, `New session in ${projectDisplayName}`)}
          accessibilityState={{ disabled: !canStartSession || creating, busy: creating }}
          style={({ pressed }) => [styles.primaryButton, (!canStartSession || creating) && styles.primaryDisabled, pressed && { opacity: 0.8 }]}
        >
          {creating ? <ActivityIndicator size="small" color={theme.bg} /> : (
            <>
              <Ionicons name="add" size={16} color={theme.bg} />
              <Text style={styles.primaryText}>{tx('Sesi baru', 'New session')}</Text>
            </>
          )}
        </Pressable>
      </View>

      {confirmDelete ? (
        <View style={styles.confirmRow} accessibilityRole="alert">
          <Text style={styles.confirmText}>
            {tx('Hapus proyek ini? Sesi yang ada tetap aman di riwayat.', 'Delete this project? Existing sessions stay in history.')}
          </Text>
          <View style={styles.confirmActions}>
            <Pressable
              onPress={() => setConfirmDelete(false)}
              accessibilityRole="button"
              accessibilityLabel={tx('Batal hapus proyek', 'Cancel delete project')}
              style={styles.confirmCancel}
            >
              <Text style={styles.confirmCancelText}>{tx('Batal', 'Cancel')}</Text>
            </Pressable>
            <Pressable
              onPress={handleDeleteProject}
              disabled={busyAction}
              accessibilityRole="button"
              accessibilityLabel={tx('Konfirmasi hapus proyek', 'Confirm delete project')}
              style={styles.confirmDanger}
            >
              <Text style={styles.confirmDangerText}>
                {busyAction ? tx('Menghapus…', 'Deleting…') : tx('Ya, hapus', 'Yes, delete')}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={styles.searchRow}>
        <Ionicons name="search" size={15} color={theme.dim} />
        <TextInput
          value={query}
          onChangeText={(value) => { setQuery(value); setPage(0); }}
          placeholder={tx('Cari sesi di proyek ini', 'Search sessions in this project')}
          placeholderTextColor={theme.dim}
          style={styles.searchInput}
          accessibilityLabel={tx('Cari sesi di proyek ini', 'Search sessions in this project')}
          returnKeyType="search"
          autoCorrect={false}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel={tx('Hapus pencarian', 'Clear search')} hitSlop={8}>
            <Ionicons name="close-circle" size={16} color={theme.dim} />
          </Pressable>
        ) : null}
      </View>

      <HermesStatusBar cells={[
        { label: tx('sesi', 'sessions'), value: String(total) },
        { label: tx('tampil', 'shown'), value: String(filtered.length) },
        { label: tx('halaman', 'page'), value: `${paged.page + 1}/${paged.pageCount}` },
      ]} />

      {error ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => load()} accessibilityRole="button" accessibilityLabel={tx('Coba lagi', 'Retry')}>
            <Text style={styles.retry}>{tx('Coba lagi', 'Retry')}</Text>
          </Pressable>
        </View>
      ) : null}

      {loading && rows.length === 0 ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 24 }} />
      ) : (
        <FlatList
          data={paged.items}
          keyExtractor={(item) => item.sessionId}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.accent} />}
          ListEmptyComponent={(
            <View style={styles.emptyBlock}>
              <Text style={styles.emptyTitle}>
                {query ? tx('Tidak ada sesi yang cocok', 'No matching sessions') : tx('Belum ada sesi di proyek ini', 'No sessions in this project yet')}
              </Text>
              {!query && canStartSession ? (
                <Pressable onPress={onNewSession} accessibilityRole="button" accessibilityLabel={tx('Mulai sesi pertama', 'Start first session')}>
                  <Text style={styles.retry}>{tx('Mulai sesi pertama', 'Start first session')}</Text>
                </Pressable>
              ) : null}
              {!rootPath && !project.isHome ? (
                <Pressable onPress={gateway ? () => setFolderPickerOpen(true) : onCreateFolder} accessibilityRole="button" accessibilityLabel={tx('Tambah folder proyek', 'Add project folder')}>
                  <Text style={styles.retry}>{tx('Tambah folder proyek', 'Add project folder')}</Text>
                </Pressable>
              ) : null}
            </View>
          )}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onOpenSession(item.sessionId)}
              accessibilityRole="button"
              accessibilityLabel={tx(`Buka sesi ${item.title || 'tanpa judul'}`, `Open session ${item.title || 'untitled'}`)}
              accessibilityHint={item.laneLabel ? `${tx('Cabang', 'Branch')} ${item.laneLabel}` : undefined}
              style={({ pressed }) => [styles.sessionRow, pressed && { backgroundColor: theme.surfaceHover }]}
            >
              <View style={styles.sessionGlyph}>
                <Ionicons name="chatbubble-ellipses-outline" size={15} color={theme.muted} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.sessionTitle} numberOfLines={1}>{item.title || item.preview || tx('Tanpa judul', 'Untitled')}</Text>
                <Text style={styles.sessionMeta} numberOfLines={1}>
                  {[
                    item.laneLabel,
                    `${item.messageCount} ${tx('pesan', 'msgs')}`,
                    formatRelativeTime(item.lastActive, lang),
                  ].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={15} color={theme.dim} />
            </Pressable>
          )}
          ListFooterComponent={paged.pageCount > 1 ? (
            <View style={styles.pager}>
              <Pressable
                onPress={() => setPage(paged.page - 1)}
                disabled={!paged.hasPrev}
                accessibilityRole="button"
                accessibilityLabel={tx('Halaman sebelumnya', 'Previous page')}
                accessibilityState={{ disabled: !paged.hasPrev }}
                style={[styles.pagerButton, !paged.hasPrev && styles.pagerDisabled]}
              >
                <Ionicons name="chevron-back" size={15} color={theme.text} />
                <Text style={styles.pagerText}>{tx('Sebelumnya', 'Previous')}</Text>
              </Pressable>
              <Text style={styles.pagerLabel}>{paged.page + 1} / {paged.pageCount}</Text>
              <Pressable
                onPress={() => setPage(paged.page + 1)}
                disabled={!paged.hasNext}
                accessibilityRole="button"
                accessibilityLabel={tx('Halaman berikutnya', 'Next page')}
                accessibilityState={{ disabled: !paged.hasNext }}
                style={[styles.pagerButton, !paged.hasNext && styles.pagerDisabled]}
              >
                <Text style={styles.pagerText}>{tx('Berikutnya', 'Next')}</Text>
                <Ionicons name="chevron-forward" size={15} color={theme.text} />
              </Pressable>
            </View>
          ) : undefined}
        />
      )}
      <HostFolderPicker
        visible={folderPickerOpen}
        gateway={gateway}
        title={tx(`Tambah folder ke ${project.name}`, `Add folder to ${project.name}`)}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(picked) => { handleAddFolder(picked).catch(() => {}); }}
      />
    </View>
  );
}

export function ProjectWorkspace({
  gateway, rpc, wide, onOpenSession,
}: {
  gateway?: GatewayConfig;
  rpc: () => Promise<RpcLike>;
  wide: boolean;
  onOpenSession: (sessionId: string) => void;
}) {
  const { tx } = useI18n();
  const [tree, setTree] = useState<ProjectTree>({ projects: [], activeId: null, scopedSessionIds: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const [phoneDetail, setPhoneDetail] = useState(false);
  const profile = gateway?.profile;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const connection = await rpc();
      const next = await loadProjectTree(connection, { previewLimit: 3, profile });
      setTree(next);
      setSelectedId((current) => {
        if (current && next.projects.some((project) => project.id === current)) return current;
        return next.activeId && next.projects.some((project) => project.id === next.activeId)
          ? next.activeId
          : next.projects.find((project) => !project.isHome)?.id ?? next.projects[0]?.id ?? null;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [profile, rpc]);

  useEffect(() => {
    const timer = setTimeout(() => { load().catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const projects = useMemo(() => searchProjects(tree.projects, query), [tree.projects, query]);
  const selected = tree.projects.find((project) => project.id === selectedId) ?? null;

  const choose = async (project: ProjectNode) => {
    setSelectedId(project.id);
    if (!wide) setPhoneDetail(true);
    if (project.isHome || project.isAuto) return;
    try {
      const connection = await rpc();
      await setActiveProject(connection, project.id, profile);
      setTree((current) => ({ ...current, activeId: project.id }));
    } catch {
      // Selection still works locally.
    }
  };

  const newSession = async () => {
    if (!selected) return;
    const path = projectSessionPath(selected);
    if (!path && !selected.isHome) {
      setCreateOpen(true);
      return;
    }
    setCreating(true);
    setError('');
    try {
      const connection = await rpc();
      const titles = selected.isHome
        ? tx('Sesi baru', 'New session')
        : selected.sessionCount
          ? `${tx('Sesi', 'Session')} ${selected.name} #${selected.sessionCount + 1}`
          : tx('Sesi baru', 'New session');
      const created = path
        ? await createSessionInProject(connection, { cwd: path, title: titles, profile })
        : await createGeneralSession(connection, { title: titles, profile });
      setNotice('');
      onOpenSession(created.sessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
      <View style={[styles.body, wide && styles.bodyWide]}>
        <View style={[styles.listPane, wide && styles.listPaneWide, !wide && phoneDetail && styles.hidden]}>
          <View style={styles.toolbar}>
            <Text style={styles.heading} accessibilityRole="header">{tx('Proyek', 'Projects')}</Text>
            <Pressable
              onPress={() => setCreateOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={tx('Proyek baru', 'New project')}
              style={({ pressed }) => [styles.primaryButton, pressed && { opacity: 0.8 }]}
            >
              <Ionicons name="add" size={16} color={theme.bg} />
              <Text style={styles.primaryText}>{tx('Proyek', 'Project')}</Text>
            </Pressable>
          </View>

          <View style={styles.searchRow}>
            <Ionicons name="search" size={15} color={theme.dim} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={tx('Cari proyek atau folder', 'Search projects or folders')}
              placeholderTextColor={theme.dim}
              style={styles.searchInput}
              accessibilityLabel={tx('Cari proyek atau folder', 'Search projects or folders')}
              returnKeyType="search"
              autoCorrect={false}
            />
          </View>

          {error ? (
            <View style={styles.errorBox} accessibilityRole="alert">
              <Text style={styles.errorText}>{error}</Text>
              <Pressable onPress={() => load()} accessibilityRole="button" accessibilityLabel={tx('Muat ulang proyek', 'Reload projects')}>
                <Text style={styles.retry}>{tx('Muat ulang', 'Reload')}</Text>
              </Pressable>
            </View>
          ) : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}

          {loading && tree.projects.length === 0 ? (
            <ActivityIndicator color={theme.accent} style={{ marginTop: 24 }} />
          ) : (
            <FlatList
              data={projects}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.projectList}
              ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
              refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.accent} />}
              renderItem={({ item }) => (
                <ProjectCard
                  project={item}
                  active={item.id === tree.activeId}
                  selected={wide && item.id === selectedId}
                  dense={!wide}
                  onPress={() => { setNotice(''); choose(item).catch(() => {}); }}
                />
              )}
              ListEmptyComponent={(
                <View style={styles.emptyBlock}>
                  <Text style={styles.emptyTitle}>
                    {query ? tx('Proyek tidak ditemukan', 'Project not found') : tx('Belum ada proyek di komputer ini', 'No projects on this computer yet')}
                  </Text>
                  {!query ? (
                    <Pressable onPress={() => setCreateOpen(true)} accessibilityRole="button" accessibilityLabel={tx('Buat proyek pertama', 'Create first project')}>
                      <Text style={styles.retry}>{tx('Buat proyek pertama', 'Create first project')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              )}
            />
          )}
        </View>

        {selected && (wide || phoneDetail) ? (
          <ProjectSessions
            key={`${selected.id}:${profile || ''}`}
            project={selected}
            profile={profile}
            gateway={gateway}
            rpc={rpc}
            onOpenSession={onOpenSession}
            onNewSession={newSession}
            creating={creating}
            onCreateFolder={() => setCreateOpen(true)}
            onRefreshTree={() => { load().catch(() => {}); }}
            onDeletedProject={(deletedId) => {
              setNotice(tx('Proyek dihapus', 'Project deleted'));
              if (selectedId === deletedId) setSelectedId(null);
              if (!wide) setPhoneDetail(false);
              load().catch(() => {});
            }}
            onBack={wide ? undefined : () => setPhoneDetail(false)}
          />
        ) : wide ? (
          <View style={[styles.detail, styles.hiddenPaneFill]}>
            <Text style={styles.emptyTitle}>{tx('Pilih proyek untuk melihat sesinya', 'Select a project to view its sessions')}</Text>
          </View>
        ) : null}
      </View>

      <ProjectCreateSheet
        visible={createOpen}
        gateway={gateway}
        rpc={rpc}
        onClose={() => setCreateOpen(false)}
        onCreated={(projectId, path) => {
          setCreateOpen(false);
          setNotice(tx(`Proyek dibuat di ${path}`, `Project created at ${path}`));
          setSelectedId(projectId);
          load().catch(() => {});
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  body: { flex: 1 },
  bodyWide: { flexDirection: 'row' },
  listPane: { flex: 1 },
  listPaneWide: { flexBasis: 360, flexGrow: 0, borderRightWidth: 1, borderRightColor: theme.border },
  toolbar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8,
  },
  heading: { color: theme.text, fontSize: 18, fontWeight: '600' },
  primaryButton: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: theme.accent, borderRadius: theme.radiusSmall,
    paddingHorizontal: 12, minHeight: 36, justifyContent: 'center',
  },
  primaryDisabled: { opacity: 0.45 },
  primaryText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8,
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, paddingHorizontal: 10, minHeight: 38,
  },
  searchInput: { flex: 1, color: theme.text, fontSize: 13, paddingVertical: 8 },
  projectList: { paddingHorizontal: 16, paddingBottom: 24 },
  detail: { flex: 1 },
  detailHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10,
  },
  detailTitle: { color: theme.text, fontSize: 16, fontWeight: '600' },
  detailPath: { color: theme.dim, fontSize: 11, marginTop: 2 },
  list: { paddingHorizontal: 12, paddingBottom: 24 },
  sessionRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 8, paddingVertical: 11, minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  sessionGlyph: {
    width: 28, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center',
    backgroundColor: theme.surface,
  },
  sessionTitle: { color: theme.text, fontSize: 13, fontWeight: '500' },
  sessionMeta: { color: theme.dim, fontSize: 11, marginTop: 3 },
  errorBox: { marginHorizontal: 16, marginBottom: 8, padding: 10, borderWidth: 1, borderColor: theme.danger, borderRadius: theme.radiusSmall },
  errorText: { color: theme.danger, fontSize: 12 },
  retry: { color: theme.accent, fontSize: 12, fontWeight: '600', marginTop: 6 },
  notice: { color: theme.muted, fontSize: 11, marginHorizontal: 16, marginBottom: 8 },
  emptyBlock: { alignItems: 'center', paddingVertical: 28, gap: 6 },
  emptyTitle: { color: theme.muted, fontSize: 13, textAlign: 'center' },
  hidden: { display: 'none' },
  hiddenPaneFill: { alignItems: 'center', justifyContent: 'center', borderLeftWidth: 0 },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 36 },
  backText: { color: theme.text, fontSize: 13 },
  pager: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 8, paddingVertical: 12,
  },
  pagerButton: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6, paddingHorizontal: 8 },
  pagerDisabled: { opacity: 0.35 },
  pagerText: { color: theme.text, fontSize: 12 },
  pagerLabel: { color: theme.dim, fontSize: 11 },
  iconActionButton: {
    width: 34, height: 34, borderRadius: theme.radiusSmall, borderWidth: 1,
    borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  confirmRow: {
    marginHorizontal: 16, marginBottom: 8, padding: 10, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.danger, backgroundColor: theme.surface, gap: 8,
  },
  confirmText: { color: theme.text, fontSize: 12 },
  confirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  confirmCancel: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt,
  },
  confirmCancelText: { color: theme.muted, fontSize: 12, fontWeight: '600' },
  confirmDanger: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: theme.radiusSmall,
    backgroundColor: theme.danger,
  },
  confirmDangerText: { color: theme.bg, fontSize: 12, fontWeight: '700' },
});
