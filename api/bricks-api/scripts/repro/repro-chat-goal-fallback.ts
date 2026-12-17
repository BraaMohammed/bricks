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

const createdGoals: string[] = [];
const updatedMessages: unknown[] = [];
let orchestratorCalls = 0;

injectMock('../../lib/deep-research/repository.ts', {
  getRun: async () => null,
  createRun: async (goal: string) => {
    createdGoals.push(goal);
    return {
      id: '11111111-1111-1111-9111-111111111111',
      goal,
      status: 'clarifying',
      outputSchema: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  },
  replaceRunMessages: async (_runId: string, messages: unknown[]) => {
    updatedMessages.push(messages);
  },
  updateRun: async () => {},
  appendRunMessage: async () => {},
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  streamProposeOrClarify: async (
    turns: unknown[],
    _model: unknown,
    onTextDelta: (text: string) => void,
    abortSignal?: AbortSignal,
  ) => {
    orchestratorCalls += 1;
    assert.ok(abortSignal instanceof AbortSignal, 'chat route must pass an AbortSignal');
    assert.equal(turns.length, 2);
    onTextDelta('Which geography?');
    return {
      reply: { kind: 'clarification', text: 'Which geography?' },
      proposed: false,
    };
  },
});

function makeRequest(body: unknown) {
  return { json: async () => body } as never;
}

async function main() {
  const { POST } = await import('../../app/api/deep-research/chat/route');
  const response = await POST(
    makeRequest({
      messages: [
        { role: 'assistant', content: 'I should never become the run goal' },
        { role: 'user', content: '  Find indie coffee roasters in Berlin  ' },
      ],
    }) as never,
  );
  assert.equal(response.status, 200);
  assert.ok(response.body, 'chat route should stream SSE');
  const sse = await response.text();
  assert.match(sse, /"event":"chat_done"/);
  assert.match(sse, /Which geography\?/);
  assert.equal(orchestratorCalls, 1);
  assert.deepEqual(
    createdGoals,
    ['Find indie coffee roasters in Berlin'],
    'the persisted goal must be the trimmed first USER message, never assistant text',
  );
  assert.equal(updatedMessages.length, 1);
  assert.deepEqual((updatedMessages[0] as { content: string }[]).map((m) => m.content), [
    'I should never become the run goal',
    '  Find indie coffee roasters in Berlin  ',
  ]);

  console.log(
    'PASS: chat route derives the run goal from the first user message and streams chat_done',
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
