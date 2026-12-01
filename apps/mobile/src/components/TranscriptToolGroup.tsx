import { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ChatMessage, ToolMeta } from '../lib/hermes/types';
import { useI18n, type Language } from '../lib/i18nContext';
import { formatDuration, TranscriptImageCard } from './TranscriptMessage';
import { sanitizeTerminalText } from './transcript/ansi';
import { resolveToolMeta, summarizeToolGroup } from './transcript/grouping';
import { transcriptColors as colors, transcriptFonts } from './transcript/theme';

export type TranscriptToolGroupProps = {
  tools: ChatMessage[];
  defaultExpanded?: boolean;
  onOpenLink?: (href: string) => void;
};

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: transcriptFonts.mono });

const STATUS_COLOR: Record<NonNullable<ToolMeta['status']>, string> = {
  running: colors.warn,
  ok: colors.ok,
  error: colors.danger,
};

const STATUS_LABEL: Record<Language, Record<NonNullable<ToolMeta['status']>, string>> = {
  id: {
    running: 'Berjalan',
    ok: 'Selesai',
    error: 'Gagal',
  },
  en: {
    running: 'Running',
    ok: 'Done',
    error: 'Failed',
  },
};

function milestoneBadgeColor(tone?: 'info' | 'ok' | 'warn' | 'error'): string {
  switch (tone) {
    case 'ok':
      return colors.ok;
    case 'warn':
      return colors.warn;
    case 'error':
      return colors.danger;
    default:
      return colors.accent;
  }
}

