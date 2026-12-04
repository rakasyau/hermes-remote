import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useI18n } from '../lib/i18nContext';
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
  const unavailable = Boolean(disabled || loading);
  const background = tone === 'accent' ? theme.accent : tone === 'danger' ? theme.danger : 'transparent';
  const color = unavailable ? theme.dim : tone === 'ghost' ? theme.accentText : theme.bg;
  return (
    <Pressable
      onPress={onPress}
      disabled={unavailable}
      hitSlop={compact ? 6 : undefined}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: unavailable, busy: Boolean(loading) }}
      style={({ pressed }) => [
        styles.button, compact && styles.buttonCompact,
        { backgroundColor: background, borderColor: tone === 'ghost' ? theme.borderStrong : background },
        pressed && styles.buttonPressed,
        unavailable && styles.buttonUnavailable,
      ]}
    >
      {loading ? <ActivityIndicator color={color} size="small" /> : <Text style={[styles.buttonText, { color }]}>{label}</Text>}
    </Pressable>
  );
}

const pillColors = {
  muted: { color: theme.muted, backgroundColor: `${theme.muted}16`, borderColor: theme.borderStrong },
  accent: { color: theme.accentText, backgroundColor: `${theme.accent}20`, borderColor: '#3A5B91' },
  ok: { color: theme.ok, backgroundColor: `${theme.ok}1F`, borderColor: '#325640' },
  warn: { color: theme.warn, backgroundColor: `${theme.warn}1F`, borderColor: '#605032' },
  danger: { color: theme.dangerText, backgroundColor: `${theme.danger}1F`, borderColor: '#673A41' },
} as const;

export function Pill({ text, tone = 'muted' }: { text: string; tone?: 'muted' | 'accent' | 'ok' | 'danger' | 'warn' }) {
  const { color, backgroundColor, borderColor } = pillColors[tone];
  return (
    <View style={[styles.pill, { backgroundColor, borderColor }]}>
      <Text style={[styles.pillText, { color }]}>{text}</Text>
    </View>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <Text style={styles.section}>{children}</Text>;
}

export function Empty({ text }: { text: string }) {
  return <Card style={paneStyles.empty}><Text style={styles.empty}>{text}</Text></Card>;
}

export function PaneSearch({ value, onChangeText, label, placeholder, onSubmit }: {
  value: string;
  onChangeText: (value: string) => void;
  label: string;
  placeholder: string;
  onSubmit?: () => void;
}) {
  const { tx } = useI18n();
  return (
    <View style={styles.searchRow}>
      <Ionicons name="search" size={18} color={theme.dim} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        accessibilityLabel={label}
        placeholder={placeholder}
        placeholderTextColor={theme.dim}
        selectionColor={theme.accent}
        underlineColorAndroid="transparent"
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.searchInput}
      />
      {value ? (
        <Pressable
          onPress={() => onChangeText('')}
          accessibilityRole="button"
          accessibilityLabel={tx('Hapus pencarian', 'Clear search')}
          hitSlop={4}
          style={({ pressed }) => [paneStyles.iconButton, pressed && paneStyles.pressed]}
        >
          <Ionicons name="close-circle" size={18} color={theme.muted} />
        </Pressable>
      ) : null}
      {onSubmit ? <Button label={tx('Cari', 'Search')} onPress={onSubmit} /> : null}
    </View>
  );
}

export function PaneError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { tx } = useI18n();
  return (
    <Card style={styles.error}>
      <Text style={styles.errorText} accessibilityRole="alert">{message}</Text>
      {onRetry ? <Button label={tx('Muat ulang', 'Reload')} onPress={onRetry} tone="ghost" /> : null}
    </Card>
  );
}

export const paneStyles = StyleSheet.create({
  toolbar: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, gap: 8,
  },
  heading: { color: theme.text, fontSize: 20, fontWeight: '600', flexShrink: 1 },
  toolbarActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  primaryButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: theme.accent, borderRadius: theme.radiusSmall,
    paddingHorizontal: 12, paddingVertical: 6, minHeight: 48, flexShrink: 1,
  },
  primaryText: { color: theme.bg, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  iconButton: { width: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: theme.radiusSmall },
  outline: { borderWidth: 1, borderColor: theme.borderStrong, backgroundColor: theme.surface },
  pressed: { backgroundColor: theme.surfaceHover },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingVertical: 5, marginBottom: 7 },
  filterChip: {
    minHeight: 40, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 6,
    borderRadius: theme.radiusSmall, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface,
  },
  filterActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  filterText: { color: theme.muted, fontSize: 13, fontWeight: '500', flexShrink: 1 },
  filterTextActive: { color: theme.accentText, fontWeight: '600' },
  list: { paddingHorizontal: 16, paddingBottom: 24 },
  empty: { alignItems: 'center', paddingVertical: 24, gap: 8 },
  emptyTitle: { color: theme.text, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  emptyText: { color: theme.muted, fontSize: 13, textAlign: 'center' },
});

const styles = StyleSheet.create({
  card: { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1, borderRadius: theme.radius, padding: 16, marginBottom: 10 },
  button: {
    borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 16,
    alignItems: 'center', justifyContent: 'center', minHeight: 48, flexShrink: 1,
  },
  buttonCompact: { paddingVertical: 6, paddingHorizontal: 11, minHeight: 38 },
  buttonPressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  buttonUnavailable: { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
  buttonText: { fontWeight: '600', fontSize: 14, textAlign: 'center', flexShrink: 1 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'center', flexShrink: 1 },
  pillText: { fontSize: 11, fontWeight: '600' },
  section: { color: theme.muted, fontSize: 12, fontWeight: '600', marginTop: 20, marginBottom: 8 },
  empty: { color: theme.muted, textAlign: 'center', fontSize: 14 },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 12,
    paddingLeft: 12, paddingRight: 4, minHeight: 50, borderWidth: 1, borderColor: theme.borderStrong,
    borderRadius: theme.radius, backgroundColor: theme.surface,
  },
  searchInput: { flex: 1, minWidth: 0, minHeight: 48, color: theme.text, fontSize: 14, paddingVertical: 8, paddingHorizontal: 0 },
  error: { marginHorizontal: 16, backgroundColor: theme.dangerSoft, borderColor: pillColors.danger.borderColor, alignItems: 'flex-start', gap: 8 },
  errorText: { color: theme.dangerText, fontSize: 13 },
});
