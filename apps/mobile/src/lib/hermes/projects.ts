/**
 * Hermes project workspace client.
 *
 * Wire contract taken from the installed gateway
 * (`tui_gateway/contracts/projects_pets.py` + `contracts/sessions.py`):
 * - `projects.list` / `projects.create` / `projects.update` / `projects.set_active`
 * - `projects.tree` (overview: project -> repo -> lane, counts, preview sessions)
 * - `projects.project_sessions` (hydrated lanes for one project)
 * - `session.create` with `cwd` + `cwd_explicit` links a new session to a project
 *   (a project owns sessions by folder prefix, so cwd is the link).
 *
 * Deliberately dependency-free (no React Native, no storage) so it can run under
 * plain Node for tests and smoke scripts.
 */

export type RpcLike = {
  request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
};

export type ProjectErrorKind =
  | 'unsupported'
  | 'duplicate'
  | 'missing-project'
  | 'invalid-input'
  | 'picker-unavailable'
  | 'failed';

export class ProjectError extends Error {
  readonly kind: ProjectErrorKind;
  readonly cause?: unknown;

  constructor(kind: ProjectErrorKind, message: string, cause?: unknown) {
    super(message);
    this.name = 'ProjectError';
    this.kind = kind;
    this.cause = cause;
  }
}

export type ProjectFolder = { path: string; label: string | null; isPrimary: boolean };

export type ProjectRow = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  primaryPath: string | null;
  archived: boolean;
  createdAt: number;
  folders: ProjectFolder[];
};

export type ProjectSession = {
  sessionId: string;
  title: string;
  preview: string;
  lastActive: number;
  messageCount: number;
  cwd: string;
  laneId: string | null;
  laneLabel: string | null;
  repoPath: string | null;
  repoLabel: string | null;
  gitBranch: string | null;
  model: string | null;
};

export type ProjectLane = {
  id: string;
  label: string;
  path: string | null;
  isMain: boolean;
  isKanban: boolean;
  isGit: boolean;
  sessions: ProjectSession[];
};

export type ProjectRepo = {
  id: string;
  label: string;
  path: string | null;
  sessionCount: number;
  lanes: ProjectLane[];
};

export type ProjectNode = {
  id: string;
  name: string;
  path: string | null;
  color: string | null;
  icon: string | null;
  isAuto: boolean;
  isHome: boolean;
  sessionCount: number;
  lastActive: number;
  repos: ProjectRepo[];
  previews: ProjectSession[];
  sessionIds: string[];
};

export type ProjectTree = {
  projects: ProjectNode[];
  activeId: string | null;
  scopedSessionIds: string[];
};

export const HOME_PROJECT_ID = '__no_project__';

const str = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value));
const num = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const record = (value: unknown): Record<string, any> => (value && typeof value === 'object' ? value as Record<string, any> : {});

function classify(error: unknown): ProjectError {
  if (error instanceof ProjectError) return error;
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/unknown method|method not found|-32601|not supported|unsupported/i.test(raw)) {
    return new ProjectError(
      'unsupported',
      'Gateway Hermes ini belum mendukung proyek. Perbarui Hermes di komputer lalu coba lagi.',
      error,
    );
  }
  if (/already belongs to project|duplicate/i.test(raw)) {
    return new ProjectError('duplicate', 'Folder itu sudah dipakai proyek lain. Buka proyek tersebut atau pilih folder lain.', error);
  }
  if (/no such project|5062/i.test(raw)) {
    return new ProjectError('missing-project', 'Proyek tidak ditemukan di komputer. Muat ulang daftar proyek.', error);
  }
  return new ProjectError('failed', raw || 'Permintaan proyek gagal.', error);
}

