import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRelativeTime, normalizeLanguage, translate } from '../i18nCore.ts';

test('translate selects Indonesian or English strings', () => {
  assert.equal(translate('id', 'Sesi baru', 'New session'), 'Sesi baru');
  assert.equal(translate('en', 'Sesi baru', 'New session'), 'New session');
  assert.equal(normalizeLanguage('en'), 'en');
  assert.equal(normalizeLanguage('other'), 'id');
});

test('formatRelativeTime formats relative intervals for id and en', () => {
  const now = Date.now() / 1000;
  assert.equal(formatRelativeTime(0, 'id'), '');
  assert.equal(formatRelativeTime(now - 10, 'id'), 'baru saja');
  assert.equal(formatRelativeTime(now - 10, 'en'), 'just now');
  assert.equal(formatRelativeTime(now - 180, 'id'), '3 mnt lalu');
  assert.equal(formatRelativeTime(now - 180, 'en'), '3m ago');
  assert.equal(formatRelativeTime(now - 7200, 'id'), '2 jam lalu');
  assert.equal(formatRelativeTime(now - 7200, 'en'), '2h ago');
  assert.equal(formatRelativeTime(now - 172800, 'id'), '2 hari lalu');
  assert.equal(formatRelativeTime(now - 172800, 'en'), '2d ago');
});
