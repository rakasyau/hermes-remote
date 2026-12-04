import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSessionDeepLink,
  cancelAllLocalNotifications,
  cancelLocalNotification,
  classifyNotificationFrame,
  hasNotificationPermission,
  isNotificationsSupported,
  requestNotificationPermission,
  showLocalNotification,
} from '../notifications.ts';
import type { NotificationFrameContext } from '../notifications.ts';

const context = (overrides: Partial<NotificationFrameContext> = {}): NotificationFrameContext => ({
  gatewayId: 'gateway', lang: 'en', appState: 'active', focusedGatewayId: 'gateway', focusedSessionId: 'chat',
  activeSessions: new Map(), sessionTitles: new Map(), pendingInputNotifications: new Map(),
  ...overrides,
});

function event(type: string, payload: Record<string, unknown> = {}, sessionId = 'chat') {
  return { method: 'event', params: { type, session_id: sessionId, payload } };
}

test('build an encoded session link and safely handle a missing native module', async () => {
  const deepLink = buildSessionDeepLink('local/gateway', 'sesi ?');
  assert.equal(deepLink, 'hermesremote://session/local%2Fgateway/sesi%20%3F');
  assert.equal(isNotificationsSupported(), false);
  assert.equal(await hasNotificationPermission(), false);
  assert.equal(await requestNotificationPermission(), false);
  assert.equal(await showLocalNotification({ id: 'a', channel: 'input_needed', title: 'Input', body: 'Choose', deepLink }), false);
  await cancelLocalNotification('a');
  await cancelAllLocalNotifications();
});

test('input notifications are localized, sanitized and marked focused only for the matching foreground chat', () => {
  const ctx = context();
  const frame = event('clarify.request', { prompt_id: 'p1', question: '\u001b[33mPick\n one\u001b[0m' });
  const focused = classifyNotificationFrame(frame, ctx);
  assert.equal(focused?.action, 'notify');
  if (focused?.action !== 'notify') return;
  assert.equal(focused.isFocusedInForeground, true);
  assert.equal(focused.notification.channel, 'input_needed');
  assert.equal(focused.notification.body, 'Pick one');
  assert.equal(focused.notification.title, 'Hermes needs your input');
  assert.equal(focused.notification.deepLink, 'hermesremote://session/gateway/chat');

  const background = classifyNotificationFrame(frame, { ...ctx, lang: 'id', appState: 'background' });
  assert.equal(background?.action, 'notify');
  if (background?.action !== 'notify') return;
  assert.equal(background.isFocusedInForeground, false);
  assert.equal(background.notification.title, 'Hermes membutuhkan jawaban');
  assert.equal(background.notification.id, focused.notification.id);
});

test('request.cancel and canonical settled events cancel the original notification', () => {
  const ctx = context();
  const cases = [
    [{ method: 'sudo', id: 0, params: { session_id: 'chat', command: 'ls' } }, event('request.cancel', { id: 0 }, '')],
    [event('clarify.request', { prompt_id: 'p1', question: 'Which one?' }), event('clarify.settled', { prompt_id: 'p1' })],
    [event('approval.request', { prompt_id: 'p2', command: 'ls' }), event('approval.settled', { prompt_id: 'p2' })],
    [{ method: 'approval', id: 'frame-7', params: { session_id: 'chat', request_id: 'approval-7' } },
      event('approval.cancelled', { request_ids: ['approval-7'] })],
  ];
  for (const [arrived, settled] of cases) {
    const decision = classifyNotificationFrame(arrived, ctx);
    assert.equal(decision?.action, 'notify');
    if (decision?.action === 'notify') {
      assert.deepEqual(classifyNotificationFrame(settled, ctx), { action: 'cancel', notificationId: decision.notification.id });
    }
  }
});

