/**
 * A small, dependency-free Markdown parser tuned for chat transcripts on a
 * phone. It does not produce HTML and never evaluates anything: the output is a
 * plain object tree that the renderer maps onto React Native views. Raw HTML in
 * the source stays literal text, so `<script>` in a model reply is a sentence
 * about a script tag, not markup.
 *
 * Supported: fenced and indented code, ATX headings, bold/italic/strikethrough,
 * inline code, links and `<url>` autolinks, ordered and unordered lists with one
 * level of nesting, blockquotes, horizontal rules, and GFM pipe tables.
 */

import { extractMediaSegments } from '../../lib/hermes/media';

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'emphasis'; children: Inline[] }
  | { type: 'strike'; children: Inline[] }
  | { type: 'link'; href: string; safe: boolean; children: Inline[] }
  | { type: 'break' };

export type Alignment = 'left' | 'center' | 'right' | null;

export type ListItem = {
  /** The item's first paragraph, rendered next to the bullet or number. */
  children: Inline[];
  /** Nested lists or code blocks that belong to the same item. */
  blocks: Block[];
};

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'blockquote'; children: Block[] }
  | { type: 'table'; align: Alignment[]; header: Inline[][]; rows: Inline[][][] }
  | { type: 'image'; alt: string; src: string }
  | { type: 'hr' };

const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);

/**
 * True only for schemes a phone can hand to the OS. `javascript:`, `data:` and
 * `file:` are rejected, and so is anything with whitespace or control
 * characters smuggled into the scheme (`java\nscript:`).
 */
export function isSafeHref(href: string): boolean {
  const value = String(href ?? '').trim();
  if (!value) return false;
  if (/[\u0000-\u0020\u007F]/.test(value)) return false;
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  if (!match) return false;
  return SAFE_SCHEMES.has(match[1].toLowerCase());
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;
const HR = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const BULLET = /^( *)([-*+])( +)(.*)$/;
const NUMBER = /^( *)(\d{1,9})([.)])( +)(.*)$/;
const TABLE_DIVIDER = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;

function splitRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inCode = 0;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '\\' && line[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (char === '`') {
      inCode = inCode ? 0 : 1;
      current += char;
    } else if (char === '|' && !inCode) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  const trimmed = cells.map((cell) => cell.trim());
  if (trimmed.length > 1 && trimmed[0] === '') trimmed.shift();
  if (trimmed.length > 1 && trimmed[trimmed.length - 1] === '') trimmed.pop();
  return trimmed;
}

function alignments(line: string): Alignment[] | null {
  if (!TABLE_DIVIDER.test(line)) return null;
  return splitRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line) return false;
  if (FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line)) return true;
  if (BULLET.test(line) || NUMBER.test(line)) return true;
  if (line.includes('|') && index + 1 < lines.length && alignments(lines[index + 1])) return true;
  return false;
}

const WORD = /[A-Za-z0-9]/;

