/**
 * repository.ts
 *
 * Persistence for Deep Research Runs, their messages and their Records.
 * Postgres dialect only; the same Drizzle schema runs on PGlite locally and
 * Supabase in production (docs/adr/0002-local-postgres-pglite-drizzle.md).
 */

import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { getDbClient, type DbClient } from '../db/client';
import { failStaleRunsWithClient } from './stale-runs';
import {
  deepResearchRecords,
  deepResearchRuns,
  deepResearchRunMessages,
} from '../db/schema';
import type { OutputSchema, ResearchRecord } from './types';

/** Keeps a single INSERT well below Postgres's bind-parameter limit. */
const RECORD_INSERT_CHUNK_SIZE = 500;

export type RunStatus =
  | 'clarifying'
  | 'schema_proposed'
  | 'researching'
  | 'completed'
  | 'failed';

export interface StoredRun {
  id: string;
  goal: string;
  status: RunStatus;
  outputSchema: OutputSchema | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredMessage {
  role: string;
  content: string;
}

function toStoredRun(row: typeof deepResearchRuns.$inferSelect): StoredRun {
  return {
    id: row.id,
    goal: row.goal,
    status: row.status as RunStatus,
    outputSchema: (row.outputSchema as OutputSchema | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createRun(goal: string): Promise<StoredRun> {
  const { db } = await getDbClient();
  const [row] = await db
    .insert(deepResearchRuns)
    .values({ goal, status: 'clarifying' })
    .returning();
  return toStoredRun(row);
}

export async function getRun(id: string): Promise<StoredRun | null> {
  const { db } = await getDbClient();
  const rows = await db
    .select()
    .from(deepResearchRuns)
    .where(eq(deepResearchRuns.id, id))
    .limit(1);
  return rows[0] ? toStoredRun(rows[0]) : null;
}

export type ClaimRunResult =
  | { status: 'claimed'; run: StoredRun }
  | { status: 'in_progress' }
  | { status: 'not_found' };

/**
 * Atomically transitions a run from any non-researching status to researching
 * and stores the approved Output Schema. The conditional UPDATE is the lock:
 * concurrent POST /run calls race on the row update, and only the winner gets
 * a claimed result.
 */
export async function claimRunForResearch(
  runId: string,
  outputSchema: OutputSchema,
): Promise<ClaimRunResult> {
  const { db } = await getDbClient();
  return db.transaction(async (tx) => {
    const updated = await tx
      .update(deepResearchRuns)
      .set({ outputSchema, status: 'researching', updatedAt: new Date() })
      .where(
        and(
          eq(deepResearchRuns.id, runId),
          ne(deepResearchRuns.status, 'researching'),
        ),
      )
      .returning();
    if (updated[0]) {
      // A rerun replaces the previous run's output: clear stale messages and
      // Records in the same transaction as the status claim.
      await tx
        .delete(deepResearchRunMessages)
        .where(eq(deepResearchRunMessages.runId, runId));
      await tx
        .delete(deepResearchRecords)
        .where(eq(deepResearchRecords.runId, runId));
      console.info(`[deep-research] run ${runId} claimed for research (200)`);
      return { status: 'claimed', run: toStoredRun(updated[0]) };
    }
    const existing = await tx
      .select()
      .from(deepResearchRuns)
      .where(eq(deepResearchRuns.id, runId))
      .limit(1);
    if (existing[0]) {
      console.info(`[deep-research] run ${runId} is already in progress (409)`);
      return { status: 'in_progress' };
    }
    console.warn(`[deep-research] run ${runId} not found for research run request (404)`);
    return { status: 'not_found' };
  });
}

export async function updateRun(
  id: string,
  patch: {
    goal?: string;
    status?: RunStatus;
    outputSchema?: OutputSchema | null;
  },
): Promise<void> {
  const { db } = await getDbClient();
  await db
    .update(deepResearchRuns)
    .set({
      ...(patch.goal !== undefined ? { goal: patch.goal } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.outputSchema !== undefined
        ? { outputSchema: patch.outputSchema }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(deepResearchRuns.id, id));
}

/**
 * Marks runs stuck in 'researching' (a process death mid-run leaves no one to
 * flip the status) as 'failed', so the 409 conflict guard does not block
 * re-running them. Skipped when the table does not exist yet (pre-migration).
 */
export async function failStaleRuns(client?: DbClient): Promise<void> {
  const resolved = client ?? (await getDbClient());
  await failStaleRunsWithClient(resolved);
}

/**
 * Replaces the run's message history with the caller-supplied conversation.
 * The chat route receives the full history on every turn, so replacing keeps
 * persisted messages duplicate-free and ordered.
 */
export async function replaceRunMessages(
  runId: string,
  messages: StoredMessage[],
): Promise<void> {
  const { db } = await getDbClient();
  await db.transaction(async (tx) => {
    await tx
      .delete(deepResearchRunMessages)
      .where(eq(deepResearchRunMessages.runId, runId));
    if (messages.length === 0) return;
    await tx.insert(deepResearchRunMessages).values(
      messages.map((message, index) => ({
        runId,
        role: message.role,
        content: message.content,
        messageOrder: index + 1,
      })),
    );
  });
}

export async function appendRunMessage(
  runId: string,
  message: StoredMessage,
): Promise<void> {
  const { db } = await getDbClient();
  await db.transaction(async (tx) => {
    // Serialize concurrent appends for the same run on the parent run row;
    // without this lock two transactions can read the same MAX(message_order).
    await tx
      .select({ id: deepResearchRuns.id })
      .from(deepResearchRuns)
      .where(eq(deepResearchRuns.id, runId))
      .for('update');
    const [row] = await tx
      .select({
        maxOrder:
          sql<number>`coalesce(max(${deepResearchRunMessages.messageOrder}), 0)::int`,
      })
      .from(deepResearchRunMessages)
      .where(eq(deepResearchRunMessages.runId, runId));
    await tx.insert(deepResearchRunMessages).values({
      runId,
      role: message.role,
      content: message.content,
      messageOrder: (row?.maxOrder ?? 0) + 1,
    });
  });
}

export async function getRunMessages(runId: string): Promise<StoredMessage[]> {
  const { db } = await getDbClient();
  const rows = await db
    .select({
      role: deepResearchRunMessages.role,
      content: deepResearchRunMessages.content,
    })
    .from(deepResearchRunMessages)
    .where(eq(deepResearchRunMessages.runId, runId))
    .orderBy(asc(deepResearchRunMessages.messageOrder));
  return rows;
}

/** Replaces the run's Records with the final table (idempotent). */
export async function replaceRunRecords(
  runId: string,
  records: ResearchRecord[],
): Promise<void> {
  const { db } = await getDbClient();
  await db.transaction(async (tx) => {
    await tx
      .delete(deepResearchRecords)
      .where(eq(deepResearchRecords.runId, runId));
    for (
      let start = 0;
      start < records.length;
      start += RECORD_INSERT_CHUNK_SIZE
    ) {
      const chunk = records.slice(start, start + RECORD_INSERT_CHUNK_SIZE);
      await tx.insert(deepResearchRecords).values(
        chunk.map((data, offset) => ({
          runId,
          data,
          recordOrder: start + offset + 1,
        })),
      );
    }
  });
}

export async function getRunRecords(runId: string): Promise<ResearchRecord[]> {
  const { db } = await getDbClient();
  const rows = await db
    .select({ data: deepResearchRecords.data })
    .from(deepResearchRecords)
    .where(eq(deepResearchRecords.runId, runId))
    .orderBy(
      asc(deepResearchRecords.recordOrder),
      asc(deepResearchRecords.createdAt),
      asc(deepResearchRecords.id),
    );
  return rows.map((row) => row.data as ResearchRecord);
}
