
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, isSafeHref, type Block, type Inline } from '../transcript/markdown';

/** Flatten the AST into a compact string so assertions stay readable. */
function flatInline(nodes: Inline[]): string {
  return nodes.map((node) => {
    switch (node.type) {
      case 'text': return node.text;
      case 'code': return `\`${node.text}\``;
      case 'strong': return `**${flatInline(node.children)}**`;
      case 'emphasis': return `*${flatInline(node.children)}*`;
      case 'strike': return `~~${flatInline(node.children)}~~`;
      case 'link': return `[${flatInline(node.children)}](${node.href})${node.safe ? '' : '!'}`;
      case 'break': return '\n';
    }
  }).join('');
}

function flat(blocks: Block[], depth = 0): string {
  return blocks.map((block) => {
    switch (block.type) {
      case 'paragraph': return flatInline(block.children);
      case 'heading': return `${'#'.repeat(block.level)} ${flatInline(block.children)}`;
      case 'code': return `[code${block.language ? ':' + block.language : ''}]${block.code}[/code]`;
      case 'hr': return '[hr]';
      case 'blockquote': return `[quote]${flat(block.children, depth + 1)}[/quote]`;
      case 'list': return `[list${block.ordered ? ':' + block.start : ''}]${block.items
        .map((item) => `${flatInline(item.children)}${item.children.length && item.blocks.length ? '' : ''}${flat(item.blocks, depth + 1)}`)
        .join('|')}[/list]`;
      case 'table': return `[table]${[block.header, ...block.rows]
        .map((row) => row.map((cell) => flatInline(cell)).join(' ; '))
        .join(' / ')}[/table]`;
      case 'image': return `[img:${block.alt}](${block.src})`;
    }
  }).join('\n');
}

const parse = (source: string) => flat(parseMarkdown(source));

test('fenced code keeps inner markdown literal and records the language', () => {
  const source = '```ts\nconst x = **bukan bold**;\n- bukan list\n```';
  assert.equal(parse(source), '[code:ts]const x = **bukan bold**;\n- bukan list[/code]');
});

test('an unterminated fence (mid-stream) still renders as a code block', () => {
  assert.equal(parse('```sh\nls -la'), '[code:sh]ls -la[/code]');
});

test('inline code wins over bold and keeps backticks inside code spans', () => {
  assert.equal(parse('pakai `a ** b` sekarang'), 'pakai `a ** b` sekarang');
  assert.equal(parse('nilai ``kode ` kecil``'), 'nilai `kode ` kecil`');
});

test('bold, italic, strike and inline links parse inside a paragraph', () => {
  assert.equal(
    parse('**tebal** lalu *miring* dan ~~coret~~ serta [tautan](https://example.com/a?b=1)'),
    '**tebal** lalu *miring* dan ~~coret~~ serta [tautan](https://example.com/a?b=1)',
  );
});

test('snake_case identifiers are not turned into emphasis', () => {
  assert.equal(parse('pakai tool_read_file dan variabel snake_case_name'), 'pakai tool_read_file dan variabel snake_case_name');
});

test('headings clamp to six levels and keep inline formatting', () => {
  assert.equal(parse('# Judul **utama**'), '# Judul **utama**');
  assert.equal(parse('###### Catatan'), '###### Catatan');
  assert.equal(parse('####### bukan judul'), '####### bukan judul');
});

test('nested unordered and ordered lists keep their structure', () => {
  const source = ['- satu', '  - anak', '- dua', '', '1. langkah', '2. langkah dua'].join('\n');
  assert.equal(parse(source), '[list]satu[list]anak[/list]|dua[/list]\n[list:1]langkah|langkah dua[/list]');
});

test('tables parse header, alignment row and body cells', () => {
  const source = ['| Nama | Nilai |', '| :--- | ---: |', '| a | 1 |', '| b | 2 |'].join('\n');
  const blocks = parseMarkdown(source);
  assert.equal(blocks.length, 1);
  const table = blocks[0];
  assert.equal(table.type, 'table');
  if (table.type !== 'table') throw new Error('expected table');
  assert.deepEqual(table.align, ['left', 'right']);
  assert.equal(flat([table]), '[table]Nama ; Nilai / a ; 1 / b ; 2[/table]');
});

test('a pipe row without a separator row stays a paragraph', () => {
  assert.equal(parse('a | b\nc | d'), 'a | b\nc | d');
});

test('blockquote wraps nested markdown', () => {
  assert.equal(parse('> kutipan **tebal**\n> baris dua'), '[quote]kutipan **tebal**\nbaris dua[/quote]');
});

test('HTML never becomes markup: tags stay literal text', () => {
  const blocks = parseMarkdown('<script>alert(1)</script> dan <b>tebal</b>');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'paragraph');
  assert.equal(flat(blocks), '<script>alert(1)</script> dan <b>tebal</b>');
});

test('dangerous link schemes are marked unsafe, safe ones are not', () => {
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\nscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd']) {
    assert.equal(isSafeHref(href), false, href);
  }
  for (const href of ['https://example.com', 'http://example.com', 'mailto:a@b.c', 'tel:+628']) {
    assert.equal(isSafeHref(href), true, href);
  }
  assert.equal(parse('[klik](javascript:alert(1))'), '[klik](javascript:alert(1))!');
});

test('autolinks in angle brackets are links, bare brackets are not', () => {
  assert.equal(parse('buka <https://example.com/x>'), 'buka [https://example.com/x](https://example.com/x)');
  assert.equal(parse('bukan <tautan>'), 'bukan <tautan>');
});

test('unclosed emphasis markers stay literal instead of swallowing text', () => {
  assert.equal(parse('nilai **penting'), 'nilai **penting');
  assert.equal(parse('harga * 2'), 'harga * 2');
  assert.equal(parse('kode `belum ditutup'), 'kode `belum ditutup');
});

test('hard line breaks inside a paragraph are preserved', () => {
  assert.equal(parse('baris satu\nbaris dua'), 'baris satu\nbaris dua');
});

test('unicode and emoji survive parsing untouched', () => {
  assert.equal(parse('👩‍💻 menjalankan 漢字 dan مرحبا ✅'), '👩‍💻 menjalankan 漢字 dan مرحبا ✅');
  assert.equal(parse('- ✅ selesai\n- ❌ gagal'), '[list]✅ selesai|❌ gagal[/list]');
});

test('horizontal rules are recognised only on their own line', () => {
  assert.equal(parse('---'), '[hr]');
  assert.equal(parse('teks --- teks'), 'teks --- teks');
});

test('markdown images and MEDIA image tags parse as image blocks', () => {
  assert.equal(parse('Lihat ![diagram](https://example.com/chart.png)'), 'Lihat\n[img:diagram](https://example.com/chart.png)');
  assert.equal(parse('MEDIA:D:\\out\\snap.png'), '[img:snap.png](D:\\out\\snap.png)');
});