async function call(rpc: RpcLike, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<any> {
  try {
    return await rpc.request(method, params, timeoutMs);
  } catch (error) {
    throw classify(error);
  }
}

// ── wire normalization ────────────────────────────────────────────────────────────────────────

export function normalizeSessionRow(raw: unknown, lane?: { id?: string; label?: string; repoPath?: string; repoLabel?: string }): ProjectSession {
  const row = record(raw);
  return {
    sessionId: str(row.id ?? row.session_id ?? row.sessionId),
    title: str(row.title),
    preview: str(row.preview),
    lastActive: num(row.last_active ?? row.lastActive ?? row.started_at ?? row.startedAt),
    messageCount: num(row.message_count ?? row.messageCount),
    cwd: str(row.cwd),
    laneId: lane?.id ?? null,
    laneLabel: lane?.label ?? null,
    repoPath: lane?.repoPath ?? null,
    repoLabel: lane?.repoLabel ?? null,
    gitBranch: str(row.git_branch ?? row.gitBranch) || null,
    model: str(row.model) || null,
  };
}

export function normalizeProjectNode(raw: unknown): ProjectNode {
  const node = record(raw);
  const repos: ProjectRepo[] = (Array.isArray(node.repos) ? node.repos : []).map((entry: unknown) => {
    const repo = record(entry);
    const repoPath = str(repo.path) || null;
    const lanes: ProjectLane[] = (Array.isArray(repo.groups) ? repo.groups : []).map((groupRaw: unknown) => {
      const group = record(groupRaw);
      const lane = {
        id: str(group.id),
        label: str(group.label),
        path: str(group.path) || null,
        isMain: Boolean(group.isMain),
        isKanban: Boolean(group.isKanban),
        isGit: group.isGit !== false,
        sessions: [] as ProjectSession[],
      };
      lane.sessions = (Array.isArray(group.sessions) ? group.sessions : []).map((session: unknown) =>
        normalizeSessionRow(session, { id: lane.id, label: lane.label, repoPath: repoPath ?? undefined, repoLabel: str(repo.label) }));
      return lane;
    });
    return {
      id: str(repo.id) || repoPath || '',
      label: str(repo.label) || baseName(repoPath || ''),
      path: repoPath,
      sessionCount: num(repo.sessionCount, lanes.reduce((sum, lane) => sum + lane.sessions.length, 0)),
      lanes,
    };
  });
  return {
    id: str(node.id),
    name: str(node.label ?? node.name) || str(node.id),
    path: str(node.path) || null,
    color: str(node.color) || null,
    icon: str(node.icon) || null,
    isAuto: Boolean(node.isAuto),
    isHome: Boolean(node.isNoProject) || str(node.id) === HOME_PROJECT_ID,
    sessionCount: num(node.sessionCount),
    lastActive: num(node.lastActive),
    repos,
    previews: (Array.isArray(node.previewSessions) ? node.previewSessions : []).map((session: unknown) => normalizeSessionRow(session)),
    sessionIds: (Array.isArray(node.sessionIds) ? node.sessionIds : []).map(str).filter(Boolean),
  };
}

// ── reads ────────────────────────────────────────────────────────────────────────────────────

export async function loadProjectTree(
  rpc: RpcLike,
  options: { previewLimit?: number; sessionLimit?: number; profile?: string } = {},
): Promise<ProjectTree> {
  const params: Record<string, unknown> = {
    preview_limit: Math.max(1, Math.min(options.previewLimit ?? 3, 50)),
    session_limit: Math.max(1, Math.min(options.sessionLimit ?? 2000, 10000)),
  };
  if (options.profile) params.profile = options.profile;
  const payload = record(await call(rpc, 'projects.tree', params));
  return {
    projects: (Array.isArray(payload.projects) ? payload.projects : []).map(normalizeProjectNode).filter((node) => node.id),
    activeId: str(payload.active_id) || null,
    scopedSessionIds: (Array.isArray(payload.scoped_session_ids) ? payload.scoped_session_ids : []).map(str),
  };
}

export async function loadProjects(rpc: RpcLike, profile?: string): Promise<{ projects: ProjectRow[]; activeId: string | null }> {
  const payload = record(await call(rpc, 'projects.list', profile ? { profile } : {}));
  return {
    projects: (Array.isArray(payload.projects) ? payload.projects : []).map((entry: unknown) => {
      const row = record(entry);
      const folders: ProjectFolder[] = (Array.isArray(row.folders) ? row.folders : []).map((folderRaw: unknown) => {
        const folder = record(folderRaw);
        return { path: str(folder.path), label: str(folder.label) || null, isPrimary: Boolean(folder.is_primary) };
      });
      return {
        id: str(row.id),
        slug: str(row.slug),
        name: str(row.name),
        description: str(row.description) || null,
        icon: str(row.icon) || null,
        color: str(row.color) || null,
        primaryPath: str(row.primary_path) || folders.find((folder) => folder.isPrimary)?.path || folders[0]?.path || null,
        archived: Boolean(row.archived),
        createdAt: num(row.created_at),
        folders,
      };
    }).filter((row) => row.id),
    activeId: str(payload.active_id) || null,
  };
}

export type ProjectSessionsResult = {
  project: ProjectNode | null;
  sessions: ProjectSession[];
  total: number;
};

export async function loadProjectSessions(
  rpc: RpcLike,
  projectId: string,
  options: { sessionLimit?: number; profile?: string } = {},
): Promise<ProjectSessionsResult> {
  const params: Record<string, unknown> = {
    project_id: projectId,
    session_limit: Math.max(1, Math.min(options.sessionLimit ?? 5000, 10000)),
  };
  if (options.profile) params.profile = options.profile;
  const payload = record(await call(rpc, 'projects.project_sessions', params));
  const project = payload.project ? normalizeProjectNode(payload.project) : null;
  if (!project) return { project: null, sessions: [], total: 0 };

  const byId = new Map<string, ProjectSession>();
  for (const repo of project.repos) {
    for (const lane of repo.lanes) {
      for (const session of lane.sessions) {
        if (!session.sessionId) continue;
        const previous = byId.get(session.sessionId);
        if (!previous || session.lastActive >= previous.lastActive) byId.set(session.sessionId, session);
      }
    }
  }
  // A project whose lanes came back empty still has preview rows; never lose them.
  if (byId.size === 0) {
    for (const session of project.previews) if (session.sessionId) byId.set(session.sessionId, session);
  }
  const sessions = [...byId.values()].sort((a, b) => b.lastActive - a.lastActive);
  return { project, sessions, total: Math.max(project.sessionCount, sessions.length) };
}

// ── writes ───────────────────────────────────────────────────────────────────────────────────

export type CreateProjectInput = {
  name: string;
  folders: string[];
  /** Also make the new project the profile's active project. */
  use?: boolean;
  description?: string;
  color?: string;
  icon?: string;
  profile?: string;
};

export async function createProject(rpc: RpcLike, input: CreateProjectInput): Promise<ProjectRow> {
  const name = input.name.trim();
  const folders = [...new Set(input.folders.map((folder) => folder.trim()).filter(Boolean))];
  if (!name) throw new ProjectError('invalid-input', 'Nama proyek tidak boleh kosong.');
  if (folders.length === 0) throw new ProjectError('invalid-input', 'Pilih minimal satu folder proyek.');

  const params: Record<string, unknown> = { name, folders };
  if (input.use) params.use = true;
  if (input.description?.trim()) params.description = input.description.trim();
  if (input.color) params.color = input.color;
  if (input.icon) params.icon = input.icon;
  if (input.profile) params.profile = input.profile;

  const payload = record(await call(rpc, 'projects.create', params));
  const project = record(payload.project);
  if (!project.id) throw new ProjectError('failed', 'Gateway tidak mengembalikan proyek baru.');

  const stored = await loadProjects(rpc, input.profile).catch(() => null);
  const row = stored?.projects.find((entry) => entry.id === str(project.id));
  return row ?? {
    id: str(project.id),
    slug: str(project.slug),
    name: str(project.name) || name,
    description: str(project.description) || null,
    icon: str(project.icon) || null,
    color: str(project.color) || null,
    primaryPath: str(project.primary_path) || folders[0],
    archived: Boolean(project.archived),
    createdAt: num(project.created_at),
    folders: (Array.isArray(project.folders) ? project.folders : []).map((folderRaw: unknown) => {
      const folder = record(folderRaw);
      return { path: str(folder.path), label: str(folder.label) || null, isPrimary: Boolean(folder.is_primary) };
    }),
  };
}

export async function setActiveProject(rpc: RpcLike, projectId: string | null, profile?: string): Promise<string | null> {
  const params: Record<string, unknown> = { id: projectId };
  if (profile) params.profile = profile;
  const payload = record(await call(rpc, 'projects.set_active', params));
  return str(payload.active_id) || null;
}

export async function deleteProject(rpc: RpcLike, projectId: string, profile?: string): Promise<void> {
  const params: Record<string, unknown> = { id: projectId };
  if (profile) params.profile = profile;
  await call(rpc, 'projects.delete', params);
}

export async function archiveProject(rpc: RpcLike, projectId: string, restore = false, profile?: string): Promise<void> {
  const params: Record<string, unknown> = { id: projectId, restore };
  if (profile) params.profile = profile;
  await call(rpc, 'projects.archive', params);
}

export async function addProjectFolder(
  rpc: RpcLike,
  projectId: string,
  path: string,
  options: { label?: string; isPrimary?: boolean; profile?: string } = {},
): Promise<void> {
  const clean = path.trim();
  if (!clean) throw new ProjectError('invalid-input', 'Path folder tidak boleh kosong.');
  const params: Record<string, unknown> = { id: projectId, path: clean };
  if (options.label?.trim()) params.label = options.label.trim();
  if (options.isPrimary !== undefined) params.is_primary = options.isPrimary;
  if (options.profile) params.profile = options.profile;
  await call(rpc, 'projects.add_folder', params);
}

export async function removeProjectFolder(
  rpc: RpcLike,
  projectId: string,
  path: string,
  profile?: string,
): Promise<void> {
  const clean = path.trim();
  if (!clean) throw new ProjectError('invalid-input', 'Path folder tidak boleh kosong.');
  const params: Record<string, unknown> = { id: projectId, path: clean };
  if (profile) params.profile = profile;
  await call(rpc, 'projects.remove_folder', params);
}

export type NewSessionInput = {
  /** Project primary path. A project owns sessions by cwd prefix, so this is the link. */
  cwd: string;
  title?: string;
  model?: string;
  provider?: string;
  profile?: string;
};

export type GeneralSessionInput = {
  cwd?: string | null;
  title?: string;
  model?: string;
  provider?: string;
  profile?: string;
};

export type NewSessionResult = { sessionId: string; storedSessionId: string };

function nextRequestId(prefix = 's'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const MOBILE_CLIENT = { name: 'hermes-remote', version: '0.1.0', kind: 'mobile' } as const;

export async function createGeneralSession(rpc: RpcLike, input: GeneralSessionInput = {}): Promise<NewSessionResult> {
  const params: Record<string, unknown> = {
    source: 'gui',
    request_id: nextRequestId('s'),
    client: MOBILE_CLIENT,
  };
  const cwd = input.cwd?.trim();
  if (cwd) {
    params.cwd = cwd;
    params.cwd_explicit = true;
  }
  if (input.title?.trim()) params.title = input.title.trim();
  if (input.model) params.model = input.model;
  if (input.provider) params.provider = input.provider;
  if (input.profile) params.profile = input.profile;

  const payload = record(await call(rpc, 'session.create', params, 60000));
  const sessionId = str(payload.session_id);
  if (!sessionId) throw new ProjectError('failed', 'session.create tidak mengembalikan session_id.');
  return { sessionId, storedSessionId: str(payload.stored_session_id) || sessionId };
}

export async function createSessionInProject(rpc: RpcLike, input: NewSessionInput): Promise<NewSessionResult> {
  const cwd = input.cwd.trim();
  if (!cwd) throw new ProjectError('invalid-input', 'Folder proyek belum dipilih, jadi sesi belum bisa dibuat.');
  return createGeneralSession(rpc, { ...input, cwd });
}

// ── pure helpers (UI state) ──────────────────────────────────────────────────────────────────

export function baseName(path: string): string {
  const segments = String(path || '').split(/[/\\]/).filter(Boolean);
  return segments.length ? segments[segments.length - 1] : str(path);
}

function isWindowsPath(path: string): boolean {
  return /^[a-zA-Z]:[/\\]/.test(path) || path.startsWith('\\\\') || path.startsWith('//');
}

/** Comparison key: separator-agnostic, case-insensitive only for Windows-style paths. */
export function pathKey(path: string): string {
  const raw = String(path || '').trim().replace(/[/\\]+/g, '/').replace(/\/+$/, '');
  return isWindowsPath(raw) ? raw.toLowerCase() : raw;
}

export function isUnderPath(parent: string, child: string): boolean {
  const base = pathKey(parent);
  const target = pathKey(child);
  if (!base || !target) return false;
  if (target === base) return true;
  return target.startsWith(`${base}/`);
}

/** Longest owning path wins; the synthetic Home bucket never claims a directory. */
export function projectForPath(nodes: ProjectNode[], cwd: string): string | null {
  const target = pathKey(cwd);
  if (!target) return null;
  let bestId: string | null = null;
  let bestLength = -1;
  for (const node of nodes) {
    if (node.isHome) continue;
    const candidates = [node.path, ...node.repos.flatMap((repo) => [repo.path, ...repo.lanes.map((lane) => lane.path)])];
    for (const candidate of candidates) {
      const key = pathKey(candidate || '');
      if (!key || key.length <= bestLength) continue;
      if (isUnderPath(key, target)) {
        bestLength = key.length;
        bestId = node.id;
      }
    }
  }
  return bestId;
}

export function projectSessionPath(node: ProjectNode | null | undefined): string | null {
  if (!node) return null;
  const fromRepo = node.repos.find((repo) => repo.path)?.path;
  if (node.path) return node.path;
  if (fromRepo) return fromRepo;
  return node.repos.flatMap((repo) => repo.lanes).find((lane) => lane.path)?.path ?? null;
}

export type Page<T> = {
  items: T[];
  page: number;
  pageCount: number;
  hasPrev: boolean;
  hasNext: boolean;
  total: number;
};

export function paginate<T>(rows: T[], page: number, pageSize: number): Page<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.max(0, Math.min(Math.floor(page) || 0, pageCount - 1));
  return {
    items: rows.slice(current * size, current * size + size),
    page: current,
    pageCount,
    hasPrev: current > 0,
    hasNext: current < pageCount - 1,
    total,
  };
}

export function filterSessions(rows: ProjectSession[], query: string): ProjectSession[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => [row.title, row.preview, row.cwd, row.laneLabel, row.repoLabel, row.gitBranch]
    .some((field) => (field || '').toLowerCase().includes(needle)));
}

export function searchProjects(nodes: ProjectNode[], query: string): ProjectNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  return nodes.filter((node) => [node.name, node.path, ...node.repos.flatMap((repo) => [repo.label, repo.path])]
    .some((field) => (field || '').toLowerCase().includes(needle)));
}

export type FolderDraft = { name: string; folders: string[] };

/**
 * One behavior for "a folder was picked": de-duplicate Windows-equivalent paths and,
 * when the user has not typed a name yet, name the project after the folder
 * (the same courtesy the Desktop dialog gives).
 */
export function addFolderToDraft(draft: FolderDraft, picked: string): FolderDraft {
  const path = picked.trim();
  if (!path) return draft;
  if (draft.folders.some((folder) => pathKey(folder) === pathKey(path))) return draft;
  return {
    folders: [...draft.folders, path],
    name: draft.name.trim() ? draft.name : baseName(path),
  };
}

export function removeFolderFromDraft(draft: FolderDraft, path: string): FolderDraft {
  return { ...draft, folders: draft.folders.filter((folder) => pathKey(folder) !== pathKey(path)) };
}
