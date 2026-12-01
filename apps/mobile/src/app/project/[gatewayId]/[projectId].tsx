import { Ionicons } from '@expo/vector-icons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useGateways } from '../../../lib/hermes/context';
import { createSessionInProject } from '../../../lib/hermes/projects';
import { formatRelativeTime, useI18n } from '../../../lib/i18n';
import { theme } from '../../../theme';

type SessionRow = {
  session_id?: string;
  id?: string;
  title?: string;
  preview?: string;
  model?: string;
  message_count?: number;
  last_active_at?: number;
  last_active?: number;
  running?: boolean;
};

export default function ProjectScreen() {
  const { tx, lang } = useI18n();
  const { gatewayId, projectId } = useLocalSearchParams<{ gatewayId: string; projectId: string }>();
  const { connect, getConnection, gateways } = useGateways();
  const gatewayProfile = gateways.find((g) => g.id === gatewayId)?.profile;
  const [project, setProject] = useState<any>(null);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!gatewayId || !projectId) return;
    setLoading(true);
    setError('');
    try {
      const rpc = getConnection(gatewayId) || await connect(gatewayId);
      const profileParam = gatewayProfile ? { profile: gatewayProfile } : {};
      const result = await rpc.request('projects.get', { id: projectId, ...profileParam });
      const info = result?.project;
      setProject(info || null);
      const paths: string[] = [info?.primary_path, ...(info?.folders || []).map((f: any) => f.path)]
        .filter(Boolean);
      const seen = new Map<string, SessionRow>();
      for (const workspace of paths) {
        const listed = await rpc.request('session.list', {
          scope: 'stored', workspace, limit: 100, picker: true, ...profileParam,
        }) as any;
        for (const row of listed?.sessions || []) {
          const id = row.session_id || row.id;
          if (id) seen.set(id, row);
        }
      }
      const rows = [...seen.values()].sort(
        (a, b) => (b.last_active_at || b.last_active || 0) - (a.last_active_at || a.last_active || 0),
      );
      setSessions(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [gatewayId, projectId, gatewayProfile, connect, getConnection]);

  useEffect(() => {
    const timer = setTimeout(() => { load().catch(() => {}); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const create = async () => {
    if (!gatewayId || !project?.primary_path) return;
    setCreating(true);
    try {
      const rpc = getConnection(gatewayId) || await connect(gatewayId);
      const created = await createSessionInProject(rpc, {
        cwd: project.primary_path,
        title: tx('Sesi baru', 'New session'),
        profile: gatewayProfile,
      });
      router.push(`/session/${gatewayId}/${encodeURIComponent(created.sessionId)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen} edges={['left', 'right']}>
      <Stack.Screen options={{ title: project?.name || tx('Proyek', 'Project') }} />
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>{project?.name || tx('Proyek', 'Project')}</Text>
          <Text style={styles.path} numberOfLines={1}>{project?.primary_path || ''}</Text>
        </View>
        <Pressable
          onPress={create}
          disabled={creating || !project?.primary_path}
          style={styles.newButton}
          accessibilityLabel={tx('Sesi baru di proyek ini', 'New session in this project')}
        >
          {creating ? <ActivityIndicator color="#fff" size="small" /> : <Ionicons name="add" size={20} color="#fff" />}
        </Pressable>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <FlatList
        data={sessions}
        keyExtractor={(item) => String(item.session_id || item.id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.accent} />}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <Text style={styles.section}>
            {tx(`${sessions.length} sesi di proyek ini`, `${sessions.length} sessions in this project`)}
          </Text>
        }
        ListEmptyComponent={loading
          ? <ActivityIndicator color={theme.accent} style={{ marginTop: 24 }} />
          : <Text style={styles.empty}>{tx('Belum ada sesi di proyek ini.', 'No sessions in this project yet.')}</Text>}
        renderItem={({ item }) => {
          const id = String(item.session_id || item.id);
          const ts = item.last_active_at || item.last_active || 0;
          return (
            <Pressable
              onPress={() => router.push(`/session/${gatewayId}/${encodeURIComponent(id)}`)}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surfaceHover }]}
            >
              <Ionicons name="chatbubble-ellipses-outline" size={16} color={theme.muted} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {item.title || item.preview || tx('Tanpa judul', 'Untitled')}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {item.model || tx('model default', 'default model')} · {item.message_count || 0} {tx('pesan', 'msgs')}
                  {ts ? ` · ${formatRelativeTime(ts, lang)}` : ''}
                </Text>
              </View>
              {item.running ? <View style={styles.liveDot} /> : null}
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.border },
  title: { color: theme.text, fontSize: 17, fontWeight: '600' },
  path: { color: theme.dim, fontSize: 11, marginTop: 3 },
  newButton: { width: 34, height: 34, borderRadius: 8, backgroundColor: theme.accent, alignItems: 'center', justifyContent: 'center' },
  error: { color: theme.danger, fontSize: 12, paddingHorizontal: 16, paddingTop: 8 },
  list: { paddingHorizontal: 12, paddingBottom: 30 },
  section: { color: theme.muted, fontSize: 12, fontWeight: '600', paddingVertical: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.border },
  rowTitle: { color: theme.text, fontSize: 13, fontWeight: '500' },
  rowMeta: { color: theme.dim, fontSize: 10, marginTop: 3 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.ok },
  empty: { color: theme.dim, fontSize: 12, textAlign: 'center', marginTop: 24 },
});
