import { StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../lib/i18n';
import { theme } from '../theme';

export function HermesBanner({
  title, subtitle, host, detail, status, tone = 'muted',
}: {
  title?: string;
  subtitle?: string;
  host?: string;
  detail?: string;
  status?: string;
  tone?: 'muted' | 'accent' | 'ok' | 'danger' | 'warn';
}) {
  const statusColor = tone === 'accent' ? theme.accent : tone === 'ok' ? theme.ok
    : tone === 'danger' ? theme.danger : tone === 'warn' ? theme.warn : theme.muted;
  return (
    <View style={styles.banner}>
      <View style={styles.bannerTop}>
        <Text style={styles.title} numberOfLines={1}>{title ?? host ?? ''}</Text>
        {status ? <Text style={[styles.status, { color: statusColor }]}>{status}</Text> : null}
      </View>
      {subtitle || detail ? <Text style={styles.subtitle} numberOfLines={1}>{subtitle ?? detail}</Text> : null}
    </View>
  );
}

export function HermesStatusBar({ cells }: { cells: { label: string; value?: string }[] }) {
  const visible = cells.filter((cell) => cell.value);
  if (visible.length === 0) return null;
  return (
    <View style={styles.statusBar}>
      {visible.map((cell) => (
        <Text key={cell.label} style={styles.statusCell} numberOfLines={1}>
          <Text style={styles.statusLabel}>{cell.label} </Text>
          <Text style={styles.statusValue}>{cell.value}</Text>
        </Text>
      ))}
    </View>
  );
}

export function RoleLine({ role }: { role: 'user' | 'assistant' | 'tool' | 'system' }) {
  const { tx } = useI18n();
  const label = role === 'user'
    ? tx('Kamu', 'You')
    : role === 'assistant'
      ? 'Hermes'
      : role === 'tool'
        ? tx('Alat', 'Tool')
        : tx('Sistem', 'System');
  return <Text style={styles.role}>{label}</Text>;
}

export function HermesDivider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  banner: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
    backgroundColor: theme.panel,
  },
  bannerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { color: theme.text, fontSize: 16, fontWeight: '600', flex: 1 },
  status: { fontSize: 11, fontWeight: '600' },
  subtitle: { color: theme.muted, fontSize: 12, marginTop: 3 },
  statusBar: {
    flexDirection: 'row', flexWrap: 'wrap', gap: 4,
    paddingHorizontal: 16, paddingVertical: 8,
    borderBottomWidth: 1, borderBottomColor: theme.border,
    backgroundColor: theme.panel,
  },
  statusCell: { fontSize: 11, marginRight: 14 },
  statusLabel: { color: theme.dim },
  statusValue: { color: theme.muted, fontWeight: '600' },
  role: { fontSize: 11, fontWeight: '600', color: theme.muted, marginBottom: 6 },
  divider: { height: 1, backgroundColor: theme.border, marginVertical: 12 },
});
