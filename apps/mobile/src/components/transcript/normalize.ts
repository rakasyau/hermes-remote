import { sanitizeTerminalText } from './ansi';
import { dedupeImages, extractToolImages, isRenderableImageRef } from '../../lib/hermes/media';
import type { ActivityMeta, ChatMessage } from '../../lib/hermes/types';
import type { Language } from '../../lib/i18nContext';

export type { ActivityMeta };

export type ToolStatus = 'running' | 'ok' | 'error';

export type ToolMeta = {
  /** Display name: the tool's own name, or its bridged label when one exists. */
  name: string;
  /** Argument preview (path, command, query); the gateway already truncates it. */
  context?: string;
  /** Full result text, when the snapshot or the `tool.complete` event carried it. */
  detail?: string;
  /** One-line result summary from the gateway, when it has one. */
  summary?: string;
  /** Raw arguments, when the row carried them. */
  args?: Record<string, unknown>;
  status?: ToolStatus;
  /** Wall-clock runtime of the call, in seconds. */
  durationS?: number;
  /** Image refs (URLs, data URIs, or host paths) returned by the tool call. */
  images?: string[];
};

/**
 * A transcript row. Assignable to `ChatMessage`, so the existing route keeps
 * compiling, but it also carries what the renderer needs to draw a reply the
 * way Desktop draws it: the tool card, the streaming caret, and a reason when a
 * row was dropped instead of drawn.
 */
export type TranscriptItem = ChatMessage & {
  /** Parsed tool presentation, present only on `role: 'tool'` rows. */
  tool?: ToolMeta;
  /** Display-only metadata the gateway stamps (model switch, skill invocation…). */
  displayKind?: string;
  /** Renderable image refs carried alongside this row. */
  images?: string[];
};

const ROLES = new Set(['user', 'assistant', 'tool', 'system']);

const IMAGE_PLACEHOLDER = '[gambar]';

function extractImageRef(part: Record<string, any>): string | null {
  const kind = String(part.type || '');
  if (kind !== 'image_url' && kind !== 'input_image' && kind !== 'image') return null;
  const raw = part.image_url;
  const candidate = typeof raw === 'object' && raw
    ? String(raw.url || '')
    : String(raw || part.image || part.url || '');
  const trimmed = candidate.trim();
  return trimmed && isRenderableImageRef(trimmed) ? trimmed : null;
}

/** Collect image refs carried on structured content parts. */
export function extractContentImages(content: unknown): string[] {
  if (!content) return [];
  const out: string[] = [];
  const inspect = (part: unknown) => {
    if (!part || typeof part !== 'object') return;
    const record = part as Record<string, any>;
    const ref = extractImageRef(record);
    if (ref) out.push(ref);
  };
  if (Array.isArray(content)) {
    for (const part of content) inspect(part);
  } else if (typeof content === 'object') {
    inspect(content);
    const inner = (content as Record<string, any>).content;
    if (Array.isArray(inner)) {
      for (const part of inner) inspect(part);
    }
  }
  return dedupeImages(out);
}

/** Flatten one structured content part list into display text. */
export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (!part || typeof part !== 'object') return '';
        const record = part as Record<string, any>;
        if (typeof record.text === 'string') return record.text;
        if (record.type === 'image_url' || record.type === 'image') return IMAGE_PLACEHOLDER;
        if (typeof record.content === 'string') return record.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') {
    const record = content as Record<string, any>;
    if (typeof record.text === 'string') return record.text;
    if (typeof record.content === 'string') return record.content;
    if (Array.isArray(record.content)) return contentToText(record.content);
  }
  return '';
}

function argPreview(args: Record<string, any> | undefined): string | undefined {
  if (!args) return undefined;
  if (typeof args.command === 'string' && args.command.trim()) return args.command.trim().slice(0, 120);
  if (typeof args.action === 'string' && args.action.trim() && typeof args.name === 'string' && args.name.trim()) {
    return `${args.action.trim()} · ${args.name.trim()}`.slice(0, 120);
  }
  for (const key of ['path', 'file_path', 'query', 'url', 'pattern', 'name', 'prompt', 'task', 'action', 'goal']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
  }
  return undefined;
}

function firstLine(value: string | undefined, maxLen = 110): string | undefined {
  if (!value) return undefined;
  const line = value.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
  if (!line) return undefined;
  return line.length > maxLen ? `${line.slice(0, maxLen - 1)}…` : line;
}

function milestoneLine(value: string | undefined): string | undefined {
  if (!value?.trimStart().startsWith('{')) return firstLine(value);
  try {
    const parsed = JSON.parse(value);
    const detail = [parsed.description, parsed.message, parsed.summary]
      .find((field) => typeof field === 'string' && field.trim());
    return firstLine(detail || (parsed.error ? String(parsed.error) : undefined));
  } catch {
    // Tool output can arrive before the JSON object is complete.
    return undefined;
  }
}

