/**
 * Read-only live check against the paired host bridge (no writes):
 *   node --no-warnings --experimental-strip-types scripts/smoke-projects.mts
 *
 * Verifies the real bridge folder browser plus the real gateway project reads
 * used by the app. Exits non-zero with the actual failure message.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProjectSessions, loadProjectTree, loadProjects } from '../src/lib/hermes/projects.ts';
import type { RpcLike } from '../src/lib/hermes/projects.ts';

const BRIDGE = process.env.HERMES_BRIDGE_URL || 'http://127.0.0.1:8765';
const statePath = path.join(os.homedir(), '.hermes', 'remote-bridge.json');

type Frame = { id?: number; result?: any; error?: any; method?: string };

async function bridgeDirs(token: string, target?: string) {
  const url = `${BRIDGE}/api/host/dirs${target ? `?path=${encodeURIComponent(target)}` : ''}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.ok === false) throw new Error(`/api/host/dirs ${res.status}: ${body?.error || ''}`);
  return body as { path: string; parent: string | null; roots: string[]; entries: { name: string; path: string }[] };
}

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
    if (frame.id === undefined || frame.method !== undefined) return;
    const entry = pending.get(frame.id);
    if (!entry) return;
    pending.delete(frame.id);
    if (frame.error) entry.reject(new Error(frame.error.message || JSON.stringify(frame.error)));
    else entry.resolve(frame.result);
  };

  return {
    rpc: {
      request: (method, params = {}, timeoutMs = 30000) => new Promise((resolve, reject) => {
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
  const out: Record<string, unknown> = {};

  // A bridge started before /api/host/dirs existed answers 404; say so instead of dying.
  try {
    const home = await bridgeDirs(state.token);
    out.pickerRoot = { path: home.path, roots: home.roots, entries: home.entries.length };
    const listing = await bridgeDirs(state.token, home.path);
    out.pickerList = { path: listing.path, parent: listing.parent, folders: listing.entries.slice(0, 5).map((e) => e.name) };
  } catch (error) {
    out.picker = `TIDAK TERSEDIA di bridge yang sedang jalan: ${error instanceof Error ? error.message : error}. Jalankan ulang bridge (npm run bridge) untuk memuat /api/host/dirs.`;
  }

  const { rpc, close } = await openRpc(state.token);
  try {
    const describe = await rpc.request('runtime.describe', {});
    out.gateway = { version: describe?.version ?? describe?.hermes_version ?? null, methods: Array.isArray(describe?.methods) ? describe.methods.length : null };

    const list = await loadProjects(rpc);
    out.projects = list.projects.map((p) => ({ id: p.id, name: p.name, folders: p.folders.map((f) => f.path) }));
    out.activeId = list.activeId;

    const tree = await loadProjectTree(rpc, { previewLimit: 3 });
    out.tree = tree.projects.slice(0, 5).map((p) => ({
      id: p.id, name: p.name, auto: p.isAuto, home: p.isHome, sessions: p.sessionCount, repos: p.repos.length,
    }));

    const withSessions = tree.projects.find((p) => !p.isHome && p.sessionCount > 0) ?? tree.projects.find((p) => !p.isHome);
    if (withSessions) {
      const detail = await loadProjectSessions(rpc, withSessions.id, { sessionLimit: 100 });
      out.sessions = {
        project: withSessions.id,
        total: detail.total,
        rows: detail.sessions.slice(0, 5).map((s) => ({ id: s.sessionId, title: s.title, lane: s.laneLabel, cwd: s.cwd, lastActive: s.lastActive })),
      };
    }
  } finally {
    close();
  }

  console.log(JSON.stringify(out, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
