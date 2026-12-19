import assert from 'node:assert/strict';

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

const saveCalls: unknown[][] = [];
injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: unknown[]) => {
    saveCalls.push(records);
  },
});

const emitted: unknown[] = [];
injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event);
  },
});

async function main() {
  const { createRecordCheckpointer } = await import(
    '../../lib/deep-research/record-checkpoint'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );

  const outputSchema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(outputSchema, 'schema should parse');

  const progressEvents = () =>
    emitted.filter(
      (event) => (event as { event?: string }).event === 'table_records_progress',
    ) as { count: number; records: unknown[] }[];

  saveCalls.length = 0;
  emitted.length = 0;
  const checkpointer = createRecordCheckpointer('run-dedupe', outputSchema, 150);
  await checkpointer.checkpoint([{ name: 'Alpha' }, { name: 'Beta' }]);
  await checkpointer.checkpoint([
    { name: ' Beta ' },
    { name: 'Gamma' },
  ]);

  assert.deepEqual(
    saveCalls[saveCalls.length - 1],
    [{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma' }],
    'the checkpoint across batches must be deduped on the Identity Columns',
  );

  const events = progressEvents();
  assert.equal(events.length, 2, 'one table_records_progress per checkpoint');
  assert.equal(events[0].count, 2);
  assert.equal(events[1].count, 3);
  assert.deepEqual(events[1].records, [
    { name: 'Alpha' },
    { name: 'Beta' },
    { name: 'Gamma' },
  ]);

  saveCalls.length = 0;
  emitted.length = 0;
  const capped = createRecordCheckpointer('run-capped', outputSchema, 2);
  await capped.checkpoint([{ name: 'Alpha' }, { name: 'Beta' }]);
  await capped.checkpoint([{ name: 'Gamma' }]);

  assert.equal(
    saveCalls[saveCalls.length - 1].length,
    2,
    'the checkpoint must apply caps.maxRecords',
  );
  assert.equal(progressEvents()[progressEvents().length - 1].count, 2);

  console.log(
    'PASS: checkpoint helper dedupes across batches on Identity Columns and caps at maxRecords',
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
