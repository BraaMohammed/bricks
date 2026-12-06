import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../lib/db/schema';

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'drizzle');
const MIGRATIONS_TABLE = '_bricks_migrations';

async function applyMigrations(
  pglite: PGlite,
  throughFilename: string,
): Promise<void> {
  await pglite.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     );`,
  );

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => f <= throughFilename);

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

async function assertBackfill(): Promise<void> {
  const pglite = new PGlite();
  await applyMigrations(pglite, '0003_run_id_indexes.sql');

  await pglite.query(`INSERT INTO deep_research_runs (goal) VALUES ($1)`, [
    'backfill run',
  ]);
  for (let index = 1; index <= 3; index++) {
    const createdAt = new Date(
      Date.UTC(2026, 0, 1, 0, 0, 0, index),
    ).toISOString();
    await pglite.query(
      `INSERT INTO deep_research_run_messages (run_id, role, content, created_at) VALUES ((SELECT id FROM deep_research_runs LIMIT 1), $1, $2, $3)`,
      ['user', `legacy ${index}`, createdAt],
    );
  }

  await applyMigrations(pglite, '0004_message_order.sql');

  const rows = await pglite.query<{ content: string; message_order: string }>(
    `SELECT content, message_order FROM deep_research_run_messages
     WHERE run_id = (SELECT id FROM deep_research_runs LIMIT 1)
     ORDER BY message_order`,
  );
  assert.deepEqual(
    rows.rows.map((row) => row.content),
    ['legacy 1', 'legacy 2', 'legacy 3'],
  );
  assert.deepEqual(
    rows.rows.map((row) => Number(row.message_order)),
    [1, 2, 3],
  );

  await pglite.close();
}

async function assertRepositoryOrdering(): Promise<void> {
  const pglite = new PGlite();
  injectMock('../../lib/db/client.ts', {
    getDbClient: async () => ({
      pglite,
      db: drizzle(pglite, { schema }),
    }),
  });

  const {
    appendRunMessage,
    createRun,
    getRunMessages,
    replaceRunMessages,
  } = await import('../../lib/deep-research/repository');

  await applyMigrations(pglite, '0004_message_order.sql');

  const run = await createRun('order run');

  for (let index = 1; index <= 50; index++) {
    await appendRunMessage(run.id, { role: 'user', content: `msg ${index}` });
  }

  const messages = await getRunMessages(run.id);
  assert.equal(messages.length, 50);
  assert.deepEqual(
    messages.map((message) => message.content),
    Array.from({ length: 50 }, (_unused, index) => `msg ${index + 1}`),
  );

  const orders = await pglite.query<{ message_order: string }>(
    `SELECT message_order FROM deep_research_run_messages
     WHERE run_id = $1 ORDER BY message_order`,
    [run.id],
  );
  assert.deepEqual(
    orders.rows.map((row) => Number(row.message_order)),
    Array.from({ length: 50 }, (_unused, index) => index + 1),
    'message_order must be contiguous 1..50 per run',
  );

  await replaceRunMessages(run.id, [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
  ]);
  const replaced = await getRunMessages(run.id);
  assert.deepEqual(
    replaced.map((message) => message.content),
    ['sys', 'u1', 'a1'],
  );
  const replacedOrders = await pglite.query<{ message_order: string }>(
    `SELECT message_order FROM deep_research_run_messages
     WHERE run_id = $1 ORDER BY message_order`,
    [run.id],
  );
  assert.deepEqual(
    replacedOrders.rows.map((row) => Number(row.message_order)),
    [1, 2, 3],
  );

  await appendRunMessage(run.id, { role: 'user', content: 'next' });
  const after = await getRunMessages(run.id);
  assert.equal(after[after.length - 1]?.content, 'next');
  const afterOrders = await pglite.query<{ message_order: string }>(
    `SELECT message_order FROM deep_research_run_messages
     WHERE run_id = $1 ORDER BY message_order`,
    [run.id],
  );
  assert.deepEqual(
    afterOrders.rows.map((row) => Number(row.message_order)),
    [1, 2, 3, 4],
  );

  await pglite.close();
}

async function main(): Promise<void> {
  await assertBackfill();
  await assertRepositoryOrdering();
  console.log('PASS: message_order backfilled 1..3 and repository appends/replaces stay ordered 1..50');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
