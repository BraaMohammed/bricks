/**
 * persistence.ts
 *
 * Thin compatibility layer over repository.ts. The repository is the single
 * implementation of Deep Research persistence; this file only adapts its
 * Stored* shapes to the public DeepResearch* types used by scripts.
 */

import {
  appendRunMessage,
  appendRunRecords,
  createRun,
  getRun,
  getRunMessageRows,
  getRunRecords,
  updateRun,
  type StoredRun,
} from './repository';
import type {
  DeepResearchMessage,
  DeepResearchRun,
  OutputSchema,
  ResearchRecord,
  RunStatus,
} from './types';

function toDeepResearchRun(run: StoredRun): DeepResearchRun {
  return {
    id: run.id,
    goal: run.goal,
    status: run.status,
    outputSchema: run.outputSchema,
    providerState: run.providerState,
    createdAt: run.createdAt.toISOString(),
    updatedAt: run.updatedAt.toISOString(),
  };
}

export async function createDeepResearchRun(
  goal: string,
): Promise<DeepResearchRun> {
  return toDeepResearchRun(await createRun(goal));
}

export async function getDeepResearchRun(id: string): Promise<{
  run: DeepResearchRun;
  messages: DeepResearchMessage[];
  records: ResearchRecord[];
} | null> {
  const run = await getRun(id);
  if (!run) return null;

  const [messageRows, records] = await Promise.all([
    getRunMessageRows(id),
    getRunRecords(id),
  ]);

  return {
    run: toDeepResearchRun(run),
    messages: messageRows.map((row) => ({
      id: row.id,
      runId: row.runId,
      role: row.role as DeepResearchMessage['role'],
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    })),
    records,
  };
}

export async function appendDeepResearchMessage(
  runId: string,
  role: 'user' | 'assistant',
  content: string,
): Promise<void> {
  await appendRunMessage(runId, { role, content });
}

export async function updateDeepResearchRunStatus(
  runId: string,
  status: RunStatus,
): Promise<void> {
  await updateRun(runId, { status });
}

export async function saveDeepResearchOutputSchema(
  runId: string,
  outputSchema: OutputSchema,
): Promise<void> {
  await updateRun(runId, { outputSchema });
}

export async function insertDeepResearchRecords(
  runId: string,
  records: ResearchRecord[],
): Promise<number> {
  return appendRunRecords(runId, records);
}

export async function getDeepResearchRecords(
  runId: string,
): Promise<ResearchRecord[]> {
  return getRunRecords(runId);
}
