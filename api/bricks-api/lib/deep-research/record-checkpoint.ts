/**
 * record-checkpoint.ts
 *
 * Incremental record checkpointing for a Deep Research Run: merge a batch of
 * newly returned Records with everything accumulated so far, deduplicate on
 * the Identity Columns, apply the resolved per-run record limit, persist the
 * table and stream the cumulative authoritative snapshot to SSE clients as
 * `table_records_progress`.
 *
 * Checkpoint calls are serialized so parallel Search Sub-Agents never
 * interleave replaceRunRecords transactions.
 */

import { emitRunEvent } from './event-bus';
import { dedupeRecords } from './output-schema';
import { replaceRunRecords } from './repository';
import type { OutputSchema, ResearchRecord } from './types';

export interface RecordCheckpointer {
  checkpoint(batch: unknown[]): Promise<ResearchRecord[]>;
}

export function createRecordCheckpointer(
  runId: string,
  outputSchema: OutputSchema,
  limit: number,
): RecordCheckpointer {
  let accumulated: ResearchRecord[] = [];
  let queue: Promise<void> = Promise.resolve();
  const recordLimit = Math.max(1, Math.floor(limit));

  return {
    checkpoint(batch: unknown[]): Promise<ResearchRecord[]> {
      const run = queue.then(async () => {
        accumulated = dedupeRecords(
          [...accumulated, ...batch],
          outputSchema,
        ).slice(0, recordLimit);
        await replaceRunRecords(runId, accumulated);
        console.info(
          `[deep-research] checkpoint persisted for run ${runId}: ${accumulated.length} record(s)`,
        );
        emitRunEvent(runId, {
          event: 'table_records_progress',
          count: accumulated.length,
          records: accumulated,
        });
        return accumulated;
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}
