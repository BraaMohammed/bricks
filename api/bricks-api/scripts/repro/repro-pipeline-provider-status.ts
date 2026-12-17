import assert from 'node:assert/strict';
import type { DeepResearchEvent } from '../../lib/deep-research/types';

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

let providerResult: Record<string, unknown> = {};
let updateCalls: { id: string; patch: Record<string, unknown> }[] = [];
const emitted: Record<string, unknown>[] = [];

injectMock('../../lib/deep-research/repository.ts', {
  updateRun: async (id: string, patch: Record<string, unknown>) => {
    updateCalls.push({ id, patch });
  },
});

injectMock('../../lib/deep-research/mastra.ts', {
  getDeepResearchMastra: async () => {
    throw new Error('bricks path not used');
  },
});

injectMock('../../lib/deep-research/env.ts', {
  runWithDeepResearchModel: <T>(_model: string | undefined, fn: () => T): T => fn(),
  runWithDeepResearchSignal: <T>(_signal: AbortSignal | undefined, fn: () => T): T => fn(),
  getDeepResearchCaps: () => ({
    maxSources: 6,
    maxToolCallsPerSubAgent: 8,
    maxRecords: 150,
    maxRespins: 2,
    maxWallClockMs: 60_000,
    hostedMaxCallMs: 300_000,
  }),
});

injectMock('../../lib/deep-research/search-providers/registry.ts', {
  getSearchProvider: () => ({
    id: 'exa',
    label: 'Exa Agent',
    levels: () => [],
    isConfigured: () => true,
    statusPayload: () => ({ id: 'exa', label: 'Exa', configured: true, levels: [] }),
    runSearch: async () => ({}),
  }),
});

injectMock('../../lib/deep-research/provider-loop.ts', {
  runProviderLoop: async () => providerResult,
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event as Record<string, unknown>);
  },
});

async function main() {
  const { executeDeepResearchRun } = await import(
    '../../lib/deep-research/pipeline'
  );
  const input = {
    runId: 'run-pipeline-status',
    goal: 'goal',
    outputSchema: {
      fields: [{ name: 'name', description: 'Company name' }],
      identityColumns: ['name'],
      sampleRows: [],
    },
    targetCount: 10,
    searchProvider: 'exa' as const,
  };

  providerResult = { totalRecords: 1, searchCalls: 1, abortedByClient: true };
  updateCalls = [];
  emitted.length = 0;
  await executeDeepResearchRun(input);
  assert.equal(
    updateCalls[updateCalls.length - 1]?.patch.status,
    'failed',
    'client abort must mark the provider-mode run failed',
  );
  const failedEvent = emitted.find((event) => event.event === 'deep_research_failed');
  assert.ok(failedEvent, 'client abort must emit deep_research_failed');
  assert.match(
    String(failedEvent.error),
    /stopped by the client/i,
    `failure notice should be explicit; got "${String(failedEvent.error)}"`,
  );
  assert.equal(
    emitted.some((event) => event.event === 'deep_research_completed'),
    false,
    'client abort must not emit deep_research_completed',
  );
  console.log('PASS: provider-mode client abort fails explicitly');

  providerResult = { totalRecords: 2, searchCalls: 1, capReached: true };
  updateCalls = [];
  emitted.length = 0;
  await executeDeepResearchRun(input);
  assert.equal(
    updateCalls[updateCalls.length - 1]?.patch.status,
    'completed',
    'a provider wall-clock cap must complete with partial results',
  );
  const cappedCompletion: DeepResearchEvent = {
    event: 'deep_research_completed',
    totalRecords: 2,
    capReached: true,
  };
  assert.equal(cappedCompletion.capReached, true, 'backend event type includes capReached');
  const completed = emitted.find((event) => event.event === 'deep_research_completed');
  assert.ok(completed, 'cap completion must emit deep_research_completed');
  assert.equal(completed.capReached, true, 'cap completion must carry capReached notice');
  assert.equal(completed.totalRecords, 2);
  assert.equal(
    emitted.some((event) => event.event === 'deep_research_failed'),
    false,
  );
  console.log('PASS: provider-mode wall-clock cap completes with capReached notice');

  providerResult = { totalRecords: 2, searchCalls: 1, orchestratorFailed: true };
  updateCalls = [];
  emitted.length = 0;
  await executeDeepResearchRun(input);
  assert.equal(
    updateCalls[updateCalls.length - 1]?.patch.status,
    'completed',
    'provider orchestratorFailed completes with partial results',
  );
  const orchestratorFailed = emitted.find(
    (event) => event.event === 'deep_research_completed',
  );
  assert.ok(orchestratorFailed);
  assert.equal(
    orchestratorFailed.orchestratorFailed,
    true,
    'provider-mode orchestratorFailed flag must reach deep_research_completed',
  );
  console.log('PASS: provider-mode orchestratorFailed flag completes partial results');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