export function describeSkillOrMemoryTool(meta: ToolMeta | undefined, lang: Language): ActivityMeta | null {
  if (!meta) return null;
  const toolName = meta.name.toLowerCase().trim();
  const args = meta.args && typeof meta.args === 'object' ? (meta.args as Record<string, unknown>) : undefined;
  const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  const argName = typeof args?.name === 'string' ? args.name.trim() : '';
  const category = typeof args?.category === 'string' ? args.category.trim() : '';
  const target = typeof args?.target === 'string' ? args.target.trim() : '';
  const id = lang === 'id';
  const running = meta.status === 'running';
  const errored = meta.status === 'error';
  const tone: ActivityMeta['tone'] = errored ? 'error' : running ? 'info' : 'ok';
  const summaryDetail = meta.summary?.trimStart().startsWith('{')
    ? milestoneLine(meta.summary) ?? milestoneLine(meta.detail)
    : milestoneLine(meta.summary || meta.detail);

  if (toolName === 'skill_manage' || toolName === 'skills_manage') {
    const labelName = argName || category || meta.context;
    const isCreate = action === 'create';
    const isDelete = action === 'delete' || action === 'remove';
    const title = isCreate
      ? (running ? (id ? 'Membuat skill' : 'Creating skill') : errored ? (id ? 'Gagal membuat skill' : 'Skill creation failed') : (id ? 'Skill dibuat' : 'Created skill'))
      : isDelete
        ? (running ? (id ? 'Menghapus skill' : 'Removing skill') : errored ? (id ? 'Gagal menghapus skill' : 'Skill removal failed') : (id ? 'Skill dihapus' : 'Removed skill'))
        : (running ? (id ? 'Memperbarui skill' : 'Updating skill') : errored ? (id ? 'Gagal memperbarui skill' : 'Skill update failed') : (id ? 'Skill diperbarui' : 'Updated skill'));
    const detail = [labelName, summaryDetail].filter(Boolean).join(' · ') || undefined;
    return { kind: 'skill', tone, title, detail };
  }

  if (toolName === 'skill_view') {
    const labelName = argName || meta.context;
    const title = running
      ? (id ? 'Mengevaluasi skill' : 'Evaluating skill')
      : errored
        ? (id ? 'Gagal membaca skill' : 'Skill check failed')
        : (id ? 'Skill dievaluasi' : 'Evaluated skill');
    const detail = [labelName, summaryDetail].filter(Boolean).join(' · ') || undefined;
    return { kind: 'skill', tone, title, detail };
  }

  if (toolName === 'skills_list' || toolName === 'curator' || toolName === 'skill_curator') {
    const title = running
      ? (id ? 'Meninjau skill' : 'Reviewing skills')
      : errored
        ? (id ? 'Gagal meninjau skill' : 'Skill review failed')
        : (id ? 'Skill ditinjau' : 'Reviewed skills');
    const detail = [category || meta.context, summaryDetail].filter(Boolean).join(' · ') || undefined;
    return { kind: 'review', tone, title, detail };
  }

  if (toolName === 'memory') {
    const title = running
      ? (id ? 'Memperbarui memori' : 'Updating memory')
      : errored
        ? (id ? 'Gagal memperbarui memori' : 'Memory update failed')
        : action === 'remove'
          ? (id ? 'Memori dihapus' : 'Removed memory')
          : (id ? 'Memori disimpan' : 'Saved memory');
    const detail = [target || action || meta.context, summaryDetail].filter(Boolean).join(' · ') || undefined;
    return { kind: 'review', tone, title, detail };
  }

  return null;
}

/**
 * Read the `⚙ name: context` headline the chat route already builds for tool
 * rows, so history loaded by the current route renders as a card instead of a
 * sentence with a gear in front of it.
 */
export function parseToolHeadline(text: string): { name: string; context?: string } | null {
  const match = /^[⚙﹡*]\s*([^:\n]{1,80}?)(?::\s*(.*))?$/.exec(text.trim());
  if (!match) return null;
  return { name: match[1].trim(), context: match[2]?.trim() || undefined };
}

function toolFromRow(row: Record<string, any>): ToolMeta {
  const labels = Array.isArray(row.labels) ? row.labels : [];
  const label = labels.find((entry: any) => entry && typeof entry.text === 'string' && entry.text.trim());
  const name = String(label?.text || row.name || 'tool').trim();
  const detail = sanitizeTerminalText(contentToText(row.content ?? row.result));
  const args = row.args && typeof row.args === 'object' ? row.args : undefined;
  const images = dedupeImages([
    ...extractContentImages(row.content ?? row.result),
    ...extractToolImages({ name, detail, args }),
  ]);
  const summary = typeof row.summary === 'string' && row.summary.trim() ? row.summary.trim() : undefined;
  const durationS = typeof row.duration_s === 'number'
    ? row.duration_s
    : (typeof row.durationS === 'number' ? row.durationS : undefined);
  return {
    name,
    context: typeof row.context === 'string' && row.context.trim() ? row.context.trim() : argPreview(row.args),
    detail: detail || undefined,
    ...(summary ? { summary } : {}),
    ...(typeof durationS === 'number' ? { durationS } : {}),
    args,
    status: row.is_error === true ? 'error' : 'ok',
    ...(images.length ? { images } : {}),
  };
}

