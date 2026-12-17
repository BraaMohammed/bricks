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
let claimCalls = 0;
let executeCalls = 0;

function makeStoredRun(id: string, outputSchema: unknown): StoredRun {
  return {
    id,
    goal: 'repro goal',
    status: currentStatus,
    outputSchema,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

injectMock('../../lib/deep-research/repository.ts', {
  claimRunForResearch: async (id: string, outputSchema: unknown) => {
    claimCalls += 1;
    if (currentStatus === 'researching') return { status: 'in_progress' };
    currentStatus = 'researching';
    return { status: 'claimed', run: makeStoredRun(id, outputSchema) };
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
const schemaBody = {
  fields: [{ name: 'name', description: 'Company name' }],
  identityColumns: ['name'],
};

async function main() {
  const { POST } = await import('../../app/api/deep-research/run/route');

  currentStatus = 'completed';
  executeCalls = 0;
  claimCalls = 0;

  const zeroTarget = await POST(
    makeRequest({ runId: UUID, outputSchema: schemaBody, targetCount: 0 }) as never,
  );
  assert.equal(
    zeroTarget.status,
    400,
    `explicit targetCount: 0 must be rejected with 400, got ${zeroTarget.status}`,
  );
  const zeroBody = (await zeroTarget.json()) as { error: string; issues?: unknown[] };
  assert.match(zeroBody.error, /Invalid body/i);
  assert.ok(Array.isArray(zeroBody.issues) && zeroBody.issues.length > 0);
  assert.equal(claimCalls, 0, 'invalid targetCount must not claim the run');
  assert.equal(executeCalls, 0, 'invalid targetCount must not start the pipeline');
  console.log('PASS: explicit targetCount: 0 is rejected with 400 (not clamped)');

  currentStatus = 'researching';
  executeCalls = 0;
  claimCalls = 0;

  const blocked = await POST(
    makeRequest({ runId: UUID, outputSchema: schemaBody }) as never,
  );
  assert.equal(blocked.status, 409, `expected 409, got ${blocked.status}`);
  const body = (await blocked.json()) as { error: string };
  assert.equal(body.error, 'Run is already in progress');
  assert.equal(executeCalls, 0, 'pipeline must NOT be called when claim fails');
  assert.equal(claimCalls, 1);
  assert.equal(blocked.headers.get('connection'), null);
  console.log('PASS: second POST while status=researching returns 409');

  currentStatus = 'completed';
  executeCalls = 0;
  claimCalls = 0;

  const rerun = await POST(
    makeRequest({ runId: UUID, outputSchema: schemaBody }) as never,
  );
  assert.equal(rerun.status, 200, `expected 200, got ${rerun.status}`);
  assert.equal(executeCalls, 1, 'completed runs must still be re-runnable');
  assert.equal(claimCalls, 1);
  assert.equal(
    rerun.headers.get('connection'),
    null,
    'SSE responses must not hardcode Connection: keep-alive',
  );
  await rerun.body?.cancel().catch(() => {});
  console.log('PASS: second POST while status=completed still re-runs (200)');
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
