import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useI18n } from '../lib/i18nContext';
import { transcriptColors as colors, transcriptFonts } from './transcript/theme';

export type HermesThinkingIndicatorProps = {
  phaseLabel: string;
  detailText?: string;
  reasoningText?: string;
  startedAt?: number;
};

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: transcriptFonts.mono });

function formatElapsed(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function HermesThinkingIndicator({
  phaseLabel,
  detailText,
  reasoningText,
  startedAt,
}: HermesThinkingIndicatorProps) {
  const { tx } = useI18n();
  const [pulse] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(false);
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const [now, setNow] = useState(() => startedAt ?? 0);
  const elapsed = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (alive) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (enabled) => {
      setReduceMotion(Boolean(enabled));
    });
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      pulse.setValue(1);
      return;
    }
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 3,
        duration: 1350,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [pulse, reduceMotion]);

  useEffect(() => {
    if (!startedAt) return;
    const kick = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(timer);
    };
  }, [startedAt]);

  const dotStyles = useMemo(
    () => [
      {
        opacity: pulse.interpolate({
          inputRange: [0, 0.5, 1.2, 3],
          outputRange: [0.35, 1, 0.35, 0.35],
        }),
        transform: [
          {
            translateY: pulse.interpolate({
              inputRange: [0, 0.5, 1.2, 3],
              outputRange: [0, -3, 0, 0],
            }),
          },
        ],
      },
      {
        opacity: pulse.interpolate({
          inputRange: [0, 0.8, 1.5, 2.2, 3],
          outputRange: [0.35, 0.35, 1, 0.35, 0.35],
        }),
        transform: [
          {
            translateY: pulse.interpolate({
              inputRange: [0, 0.8, 1.5, 2.2, 3],
              outputRange: [0, 0, -3, 0, 0],
            }),
          },
        ],
      },
      {
        opacity: pulse.interpolate({
          inputRange: [0, 1.8, 2.5, 3],
          outputRange: [0.35, 0.35, 1, 0.35],
        }),
        transform: [
          {
            translateY: pulse.interpolate({
              inputRange: [0, 1.8, 2.5, 3],
              outputRange: [0, 0, -3, 0],
            }),
          },
        ],
      },
    ],
    [pulse],
  );

  const trimmedReasoning = reasoningText?.trim() || '';
  const trimmedDetail = detailText?.trim() || '';

  return (
    <View
      style={styles.card}
      testID="hermes-thinking-indicator"
      accessibilityLiveRegion="polite"
      accessibilityLabel={`Hermes: ${phaseLabel}`}
    >
      <View style={styles.headerRow}>
        <Text style={styles.role}>HERMES</Text>
        <View style={styles.dotsRow} accessibilityElementsHidden importantForAccessibility="no">
          {dotStyles.map((animStyle, idx) => (
            <Animated.View key={idx} style={[styles.dot, animStyle]} />
          ))}
        </View>
        <Text style={styles.phase} numberOfLines={1}>
          {phaseLabel}
        </Text>
        <Text style={styles.timer}>{formatElapsed(elapsed)}</Text>
      </View>

      {trimmedDetail ? (
        <Text style={styles.detail} numberOfLines={1}>
          {trimmedDetail}
        </Text>
      ) : null}

      {trimmedReasoning ? (
        <View style={styles.reasoningWrap}>
          <Pressable
            onPress={() => setReasoningExpanded((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: reasoningExpanded }}
            hitSlop={6}
            style={styles.reasoningToggle}
          >
            <Text style={styles.reasoningToggleText}>
              {reasoningExpanded
                ? tx('Sembunyikan penalaran ▴', 'Hide reasoning ▴')
                : tx('Lihat penalaran ▾', 'View reasoning ▾')}
            </Text>
          </Pressable>
          {reasoningExpanded ? (
            <ScrollView style={styles.reasoningBox} nestedScrollEnabled testID="hermes-thinking-reasoning">
              <Text style={styles.reasoningText} selectable>
                {trimmedReasoning}
              </Text>
            </ScrollView>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: 'stretch',
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderLeftWidth: 3,
    borderLeftColor: colors.accent,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  role: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 3,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.link,
  },
  phase: {
    flex: 1,
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  timer: {
    color: colors.textMuted,
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  detail: {
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  reasoningWrap: {
    gap: 6,
  },
  reasoningToggle: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  reasoningToggleText: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '700',
  },
  reasoningBox: {
    maxHeight: 160,
    backgroundColor: colors.codeBg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  reasoningText: {
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
});
