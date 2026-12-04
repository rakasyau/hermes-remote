import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import {
  promptFromCanonicalEvent,
  promptFromServerRequest,
  promptsFromResumeSnapshot,
  submitPromptAnswer,
} from '../prompts.ts';
import { RpcSocket } from '../rpc.ts';

const questions = [
  { qid: 'q1', question: '\u001b[31mChoose an option\u001b[0m', choices: [' A ', 'B'], multi_select: true },
  { qid: 'q2', question: 'Any other details?' },
];

function fakeRpc(handler: (method: string) => unknown = () => null) {
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  const responses: { id: string | number; result: unknown }[] = [];
  return {
    requests,
    responses,
    rpc: {
      async request(method: string, params: Record<string, unknown> = {}) {
        requests.push({ method, params });
        return handler(method);
      },
      respond(id: string | number, result: unknown) {
        responses.push({ id, result });
      },
    },
  };
}

test('parse single and batch clarify prompts with clean display text and replayed locks', () => {
  const single = promptFromServerRequest('clarify', 0, { questions: questions.slice(0, 1) }, 's1', 'en');
  assert.equal(single?.frameId, 0);
  assert.equal(single?.description, 'Choose an option');
  assert.equal(single?.multiSelect, true);
  assert.deepEqual(single?.choices, ['A', 'B']);

  const batch = promptFromServerRequest('clarify', 'r1', { questions, answers: { q1: 'A, B', q2: null } }, 's1', 'en');
  assert.equal(batch?.description, 'Choose an option\nAny other details?');
  assert.equal(batch?.multiSelect, false);
  assert.deepEqual(batch?.questionIds, ['q1', 'q2']);
  assert.deepEqual(batch?.questions?.map((question) => question.multiSelect), [true, false]);
  assert.deepEqual(batch?.answers, { q1: 'A, B', q2: '' });
});

test('parse canonical single and batch prompts and approval scopes', () => {
  const single = promptFromCanonicalEvent('clarify.request', {
    prompt_id: 'p1', question: 'Choose', choices: ['A', 'B'], multi_select: true, answers: { q1: 'B' },
  }, 's1', 7, 'en');
  assert.equal(single?.promptId, 'p1');
  assert.equal(single?.executionGeneration, 7);
  assert.equal(single?.multiSelect, true);
  assert.deepEqual(single?.answers, { q1: 'B' });

  const batch = promptFromCanonicalEvent('clarify.request', { prompt_id: 'p2', questions }, 's1', 0, 'en');
  assert.equal(batch?.questions?.length, 2);

  const approval = promptFromCanonicalEvent('approval.request', {
    request_id: 'p3', kind: 'network', host: 'example.com', risk: 'External request', allow_permanent: false,
    choices: ['once', 'always', 'deny', 'unsupported'],
  }, 's1', 2, 'en');
  assert.equal(approval?.approvalKind, 'network');
  assert.equal(approval?.host, 'example.com');
  assert.equal(approval?.risk, 'External request');
  assert.equal(approval?.allowPermanent, false);
  assert.deepEqual(approval?.choices, ['once', 'deny']);
});

test('answer live clarify on the original frame and send explicit cancellation', async () => {
  const prompt = promptFromServerRequest('clarify', 10, { questions }, 's1', 'en')!;
  const { rpc, responses, requests } = fakeRpc();
  await submitPromptAnswer(rpc, prompt, 'A, B');
  await submitPromptAnswer(rpc, prompt, { q1: 'B', q2: null });
  await submitPromptAnswer(rpc, prompt, { cancel: true });
  assert.deepEqual(requests, []);
  assert.deepEqual(responses, [
    { id: 10, result: { answers: { q1: 'A, B' }, outcome: 'submitted' } },
    { id: 10, result: { answers: { q1: 'B', q2: null }, outcome: 'submitted' } },
    { id: 10, result: { outcome: 'cancelled' } },
  ]);
});

test('hydrate and deduplicate canonical and open server requests, using request.answer on replay', async () => {
  const [batch, approval] = promptsFromResumeSnapshot({
    execution_generation: 8,
    prompts: [
      { kind: 'clarify', prompt_id: 'r1', question: 'Choose' },
      { kind: 'approval', prompt_id: 'p2', command: 'ls' },
    ],
    open_requests: [
      { id: 'r1', method: 'clarify', params: { questions, answers: { q1: 'A' } } },
      { id: 'r1', method: 'clarify', params: { questions, answers: { q1: 'B' } } },
      { id: 'r3', method: 'unknown', params: {} },
    ],
  }, 's1', 2, 'en');
  assert.equal(batch.fromOpenRequest, true);
  assert.equal(approval.executionGeneration, 8);
  assert.equal(approval.fromOpenRequest, undefined);
  const { rpc, requests, responses } = fakeRpc();
  assert.deepEqual(await submitPromptAnswer(rpc, batch, { q2: 'More details' }, { profile: 'work' }), { resolved: true });
  assert.deepEqual(responses, []);
  assert.deepEqual(requests, [{
    method: 'request.answer',
    params: { id: 'r1', result: { answers: { q1: 'B', q2: 'More details' }, outcome: 'submitted' }, profile: 'work' },
  }]);
});

