import test from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageContext } from '../../lib/i18nContext';
import type { PendingPrompt } from '../../lib/hermes/types';
import { PromptSheetCard } from '../PromptSheetCard';

function withLang(lang: 'id' | 'en', node: ReactElement) {
  return renderToStaticMarkup(
    <LanguageContext.Provider
      value={{
        lang,
        setLang: async () => {},
        toggleLang: async () => {},
        tx: (idText, enText) => (lang === 'en' ? enText : idText),
      }}
    >
      {node}
    </LanguageContext.Provider>,
  );
}

test('PromptSheetCard renders single-select clarify choices cleanly', () => {
  const prompt: PendingPrompt = {
    key: 'p1',
    kind: 'clarify',
    sessionId: 's1',
    promptId: 'pr-1',
    description: 'Which environment should I deploy to?',
    choices: ['Staging', 'Production'],
    questions: [{ qid: 'q1', question: 'Which environment should I deploy to?', choices: ['Staging', 'Production'], multiSelect: false }],
  };

  const html = withLang('en', <PromptSheetCard prompt={prompt} onSubmit={() => {}} />);
  assert.match(html, /Question from Hermes/);
  assert.match(html, /Which environment should I deploy to\?/);
  assert.match(html, /Staging/);
  assert.match(html, /Production/);
  assert.match(html, /Or write another answer…/);
});

test('PromptSheetCard renders multi-select checkbox controls cleanly', () => {
  const prompt: PendingPrompt = {
    key: 'p2',
    kind: 'clarify',
    sessionId: 's1',
    promptId: 'pr-2',
    description: 'Select features to enable',
    choices: ['Push alerts', 'Auto-reconnect'],
    multiSelect: true,
    questions: [{ qid: 'q1', question: 'Select features to enable', choices: ['Push alerts', 'Auto-reconnect'], multiSelect: true }],
  };

  const html = withLang('id', <PromptSheetCard prompt={prompt} onSubmit={() => {}} />);
  assert.match(html, /Pertanyaan dari Hermes/);
  assert.match(html, /Push alerts/);
  assert.match(html, /Auto-reconnect/);
  assert.match(html, /role="checkbox"/);
});

test('PromptSheetCard renders multi-question stepper and replay checkmarks', () => {
  const prompt: PendingPrompt = {
    key: 'p3',
    kind: 'clarify',
    sessionId: 's1',
    frameId: 12,
    description: 'Q1\nQ2',
    choices: ['Alpha', 'Beta'],
    answers: { q1: 'Alpha' },
    questions: [
      { qid: 'q1', question: 'Pick letter 1', choices: ['Alpha', 'Beta'] },
      { qid: 'q2', question: 'Pick letter 2', choices: ['Gamma', 'Delta'] },
    ],
  };

  const html = withLang('id', <PromptSheetCard prompt={prompt} onSubmit={() => {}} />);
  assert.match(html, /1 dari 2/);
  assert.match(html, /Pick letter 1/);
  assert.match(html, /Kirim semua \(1\/2\)/);
});

test('PromptSheetCard renders approval command card respecting allowPermanent false', () => {
  const prompt: PendingPrompt = {
    key: 'a1',
    kind: 'approval',
    sessionId: 's1',
    promptId: 'apr-1',
    description: 'Run dangerous shell command',
    command: 'rm -rf ./tmp-build',
    risk: 'Deletes files permanently',
    choices: ['once', 'session', 'deny'],
    allowPermanent: false,
  };

  const html = withLang('id', <PromptSheetCard prompt={prompt} onSubmit={() => {}} />);
  assert.match(html, /Butuh persetujuan/);
  assert.match(html, /rm -rf \.\/tmp-build/);
  assert.match(html, /Deletes files permanently/);
  assert.match(html, /Izinkan sekali/);
  assert.match(html, /Tolak/);
  assert.doesNotMatch(html, /Selalu izinkan/);
});

test('PromptSheetCard renders masked sudo input prompt', () => {
  const prompt: PendingPrompt = {
    key: 's1',
    kind: 'sudo',
    sessionId: 's1',
    frameId: 'srv-9',
    description: 'Kata sandi sudo: apt update',
    choices: [],
  };

  const html = withLang('id', <PromptSheetCard prompt={prompt} onSubmit={() => {}} />);
  assert.match(html, /Kata sandi sudo/);
  assert.match(html, /type="password"/);
});
