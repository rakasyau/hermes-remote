import { mutateWithFreshFences, type RpcLike } from './sessionModel.ts';

export type SessionItem = {
  sessionId: string;
  id: string;
  resolvedId: string;
  title: string;
  preview: string;
  lastReply: string;
  cwd: string | null;
  workspace: string | null;
  gitBranch: string | null;
  model: string | null;
  provider: string | null;
  source: string;
  startedAt: number;
  lastActiveAt: number;
  messageCount: number;
  running: boolean;
  live: boolean;
  pinned: boolean;
  archived: boolean;
  hidden: boolean;
  unread: boolean;
  revision: number | null;
  executionGeneration: number | null;
};

export type SessionFences = {
  revision: number;
  generation?: number;
  cwd?: string | null;
  title?: string | null;
  model?: string | null;
  provider?: string | null;
  archived?: boolean;
  pinned?: boolean;
};

export type SessionMutateTarget = {
  sessionId: string;
  expectedRevision?: number;
  expectedGeneration?: number;
  profile?: string;
};

export type ListSessionsOptions = {
  profile?: string;
  query?: string;
  cursor?: string | null;
  limit?: number;
  workspace?: string;
};

export type ListSessionsResult = {
  sessions: SessionItem[];
  nextCursor: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function requestId(prefix = 'm'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeSessionRow(raw: unknown, isLiveHint = false): SessionItem | null {
  const row = record(raw);
  const sessionId = str(row.resolved_id) || str(row.session_id) || str(row.id);
  if (!sessionId) return null;

  const cwd = str(row.cwd) || null;
  const workspace = str(row.workspace) || cwd;
  const running = Boolean(row.running);

  return {
    sessionId,
    id: str(row.id) || sessionId,
    resolvedId: str(row.resolved_id) || sessionId,
    title: str(row.title) || 'Sesi tanpa judul',
    preview: str(row.preview),
    lastReply: str(row.last_reply),
    cwd,
    workspace,
    gitBranch: str(row.git_branch) || null,
    model: str(row.model) || null,
    provider: str(row.provider) || null,
    source: str(row.source) || 'local',
    startedAt: numOrZero(row.started_at),
    lastActiveAt: numOrZero(row.last_active_at) || numOrZero(row.started_at),
    messageCount: numOrZero(row.message_count),
    running,
    live: isLiveHint || running,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    hidden: Boolean(row.hidden),
    unread: Boolean(row.unread),
    revision: numOrNull(row.revision),
    executionGeneration: numOrNull(row.execution_generation),
  };
}

export async function readSessionFences(
  rpc: RpcLike,
  sessionId: string,
  profile?: string,
): Promise<SessionFences> {
  const snap = record(await rpc.request('session.resume', {
    session_id: sessionId,
    omit_messages: true,
    ...(profile ? { profile } : {}),
  }));
  const info = record(snap.info);
  const revision = numOrNull(snap.revision) ?? numOrNull(info.revision) ?? 0;
  const generation = numOrNull(snap.execution_generation) ?? numOrNull(info.execution_generation) ?? undefined;

  return {
    revision,
    ...(generation !== undefined ? { generation } : {}),
    cwd: str(info.cwd) || str(snap.cwd) || null,
    title: str(info.title) || str(snap.title) || null,
    model: str(info.model) || str(snap.model) || null,
    provider: str(info.provider) || str(snap.provider) || null,
    archived: typeof info.archived === 'boolean' ? info.archived : typeof snap.archived === 'boolean' ? snap.archived : undefined,
    pinned: typeof info.pinned === 'boolean' ? info.pinned : typeof snap.pinned === 'boolean' ? snap.pinned : undefined,
  };
}

export async function mutateWithFences<T>(
  rpc: RpcLike,
  input: SessionMutateTarget & { requireGeneration?: boolean },
  run: (revision: number, generation: number | undefined) => Promise<T>,
): Promise<T> {
  let expectedRevision = input.expectedRevision;
  let expectedGeneration = input.expectedGeneration;
  if (expectedRevision === undefined || (input.requireGeneration && expectedGeneration === undefined)) {
    const fences = await readSessionFences(rpc, input.sessionId, input.profile);
    if (expectedRevision === undefined) expectedRevision = fences.revision;
    if (expectedGeneration === undefined) expectedGeneration = fences.generation;
  }

  return mutateWithFreshFences(
    rpc,
    {
      sessionId: input.sessionId,
      expectedRevision,
      expectedGeneration,
      profile: input.profile,
    },
    run,
  );
}

async function runSessionMutate(
  rpc: RpcLike,
  target: SessionMutateTarget & { requireGeneration?: boolean },
  operation: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return mutateWithFences(rpc, target, async (revision, generation) => {
    const params: Record<string, unknown> = {
      session_id: target.sessionId,
      request_id: requestId(),
      expected_revision: revision,
      operation,
      payload,
      ...(typeof generation === 'number' && Number.isFinite(generation) ? { expected_generation: generation } : {}),
      ...(target.profile ? { profile: target.profile } : {}),
    };
    return record(await rpc.request('session.mutate', params));
  });
}

export async function listAllSessions(
  rpc: RpcLike,
  options: ListSessionsOptions = {},
): Promise<ListSessionsResult> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const query = options.query?.trim();
  const workspace = options.workspace?.trim();
  const shared: Record<string, unknown> = {
    picker: true,
    include_hidden: false,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(query ? { query } : {}),
    ...(workspace ? { workspace } : {}),
  };

  const livePromise = options.cursor
    ? Promise.resolve(null)
    : rpc.request('session.list', { ...shared, scope: 'live', limit: 100 }).catch(() => null);

  const storedPromise = rpc.request('session.list', {
    ...shared,
    scope: 'stored',
    limit,
    ...(options.cursor ? { cursor: options.cursor } : {}),
  });

  const [liveRaw, storedRaw] = await Promise.all([livePromise, storedPromise]);
  const livePayload = record(liveRaw);
  const storedPayload = record(storedRaw);

  const byId = new Map<string, SessionItem>();
  for (const item of Array.isArray(storedPayload.sessions) ? storedPayload.sessions : []) {
    const normalized = normalizeSessionRow(item, false);
    if (normalized) byId.set(normalized.sessionId, normalized);
  }

  for (const item of Array.isArray(livePayload.sessions) ? livePayload.sessions : []) {
    const liveRow = normalizeSessionRow(item, true);
    if (!liveRow) continue;
    const prev = byId.get(liveRow.sessionId);
    if (!prev) {
      byId.set(liveRow.sessionId, liveRow);
      continue;
    }
    byId.set(liveRow.sessionId, {
      ...prev,
      ...liveRow,
      preview: liveRow.preview || prev.preview,
      lastReply: liveRow.lastReply || prev.lastReply,
      title: liveRow.title !== 'Sesi tanpa judul' ? liveRow.title : prev.title,
      pinned: liveRow.pinned || prev.pinned,
      archived: liveRow.archived || prev.archived,
      lastActiveAt: Math.max(liveRow.lastActiveAt, prev.lastActiveAt),
      messageCount: Math.max(liveRow.messageCount, prev.messageCount),
      live: true,
    });
  }

  const sessions = [...byId.values()].sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.lastActiveAt - a.lastActiveAt;
  });

  return {
    sessions,
    nextCursor: str(storedPayload.next_cursor) || null,
  };
}

