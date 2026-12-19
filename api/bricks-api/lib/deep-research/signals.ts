/**
 * signals.ts
 *
 * Single shared abort/deadline module for Deep Research steps. Caps abort with
 * a recognizable wall-clock reason so callers can complete with partial
 * results; client aborts propagate separately and fail/stop the run explicitly.
 */

import { abortReason } from '../http/abortable';

export { abortReason };

export const WALL_CLOCK_CAP_MESSAGE = 'Deep Research Run wall-clock cap reached';
export const CLIENT_ABORT_MESSAGE = 'Deep Research Run stopped by the client';

export const WALL_CLOCK_BEFORE_COVERAGE_REASON =
  'The wall-clock cap was reached before a coverage review.';
export const STOPPED_BEFORE_COVERAGE_REASON =
  'The Deep Research Run was stopped before a coverage review.';

export class WallClockTimeoutError extends Error {
  constructor(message: string = WALL_CLOCK_CAP_MESSAGE) {
    super(message);
    this.name = 'WallClockTimeoutError';
  }
}

export function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

/** True only when the abort came from the wall-clock deadline, not a client stop. */
export function isWallClockAbort(signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    reason instanceof WallClockTimeoutError ||
    (reason instanceof Error &&
      (reason.message === WALL_CLOCK_CAP_MESSAGE ||
        reason.message.includes('wall-clock cap')))
  );
}

/** True when a parent/client stop aborted the signal rather than the deadline. */
export function isStoppedAbort(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted && !isWallClockAbort(signal));
}

export function coverageInterruptionReason(signal?: AbortSignal): string {
  return isStoppedAbort(signal)
    ? STOPPED_BEFORE_COVERAGE_REASON
    : WALL_CLOCK_BEFORE_COVERAGE_REASON;
}

export function interruptionErrorMessage(signal?: AbortSignal): string {
  return isStoppedAbort(signal)
    ? CLIENT_ABORT_MESSAGE
    : WALL_CLOCK_CAP_MESSAGE;
}

/**
 * Combined parent-abort + wall-clock deadline signal for one execution step.
 * Wall-clock expiry aborts with `WallClockTimeoutError`; parent/client aborts
 * preserve the parent's reason (or the canonical client-stop message).
 */
export function combinedSignal(
  deadline: number,
  parent?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new WallClockTimeoutError()),
    remainingMs(deadline),
  );

  const abortFromParent = () =>
    controller.abort(parent?.reason ?? new Error(CLIENT_ABORT_MESSAGE));
  if (parent) {
    if (parent.aborted) abortFromParent();
    else parent.addEventListener('abort', abortFromParent, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      parent?.removeEventListener('abort', abortFromParent);
    },
  };
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw abortReason(signal);
}
