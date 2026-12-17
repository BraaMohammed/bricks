/**
 * Boot stale-run sweep, kept independent of getDbClient so db/client can call
 * it while booting without importing the repository (which imports client).
 */

import { eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import * as schema from '../db/schema';
import { deepResearchRuns } from '../db/schema';

interface StaleRunClient {
  pglite: { query<T>(query: string): Promise<{ rows: T[] }> };
  db: PgliteDatabase<typeof schema>;
}

/**
 * Marks runs stuck in 'researching' as 'failed'. Skipped when the table does
 * not exist yet (pre-migration). Logs the swept count, including zero.
 */
export async function failStaleRunsWithClient({
  pglite,
  db,
}: StaleRunClient): Promise<void> {
  const exists = await pglite.query<{ present: boolean }>(
    `SELECT to_regclass('public.deep_research_runs') IS NOT NULL AS present`,
  );
  if (!exists.rows[0]?.present) return;
  const swept = await db
    .update(deepResearchRuns)
    .set({ status: 'failed' })
    .where(eq(deepResearchRuns.status, 'researching'))
    .returning({ id: deepResearchRuns.id });
  if (swept.length > 0) {
    console.info(
      `[deep-research] boot stale-run sweep marked ${swept.length} researching run(s) failed`,
    );
  } else {
    console.info(
      '[deep-research] boot stale-run sweep marked 0 researching run(s) failed',
    );
  }
}
