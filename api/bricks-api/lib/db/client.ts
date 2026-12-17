/**
 * client.ts
 *
 * PGlite client singleton + Drizzle client for the Bricks backend.
 *
 * PGlite is an in-process WASM build of Postgres, so the same schema and
 * migration set run locally and (driver-swapped) against Supabase in prod.
 * See docs/adr/0002-local-postgres-pglite-drizzle.md.
 *
 * The instance persists to `.pglite-data/` on disk and applies any pending
 * SQL migrations from `drizzle/` on first use. A global singleton keeps the
 * WASM instance alive across Next.js dev HMR reloads.
 */

import * as path from 'path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle, type PgliteDatabase } from 'drizzle-orm/pglite';
import { failStaleRunsWithClient } from '../deep-research/stale-runs';
import { applyMigrations } from './migrations';
import * as schema from './schema';

export type Db = PgliteDatabase<typeof schema>;

export interface DbClient {
  pglite: PGlite;
  db: Db;
}

function pgliteDataDir(): string {
  const override = process.env.PGLITE_DATA_DIR?.trim();
  return override
    ? path.resolve(override)
    : path.join(process.cwd(), '.pglite-data');
}

interface DbSingleton {
  pglite: PGlite;
  db: Db;
  ready: Promise<void>;
}

const globalForDb = globalThis as unknown as { __bricksDb?: DbSingleton };

/**
 * Returns the shared PGlite + Drizzle client, booting and migrating on first call.
 */
export async function getDbClient(): Promise<DbClient> {
  if (!globalForDb.__bricksDb) {
    const pglite = new PGlite(pgliteDataDir());
    const db = drizzle(pglite, { schema });
    // Pass the booting client directly so the sweep cannot re-enter
    // getDbClient() and wait on its own ready promise.
    const ready = applyMigrations(pglite).then(() =>
      failStaleRunsWithClient({ pglite, db }),
    );
    globalForDb.__bricksDb = { pglite, db, ready };
  }

  const singleton = globalForDb.__bricksDb;
  await singleton.ready;
  return { pglite: singleton.pglite, db: singleton.db };
}

/**
 * Closes the PGlite instance and clears the singleton. Used by scripts/tests
 * that need the Node process to exit.
 */
export async function closeDbClient(): Promise<void> {
  const singleton = globalForDb.__bricksDb;
  if (!singleton) return;
  await singleton.ready.catch(() => {});
  await singleton.pglite.close();
  delete globalForDb.__bricksDb;
}

export { schema };
