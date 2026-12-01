import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HostFolderPicker } from './HostFolderPicker';
import { baseName, createGeneralSession, loadProjects, type ProjectRow } from '../lib/hermes/projects';
import type { RpcLike } from '../lib/hermes/sessionModel';
import {
  archiveSession,
  branchSession,
  deleteSession,
  listAllSessions,
  moveSessionWorkspace,
  renameSession,
  togglePinSession,
  type SessionItem,
} from '../lib/hermes/sessions';
import type { GatewayConfig } from '../lib/hermes/types';
import { formatRelativeTime, useI18n } from '../lib/i18n';
import { useKeyboardInset } from '../lib/useKeyboardInset';
import { theme } from '../theme';

type FilterMode = 'all' | 'active' | 'pinned' | 'archived';

export function SessionsPane({
  gateway,
  rpc,
  onOpenSession,
}: {
  gateway?: GatewayConfig;
  rpc: () => Promise<RpcLike>;
  onOpenSession: (sessionId: string) => void;
}) {
  const { tx, lang } = useI18n();
  const insets = useSafeAreaInsets();
  const { keyboardHeight } = useKeyboardInset();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [menuTarget, setMenuTarget] = useState<SessionItem | null>(null);
  const [menuMode, setMenuMode] = useState<'actions' | 'rename' | 'workspace' | 'confirmDelete'>('actions');
  const [renameText, setRenameText] = useState('');
  const [projectFolders, setProjectFolders] = useState<ProjectRow[]>([]);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const profile = gateway?.profile;

  const filters: { id: FilterMode; label: string }[] = [
    { id: 'all', label: tx('Semua', 'All') },
    { id: 'active', label: tx('Aktif', 'Active') },
    { id: 'pinned', label: tx('Disematkan', 'Pinned') },
    { id: 'archived', label: tx('Arsip', 'Archived') },
  ];

  const fetchSessions = useCallback(async (cursor?: string | null) => {
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const connection = await rpc();
      const result = await listAllSessions(connection, {
        profile,
        query: query.trim() || undefined,
        cursor: cursor || undefined,
        limit: 50,
      });
      setNextCursor(result.nextCursor);
      if (cursor) {
        setSessions((prev) => {
          const seen = new Map(prev.map((s) => [s.sessionId, s]));
          for (const item of result.sessions) seen.set(item.sessionId, item);
          return [...seen.values()];
        });
      } else {
        setSessions(result.sessions);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [profile, query, rpc]);

  useEffect(() => {
    const delay = query.trim() ? 220 : 0;
    const timer = setTimeout(() => { fetchSessions(null).catch(() => {}); }, delay);
    return () => clearTimeout(timer);
  }, [fetchSessions, query]);

  const visibleSessions = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (filter === 'all' && s.archived) return false;
      if (filter === 'active' && (!(s.running || s.live) || s.archived)) return false;
      if (filter === 'pinned' && (!s.pinned || s.archived)) return false;
      if (filter === 'archived' && !s.archived) return false;
      if (!needle) return true;
      return [s.title, s.preview, s.lastReply, s.cwd, s.model, s.gitBranch]
        .some((f) => (f || '').toLowerCase().includes(needle));
    });
  }, [sessions, filter, query]);

  const handleNewSession = async () => {
    setCreating(true);
    setError('');
    try {
      const connection = await rpc();
      const created = await createGeneralSession(connection, { title: tx('Sesi baru', 'New session'), profile });
      onOpenSession(created.sessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const openMenu = (item: SessionItem) => {
    setMenuTarget(item);
    setMenuMode('actions');
    setRenameText(item.title);
    setActionError('');
    rpc()
      .then((conn) => loadProjects(conn, profile))
      .then((res) => setProjectFolders(res.projects.filter((p) => !p.archived && p.primaryPath)))
      .catch(() => {});
  };

  const closeMenu = () => {
    if (actionBusy) return;
    setMenuTarget(null);
    setActionError('');
  };

  const runRename = async () => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    try {
      const conn = await rpc();
      const nextTitle = renameText.trim();
      await renameSession(conn, { sessionId: menuTarget.sessionId, title: nextTitle, profile });
      setSessions((prev) => prev.map((s) => (s.sessionId === menuTarget.sessionId ? { ...s, title: nextTitle } : s)));
      setNotice(tx('Judul sesi diperbarui.', 'Session renamed.'));
      setMenuTarget(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const runPin = async () => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    const nextPinned = !menuTarget.pinned;
    try {
      const conn = await rpc();
      await togglePinSession(conn, { sessionId: menuTarget.sessionId, pinned: nextPinned, profile });
      setSessions((prev) => prev.map((s) => (s.sessionId === menuTarget.sessionId ? { ...s, pinned: nextPinned } : s)));
      setNotice(nextPinned ? tx('Sesi disematkan.', 'Session pinned.') : tx('Semat dilepas.', 'Session unpinned.'));
      setMenuTarget(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const runArchive = async () => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    const nextArchived = !menuTarget.archived;
    try {
      const conn = await rpc();
      await archiveSession(conn, { sessionId: menuTarget.sessionId, archived: nextArchived, profile });
      setSessions((prev) => prev.map((s) => (s.sessionId === menuTarget.sessionId ? { ...s, archived: nextArchived } : s)));
      setNotice(nextArchived ? tx('Sesi diarsipkan.', 'Session archived.') : tx('Sesi dipulihkan dari arsip.', 'Session restored.'));
      setMenuTarget(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const runBranch = async () => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    try {
      const conn = await rpc();
      const { branchedSessionId } = await branchSession(conn, {
        sessionId: menuTarget.sessionId,
        title: `${menuTarget.title} (${tx('cabang', 'branch')})`,
        profile,
      });
      setMenuTarget(null);
      onOpenSession(branchedSessionId);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const runMoveWorkspace = async (cwd: string) => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    try {
      const conn = await rpc();
      await moveSessionWorkspace(conn, { sessionId: menuTarget.sessionId, cwd, profile });
      setSessions((prev) => prev.map((s) => (s.sessionId === menuTarget.sessionId ? { ...s, cwd, workspace: cwd } : s)));
      setNotice(tx(`Workspace dipindahkan ke ${baseName(cwd)}.`, `Workspace moved to ${baseName(cwd)}.`));
      setMenuTarget(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const runDelete = async () => {
    if (!menuTarget) return;
    setActionBusy(true);
    setActionError('');
    try {
      const conn = await rpc();
      await deleteSession(conn, { sessionId: menuTarget.sessionId, profile });
      setSessions((prev) => prev.filter((s) => s.sessionId !== menuTarget.sessionId));
      setNotice(tx('Sesi dihapus.', 'Session deleted.'));
      setMenuTarget(null);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={styles.toolbar}>
        <Text style={styles.heading} accessibilityRole="header">{tx('Sesi', 'Sessions')}</Text>
        <Pressable
          onPress={handleNewSession}
          disabled={creating}
          accessibilityRole="button"
          accessibilityLabel={tx('Buat sesi baru', 'Create new session')}
          style={({ pressed }) => [styles.primaryButton, creating && styles.disabled, pressed && { opacity: 0.8 }]}
        >
          {creating ? <ActivityIndicator size="small" color={theme.bg} /> : (
            <>
              <Ionicons name="add" size={16} color={theme.bg} />
              <Text style={styles.primaryText}>{tx('Sesi baru', 'New session')}</Text>
            </>
          )}
        </Pressable>
      </View>

      <View style={styles.searchRow}>
        <Ionicons name="search" size={15} color={theme.dim} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={tx('Cari judul, isi, atau folder…', 'Search title, content, or folder…')}
          placeholderTextColor={theme.dim}
          style={styles.searchInput}
          accessibilityLabel={tx('Cari sesi', 'Search sessions')}
          returnKeyType="search"
          autoCorrect={false}
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel={tx('Hapus pencarian', 'Clear search')} hitSlop={8}>
            <Ionicons name="close-circle" size={16} color={theme.dim} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.filterRow}>
        {filters.map((f) => {
          const active = filter === f.id;
          return (
            <Pressable
              key={f.id}
              onPress={() => setFilter(f.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[styles.filterChip, active && styles.filterChipActive]}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>{f.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {error ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => fetchSessions(null)} accessibilityRole="button">
            <Text style={styles.retry}>{tx('Muat ulang', 'Reload')}</Text>
          </Pressable>
        </View>
      ) : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}

      {loading && sessions.length === 0 ? (
        <ActivityIndicator color={theme.accent} style={{ marginTop: 28 }} />
      ) : (
        <FlatList
          data={visibleSessions}
          keyExtractor={(item) => item.sessionId}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => fetchSessions(null)} tintColor={theme.accent} />}
          renderItem={({ item }) => (
            <View style={styles.row}>
              <Pressable
                onPress={() => onOpenSession(item.sessionId)}
                accessibilityRole="button"
                accessibilityLabel={tx(`Buka sesi ${item.title}`, `Open session ${item.title}`)}
                style={({ pressed }) => [styles.rowMain, pressed && { opacity: 0.75 }]}
              >
                <View style={styles.rowIcon}>
                  {item.running || item.live ? (
                    <View style={styles.liveDot} />
                  ) : (
                    <Ionicons
                      name={item.pinned ? 'pin' : item.archived ? 'archive-outline' : 'chatbubble-ellipses-outline'}
                      size={15}
                      color={item.pinned ? theme.accent : theme.muted}
                    />
                  )}
                </View>
                <View style={styles.rowBody}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.rowPreview} numberOfLines={1}>
                    {item.lastReply || item.preview || (item.cwd ? baseName(item.cwd) : tx('Belum ada pesan', 'No messages yet'))}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {[
                      item.cwd ? baseName(item.cwd) : null,
                      item.gitBranch ? item.gitBranch : null,
                      item.messageCount ? `${item.messageCount} ${tx('pesan', 'msgs')}` : null,
                      formatRelativeTime(item.lastActiveAt, lang),
                    ].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                onPress={() => openMenu(item)}
                accessibilityRole="button"
                accessibilityLabel={tx(`Aksi sesi ${item.title}`, `Actions for ${item.title}`)}
                hitSlop={8}
                style={styles.moreButton}
              >
                <Ionicons name="ellipsis-horizontal" size={16} color={theme.muted} />
              </Pressable>
            </View>
          )}
          ListEmptyComponent={(
            <View style={styles.emptyBlock}>
              <Text style={styles.emptyTitle}>
                {query
                  ? tx('Sesi tidak ditemukan', 'No matching sessions')
                  : filter === 'archived'
                    ? tx('Belum ada sesi di arsip', 'No archived sessions')
                    : tx('Belum ada sesi', 'No sessions yet')}
              </Text>
              {!query && filter !== 'archived' ? (
                <Pressable onPress={handleNewSession} accessibilityRole="button">
                  <Text style={styles.retry}>{tx('Mulai sesi baru', 'Start new session')}</Text>
                </Pressable>
              ) : null}
            </View>
          )}
          ListFooterComponent={nextCursor ? (
            <Pressable
              onPress={() => fetchSessions(nextCursor)}
              disabled={loadingMore}
              style={styles.loadMore}
              accessibilityRole="button"
              accessibilityLabel={tx('Muat lebih banyak sesi', 'Load more sessions')}
            >
              {loadingMore
                ? <ActivityIndicator size="small" color={theme.accent} />
                : <Text style={styles.loadMoreText}>{tx('Muat lebih banyak', 'Load more')}</Text>}
            </Pressable>
          ) : undefined}
        />
      )}

      <Modal visible={Boolean(menuTarget)} transparent animationType="fade" onRequestClose={closeMenu}>
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeMenu} />
          <View style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 8), marginBottom: keyboardHeight }]}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle} numberOfLines={1}>{menuTarget?.title || tx('Aksi sesi', 'Session actions')}</Text>
              <Pressable onPress={closeMenu} accessibilityRole="button" accessibilityLabel={tx('Tutup', 'Close')} hitSlop={8}>
                <Ionicons name="close" size={20} color={theme.muted} />
              </Pressable>
            </View>

            {actionError ? <Text style={styles.sheetError}>{actionError}</Text> : null}

            {menuMode === 'actions' && menuTarget ? (
              <View style={styles.actionList}>
                <Pressable onPress={() => setMenuMode('rename')} style={styles.actionRow}>
                  <Ionicons name="create-outline" size={18} color={theme.text} />
                  <Text style={styles.actionText}>{tx('Ubah judul', 'Rename')}</Text>
                </Pressable>
                <Pressable onPress={runPin} disabled={actionBusy} style={styles.actionRow}>
                  <Ionicons name={menuTarget.pinned ? 'pin' : 'pin-outline'} size={18} color={theme.text} />
                  <Text style={styles.actionText}>
                    {menuTarget.pinned ? tx('Lepas sematan', 'Unpin session') : tx('Sematkan sesi', 'Pin session')}
                  </Text>
                </Pressable>
                <Pressable onPress={() => setMenuMode('workspace')} style={styles.actionRow}>
                  <Ionicons name="folder-outline" size={18} color={theme.text} />
                  <Text style={styles.actionText}>{tx('Pindahkan ke proyek / folder', 'Move to project / folder')}</Text>
                </Pressable>
                <Pressable onPress={runBranch} disabled={actionBusy} style={styles.actionRow}>
                  <Ionicons name="git-branch-outline" size={18} color={theme.text} />
                  <Text style={styles.actionText}>{tx('Cabangkan sesi', 'Branch session')}</Text>
                </Pressable>
                <Pressable onPress={runArchive} disabled={actionBusy} style={styles.actionRow}>
                  <Ionicons name="archive-outline" size={18} color={theme.text} />
                  <Text style={styles.actionText}>
                    {menuTarget.archived ? tx('Pulihkan dari arsip', 'Restore from archive') : tx('Arsipkan', 'Archive')}
                  </Text>
                </Pressable>
                <Pressable onPress={() => setMenuMode('confirmDelete')} style={styles.actionRow}>
                  <Ionicons name="trash-outline" size={18} color={theme.danger} />
                  <Text style={[styles.actionText, { color: theme.danger }]}>{tx('Hapus sesi', 'Delete session')}</Text>
                </Pressable>
              </View>
            ) : null}

            {menuMode === 'rename' ? (
              <View style={styles.subPane}>
                <TextInput
                  value={renameText}
                  onChangeText={setRenameText}
                  placeholder={tx('Judul sesi baru', 'New session title')}
                  placeholderTextColor={theme.dim}
                  style={styles.sheetInput}
                  autoFocus
                />
                <View style={styles.sheetActions}>
                  <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                    <Text style={styles.secondaryText}>{tx('Kembali', 'Back')}</Text>
                  </Pressable>
                  <Pressable
                    onPress={runRename}
                    disabled={actionBusy || !renameText.trim()}
                    style={[styles.primaryButton, (actionBusy || !renameText.trim()) && styles.disabled]}
                  >
                    <Text style={styles.primaryText}>{actionBusy ? tx('Menyimpan…', 'Saving…') : tx('Simpan', 'Save')}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {menuMode === 'workspace' ? (
              <View style={styles.subPane}>
                {projectFolders.map((proj) => (
                  <Pressable
                    key={proj.id}
                    onPress={() => { if (proj.primaryPath) runMoveWorkspace(proj.primaryPath).catch(() => {}); }}
                    disabled={actionBusy}
                    style={styles.folderOption}
                  >
                    <Ionicons name="folder-open-outline" size={16} color={theme.accent} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.folderName} numberOfLines={1}>{proj.name}</Text>
                      <Text style={styles.folderPath} numberOfLines={1} ellipsizeMode="head">{proj.primaryPath}</Text>
                    </View>
                  </Pressable>
                ))}
                {gateway ? (
                  <Pressable onPress={() => setFolderPickerOpen(true)} style={styles.folderOption}>
                    <Ionicons name="laptop-outline" size={16} color={theme.muted} />
                    <Text style={styles.folderName}>{tx('Pilih folder di komputer…', 'Choose folder on computer…')}</Text>
                  </Pressable>
                ) : null}
                <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                  <Text style={styles.secondaryText}>{tx('Kembali', 'Back')}</Text>
                </Pressable>
              </View>
            ) : null}

            {menuMode === 'confirmDelete' ? (
              <View style={styles.subPane}>
                <Text style={styles.confirmCopy}>{tx('Hapus sesi ini secara permanen?', 'Permanently delete this session?')}</Text>
                <View style={styles.sheetActions}>
                  <Pressable onPress={() => setMenuMode('actions')} style={styles.secondaryBtn}>
                    <Text style={styles.secondaryText}>{tx('Batal', 'Cancel')}</Text>
                  </Pressable>
                  <Pressable onPress={runDelete} disabled={actionBusy} style={styles.dangerBtn}>
                    <Text style={styles.dangerText}>{actionBusy ? tx('Menghapus…', 'Deleting…') : tx('Ya, hapus', 'Yes, delete')}</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>

      <HostFolderPicker
        visible={folderPickerOpen}
        gateway={gateway}
        title={tx('Pilih folder workspace', 'Choose workspace folder')}
        onClose={() => setFolderPickerOpen(false)}
        onSelect={(picked) => {
          setFolderPickerOpen(false);
          runMoveWorkspace(picked).catch(() => {});
        }}
      />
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
  primaryButton: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: theme.accent, borderRadius: theme.radiusSmall,
    paddingHorizontal: 12, minHeight: 36, justifyContent: 'center',
  },
  disabled: { opacity: 0.45 },
  primaryText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 8,
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, paddingHorizontal: 10, minHeight: 38,
  },
  searchInput: { flex: 1, color: theme.text, fontSize: 13, paddingVertical: 8 },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, marginBottom: 8 },
  filterChip: {
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  filterChipActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  filterText: { color: theme.muted, fontSize: 12, fontWeight: '500' },
  filterTextActive: { color: theme.accent, fontWeight: '600' },
  list: { paddingHorizontal: 12, paddingBottom: 24 },
  row: {
    flexDirection: 'row', alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.border,
  },
  rowMain: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 11, paddingHorizontal: 6, minHeight: 60,
  },
  rowIcon: {
    width: 30, height: 30, borderRadius: 8, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.ok },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { color: theme.text, fontSize: 13, fontWeight: '600' },
  rowPreview: { color: theme.muted, fontSize: 12, marginTop: 2 },
  rowMeta: { color: theme.dim, fontSize: 11, marginTop: 2 },
  moreButton: { width: 34, height: 40, alignItems: 'center', justifyContent: 'center' },
  errorBox: { marginHorizontal: 16, marginBottom: 8, padding: 10, borderWidth: 1, borderColor: theme.danger, borderRadius: theme.radiusSmall },
  errorText: { color: theme.danger, fontSize: 12 },
  retry: { color: theme.accent, fontSize: 12, fontWeight: '600', marginTop: 6 },
  notice: { color: theme.muted, fontSize: 11, marginHorizontal: 16, marginBottom: 8 },
  emptyBlock: { alignItems: 'center', paddingVertical: 32, gap: 6 },
  emptyTitle: { color: theme.muted, fontSize: 13 },
  loadMore: {
    alignSelf: 'center', marginTop: 14, paddingHorizontal: 16, paddingVertical: 8,
    borderRadius: theme.radiusSmall, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  loadMoreText: { color: theme.text, fontSize: 12, fontWeight: '600' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: theme.panel, borderTopLeftRadius: 16, borderTopRightRadius: 16,
    borderTopWidth: 1, borderColor: theme.border, padding: 16, gap: 10,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  sheetTitle: { color: theme.text, fontSize: 15, fontWeight: '600', flex: 1 },
  sheetError: { color: theme.danger, fontSize: 12 },
  actionList: { gap: 2 },
  actionRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingVertical: 12, paddingHorizontal: 6, borderRadius: theme.radiusSmall,
  },
  actionText: { color: theme.text, fontSize: 14, fontWeight: '500' },
  subPane: { gap: 10, paddingTop: 4 },
  sheetInput: {
    borderWidth: 1, borderColor: theme.border, borderRadius: theme.radiusSmall,
    backgroundColor: theme.surface, color: theme.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14,
  },
  sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  secondaryBtn: {
    paddingHorizontal: 14, minHeight: 36, borderRadius: theme.radiusSmall,
    borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
    alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start',
  },
  secondaryText: { color: theme.text, fontSize: 13, fontWeight: '500' },
  folderOption: {
    flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10,
    borderRadius: theme.radiusSmall, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  folderName: { color: theme.text, fontSize: 13, fontWeight: '600' },
  folderPath: { color: theme.dim, fontSize: 11, marginTop: 2 },
  confirmCopy: { color: theme.text, fontSize: 13, lineHeight: 19 },
  dangerBtn: {
    paddingHorizontal: 14, minHeight: 36, borderRadius: theme.radiusSmall,
    backgroundColor: theme.danger, alignItems: 'center', justifyContent: 'center',
  },
  dangerText: { color: theme.bg, fontSize: 13, fontWeight: '700' },
});
