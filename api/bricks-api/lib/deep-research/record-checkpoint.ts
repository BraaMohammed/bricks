/**
 * record-checkpoint.ts
 *
 * Incremental record checkpointing for a Deep Research Run: merge a batch of
 * newly returned Records with everything accumulated so far, deduplicate on
 * the Identity Columns, apply the per-run cap, persist the table and stream
 * the current state to SSE clients as `table_records_progress`.
 */

import { emitRunEvent } from './event-bus';
import { dedupeRecords } from './output-schema';
import { replaceRunRecords } from './repository';
import type { OutputSchema, ResearchRecord } from './types';

export interface RecordCheckpointer {
  checkpoint(batch: unknown[]): Promise<ResearchRecord[]>;
  records(): ResearchRecord[];
}

export function createRecordCheckpointer(
  runId: string,
  outputSchema: OutputSchema,
  maxRecords: number,
): RecordCheckpointer {
  let accumulated: ResearchRecord[] = [];

  return {
    async checkpoint(batch: unknown[]): Promise<ResearchRecord[]> {
      accumulated = dedupeRecords([...accumulated, ...batch], outputSchema).slice(
        0,
        Math.max(1, maxRecords),
      );
      await replaceRunRecords(runId, accumulated);
      emitRunEvent(runId, {
        event: 'table_records_progress',
        count: accumulated.length,
        records: accumulated,
      });
      return accumulated;
    },
    records: () => accumulated,
  };
}
