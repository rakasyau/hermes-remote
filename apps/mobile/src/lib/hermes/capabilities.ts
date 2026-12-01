import { newId } from './rpc';
import type { RpcLike } from './sessionModel';

export type SkillItem = {
  name: string;
  identifier?: string;
  category: string;
  description: string;
  source?: string;
  trust?: string;
  installed?: boolean;
};

export type PluginItem = {
  key: string;
  name: string;
  version: string;
  description?: string;
  source?: string;
  enabled: boolean;
  canToggle?: boolean;
  tools: number;
  hooks: number;
  commands: number;
  error: string;
};

export type SkillInspectResult = {
  name: string;
  description?: string;
  source?: string;
  content: string;
  rawContent: string;
};

export type ParsedFrontmatter = {
  title?: string;
  description?: string;
  body: string;
};

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Extract frontmatter `name`/`description` and return the clean Markdown body. */
export function parseSkillFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { body: normalized.trim() };
  }
  const closeIdx = normalized.indexOf('\n---', 4);
  if (closeIdx < 0) {
    return { body: normalized.trim() };
  }

  const afterFence = closeIdx + 4;
  if (afterFence < normalized.length && normalized[afterFence] !== '\n') {
    return { body: normalized.trim() };
  }

  const headerLines = normalized.slice(4, closeIdx).split('\n');
  let title: string | undefined;
  let description: string | undefined;

  for (const line of headerLines) {
    const match = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = stripWrappingQuotes(match[2]);
    if (!val || val === '|' || val === '>') continue;
    if (key === 'name' && !title) title = val;
    else if (key === 'description' && !description) description = val;
  }

  const body = normalized.slice(afterFence).replace(/^\n+/, '').trim();
  return { title, description, body: body || normalized.trim() };
}