export async function renameSession(
  rpc: RpcLike,
  input: SessionMutateTarget & { title: string },
): Promise<Record<string, unknown>> {
  const title = input.title.trim();
  if (!title) throw new Error('Judul sesi tidak boleh kosong.');
  try {
    return await runSessionMutate(rpc, input, 'rename', { title });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error ?? '');
    if (/unsupported|unknown.*operation|invalid.*operation|method not found/i.test(msg)) {
      return record(await rpc.request('session.title', {
        session_id: input.sessionId,
        title,
        ...(input.profile ? { profile: input.profile } : {}),
      }));
    }
    throw error;
  }
}

export async function togglePinSession(
  rpc: RpcLike,
  input: SessionMutateTarget & { pinned: boolean },
): Promise<Record<string, unknown>> {
  return runSessionMutate(rpc, input, 'sidebar', { pinned: input.pinned });
}

export async function archiveSession(
  rpc: RpcLike,
  input: SessionMutateTarget & { archived: boolean },
): Promise<Record<string, unknown>> {
  return runSessionMutate(rpc, input, 'archive', { archived: input.archived });
}

export async function moveSessionWorkspace(
  rpc: RpcLike,
  input: SessionMutateTarget & { cwd: string },
): Promise<Record<string, unknown>> {
  const cwd = input.cwd.trim();
  if (!cwd) throw new Error('Folder workspace tidak boleh kosong.');
  return runSessionMutate(rpc, { ...input, requireGeneration: true }, 'workspace', { cwd });
}

export async function branchSession(
  rpc: RpcLike,
  input: SessionMutateTarget & { title?: string },
): Promise<{ branchedSessionId: string; raw: Record<string, unknown> }> {
  const payload: Record<string, unknown> = {};
  if (input.title?.trim()) payload.title = input.title.trim();
  const raw = await runSessionMutate(rpc, { ...input, requireGeneration: true }, 'branch', payload);
  const branchedSessionId = str(raw.branched_session_id) || str(raw.session_id);
  if (!branchedSessionId) throw new Error('Gateway tidak mengembalikan ID sesi cabang.');
  return { branchedSessionId, raw };
}

export async function compressSession(
  rpc: RpcLike,
  input: SessionMutateTarget,
): Promise<Record<string, unknown>> {
  return runSessionMutate(rpc, { ...input, requireGeneration: true }, 'compress', {});
}

export async function resetSession(
  rpc: RpcLike,
  input: SessionMutateTarget,
): Promise<Record<string, unknown>> {
  return runSessionMutate(rpc, { ...input, requireGeneration: true }, 'reset', {});
}

export async function deleteSession(
  rpc: RpcLike,
  input: SessionMutateTarget,
): Promise<Record<string, unknown>> {
  return runSessionMutate(rpc, { ...input, requireGeneration: true }, 'delete', {});
}
