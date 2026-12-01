import assert from 'node:assert/strict';
import test from 'node:test';
import {
  archiveSession,
  branchSession,
  compressSession,
  deleteSession,
  listAllSessions,
  moveSessionWorkspace,
  renameSession,
  resetSession,
  togglePinSession,
} from '../sessions.ts';

function fakeRpc(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    rpc: {
      async request(method: string, params: Record<string, unknown> = {}) {
        calls.push({ method, params });
        return handler(method, params);
      },
    },
  };
}

test('listAllSessions merges live and stored sessions and preserves preview/pinned', async () => {
  const { rpc, calls } = fakeRpc((method, params) => {
    if (method === 'session.list' && params.scope === 'live') {
      return {
        sessions: [
          { session_id: 's1', title: 'Live S1', running: true, last_active_at: 200 },
        ],
      };
    }
    if (method === 'session.list' && params.scope === 'stored') {
      return {
        sessions: [
          {
            session_id: 's1',
            title: 'Stored S1',
            preview: 'Ringkasan lama',
            pinned: true,
            last_active_at: 150,
            message_count: 12,
          },
          {
            session_id: 's2',
            title: 'Stored S2',
            preview: 'Dua',
            pinned: false,
            last_active_at: 180,
          },
        ],
        next_cursor: 'cursor_2',
      };
    }
    throw new Error(`unexpected ${method}`);
  });

  const result = await listAllSessions(rpc, { profile: 'work', query: 's' });
  assert.equal(calls.length, 2);
  assert.equal(result.nextCursor, 'cursor_2');
  assert.equal(result.sessions.length, 2);
  assert.equal(result.sessions[0].sessionId, 's1');
  assert.equal(result.sessions[0].live, true);
  assert.equal(result.sessions[0].running, true);
  assert.equal(result.sessions[0].pinned, true);
  assert.equal(result.sessions[0].preview, 'Ringkasan lama');
  assert.equal(result.sessions[0].messageCount, 12);
});

test('listAllSessions skips live fetch when cursor is provided', async () => {
  const { rpc, calls } = fakeRpc(() => ({ sessions: [], next_cursor: null }));
  await listAllSessions(rpc, { cursor: 'c1', limit: 25 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.scope, 'stored');
  assert.equal(calls[0].params.cursor, 'c1');
});

test('session actions read omit_messages fences on demand and retry stale_generation', async () => {
  let mutateAttempt = 0;
  const { rpc, calls } = fakeRpc((method, params) => {
    if (method === 'session.resume') {
      assert.equal(params.omit_messages, true);
      return mutateAttempt === 0
        ? { revision: 3, execution_generation: 1 }
        : { revision: 4, execution_generation: 2 };
    }
    if (method === 'session.mutate') {
      mutateAttempt += 1;
      if (mutateAttempt === 1) throw new Error('stale_generation: old fence');
      return { branched_session_id: 'branch_9' };
    }
    throw new Error(`unexpected ${method}`);
  });

  const out = await branchSession(rpc, { sessionId: 's1', title: 'Cabang baru', profile: 'default' });
  assert.equal(out.branchedSessionId, 'branch_9');
  assert.equal(calls.filter((c) => c.method === 'session.resume').length, 2);
  const lastMutate = calls.filter((c) => c.method === 'session.mutate').at(-1)!;
  assert.equal(lastMutate.params.operation, 'branch');
  assert.equal(lastMutate.params.expected_revision, 4);
  assert.equal(lastMutate.params.expected_generation, 2);
  assert.deepEqual(lastMutate.params.payload, { title: 'Cabang baru' });
});

test('rename, pin, archive, workspace, compress, reset, and delete send exact session.mutate payloads', async () => {
  const { rpc, calls } = fakeRpc((method) => {
    if (method === 'session.resume') return { revision: 5, execution_generation: 2 };
    return { ok: true };
  });

  await renameSession(rpc, { sessionId: 's1', expectedRevision: 5, title: 'Judul Baru' });
  await togglePinSession(rpc, { sessionId: 's1', expectedRevision: 6, pinned: true });
  await archiveSession(rpc, { sessionId: 's1', expectedRevision: 7, archived: true });
  await moveSessionWorkspace(rpc, { sessionId: 's1', expectedRevision: 8, cwd: 'D:\\repo' });
  await compressSession(rpc, { sessionId: 's1' });
  await resetSession(rpc, { sessionId: 's1', expectedRevision: 9, expectedGeneration: 2 });
  await deleteSession(rpc, { sessionId: 's1', expectedRevision: 10, expectedGeneration: 3 });

  const ops = calls.filter((c) => c.method === 'session.mutate').map((c) => [c.params.operation, c.params.payload]);
  assert.deepEqual(ops, [
    ['rename', { title: 'Judul Baru' }],
    ['sidebar', { pinned: true }],
    ['archive', { archived: true }],
    ['workspace', { cwd: 'D:\\repo' }],
    ['compress', {}],
    ['reset', {}],
    ['delete', {}],
  ]);
});

test('renameSession falls back to session.title when mutate operation rename is unsupported', async () => {
  const { rpc, calls } = fakeRpc((method) => {
    if (method === 'session.mutate') throw new Error('unsupported operation rename');
    return { title: 'Fallback Title' };
  });

  const res = await renameSession(rpc, { sessionId: 's1', expectedRevision: 1, title: 'Fallback Title' });
  assert.equal(res.title, 'Fallback Title');
  assert.equal(calls.at(-1)?.method, 'session.title');
  assert.deepEqual(calls.at(-1)?.params, { session_id: 's1', title: 'Fallback Title' });
});