/** Normalize `skills.manage` responses across `list`, `search`, and `browse`. */
export function normalizeSkills(payload: any): SkillItem[] {
  const out: SkillItem[] = [];
  const raw = payload?.skills ?? payload?.items ?? payload?.results ?? [];

  const pushEntry = (entry: any, category = 'general') => {
    if (typeof entry === 'string') {
      const name = entry.trim();
      if (name) out.push({ name, category, description: '' });
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    const name = String(entry.name || entry.slug || entry.id || entry.identifier || '').trim();
    if (!name) return;
    const identifier = entry.identifier ? String(entry.identifier).trim() : undefined;
    out.push({
      name,
      ...(identifier ? { identifier } : {}),
      category: String(entry.category || entry.source || category || 'general'),
      description: String(entry.description || entry.summary || ''),
      source: entry.source ? String(entry.source) : undefined,
      trust: entry.trust ? String(entry.trust) : undefined,
      installed: typeof entry.installed === 'boolean' ? entry.installed : undefined,
    });
  };

  if (Array.isArray(raw)) {
    for (const item of raw) pushEntry(item);
  } else if (raw && typeof raw === 'object') {
    for (const [category, entries] of Object.entries(raw)) {
      if (Array.isArray(entries)) {
        for (const item of entries) pushEntry(item, category);
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Inspect either an installed skill (`learning.detail` first, hub fallback) or a Skills Hub entry. */
export async function inspectInstalledOrHubSkill(
  conn: RpcLike,
  skill: SkillItem,
  opts: { hubMode: boolean; profile?: string },
): Promise<SkillInspectResult> {
  const profileParam = opts.profile ? { profile: opts.profile } : {};

  if (!opts.hubMode) {
    // `learning.detail` (`LearningNodeParams`) takes only `{ id }` — no `profile` allowed.
    try {
      const detail = await conn.request('learning.detail', { id: skill.name }) as any;
      if (detail?.ok && typeof detail?.content === 'string' && detail.content.trim()) {
        const parsed = parseSkillFrontmatter(detail.content);
        return {
          name: parsed.title || String(detail.label || skill.name),
          description: parsed.description || skill.description || undefined,
          source: skill.source || skill.category,
          content: parsed.body || detail.content.trim(),
          rawContent: detail.content,
        };
      }
    } catch {
      // Older backends or non-learning skill fallback below
    }
  }

  const lookupQuery = skill.identifier || skill.name;
  const hubRes = await conn.request('skills.manage', {
    action: 'inspect',
    query: lookupQuery,
    ...profileParam,
  }) as any;

  const info = hubRes?.info && typeof hubRes.info === 'object' ? hubRes.info : hubRes ?? {};
  const rawPreview = String(
    info?.skill_md_preview
    || hubRes?.content
    || info?.description
    || skill.description
    || '',
  ).trim();
  const parsed = rawPreview ? parseSkillFrontmatter(rawPreview) : { body: '' };
  const tags = Array.isArray(info?.tags) && info.tags.length > 0
    ? `Tags: ${info.tags.join(', ')}\n\n`
    : '';
  const body = parsed.body ? `${tags}${parsed.body}`.trim() : (tags.trim() || '');

  return {
    name: String(info?.name || parsed.title || skill.name),
    description: String(info?.description || parsed.description || skill.description || '') || undefined,
    source: String(info?.source || skill.source || skill.category || '') || undefined,
    content: body,
    rawContent: rawPreview || body,
  };
}

export async function searchOrBrowseHubSkills(
  conn: RpcLike,
  query: string,
  profile?: string,
): Promise<SkillItem[]> {
  const profileParam = profile ? { profile } : {};
  const needle = query.trim();
  const res = await conn.request('skills.manage', {
    action: needle ? 'search' : 'browse',
    ...(needle ? { query: needle } : { page: 1, page_size: 25 }),
    ...profileParam,
  });
  return normalizeSkills(res);
}

export async function installHubSkill(
  conn: RpcLike,
  skill: SkillItem,
  profile?: string,
): Promise<any> {
  const profileParam = profile ? { profile } : {};
  return conn.request('skills.manage', {
    action: 'install',
    query: skill.identifier || skill.name,
    ...profileParam,
  });
}

function isPluginEnabled(row: any): boolean {
  if (typeof row?.enabled === 'boolean') return row.enabled;
  const status = String(row?.status || '').trim().toLowerCase();
  if (!status) return false;
  if (/not\s+enabled|disabled|inactive|\boff\b|error|failed/.test(status)) return false;
  return /^(enabled|active|loaded|bundled|on)\b/.test(status);
}

function normalizePluginRow(row: any): PluginItem {
  const key = String(row?.key || row?.name || '');
  const name = String(row?.name || row?.key || '');
  const tools = Array.isArray(row?.tools) ? row.tools.length : Number(row?.tools || 0);
  const source = row?.source ? String(row.source) : undefined;
  return {
    key,
    name,
    version: String(row?.version || ''),
    description: row?.description ? String(row.description) : undefined,
    source,
    enabled: isPluginEnabled(row),
    canToggle: source ? source !== 'bundled' : true,
    tools,
    hooks: Number(row?.hooks || 0),
    commands: Number(row?.commands || 0),
    error: String(row?.error || ''),
  };
}

export async function loadPluginsList(conn: RpcLike, profile?: string): Promise<PluginItem[]> {
  const profileParam = profile ? { profile } : {};
  let res: any;
  try {
    res = await conn.request('plugins.manage', { action: 'list', ...profileParam });
  } catch {
    res = await conn.request('plugins.list', {});
  }
  const rows = Array.isArray(res?.plugins) ? res.plugins : [];
  return rows.map(normalizePluginRow).filter((p: PluginItem) => Boolean(p.name));
}

export async function togglePluginState(
  conn: RpcLike,
  plugin: PluginItem,
  profile?: string,
): Promise<any> {
  const profileParam = profile ? { profile } : {};
  return conn.request('plugins.manage', {
    action: 'toggle',
    key: plugin.key,
    name: plugin.name,
    enable: !plugin.enabled,
    ...profileParam,
  });
}

export async function reloadMcpServers(conn: RpcLike): Promise<any> {
  // `ReloadMcpParams` forbids `profile` and needs `confirm: true` to execute directly.
  return conn.request('reload.mcp', { confirm: true });
}

export function buildCronSubmitParams(jobId: string, requestId = newId()) {
  // `CronRunParams` accepts strictly `{ job_id, request_id, extra_prompt }`.
  return {
    job_id: jobId,
    request_id: requestId,
    extra_prompt: null,
  };
}