test('approval.cancelled can clear multiple approval notifications only on its gateway', () => {
  const ctx = context();
  const frames = ['a', 'b'].map((id) => ({ method: 'approval', id, params: { session_id: 'chat', request_id: `approval-${id}` } }));
  const shown = frames.map((frame) => classifyNotificationFrame(frame, ctx));
  const other = classifyNotificationFrame(frames[0], { ...ctx, gatewayId: 'other' });
  const result = classifyNotificationFrame(event('approval.cancelled', { request_ids: [] }), ctx);
  assert.equal(result?.action, 'cancel');
  if (result?.action === 'cancel') {
    assert.deepEqual(
      [result.notificationId, ...(result.additionalNotificationIds ?? [])],
      shown.map((item) => item?.action === 'notify' ? item.notification.id : null),
    );
  }
  assert.equal(other?.action, 'notify');
  assert.equal(ctx.pendingInputNotifications?.size, 1);
});

test('canonical and direct approval frames sharing a request ID replace one notification', () => {
  const ctx = context();
  const canonical = classifyNotificationFrame(event('approval.request', { prompt_id: 'shared' }), ctx);
  const direct = classifyNotificationFrame({
    method: 'approval', id: 'frame-id', params: { session_id: 'chat', request_id: 'shared' },
  }, ctx);
  assert.equal(canonical?.action, 'notify');
  assert.equal(direct?.action, 'notify');
  if (canonical?.action === 'notify' && direct?.action === 'notify') {
    assert.equal(direct.notification.id, canonical.notification.id);
    assert.deepEqual(classifyNotificationFrame(event('request.cancel', { id: 'frame-id' }), ctx), {
      action: 'cancel', notificationId: canonical.notification.id,
    });
  }
});

test('message.complete requires a tracked run, tracks titles, and ignores repeats and focused sessions', () => {
  const ctx = context({ focusedSessionId: 'other' });
  const complete = event('message.complete', { text: 'Reply finished' });
  assert.equal(classifyNotificationFrame(complete, ctx), null);
  assert.equal(classifyNotificationFrame(event('session.info', { title: 'My session' }), ctx), null);
  assert.equal(classifyNotificationFrame(event('tool.start'), ctx), null);
  assert.equal(classifyNotificationFrame(complete, { ...ctx, gatewayId: 'other' }), null);
  const decision = classifyNotificationFrame(complete, ctx);
  assert.equal(decision?.action, 'notify');
  if (decision?.action === 'notify') {
    assert.equal(decision.notification.title, 'My session');
    assert.equal(decision.notification.body, 'Reply finished');
    assert.equal(decision.notification.channel, 'process_done');
  }
  assert.equal(classifyNotificationFrame(complete, ctx), null);
  assert.equal(classifyNotificationFrame(event('message.start'), ctx), null);
  assert.equal(classifyNotificationFrame(complete, { ...ctx, focusedSessionId: 'chat' }), null);
  assert.equal(ctx.activeSessions.size, 0);
});

test('background and subagent completions notify outside the focused chat', () => {
  const ctx = context();
  for (const type of ['background.complete', 'subagent.complete']) {
    const frame = event(type, { task_id: 'a1', preview: 'Finished' });
    assert.equal(classifyNotificationFrame(frame, ctx), null);
    const decision = classifyNotificationFrame(frame, { ...ctx, appState: 'background' });
    assert.equal(decision?.action, 'notify');
    if (decision?.action === 'notify') assert.equal(decision.notification.channel, 'process_done');
  }
});

test('mid-turn delta marks session active so completion notifies when backgrounded', () => {
  const ctx = context({ appState: 'background' });
  assert.equal(classifyNotificationFrame(event('message.delta', { text: 'working...' }), ctx), null);
  const decision = classifyNotificationFrame(event('message.complete', { text: 'All done' }), ctx);
  assert.equal(decision?.action, 'notify');
  if (decision?.action === 'notify') {
    assert.equal(decision.notification.channel, 'process_done');
    assert.equal(decision.notification.body, 'All done');
  }
});
