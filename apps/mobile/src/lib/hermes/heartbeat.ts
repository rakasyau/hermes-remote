export const LATE_TICK_INTERVALS = 1.5;

export function startHeartbeat({
  ping,
  close,
  lastLivenessAt,
  intervalMs = 15_000,
  deadlineMs = 45_000,
}: {
  ping: () => void;
  close: () => void;
  lastLivenessAt: () => number;
  intervalMs?: number;
  deadlineMs?: number;
}): () => void {
  let lastPingAt = -Infinity;
  let lastTickAt = Date.now();
  let previousTickLate = false;
  let graceProbeSent = false;
  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - lastTickAt >= intervalMs * LATE_TICK_INTERVALS;
    const stalled = late && !previousTickLate;
    lastTickAt = now;
    previousTickLate = late;

    const lastAlive = lastLivenessAt();
    const unanswered = lastPingAt > lastAlive;
    if (!unanswered) graceProbeSent = false;
    if (unanswered && now - lastAlive >= deadlineMs) {
      // After a one-off stall an acknowledgement may be queued behind this timer.
      if (!stalled || graceProbeSent) {
        close();
        return;
      }
      graceProbeSent = true;
    }
    lastPingAt = now;
    try {
      ping();
    } catch {
      close();
    }
  }, intervalMs);
  return () => clearInterval(timer);
}