function ToolGroupStepRow({
  meta,
  autoExpandDetail,
}: {
  meta: ToolMeta;
  autoExpandDetail: boolean;
}) {
  const { lang, tx } = useI18n();
  const [detailOpen, setDetailOpen] = useState(autoExpandDetail);
  const status = meta.status ?? 'ok';
  const statusLabel = STATUS_LABEL[lang][status];
  const detail = meta.detail ? sanitizeTerminalText(meta.detail).trim() : '';
  const expandable = Boolean(detail) && !autoExpandDetail;

  return (
    <View style={styles.stepRow}>
      <Pressable
        onPress={expandable ? () => setDetailOpen((v) => !v) : undefined}
        disabled={!expandable}
        accessibilityRole={expandable ? 'button' : undefined}
        accessibilityState={expandable ? { expanded: detailOpen } : undefined}
        style={styles.stepHead}
      >
        <View
          style={[styles.dotSmall, { backgroundColor: STATUS_COLOR[status] }]}
          accessibilityElementsHidden
          importantForAccessibility="no"
        />
        <Text style={styles.stepName} numberOfLines={1}>
          {meta.name}
        </Text>
        {typeof meta.durationS === 'number' ? (
          <Text style={styles.stepDuration}>{formatDuration(meta.durationS, lang)}</Text>
        ) : null}
        {expandable ? (
          <Text style={styles.stepToggle}>
            {detailOpen ? tx('Sembunyikan keluaran', 'Hide output') : tx('Lihat keluaran', 'View output')}
          </Text>
        ) : (
          <Text style={styles.stepStatus}>{statusLabel}</Text>
        )}
      </Pressable>

      {meta.context ? (
        <Text style={styles.stepContext} numberOfLines={2}>
          {meta.context}
        </Text>
      ) : null}

      {meta.summary && meta.summary !== meta.detail ? (
        <Text style={styles.stepSummary} numberOfLines={2}>
          {meta.summary}
        </Text>
      ) : null}

      {detailOpen && detail ? (
        <ScrollView style={styles.outputBox} nestedScrollEnabled testID="transcript-tool-output">
          <Text style={styles.outputText} selectable>
            {detail}
          </Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function TranscriptToolGroup({
  tools,
  defaultExpanded = false,
  onOpenLink,
}: TranscriptToolGroupProps) {
  const { lang, tx } = useI18n();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const summary = useMemo(() => summarizeToolGroup(tools, lang), [tools, lang]);

  if (tools.length === 0) return null;

  const dotColor = summary.runningCount > 0
    ? colors.warn
    : summary.errorCount > 0
      ? colors.danger
      : colors.ok;

  const singleToolHasDetail = tools.length === 1 && Boolean(resolveToolMeta(tools[0]).detail);

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <Pressable
          onPress={() => setExpanded((v) => !v)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={summary.headline}
          style={({ pressed }) => [styles.dropdownBar, pressed && styles.dropdownBarPressed]}
          testID="transcript-tool-group"
        >
          <View
            style={[styles.dot, { backgroundColor: dotColor }]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          />
          <Text style={styles.headline} numberOfLines={1}>
            {summary.headline}
          </Text>
          {summary.errorCount > 0 ? (
            <View style={styles.errorBadge}>
              <Text style={styles.errorBadgeText}>
                {lang === 'id' ? `${summary.errorCount} gagal` : `${summary.errorCount} err`}
              </Text>
            </View>
          ) : null}
          {typeof summary.totalDurationS === 'number' ? (
            <Text style={styles.duration}>{formatDuration(summary.totalDurationS, lang)}</Text>
          ) : null}
          <Text style={styles.chevron}>
            {expanded ? tx('Tutup ▴', 'Hide ▴') : tx('Detail ▾', 'Details ▾')}
          </Text>
        </Pressable>

        {expanded ? (
          <View style={styles.stepList} testID="transcript-tool-group-list">
            {tools.map((toolItem) => {
              const meta = resolveToolMeta(toolItem);
              return (
                <ToolGroupStepRow
                  key={toolItem.key}
                  meta={meta}
                  autoExpandDetail={singleToolHasDetail}
                />
              );
            })}
          </View>
        ) : null}
      </View>

      {summary.milestones.length > 0 ? (
        <View style={styles.milestoneList}>
          {summary.milestones.map((m, idx) => {
            const accent = milestoneBadgeColor(m.tone);
            return (
              <View
                key={`${m.kind}-${m.title ?? ''}-${idx}`}
                style={[styles.milestoneChip, { borderLeftColor: accent }]}
                testID="transcript-skill-milestone"
              >
                <View
                  style={[styles.dotSmall, { backgroundColor: accent }]}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                />
                <Text style={styles.milestoneTitle}>{m.title}</Text>
                {m.detail ? (
                  <Text style={styles.milestoneDetail} numberOfLines={2}>
                    {m.detail}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {summary.images.length > 0 ? (
        <View style={styles.imageStack}>
          {summary.images.map((imgSrc, idx) => (
            <TranscriptImageCard key={`${imgSrc}-${idx}`} src={imgSrc} onOpenLink={onOpenLink} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignSelf: 'stretch',
    marginBottom: 10,
    gap: 6,
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 11,
    overflow: 'hidden',
  },
  dropdownBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 38,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  dropdownBarPressed: {
    backgroundColor: colors.surfaceAlt,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  dotSmall: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  headline: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '600',
  },
  errorBadge: {
    backgroundColor: 'rgba(255, 123, 114, 0.16)',
    borderColor: 'rgba(255, 123, 114, 0.45)',
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  errorBadgeText: {
    color: colors.danger,
    fontSize: 10,
    fontWeight: '700',
  },
  duration: {
    color: colors.textMuted,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  chevron: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '700',
  },
  stepList: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 10,
  },
  stepRow: {
    gap: 4,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  stepHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minHeight: 24,
  },
  stepName: {
    color: colors.accent,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  stepDuration: {
    color: colors.textMuted,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  stepToggle: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '700',
    marginLeft: 'auto',
  },
  stepStatus: {
    color: colors.textMuted,
    fontSize: 10,
    marginLeft: 'auto',
  },
  stepContext: {
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  stepSummary: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 17,
  },
  outputBox: {
    maxHeight: 240,
    backgroundColor: colors.codeBg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    marginTop: 2,
  },
  outputText: {
    color: '#C9D1DE',
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  milestoneList: {
    gap: 4,
  },
  milestoneChip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderLeftWidth: 3,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  milestoneTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  milestoneDetail: {
    flexShrink: 1,
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
  },
  imageStack: {
    gap: 8,
  },
});
