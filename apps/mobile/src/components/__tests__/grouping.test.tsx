import test from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageContext } from '../../lib/i18nContext';
import type { ChatMessage } from '../../lib/hermes/types';
import { HermesThinkingIndicator } from '../HermesThinkingIndicator';
import { TranscriptMessage } from '../TranscriptMessage';
import { TranscriptToolGroup } from '../TranscriptToolGroup';
import { groupTranscriptItems, summarizeToolGroup } from '../transcript/grouping';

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

test('groupTranscriptItems collapses 4 consecutive tool messages into one tool_group', () => {
  const messages: ChatMessage[] = [
    { key: 'u1', role: 'user', text: 'check repo' },
    { key: 't1', role: 'tool', text: '', tool: { name: 'terminal', context: 'pwd', detail: '/repo', status: 'ok', durationS: 0.2 } },
    { key: 't2', role: 'tool', text: '', tool: { name: 'terminal', context: 'ls', detail: 'a\nb', status: 'ok', durationS: 0.3 } },
    { key: 't3', role: 'tool', text: '', tool: { name: 'read_file', context: 'README.md', detail: '# Hi', status: 'ok', durationS: 0.1 } },
    { key: 't4', role: 'tool', text: '', tool: { name: 'terminal', context: 'git status', detail: 'clean', status: 'ok', durationS: 0.4 } },
    { key: 'a1', role: 'assistant', text: 'Done.' },
  ];

  const entries = groupTranscriptItems(messages);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, 'message');
  assert.equal(entries[1].kind, 'tool_group');
  if (entries[1].kind === 'tool_group') {
    assert.equal(entries[1].tools.length, 4);
  }
  assert.equal(entries[2].kind, 'message');

  const idSummary = summarizeToolGroup(messages.slice(1, 5), 'id');
  assert.equal(idSummary.totalCount, 4);
  assert.match(idSummary.headline, /4 eksekusi tool/);
  assert.match(idSummary.headline, /terminal, read_file/);
});

test('TranscriptToolGroup renders collapsed dropdown by default and surfaces skill milestones', () => {
  const tools: ChatMessage[] = [
    {
      key: 't1',
      role: 'tool',
      text: '',
      tool: {
        name: 'terminal',
        context: 'echo hidden-terminal-output',
        detail: 'SECRET_TERMINAL_OUTPUT_123',
        status: 'ok',
        durationS: 0.5,
      },
    },
    {
      key: 't2',
      role: 'tool',
      text: '',
      tool: {
        name: 'skill_manage',
        args: { action: 'create', name: 'video-editor' },
        context: 'create · video-editor',
        summary: 'Saved SKILL.md',
        status: 'ok',
        durationS: 0.2,
      },
    },
    {
      key: 't3',
      role: 'tool',
      text: '',
      tool: {
        name: 'skill_view',
        args: { name: 'video-editor' },
        context: 'video-editor',
        summary: 'Verified workflow triggers',
        status: 'ok',
        durationS: 0.1,
      },
    },
  ];

  const html = withLang('id', <TranscriptToolGroup tools={tools} />);
  assert.match(html, /data-testid="transcript-tool-group"|testID="transcript-tool-group"|3 eksekusi tool/);
  assert.match(html, /Detail ▾/);
  // Raw multi-line terminal detail stays hidden until user taps dropdown.
  assert.doesNotMatch(html, /SECRET_TERMINAL_OUTPUT_123/);
  // Small skill milestones remain visible outside the collapsed list.
  assert.match(html, /Skill dibuat/);
  assert.match(html, /Skill dievaluasi/);
  assert.match(html, /video-editor/);

  const expandedHtml = withLang('en', <TranscriptToolGroup tools={tools} defaultExpanded />);
  assert.match(expandedHtml, /3 tool calls/);
  assert.match(expandedHtml, /Hide ▴/);
  assert.match(expandedHtml, /echo hidden-terminal-output/);
});

test('HermesThinkingIndicator renders animated status bar, timer, and reasoning toggle', () => {
  const html = withLang(
    'en',
    <HermesThinkingIndicator
      phaseLabel="Reasoning…"
      detailText="Checking plugin compatibility"
      reasoningText="Step 1: verify gateway attach fallback"
      startedAt={Date.now() - 5000}
    />,
  );
  assert.match(html, /HERMES/);
  assert.match(html, /Reasoning…/);
  assert.match(html, /Checking plugin compatibility/);
  assert.match(html, /View reasoning ▾/);
});

test('TranscriptMessage renders inline activity card when item.activity is set while preserving plain system rows', () => {
  const activityHtml = withLang(
    'id',
    <TranscriptMessage
      item={{
        key: 'act-1',
        role: 'system',
        text: 'Skill video-editor siap digunakan.',
        activity: {
          kind: 'review',
          tone: 'ok',
          title: 'Evaluasi mandiri & skill',
          detail: 'Skill video-editor siap digunakan.',
        },
      }}
    />,
  );
  assert.match(activityHtml, /Tinjauan/);
  assert.match(activityHtml, /Evaluasi mandiri &amp; skill/);
  assert.match(activityHtml, /Skill video-editor siap digunakan\./);

  const plainSystemHtml = withLang(
    'id',
    <TranscriptMessage item={{ key: 's1', role: 'system', text: 'sesi dimulai' }} />,
  );
  assert.match(plainSystemHtml, /Sistem/);
  assert.match(plainSystemHtml, /sesi dimulai/);
});
