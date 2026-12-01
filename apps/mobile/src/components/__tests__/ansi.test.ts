
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeTerminalText, stripAnsi } from '../transcript/ansi';

test('stripAnsi removes SGR colour and cursor codes but keeps the words', () => {
  const raw = '\u001b[1;32mhijau\u001b[0m dan \u001b[2K\u001b[1Gbersih';
  assert.equal(stripAnsi(raw), 'hijau dan bersih');
});

test('stripAnsi unwraps OSC 8 hyperlinks and keeps the visible label', () => {
  const raw = 'lihat \u001b]8;;https://hermes.nousresearch.com\u001b\\dokumen\u001b]8;;\u001b\\ ini';
  assert.equal(stripAnsi(raw), 'lihat dokumen ini');
});

test('sanitizeTerminalText keeps the last progress segment of a carriage-return line', () => {
  const raw = 'unduh 10%\runduh 55%\runduh 100%\nselesai';
  assert.equal(sanitizeTerminalText(raw), 'unduh 100%\nselesai');
});

test('sanitizeTerminalText drops lone surrogates so RN Text cannot crash', () => {
  assert.equal(sanitizeTerminalText('ok \ud800 rusak'), 'ok  rusak');
  assert.equal(sanitizeTerminalText('👩‍💻 utuh'), '👩‍💻 utuh');
});

test('sanitizeTerminalText strips control and zero-width characters but keeps meaningful Unicode', () => {
  const raw = '\u0000emoji 👩‍💻 kanji 漢字 arabic مرحبا mark é\u200b\ufeff\u202e';
  const clean = sanitizeTerminalText(raw);
  assert.equal(clean, 'emoji 👩‍💻 kanji 漢字 arabic مرحبا mark é');
});

test('sanitizeTerminalText normalises CRLF and trims trailing spaces per line', () => {
  assert.equal(sanitizeTerminalText('a  \r\nb\t\t\r\nc'), 'a\nb\nc');
});
