import test from 'node:test';
import assert from 'node:assert/strict';
import {
  distanceFromBottom,
  SCROLL_BOTTOM_THRESHOLD,
  shouldShowScrollToBottom,
} from '../scrollBottom.ts';

test('distanceFromBottom computes remaining pixels and clamps edge values', () => {
  assert.equal(distanceFromBottom(1200, 600, 600), 0);
  assert.equal(distanceFromBottom(1200, 600, 700), 0);
  assert.equal(distanceFromBottom(1200, 600, 350), 250);
  assert.equal(distanceFromBottom(1200, 600, -40), 600);
  assert.equal(distanceFromBottom(0, 600, 0), 0);
  assert.equal(distanceFromBottom(1200, 0, 0), 0);
  assert.equal(distanceFromBottom(Number.NaN, 600, 0), 0);
});

test('shouldShowScrollToBottom hides on empty or non-scrollable lists and shows when scrolled up', () => {
  assert.equal(
    shouldShowScrollToBottom({
      contentHeight: 1400,
      layoutHeight: 600,
      offsetY: 0,
      messageCount: 0,
    }),
    false,
  );

  assert.equal(
    shouldShowScrollToBottom({
      contentHeight: 610,
      layoutHeight: 600,
      offsetY: 0,
      messageCount: 4,
    }),
    false,
  );

  assert.equal(
    shouldShowScrollToBottom({
      contentHeight: 1400,
      layoutHeight: 600,
      offsetY: 800 - SCROLL_BOTTOM_THRESHOLD,
      messageCount: 12,
    }),
    false,
  );

  assert.equal(
    shouldShowScrollToBottom({
      contentHeight: 1400,
      layoutHeight: 600,
      offsetY: 800 - (SCROLL_BOTTOM_THRESHOLD + 1),
      messageCount: 12,
    }),
    true,
  );

  assert.equal(
    shouldShowScrollToBottom({
      contentHeight: 1400,
      layoutHeight: 600,
      offsetY: 200,
      messageCount: 12,
    }),
    true,
  );
});