test('clarify.lock uses the request ID and merges locks until settled or expired', async () => {
  const prompt = promptFromServerRequest('clarify', 13, { request_id: 'r1', questions, answers: { q1: 'A' } }, 's1', 'en')!;
  let reply: { status: string; remaining?: string[] } = { status: 'ok', remaining: ['q2'] };
  const { rpc, requests, responses } = fakeRpc(() => reply);
  const submission = { lockQid: 'q2', answer: 'Details' };
  const result = await submitPromptAnswer(rpc, prompt, submission, { profile: 'work' });
  assert.deepEqual(result, { resolved: false, lockedAnswers: { q1: 'A', q2: 'Details' } });
  assert.deepEqual(requests, [{
    method: 'clarify.lock', params: { request_id: 'r1', question_id: 'q2', answer: 'Details', profile: 'work' },
  }]);
  assert.deepEqual(responses, []);
  reply = { status: 'ok', remaining: [] };
  assert.equal((await submitPromptAnswer(rpc, prompt, submission)).resolved, true);
  reply = { status: 'expired' };
  assert.equal((await submitPromptAnswer(rpc, prompt, submission)).resolved, true);
});

test('retry a stale canonical clarify once, forwarding profile only to resume', async () => {
  const prompt = promptFromCanonicalEvent('clarify.request', { prompt_id: 'p1', question: 'Choose' }, 's1', 2, 'en')!;
  let clarificationAttempts = 0;
  const { rpc, requests } = fakeRpc((method) => {
    if (method === 'session.resume') return { execution_generation: 9 };
    if (++clarificationAttempts === 1) throw new Error('stale_generation');
    return { status: 'resolved' };
  });
  const adopted: number[] = [];
  await submitPromptAnswer(rpc, prompt, 'A, B', { profile: 'work', onAdoptGeneration: (gen) => adopted.push(gen) });
  await submitPromptAnswer(rpc, prompt, { cancel: true }, { profile: 'work' });
  assert.deepEqual(adopted, [9]);
  assert.deepEqual(requests, [
    { method: 'clarify.respond', params: { session_id: 's1', execution_generation: 2, prompt_id: 'p1', answer: 'A, B' } },
    { method: 'session.resume', params: { session_id: 's1', omit_messages: true, profile: 'work' } },
    { method: 'clarify.respond', params: { session_id: 's1', execution_generation: 9, prompt_id: 'p1', answer: 'A, B' } },
    { method: 'clarify.respond', params: { session_id: 's1', execution_generation: 2, prompt_id: 'p1', answer: '' } },
  ]);
});

test('approval and masked requests use the corresponding live and replay payloads', async () => {
  const { rpc, requests, responses } = fakeRpc();
  const approval = promptFromServerRequest('approval', 14, { request_id: 'a1', command: 'ls', allow_permanent: false }, 's1', 'en')!;
  assert.deepEqual(approval.choices, ['once', 'session', 'deny']);
  await submitPromptAnswer(rpc, approval, 'once');
  await submitPromptAnswer(rpc, { ...approval, fromOpenRequest: true }, 'deny');
  for (const method of ['sudo', 'secret', 'vault.unlock_prompt', 'vault.code']) {
    const prompt = promptFromServerRequest(method, method, {}, 's1', 'en', { fromOpenRequest: true })!;
    await submitPromptAnswer(rpc, prompt, 'value');
    await submitPromptAnswer(rpc, { ...prompt, fromOpenRequest: false }, { cancel: true });
  }
  assert.deepEqual(responses[0], { id: 14, result: { choice: 'once' } });
  assert.deepEqual(requests[0], { method: 'request.answer', params: { id: '14', result: { choice: 'deny' } } });
  assert.deepEqual(requests.map(({ params }) => params.result).slice(1), Array(4).fill({ value: 'value' }));
  assert.deepEqual(responses.map(({ result }) => result).slice(1), Array(4).fill({ value: '' }));
});

test('canonical approval includes profile and retries a stale generation only once', async () => {
  const prompt = promptFromCanonicalEvent('approval.request', { prompt_id: 'p1' }, 's1', 2, 'en')!;
  const { rpc, requests } = fakeRpc((method) => {
    if (method === 'session.resume') return { execution_generation: 3 };
    throw new Error('stale_generation');
  });
  await assert.rejects(submitPromptAnswer(rpc, prompt, 'deny', { profile: 'work' }), /stale_generation/);
  assert.deepEqual(requests.map(({ method, params }) => [method, params.execution_generation, params.profile]), [
    ['approval.respond', 2, 'work'],
    ['session.resume', undefined, 'work'],
    ['approval.respond', 3, 'work'],
  ]);
});

test('verifyAlive probes gateway.ping and closes an unresponsive socket', async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const seen: string[] = [];
  let reply = true;
  server.on('connection', (peer) => {
    peer.on('message', (data) => {
      const frame = JSON.parse(String(data));
      seen.push(frame.method);
      if (reply) {
        peer.send(JSON.stringify({ method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: true } } }));
        peer.send(JSON.stringify({ id: frame.id, result: {} }));
      }
    });
  });
  const rpc = await RpcSocket.connect(`ws://127.0.0.1:${address.port}`, []);
  let closed = 0;
  rpc.onClosed(() => { closed += 1; });
  assert.equal(await rpc.verifyAlive(), true);
  reply = false;
  assert.equal(await rpc.verifyAlive(25), false);
  assert.equal(await rpc.verifyAlive(), false);
  assert.equal(rpc.isOpen, false);
  assert.equal(closed, 1);
  assert.deepEqual(seen, ['gateway.ping', 'gateway.ping']);
});
