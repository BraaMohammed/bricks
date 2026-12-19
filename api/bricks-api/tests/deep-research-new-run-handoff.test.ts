/**
 * Focused backend tests for new-run handoff, split abort cleanup, and draft discard.
 *
 * Run with: npx tsx tests/deep-research-new-run-handoff.test.ts
 */

import assert from 'node:assert/strict';
import {
  buildNewRunGoal,
  createNewRunSplit,
  newRunHandoffMessages,
} from '../lib/deep-research/handoff';
import {
  firstUserMessageContent,
  latestUserMessageContent,
} from '../lib/deep-research/chat-turn';

function testNewRunHandoffContext(): void {
  assert.equal(
    latestUserMessageContent([
      { role: 'user', content: ' First goal ' },
      { role: 'assistant', content: 'Reply' },
      { role: 'user', content: '  Latest follow-up  ' },
      { role: 'assistant', content: 'Trailing assistant' },
    ]),
    'Latest follow-up',
  );
  assert.equal(
    latestUserMessageContent([{ role: 'assistant', content: 'No user turn' }]),
    undefined,
  );
  assert.equal(
    firstUserMessageContent([
      { role: 'assistant', content: 'Greeting' },
      { role: 'user', content: ' Find roasters ' },
      { role: 'user', content: 'Second' },
    ]),
    ' Find roasters ',
  );
  assert.equal(
    firstUserMessageContent([{ role: 'assistant', content: 'Only assistant' }]),
    'Only assistant',
  );
  assert.equal(
    buildNewRunGoal('Find US coffee roasters', 'Do the same for Germany'),
    'Find US coffee roasters\n\nLatest instruction: Do the same for Germany',
  );
  assert.equal(buildNewRunGoal('', 'Find leads'), 'Find leads');
  assert.equal(buildNewRunGoal('Find leads', undefined), 'Find leads');

  const turns = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `turn ${index}`,
  }));
  const handoff = newRunHandoffMessages(turns, 4);
  assert.deepEqual(
    handoff.map((turn) => turn.content),
    ['turn 16', 'turn 17', 'turn 18'],
    'a trailing assistant turn is dropped before appending the new proposal',
  );

  const messy = [
    { role: 'user' as const, content: 'goal' },
    { role: 'assistant' as const, content: 'first reply' },
    { role: 'assistant' as const, content: 'second reply' },
    { role: 'user' as const, content: 'follow up' },
    { role: 'assistant' as const, content: 'stray trailing reply' },
  ];
  const cleaned = newRunHandoffMessages(messy, 12);
  assert.deepEqual(
    cleaned,
    [
      { role: 'user', content: 'goal' },
      { role: 'assistant', content: 'first reply\n\nsecond reply' },
      { role: 'user', content: 'follow up' },
    ],
    'handoff merges consecutive assistants and drops a trailing assistant before the new proposal',
  );
}

async function testNewRunSplitAbortBeforePersistenceDiscardsDraft(): Promise<void> {
  const discarded: string[] = [];
  let updateCalls = 0;
  let replaceCalls = 0;
  const controller = new AbortController();
  await assert.rejects(
    () =>
      createNewRunSplit(
        {
          createRun: async () => ({ id: 'new-run-abort-id' }),
          proposeOrClarify: async (_turns, _model, abortSignal) => {
            assert.equal(
              abortSignal,
              controller.signal,
              'new-run split forwards its abort signal to the proposal LLM',
            );
            controller.abort(new Error('client stopped split proposal'));
            return {
              reply: { kind: 'clarification', text: 'Should I start a new run?' },
              proposed: false,
            };
          },
          updateRun: async () => {
            updateCalls += 1;
          },
          replaceRunMessages: async () => {
            replaceCalls += 1;
          },
          discardDraftRun: async (id) => {
            discarded.push(id);
            return 'deleted';
          },
        },
        {
          priorGoal: 'Find US coffee roasters',
          latestUserMessage: 'Do the same for Germany',
          turns: [{ role: 'user', content: 'Do the same for Germany' }],
          model: 'test-model',
          abortSignal: controller.signal,
        },
      ),
    /client stopped split proposal/,
  );
  assert.deepEqual(
    discarded,
    ['new-run-abort-id'],
    'an aborted new-run split discards the empty draft run',
  );
  assert.equal(
    updateCalls,
    0,
    'an aborted new-run split checks abort before persisting status/schema',
  );
  assert.equal(
    replaceCalls,
    0,
    'an aborted new-run split never persists draft messages',
  );
}

async function testNewRunSplitCleansUpOnFailure(): Promise<void> {
  const discarded: string[] = [];
  await assert.rejects(
    () =>
      createNewRunSplit(
        {
          createRun: async () => ({ id: 'new-run-id' }),
          proposeOrClarify: async () => {
            throw new Error('proposal persistence failed');
          },
          updateRun: async () => {},
          replaceRunMessages: async () => {},
          discardDraftRun: async (id) => {
            discarded.push(id);
            return 'deleted';
          },
        },
        {
          priorGoal: 'Find US coffee roasters',
          latestUserMessage: 'Do the same for Germany',
          turns: [{ role: 'user', content: 'Do the same for Germany' }],
          model: 'test-model',
        },
      ),
    /proposal persistence failed/,
  );
  assert.deepEqual(
    discarded,
    ['new-run-id'],
    'a failed new-run split cleans up the empty draft run',
  );

  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    await assert.rejects(
      () =>
        createNewRunSplit(
          {
            createRun: async () => ({ id: 'new-run-log-id' }),
            proposeOrClarify: async () => {
              throw new Error('proposal persistence failed');
            },
            updateRun: async () => {},
            replaceRunMessages: async () => {},
            discardDraftRun: async () => {
              throw new Error('discard cleanup failed');
            },
          },
          {
            priorGoal: 'Find US coffee roasters',
            latestUserMessage: 'Do the same for Germany',
            turns: [{ role: 'user', content: 'Do the same for Germany' }],
            model: 'test-model',
          },
        ),
      /proposal persistence failed/,
      'the original split failure is preserved when cleanup also fails',
    );
    assert.equal(warnings.length, 1);
    assert.match(
      String(warnings[0][0]),
      /failed to discard draft run new-run-log-id/,
      'a swallowed draft-cleanup failure is logged with the draft run id',
    );
  } finally {
    console.warn = originalWarn;
  }
}

async function main(): Promise<void> {
  testNewRunHandoffContext();
  await testNewRunSplitAbortBeforePersistenceDiscardsDraft();
  await testNewRunSplitCleansUpOnFailure();
  console.log('deep-research new-run handoff tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
