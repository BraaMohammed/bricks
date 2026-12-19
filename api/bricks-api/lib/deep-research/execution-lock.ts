/**
 * Process-local per-run execution lock. Stored on globalThis so Next.js dev
 * HMR / Turbopack module reloads do not forget an in-flight lock while the
 * pipeline that acquired it is still running.
 */

const globalForExecutionLocks = globalThis as unknown as {
  __bricksDeepResearchExecutionLocks?: Set<string>;
};

function activeRunIds(): Set<string> {
  if (!globalForExecutionLocks.__bricksDeepResearchExecutionLocks) {
    globalForExecutionLocks.__bricksDeepResearchExecutionLocks = new Set();
  }
  return globalForExecutionLocks.__bricksDeepResearchExecutionLocks;
}

export function acquireRunExecution(runId: string): boolean {
  const locks = activeRunIds();
  if (locks.has(runId)) return false;
  locks.add(runId);
  return true;
}

export function releaseRunExecution(runId: string): void {
  activeRunIds().delete(runId);
}
