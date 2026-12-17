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

let activeSaves = 0;
let maxActiveSaves = 0;
const savedSnapshots: { name: string }[][] = [];
const progressEvents: { count: number; records: { name: string }[] }[] = [];
let releaseFirstSave: () => void = () => {};
const firstSaveGate = new Promise<void>((resolve) => {
  releaseFirstSave = resolve;
});
let firstSaveStarted: () => void = () => {};
const firstSaveEntered = new Promise<void>((resolve) => {
  firstSaveStarted = resolve;
});
let saveCalls = 0;

injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: { name: string }[]) => {
    activeSaves += 1;
    maxActiveSaves = Math.max(maxActiveSaves, activeSaves);
    saveCalls += 1;
    if (saveCalls === 1) {
      firstSaveStarted();
      await firstSaveGate;
    }
    savedSnapshots.push(JSON.parse(JSON.stringify(records)));
    activeSaves -= 1;
  },
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: Record<string, unknown>) => {
    if (event.event === 'table_records_progress') {
      progressEvents.push({
        count: event.count as number,
        records: event.records as { name: string }[],
      });
    }
  },
});

async function main() {
  const { createRecordCheckpointer } = await import(
    '../../lib/deep-research/record-checkpoint'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );
  const schema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(schema, 'schema should parse');

  const checkpointer = createRecordCheckpointer('run-concurrent', schema, 10);
  const resultsPromise = Promise.all([
    checkpointer.checkpoint([{ name: 'Alpha' }, { name: 'Beta' }]),
    checkpointer.checkpoint([{ name: 'Beta' }, { name: 'Gamma' }]),
    checkpointer.checkpoint([{ name: 'Delta' }]),
  ]);
  await firstSaveEntered;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    maxActiveSaves,
    1,
    `replaceRunRecords must not overlap while the first save is held; max concurrent was ${maxActiveSaves}`,
  );
  releaseFirstSave();
  const results = await resultsPromise;

  assert.equal(
    maxActiveSaves,
    1,
    `replaceRunRecords must never overlap across checkpoints; max concurrent saves was ${maxActiveSaves}`,
  );
  assert.deepEqual(
    savedSnapshots[savedSnapshots.length - 1].map((row) => row.name),
    ['Alpha', 'Beta', 'Gamma', 'Delta'],
    'final persisted snapshot must contain every deduped Record',
  );
  assert.deepEqual(
    progressEvents.map((event) => event.count),
    [2, 3, 4],
    `progress snapshots must be cumulative and ordered; got ${JSON.stringify(
      progressEvents.map((event) => event.count),
    )}`,
  );
  assert.deepEqual(
    results[2].map((row) => row.name),
    ['Alpha', 'Beta', 'Gamma', 'Delta'],
  );
  console.log(
    'PASS: concurrent checkpoints serialize, emit ordered snapshots, and persist the merged table',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
