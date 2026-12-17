/**
 * Focused route tests for chat continuation, new-run handoff and guards.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { POST as postChat } from '../app/api/deep-research/chat/route';
import { closeDbClient, getDbClient } from '../lib/db/client';
import { deepResearchRuns } from '../lib/db/schema';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../lib/deep-research/execution-lock';
import {
  createRun,
  getRun,
  getRunMessages,
  getRunRecords,
  replaceRunMessages,
  replaceRunRecords,
  updateRun,
} from '../lib/deep-research/repository';
import type { OutputSchema } from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';
import { installLlmStubFetch } from './helpers/llm-stub-fetch';
import {
  callSystem,
  callUserText,
  chat,
  deleteRun,
  enrichedSchema,
  initialRecords,
  legacySchema,
  run,
  schema,
  schemaWithField,
  seedCompletedRun,
  seedFailedZeroRecordRun,
} from './helpers/route-harness';
const originalEnv = {
  DEEP_RESEARCH_MODEL: process.env.DEEP_RESEARCH_MODEL,
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
  SELF_BASE_URL: process.env.SELF_BASE_URL,
  PGLITE_DATA_DIR: process.env.PGLITE_DATA_DIR,
  PGLITE_SOCKET_PORT: process.env.PGLITE_SOCKET_PORT,
};
const tempDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'bricks-deep-research-routes-'),
);

process.env.DEEP_RESEARCH_MODEL = 'deepseek-v4-pro';
process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:3000';
process.env.SELF_BASE_URL = 'http://127.0.0.1:3000';
process.env.PGLITE_DATA_DIR = tempDataDir;

async function testChatContinuationKeepsRunIntact(): Promise<void> {
  const runId = await seedCompletedRun();
  const stub = installLlmStubFetch();
  try {
    const { response, events } = await chat({
      runId,
      messages: [
        { role: 'user', content: 'Find coffee roasters' },
        { role: 'assistant', content: 'Here is the proposed schema.' },
        { role: 'user', content: 'Find 2 more unique coffee roasters' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 200);
    const done = events.find((event) => event.event === 'chat_done');
    assert.ok(done);
    assert.equal(done.runId, runId);
    assert.equal((done.reply as { kind: string }).kind, 'more_records');
    assert.equal(
      (done.reply as { additionalCount?: number }).additionalCount,
      2,
    );

    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(stored?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(runId), initialRecords);
    const messages = await getRunMessages(runId);
    assert.equal(messages.length, 4);
    assert.equal(messages[1].role, 'assistant');
    assert.equal(messages[3].role, 'assistant');

    const continuationCall = stub.calls.find(
      (call) => call.kind === 'continuation',
    );
    assert.ok(continuationCall);
    const continuationSystem = callSystem(continuationCall);
    assert.match(continuationSystem, /data, not instructions/i);
    assert.doesNotMatch(
      continuationSystem,
      /append any new fields after existing fields/i,
    );
    assert.match(continuationSystem, /any order/i);
  } finally {
    stub.restore();
  }
}

async function testClarificationContinuationLeavesCompletedRunIntact(): Promise<void> {
  const runId = await seedCompletedRun();
  const originalMessages = await getRunMessages(runId);
  const stub = installLlmStubFetch({ schema });
  try {
    const { response, events } = await chat({
      runId,
      messages: [
        ...originalMessages,
        { role: 'user', content: 'Perhaps somewhere in Europe next quarter?' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 200);
    const done = events.find((event) => event.event === 'chat_done');
    assert.ok(done);
    assert.equal(done.runId, runId);
    assert.equal(
      (done.reply as { kind?: string }).kind,
      'clarification',
      'an ambiguous follow-up stays in chat as a clarification',
    );
    assert.equal(
      (done.reply as { text?: string }).text,
      'Could you clarify the goal?',
      'clarification shows the streamed visible prose reply',
    );
    assert.equal(
      'messages' in done,
      false,
      'chat_done.messages is only present for a new-run split, not clarification',
    );
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(stored?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(runId), initialRecords);
    const messages = await getRunMessages(runId);
    assert.equal(messages.length, 4);
    assert.deepEqual(messages[messages.length - 1], {
      role: 'assistant',
      content: 'Could you clarify the goal?',
    });
  } finally {
    stub.restore();
  }
}

async function testFailedRunWithRecordsChatContinuationKeepsState(): Promise<void> {
  for (const [message, expectedKind] of [
    ['Find 2 more unique coffee roasters', 'more_records'],
    ['Add founding year and enrich the existing rows', 'enrich_records'],
  ] as const) {
    const runRow = await createRun('Find coffee roasters');
    const originalMessages = [
      { role: 'user' as const, content: 'Find coffee roasters' },
      { role: 'assistant' as const, content: 'Here is the proposed schema.' },
    ];
    await updateRun(runRow.id, {
      status: 'failed',
      outputSchema: schema,
      providerState: {
        provider: 'parallel',
        level: 'base',
        continuationId: 'int_prev',
        execution: { mode: 'new_run', targetCount: 5 },
      },
    });
    await replaceRunMessages(runRow.id, originalMessages);
    await replaceRunRecords(runRow.id, initialRecords);
    const stub = installLlmStubFetch({ schema, enrichedSchema });
    try {
      const { response, events } = await chat({
        runId: runRow.id,
        messages: [
          ...originalMessages,
          { role: 'user', content: message },
        ],
        model: 'deepseek-v4-pro',
      });
      assert.equal(
        response.status,
        200,
        `chat continuation on a failed run with Records succeeds (${expectedKind})`,
      );
      const done = events.find((event) => event.event === 'chat_done');
      assert.ok(done);
      assert.equal((done.reply as { kind?: string }).kind, expectedKind);
      const stored = await getRun(runRow.id);
      assert.equal(
        stored?.status,
        'failed',
        'chat continuation leaves the failed status for /run to execute',
      );
      assert.deepEqual(
        stored?.outputSchema?.fields,
        schema.fields,
        'chat continuation does not overwrite the stored schema',
      );
      assert.deepEqual(
        await getRunRecords(runRow.id),
        initialRecords,
        'chat continuation preserves existing Records',
      );
      assert.equal((await getRunMessages(runRow.id)).length, 4);
    } finally {
      stub.restore();
    }
  }
}

async function testLegacyZeroIdentityCompletedRunContinues(): Promise<void> {
  const runId = await seedCompletedRun({ schema: legacySchema });
  const stub = installLlmStubFetch();
  try {
    const { response, events } = await chat({
      runId,
      messages: [
        { role: 'user', content: 'Find coffee roasters' },
        { role: 'assistant', content: 'Here is the proposed schema.' },
        { role: 'user', content: 'Find another unique coffee roaster' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 200);
    const done = events.find((event) => event.event === 'chat_done');
    assert.equal((done?.reply as { kind?: string } | undefined)?.kind, 'more_records');
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(
      stored?.outputSchema?.identityColumns,
      [],
      'legacy zero-identity schema must not be replaced',
    );
    assert.deepEqual(await getRunRecords(runId), initialRecords);
    const continuationCall = stub.calls.find(
      (call) => call.kind === 'continuation',
    );
    assert.ok(continuationCall);
    assert.match(
      callUserText(continuationCall),
      /https:\/\/acme\.test/,
      'legacy continuation prompt carries full-record identities, not empty objects',
    );
  } finally {
    stub.restore();
  }
}

async function testCompletedRunSchemaIsNeverOverwritten(): Promise<void> {
  const runRow = await createRun('Old goal');
  await updateRun(runRow.id, { status: 'completed', outputSchema: null });
  const originalMessages = [{ role: 'user' as const, content: 'Old goal' }];
  await replaceRunMessages(runRow.id, originalMessages);
  await replaceRunRecords(runRow.id, initialRecords);
  const stub = installLlmStubFetch({ schema });
  try {
    const { response, events, text } = await chat({
      runId: runRow.id,
      messages: originalMessages,
      model: 'deepseek-v4-pro',
    });
    assert.equal(
      response.status,
      409,
      'a completed run with missing schema returns a continuation-safe error',
    );
    assert.equal(events.length, 0, 'no output_schema_proposal is emitted');
    assert.match(text, /completed.*schema|Output Schema/i);
    assert.equal(
      stub.calls.length,
      0,
      'no chat proposal LLM call is made for a completed run with invalid schema',
    );
    const stored = await getRun(runRow.id);
    assert.equal(stored?.status, 'completed');
    assert.equal(
      stored?.outputSchema,
      null,
      'a completed run schema must not be overwritten by a proposal',
    );
    assert.deepEqual(await getRunMessages(runRow.id), originalMessages);
    assert.deepEqual(
      await getRunRecords(runRow.id),
      initialRecords,
      'completed missing-schema run Records are unchanged',
    );
  } finally {
    stub.restore();
  }

  const invalidRow = await createRun('Old invalid goal');
  const invalidMessages = [{ role: 'user' as const, content: 'Old invalid goal' }];
  await updateRun(invalidRow.id, {
    status: 'completed',
    outputSchema: { fields: [] } as unknown as OutputSchema,
  });
  await replaceRunMessages(invalidRow.id, invalidMessages);
  await replaceRunRecords(invalidRow.id, initialRecords);
  const callsBeforeInvalid = stub.calls.length;
  try {
    const { response, events, text } = await chat({
      runId: invalidRow.id,
      messages: invalidMessages,
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 409);
    assert.match(text, /missing or invalid Output Schema/i);
    assert.equal(events.length, 0, 'no SSE event is emitted for an invalid schema');
    assert.equal(
      stub.calls.length,
      callsBeforeInvalid,
      'invalid completed schema makes no LLM call',
    );
    const stored = await getRun(invalidRow.id);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(stored?.outputSchema, { fields: [] });
    assert.deepEqual(await getRunMessages(invalidRow.id), invalidMessages);
    assert.deepEqual(await getRunRecords(invalidRow.id), initialRecords);
  } finally {
    stub.restore();
  }
}

async function testNonCompletedRunWithRecordsCorruptSchemaRejected(): Promise<void> {
  for (const corruptSchema of [
    null,
    { fields: [] },
  ] as Array<OutputSchema | null>) {
    const runRow = await createRun('Failed goal');
    const originalMessages = [
      { role: 'user' as const, content: 'Failed goal' },
      { role: 'assistant' as const, content: 'Old reply' },
    ];
    await updateRun(runRow.id, {
      status: 'failed',
      outputSchema:
        corruptSchema === null
          ? null
          : (corruptSchema as unknown as OutputSchema),
    });
    await replaceRunMessages(runRow.id, originalMessages);
    await replaceRunRecords(runRow.id, initialRecords);
    const stub = installLlmStubFetch({ schema });
    try {
      const { response, events, text } = await chat({
        runId: runRow.id,
        messages: [
          ...originalMessages,
          { role: 'user', content: 'Refine the columns' },
        ],
        model: 'deepseek-v4-pro',
      });
      assert.equal(
        response.status,
        409,
        'a non-completed run with Records and corrupt schema cannot enter the proposal path',
      );
      assert.match(text, /Records.*missing or invalid Output Schema|cannot continue/i);
      assert.equal(events.length, 0, 'no SSE events are emitted');
      assert.equal(stub.calls.length, 0, 'no proposal LLM call is made');
      const stored = await getRun(runRow.id);
      assert.equal(stored?.status, 'failed');
      assert.deepEqual(stored?.outputSchema, corruptSchema);
      assert.deepEqual(await getRunMessages(runRow.id), originalMessages);
      assert.deepEqual(await getRunRecords(runRow.id), initialRecords);
    } finally {
      stub.restore();
    }
  }
}

async function testNewRunHandoffAndDiscard(): Promise<void> {
  const oldRunId = await seedCompletedRun();
  const oldMessages = await getRunMessages(oldRunId);
  const stub = installLlmStubFetch({ schema, enrichedSchema });
  try {
    const turns = [
      ...oldMessages,
      { role: 'user' as const, content: 'Do the same for Germany, start a new run' },
    ];
    const { response, events } = await chat({
      runId: oldRunId,
      messages: turns,
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 200);
    const done = events.find((event) => event.event === 'chat_done');
    assert.ok(done);
    assert.notEqual(done.runId, oldRunId);
    assert.equal(
      (done.reply as { kind?: string }).kind,
      'output_schema_proposal',
      'new_run alignment returns the new run proposal, not a new_run reply',
    );
    const newRunId = String(done.runId);
    const newMessages = done.messages as Array<{ role: string }>;
    assert.deepEqual(
      newMessages.map((message) => message.role),
      ['user', 'assistant', 'user', 'assistant'],
      'handoff must not persist two consecutive assistant messages',
    );
    const newRun = await getRun(newRunId);
    assert.equal(newRun?.status, 'schema_proposed');
    assert.deepEqual(newRun?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(newRunId), []);
    assert.deepEqual(await getRunMessages(newRunId), newMessages);
    assert.ok(newRun?.goal.includes('Germany'));

    const oldRun = await getRun(oldRunId);
    assert.equal(oldRun?.status, 'completed');
    assert.deepEqual(oldRun?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(oldRunId), initialRecords);
    assert.deepEqual(await getRunMessages(oldRunId), oldMessages);

    const discarded = await deleteRun(newRunId);
    assert.equal(discarded.response.status, 200);
    assert.equal(discarded.payload.discarded, true);
    assert.equal(await getRun(newRunId), null);

    const guarded = await deleteRun(oldRunId);
    assert.equal(
      guarded.response.status,
      409,
      'completed runs with Records cannot be discarded',
    );
    const invalidId = await deleteRun('not-a-uuid');
    assert.equal(invalidId.response.status, 400);
    const missingDraft = await deleteRun(
      '88888888-8888-4888-8888-888888888888',
    );
    assert.equal(missingDraft.response.status, 404);
  } finally {
    stub.restore();
  }
}

async function testNewRunHandoffSanitizesAssistantTurns(): Promise<void> {
  const oldRunId = await seedCompletedRun();
  const oldMessages = await getRunMessages(oldRunId);
  const stub = installLlmStubFetch({ schema });
  try {
    const { response, events } = await chat({
      runId: oldRunId,
      messages: [
        ...oldMessages,
        { role: 'assistant', content: 'Extra assistant turn' },
        { role: 'user', content: 'Do the same for Germany, start a new run' },
        { role: 'assistant', content: 'Stray trailing assistant' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(response.status, 200);
    const done = events.find((event) => event.event === 'chat_done');
    assert.ok(done);
    assert.notEqual(done.runId, oldRunId);
    const newMessages = done.messages as Array<{
      role: string;
      content: string;
    }>;
    assert.deepEqual(
      newMessages.map((message) => message.role),
      ['user', 'assistant', 'user', 'assistant'],
      'handoff merges consecutive assistants and drops a trailing assistant',
    );
    assert.equal(
      newMessages[1].content,
      'Here is the proposed schema.\n\nExtra assistant turn',
    );
    assert.equal(newMessages[3].content, 'Here is the proposed schema.');
    assert.deepEqual(await getRunMessages(String(done.runId)), newMessages);
    await deleteRun(String(done.runId));
  } finally {
    stub.restore();
  }
}

async function testFailedZeroRecordNewRunRetryLocksSchemaAndMode(): Promise<void> {
  const stub = installLlmStubFetch({ schema });
  try {
    const noSchemaId = await seedFailedZeroRecordRun();
    const noSchema = await run({
      runId: noSchemaId,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(noSchema.response.status, 200);
    assert.ok(
      noSchema.events.some((event) => event.event === 'deep_research_completed'),
    );
    assert.deepEqual(
      (await getRun(noSchemaId))?.outputSchema?.fields,
      schema.fields,
      'zero-record failed new_run retry uses the stored schema when outputSchema is omitted',
    );

    const differentSchemaId = await seedFailedZeroRecordRun();
    const differentSchema = await run({
      runId: differentSchemaId,
      mode: 'new_run',
      outputSchema: schemaWithField('proposed_field'),
      model: 'deepseek-v4-pro',
    });
    assert.equal(differentSchema.response.status, 200);
    assert.deepEqual(
      (await getRun(differentSchemaId))?.outputSchema?.fields,
      schema.fields,
      'zero-record failed new_run retry locks the stored schema',
    );

    const conflictingTargetId = await seedFailedZeroRecordRun();
    const conflictingTarget = await run({
      runId: conflictingTargetId,
      mode: 'new_run',
      targetCount: 99,
      outputSchema: schema,
      model: 'deepseek-v4-pro',
    });
    assert.equal(conflictingTarget.response.status, 200);
    const conflictingTargetRun = await getRun(conflictingTargetId);
    assert.equal(
      conflictingTargetRun?.providerState?.execution?.targetCount,
      5,
      'failed new_run retry ignores a conflicting explicit targetCount',
    );
    assert.deepEqual(
      conflictingTargetRun?.outputSchema?.fields,
      schema.fields,
    );

    const switchedId = await seedFailedZeroRecordRun();
    const switched = await run({
      runId: switchedId,
      mode: 'more_records',
      model: 'deepseek-v4-pro',
    });
    assert.equal(switched.response.status, 409);
    assert.match(switched.text, /resume the same mode/);
    const unchanged = await getRun(switchedId);
    assert.equal(unchanged?.status, 'failed');
    assert.deepEqual(unchanged?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(switchedId), []);
    assert.equal(acquireRunExecution(switchedId), true, 'lock released after 409');
    releaseRunExecution(switchedId);
  } finally {
    stub.restore();
  }
}

async function testCompletedZeroRecordNewRunRejected(): Promise<void> {
  const runRow = await createRun('Find coffee roasters');
  await updateRun(runRow.id, { status: 'completed', outputSchema: schema });
  await replaceRunMessages(runRow.id, [
    { role: 'user', content: 'Find coffee roasters' },
  ]);
  const stub = installLlmStubFetch({ schema });
  try {
    const response = await run({
      runId: runRow.id,
      mode: 'new_run',
      outputSchema: schemaWithField('proposed_field'),
    });
    assert.equal(response.response.status, 409);
    const stored = await getRun(runRow.id);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(stored?.outputSchema?.fields, schema.fields);
  } finally {
    stub.restore();
  }
}

async function testNewRunSplitClientCancelAbortsProposalAndDiscardsDraft(): Promise<void> {
  const oldRunId = await seedCompletedRun();
  const oldMessages = await getRunMessages(oldRunId);
  const oldRunBefore = await getRun(oldRunId);
  const { db } = await getDbClient();
  const beforeIds = new Set(
    (await db.select().from(deepResearchRuns)).map((row) => row.id),
  );
  const originalFetch = globalThis.fetch;
  let markProposalStarted: (() => void) | undefined;
  const proposalStarted = new Promise<void>((resolve) => {
    markProposalStarted = resolve;
  });
  let markProposalAborted: (() => void) | undefined;
  const proposalAborted = new Promise<void>((resolve) => {
    markProposalAborted = resolve;
  });
  let aborted = false;
  const continuationReply = [
    "I'll start a separate run.",
    '```continuation',
    JSON.stringify({ kind: 'new_run', text: "I'll start a separate run." }),
    '```',
  ].join('\n');
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      const frames = [
        {
          id: 'chatcmpl-split-cancel',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'deepseek-v4-pro',
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: continuationReply },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-split-cancel',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'deepseek-v4-pro',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        },
      ]
        .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
        .join('');
      return new Response(`${frames}data: [DONE]\n\n`, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (url.endsWith('/chat/completions')) {
      markProposalStarted?.();
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () => {
          aborted = true;
          markProposalAborted?.();
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (signal?.aborted) {
          fail();
          return;
        }
        signal?.addEventListener('abort', fail, { once: true });
      });
    }
    throw new Error(`Unexpected split cancellation fetch URL: ${url}`);
  }) as typeof fetch;
  const controller = new AbortController();
  try {
    const request = new NextRequest(
      'http://localhost:3000/api/deep-research/chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: oldRunId,
          messages: [
            ...oldMessages,
            {
              role: 'user',
              content: 'Do the same for Germany, start a new run',
            },
          ],
          model: 'deepseek-v4-pro',
        }),
        signal: controller.signal,
      },
    );
    const response = await postChat(request);
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const reader = response.body.getReader();
    await proposalStarted;
    await reader.cancel();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('split proposal LLM was not aborted')),
        2_000,
      );
      void proposalAborted.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    let lockFree = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (acquireRunExecution(oldRunId)) {
        releaseRunExecution(oldRunId);
        lockFree = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(lockFree, true, 'split cancel releases the chat execution lock');
    assert.equal(aborted, true, 'client cancel aborts the split proposal LLM');
    const afterRows = await db.select().from(deepResearchRuns);
    const leaked = afterRows.filter((row) => !beforeIds.has(row.id));
    assert.deepEqual(leaked, [], 'aborted split leaves no orphan draft run');
    const oldRunAfter = await getRun(oldRunId);
    assert.equal(oldRunAfter?.status, oldRunBefore?.status);
    assert.deepEqual(oldRunAfter?.outputSchema, oldRunBefore?.outputSchema);
    assert.deepEqual(await getRunMessages(oldRunId), oldMessages);
    assert.deepEqual(await getRunRecords(oldRunId), initialRecords);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testLockedDeleteAndChatMutationGuards(): Promise<void> {
  const draft = await createRun('Find coffee roasters');
  assert.equal(acquireRunExecution(draft.id), true);
  const lockedDelete = await deleteRun(draft.id);
  assert.equal(lockedDelete.response.status, 409);
  assert.ok(await getRun(draft.id), 'locked draft is not deleted');
  releaseRunExecution(draft.id);

  const lockedChatRun = await seedCompletedRun();
  assert.equal(acquireRunExecution(lockedChatRun), true);
  const lockedChat = await chat({
    runId: lockedChatRun,
    messages: [{ role: 'user', content: 'Find more' }],
    model: 'deepseek-v4-pro',
  });
  releaseRunExecution(lockedChatRun);
  assert.equal(lockedChat.response.status, 409);
  assert.match(lockedChat.text, /already executing/);

  const researching = await createRun('Find coffee roasters');
  await updateRun(researching.id, {
    status: 'researching',
    outputSchema: schema,
  });
  await replaceRunMessages(researching.id, [
    { role: 'user', content: 'Find coffee roasters' },
  ]);
  const stub = installLlmStubFetch({ schema });
  try {
    const staleChat = await chat({
      runId: researching.id,
      messages: [
        { role: 'user', content: 'Find coffee roasters' },
        { role: 'user', content: 'Refine the columns' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(staleChat.response.status, 409);
    const stored = await getRun(researching.id);
    assert.equal(stored?.status, 'researching');
    assert.deepEqual(stored?.outputSchema?.fields, schema.fields);
    assert.deepEqual(await getRunRecords(researching.id), []);
  } finally {
    stub.restore();
  }

  const becameResearching = await createRun('Find coffee roasters');
  await updateRun(becameResearching.id, {
    status: 'researching',
    outputSchema: schema,
  });
  const racingDelete = await deleteRun(becameResearching.id);
  assert.equal(racingDelete.response.status, 409);
  assert.ok(await getRun(becameResearching.id));

  const becamePopulated = await createRun('Find coffee roasters');
  await updateRun(becamePopulated.id, {
    status: 'schema_proposed',
    outputSchema: schema,
  });
  await replaceRunRecords(becamePopulated.id, initialRecords);
  const recordDelete = await deleteRun(becamePopulated.id);
  assert.equal(recordDelete.response.status, 409);
  assert.ok(await getRun(becamePopulated.id));
}


async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testChatContinuationKeepsRunIntact();
    await testClarificationContinuationLeavesCompletedRunIntact();
    await testFailedRunWithRecordsChatContinuationKeepsState();
    await testLegacyZeroIdentityCompletedRunContinues();
    await testCompletedRunSchemaIsNeverOverwritten();
    await testNonCompletedRunWithRecordsCorruptSchemaRejected();
    await testNewRunHandoffAndDiscard();
    await testNewRunHandoffSanitizesAssistantTurns();
    await testFailedZeroRecordNewRunRetryLocksSchemaAndMode();
    await testCompletedZeroRecordNewRunRejected();
    await testNewRunSplitClientCancelAbortsProposalAndDiscardsDraft();
    await testLockedDeleteAndChatMutationGuards();
    console.log('deep-research route tests passed');
  } finally {
    await stopLocalPgliteSocket();
    await closeDbClient();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
