import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {
  dedupeImages,
  extractEmbeddedDataImages,
  extractUserImageDirectives,
  fetchRelayImageDataUri,
  resolveImageSource,
  type MediaConnectionInfo,
} from '../lib/hermes/media';
import type { ActivityMeta, ChatMessage } from '../lib/hermes/types';
import { useI18n, type Language } from '../lib/i18nContext';
import { useTranscriptMedia } from '../lib/mediaContext';
import { isSafeHref, parseMarkdown, type Alignment, type Block, type Inline } from './transcript/markdown';
import { sanitizeTerminalText } from './transcript/ansi';
import { parseToolHeadline, type ToolMeta } from './transcript/normalize';
import { transcriptColors as colors, transcriptFonts, transcriptMetrics as metrics } from './transcript/theme';

export type { ToolMeta, ToolStatus, TranscriptItem } from './transcript/normalize';

export type TranscriptMessageProps = {
  item: ChatMessage & { tool?: ToolMeta };
  /** Start tool output expanded. Defaults to collapsed. */
  defaultExpandedTools?: boolean;
  /** Override how a tapped link opens (tests, in-app browser). */
  onOpenLink?: (href: string) => void;
  style?: StyleProp<ViewStyle>;
};

const ROLE_LABEL: Record<Language, Record<ChatMessage['role'], string>> = {
  id: {
    user: 'Kamu',
    assistant: 'Hermes',
    tool: 'Alat',
    system: 'Sistem',
  },
  en: {
    user: 'You',
    assistant: 'Hermes',
    tool: 'Tool',
    system: 'System',
  },
};

const ROLE_A11Y: Record<Language, Record<ChatMessage['role'], string>> = {
  id: {
    user: 'Pesan kamu',
    assistant: 'Jawaban Hermes',
    tool: 'Keluaran alat',
    system: 'Pesan sistem',
  },
  en: {
    user: 'Your message',
    assistant: 'Hermes reply',
    tool: 'Tool output',
    system: 'System message',
  },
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

const STATUS_COLOR: Record<NonNullable<ToolMeta['status']>, string> = {
  running: colors.warn,
  ok: colors.ok,
  error: colors.danger,
};

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: transcriptFonts.mono });

/** Code blocks longer than this fold, so a pasted file cannot swallow the transcript. */
const CODE_FOLD_LINES = 24;
/** Tool output scrolls inside its card instead of pushing the transcript. */
const TOOL_MAX_HEIGHT = 260;

function openHref(href: string, onOpenLink?: (href: string) => void) {
  if (!isSafeHref(href)) return;
  if (onOpenLink) {
    onOpenLink(href);
    return;
  }
  Linking.openURL(href).catch(() => {
    // A phone without a handler for `tel:`/`mailto:` must not crash the chat.
  });
}

/** Append the streaming caret to the last piece of inline text in a block. */
function withCaret(nodes: Inline[]): Inline[] {
  const caret: Inline = { type: 'text', text: ' ▍' };
  if (nodes.length === 0) return [{ type: 'text', text: '▍' }];
  const last = nodes[nodes.length - 1];
  if (last.type === 'text') {
    return [...nodes.slice(0, -1), { type: 'text', text: `${last.text} ▍` }];
  }
  return [...nodes, caret];
}

function InlineText({
  nodes,
  style,
  onOpenLink,
  caret,
}: {
  nodes: Inline[];
  style?: StyleProp<TextStyle>;
  onOpenLink?: (href: string) => void;
  caret?: boolean;
}) {
  const list = caret ? withCaret(nodes) : nodes;
  return (
    <Text style={style} selectable>
      {list.map((node, index) => (
        <InlineNode key={index} node={node} onOpenLink={onOpenLink} />
      ))}
    </Text>
  );
}

function InlineNode({ node, onOpenLink }: { node: Inline; onOpenLink?: (href: string) => void }) {
  switch (node.type) {
    case 'text':
      return <>{node.text}</>;
    case 'break':
      return '\n';
    case 'code':
      return <Text style={styles.inlineCode}>{node.text}</Text>;
    case 'strong':
      return <Text style={styles.strong}>{node.children.map((child, i) => <InlineNode key={i} node={child} onOpenLink={onOpenLink} />)}</Text>;
    case 'emphasis':
      return <Text style={styles.emphasis}>{node.children.map((child, i) => <InlineNode key={i} node={child} onOpenLink={onOpenLink} />)}</Text>;
    case 'strike':
      return <Text style={styles.strike}>{node.children.map((child, i) => <InlineNode key={i} node={child} onOpenLink={onOpenLink} />)}</Text>;
    case 'link':
      return (
        <Text
          style={node.safe ? styles.link : styles.linkUnsafe}
          accessibilityRole={node.safe ? 'link' : undefined}
          onPress={node.safe ? () => openHref(node.href, onOpenLink) : undefined}
          suppressHighlighting={false}
        >
          {node.children.map((child, i) => <InlineNode key={i} node={child} onOpenLink={onOpenLink} />)}
        </Text>
      );
  }
}

