import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

const signalStorage = new AsyncLocalStorage<AbortSignal | undefined>();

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

let activeController: AbortController | undefined;
let saveCalls = 0;
const emitted: Record<string, unknown>[] = [];

injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async () => {
    saveCalls += 1;
    // First persist is the Search Sub-Agent checkpoint; second is the Table
    // Builder. Client Stop lands while the Table Builder is persisting.
    if (saveCalls === 2) {
      activeController?.abort(new Error('Deep Research Run stopped by the client'));
    }
  },
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event as Record<string, unknown>);
  },
});

injectMock('../../lib/deep-research/env.ts', {
  getDeepResearchCaps: () => ({
    maxSources: 6,
    maxToolCallsPerSubAgent: 8,
    maxRecords: 150,
    maxRespins: 2,
    maxWallClockMs: 60_000,
    hostedMaxCallMs: 300_000,
  }),
  getDeepResearchSignal: () => signalStorage.getStore(),
  runWithDeepResearchSignal: <T>(signal: AbortSignal | undefined, fn: () => T): T =>
    signal ? signalStorage.run(signal, fn) : fn(),
  runWithDeepResearchModel: <T>(_model: string | undefined, fn: () => T): T => fn(),
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  planResearchSources: async () => [
    {
      agentId: 'agent-1',
      sourceName: 'Stub Source',
      name: 'stub',
      label: 'Stub',
      description: 'A stub Research Source.',
      instructions: 'Find records.',
      queryHint: 'stub query',
    },
  ],
  streamOpeningBrief: async () => {},
});

injectMock('../../lib/deep-research/search-sub-agent.ts', {
  runSearchSubAgent: async () => ({
    agentId: 'agent-1',
    sourceName: 'Stub Source',
    records: [{ name: 'Alpha' }, { name: 'Beta' }],
    summary: 'Found records.',
  }),
});

injectMock('../../lib/deep-research/coverage-reviewer.ts', {
  reviewCoverage: async () => ({
    decision: 'sufficient',
    reason: 'Enough.',
    reSpinNumber: 0,
  }),
});

async function main() {
  const { deepResearchWorkflow } = await import(
    '../../lib/deep-research/workflow'
  );
  activeController = new AbortController();
  const run = await deepResearchWorkflow.createRun();
  const result = await signalStorage.run(activeController.signal, () =>
    run.start({
      inputData: {
        runId: 'repro-table-builder-abort',
        goal: 'goal',
        outputSchema: {
          fields: [{ name: 'name', description: 'Company name' }],
          identityColumns: ['name'],
          sampleRows: [{ name: 'Example name 1' }],
        },
        targetCount: 2,
      },
    }),
  );
  assert.ok(saveCalls >= 1, 'case must not be vacuous: table builder persisted at least once');
  assert.notEqual(
    result.status,
    'success',
    'abort landing during Table Builder persistence must fail the workflow',
  );
  const readyIndexes = emitted
    .map((event) => event.event)
    .map((name, index) => (name === 'table_records_ready' ? index : -1))
    .filter((index) => index >= 0);
  const progressIndexes = emitted
    .map((event) => event.event)
    .map((name, index) => (name === 'table_records_progress' ? index : -1))
    .filter((index) => index >= 0);
  assert.equal(readyIndexes.length, 1, 'aborted table build must emit one table_records_ready');
  assert.ok(progressIndexes.length >= 1, 'aborted table build must emit final progress');
  assert.ok(
    readyIndexes[0] < progressIndexes[progressIndexes.length - 1],
    'ready snapshot must precede final progress even when abort lands during persistence',
  );
  assert.deepEqual(
    emitted[readyIndexes[0]].records,
    [{ name: 'Alpha' }, { name: 'Beta' }],
  );
  console.log(
    'PASS: bricks table builder rejects a client abort landing during persistence after emitting final snapshots',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
