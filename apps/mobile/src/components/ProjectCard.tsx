import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ProjectNode } from '../lib/hermes/projects';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

export function ProjectCard({
  project, active, selected, onPress, dense,
}: {
  project: ProjectNode;
  /** The profile's active project on the host. */
  active?: boolean;
  selected?: boolean;
  onPress: () => void;
  dense?: boolean;
}) {
  const { tx } = useI18n();
  const title = project.isHome ? tx('Tanpa proyek', 'No project') : project.name;
  const folderPath = project.path || project.repos.find((repo) => repo.path)?.path || '';
  const repoCount = project.repos.length;
  const tag = project.isHome ? tx('lain', 'other') : project.isAuto ? tx('otomatis', 'auto') : null;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={tx(`Buka proyek ${title}`, `Open project ${title}`)}
      accessibilityHint={folderPath ? `Folder ${folderPath}` : undefined}
      accessibilityState={{ selected: Boolean(selected) }}
      hitSlop={6}
      style={({ pressed }) => [
        styles.row,
        dense && styles.rowDense,
        (selected || active) && styles.rowActive,
        pressed && styles.rowPressed,
      ]}
    >
      <View style={[styles.glyph, project.isHome && styles.glyphMuted]}>
        <Ionicons
          name={project.isHome ? 'albums-outline' : project.isAuto ? 'git-branch-outline' : 'folder-outline'}
          size={18}
          color={project.isHome ? theme.dim : theme.accent}
        />
      </View>

      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text style={[styles.title, project.isHome && styles.titleMuted]} numberOfLines={1}>{title}</Text>
          {tag ? <Text style={styles.tag}>{tag}</Text> : null}
          {active ? <Text style={styles.activeTag}>{tx('aktif', 'active')}</Text> : null}
        </View>
        {folderPath ? (
          <Text style={styles.path} numberOfLines={1} ellipsizeMode="head">{folderPath}</Text>
        ) : (
          <Text style={styles.path} numberOfLines={1}>{tx('Tidak terikat folder', 'No linked folder')}</Text>
        )}
        <Text style={styles.meta}>
          {`${project.sessionCount} ${tx('sesi', project.sessionCount === 1 ? 'session' : 'sessions')}`}
          {repoCount > 1 ? ` · ${repoCount} ${tx('folder', 'folders')}` : ''}
        </Text>
      </View>

      <Ionicons name="chevron-forward" size={16} color={theme.dim} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 64,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: theme.radius,
  },
  rowDense: { paddingVertical: 10, minHeight: 56 },
  rowActive: { borderColor: theme.accentDim, backgroundColor: theme.accentSoft },
  rowPressed: { opacity: 0.78 },
  glyph: {
    width: 34,
    height: 34,
    borderRadius: theme.radiusSmall,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.surfaceAlt,
  },
  glyphMuted: { backgroundColor: theme.panel },
  body: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { color: theme.text, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  titleMuted: { color: theme.muted },
  tag: {
    color: theme.dim,
    fontSize: 10,
    fontWeight: '600',
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  activeTag: { color: theme.accent, fontSize: 10, fontWeight: '700' },
  path: { color: theme.dim, fontSize: 11, marginTop: 2 },
  meta: { color: theme.muted, fontSize: 11, marginTop: 2 },
});
