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
let mode: 'error' | 'cancel' = 'error';
let cancelledSignal: AbortSignal | undefined;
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
    onTextDelta('partial');
    if (mode === 'error') {
      throw new Error('orchestrator exploded');
    }
    cancelledSignal = abortSignal;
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

function makeRequest(body: unknown) {
  return { json: async () => body } as never;
}

const body = {
  messages: [{ role: 'user', content: 'Find coffee roasters' }],
};

async function main() {
  const { POST } = await import('../../app/api/deep-research/chat/route');

  mode = 'error';
  const failed = await POST(makeRequest(body) as never);
  assert.equal(failed.status, 200);
  assert.equal(failed.headers.get('connection'), null);
  const failedSse = await failed.text();
  assert.match(failedSse, /"event":"clarifier_token_delta","text":"partial"/);
  assert.match(failedSse, /"event":"chat_failed","error":"orchestrator exploded"/);
  assert.equal(updateCalls, 0, 'failed chat must not persist status/schema');
  assert.equal(appendCalls, 0, 'failed chat must not append an assistant message');

  mode = 'cancel';
  const cancelled = await POST(makeRequest(body) as never);
  assert.equal(cancelled.status, 200);
  assert.ok(cancelled.body);
  await streamStart;
  const reader = cancelled.body.getReader();
  await reader.cancel();
  await abortSeen;
  await flushAsync();

  assert.ok(cancelledSignal, 'route must pass the abort signal to the Orchestrator');
  assert.equal(cancelledSignal.aborted, true, 'client cancel must abort the Orchestrator');
  assert.equal(updateCalls, 0, 'cancelled chat must not persist status/schema');
  assert.equal(appendCalls, 0, 'cancelled chat must not append an assistant message');

  console.log(
    'PASS: chat route streams chat_failed without persistence and cancel aborts without throwing',
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
