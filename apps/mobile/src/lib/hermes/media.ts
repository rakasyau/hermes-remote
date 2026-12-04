import { normalizeBaseUrl } from './connect.ts';
import { getActiveRelayClient, getOrOpenRelayClient, type RelayClientConnection } from './relayClient.ts';
import type { AuthMode, NetworkVia } from './types.ts';

export type MediaConnectionInfo = {
  baseUrl?: string;
  authMode?: AuthMode;
  token?: string | null;
  gatewayId?: string;
  hostId?: string;
  relayUrl?: string;
  via?: NetworkVia;
};

export type ResolvedImageSource = {
  uri: string;
  headers?: Record<string, string>;
  label: string;
  isRemoteUrl: boolean;
  relayPath?: string;
};

export type MediaSegment =
  | { type: 'text'; text: string }
  | { type: 'image'; alt: string; src: string };

const IMAGE_EXT_RE = /^(?:png|jpe?g|gif|webp|bmp)$/i;
const DATA_IMAGE_FULL_RE = /^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{4,}$/i;
const DATA_IMAGE_SCAN_RE = /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{32,}/gi;
const JSON_IMAGE_OPEN_RE = /\{\s*"type"\s*:\s*"image_url"\s*,\s*"image_url"\s*:\s*\{\s*"url"\s*:\s*"$/;
const JSON_IMAGE_CLOSE_RE = /^"\s*\}\s*\}/;
const MEDIA_EXT_ALTERNATION = 'jpeg|webp|png|jpg|gif|bmp';
const MEDIA_ANCHORED_PATH = `(?:~/|/|[A-Za-z]:[/\\\\])\\S+?(?:[^\\S\\n]+\\S+?)*?\\.(?:${MEDIA_EXT_ALTERNATION})(?=[\\s\`"'*_,;:)\\]}]|MEDIA:|$)`;
const MEDIA_DIRECTIVE_RE = new RegExp(
  `(?<leadWrap>\\*\\*|\\*|_|["'\`])?MEDIA:[ \\t]*(?<value>\`[^\`\\n]+\`|"[^"\\n]+"|'[^'\\n]+'|${MEDIA_ANCHORED_PATH}|[^\\s\`"'<>()\\[\\]]+)(?<trailWrap>\\*\\*|\\*|_|["'\`])?`,
  'gi',
);
const USER_IMAGE_DIRECTIVE_RE = /(^|\s)@image:[ \t]*(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|([^\s`"',;)]+))/gi;

function stripMatchingQuotes(value: string): string {
  let current = value.trim();
  while (
    current.length >= 2
    && ((current.startsWith('"') && current.endsWith('"'))
      || (current.startsWith("'") && current.endsWith("'"))
      || (current.startsWith('`') && current.endsWith('`'))
      || (current.startsWith('<') && current.endsWith('>')))
  ) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

function splitTrailingPunctuation(raw: string): { path: string; suffix: string } {
  let end = raw.length;
  while (end > 0 && '.,;:!?'.includes(raw[end - 1])) {
    const next = raw.slice(0, end - 1);
    if (!isImageFilePath(next) && !/^https?:\/\//i.test(next)) break;
    end -= 1;
  }
  return { path: raw.slice(0, end), suffix: raw.slice(end) };
}

function extensionOf(raw: string): string | undefined {
  const clean = stripMatchingQuotes(raw);
  if (!clean || /[\u0000-\u001F\u007F]/.test(clean)) return undefined;
  const isUrl = /^(?:https?|file):/i.test(clean);
  const pathPart = isUrl ? (clean.split(/[?#]/, 1)[0] ?? clean) : clean;
  const extract = (target: string) => {
    const base = target.split(/[\\/]/).pop() ?? '';
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return undefined;
    return base.slice(dot + 1).toLowerCase();
  };
  return extract(pathPart) ?? (!isUrl ? extract(clean.split(/[?#]/, 1)[0] ?? '') : undefined);
}

/** True when `value` points to a supported bitmap image path (local filesystem or URL). */
export function isImageFilePath(value: string): boolean {
  const clean = stripMatchingQuotes(value);
  if (!clean || /[\u0000-\u001F\u007F]/.test(clean)) return false;
  if (/^(?:javascript|vbscript|data|blob):/i.test(clean)) return false;
  const ext = extensionOf(clean);
  return Boolean(ext && IMAGE_EXT_RE.test(ext));
}

/** True for data:image URIs, http(s) image links, or host image file paths. */
export function isRenderableImageRef(value: string): boolean {
  const clean = stripMatchingQuotes(value);
  if (!clean || /[\u0000-\u001F\u007F]/.test(clean)) return false;
  if (DATA_IMAGE_FULL_RE.test(clean)) return true;
  if (/^https?:\/\/\S+$/i.test(clean)) return true;
  if (/^(?:javascript|vbscript|data|blob):/i.test(clean)) return false;
  return isImageFilePath(clean);
}

function nonMediaInlineCodeRanges(source: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let i = 0;
  while (i < source.length) {
    if (source[i] !== '`') {
      i += 1;
      continue;
    }
    const run = /^`+/.exec(source.slice(i))![0];
    const close = source.indexOf(run, i + run.length);
    if (close < 0) {
      i += run.length;
      continue;
    }
    const inner = source.slice(i + run.length, close).trim();
    if (!/^MEDIA:/i.test(inner)) {
      ranges.push({ start: i, end: close + run.length });
    }
    i = close + run.length;
  }
  return ranges;
}

function insideRange(index: number, ranges: { start: number; end: number }[]): boolean {
  return ranges.some((r) => index >= r.start && index < r.end);
}

function matchMarkdownImageAt(
  source: string,
  index: number,
): { end: number; alt: string; src: string } | null {
  if (source[index] !== '!' || source[index + 1] !== '[') return null;
  const label = /^!\[((?:[^[\]\\]|\\.|\[[^\]]*\])*)\]/.exec(source.slice(index));
  if (!label || source[index + label[0].length] !== '(') return null;

  const hrefStart = index + label[0].length + 1;
  let depth = 1;
  let cursor = hrefStart;
  while (cursor < source.length && depth > 0) {
    const ch = source[cursor];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    cursor += 1;
  }
  if (depth !== 0) return null;

  const rawDest = source.slice(hrefStart, cursor - 1).trim();
  const titleMatch = /^(\S+)\s+["'][^"']*["']$/.exec(rawDest);
  const src = stripMatchingQuotes(titleMatch ? titleMatch[1] : rawDest);
  if (!isRenderableImageRef(src)) return null;

  return { end: cursor, alt: label[1].trim(), src };
}

/**
 * Split paragraph prose into alternating text spans, Markdown images `![alt](src)`,
 * and explicit Hermes image directives `MEDIA:<path>` while keeping non-image `MEDIA:`
 * files and inline code literals untouched.
 */
export function extractMediaSegments(text: string): MediaSegment[] {
  if (!text) return [];
  const masked = nonMediaInlineCodeRanges(text);
  const segments: MediaSegment[] = [];
  let textStart = 0;
  let i = 0;

  const pushText = (chunk: string) => {
    const cleaned = chunk.replace(/\n{3,}/g, '\n\n');
    if (!cleaned.trim()) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += cleaned;
    } else {
      segments.push({ type: 'text', text: cleaned.trim() });
    }
  };

  while (i < text.length) {
    if (insideRange(i, masked)) {
      i += 1;
      continue;
    }

    const mdImg = matchMarkdownImageAt(text, i);
    if (mdImg) {
      if (i > textStart) pushText(text.slice(textStart, i));
      segments.push({ type: 'image', alt: mdImg.alt, src: mdImg.src });
      i = mdImg.end;
      textStart = i;
      continue;
    }

    if (text[i] === '*' || text[i] === '_' || text[i] === '`' || text[i] === '"' || text[i] === "'" || text[i] === 'M' || text[i] === 'm') {
      MEDIA_DIRECTIVE_RE.lastIndex = i;
      const match = MEDIA_DIRECTIVE_RE.exec(text);
      if (match && match.index === i && match.groups?.value) {
        const rawValue = match.groups.value;
        const leadWrap = match.groups.leadWrap || '';
        const trailWrap = match.groups.trailWrap || '';
        const wasQuoted = /^["'`]/.test(rawValue);
        const unwrapped = stripMatchingQuotes(rawValue);
        const { path: cleanPath, suffix } = wasQuoted
          ? { path: unwrapped, suffix: '' }
          : splitTrailingPunctuation(unwrapped);

        if (isImageFilePath(cleanPath) && (!leadWrap || !trailWrap || leadWrap === trailWrap)) {
          if (i > textStart) pushText(text.slice(textStart, i));
          segments.push({ type: 'image', alt: imageLabelFromRef(cleanPath), src: cleanPath });
          if (suffix) pushText(suffix);
          i = i + match[0].length;
          textStart = i;
          continue;
        }
      }
    }

    i += 1;
  }

  if (textStart < text.length) pushText(text.slice(textStart));
  return segments;
}

/**
 * Extract standalone `data:image/...;base64,...` URIs (outside `![...](data:...)`)
 * and JSON image parts into clean image refs + residual text.
 */
export function extractEmbeddedDataImages(text: string): { cleanedText: string; images: string[] } {
  if (!text || !text.includes('data:image/')) return { cleanedText: text, images: [] };

  const images: string[] = [];
  let cursor = 0;
  let pieces = '';
  DATA_IMAGE_SCAN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = DATA_IMAGE_SCAN_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (start >= 2 && text.slice(start - 2, start) === '](') {
      continue;
    }

    let removeStart = start;
    let removeEnd = end;
    const prefixWindow = text.slice(Math.max(0, start - 96), start);
    const jsonOpen = JSON_IMAGE_OPEN_RE.exec(prefixWindow);
    if (jsonOpen) {
      const jsonClose = JSON_IMAGE_CLOSE_RE.exec(text.slice(end, end + 24));
      if (jsonClose) {
        removeStart = Math.max(0, start - 96) + jsonOpen.index;
        removeEnd = end + jsonClose[0].length;
      }
    }

    pieces += text.slice(cursor, removeStart);
    images.push(match[0]);
    cursor = removeEnd;
  }

  if (images.length === 0) return { cleanedText: text, images: [] };
  pieces += text.slice(cursor);
  return {
    cleanedText: pieces.replace(/\n{3,}/g, '\n\n').trim(),
    images: dedupeImages(images),
  };
}

/** Extract `@image:<path>` user attachment directives into image refs + clean text. */
export function extractUserImageDirectives(text: string): { cleanedText: string; images: string[] } {
  if (!text || !/@image:/i.test(text)) return { cleanedText: text, images: [] };

  const images: string[] = [];
  const cleaned = text.replace(USER_IMAGE_DIRECTIVE_RE, (full, lead: string, g1?: string, g2?: string, g3?: string, g4?: string) => {
    const raw = g1 || g2 || g3 || g4 || '';
    const candidate = stripMatchingQuotes(raw);
    if (!isRenderableImageRef(candidate)) return full;
    images.push(candidate);
    return lead === '\n' ? '\n' : '';
  });

  if (images.length === 0) return { cleanedText: text, images: [] };
  return {
    cleanedText: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
    images: dedupeImages(images),
  };
}

function collectJsonImages(value: unknown, out: string[]) {
  if (!value) return;
  if (typeof value === 'string') {
    for (const seg of extractMediaSegments(value)) {
      if (seg.type === 'image') out.push(seg.src);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectJsonImages(entry, out);
    return;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['image_data', 'media_tag', 'image', 'file_path', 'path', 'image_url', 'url']) {
      const candidate = obj[key];
      if (typeof candidate === 'string') {
        if (key === 'media_tag') {
          for (const seg of extractMediaSegments(candidate)) {
            if (seg.type === 'image') out.push(seg.src);
          }
        } else if (DATA_IMAGE_FULL_RE.test(candidate.trim()) || isImageFilePath(candidate)) {
          out.push(stripMatchingQuotes(candidate));
        } else if (key === 'image_url' && isRenderableImageRef(candidate)) {
          out.push(stripMatchingQuotes(candidate));
        }
      } else if (candidate && typeof candidate === 'object') {
        collectJsonImages(candidate, out);
      }
    }
  }
}

/** Extract rendered image references from tool call metadata / results. */
export function extractToolImages(meta?: {
  name?: string;
  detail?: string;
  args?: Record<string, unknown>;
}): string[] {
  if (!meta) return [];
  const out: string[] = [];

  if (meta.detail) {
    for (const seg of extractMediaSegments(meta.detail)) {
      if (seg.type === 'image') out.push(seg.src);
    }
    const { images: embedded } = extractEmbeddedDataImages(meta.detail);
    out.push(...embedded);

    const trimmed = meta.detail.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        collectJsonImages(JSON.parse(trimmed), out);
      } catch {
        // ignore non-JSON tool logs
      }
    }
  }

  return dedupeImages(out);
}

