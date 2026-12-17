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

const flushAsync = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

let appendCalls = 0;
let updateCalls = 0;
let seenSignal: AbortSignal | undefined;
let streamStarted: () => void = () => {};
const streamStart = new Promise<void>((resolve) => {
  streamStarted = resolve;
});
let abortObserved: () => void = () => {};
const abortSeen = new Promise<void>((resolve) => {
  abortObserved = resolve;
});

injectMock('../../lib/deep-research/repository.ts', {
  getRun: async () => null,
  createRun: async () => ({
    id: '11111111-1111-1111-9111-111111111111',
    goal: 'Find coffee roasters',
    status: 'clarifying',
    outputSchema: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
  replaceRunMessages: async () => {},
  updateRun: async () => {
    updateCalls += 1;
  },
  appendRunMessage: async () => {
    appendCalls += 1;
  },
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  streamProposeOrClarify: async (
    _turns: unknown,
    _model: unknown,
    onTextDelta: (text: string) => void,
    abortSignal?: AbortSignal,
  ) => {
    seenSignal = abortSignal;
    onTextDelta('partial');
    streamStarted();
    return await new Promise((_resolve, reject) => {
      abortSignal?.addEventListener(
        'abort',
        () => {
          abortObserved();
          reject(abortSignal.reason ?? new Error('stopped'));
        },
        { once: true },
      );
    });
  },
});

async function main() {
  const { POST } = await import('../../app/api/deep-research/chat/route');
  const response = await POST({
    json: async () => ({
      messages: [{ role: 'user', content: 'Find coffee roasters' }],
    }),
  } as never);

  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get('connection'),
    null,
    'SSE responses should not hardcode a hop-by-hop Connection header',
  );
  assert.ok(response.body, 'response should have an SSE body');
  await streamStart;
  const reader = response.body.getReader();
  await reader.cancel();
  await abortSeen;
  await flushAsync();

  assert.ok(seenSignal, 'chat route must pass an AbortSignal to the Orchestrator');
  assert.equal(seenSignal.aborted, true, 'client cancel must abort the Orchestrator signal');
  assert.equal(
    updateCalls,
    0,
    'a cancelled chat stream must not persist a schema/status update after abort',
  );
  assert.equal(
    appendCalls,
    0,
    'a cancelled chat stream must not append an assistant message after abort',
  );

  console.log('PASS: chat route cancel aborts Orchestrator work and skips late persistence');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
