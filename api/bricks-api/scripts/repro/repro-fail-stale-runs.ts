import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../lib/db/schema';

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'drizzle');
const MIGRATIONS_TABLE = '_bricks_migrations';

async function applyMigrations(pglite: PGlite): Promise<void> {
  await pglite.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     );`,
  );

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = await pglite.query<{ name: string }>(
    `SELECT name FROM ${MIGRATIONS_TABLE}`,
  );
  const appliedSet = new Set(applied.rows.map((r) => r.name));

  for (const file of files) {
    if (appliedSet.has(file)) continue;

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);

    await pglite.transaction(async (tx) => {
      for (const statement of statements) {
        await tx.exec(statement);
      }
      await tx.query(`INSERT INTO ${MIGRATIONS_TABLE} (name) VALUES ($1)`, [
        file,
      ]);
    });
  }
}

function injectMock(
  specifier: string,
  mockExports: Record<string, unknown>,
): void {
  const filename = require.resolve(specifier) as string;
  const MockModule = require('node:module') as {
    new (id: string): { exports: unknown; loaded: boolean; filename: string };
  };
  const mockModule = new MockModule(filename);
  mockModule.exports = mockExports;
  mockModule.loaded = true;
  mockModule.filename = filename;
  (require.cache as Record<string, unknown>)[filename] = mockModule;
}

async function main(): Promise<void> {
  const pglite = new PGlite();
  injectMock('../../lib/db/client.ts', {
    getDbClient: async () => ({
      pglite,
      db: drizzle(pglite, { schema }),
    }),
  });

  const { failStaleRuns } = await import('../../lib/deep-research/repository');

  await assert.doesNotReject(
    () => failStaleRuns(),
    'the sweep must skip safely before the table exists',
  );

  await applyMigrations(pglite);

  await pglite.query(
    `INSERT INTO deep_research_runs (goal, status) VALUES ($1, $2), ($3, $4), ($5, $6)`,
    ['stale run', 'researching', 'done run', 'completed', 'failed run', 'failed'],
  );

  await failStaleRuns();

  const rows = await pglite.query<{ goal: string; status: string }>(
    `SELECT goal, status FROM deep_research_runs ORDER BY goal`,
  );
  const byGoal = new Map(rows.rows.map((row) => [row.goal, row.status]));

  assert.equal(byGoal.get('stale run'), 'failed');
  assert.equal(byGoal.get('done run'), 'completed');
  assert.equal(byGoal.get('failed run'), 'failed');

  const stillResearching = await pglite.query<{ count: string }>(
    `SELECT count(*) AS count FROM deep_research_runs WHERE status = 'researching'`,
  );
  assert.equal(Number(stillResearching.rows[0]?.count), 0);

  await pglite.close();
  console.log('PASS: stale researching run swept to failed, others untouched');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