type NormalizeOptions = {
  streaming?: boolean;
  keyPrefix?: string;
};

/**
 * Turn one gateway row (a `session.resume` snapshot entry or a locally built
 * message) into a renderable item, or `null` when it should not be painted.
 *
 * Rows to drop: `display_kind: 'hidden'` scaffolding, unknown roles, and rows
 * whose text is empty after cleanup (the renderer would otherwise show an
 * empty bubble with only a role label).
 */
export function normalizeHistoryRow(
  row: unknown,
  index: number,
  options: NormalizeOptions = {},
): TranscriptItem | null {
  if (!row || typeof row !== 'object') return null;
  const record = row as Record<string, any>;
  const role = String(record.role || '');
  if (!ROLES.has(role)) return null;
  if (record.display_kind === 'hidden') return null;

  const key = `${options.keyPrefix ?? 'h'}-${index}`;

  if (role === 'tool') {
    const tool = toolFromRow(record);
    const text = `⚙ ${tool.name}${tool.context ? `: ${tool.context}` : ''}`;
    return { key, role: 'tool', text, tool, displayKind: record.display_kind ?? undefined };
  }

  const rawContent = record.text ?? record.content;
  const raw = contentToText(rawContent);
  const text = sanitizeTerminalText(raw);
  const rawReasoning = record.reasoning ?? record.reasoning_content;
  const reasoning = typeof rawReasoning === 'string'
    ? sanitizeTerminalText(rawReasoning).trim()
    : '';
  const activity = record.activity && typeof record.activity === 'object'
    ? (record.activity as ActivityMeta)
    : undefined;
  const images = dedupeImages([
    ...extractContentImages(record.content),
    ...(Array.isArray(record.images) ? record.images.map(String) : []),
  ]);
  if (!text.trim() && images.length === 0 && !activity) return null;

  return {
    key,
    role: role as TranscriptItem['role'],
    text,
    ...(options.streaming ? { streaming: true } : {}),
    displayKind: record.display_kind ?? undefined,
    ...(reasoning ? { reasoning } : {}),
    ...(activity ? { activity } : {}),
    ...(images.length ? { images } : {}),
  };
}

/** Normalize a whole snapshot; non-array input yields an empty list. */
export function normalizeHistoryRows(rows: unknown, options: NormalizeOptions = {}): TranscriptItem[] {
  if (!Array.isArray(rows)) return [];
  const items: TranscriptItem[] = [];
  rows.forEach((row, index) => {
    const item = normalizeHistoryRow(row, index, options);
    if (item) items.push(item);
  });
  return items;
}

/**
 * Read a live `tool.start` / `tool.complete` frame payload into tool metadata.
 * Returns `null` for any other event type so callers can switch on one value.
 */
export function toolMetaFromEvent(type: string, payload: any): ToolMeta | null {
  if (type !== 'tool.start' && type !== 'tool.complete') return null;
  const data = payload && typeof payload === 'object' ? payload : {};
  const name = String(data.name || 'tool');
  const context = typeof data.context === 'string' && data.context.trim()
    ? data.context.trim()
    : argPreview(data.args);

  if (type === 'tool.start') {
    return { name, context, status: 'running', args: data.args };
  }

  const errorText = typeof data.result === 'object' && data.result
    ? String((data.result as any).error || (data.result as any).message || '')
    : '';
  const isError = data.is_error === true || (data.is_error !== false && Boolean(errorText));
  const detail = sanitizeTerminalText(
    String(data.result_text || (typeof data.result === 'string' ? data.result : '') || errorText || ''),
  );
  const rawImagePath = typeof data.image_path === 'string' && isRenderableImageRef(data.image_path)
    ? [data.image_path.trim()]
    : [];
  const images = dedupeImages([
    ...rawImagePath,
    ...extractContentImages(data.result),
    ...extractToolImages({ name, detail, args: data.args }),
  ]);
  return {
    name,
    context,
    detail: detail || undefined,
    summary: typeof data.summary === 'string' && data.summary.trim() ? data.summary.trim() : undefined,
    args: data.args,
    status: isError ? 'error' : 'ok',
    durationS: typeof data.duration_s === 'number' ? data.duration_s : undefined,
    ...(images.length ? { images } : {}),
  };
}