function parseInline(source: string): Inline[] {
  const nodes: Inline[] = [];
  let buffer = '';
  let i = 0;

  const flush = () => {
    if (buffer) {
      nodes.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (i < source.length) {
    const char = source[i];

    if (char === '\\' && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!|~<>]/.test(source[i + 1])) {
      buffer += source[i + 1];
      i += 2;
      continue;
    }

    if (char === '\n') {
      flush();
      nodes.push({ type: 'break' });
      i += 1;
      continue;
    }

    if (char === '`') {
      const run = /^`+/.exec(source.slice(i))![0];
      const close = source.indexOf(run, i + run.length);
      if (close >= 0) {
        let text = source.slice(i + run.length, close).replace(/\n/g, ' ');
        if (text.length > 1 && text.startsWith(' ') && text.endsWith(' ') && text.trim()) {
          text = text.slice(1, -1);
        }
        flush();
        nodes.push({ type: 'code', text });
        i = close + run.length;
        continue;
      }
      buffer += run;
      i += run.length;
      continue;
    }

    if (char === '<') {
      const auto = /^<((?:https?:\/\/|mailto:|tel:)[^\s<>]+)>/i.exec(source.slice(i));
      if (auto) {
        flush();
        nodes.push({
          type: 'link',
          href: auto[1],
          safe: isSafeHref(auto[1]),
          children: [{ type: 'text', text: auto[1] }],
        });
        i += auto[0].length;
        continue;
      }
      buffer += char;
      i += 1;
      continue;
    }

    if (char === '[') {
      const label = /^\[((?:[^[\]\\]|\\.|\[[^\]]*\])*)\]/.exec(source.slice(i));
      if (label && source[i + label[0].length] === '(') {
        const hrefStart = i + label[0].length + 1;
        let depth = 1;
        let cursor = hrefStart;
        while (cursor < source.length && depth > 0) {
          const next = source[cursor];
          if (next === '(') depth += 1;
          else if (next === ')') depth -= 1;
          cursor += 1;
        }
        const href = source.slice(hrefStart, cursor - 1);
        if (depth === 0 && href && !/[\s]/.test(href)) {
          flush();
          nodes.push({
            type: 'link',
            href,
            safe: isSafeHref(href),
            children: parseInline(label[1]),
          });
          i = cursor;
          continue;
        }
      }
      buffer += char;
      i += 1;
      continue;
    }

    const emphasis = matchEmphasis(source, i);
    if (emphasis) {
      flush();
      nodes.push(emphasis.node);
      i = emphasis.end;
      continue;
    }

    buffer += char;
    i += 1;
  }

  flush();
  return nodes;
}

type EmphasisMatch = { node: Inline; end: number };

function matchEmphasis(source: string, index: number): EmphasisMatch | null {
  const rest = source.slice(index);
  const candidates: { delim: string; type: 'strong' | 'emphasis' | 'strike' }[] = [
    { delim: '**', type: 'strong' },
    { delim: '__', type: 'strong' },
    { delim: '~~', type: 'strike' },
    { delim: '*', type: 'emphasis' },
    { delim: '_', type: 'emphasis' },
  ];

  for (const { delim, type } of candidates) {
    if (!rest.startsWith(delim)) continue;
    // `**` must not be read as an empty `*` pair, and `***x***` stays a single
    // literal run rather than two overlapping emphasis spans.
    if (rest.startsWith(delim + delim[0])) continue;
    const after = source[index + delim.length];
    if (after === undefined || /\s/.test(after)) continue;
    if (delim[0] === '_' && index > 0 && WORD.test(source[index - 1])) continue;

    let cursor = index + delim.length;
    let close = -1;
    while (cursor < source.length) {
      close = source.indexOf(delim, cursor);
      if (close < 0) break;
      const content = source.slice(index + delim.length, close);
      const beforeClose = source[close - 1];
      const afterClose = source[close + delim.length];
      const wordSafe = delim[0] !== '_' || afterClose === undefined || !WORD.test(afterClose);
      if (content.trim() && beforeClose && !/\s/.test(beforeClose) && wordSafe && close > index + delim.length) {
        return {
          node: { type, children: parseInline(content) } as Inline,
          end: close + delim.length,
        };
      }
      cursor = close + 1;
    }
    return null;
  }
  return null;
}

function parseBlocks(input: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < input.length) {
    const line = input[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1][0];
      const body: string[] = [];
      i += 1;
      while (i < input.length) {
        const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(input[i]);
        if (closing && closing[1][0] === marker && closing[1].length >= fence[1].length) {
          i += 1;
          break;
        }
        body.push(input[i]);
        i += 1;
      }
      blocks.push({ type: 'code', language: (fence[2] || '').toLowerCase(), code: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading && (heading[2] !== undefined || /^ {0,3}#{1,6}[ \t]*$/.test(line))) {
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        children: parseInline((heading[2] || '').trim()),
      });
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < input.length && QUOTE.test(input[i])) {
        body.push(QUOTE.exec(input[i])![1]);
        i += 1;
      }
      blocks.push({ type: 'blockquote', children: parseBlocks(body) });
      continue;
    }

    if (BULLET.test(line) || NUMBER.test(line)) {
      const parsed = parseList(input, i);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    if (line.includes('|') && i + 1 < input.length && alignments(input[i + 1])) {
      const header = splitRow(line);
      const align = alignments(input[i + 1])!;
      i += 2;
      const rows: Inline[][][] = [];
      while (i < input.length && input[i].trim() && input[i].includes('|')) {
        const cells = splitRow(input[i]);
        rows.push(header.map((_cell, column) => parseInline(cells[column] ?? '')));
        i += 1;
      }
      blocks.push({
        type: 'table',
        align,
        header: header.map((cell) => parseInline(cell)),
        rows,
      });
      continue;
    }

    const body: string[] = [line];
    i += 1;
    while (i < input.length && input[i].trim() && !isBlockStart(input, i)) {
      body.push(input[i]);
      i += 1;
    }
    const paragraphSource = body.join('\n').trim();
    const segments = extractMediaSegments(paragraphSource);
    if (segments.length === 0) {
      blocks.push({ type: 'paragraph', children: parseInline(paragraphSource) });
    } else {
      for (const seg of segments) {
        if (seg.type === 'image') {
          blocks.push({ type: 'image', alt: seg.alt, src: seg.src });
        } else if (seg.text.trim()) {
          blocks.push({ type: 'paragraph', children: parseInline(seg.text) });
        }
      }
    }
  }

  return blocks;
}

function stripMarker(indent: string, content: string): string[] {
  const pad = indent.length + 2;
  return content.split('\n').map((line) => (line.startsWith(' '.repeat(pad)) ? line.slice(pad) : line.replace(/^ {0,3}/, '')));
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = BULLET.test(lines[start]) ? BULLET.exec(lines[start])! : null;
  const ordered = first === null;
  const numberMatch = ordered ? NUMBER.exec(lines[start])! : null;
  const startNumber = ordered ? Number(numberMatch![2]) : 1;

  const items: ListItem[] = [];
  let current: string[] | null = null;
  let i = start;

  const push = () => {
    if (!current) return;
    const parsed = parseBlocks(current);
    const firstBlock = parsed.find((block) => block.type === 'paragraph');
    const children = firstBlock && firstBlock.type === 'paragraph' ? firstBlock.children : [];
    const blocks = parsed.filter((block) => block !== firstBlock);
    items.push({ children, blocks });
    current = null;
  };

  while (i < lines.length) {
    const line = lines[i];

    const bullet = BULLET.exec(line);
    const number = NUMBER.exec(line);
    const isItem = ordered ? Boolean(number) : Boolean(bullet);
    const markerIndent = isItem ? (ordered ? number![1] : bullet![1]).length : 0;

    if (isItem && markerIndent === 0) {
      push();
      const content = ordered ? number![5] : bullet![4];
      current = [content];
      i += 1;
      continue;
    }

    if (!current) break;

    // A different block at the left margin ends this list: the other marker
    // type, a heading, a fence, a quote or a table.
    if (!/^ {1,}/.test(line) && (BULLET.test(line) || NUMBER.test(line) || isBlockStart(lines, i))) {
      break;
    }

    if (!line.trim()) {
      // A blank line continues the item only when more of the list follows.
      let lookahead = i + 1;
      while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
      if (lookahead >= lines.length) break;
      const next = lines[lookahead];
      const continues = BULLET.test(next) || NUMBER.test(next) || /^ {2,}\S/.test(next);
      if (!continues) break;
      current.push('');
      i += 1;
      continue;
    }

    if (/^ {2,}\S/.test(line) || bullet || number) {
      const indent = /^ */.exec(line)![0];
      current.push(...stripMarker(indent, line));
      i += 1;
      continue;
    }

    break;
  }

  push();
  return { block: { type: 'list', ordered, start: startNumber, items }, next: i };
}

/** Parse transcript Markdown into renderable blocks. Never throws on bad input. */
export function parseMarkdown(source: string): Block[] {
  if (!source) return [];
  const normalised = String(source)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
  if (!normalised) return [];
  return parseBlocks(normalised.split('\n'));
}
