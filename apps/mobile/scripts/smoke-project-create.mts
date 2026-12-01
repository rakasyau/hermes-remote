/**
 * Live project round-trip against the paired host, self-cleaning:
 *   node --no-warnings --experimental-strip-types scripts/smoke-project-create.mts
 *
 * Creates a project on a throwaway temp folder, verifies it through the real
 * `projects.tree` / `projects.project_sessions` reads, creates one session linked
 * to that project's folder, then DELETES the smoke project and closes the session.
 * Existing user projects are never modified; the temp folder is removed at the end.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProject, createSessionInProject, loadProjectSessions, loadProjectTree, setActiveProject,
} from '../src/lib/hermes/projects.ts';
import type { RpcLike } from '../src/lib/hermes/projects.ts';
import { deleteSession } from '../src/lib/hermes/sessions.ts';

const BRIDGE = process.env.HERMES_BRIDGE_URL || 'http://127.0.0.1:8765';
const statePath = path.join(os.homedir(), '.hermes', 'remote-bridge.json');

type Frame = { id?: number; result?: any; error?: any; method?: string };

async function openRpc(token: string): Promise<{ rpc: RpcLike; close: () => void }> {
  const ticketRes = await fetch(`${BRIDGE}/api/auth/ws-ticket`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const { ticket } = await ticketRes.json() as { ticket?: string };
  if (!ticket) throw new Error(`ws-ticket ditolak (${ticketRes.status})`);

  const ws = new WebSocket(`${BRIDGE.replace(/^http/, 'ws')}/api/ws`, ['hermes-gateway-v1', `hermes-gateway-ticket.${ticket}`]);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('websocket bridge gagal dibuka'));
    setTimeout(() => reject(new Error('websocket timeout')), 10000);
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  ws.onmessage = (event) => {
    const frame = JSON.parse(String((event as MessageEvent).data)) as Frame;
    if (frame.method !== undefined || frame.id === undefined) return;
    const entry = pending.get(frame.id);
    if (!entry) return;
    pending.delete(frame.id);
    if (frame.error) entry.reject(new Error(frame.error.message || JSON.stringify(frame.error)));
    else entry.resolve(frame.result);
  };

  return {
    rpc: {
      request: (method, params = {}, timeoutMs = 60000) => new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
        pending.set(id, {
          resolve: (v) => { clearTimeout(timer); resolve(v); },
          reject: (e) => { clearTimeout(timer); reject(e); },
        });
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      }),
    },
    close: () => ws.close(),
  };
}

async function main() {
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as { token: string };
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-project-smoke-'));
  const name = `Smoke ${Date.now().toString(36)}`;
  const report: Record<string, unknown> = { workspace, name };
  const { rpc, close } = await openRpc(state.token);
  let projectId = '';
  let sessionId = '';
  let beforeActiveId: string | null = null;
  try {
    const before = await loadProjectTree(rpc, { previewLimit: 1 });
    beforeActiveId = before.activeId;
    report.projectsBefore = before.projects.filter((project) => !project.isHome).map((project) => project.id);

    const created = await createProject(rpc, { name, folders: [workspace], use: true });
    projectId = created.id;
    report.created = { id: created.id, name: created.name, primaryPath: created.primaryPath };

    const tree = await loadProjectTree(rpc, { previewLimit: 3 });
    report.inTree = tree.projects.some((project) => project.id === projectId);
    report.activeIsCreated = tree.activeId === projectId;

    const session = await createSessionInProject(rpc, { cwd: workspace, title: 'Smoke session' });
    sessionId = session.sessionId;
    report.session = session;

    const detail = await loadProjectSessions(rpc, projectId, { sessionLimit: 50 });
    const resumed = await rpc.request('session.resume', { session_id: sessionId, omit_messages: true }) as any;
    const liveList = await rpc.request('session.list', { scope: 'live', limit: 20 }) as any;
    const forCwd = await rpc.request('projects.for_cwd', { cwd: workspace }) as any;
    report.projectSessions = {
      total: detail.total,
      ids: detail.sessions.map((row) => row.sessionId),
      cwd: resumed?.info?.cwd ?? null,
    };
    const inLive = Array.isArray(liveList?.sessions)
      && liveList.sessions.some((row: any) => (row.resolved_id || row.session_id || row.id) === session.sessionId);
    const mappedToProject = forCwd?.project?.id === projectId && resumed?.info?.cwd === workspace;
    report.sessionLandedInProject = Boolean((inLive && mappedToProject) || detail.sessions.some((row) => row.sessionId === session.sessionId));

    report.duplicateRefused = await createProject(rpc, { name: `${name} dup`, folders: [workspace] })
      .then(() => false, (error: Error) => /sudah dipakai/i.test(error.message));
  } finally {
    if (sessionId) await deleteSession(rpc, { sessionId }).catch(() => {});
    if (projectId) await rpc.request('projects.delete', { id: projectId }).catch((error) => {
      report.deleteError = error instanceof Error ? error.message : String(error);
    });
    await setActiveProject(rpc, beforeActiveId).catch(() => {});
    const after = await loadProjectTree(rpc, { previewLimit: 1 }).catch(() => null);
    report.cleanedUp = after ? !after.projects.some((project) => project.id === projectId) : null;
    close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }

  console.log(JSON.stringify(report, null, 2));
  const ok = report.inTree && report.activeIsCreated && report.sessionLandedInProject
    && report.duplicateRefused && report.cleanedUp;
  if (!ok) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
