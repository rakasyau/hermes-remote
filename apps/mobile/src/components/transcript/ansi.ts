/**
 * ANSI / terminal-noise cleanup for transcript text.
 *
 * Tool results and agent banners arrive with SGR colour, cursor moves and
 * progress re-draws (CR). React Native `Text` renders those bytes literally, so
 * they have to be removed before anything reaches the screen. Everything here
 * is pure string work: no platform APIs, safe to call during render.
 */

/** OSC sequences: window titles, and OSC 8 hyperlinks that wrap a visible label. */
const ANSI_OSC = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;
/** CSI sequences, both 7-bit (`ESC [`) and the 8-bit `CSI` control. */
const ANSI_CSI = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g;
/** Charset selection, e.g. `ESC ( B`. */
const ANSI_CHARSET = /\u001B[()][0-9A-Za-z]/g;
/** Remaining two-byte escapes (`ESC 7`, `ESC =`, …). */
const ANSI_OTHER = /\u001B[@-Z\\-_]/g;

/**
 * Zero-width and bidi-control characters. ZWJ (U+200D) and ZWNJ (U+200C) stay:
 * they are what keeps emoji sequences such as 👩‍💻 and Urdu/Persian joins intact.
 */
const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** C0/C1 controls minus `\n` and `\t`, which carry meaning in text. */
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** A high or low surrogate with no partner: React Native throws on these. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Remove ANSI escapes, keeping the text they wrapped (OSC 8 labels included). */
export function stripAnsi(input: string): string {
  if (!input) return '';
  return String(input)
    .replace(ANSI_OSC, '')
    .replace(ANSI_CSI, '')
    .replace(ANSI_CHARSET, '')
    .replace(ANSI_OTHER, '');
}

/**
 * Clean one piece of terminal output for display.
 *
 * - a carriage return keeps only the last segment of its line, which is the
 *   frame a progress bar settled on instead of every frame it drew;
 * - ANSI escapes, C0/C1 controls, zero-width padding and lone surrogates go;
 * - trailing spaces/tabs are dropped per line and blank lines at the edges go.
 */
export function sanitizeTerminalText(input: string): string {
  if (!input) return '';

  // CRLF is an ordinary newline; a bare CR is a redraw of the same line.
  const lines = stripAnsi(String(input))
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const segments = line.split('\r');
      return segments[segments.length - 1];
    });

  const cleaned = lines
    .join('\n')
    .replace(CONTROLS, '')
    .replace(INVISIBLE, '')
    .replace(LONE_SURROGATE, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');

  return cleaned.replace(/^\n+/, '').replace(/\n+$/, '');
}
