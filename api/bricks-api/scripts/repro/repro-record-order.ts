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

async function assertBackfill(): Promise<void> {
  const pglite = new PGlite();
  await applyMigrations(pglite, { throughFilename: '0004_message_order.sql' });
  const run = await pglite.query<{ id: string }>(
    `INSERT INTO deep_research_runs (goal) VALUES ('order backfill') RETURNING id`,
  );
  const runId = run.rows[0].id;
  const rows = [
    ['c', '2026-01-01T00:00:03.000Z', '00000000-0000-4000-8000-000000000003'],
    ['a', '2026-01-01T00:00:01.000Z', '00000000-0000-4000-8000-000000000001'],
    ['b', '2026-01-01T00:00:02.000Z', '00000000-0000-4000-8000-000000000002'],
  ] as const;
  for (const [name, createdAt, id] of rows) {
    await pglite.query(
      `INSERT INTO deep_research_records (id, run_id, data, created_at) VALUES ($1, $2, $3, $4)`,
      [id, runId, JSON.stringify({ name }), createdAt],
    );
  }
  await applyMigrations(pglite);
  const backfilled = await pglite.query<{
    data: { name: string };
    record_order: string;
  }>(
    `SELECT data, record_order FROM deep_research_records WHERE run_id = $1 ORDER BY record_order`,
    [runId],
  );
  assert.deepEqual(
    backfilled.rows.map((row) => row.data.name),
    ['a', 'b', 'c'],
    'record_order backfill must mirror created_at, id order',
  );
  assert.deepEqual(
    backfilled.rows.map((row) => Number(row.record_order)),
    [1, 2, 3],
  );
  await pglite.close();
}

async function assertRepositoryOrdering(): Promise<void> {
  const pglite = new PGlite();
  await applyMigrations(pglite);
  injectMock('../../lib/db/client.ts', {
    getDbClient: async () => ({
      pglite,
      db: drizzle(pglite, { schema }),
    }),
  });
  const { createRun, replaceRunRecords, getRunRecords } = await import(
    '../../lib/deep-research/repository'
  );

  const column = await pglite.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = 'deep_research_records' AND column_name = 'record_order'`,
  );
  assert.equal(column.rows.length, 1, 'deep_research_records.record_order column must exist');

  const run = await createRun('record order run');
  const input = Array.from({ length: 30 }, (_unused, index) => ({
    name: `Record ${index + 1}`,
  }));
  await replaceRunRecords(run.id, input);
  const output = await getRunRecords(run.id);
  assert.deepEqual(
    output,
    input,
    'getRunRecords must preserve the order written by replaceRunRecords',
  );

  const orders = await pglite.query<{ record_order: string }>(
    `SELECT record_order FROM deep_research_records WHERE run_id = $1 ORDER BY record_order`,
    [run.id],
  );
  assert.deepEqual(
    orders.rows.map((row) => Number(row.record_order)),
    Array.from({ length: 30 }, (_unused, index) => index + 1),
  );
  await pglite.close();
}

async function main(): Promise<void> {
  await assertBackfill();
  await assertRepositoryOrdering();
  console.log('PASS: record_order backfill and replace/get preserve Record order');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
