
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseMarkdown } from '../transcript/markdown';
import { TranscriptMessage } from '../TranscriptMessage';

const DOC = [
  '# Laporan uji',
  '',
  'Paragraf dengan **tebal**, *miring*, `kode`, dan [tautan](https://example.com).',
  '',
  '- butir satu',
  '- butir dua',
  '',
  '```ts',
  'const a = 1;',
  '```',
  '',
  '| A | B |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '> catatan akhir',
].join('\n');

function renderAt(text: string) {
  return renderToStaticMarkup(
    <TranscriptMessage item={{ key: 's', role: 'assistant', text, streaming: true }} />,
  );
}

test('every prefix of a document parses without throwing', () => {
  for (let end = 0; end <= DOC.length; end += 1) {
    assert.doesNotThrow(() => parseMarkdown(DOC.slice(0, end)), `prefix ${end}`);
  }
});

test('streaming renders partial markdown without leaking markers or crashing', () => {
  const samples = [
    '',
    '## ',
    'Paragraf **tebal',
    'Paragraf *miring',
    'kode `belum',
    '[tautan](https://exa',
    '```py\nprint(1)',
    '| A | B |\n| --- ',
    '- butir\n  - anak',
    '> kutip',
  ];
  for (const sample of samples) {
    const html = renderAt(sample);
    assert.ok(html.includes('▍'), `caret missing for ${JSON.stringify(sample)}`);
    assert.doesNotMatch(html, /```/, `raw fence leaked for ${JSON.stringify(sample)}`);
  }
});

test('a chunk that arrives mid-word keeps the earlier text on screen', () => {
  const first = renderAt('Hasil akhir: 42');
  assert.match(first, /Hasil akhir: 42/);
  const second = renderAt('Hasil akhir: 42\n\n- langkah berikutnya');
  assert.match(second, /Hasil akhir: 42/);
  assert.match(second, /langkah berikutnya/);
});

test('the caret appears once, at the end of the last block', () => {
  const html = renderAt('Satu\n\nDua');
  assert.equal(html.split('▍').length - 1, 1);
  assert.match(html, /Dua ▍/);
});

test('a finished reply equals the same text rendered without streaming', () => {
  const streaming = renderAt(DOC);
  const settled = renderToStaticMarkup(<TranscriptMessage item={{ key: 's', role: 'assistant', text: DOC }} />);
  assert.equal(streaming.replace(/ ▍/g, '').replace(' aria-live="polite"', ''), settled);
});

test('a large transcript parses fast enough for a phone', () => {
  const big = Array.from({ length: 200 }, (_unused, index) => [
    `## Bagian ${index}`,
    'Kalimat penjelasan dengan **penekanan** dan `kode` pendek.',
    '',
    '- satu',
    '- dua',
    '',
    '```ts',
    `const value${index} = ${index};`,
    '```',
  ].join('\n')).join('\n\n');
  const started = performance.now();
  const blocks = parseMarkdown(big);
  const elapsed = performance.now() - started;
  assert.ok(blocks.length > 400);
  assert.ok(elapsed < 500, `parse took ${Math.round(elapsed)}ms`);
});
