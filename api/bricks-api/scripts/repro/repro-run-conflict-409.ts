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

type StoredRun = {
  id: string;
  goal: string;
  status: string;
  outputSchema: unknown;
  createdAt: Date;
  updatedAt: Date;
};

let currentStatus = 'researching';
const updateRunCalls: { id: string; patch: Record<string, unknown> }[] = [];
let executeCalls = 0;

injectMock('../../lib/deep-research/repository.ts', {
  getRun: async (id: string): Promise<StoredRun> => ({
    id,
    goal: 'repro goal',
    status: currentStatus,
    outputSchema: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
  updateRun: async (
    id: string,
    patch: Record<string, unknown>,
  ): Promise<void> => {
    updateRunCalls.push({ id, patch });
  },
});

injectMock('../../lib/deep-research/pipeline.ts', {
  executeDeepResearchRun: async (): Promise<void> => {
    executeCalls += 1;
  },
});

injectMock('../../lib/deep-research/event-bus.ts', {
  registerRunListener: () => {},
  unregisterRunListener: () => {},
  hasRunListener: () => false,
  emitRunEvent: () => {},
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
  getDefaultTargetCount: (maxRecords: number) => Math.min(20, maxRecords),
});

function makeRequest(body: unknown) {
  return {
    json: async () => body,
  } as never;
}

const UUID = '11111111-1111-1111-9111-111111111111';

async function callPost() {
  const { POST } = await import('../../app/api/deep-research/run/route');
  return POST(
    makeRequest({
      runId: UUID,
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
      },
    }) as never,
  );
}

async function main() {
  const { POST } = await import('../../app/api/deep-research/run/route');

  currentStatus = 'researching';
  executeCalls = 0;
  updateRunCalls.length = 0;

  const blocked = await POST(
    makeRequest({
      runId: UUID,
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
      },
    }) as never,
  );
  if (blocked.status !== 409) {
    let text = '';
    try {
      text = await blocked.text();
    } catch {
      text = '(unreadable body)';
    }
    console.log(`debug: pre-fix response ${blocked.status}: ${text.slice(0, 200)}`);
  }
  assert.equal(blocked.status, 409, `expected 409, got ${blocked.status}`);
  const body = (await blocked.json()) as { error: string };
  assert.equal(body.error, 'Run is already in progress');
  assert.equal(
    executeCalls,
    0,
    'the pipeline executor must NOT be called when the run is actively running',
  );
  assert.equal(
    updateRunCalls.length,
    0,
    'the run status must NOT be reset when the run is actively running',
  );
  console.log('PASS: second POST while status=researching returns 409');

  currentStatus = 'completed';
  executeCalls = 0;
  updateRunCalls.length = 0;

  const rerun = await POST(
    makeRequest({
      runId: UUID,
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
      },
    }) as never,
  );
  assert.equal(rerun.status, 200, `expected 200, got ${rerun.status}`);
  assert.equal(executeCalls, 1, 'completed runs must still be re-runnable');
  assert.equal(updateRunCalls.length, 1);
  console.log('PASS: second POST while status=completed still re-runs (200)');

  void callPost;
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
