export const WALL_CLOCK_ABORT_MESSAGE = 'Deep Research Run wall-clock cap reached';
export const STOPPED_ABORT_MESSAGE = 'Deep Research Run stopped by the client';
export const WALL_CLOCK_BEFORE_COVERAGE_REASON =
  'The wall-clock cap was reached before a coverage review.';
export const STOPPED_BEFORE_COVERAGE_REASON =
  'The Deep Research Run was stopped before a coverage review.';

export class WallClockTimeoutError extends Error {
  constructor() {
    super(WALL_CLOCK_ABORT_MESSAGE);
    this.name = 'WallClockTimeoutError';
  }
}

/** True only when the abort came from the wall-clock deadline, not a client stop. */
export function isWallClockAbort(signal?: AbortSignal): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    reason instanceof WallClockTimeoutError ||
    (reason instanceof Error &&
      (reason.message === WALL_CLOCK_ABORT_MESSAGE ||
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
    ? STOPPED_ABORT_MESSAGE
    : WALL_CLOCK_ABORT_MESSAGE;
}

const globalForSignals = globalThis as unknown as {
  __bricksDeepResearchSignals?: Map<string, AbortSignal>;
};

function executionSignals(): Map<string, AbortSignal> {
  if (!globalForSignals.__bricksDeepResearchSignals) {
    globalForSignals.__bricksDeepResearchSignals = new Map();
  }
  return globalForSignals.__bricksDeepResearchSignals;
}

/** Shares the run's deadline/abort signal with Mastra workflow steps. */
export function registerExecutionSignal(
  runId: string,
  signal: AbortSignal,
): void {
  executionSignals().set(runId, signal);
}

export function unregisterExecutionSignal(runId: string): void {
  executionSignals().delete(runId);
}

export function getExecutionSignal(runId: string): AbortSignal | undefined {
  return executionSignals().get(runId);
}

/** Combined parent-abort + wall-clock deadline signal for one execution step. */
export function createDeadlineSignal(
  deadline: number,
  parent?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new WallClockTimeoutError()),
    Math.max(0, deadline - Date.now()),
  );
  const onAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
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