export function dedupeImages(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const trimmed = String(item || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function imageLabelFromRef(rawSrc: string, alt?: string): string {
  if (alt?.trim()) return alt.trim();
  const clean = stripMatchingQuotes(rawSrc);
  if (/^data:image\//i.test(clean)) return 'image';
  const stripped = clean.split(/[?#]/, 1)[0] ?? clean;
  const base = stripped.split(/[\\/]/).filter(Boolean).pop();
  return base || clean;
}

function authHeadersFor(conn?: MediaConnectionInfo | null): Record<string, string> | undefined {
  const token = conn?.token?.trim();
  if (!token) return undefined;
  if (conn?.authMode === 'none') return undefined;
  if (conn?.authMode === 'session') return { 'X-Hermes-Session-Token': token };
  return { Authorization: `Bearer ${token}` };
}

function safeOriginOf(url: string): string | null {
  try {
    return new URL(normalizeBaseUrl(url)).origin.toLowerCase();
  } catch {
    return null;
  }
}

function hostImagePath(src: string, conn?: MediaConnectionInfo | null): string | null {
  if (DATA_IMAGE_FULL_RE.test(src)) return null;
  if (/^https?:\/\//i.test(src)) {
    if (!conn?.baseUrl || safeOriginOf(src) !== safeOriginOf(conn.baseUrl)) return null;
    const url = new URL(src);
    const bridgePath = new URL(normalizeBaseUrl(conn.baseUrl)).pathname.replace(/\/$/, '');
    if (url.pathname !== `${bridgePath}/api/host/file`) return null;
    const path = url.searchParams.get('path');
    return path ? `/api/host/file?path=${encodeURIComponent(path)}` : null;
  }
  return isImageFilePath(src) ? `/api/host/file?path=${encodeURIComponent(src)}` : null;
}

/** Fetch a bridge image as an RN Image-compatible data URI, using the paired relay tunnel. */
export async function fetchRelayImageDataUri(
  rawSrc: string,
  conn?: MediaConnectionInfo | null,
  relayClient?: RelayClientConnection,
): Promise<string | null> {
  const path = hostImagePath(stripMatchingQuotes(rawSrc), conn);
  if (!path) return null;
  let relay = relayClient;
  if (!relay && conn?.gatewayId) {
    const { gatewayId, relayUrl, hostId, token } = conn;
    const active = getActiveRelayClient(gatewayId);
    if (relayUrl && hostId && token) {
      const options = { relayUrl, hostId, token, timeoutMs: 3500 };
      relay = active?.matches(options) ? active : await getOrOpenRelayClient(gatewayId, options);
    } else {
      relay = active;
    }
  }
  if (!relay) return null;
  const res = await relay.httpRequest({ method: 'GET', path, headers: authHeadersFor(conn) });
  const contentType = Object.entries(res.headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
  const mime = contentType?.split(';', 1)[0].trim().toLowerCase();
  if (res.status < 200 || res.status >= 300 || !mime || !/^image\/(png|jpe?g|gif|webp|bmp|x-ms-bmp)$/.test(mime)) return null;
  return `data:${mime};base64,${res.bodyBase64}`;
}

/** Convert an image ref (data URI, remote URL, or host filesystem path) into an authenticated RN Image source. */
export function resolveImageSource(
  rawSrc: string,
  conn?: MediaConnectionInfo | null,
  alt?: string,
): ResolvedImageSource | null {
  const clean = stripMatchingQuotes(rawSrc);
  if (!isRenderableImageRef(clean)) return null;
  const label = imageLabelFromRef(clean, alt);

  if (DATA_IMAGE_FULL_RE.test(clean)) {
    return { uri: clean, label, isRemoteUrl: false };
  }

  const relayPath = conn?.via === 'relay' ? hostImagePath(clean, conn) : null;
  if (relayPath) {
    return { uri: `hermes-file://${encodeURIComponent(clean)}`, label, isRemoteUrl: false, relayPath };
  }

  if (/^https?:\/\//i.test(clean)) {
    const headers = authHeadersFor(conn);
    const bridgeOrigin = conn?.baseUrl ? safeOriginOf(conn.baseUrl) : null;
    const srcOrigin = safeOriginOf(clean);
    return {
      uri: clean,
      ...(headers && bridgeOrigin && srcOrigin === bridgeOrigin
        && (!conn?.relayUrl || srcOrigin !== safeOriginOf(conn.relayUrl)) ? { headers } : {}),
      label,
      isRemoteUrl: true,
    };
  }

  const baseUrl = conn?.baseUrl ? normalizeBaseUrl(conn.baseUrl) : '';
  if (!baseUrl) {
    return {
      uri: `hermes-file://${encodeURIComponent(clean)}`,
      label,
      isRemoteUrl: false,
    };
  }

  const headers = authHeadersFor(conn);
  return {
    uri: `${baseUrl}/api/host/file?path=${encodeURIComponent(clean)}`,
    ...(headers ? { headers } : {}),
    label,
    isRemoteUrl: false,
  };
}
