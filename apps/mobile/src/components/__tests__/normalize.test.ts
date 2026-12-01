import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeHistoryRow,
  normalizeHistoryRows,
  parseToolHeadline,
  toolMetaFromEvent,
  type TranscriptItem,
} from '../transcript/normalize';

test('an assistant row with structured content keeps every text part', () => {
  const row = {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Hasil uji:' },
      { type: 'text', text: 'semua lulus ✅' },
    ],
  };
  const item = normalizeHistoryRow(row, 3);
  assert.ok(item);
  assert.equal(item.role, 'assistant');
  assert.equal(item.text, 'Hasil uji:\nsemua lulus ✅');
  assert.equal(item.key, 'h-3');
  assert.equal(item.streaming, undefined);
});

test('image parts become an Indonesian placeholder instead of a URL dump', () => {
  const row = {
    role: 'user',
    content: [
      { type: 'text', text: 'lihat ini' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ],
  };
  const item = normalizeHistoryRow(row, 0);
  assert.equal(item?.text, 'lihat ini\n[gambar]');
  assert.deepEqual(item?.images, ['data:image/png;base64,AAAA']);
});

test('a plain string content row is used as-is', () => {
  assert.equal(normalizeHistoryRow({ role: 'assistant', content: 'halo' }, 0)?.text, 'halo');
  assert.equal(normalizeHistoryRow({ role: 'assistant', text: 'halo juga' }, 0)?.text, 'halo juga');
});

test('hidden scaffolding rows are dropped', () => {
  assert.equal(normalizeHistoryRow({ role: 'user', text: 'runbook', display_kind: 'hidden' }, 0), null);
  assert.equal(normalizeHistoryRow({ role: 'system', text: 'draft', display_kind: 'hidden' }, 0), null);
});

test('empty and malformed rows are dropped instead of rendering blank bubbles', () => {
  for (const row of [null, undefined, 42, 'teks', {}, { role: 'assistant', content: [] }, { role: 'assistant', text: '   ' }]) {
    assert.equal(normalizeHistoryRow(row, 0), null, JSON.stringify(row));
  }
  assert.equal(normalizeHistoryRow({ role: 'developer', text: 'x' }, 0), null);
});

test('a tool row keeps name, context and full result text', () => {
  const row = {
    role: 'tool',
    name: 'read_file',
    context: 'src/app/index.tsx',
    content: 'baris 1\nbaris 2',
    tool_call_id: 'call_1',
  };
  const item = normalizeHistoryRow(row, 7);
  assert.ok(item);
  assert.equal(item.role, 'tool');
  assert.equal(item.tool?.name, 'read_file');
  assert.equal(item.tool?.context, 'src/app/index.tsx');
  assert.equal(item.tool?.detail, 'baris 1\nbaris 2');
  assert.equal(item.tool?.status, 'ok');
  // The headline stays the same shape the chat route already emits, so an old
  // renderer keeps working while the new one reads `tool`.
  assert.equal(item.text, '⚙ read_file: src/app/index.tsx');
});

test('a tool row with labels uses the human label as its headline', () => {
  const row = {
    role: 'tool',
    name: 'connector_call',
    labels: [{ kind: 'connector', app: 'Gmail', action: 'search', emoji: '📧', text: 'Gmail · cari email', name: 'gmail_search', preview: '' }],
  };
  const item = normalizeHistoryRow(row, 0);
  assert.equal(item?.tool?.name, 'Gmail · cari email');
  assert.equal(item?.text, '⚙ Gmail · cari email');
});

test('tool result objects are flattened to readable text', () => {
  const row = {
    role: 'tool',
    name: 'terminal',
    content: [{ type: 'text', text: 'exit 0' }],
    args: { command: 'ls' },
  };
  const item = normalizeHistoryRow(row, 0);
  assert.equal(item?.tool?.detail, 'exit 0');
  assert.deepEqual(item?.tool?.args, { command: 'ls' });
});

test('normalizeHistoryRows skips hidden rows and keeps source order', () => {
  const rows = [
    { role: 'user', text: 'halo' },
    { role: 'assistant', text: 'hai' },
    { role: 'user', text: 'rahasia', display_kind: 'hidden' },
    { role: 'tool', name: 'terminal', context: 'ls' },
  ];
  const items = normalizeHistoryRows(rows);
  assert.deepEqual(items.map((item) => item.role), ['user', 'assistant', 'tool']);
  assert.deepEqual(items.map((item) => item.key), ['h-0', 'h-1', 'h-3']);
});

test('normalizeHistoryRows tolerates a non-array snapshot', () => {
  assert.deepEqual(normalizeHistoryRows(undefined), []);
  assert.deepEqual(normalizeHistoryRows({ rows: [] }), []);
});

test('legacy glyph tool text is understood by the renderer', () => {
  assert.deepEqual(parseToolHeadline('⚙ read_file: src/a.ts'), { name: 'read_file', context: 'src/a.ts' });
  assert.deepEqual(parseToolHeadline('⚙ terminal'), { name: 'terminal', context: undefined });
  assert.equal(parseToolHeadline('halo biasa'), null);
});

test('live tool events carry status, duration and summary', () => {
  const running = toolMetaFromEvent('tool.start', { tool_id: 't1', name: 'web_search', context: 'hermes docs' });
  assert.equal(running?.status, 'running');
  assert.equal(running?.name, 'web_search');
  assert.equal(running?.context, 'hermes docs');

  const done = toolMetaFromEvent('tool.complete', {
    tool_id: 't1', name: 'web_search', summary: '3 hasil', result_text: 'judul 1', duration_s: 1.25,
  });
  assert.equal(done?.status, 'ok');
  assert.equal(done?.detail, 'judul 1');
  assert.equal(done?.summary, '3 hasil');
  assert.equal(done?.durationS, 1.25);

  const failed = toolMetaFromEvent('tool.complete', { tool_id: 't2', name: 'patch', result: { error: 'gagal' } });
  assert.equal(failed?.status, 'error');
  assert.equal(failed?.detail, 'gagal');
  assert.equal(toolMetaFromEvent('message.delta', {}), null);
});

test('a streaming item keeps its flag and sanitizes control characters', () => {
  const item = normalizeHistoryRow({ role: 'assistant', text: '\u001b[32msedang\u001b[0m menulis' }, 0, { streaming: true });
  assert.equal(item?.streaming, true);
  assert.equal(item?.text, 'sedang menulis');
});

test('TranscriptItem stays assignable to ChatMessage', () => {
  const item: TranscriptItem = { key: 'k', role: 'assistant', text: 'x' };
  const asChat: { key: string; role: 'user' | 'assistant' | 'tool' | 'system'; text: string } = item;
  assert.equal(asChat.text, 'x');
});
