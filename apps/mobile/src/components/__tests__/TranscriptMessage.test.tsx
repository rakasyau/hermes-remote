import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { TranscriptMessage, type TranscriptMessageProps } from '../TranscriptMessage';

type Item = TranscriptMessageProps['item'];

const assistant = (text: string, extra: Partial<Item> = {}): Item => ({
  key: 'a-1', role: 'assistant', text, ...extra,
});

const render = (item: Item, props: Partial<TranscriptMessageProps> = {}) =>
  renderToStaticMarkup(<TranscriptMessage item={item} {...props} />);

test('an assistant reply renders markdown structure, not raw markers', () => {
  const html = render(assistant('## Ringkasan\n\n- **satu**\n- dua\n\n```ts\nconst a = 1;\n```'));
  assert.match(html, /Ringkasan/);
  assert.doesNotMatch(html, /##\s*Ringkasan/);
  assert.doesNotMatch(html, /\*\*satu\*\*/);
  assert.match(html, /satu/);
  assert.match(html, /const a = 1;/);
  assert.match(html, /ts/);
});

test('assistant rows are announced politely while streaming and carry a caret', () => {
  const html = render(assistant('sedang menulis', { streaming: true }));
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /▍/);
  assert.match(html, /sedang menulis/);
});

test('a finished assistant row has no caret', () => {
  assert.doesNotMatch(render(assistant('selesai')), /▍/);
});

test('user text is shown literally: markdown markers stay as typed', () => {
  const html = render({ key: 'u-1', role: 'user', text: 'pakai **bintang** dan `backtick`' });
  assert.match(html, /\*\*bintang\*\*/);
  assert.match(html, /`backtick`/);
});

test('user text drops control bytes but keeps the formatting the user typed', () => {
  const html = render({ key: 'u-2', role: 'user', text: '\u001b[31mmerah\u001b[0m **tetap** bintang\u0007' });
  assert.doesNotMatch(html, /\u001b\[/);
  assert.match(html, /merah/);
  assert.match(html, /\*\*tetap\*\*/);
});

test('role labels are Indonesian and exposed to screen readers', () => {
  const user = render({ key: 'u-1', role: 'user', text: 'halo' });
  assert.match(user, /Kamu/);
  assert.match(user, /aria-label="Pesan kamu"/);

  const system = render({ key: 's-1', role: 'system', text: 'sesi dimulai' });
  assert.match(system, /Sistem/);
});

test('ANSI and control characters never reach the screen', () => {
  const html = render(assistant('\u001b[1;31mmerah\u001b[0m\u0007 dan\u200b bersih'));
  assert.doesNotMatch(html, /\u001b\[/);
  assert.doesNotMatch(html, /\[1;31m/);
  assert.match(html, /merah dan bersih/);
});

test('tool rows render a collapsed card with the tool name and an Indonesian expander', () => {
  const html = render({
    key: 't-1', role: 'tool', text: '⚙ read_file: src/a.ts',
    tool: { name: 'read_file', context: 'src/a.ts', detail: 'ISI_RHASIA_FILE', status: 'ok' },
  });
  assert.match(html, /read_file/);
  assert.match(html, /src\/a\.ts/);
  assert.match(html, /Lihat keluaran/);
  assert.doesNotMatch(html, /ISI_RHASIA_FILE/);
  assert.doesNotMatch(html, /⚙/);
});

test('legacy glyph tool text is cleaned even without tool metadata', () => {
  const html = render({ key: 't-2', role: 'tool', text: '⚙ terminal: ls -la' });
  assert.match(html, /terminal/);
  assert.match(html, /ls -la/);
  assert.doesNotMatch(html, /⚙/);
});

test('tool output can start expanded, and long output scrolls instead of overflowing', () => {
  const html = render(
    {
      key: 't-3', role: 'tool', text: '⚙ terminal: ls',
      tool: { name: 'terminal', context: 'ls', detail: 'baris satu\nbaris dua', status: 'ok' },
    },
    { defaultExpandedTools: true },
  );
  assert.match(html, /baris satu/);
  assert.match(html, /Sembunyikan keluaran/);
  assert.match(html, /data-testid="transcript-tool-output"/);
});

test('a failing tool is labelled as an error, not silently green', () => {
  const html = render({
    key: 't-4', role: 'tool', text: '⚙ patch',
    tool: { name: 'patch', status: 'error', detail: 'gagal menulis' },
  }, { defaultExpandedTools: true });
  assert.match(html, /Gagal/);
});

test('tables scroll horizontally inside their own container', () => {
  const html = render(assistant('| Nama | Nilai |\n| --- | --- |\n| a | 1 |'));
  assert.match(html, /data-testid="transcript-table-scroll"/);
  assert.match(html, /Nama/);
  assert.match(html, /a/);
});

test('links are pressable and safe schemes only; unsafe ones stay plain text', () => {
  const safe = render(assistant('buka [dokumen](https://hermes.nousresearch.com/docs)'));
  assert.match(safe, /role="link"/);
  assert.match(safe, /dokumen/);

  const unsafe = render(assistant('[klik](javascript:alert(1))'));
  assert.doesNotMatch(unsafe, /role="link"/);
  assert.doesNotMatch(unsafe, /href="javascript/);
  assert.match(unsafe, /klik/);
});

test('raw HTML is text, never an element', () => {
  const html = render(assistant('<img src=x onerror="alert(1)"> <b>tebal</b>'));
  assert.doesNotMatch(html, /<img/);
  // Escaped text is fine; an element or an inline handler attribute is not.
  assert.match(html, /&lt;img src=x/);
  assert.doesNotMatch(html, /<img /);
  assert.doesNotMatch(html, /onerror="/);
});

test('unicode, emoji and RTL text survive rendering', () => {
  const html = render(assistant('👩‍💻 漢字 مرحبا café ✅ tidak rusak'));
  for (const piece of ['👩‍💻', '漢字', 'مرحبا', 'café', '✅']) assert.match(html, new RegExp(piece));
});

test('an empty streaming row still renders a caret instead of a blank bubble', () => {
  const html = render(assistant('', { streaming: true }));
  assert.match(html, /▍/);
});

test('an unterminated fence mid-stream renders as code, not as escaped markers', () => {
  const html = render(assistant('```py\nprint("halo")', { streaming: true }));
  assert.match(html, /print\(&#x27;halo&#x27;\)|print\(&quot;halo&quot;\)|print\(&quot;halo/);
  assert.doesNotMatch(html, /```/);
});

test('assistant MEDIA image tags, markdown images, and structured image attachments render image cards', () => {
  const mediaHtml = render(assistant('Hasil render:\nMEDIA:D:\\temp\\chart.png'));
  assert.match(mediaHtml, /data-testid="transcript-image"/);
  assert.match(mediaHtml, /chart\.png/);
  assert.doesNotMatch(mediaHtml, /MEDIA:D:/);

  const mdHtml = render(assistant('![pratinjau](https://example.com/preview.png)'));
  assert.match(mdHtml, /data-testid="transcript-image"/);
  assert.match(mdHtml, /pratinjau/);

  const structHtml = render({
    key: 'a-img',
    role: 'assistant',
    text: 'Ini hasilnya\n[gambar]',
    images: [`data:image/png;base64,${'A'.repeat(40)}`],
  });
  assert.match(structHtml, /data-testid="transcript-image"/);
  assert.doesNotMatch(structHtml, /\[gambar\]/);
});
