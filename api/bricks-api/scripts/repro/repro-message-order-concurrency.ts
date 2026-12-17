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
  await applyMigrations(pglite);
  injectMock('../../lib/db/client.ts', {
    getDbClient: async () => ({
      pglite,
      db: drizzle(pglite, { schema }),
    }),
  });
  const { appendRunMessage, createRun, getRunMessages } = await import(
    '../../lib/deep-research/repository'
  );
  const run = await createRun('concurrent messages');
  await Promise.all(
    Array.from({ length: 20 }, (_unused, index) =>
      appendRunMessage(run.id, {
        role: 'user',
        content: `concurrent msg ${index + 1}`,
      }),
    ),
  );
  const messages = await getRunMessages(run.id);
  assert.equal(messages.length, 20, 'every concurrent append must persist');
  assert.equal(
    new Set(messages.map((message) => message.content)).size,
    20,
    'no concurrent append may overwrite another',
  );
  const orders = await pglite.query<{ message_order: string }>(
    `SELECT message_order FROM deep_research_run_messages WHERE run_id = $1 ORDER BY message_order`,
    [run.id],
  );
  assert.deepEqual(
    orders.rows.map((row) => Number(row.message_order)),
    Array.from({ length: 20 }, (_unused, index) => index + 1),
    'concurrent appends must allocate unique contiguous message_order values 1..20',
  );
  await pglite.close();
  console.log('PASS: concurrent appendRunMessage serializes on the run row and keeps order unique');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
