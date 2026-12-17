/**
 * signals.ts
 *
 * Shared abort/deadline helpers for Deep Research steps. Caps abort with a
 * recognizable wall-clock reason so callers can complete with partial results;
 * client aborts propagate separately and fail/stop the run explicitly.
 */

import { abortReason } from '../http/abortable';

export { abortReason };

export const WALL_CLOCK_CAP_MESSAGE = 'Deep Research Run wall-clock cap reached';
export const CLIENT_ABORT_MESSAGE = 'Deep Research Run stopped by the client';

function wallClockCapError(): Error {
  return new Error(WALL_CLOCK_CAP_MESSAGE);
}

function clientAbortError(): Error {
  return new Error(CLIENT_ABORT_MESSAGE);
}

export function remainingMs(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

export function isWallClockCapAbort(signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  const reason = signal.reason;
  return (
    reason instanceof Error &&
    reason.message.includes('wall-clock cap')
  );
}

export function combinedSignal(
  deadline: number,
  parent?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(wallClockCapError()),
    remainingMs(deadline),
  );

  const onAbort = () => controller.abort(parent?.reason ?? clientAbortError());
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason ?? clientAbortError());
    else parent.addEventListener('abort', onAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeout);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw abortReason(signal);
}
