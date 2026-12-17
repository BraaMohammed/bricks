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
  const {
    appendRunMessage,
    claimRunForResearch,
    createRun,
    getRunMessages,
    getRunRecords,
    replaceRunRecords,
    updateRun,
  } = await import('../../lib/deep-research/repository');

  const firstSchema = {
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
    sampleRows: [],
  };
  const secondSchema = {
    fields: [{ name: 'website', description: 'Website' }],
    identityColumns: ['website'],
    sampleRows: [],
  };

  const run = await createRun('rerun stale data');
  await appendRunMessage(run.id, { role: 'user', content: 'stale message' });
  await replaceRunRecords(run.id, [{ name: 'Stale Co' }]);
  await updateRun(run.id, { status: 'failed' });

  const claimed = await claimRunForResearch(run.id, secondSchema);
  assert.equal(claimed.status, 'claimed');
  if (claimed.status !== 'claimed') return;
  assert.deepEqual(claimed.run.outputSchema, secondSchema);
  assert.deepEqual(
    await getRunMessages(run.id),
    [],
    'claiming a failed run for rerun must clear stale messages',
  );
  assert.deepEqual(
    await getRunRecords(run.id),
    [],
    'claiming a failed run for rerun must clear stale Records',
  );

  // Also cover an early-aborted (failed) run and a completed re-run.
  await appendRunMessage(run.id, { role: 'assistant', content: 'late stale' });
  await replaceRunRecords(run.id, [{ website: 'https://stale.example.com' }]);
  await updateRun(run.id, { status: 'failed' });
  const reclaimed = await claimRunForResearch(run.id, firstSchema);
  assert.equal(reclaimed.status, 'claimed');
  assert.deepEqual(await getRunMessages(run.id), []);
  assert.deepEqual(await getRunRecords(run.id), []);

  await pglite.close();
  console.log('PASS: re-running a run atomically clears stale messages and Records');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
