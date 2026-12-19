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

let streamChatCalls = 0;
const seenAborts: boolean[] = [];
injectMock('../../lib/deep-research/llm.ts', {
  streamChat: async (options: { abortSignal?: AbortSignal }) => {
    streamChatCalls += 1;
    const call = streamChatCalls;
    seenAborts.push(Boolean(options.abortSignal?.aborted));
    if (call === 1) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'agentic_search',
            arguments: JSON.stringify({ prompt: 'find records', schema: {} }),
          },
        ],
      };
    }
    return await new Promise((_resolve, reject) => {
      const signal = options.abortSignal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  },
});

const savedSnapshots: { name: string }[][] = [];
injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: { name: string }[]) => {
    savedSnapshots.push(JSON.parse(JSON.stringify(records)));
  },
});

const emitted: Record<string, unknown>[] = [];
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
  getSelfBaseUrl: () => 'http://127.0.0.1:3000',
});

injectMock('../../lib/deep-research/search-providers/registry.ts', {
  getSearchProvider: () => ({
    id: 'exa',
    label: 'Exa Agent',
    levels: () => [{ id: 'standard', label: 'Standard' }],
    isConfigured: () => true,
    statusPayload: () => ({
      id: 'exa',
      label: 'Exa Agent',
      configured: true,
      levels: [],
    }),
    runSearch: async () => ({
      records: [{ name: 'Alpha' }],
      text: 'one record',
    }),
  }),
  listSearchProviderStatuses: () => [],
});

async function main() {
  const { runProviderLoop } = await import(
    '../../lib/deep-research/provider-loop'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );
  const outputSchema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(outputSchema, 'schema should parse');

  const abortController = new AbortController();
  setTimeout(
    () => abortController.abort(new Error('Deep Research Run stopped by the client')),
    100,
  );

  const startedAt = Date.now();
  const result = await runProviderLoop({
    runId: 'repro-provider-abort',
    goal: 'collect records until the client aborts',
    outputSchema,
    providerId: 'exa',
    providerLevel: 'standard',
    maxSearches: 5,
    targetCount: 10,
    signal: abortController.signal,
  });
  const elapsed = Date.now() - startedAt;

  assert.ok(elapsed < 3_000, `abort must settle promptly; took ${elapsed}ms`);
  assert.equal(
    streamChatCalls,
    2,
    `an aborted turn must not be retried (expected 2 calls, got ${streamChatCalls})`,
  );
  assert.equal(
    result.abortedByClient,
    true,
    'the loop result must identify a client abort explicitly',
  );
  assert.equal(
    result.orchestratorFailed,
    undefined,
    'a client abort is not an orchestrator failure completion',
  );
  assert.deepEqual(
    savedSnapshots[savedSnapshots.length - 1],
    [{ name: 'Alpha' }],
    'records collected before the client abort must remain persisted',
  );
  assert.ok(
    emitted.some((event) => event.event === 'table_records_progress'),
    'checkpoint progress should have been emitted before abort',
  );

  console.log(
    'PASS: provider loop stops on client abort without retrying and reports abortedByClient',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
