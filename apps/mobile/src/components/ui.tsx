import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';

export function Card({ children, style }: { children: React.ReactNode; style?: any }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Button({
  label, onPress, tone = 'accent', loading, disabled, compact,
}: {
  label: string;
  onPress: () => void;
  tone?: 'accent' | 'ghost' | 'danger';
  loading?: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  const background = tone === 'accent' ? theme.accent : tone === 'danger' ? theme.danger : 'transparent';
  const color = tone === 'accent' ? theme.bg : tone === 'danger' ? '#1A0B0B' : theme.accent;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.button, compact && styles.buttonCompact,
        { backgroundColor: background, borderColor: tone === 'ghost' ? theme.border : background },
        pressed && { opacity: 0.72 },
        (disabled || loading) && { opacity: 0.5 },
      ]}
    >
      {loading ? <ActivityIndicator color={color} size="small" /> : <Text style={[styles.buttonText, { color }]}>{label}</Text>}
    </Pressable>
  );
}

export function Pill({ text, tone = 'muted' }: { text: string; tone?: 'muted' | 'accent' | 'ok' | 'danger' | 'warn' }) {
  const color = tone === 'accent' ? theme.accent : tone === 'ok' ? theme.ok
    : tone === 'warn' ? theme.warn : tone === 'danger' ? theme.danger : theme.muted;
  return <View style={[styles.pill, { borderColor: color }]}><Text style={[styles.pillText, { color }]}>{text}</Text></View>;
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <Text style={styles.section}>{children}</Text>;
}

export function Empty({ text }: { text: string }) {
  return <Text style={styles.empty}>{text}</Text>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, borderRadius: theme.radius, padding: 14, marginBottom: 10 },
  button: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  buttonCompact: { paddingVertical: 7, paddingHorizontal: 11, minHeight: 32 },
  buttonText: { fontWeight: '600', fontSize: 14 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  pillText: { fontSize: 11, fontWeight: '600' },
  section: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 20, marginBottom: 8 },
  empty: { color: theme.muted, textAlign: 'center', paddingVertical: 28, fontSize: 14 },
});
