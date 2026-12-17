/**
 * table-builder.ts
 *
 * The Table Builder assembles the collected Records into the approved Output
 * Schema, removes duplicates on the designated Identity Columns (falling back
 * to whole-record matching), persists them and emits `table_records_ready`
 * plus the final authoritative `table_records_progress` snapshot.
 */

import { mergeTableRecords } from './output-schema';
import { getDeepResearchCaps } from './env';
import { resolveRecordLimit } from './limits';
import { emitRunEvent } from './event-bus';
import { replaceRunRecords } from './repository';
import type { OutputSchema, ResearchRecord } from './types';

export interface BuildTableInput {
  runId: string;
  outputSchema: OutputSchema;
  targetCount: number;
  records: unknown[];
}

export interface BuildTableResult {
  records: ResearchRecord[];
  totalRecords: number;
}

/** Persists the final authoritative table and logs its bounded count. */
export async function persistFinalTable(
  runId: string,
  records: ResearchRecord[],
  logLabel: string = 'final table',
): Promise<void> {
  await replaceRunRecords(runId, records);
  console.info(
    `[deep-research] ${logLabel} persisted for run ${runId}: ${records.length} record(s)`,
  );
}

/**
 * Emits `table_records_ready` followed by the final authoritative progress
 * snapshot so clients replace any taller mid-run checkpoints.
 */
export function emitFinalTableSnapshots(
  runId: string,
  records: ResearchRecord[],
): void {
  emitRunEvent(runId, {
    event: 'table_records_ready',
    records,
  });
  emitRunEvent(runId, {
    event: 'table_records_progress',
    count: records.length,
    records,
  });
}

/**
 * Builds and persists the final table using the shared
 * min(maxRecords, targetCount) record limit.
 */
export async function buildTable(
  input: BuildTableInput,
): Promise<BuildTableResult> {
  const caps = getDeepResearchCaps();
  const limit = resolveRecordLimit(caps.maxRecords, input.targetCount);
  const records = mergeTableRecords(
    'new_run',
    [],
    input.records,
    input.outputSchema,
    limit,
  );

  await persistFinalTable(input.runId, records);
  emitFinalTableSnapshots(input.runId, records);

  return { records, totalRecords: records.length };
}
