export const SCROLL_BOTTOM_THRESHOLD = 72;

/** Compute remaining vertical pixels below the visible viewport. */
export function distanceFromBottom(
  contentHeight: number,
  layoutHeight: number,
  offsetY: number,
): number {
  if (
    !Number.isFinite(contentHeight) ||
    !Number.isFinite(layoutHeight) ||
    !Number.isFinite(offsetY) ||
    contentHeight <= 0 ||
    layoutHeight <= 0
  ) {
    return 0;
  }
  return Math.max(0, contentHeight - (Math.max(0, offsetY) + layoutHeight));
}

/** Decide whether the floating "scroll to bottom" button should be displayed. */
export function shouldShowScrollToBottom(params: {
  contentHeight: number;
  layoutHeight: number;
  offsetY: number;
  messageCount: number;
  threshold?: number;
}): boolean {
  const {
    contentHeight,
    layoutHeight,
    offsetY,
    messageCount,
    threshold = SCROLL_BOTTOM_THRESHOLD,
  } = params;
  if (messageCount <= 0) return false;
  if (!Number.isFinite(contentHeight) || !Number.isFinite(layoutHeight)) return false;
  if (contentHeight <= layoutHeight + 16) return false;
  return distanceFromBottom(contentHeight, layoutHeight, offsetY) > threshold;
}
