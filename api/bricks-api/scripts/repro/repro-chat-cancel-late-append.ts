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

let updateCalls = 0;
let appendCalls = 0;
let updateStarted: () => void = () => {};
const updateStart = new Promise<void>((resolve) => {
  updateStarted = resolve;
});
let releaseUpdate: () => void = () => {};
const updateGate = new Promise<void>((resolve) => {
  releaseUpdate = resolve;
});
let updateFinished: () => void = () => {};
const updateDone = new Promise<void>((resolve) => {
  updateFinished = resolve;
});
let seenSignal: AbortSignal | undefined;

injectMock('../../lib/deep-research/repository.ts', {
  getRun: async () => null,
  createRun: async (goal: string) => ({
    id: '11111111-1111-1111-9111-111111111111',
    goal,
    status: 'clarifying',
    outputSchema: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }),
  replaceRunMessages: async () => {},
  updateRun: async () => {
    updateCalls += 1;
    updateStarted();
    await updateGate;
    updateFinished();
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
    onTextDelta('done');
    return {
      reply: { kind: 'clarification' as const, text: 'Clarify?' },
      proposed: false,
    };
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
  assert.ok(response.body);
  const reader = response.body.getReader();
  await updateStart;
  await reader.cancel();
  releaseUpdate();
  await updateDone;
  await flushAsync();

  assert.ok(seenSignal?.aborted, 'client cancel must abort the chat route signal');
  assert.equal(updateCalls, 1, 'status update may already be in flight when cancel lands');
  assert.equal(
    appendCalls,
    0,
    'cancel landing during updateRun must not append the assistant message afterward',
  );

  console.log('PASS: chat cancel during updateRun does not append late assistant message');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
