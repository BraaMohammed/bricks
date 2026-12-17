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

let createRunCalls = 0;
let getRunCalls = 0;
let streamCalls = 0;

injectMock('../../lib/deep-research/repository.ts', {
  getRun: async () => {
    getRunCalls += 1;
    return null;
  },
  createRun: async () => {
    createRunCalls += 1;
    return {
      id: '11111111-1111-1111-9111-111111111111',
      goal: '',
      status: 'clarifying',
      outputSchema: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  },
  replaceRunMessages: async () => {},
  updateRun: async () => {},
  appendRunMessage: async () => {},
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  streamProposeOrClarify: async () => {
    streamCalls += 1;
    return {
      reply: { kind: 'clarification', text: 'What geography?' },
      proposed: false,
    };
  },
});

function makeRequest(body: unknown) {
  return { json: async () => body } as never;
}

async function main() {
  const { POST } = await import('../../app/api/deep-research/chat/route');

  const assistantOnly = await POST(
    makeRequest({
      messages: [{ role: 'assistant', content: 'Proposed schema' }],
    }) as never,
  );
  assert.equal(assistantOnly.status, 400, 'assistant-only messages must be rejected');
  const assistantBody = (await assistantOnly.json()) as { error?: string };
  assert.match(String(assistantBody.error), /goal|user/i);

  const whitespaceGoal = await POST(
    makeRequest({
      messages: [{ role: 'user', content: '   \n\t  ' }],
    }) as never,
  );
  assert.equal(whitespaceGoal.status, 400, 'whitespace-only goal must be rejected');
  await Promise.resolve();

  assert.equal(createRunCalls, 0, 'empty goals must not create a run');
  assert.equal(getRunCalls, 0, 'empty goals must be rejected before repository reads');
  assert.equal(streamCalls, 0, 'empty goals must not call the Orchestrator');

  console.log('PASS: chat route rejects assistant-only and whitespace-only goals with 400');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
