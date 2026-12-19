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
    createRun,
    getRun,
    updateRun,
    claimRunForResearch,
  } = await import('../../lib/deep-research/repository');
  const outputSchema = {
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
    sampleRows: [],
  };

  const run = await createRun('claim run');
  const claims = await Promise.all([
    claimRunForResearch(run.id, outputSchema),
    claimRunForResearch(run.id, outputSchema),
  ]);
  const statuses = claims.map((claim) => claim.status).sort();
  assert.deepEqual(
    statuses,
    ['claimed', 'in_progress'],
    `exactly one concurrent claim must win; got ${JSON.stringify(statuses)}`,
  );
  const claimed = claims.find((claim) => claim.status === 'claimed');
  assert.ok(claimed && claimed.status === 'claimed');
  assert.equal(claimed.run.status, 'researching');
  assert.equal((await getRun(run.id))?.status, 'researching');

  const missing = await claimRunForResearch(
    '99999999-9999-4999-8999-999999999999',
    outputSchema,
  );
  assert.equal(missing.status, 'not_found');

  await updateRun(run.id, { status: 'completed' });
  const rerun = await claimRunForResearch(run.id, outputSchema);
  assert.equal(rerun.status, 'claimed', 'completed runs remain re-runnable');
  assert.equal((await getRun(run.id))?.status, 'researching');

  await pglite.close();
  console.log('PASS: claimRunForResearch atomically allows one active claim and re-run after completion');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
