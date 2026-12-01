import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ModelSelectionError,
  currentModelOf,
  fetchModelOptions,
  pickSessionModel,
  pickSessionReasoning,
} from '../sessionModel.ts';

type Call = { method: string; params: Record<string, unknown> };

function fakeRpc(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Call[] = [];
  return {
    calls,
    request: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      return answer(method, params);
    },
  };
}

const OPTIONS = {
  model: 'nous/anthropic/claude-sonnet-5',
  provider: 'nous',
  providers: [
    { slug: 'nous', name: 'Nous Portal', is_current: true, authenticated: true, models: ['anthropic/claude-sonnet-5', 'openai/gpt-6-sol'] },
    { slug: 'openrouter', name: 'OpenRouter', is_current: false, authenticated: false, models: ['deepseek/deepseek-v4.1-flash'] },
    { slug: 'empty', name: 'Empty', models: [] },
  ],
};

test('fetchModelOptions normalises the picker rows and marks the live model', async () => {
  const rpc = fakeRpc((method, params) => {
    assert.equal(method, 'model.options');
    assert.equal(params.session_id, 'sess-1');
    return OPTIONS;
  });

  const options = await fetchModelOptions(rpc, { sessionId: 'sess-1' });

  assert.equal(options.currentModel, 'nous/anthropic/claude-sonnet-5');
  assert.equal(options.currentProvider, 'nous');
  assert.deepEqual(options.providers.map((p) => p.slug), ['nous', 'openrouter']);
  const nous = options.providers[0];
  assert.equal(nous.authenticated, true);
  assert.equal(nous.isCurrent, true);
  assert.deepEqual(nous.models, ['anthropic/claude-sonnet-5', 'openai/gpt-6-sol']);
  assert.equal(options.providers[1].authenticated, false);
});

test('fetchModelOptions fails loudly when the gateway answers without providers', async () => {
  const rpc = fakeRpc(() => ({}));
  await assert.rejects(fetchModelOptions(rpc, { sessionId: 'sess-1' }), (error: any) => {
    assert.equal(error.code, 'bad_response');
    return true;
  });
});

test('a session pick travels as session.mutate model, never a global config write', async () => {
  const rpc = fakeRpc(() => ({
    session_id: 'sess-1',
    operation: 'model',
    revision: 8,
    execution_generation: 4,
    model: 'openai/gpt-6-sol',
    provider: 'nous',
  }));

  const outcome = await pickSessionModel(rpc, {
    sessionId: 'sess-1',
    model: 'openai/gpt-6-sol',
    provider: 'nous',
    expectedRevision: 7,
    expectedGeneration: 3,
  });

  assert.equal(rpc.calls.length, 1);
  const call = rpc.calls[0];
  assert.equal(call.method, 'session.mutate');
  assert.equal(call.params.operation, 'model');
  assert.deepEqual(call.params.payload, { model: 'openai/gpt-6-sol', provider: 'nous' });
  assert.equal(call.params.expected_revision, 7);
  assert.equal(call.params.expected_generation, 3);
  assert.equal(typeof call.params.request_id, 'string');
  assert.equal(JSON.stringify(call.params).includes('--global'), false);
  assert.equal(JSON.stringify(call.params).includes('config.set'), false);

  assert.equal(outcome.status, 'applied');
  assert.equal(outcome.model, 'openai/gpt-6-sol');
  assert.equal(outcome.revision, 8);
  assert.equal(outcome.generation, 4);
});

test('a pick during a running turn reports deferred instead of pretending it applied', async () => {
  const rpc = fakeRpc(() => ({ operation: 'model', status: 'deferred', model: 'old/model', revision: 7, execution_generation: 4 }));

  const outcome = await pickSessionModel(rpc, {
    sessionId: 'sess-1',
    model: 'openai/gpt-6-sol',
    provider: 'nous',
    expectedRevision: 7,
    expectedGeneration: 3,
  });

  assert.equal(outcome.status, 'deferred');
  assert.equal(outcome.model, 'openai/gpt-6-sol');
});

