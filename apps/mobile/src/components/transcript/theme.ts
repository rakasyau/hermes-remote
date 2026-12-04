import { theme } from '../../theme';

/** Shared workspace colors with the Hermes Desktop transcript accent. */
export const transcriptColors = {
  text: theme.text,
  textSecondary: theme.muted,
  textMuted: theme.dim,
  surface: theme.surface,
  surfaceAlt: theme.surfaceAlt,
  codeBg: theme.bg,
  border: theme.border,
  borderStrong: theme.borderStrong,
  accent: '#4A84FE',
  link: '#6FA0FF',
  ok: theme.ok,
  warn: theme.warn,
  danger: theme.dangerText,
} as const;

export const transcriptFonts = {
  mono: 'Menlo, Consolas, "DejaVu Sans Mono", monospace',
} as const;

export const transcriptMetrics = {
  bodySize: 15,
  bodyLineHeight: 22,
  smallSize: 12,
  smallLineHeight: 18,
  codeSize: 12,
  codeLineHeight: 18,
  gutter: 10,
} as const;
