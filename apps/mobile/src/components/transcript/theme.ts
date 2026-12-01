/**
 * Palette and metrics for the transcript renderer.
 *
 * Mirrors Hermes Desktop's neutral dark chrome with the Nous blue accent
 * (`#4a84fe` in dark) instead of the terminal gold, so a reply reads the same
 * on the phone as in the app. Kept local to the transcript because the rest of
 * the mobile shell still uses `src/theme.ts`.
 */
export const transcriptColors = {
  text: '#E6E8ED',
  textSecondary: '#A6ACB8',
  textMuted: '#7C828E',
  surface: '#14161C',
  surfaceAlt: '#191C23',
  codeBg: '#101318',
  border: '#262A33',
  borderStrong: '#343945',
  accent: '#4A84FE',
  link: '#6FA0FF',
  ok: '#3FB950',
  warn: '#D29922',
  danger: '#FF7B72',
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