test('confirmation_required carries the token so the same pick can be re-sent', async () => {
  const rpc = fakeRpc(() => ({
    operation: 'model',
    status: 'confirmation_required',
    confirm_required: true,
    confirm: 'tok-1',
    confirm_message: 'Model mahal',
    target_model: 'openai/gpt-6-sol',
    target_provider: 'nous',
  }));

  const outcome = await pickSessionModel(rpc, {
    sessionId: 'sess-1',
    model: 'openai/gpt-6-sol',
    provider: 'nous',
    expectedRevision: 7,
    expectedGeneration: 3,
  });

  assert.equal(outcome.status, 'confirm_required');
  assert.equal(outcome.confirmToken, 'tok-1');
  assert.equal(outcome.message, 'Model mahal');
});

test('the confirmation token is replayed inside the payload on the second attempt', async () => {
  const rpc = fakeRpc(() => ({ operation: 'model', revision: 9, model: 'openai/gpt-6-sol', provider: 'nous' }));

  await pickSessionModel(rpc, {
    sessionId: 'sess-1',
    model: 'openai/gpt-6-sol',
    provider: 'nous',
    expectedRevision: 8,
    expectedGeneration: 4,
    confirm: 'tok-1',
  });

  assert.deepEqual(rpc.calls[0].params.payload, { model: 'openai/gpt-6-sol', provider: 'nous', confirm: 'tok-1' });
});

test('fence conflicts surface as typed errors so the caller can refetch the session', async () => {
  for (const [message, code] of [
    ['Error: revision_conflict', 'revision_conflict'],
    ['Error: stale_generation', 'stale_generation'],
    ['Error: session_busy', 'session_busy'],
    ['Error: model_resolution_failed', 'refused'],
  ] as const) {
    const rpc = fakeRpc(() => {
      throw new Error(message);
    });
    await assert.rejects(
      pickSessionModel(rpc, {
        sessionId: 'sess-1',
        model: 'x/y',
        provider: 'nous',
        expectedRevision: 1,
        expectedGeneration: 1,
      }),
      (error: any) => {
        assert.ok(error instanceof ModelSelectionError);
        assert.equal(error.code, code, message);
        return true;
      },
    );
  }
});

test('the profile is forwarded when the gateway routes a named profile', async () => {
  const rpc = fakeRpc(() => ({ providers: OPTIONS.providers, model: 'a/b', provider: 'nous' }));
  await fetchModelOptions(rpc, { sessionId: 'sess-1', profile: 'worker' });
  assert.equal(rpc.calls[0].params.profile, 'worker');
});

test('currentModelOf reads the snapshot info and tolerates a missing model', () => {
  assert.deepEqual(currentModelOf({ info: { model: 'nous/anthropic/claude-sonnet-5' } }), {
    model: 'nous/anthropic/claude-sonnet-5',
    provider: '',
  });
  assert.deepEqual(currentModelOf({ info: {} }), { model: '', provider: '' });
  assert.deepEqual(currentModelOf(null), { model: '', provider: '' });
});

test('pickSessionReasoning sends operation=reasoning and supports fence auto-retry', async () => {
  let attempt = 0;
  const rpc = fakeRpc((method, params) => {
    if (method === 'session.mutate') {
      attempt += 1;
      if (attempt === 1) throw new Error('revision_conflict');
      assert.equal(params.expected_revision, 12);
      assert.equal(params.expected_generation, 5);
      assert.deepEqual(params.payload, { effort: 'high' });
      return { operation: 'reasoning', revision: 13, reasoning_effort: 'high' };
    }
    if (method === 'session.resume') {
      return { revision: 12, execution_generation: 5 };
    }
    throw new Error(`unexpected ${method}`);
  });

  const outcome = await pickSessionReasoning(rpc, {
    sessionId: 'sess-1',
    effort: 'high',
    expectedRevision: 10,
    expectedGeneration: 4,
    autoRetryFences: true,
  });

  assert.equal(outcome.effort, 'high');
  assert.equal(outcome.revision, 13);
  assert.deepEqual(rpc.calls.map((c) => c.method), ['session.mutate', 'session.resume', 'session.mutate']);
});
