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
injectMock('../../lib/deep-research/llm.ts', {
  streamChat: (options: {
    abortSignal?: AbortSignal;
    onTextDelta?: (text: string) => void;
  }) => {
    streamChatCalls += 1;
    return new Promise<never>((_resolve, reject) => {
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

injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async () => {},
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: () => {},
});

const MAX_WALL_CLOCK_MS = 1500;
injectMock('../../lib/deep-research/env.ts', {
  getDeepResearchCaps: () => ({
    maxSources: 6,
    maxToolCallsPerSubAgent: 8,
    maxRecords: 150,
    maxRespins: 2,
    maxWallClockMs: MAX_WALL_CLOCK_MS,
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
    runSearch: async () => ({ records: [] }),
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

  const startedAt = Date.now();
  let raceTimer: NodeJS.Timeout | undefined;

  const settled = await Promise.race([
    runProviderLoop({
      runId: 'repro-run',
      goal: 'hang the orchestrator turn',
      outputSchema,
      providerId: 'exa',
      providerLevel: 'standard',
      maxSearches: 3,
      targetCount: 10,
    }).then(
      (value) => ({ kind: 'resolved' as const, value }),
      (error: unknown) => ({ kind: 'rejected' as const, error }),
    ),
    new Promise<{ kind: 'timeout' }>((resolve) => {
      raceTimer = setTimeout(() => resolve({ kind: 'timeout' }), 10_000);
    }),
  ]);
  if (raceTimer) clearTimeout(raceTimer);
  process.exitCode = 1;

  const elapsed = Date.now() - startedAt;

  assert.notEqual(
    settled.kind,
    'timeout',
    `runProviderLoop must settle by the run deadline (~${MAX_WALL_CLOCK_MS}ms); it hung ${elapsed}ms instead`,
  );
  assert.ok(
    elapsed < MAX_WALL_CLOCK_MS + 5_000,
    `runProviderLoop must settle near the deadline (~${MAX_WALL_CLOCK_MS}ms); took ${elapsed}ms`,
  );
  if (settled.kind === 'rejected') {
    const message = settled.error instanceof Error ? settled.error.message : String(settled.error);
    assert.ok(
      message.includes('wall-clock cap'),
      `settlement error should name the wall-clock cap; got: ${message}`,
    );
  } else if (settled.kind === 'resolved') {
    assert.equal(
      settled.value.capReached,
      true,
      'a wall-clock deadline must resolve with capReached for a partial completion',
    );
    assert.equal(
      settled.value.abortedByClient,
      undefined,
      'a wall-clock deadline is a cap completion, not a client abort',
    );
  }
  assert.equal(
    streamChatCalls,
    1,
    `a deadline-aborted turn must not be retried; streamChat called ${streamChatCalls} times`,
  );

  console.log(
    `PASS: runProviderLoop settled ${settled.kind} with cap handling after ${elapsed}ms (deadline ~${MAX_WALL_CLOCK_MS}ms)`,
  );
  process.exitCode = 0;
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