function CodeBlock({ block, caret }: { block: Extract<Block, { type: 'code' }>; caret?: boolean }) {
  const { tx } = useI18n();
  const lines = block.code.split('\n');
  const foldable = lines.length > CODE_FOLD_LINES;
  const [expanded, setExpanded] = useState(!foldable);
  const body = block.code + (caret ? ' ▍' : '');
  const shown = expanded ? body : lines.slice(0, CODE_FOLD_LINES).join('\n');

  return (
    <View style={styles.codeCard} testID="transcript-code">
      <View style={styles.codeHeader}>
        <Text style={styles.codeLang} numberOfLines={1}>{block.language || tx('teks', 'text')}</Text>
        {foldable ? (
          <Pressable
            onPress={() => setExpanded((value) => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            hitSlop={8}
          >
            <Text style={styles.codeToggle}>{expanded ? tx('Ringkas', 'Collapse') : tx(`Lihat semua (${lines.length} baris)`, `Show all (${lines.length} lines)`)}</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="transcript-code-scroll">
        <Text style={styles.code} selectable>{shown}</Text>
      </ScrollView>
    </View>
  );
}

/** Column widths sized to the longest cell, clamped so one long cell cannot push the table off screen. */
function columnWidths(rows: Inline[][][]): number[] {
  const columns = rows[0]?.length ?? 0;
  return Array.from({ length: columns }, (_unused, column) => {
    const longest = rows.reduce((max, row) => {
      const text = (row[column] ?? []).map((node) => ('text' in node ? node.text : 'xxxx')).join('');
      return Math.max(max, text.length);
    }, 0);
    return Math.min(220, Math.max(88, longest * 7 + 24));
  });
}

function alignmentStyle(align: Alignment): TextStyle | undefined {
  if (align === 'center') return { textAlign: 'center' };
  if (align === 'right') return { textAlign: 'right' };
  if (align === 'left') return { textAlign: 'left' };
  return undefined;
}

function TableBlock({
  block,
  onOpenLink,
  caret,
}: {
  block: Extract<Block, { type: 'table' }>;
  onOpenLink?: (href: string) => void;
  caret?: boolean;
}) {
  const widths = useMemo(() => columnWidths([block.header, ...block.rows]), [block]);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator
      style={styles.tableScroll}
      contentContainerStyle={styles.tableContent}
      testID="transcript-table-scroll"
    >
      <View style={styles.table}>
        <View style={[styles.tableRow, styles.tableHead]}>
          {block.header.map((cell, column) => (
            <View key={column} style={[styles.tableCell, column === block.header.length - 1 && styles.tableCellLast, { width: widths[column] }]}>
              <InlineText nodes={cell} style={[styles.tableHeadText, alignmentStyle(block.align[column] ?? null)]} onOpenLink={onOpenLink} />
            </View>
          ))}
        </View>
        {block.rows.map((row, rowIndex) => (
          <View key={rowIndex} style={[styles.tableRow, rowIndex % 2 === 1 && styles.tableRowAlt, rowIndex === block.rows.length - 1 && styles.tableRowLast]}>
            {row.map((cell, column) => (
              <View key={column} style={[styles.tableCell, column === row.length - 1 && styles.tableCellLast, { width: widths[column] }]}>
                <InlineText nodes={cell} style={[styles.tableText, alignmentStyle(block.align[column] ?? null)]} onOpenLink={onOpenLink} />
              </View>
            ))}
          </View>
        ))}
      </View>
      {caret ? <Text style={styles.caret}>▍</Text> : null}
    </ScrollView>
  );
}

function ListBlock({
  block,
  onOpenLink,
  caret,
}: {
  block: Extract<Block, { type: 'list' }>;
  onOpenLink?: (href: string) => void;
  caret?: boolean;
}) {
  const lastIndex = block.items.length - 1;
  return (
    <View style={styles.list}>
      {block.items.map((item, index) => {
        const isLast = caret && index === lastIndex;
        const nestedCaret = isLast && item.blocks.length === 0;
        return (
          <View key={index} style={styles.listItem}>
            <Text style={[styles.bullet, block.ordered && styles.bulletNumber]}>
              {block.ordered ? `${block.start + index}.` : '•'}
            </Text>
            <View style={styles.listBody}>
              {item.children.length || nestedCaret ? (
                <InlineText nodes={item.children} style={styles.body} onOpenLink={onOpenLink} caret={nestedCaret} />
              ) : null}
              {item.blocks.map((child, childIndex) => (
                <BlockView
                  key={childIndex}
                  block={child}
                  onOpenLink={onOpenLink}
                  nested
                  caret={isLast && childIndex === item.blocks.length - 1}
                />
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function stripStandaloneImagePlaceholders(text: string): string {
  return text
    .replace(/(?:^|\n)[ \t]*(?:\[gambar\]|\[image\])[ \t]*(?=\n|$)/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectMarkdownBlockImages(blocks: Block[]): Set<string> {
  const seen = new Set<string>();
  const walk = (items: Block[]) => {
    for (const block of items) {
      if (block.type === 'image') seen.add(block.src.trim());
      else if (block.type === 'blockquote') walk(block.children);
      else if (block.type === 'list') {
        for (const item of block.items) walk(item.blocks);
      }
    }
  };
  walk(blocks);
  return seen;
}

function clampAspectRatio(width?: number, height?: number): number {
  if (!width || !height || width <= 0 || height <= 0) return 4 / 3;
  return Math.max(0.6, Math.min(2.2, width / height));
}

function TranscriptImageFrame({
  rawSrc,
  resolvedUri,
  relayPath,
  mediaConn,
  headers,
  label,
  isRemoteUrl,
  awaitingAuth,
  onOpenLink,
  onRetry,
}: {
  rawSrc: string;
  resolvedUri: string;
  relayPath?: string;
  mediaConn?: MediaConnectionInfo | null;
  headers?: Record<string, string>;
  label: string;
  isRemoteUrl: boolean;
  awaitingAuth?: boolean;
  onOpenLink?: (href: string) => void;
  onRetry: () => void;
}) {
  const { tx } = useI18n();
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const needsWebFetch = !relayPath && Platform.OS === 'web' && Boolean(headers) && /^https?:/i.test(resolvedUri);
  const [webObjectUrl, setWebObjectUrl] = useState<string | null>(null);
  const [relayDataUri, setRelayDataUri] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [aspectRatio, setAspectRatio] = useState(4 / 3);
  const [stageWidth, setStageWidth] = useState(0);
  const [lightbox, setLightbox] = useState(false);
  const [lockedSource, setLockedSource] = useState<{ uri: string; headers?: Record<string, string> } | null>(null);
  const stageHeight =
    stageWidth > 0
      ? Math.max(140, Math.min(240, Math.round(stageWidth / aspectRatio)))
      : 200;

  useEffect(() => {
    if (!relayPath || awaitingAuth) return;
    let alive = true;
    const resetTimer = setTimeout(() => {
      if (alive) {
        setRelayDataUri(null);
        setLoading(true);
        setFailed(false);
      }
    }, 0);
    fetchRelayImageDataUri(rawSrc, mediaConn)
      .then((dataUri) => {
        if (!alive) return;
        if (!dataUri) {
          setLoading(false);
          setFailed(true);
          return;
        }
        setRelayDataUri(dataUri);
      })
      .catch(() => {
        if (alive) {
          setLoading(false);
          setFailed(true);
        }
      });
    return () => {
      alive = false;
      clearTimeout(resetTimer);
    };
  }, [relayPath, awaitingAuth, rawSrc, mediaConn]);

  useEffect(() => {
    if (!needsWebFetch || awaitingAuth) return;
    let alive = true;
    let objectUrl: string | null = null;
    const controller = new AbortController();

    fetch(resolvedUri, { headers, signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setWebObjectUrl(objectUrl);
      })
      .catch(() => {
        if (alive) {
          setLoading(false);
          setFailed(true);
        }
      });

    return () => {
      alive = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [needsWebFetch, awaitingAuth, resolvedUri, headers]);

  const effectiveUri = relayPath ? relayDataUri : needsWebFetch ? webObjectUrl : resolvedUri;
  const imgSource = useMemo(() => {
    if (awaitingAuth || !effectiveUri) return null;
    return !relayPath && !needsWebFetch && headers ? { uri: effectiveUri, headers } : { uri: effectiveUri };
  }, [awaitingAuth, effectiveUri, relayPath, needsWebFetch, headers]);
  const displaySource = !relayPath && !needsWebFetch && lockedSource ? lockedSource : imgSource;

  if (!displaySource || failed) {
    return (
      <View style={styles.imageErrorCard}>
        {failed ? (
          <>
            <Text style={styles.imageErrorText} numberOfLines={2}>
              {tx(`Gagal memuat gambar: ${label}`, `Failed to load image: ${label}`)}
            </Text>
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              hitSlop={6}
              style={styles.imageErrorRetryBtn}
            >
              <Text style={styles.imageRetryLabel}>{tx('Muat ulang', 'Reload')}</Text>
            </Pressable>
          </>
        ) : (
          <View style={styles.imageLoadingRow}>
            <ActivityIndicator size="small" color={colors.accent} />
            <Text style={styles.imageCaption} numberOfLines={1}>{label}</Text>
          </View>
        )}
      </View>
    );
  }

  return (
    <>
      <Pressable
        onPress={() => setLightbox(true)}
        accessibilityRole="button"
        accessibilityLabel={tx(`Lihat gambar ${label}`, `View image ${label}`)}
        style={({ pressed }) => [styles.imageFrameWrap, pressed && { opacity: 0.9 }]}
      >
        <View
          style={[styles.imageStage, { height: stageHeight }]}
          pointerEvents="none"
          onLayout={(e) => {
            const w = Math.round(e.nativeEvent.layout.width);
            if (w > 0 && w !== stageWidth) {
              setStageWidth(w);
            }
          }}
        >
          <Image
            source={displaySource}
            style={{ width: stageWidth > 0 ? stageWidth : '100%', height: stageHeight }}
            resizeMode="contain"
            onLoad={(e) => {
              const src = e.nativeEvent?.source;
              setAspectRatio(clampAspectRatio(src?.width, src?.height));
              if (!needsWebFetch && imgSource) setLockedSource(imgSource);
              setLoading(false);
            }}
            onError={() => {
              setLoading(false);
              setFailed(true);
            }}
          />
          {loading ? (
            <View style={styles.imageOverlay}>
              <ActivityIndicator size="small" color={colors.accent} />
            </View>
          ) : null}
        </View>
        <View style={styles.imageFooter} pointerEvents="none">
          <Text style={styles.imageCaption} numberOfLines={1}>{label}</Text>
          <Text style={styles.imageZoomHint}>{tx('Perbesar', 'Zoom')}</Text>
        </View>
      </Pressable>

      <Modal
        visible={lightbox}
        transparent
        animationType="fade"
        onRequestClose={() => setLightbox(false)}
      >
        <View style={styles.lightboxBackdrop}>
          <View style={styles.lightboxHeader}>
            <Text style={styles.lightboxTitle} numberOfLines={1}>{label}</Text>
            <View style={styles.lightboxActions}>
              {isRemoteUrl && isSafeHref(rawSrc) ? (
                <Pressable
                  onPress={() => openHref(rawSrc, onOpenLink)}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={styles.lightboxBtn}
                >
                  <Text style={styles.lightboxBtnText}>{tx('Buka', 'Open')}</Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => setLightbox(false)}
                accessibilityRole="button"
                accessibilityLabel={tx('Tutup pratinjau gambar', 'Close image preview')}
                hitSlop={8}
                style={styles.lightboxCloseBtn}
              >
                <Text style={styles.lightboxCloseText}>✕</Text>
              </Pressable>
            </View>
          </View>

          <ScrollView
            style={styles.lightboxScroll}
            contentContainerStyle={styles.lightboxContent}
            maximumZoomScale={4}
            minimumZoomScale={1}
            centerContent
          >
            <Image
              source={displaySource}
              style={{
                width: Math.max(240, Math.round(winWidth - 24)),
                height: Math.max(240, Math.round(winHeight - 160)),
              }}
              resizeMode="contain"
            />
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

export function TranscriptImageCard({
  src,
  alt,
  caret,
  onOpenLink,
}: {
  src: string;
  alt?: string;
  caret?: boolean;
  onOpenLink?: (href: string) => void;
}) {
  const { tx } = useI18n();
  const mediaConn: MediaConnectionInfo | null = useTranscriptMedia();
  const [retryCount, setRetryCount] = useState(0);
  const awaitingAuth = Boolean(mediaConn && mediaConn.authMode && mediaConn.authMode !== 'none' && !mediaConn.token);
  const resolved = useMemo(() => resolveImageSource(src, mediaConn, alt), [src, mediaConn, alt]);

  if (!resolved) {
    return (
      <View style={styles.imageCard} testID="transcript-image">
        <Text style={styles.imageErrorText}>{tx('Sumber gambar tidak valid', 'Invalid image source')}</Text>
        {caret ? <Text style={styles.caret}> ▍</Text> : null}
      </View>
    );
  }

  return (
    <View style={styles.imageCard} testID="transcript-image">
      <TranscriptImageFrame
        key={`${src}#${retryCount}`}
        rawSrc={src}
        resolvedUri={resolved.uri}
        relayPath={resolved.relayPath}
        mediaConn={mediaConn}
        headers={resolved.headers}
        label={resolved.label}
        isRemoteUrl={resolved.isRemoteUrl}
        awaitingAuth={awaitingAuth}
        onOpenLink={onOpenLink}
        onRetry={() => setRetryCount((n) => n + 1)}
      />
      {caret ? <Text style={styles.caret}> ▍</Text> : null}
    </View>
  );
}

function BlockView({
  block,
  onOpenLink,
  caret,
  nested,
}: {
  block: Block;
  onOpenLink?: (href: string) => void;
  caret?: boolean;
  nested?: boolean;
}) {
  switch (block.type) {
    case 'paragraph':
      return <InlineText nodes={block.children} style={[styles.body, nested && styles.bodyNested]} onOpenLink={onOpenLink} caret={caret} />;
    case 'heading': {
      const headingStyle = [styles.heading, styles[`h${block.level}` as const]];
      return (
        <Text
          style={headingStyle}
          accessibilityRole="header"
          selectable
        >
          {block.children.map((node, index) => <InlineNode key={index} node={node} onOpenLink={onOpenLink} />)}
          {caret ? ' ▍' : ''}
        </Text>
      );
    }
    case 'code':
      return <CodeBlock block={block} caret={caret} />;
    case 'list':
      return <ListBlock block={block} onOpenLink={onOpenLink} caret={caret} />;
    case 'blockquote':
      return (
        <View style={styles.quote}>
          {block.children.length === 0 && caret ? (
            <Text style={styles.body}> ▍</Text>
          ) : (
            block.children.map((child, index) => (
              <BlockView
                key={index}
                block={child}
                onOpenLink={onOpenLink}
                nested
                caret={Boolean(caret && index === block.children.length - 1)}
              />
            ))
          )}
        </View>
      );
    case 'table':
      return <TableBlock block={block} onOpenLink={onOpenLink} caret={caret} />;
    case 'image':
      return <TranscriptImageCard src={block.src} alt={block.alt} caret={caret} onOpenLink={onOpenLink} />;
    case 'hr':
      return (
        <>
          <View style={styles.hr} />
          {caret ? <Text style={styles.caret}>▍</Text> : null}
        </>
      );
  }
}

function ToolCard({
  meta,
  text,
  defaultExpanded,
  onOpenLink,
}: {
  meta?: ToolMeta;
  text: string;
  defaultExpanded: boolean;
  onOpenLink?: (href: string) => void;
}) {
  const { lang, tx } = useI18n();
  const [expanded, setExpanded] = useState(defaultExpanded);
  // History rows normalized by the route carry only the `⚙ name: context`
  // headline; read it back so an old-shaped row still renders as a card.
  const headline = useMemo(() => parseToolHeadline(text), [text]);
  const name = meta?.name || headline?.name || tx('alat', 'tool');
  const context = meta?.context || headline?.context;
  const detail = meta?.detail ? sanitizeTerminalText(meta.detail) : '';
  const expandable = Boolean(detail);
  const status = meta?.status ?? 'ok';
  const durationS = meta?.durationS;
  const statusLabel = STATUS_LABEL[lang][status];

  return (
    <View style={styles.toolCard} testID="transcript-tool">
      <Pressable
        onPress={expandable ? () => setExpanded((value) => !value) : undefined}
        disabled={!expandable}
        accessibilityRole={expandable ? 'button' : undefined}
        accessibilityState={expandable ? { expanded } : undefined}
        accessibilityLabel={`${statusLabel}: ${name}${context ? `, ${context}` : ''}`}
        style={styles.toolHead}
      >
        <View style={[styles.toolDot, { backgroundColor: STATUS_COLOR[status] }]} accessibilityElementsHidden importantForAccessibility="no" />
        <Text style={styles.toolName} numberOfLines={1}>{name}</Text>
        {typeof durationS === 'number' ? (
          <Text style={styles.toolDuration}>{formatDuration(durationS, lang)}</Text>
        ) : null}
        {expandable ? (
          <Text style={styles.toolToggle}>{expanded ? tx('Sembunyikan keluaran', 'Hide output') : tx('Lihat keluaran', 'View output')}</Text>
        ) : (
          <Text style={styles.toolStatus}>{statusLabel}</Text>
        )}
      </Pressable>

      {context ? <Text style={styles.toolContext} numberOfLines={3}>{context}</Text> : null}
      {meta?.images && meta.images.length > 0 ? (
        <View style={styles.imageStack}>
          {meta.images.map((imgSrc, idx) => (
            <TranscriptImageCard key={`${imgSrc}-${idx}`} src={imgSrc} onOpenLink={onOpenLink} />
          ))}
        </View>
      ) : null}
      {expanded && detail ? (
        <ScrollView style={styles.toolOutputBox} nestedScrollEnabled testID="transcript-tool-output">
          <Text style={styles.toolOutput} selectable>{detail}</Text>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function formatDuration(seconds: number, lang: Language): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return lang === 'en' ? `${minutes}m ${rest}s` : `${minutes} mnt ${rest} s`;
}

const ACTIVITY_TONE_COLOR: Record<NonNullable<ActivityMeta['tone']>, string> = {
  info: colors.accent,
  ok: colors.ok,
  warn: colors.warn,
  error: colors.danger,
};

function activityKindLabel(kind: ActivityMeta['kind'], lang: Language): string {
  const id = lang === 'id';
  switch (kind) {
    case 'skill':
      return 'Skill';
    case 'review':
      return id ? 'Tinjauan' : 'Review';
    case 'subagent':
      return 'Subagent';
    case 'background':
      return id ? 'Latar belakang' : 'Background';
    case 'status':
      return 'Status';
    case 'plugin':
      return 'Plugin';
    case 'notice':
    default:
      return 'Info';
  }
}

function ActivityCard({
  activity,
  images,
  onOpenLink,
}: {
  activity: ActivityMeta;
  images?: string[];
  onOpenLink?: (href: string) => void;
}) {
  const { lang, tx } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const tone = activity.tone ?? 'info';
  const dotColor = ACTIVITY_TONE_COLOR[tone];
  const badge = activityKindLabel(activity.kind, lang);
  const detail = activity.detail ? sanitizeTerminalText(activity.detail).trim() : '';
  const longDetail = detail.length > 140 || detail.includes('\n');

  return (
    <View style={[styles.activityCard, { borderLeftColor: dotColor }]} testID="transcript-activity">
      <View style={styles.activityHeader}>
        <View style={[styles.activityDot, { backgroundColor: dotColor }]} accessibilityElementsHidden importantForAccessibility="no" />
        <Text style={styles.activityBadge}>{badge}</Text>
        {activity.title ? (
          <Text style={styles.activityTitle} numberOfLines={2}>
            {activity.title}
          </Text>
        ) : null}
        {longDetail ? (
          <Pressable
            onPress={() => setExpanded((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            hitSlop={6}
            style={styles.activityToggleBtn}
          >
            <Text style={styles.activityToggle}>
              {expanded ? tx('Tutup', 'Hide') : tx('Lihat', 'View')}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {detail ? (
        longDetail ? (
          expanded ? (
            <Text style={styles.activityDetail} selectable>{detail}</Text>
          ) : (
            <Text style={styles.activityDetail} numberOfLines={2}>{detail}</Text>
          )
        ) : (
          <Text style={styles.activityDetail} selectable>{detail}</Text>
        )
      ) : null}

      {images && images.length > 0 ? (
        <View style={styles.imageStack}>
          {images.map((imgSrc, idx) => (
            <TranscriptImageCard key={`${imgSrc}-${idx}`} src={imgSrc} onOpenLink={onOpenLink} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * One transcript row. Assistant and system text goes through the Markdown
 * renderer; a user's own text is shown exactly as typed; tools become a
 * collapsible card. `item` is a plain `ChatMessage`, so a route that builds one
 * can drop this in without touching its state shape.
 */
export function TranscriptMessage({ item, defaultExpandedTools = false, onOpenLink, style }: TranscriptMessageProps) {
  const { lang, tx } = useI18n();
  const { role, text, streaming } = item;
  const isTool = role === 'tool';
  const isActivity = role === 'system' && Boolean(item.activity);
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const reasoning = item.reasoning ? sanitizeTerminalText(item.reasoning).trim() : '';
  const sanitized = useMemo(() => sanitizeTerminalText(text), [text]);

  const userPrepared = useMemo(() => {
    if (role !== 'user') return { cleanText: '', images: [] as string[] };
    const fromDirectives = extractUserImageDirectives(sanitized);
    const fromData = extractEmbeddedDataImages(fromDirectives.cleanedText);
    const combined = dedupeImages([
      ...fromDirectives.images,
      ...fromData.images,
      ...(item.images ?? []),
    ]);
    const cleanText = combined.length > 0
      ? stripStandaloneImagePlaceholders(fromData.cleanedText)
      : fromData.cleanedText;
    return { cleanText, images: combined };
  }, [role, sanitized, item.images]);

  const richPrepared = useMemo(() => {
    if (isTool || isActivity || role === 'user') {
      return { blocks: [] as Block[], extraImages: [] as string[] };
    }
    const fromData = extractEmbeddedDataImages(sanitized);
    const allAttached = dedupeImages([
      ...fromData.images,
      ...(item.images ?? []),
    ]);
    const textForMarkdown = allAttached.length > 0
      ? stripStandaloneImagePlaceholders(fromData.cleanedText)
      : fromData.cleanedText;
    const blocks = parseMarkdown(textForMarkdown);
    const inBlocks = collectMarkdownBlockImages(blocks);
    const extraImages = allAttached.filter((src) => !inBlocks.has(src.trim()));
    return { blocks, extraImages };
  }, [isTool, isActivity, role, sanitized, item.images]);

  const containerStyle = [
    styles.container,
    role === 'user' ? styles.containerUser : role === 'tool' ? styles.containerTool : styles.containerAssistant,
    style,
  ];

  const label = ROLE_LABEL[lang][role] ?? ROLE_LABEL[lang].system;

  return (
    <View style={containerStyle} accessibilityLabel={ROLE_A11Y[lang][role] ?? ROLE_A11Y[lang].system}>
      {!isActivity ? (
        <Text style={styles.role} accessibilityElementsHidden importantForAccessibility="no">
          {label}
        </Text>
      ) : null}

      {isActivity && item.activity ? (
        <ActivityCard activity={item.activity} images={item.images} onOpenLink={onOpenLink} />
      ) : isTool ? (
        <ToolCard
          meta={(item as ChatMessage & { tool?: ToolMeta }).tool}
          text={text}
          defaultExpanded={defaultExpandedTools}
          onOpenLink={onOpenLink}
        />
      ) : role === 'user' ? (
        <View style={styles.userBodyWrap}>
          {userPrepared.cleanText ? (
            // The user's own words are shown literally without Markdown parsing.
            <Text style={styles.body} selectable>{userPrepared.cleanText}</Text>
          ) : null}
          {userPrepared.images.length > 0 ? (
            <View style={styles.imageStack}>
              {userPrepared.images.map((imgSrc, idx) => (
                <TranscriptImageCard key={`${imgSrc}-${idx}`} src={imgSrc} onOpenLink={onOpenLink} />
              ))}
            </View>
          ) : null}
        </View>
      ) : (
        <View {...(streaming ? { accessibilityLiveRegion: 'polite' as const } : null)}>
          {role === 'assistant' && reasoning ? (
            <View style={styles.reasoningWrap}>
              <Pressable
                onPress={() => setReasoningExpanded((v) => !v)}
                accessibilityRole="button"
                accessibilityState={{ expanded: reasoningExpanded }}
                hitSlop={6}
                style={styles.reasoningToggleBtn}
                testID="transcript-reasoning-toggle"
              >
                <Text style={styles.reasoningToggleText}>
                  {reasoningExpanded
                    ? tx('Sembunyikan penalaran ▴', 'Hide reasoning ▴')
                    : tx('Lihat penalaran ▾', 'View reasoning ▾')}
                </Text>
              </Pressable>
              {reasoningExpanded ? (
                <ScrollView style={styles.reasoningBox} nestedScrollEnabled testID="transcript-reasoning-box">
                  <Text style={styles.reasoningText} selectable>{reasoning}</Text>
                </ScrollView>
              ) : null}
            </View>
          ) : null}

          {richPrepared.blocks.length === 0 && richPrepared.extraImages.length === 0 ? (
            <Text style={styles.body} selectable>{streaming ? '▍' : ''}</Text>
          ) : (
            <>
              {richPrepared.blocks.map((block, index) => (
                <View key={index} style={index > 0 ? styles.blockGap : undefined}>
                  <BlockView
                    block={block}
                    onOpenLink={onOpenLink}
                    caret={streaming && richPrepared.extraImages.length === 0 && index === richPrepared.blocks.length - 1}
                  />
                </View>
              ))}
              {richPrepared.extraImages.length > 0 ? (
                <View style={[styles.imageStack, richPrepared.blocks.length > 0 && styles.blockGap]}>
                  {richPrepared.extraImages.map((imgSrc, idx) => (
                    <TranscriptImageCard
                      key={`${imgSrc}-${idx}`}
                      src={imgSrc}
                      onOpenLink={onOpenLink}
                      caret={Boolean(streaming && idx === richPrepared.extraImages.length - 1)}
                    />
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      )}
    </View>
  );
}

export default TranscriptMessage;

const styles = StyleSheet.create({
  container: {
    alignSelf: 'stretch',
    marginBottom: 12,
  },
  // A reply is prose, not a chat bubble: it takes the full reading column so
  // code blocks and tables get the width a phone actually has.
  containerAssistant: {
    paddingHorizontal: 0,
    paddingVertical: 2,
  },
  containerUser: {
    alignSelf: 'flex-end',
    maxWidth: '90%',
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 10,
  },
  containerTool: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  role: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 6,
  },
  body: {
    color: colors.text,
    fontSize: metrics.bodySize,
    lineHeight: metrics.bodyLineHeight,
  },
  bodyNested: { fontSize: 14, lineHeight: 21 },
  blockGap: { marginTop: 8 },
  strong: { fontWeight: '700', color: '#F2F4F8' },
  emphasis: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through', color: colors.textSecondary },
  link: { color: colors.link, textDecorationLine: 'underline' },
  linkUnsafe: { color: colors.textSecondary, textDecorationLine: 'underline' },
  inlineCode: {
    fontFamily: MONO_FONT,
    fontSize: 13,
    color: '#D7DEEA',
    backgroundColor: colors.codeBg,
  },
  heading: { color: '#F2F4F8', fontWeight: '700' },
  h1: { fontSize: 21, lineHeight: 27 },
  h2: { fontSize: 19, lineHeight: 25 },
  h3: { fontSize: 17, lineHeight: 23 },
  h4: { fontSize: 16, lineHeight: 22 },
  h5: { fontSize: 15, lineHeight: 21 },
  h6: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  codeCard: {
    alignSelf: 'stretch',
    backgroundColor: colors.codeBg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: 8,
  },
  codeLang: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    flexShrink: 1,
  },
  codeToggle: { color: colors.accent, fontSize: 11, fontWeight: '700' },
  code: {
    color: '#D7DEEA',
    fontFamily: MONO_FONT,
    fontSize: metrics.codeSize,
    lineHeight: metrics.codeLineHeight,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  list: { gap: 2 },
  listItem: { flexDirection: 'row', gap: 8 },
  bullet: {
    color: colors.textMuted,
    fontSize: metrics.bodySize,
    lineHeight: metrics.bodyLineHeight,
    minWidth: 14,
  },
  bulletNumber: { minWidth: 22, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  listBody: { flex: 1, gap: 4 },
  quote: {
    borderLeftWidth: 1,
    borderLeftColor: colors.borderStrong,
    paddingLeft: 10,
    gap: 4,
  },
  hr: { height: 1, backgroundColor: colors.border, marginVertical: 10 },
  caret: { color: colors.accent, fontSize: metrics.bodySize, lineHeight: metrics.bodyLineHeight },
  tableScroll: { alignSelf: 'stretch', maxWidth: '100%' },
  tableContent: { paddingRight: 4 },
  table: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    overflow: 'hidden',
  },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.border },
  tableRowLast: { borderBottomWidth: 0 },
  tableRowAlt: { backgroundColor: 'rgba(255,255,255,0.02)' },
  tableHead: { backgroundColor: colors.surfaceAlt },
  tableCell: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
  tableCellLast: { borderRightWidth: 0 },
  tableHeadText: { color: colors.textMuted, fontSize: 11, fontWeight: '700' },
  tableText: { color: colors.text, fontSize: 12, lineHeight: 17 },
  toolCard: { gap: 6 },
  toolHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  toolDot: { width: 7, height: 7, borderRadius: 4 },
  toolName: {
    color: colors.accent,
    fontFamily: MONO_FONT,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  toolDuration: { color: colors.textMuted, fontSize: 10, fontVariant: ['tabular-nums'] },
  toolToggle: { color: colors.link, fontSize: 11, fontWeight: '700', marginLeft: 'auto' },
  toolStatus: { color: colors.textMuted, fontSize: 10, marginLeft: 'auto', letterSpacing: 0.4 },
  toolContext: {
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  toolOutputBox: {
    maxHeight: TOOL_MAX_HEIGHT,
    backgroundColor: colors.codeBg,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
  },
  toolOutput: {
    color: '#C9D1DE',
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  userBodyWrap: { gap: 8 },
  imageStack: { gap: 8 },
  imageCard: {
    alignSelf: 'stretch',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  imageFrameWrap: { alignSelf: 'stretch' },
  imageStage: {
    width: '100%',
    backgroundColor: '#0A0D12',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(10, 13, 18, 0.55)',
  },
  imageFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  imageCaption: {
    color: colors.textSecondary,
    fontFamily: MONO_FONT,
    fontSize: 11,
    flexShrink: 1,
  },
  imageZoomHint: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '600',
  },
  imageErrorRetryBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  imageRetryLabel: {
    color: colors.link,
    fontSize: 12,
    fontWeight: '600',
  },
  imageErrorCard: {
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 6,
  },
  imageLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  imageErrorText: {
    color: '#F87171',
    fontSize: 12,
    lineHeight: 17,
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(7, 10, 14, 0.96)',
    paddingTop: 42,
    paddingBottom: 24,
  },
  lightboxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  lightboxTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  lightboxActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  lightboxBtn: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
  },
  lightboxBtnText: {
    color: colors.link,
    fontSize: 12,
    fontWeight: '600',
  },
  lightboxCloseBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
  },
  lightboxCloseText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  lightboxScroll: {
    flex: 1,
  },
  lightboxContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 12,
  },
  activityCard: {
    alignSelf: 'stretch',
    backgroundColor: colors.surfaceAlt,
    borderColor: colors.border,
    borderLeftWidth: 3,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  activityHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  activityDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  activityBadge: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  activityTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  activityToggleBtn: {
    marginLeft: 'auto',
    paddingVertical: 1,
  },
  activityToggle: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '700',
  },
  activityDetail: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  reasoningWrap: {
    marginBottom: 8,
    gap: 6,
  },
  reasoningToggleBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  reasoningToggleText: {
    color: colors.link,
    fontSize: 11,
    fontWeight: '700',
  },
  reasoningBox: {
    maxHeight: 180,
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
