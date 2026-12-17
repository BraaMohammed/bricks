import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../lib/db/schema';
import { applyMigrations } from './helpers/apply-migrations';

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
