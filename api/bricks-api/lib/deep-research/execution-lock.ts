const activeRunIds = new Set<string>();

export function acquireRunExecution(runId: string): boolean {
  if (activeRunIds.has(runId)) return false;
  activeRunIds.add(runId);
  return true;
}

export function releaseRunExecution(runId: string): void {
  activeRunIds.delete(runId);
}
