/**
 * Project workspace tests — run with:
 *   node --no-warnings --test tests/projects.test.mts
 *
 * These exercise the real client module against a fake gateway transport, so
 * every assertion is about the wire params we send and the shapes we accept,
 * not about a mock's own behavior.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addFolderToDraft,
  createGeneralSession,
  createProject,
  createSessionInProject,
  filterSessions,
  loadProjectSessions,
  loadProjectTree,
  loadProjects,
  paginate,
  projectForPath,
  projectSessionPath,
  removeFolderFromDraft,
  searchProjects,
  setActiveProject,
  ProjectError,
  type ProjectNode,
  type RpcLike,
} from '../src/lib/hermes/projects.ts';

type Call = { method: string; params: Record<string, unknown> };

function fakeRpc(result: unknown | ((method: string, params: Record<string, unknown>) => unknown)) {
  const calls: Call[] = [];
  const rpc: RpcLike = {
    async request(method, params = {}) {
      calls.push({ method, params });
      if (typeof result === 'function') return (result as (m: string, p: Record<string, unknown>) => unknown)(method, params);
      return result;
    },
  };
  return { rpc, calls };
}

const treePayload = {
  projects: [
    {
      id: 'p_alpha',
      label: 'Alpha',
      path: 'C:\\kerja\\alpha',
      color: '#3b82f6',
      isAuto: false,
      sessionCount: 4,
      lastActive: 1_760_000_000,
      repos: [
        {
          id: 'C:\\kerja\\alpha',
          label: 'alpha',
          path: 'C:\\kerja\\alpha',
          sessionCount: 4,
          groups: [
            {
              id: 'C:\\kerja\\alpha::branch::main',
              label: 'main',
              path: 'C:\\kerja\\alpha',
              isMain: true,
              sessions: [
                { id: 's_1', title: 'Perbaiki login', last_active: 20, message_count: 6, cwd: 'C:\\kerja\\alpha' },
                { id: 's_2', title: 'Rapikan sidebar', last_active: 10, message_count: 2, cwd: 'C:\\kerja\\alpha\\src' },
              ],
            },
          ],
        },
      ],
      previewSessions: [{ id: 's_1', title: 'Perbaiki login', last_active: 20 }],
      sessionIds: ['s_1', 's_2', 's_3', 's_4'],
    },
    {
      id: '__no_project__',
      label: 'Home',
      path: null,
      isNoProject: true,
      sessionCount: 1,
      repos: [],
      previewSessions: [{ id: 's_home', title: 'Catatan', last_active: 5 }],
      sessionIds: ['s_home'],
    },
  ],
  active_id: 'p_alpha',
  scoped_session_ids: ['s_1', 's_2', 's_3', 's_4', 's_home'],
};

test('loadProjectTree asks for a bounded preview and normalizes nodes', async () => {
  const { rpc, calls } = fakeRpc(treePayload);

  const tree = await loadProjectTree(rpc, { previewLimit: 3, sessionLimit: 2000 });

  assert.deepEqual(calls[0], {
    method: 'projects.tree',
    params: { preview_limit: 3, session_limit: 2000 },
  });
  assert.equal(tree.activeId, 'p_alpha');
  assert.equal(tree.projects.length, 2);
  assert.equal(tree.projects[0].name, 'Alpha');
  assert.equal(tree.projects[0].sessionCount, 4);
  assert.equal(tree.projects[0].sessionIds.length, 4);
  assert.equal(tree.projects[1].isHome, true);
});

test('loadProjectTree turns an unsupported gateway into an actionable error', async () => {
  const { rpc } = fakeRpc(() => {
    throw new Error('unknown method: projects.tree');
  });

  await assert.rejects(loadProjectTree(rpc), (error: unknown) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.kind, 'unsupported');
    assert.match(error.message, /belum mendukung proyek/i);
    return true;
  });
});

test('loadProjects returns the stored rows and active id', async () => {
  const { rpc, calls } = fakeRpc({
    projects: [
      {
        id: 'p_alpha',
        slug: 'alpha',
        name: 'Alpha',
        created_at: 1,
        folders: [{ path: 'C:\\kerja\\alpha', is_primary: true }],
      },
    ],
    active_id: 'p_alpha',
  });

  const result = await loadProjects(rpc);

  assert.equal(calls[0].method, 'projects.list');
  assert.equal(result.projects[0].folders[0].path, 'C:\\kerja\\alpha');
  assert.equal(result.activeId, 'p_alpha');
});

test('createProject trims the name and forwards folders as the workspace list', async () => {
  const { rpc, calls } = fakeRpc({ project: { id: 'p_new', slug: 'baru', name: 'Baru', created_at: 9, folders: [] } });

  const project = await createProject(rpc, {
    name: '  Baru  ',
    folders: ['C:\\kerja\\baru'],
    use: true,
  });

  assert.equal(project.id, 'p_new');
  assert.deepEqual(calls[0], {
    method: 'projects.create',
    params: { name: 'Baru', folders: ['C:\\kerja\\baru'], use: true },
  });
});

test('createProject refuses empty names and empty folder lists without calling the host', async () => {
  const { rpc, calls } = fakeRpc({ project: null });

  await assert.rejects(createProject(rpc, { name: '   ', folders: ['C:\\x'] }), /nama proyek/i);
  await assert.rejects(createProject(rpc, { name: 'Baru', folders: [] }), /folder/i);
  assert.equal(calls.length, 0);
});

test('createProject surfaces a duplicate-folder refusal from the host', async () => {
  const { rpc } = fakeRpc(() => {
    throw new Error('folder already belongs to project p_other');
  });

  await assert.rejects(createProject(rpc, { name: 'Baru', folders: ['C:\\kerja\\alpha'] }), (error: unknown) => {
    assert.ok(error instanceof ProjectError);
    assert.equal(error.kind, 'duplicate');
    assert.match(error.message, /sudah dipakai/i);
    return true;
  });
});

test('createSessionInProject links the new session to the project cwd', async () => {
  const { rpc, calls } = fakeRpc({ session_id: 'live_1', stored_session_id: 'stored_1', info: { cwd: 'C:\\kerja\\alpha' } });

  const session = await createSessionInProject(rpc, { cwd: 'C:\\kerja\\alpha', title: 'Sesi Alpha', profile: 'work' });

  assert.deepEqual(session, { sessionId: 'live_1', storedSessionId: 'stored_1' });
  assert.equal(calls[0].method, 'session.create');
  assert.equal(calls[0].params.cwd, 'C:\\kerja\\alpha');
  assert.equal(calls[0].params.cwd_explicit, true);
  assert.equal(calls[0].params.source, 'gui');
  assert.equal(calls[0].params.title, 'Sesi Alpha');
  assert.equal(calls[0].params.profile, 'work');
  assert.deepEqual(calls[0].params.client, { name: 'hermes-remote', version: '0.1.0', kind: 'mobile' });
  assert.equal(typeof calls[0].params.request_id, 'string');
  assert.ok(String(calls[0].params.request_id).startsWith('s-'));
});

test('createGeneralSession creates unlinked or optional-cwd session with gui source', async () => {
  const { rpc, calls } = fakeRpc({ session_id: 'live_2', stored_session_id: 'stored_2' });

  const session = await createGeneralSession(rpc, { title: 'Chat umum', profile: 'default' });

  assert.deepEqual(session, { sessionId: 'live_2', storedSessionId: 'stored_2' });
  assert.equal(calls[0].method, 'session.create');
  assert.equal(calls[0].params.source, 'gui');
  assert.equal(calls[0].params.title, 'Chat umum');
  assert.equal(calls[0].params.profile, 'default');
  assert.equal('cwd' in calls[0].params, false);
  assert.deepEqual(calls[0].params.client, { name: 'hermes-remote', version: '0.1.0', kind: 'mobile' });
});

test('createSessionInProject requires a folder path and a returned session id', async () => {
  const { rpc } = fakeRpc({ info: {} });

  await assert.rejects(createSessionInProject(rpc, { cwd: '  ' }), /folder proyek/i);
  await assert.rejects(createSessionInProject(rpc, { cwd: 'C:\\kerja\\alpha' }), /session_id/);
});

test('setActiveProject sends the id (or null to clear)', async () => {
  const { rpc, calls } = fakeRpc({ active_id: 'p_alpha' });

  assert.equal(await setActiveProject(rpc, 'p_alpha'), 'p_alpha');
  await setActiveProject(rpc, null);

  assert.deepEqual(calls[0], { method: 'projects.set_active', params: { id: 'p_alpha' } });
  assert.deepEqual(calls[1], { method: 'projects.set_active', params: { id: null } });
});

test('loadProjectSessions flattens hydrated lanes, keeping repo/branch labels', async () => {
  const { rpc, calls } = fakeRpc({ project: treePayload.projects[0] });

  const result = await loadProjectSessions(rpc, 'p_alpha', { sessionLimit: 40 });

  assert.deepEqual(calls[0], {
    method: 'projects.project_sessions',
    params: { project_id: 'p_alpha', session_limit: 40 },
  });
  assert.equal(result.total, 4);
  assert.equal(result.sessions.length, 2);
  assert.equal(result.sessions[0].sessionId, 's_1');
  assert.equal(result.sessions[0].laneLabel, 'main');
  assert.equal(result.sessions[0].repoPath, 'C:\\kerja\\alpha');
});

test('loadProjectSessions reports missing projects instead of inventing sessions', async () => {
  const { rpc } = fakeRpc({ project: null });

  const result = await loadProjectSessions(rpc, 'p_gone');

  assert.equal(result.project, null);
  assert.deepEqual(result.sessions, []);
  assert.equal(result.total, 0);
});

const nodes: ProjectNode[] = loadProjectTreeShape();

function loadProjectTreeShape(): ProjectNode[] {
  return [
    {
      id: 'p_alpha',
      name: 'Alpha',
      path: 'C:\\kerja\\alpha',
      isAuto: false,
      isHome: false,
      sessionCount: 4,
      lastActive: 1,
      repos: [
        {
          id: 'C:\\kerja\\alpha',
          label: 'alpha',
          path: 'C:\\kerja\\alpha',
          sessionCount: 4,
          lanes: [{ id: 'l1', label: 'main', path: 'C:\\kerja\\alpha', sessions: [] }],
        },
        {
          id: 'C:\\kerja\\alpha-v2',
          label: 'alpha-v2',
          path: 'C:\\kerja\\alpha-v2',
          sessionCount: 1,
          lanes: [],
        },
      ],
      previews: [],
      sessionIds: [],
    },
    {
      id: '__auto__C:\\kerja\\beta',
      name: 'beta',
      path: 'C:\\kerja\\beta',
      isAuto: true,
      isHome: false,
      sessionCount: 1,
      lastActive: 2,
      repos: [],
      previews: [],
      sessionIds: [],
    },
    {
      id: '__no_project__',
      name: 'Home',
      path: null,
      isAuto: false,
      isHome: true,
      sessionCount: 1,
      lastActive: 3,
      repos: [],
      previews: [],
      sessionIds: [],
    },
  ];
}

test('projectForPath picks the longest owning path, case-insensitively on Windows', () => {
  assert.equal(projectForPath(nodes, 'C:\\KERJA\\alpha\\src\\app.ts'), 'p_alpha');
  assert.equal(projectForPath(nodes, 'C:\\kerja\\alpha-v2\\README.md'), 'p_alpha');
  assert.equal(projectForPath(nodes, 'C:\\kerja\\beta\\x'), '__auto__C:\\kerja\\beta');
  assert.equal(projectForPath(nodes, 'D:\\lain'), null);
  assert.equal(projectForPath(nodes, ''), null);
});

test('paginate clamps the page and reports neighbors from the real row count', () => {
  const rows = Array.from({ length: 32 }, (_, index) => ({ sessionId: `s_${index}` }));

  const first = paginate(rows, 0, 15);
  assert.equal(first.items.length, 15);
  assert.equal(first.page, 0);
  assert.equal(first.pageCount, 3);
  assert.equal(first.hasPrev, false);
  assert.equal(first.hasNext, true);

  const last = paginate(rows, 99, 15);
  assert.equal(last.page, 2);
  assert.equal(last.items.length, 2);
  assert.equal(last.hasNext, false);
  assert.equal(last.hasPrev, true);

  const empty = paginate([], 4, 15);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.page, 0);
  assert.equal(empty.pageCount, 1);
});

test('filterSessions matches title, preview, cwd and branch without inventing rows', () => {
  const rows = [
    { sessionId: 's_1', title: 'Perbaiki Login', preview: 'token kedaluwarsa', cwd: 'C:\\kerja\\alpha', laneLabel: 'main', repoLabel: 'alpha', lastActive: 20, messageCount: 6 },
    { sessionId: 's_2', title: 'Rapikan sidebar', preview: '', cwd: 'C:\\kerja\\alpha\\src', laneLabel: 'main', repoLabel: 'alpha', lastActive: 10, messageCount: 2 },
    { sessionId: 's_3', title: '', preview: '', cwd: 'C:\\kerja\\beta', laneLabel: 'fitur', repoLabel: 'beta', lastActive: 5, messageCount: 0 },
  ];

  assert.equal(filterSessions(rows, '').length, 3);
  assert.deepEqual(filterSessions(rows, 'login').map((row) => row.sessionId), ['s_1']);
  assert.deepEqual(filterSessions(rows, 'src').map((row) => row.sessionId), ['s_2']);
  assert.deepEqual(filterSessions(rows, 'fitur').map((row) => row.sessionId), ['s_3']);
  assert.equal(filterSessions(rows, 'tidak-ada').length, 0);
});

test('searchProjects matches project names and folder paths', () => {
  assert.deepEqual(searchProjects(nodes, 'alp').map((node) => node.id), ['p_alpha']);
  assert.deepEqual(searchProjects(nodes, 'kerja\\beta').map((node) => node.id), ['__auto__C:\\kerja\\beta']);
  assert.equal(searchProjects(nodes, '  ').length, 3);
});


test('projectSessionPath prefers the declared folder, else the first lane path', () => {
  assert.equal(projectSessionPath(nodes[0]), 'C:\\kerja\\alpha');
  assert.equal(projectSessionPath({ ...nodes[0], path: null }), 'C:\\kerja\\alpha');
  assert.equal(projectSessionPath(null), null);
});

test('addFolderToDraft de-duplicates Windows-equivalent paths and names the project once', () => {
  let draft = addFolderToDraft({ name: '', folders: [] }, 'D:\\workspace\\hermes-remote');
  assert.deepEqual(draft.folders, ['D:\\workspace\\hermes-remote']);
  assert.equal(draft.name, 'hermes-remote');

  draft = addFolderToDraft(draft, 'd:/workspace/hermes-remote/');
  assert.equal(draft.folders.length, 1);

  draft = addFolderToDraft(draft, 'D:\\workspace\\other');
  assert.equal(draft.folders.length, 2);
  assert.equal(draft.name, 'hermes-remote');

  const named = addFolderToDraft({ name: 'Manual', folders: [] }, 'D:\\x');
  assert.equal(named.name, 'Manual');
});

test('removeFolderFromDraft drops the matching Windows path and keeps the rest', () => {
  const draft = removeFolderFromDraft(
    { name: 'A', folders: ['D:\\a', 'D:\\b'] },
    'd:/A/',
  );
  assert.deepEqual(draft.folders, ['D:\\b']);
  assert.equal(draft.name, 'A');
});
