/**
 * repository.ts
 *
 * Persistence for Deep Research Runs, their messages and their Records.
 * Postgres dialect only; the same Drizzle schema runs on PGlite locally and
 * Supabase in production (docs/adr/0002-local-postgres-pglite-drizzle.md).
 */

import { asc, eq, sql } from 'drizzle-orm';
import { getDbClient } from '../db/client';
import {
  deepResearchRecords,
  deepResearchRuns,
  deepResearchRunMessages,
} from '../db/schema';
import type {
  DeepResearchProviderState,
  OutputSchema,
  ResearchRecord,
} from './types';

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
  providerState: DeepResearchProviderState | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredMessage {
  role: string;
  content: string;
}

export interface StoredMessageRow extends StoredMessage {
  id: string;
  runId: string;
  createdAt: Date;
}

function toStoredRun(row: typeof deepResearchRuns.$inferSelect): StoredRun {
  return {
    id: row.id,
    goal: row.goal,
    status: row.status as RunStatus,
    outputSchema: (row.outputSchema as OutputSchema | null) ?? null,
    providerState:
      (row.providerState as DeepResearchProviderState | null) ?? null,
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

export async function updateRun(
  id: string,
  patch: {
    goal?: string;
    status?: RunStatus;
    outputSchema?: OutputSchema | null;
    providerState?: DeepResearchProviderState | null;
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
      ...(patch.providerState !== undefined
        ? { providerState: patch.providerState }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(deepResearchRuns.id, id));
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
      messages.map((message, position) => ({
        runId,
        role: message.role,
        content: message.content,
        position,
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
    const [row] = await tx
      .select({
        maxPosition: sql<number | null>`max(${deepResearchRunMessages.position})`,
      })
      .from(deepResearchRunMessages)
      .where(eq(deepResearchRunMessages.runId, runId));
    await tx.insert(deepResearchRunMessages).values({
      runId,
      role: message.role,
      content: message.content,
      position: Number(row?.maxPosition ?? -1) + 1,
    });
  });
}

export async function getRunMessages(runId: string): Promise<StoredMessage[]> {
  const rows = await getRunMessageRows(runId);
  return rows.map(({ role, content }) => ({ role, content }));
}

export async function getRunMessageRows(
  runId: string,
): Promise<StoredMessageRow[]> {
  const { db } = await getDbClient();
  return db
    .select({
      id: deepResearchRunMessages.id,
      runId: deepResearchRunMessages.runId,
      role: deepResearchRunMessages.role,
      content: deepResearchRunMessages.content,
      createdAt: deepResearchRunMessages.createdAt,
    })
    .from(deepResearchRunMessages)
    .where(eq(deepResearchRunMessages.runId, runId))
    .orderBy(
      asc(deepResearchRunMessages.position),
      asc(deepResearchRunMessages.createdAt),
      asc(deepResearchRunMessages.id),
    );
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
    if (records.length === 0) return;
    await tx
      .insert(deepResearchRecords)
      .values(
        records.map((data, position) => ({ runId, data, position })),
      );
  });
}

/** Appends Records after the existing table, preserving their order. */
export async function appendRunRecords(
  runId: string,
  records: ResearchRecord[],
): Promise<number> {
  if (records.length === 0) return 0;
  const { db } = await getDbClient();
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(deepResearchRecords)
    .where(eq(deepResearchRecords.runId, runId));
  const start = Number(row?.count ?? 0);
  const inserted = await db
    .insert(deepResearchRecords)
    .values(
      records.map((data, index) => ({
        runId,
        data,
        position: start + index,
      })),
    )
    .returning({ id: deepResearchRecords.id });
  return inserted.length;
}

/** Persists an accepted full-table snapshot and continuation metadata together. */
export async function saveRunProgress(
  runId: string,
  records: ResearchRecord[],
  providerState: DeepResearchProviderState,
): Promise<void> {
  const { db } = await getDbClient();
  await db.transaction(async (tx) => {
    await tx
      .delete(deepResearchRecords)
      .where(eq(deepResearchRecords.runId, runId));
    if (records.length > 0) {
      await tx
        .insert(deepResearchRecords)
        .values(
          records.map((data, position) => ({ runId, data, position })),
        );
    }
    await tx
      .update(deepResearchRuns)
      .set({ providerState, updatedAt: new Date() })
      .where(eq(deepResearchRuns.id, runId));
  });
}

export async function getRunRecords(runId: string): Promise<ResearchRecord[]> {
  const { db } = await getDbClient();
  const rows = await db
    .select({ data: deepResearchRecords.data })
    .from(deepResearchRecords)
    .where(eq(deepResearchRecords.runId, runId))
    .orderBy(
      asc(deepResearchRecords.position),
      asc(deepResearchRecords.createdAt),
      asc(deepResearchRecords.id),
    );
  return rows.map((row) => row.data as ResearchRecord);
}
