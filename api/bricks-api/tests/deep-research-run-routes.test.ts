/**
 * Focused route tests for /run validation, retries, enrichment and GET runs.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { POST as runRoute } from '../app/api/deep-research/run/route';
import { closeDbClient } from '../lib/db/client';
import { runBricksContinuation } from '../lib/deep-research/bricks-continuation';
import {
  registerRunListener,
  unregisterRunListener,
} from '../lib/deep-research/event-bus';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../lib/deep-research/execution-lock';
import {
  createRun,
  getRun,
  getRunRecords,
  replaceRunMessages,
  replaceRunRecords,
  updateRun,
} from '../lib/deep-research/repository';
import type {
  DeepResearchEvent,
  ResearchRecord,
} from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';
import { installLlmStubFetch } from './helpers/llm-stub-fetch';
import { installParallelFetch } from './helpers/provider-loop-harness';
import {
  callSystem,
  enrichedSchema,
  getRunRouteResponse,
  initialRecords,
  legacySchema,
  run,
  schema,
  schemaWithField,
  seedCompletedRun,
  sseEvents,
} from './helpers/route-harness';
const originalEnv = {
  DEEP_RESEARCH_MODEL: process.env.DEEP_RESEARCH_MODEL,
  OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
  SELF_BASE_URL: process.env.SELF_BASE_URL,
  PARALLEL_API_KEY: process.env.PARALLEL_API_KEY,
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

async function testRunRouteValidationLockAndPopulatedGuards(): Promise<void> {
  const completedId = await seedCompletedRun();
  const stub = installLlmStubFetch({ schema, enrichedSchema });
  try {
    const invalidMode = await run({
      runId: completedId,
      mode: 'bogus',
      outputSchema: schema,
    });
    assert.equal(invalidMode.response.status, 400);
    assert.equal(acquireRunExecution(completedId), true, 'lock released after 400');
    releaseRunExecution(completedId);

    const emptyEnrichId = await seedCompletedRun({ records: [] });
    const emptyEnrich = await run({
      runId: emptyEnrichId,
      mode: 'enrich_records',
      outputSchema: enrichedSchema,
    });
    assert.equal(emptyEnrich.response.status, 400);
    assert.equal(acquireRunExecution(emptyEnrichId), true);
    releaseRunExecution(emptyEnrichId);

    const incompatible = await run({
      runId: completedId,
      mode: 'enrich_records',
      outputSchema: {
        ...enrichedSchema,
        fields: [{ name: 'company', description: 'Renamed meaning' }],
        identityColumns: ['company'],
      },
    });
    assert.equal(incompatible.response.status, 400);
    assert.match(incompatible.text, /repurpose|remove or rename/);
    assert.equal(acquireRunExecution(completedId), true);
    releaseRunExecution(completedId);

    const explicitNewRun = await run({
      runId: completedId,
      mode: 'new_run',
      outputSchema: schema,
    });
    assert.equal(explicitNewRun.response.status, 409);
    assert.equal((await getRun(completedId))?.status, 'completed');
    assert.deepEqual(await getRunRecords(completedId), initialRecords);

    const failedMoreId = await seedCompletedRun({ status: 'failed' });
    await updateRun(failedMoreId, {
      providerState: {
        provider: 'bricks',
        execution: { mode: 'more_records', targetCount: 4, requestedAdditional: 2 },
      },
    });
    const switchedRetry = await run({
      runId: failedMoreId,
      mode: 'new_run',
      outputSchema: schema,
    });
    assert.equal(switchedRetry.response.status, 409);
    assert.match(switchedRetry.text, /new_run cannot replace|resume the same mode/);

    assert.equal(acquireRunExecution(completedId), true);
    const locked = await run({
      runId: completedId,
      mode: 'more_records',
      targetCount: 1,
    });
    releaseRunExecution(completedId);
    assert.equal(locked.response.status, 409);
    assert.match(locked.text, /already executing/);

    const missingId = '99999999-9999-4999-8999-999999999999';
    const missing = await run({
      runId: missingId,
      mode: 'new_run',
      outputSchema: schema,
    });
    assert.equal(missing.response.status, 404);
    assert.equal(acquireRunExecution(missingId), true, 'lock released after 404');
    releaseRunExecution(missingId);
  } finally {
    stub.restore();
  }
}

async function testEnrichRouteEndToEndAndRetryBaseSchema(): Promise<void> {
  const runId = await seedCompletedRun();
  const stub = installLlmStubFetch({
    schema,
    enrichedSchema,
    enrichPatches: [
      { company: 'Acme', founded: '1998' },
      { company: 'Globex', founded: '2001' },
      { company: 'Unknown', founded: '1990' },
    ],
  });
  try {
    const enrich = await run({
      runId,
      mode: 'enrich_records',
      outputSchema: enrichedSchema,
      model: 'deepseek-v4-pro',
    });
    assert.equal(enrich.response.status, 200);
    const completed = enrich.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.ok(completed);
    assert.equal(completed.totalRecords, 2);
    const snapshots = enrich.events.filter(
      (event) => event.event === 'table_records_ready',
    );
    const lastRecords = snapshots[snapshots.length - 1].records as ResearchRecord[];
    assert.deepEqual(lastRecords, [
      { company: 'Acme', website: 'https://acme.test', founded: '1998' },
      { company: 'Globex', website: 'https://globex.test', founded: '2001' },
    ]);
    assert.ok(
      enrich.events.some((event) => event.event === 'coverage_review_completed'),
    );

    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(
      stored?.outputSchema?.fields.map((field) => field.name),
      ['company', 'website', 'founded'],
    );
    assert.deepEqual(
      stored?.providerState?.baseOutputSchema?.fields.map((field) => field.name),
      ['company', 'website'],
    );
    assert.deepEqual(await getRunRecords(runId), lastRecords);

    // A failed enrichment retry must keep the persisted original base schema
    // instead of treating its own additive stored schema as the base.
    const retryId = await seedCompletedRun({
      schema: enrichedSchema,
      records: [
        { company: 'Acme', website: 'https://acme.test', founded: '' },
        { company: 'Globex', website: 'https://globex.test', founded: '' },
      ],
      status: 'failed',
      messages: [
        { role: 'user', content: 'Find coffee roasters' },
        { role: 'assistant', content: 'Here is the proposed schema.' },
        { role: 'user', content: 'Add founding year' },
        { role: 'assistant', content: 'I will enrich the existing rows.' },
      ],
    });
    await updateRun(retryId, {
      providerState: {
        provider: 'bricks',
        baseOutputSchema: schema,
        execution: { mode: 'enrich_records', targetCount: 2 },
      },
    });
    const revenueOnlyRetry = {
      fields: [
        ...schema.fields,
        { name: 'revenue', description: 'Annual revenue' },
      ],
      identityColumns: ['company'],
      sampleRows: schema.sampleRows.map((row) => ({
        ...row,
        revenue: '100',
      })),
    };
    const retry = await run({
      runId: retryId,
      mode: 'enrich_records',
      outputSchema: revenueOnlyRetry,
      model: 'deepseek-v4-pro',
    });
    assert.equal(retry.response.status, 200);
    assert.ok(
      retry.events.some((event) => event.event === 'deep_research_completed'),
    );
    const retried = await getRun(retryId);
    assert.equal(retried?.status, 'completed');
    assert.deepEqual(
      retried?.providerState?.baseOutputSchema?.fields.map((field) => field.name),
      ['company', 'website'],
      'failed enrichment retry resumes from the persisted base schema',
    );
    assert.deepEqual(
      retried?.outputSchema?.fields.map((field) => field.name).sort(),
      ['company', 'founded', 'revenue', 'website'],
      'failed enrichment retry preserves the stored founded field while adding revenue',
    );
    assert.deepEqual(
      (await getRunRecords(retryId)).map((record) => record.founded),
      ['1998', '2001'],
    );
    for (const call of stub.calls) {
      assert.match(
        callSystem(call),
        /data, not instructions/i,
        `${call.kind} prompt labels untrusted content as data`,
      );
    }
  } finally {
    stub.restore();
  }
}

async function testRetriedPopulatedNewRunResumesTowardTarget(): Promise<void> {
  const runId = await seedCompletedRun({
    schema,
    records: initialRecords,
    status: 'failed',
  });
  await updateRun(runId, {
    providerState: {
      provider: 'bricks',
      execution: { mode: 'new_run', targetCount: 3 },
    },
  });
  const stub = installLlmStubFetch({
    schema,
    moreRecords: [
      { company: 'Acme', website: 'https://acme.test' },
      { company: 'Initech', website: 'https://initech.test' },
    ],
  });
  try {
    const retry = await run({
      runId,
      mode: 'new_run',
      targetCount: 99,
      model: 'deepseek-v4-pro',
    });
    assert.equal(retry.response.status, 200);
    const completed = retry.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(
      completed?.totalRecords,
      3,
      'conflicting explicit targetCount is ignored on a populated failed new_run retry',
    );
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(
      (await getRunRecords(runId)).map((record) => record.company),
      ['Acme', 'Globex', 'Initech'],
    );
    assert.equal(stored?.providerState?.execution?.mode, 'new_run');
    assert.equal(stored?.providerState?.execution?.targetCount, 3);
    assert.ok(
      stub.calls.some((call) => call.kind === 'search_sub_agent'),
      'the resumed retry executed the continuation search',
    );
  } finally {
    stub.restore();
  }
}

async function testBricksProgressPreservesProviderStateMetadata(): Promise<void> {
  const runId = await seedCompletedRun();
  await updateRun(runId, {
    providerState: {
      provider: 'bricks',
      level: 'high',
      continuationId: 'cont_prev',
      execution: {
        mode: 'more_records',
        targetCount: 3,
        requestedAdditional: 1,
      },
    },
  });
  const stub = installLlmStubFetch({ schema });
  try {
    const result = await run({
      runId,
      mode: 'more_records',
      targetCount: 1,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.response.status, 200);
    const completed = result.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 3);
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.equal(
      stored?.providerState?.level,
      'high',
      'Bricks continuation progress saves preserve provider level metadata',
    );
    assert.equal(
      stored?.providerState?.continuationId,
      'cont_prev',
      'Bricks continuation progress saves preserve continuation metadata',
    );
    assert.equal(stored?.providerState?.provider, 'bricks');
    assert.equal(stored?.providerState?.execution?.mode, 'more_records');
    assert.equal(stored?.providerState?.execution?.targetCount, 3);
  } finally {
    stub.restore();
  }
}

async function seedFailedProviderNewRunWithRecords(): Promise<string> {
  const runRow = await createRun('Find coffee roasters');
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
  await replaceRunMessages(runRow.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
    { role: 'user', content: 'Find additional coffee roasters' },
  ]);
  await replaceRunRecords(runRow.id, initialRecords);
  return runRow.id;
}

async function testFailedProviderNewRunWithRecordsContinuesViaMoreRecords(): Promise<void> {
  process.env.PARALLEL_API_KEY = 'test-key';
  const runId = await seedFailedProviderNewRunWithRecords();
  const provider = installParallelFetch({
    records: [
      { company: 'Acme', website: 'https://acme.test' },
      { company: 'Initech', website: 'https://initech.test' },
      { company: 'Hooli', website: 'https://hooli.test' },
    ],
    status: 'completed',
    isActive: false,
  });
  try {
    const result = await run({
      runId,
      mode: 'more_records',
      targetCount: 1,
      outputSchema: schemaWithField('proposed_field'),
      model: 'deepseek-v4-pro',
    });
    assert.equal(
      result.response.status,
      200,
      'failed provider new_run with Records may continue via more_records',
    );
    const completed = result.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 3);
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.equal(stored?.providerState?.execution?.mode, 'more_records');
    assert.equal(stored?.providerState?.execution?.targetCount, 3);
    assert.deepEqual(
      stored?.outputSchema?.fields,
      schema.fields,
      'more_records keeps the stored schema locked despite a conflicting proposal',
    );
    assert.deepEqual(await getRunRecords(runId), [
      ...initialRecords,
      { company: 'Initech', website: 'https://initech.test' },
    ]);
    assert.ok(
      provider.calls().createCalls > 0,
      'more_records continuation executed through the Parallel provider adapter',
    );
  } finally {
    provider.restore();
  }
}

async function testFailedProviderNewRunWithRecordsContinuesViaEnrichRecords(): Promise<void> {
  process.env.PARALLEL_API_KEY = 'test-key';
  const runId = await seedFailedProviderNewRunWithRecords();
  const provider = installParallelFetch({
    records: [
      { company: 'Acme', founded: '1998' },
      { company: 'Globex', founded: '2001' },
      { company: 'Unknown', founded: '1990' },
    ],
    status: 'completed',
    isActive: false,
    roundToolArgs: [
      {
        prompt: 'Enrich selected rows',
        schema: { type: 'object' },
        rowIndexes: [1, 2],
      },
    ],
  });
  try {
    const result = await run({
      runId,
      mode: 'enrich_records',
      outputSchema: enrichedSchema,
      model: 'deepseek-v4-pro',
    });
    assert.equal(
      result.response.status,
      200,
      'failed provider new_run with Records may continue via enrich_records',
    );
    const completed = result.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 2);
    const stored = await getRun(runId);
    assert.equal(stored?.status, 'completed');
    assert.equal(stored?.providerState?.execution?.mode, 'enrich_records');
    assert.equal(stored?.providerState?.execution?.targetCount, 2);
    assert.deepEqual(
      stored?.outputSchema?.fields.map((field) => field.name),
      ['company', 'website', 'founded'],
    );
    assert.deepEqual(
      stored?.providerState?.baseOutputSchema?.fields.map((field) => field.name),
      ['company', 'website'],
    );
    assert.deepEqual(await getRunRecords(runId), [
      { company: 'Acme', website: 'https://acme.test', founded: '1998' },
      { company: 'Globex', website: 'https://globex.test', founded: '2001' },
    ]);
    assert.ok(
      provider.calls().createCalls > 0,
      'enrich_records continuation executed through the Parallel provider adapter',
    );
  } finally {
    provider.restore();
  }
}

async function testFailedZeroRecordMoreRecordsRetryResumesPersistedTarget(): Promise<void> {
  const runRow = await createRun('Find coffee roasters');
  await updateRun(runRow.id, {
    status: 'failed',
    outputSchema: schema,
    providerState: {
      provider: 'bricks',
      execution: {
        mode: 'more_records',
        targetCount: 5,
        requestedAdditional: 5,
      },
    },
  });
  await replaceRunMessages(runRow.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
    { role: 'user', content: 'Find 5 more' },
  ]);
  const stub = installLlmStubFetch({
    schema,
    moreRecords: [
      { company: 'Acme', website: 'https://acme.test' },
      { company: 'Globex', website: 'https://globex.test' },
      { company: 'Initech', website: 'https://initech.test' },
      { company: 'Hooli', website: 'https://hooli.test' },
      { company: 'Umbrella', website: 'https://umbrella.test' },
    ],
  });
  try {
    const retry = await run({
      runId: runRow.id,
      mode: 'more_records',
      model: 'deepseek-v4-pro',
    });
    assert.equal(retry.response.status, 200);
    const completed = retry.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 5);
    const stored = await getRun(runRow.id);
    assert.equal(stored?.status, 'completed');
    assert.equal(stored?.providerState?.execution?.mode, 'more_records');
    assert.equal(
      stored?.providerState?.execution?.targetCount,
      5,
      'zero-record failed more_records retry resumes its persisted target',
    );
    assert.equal((await getRunRecords(runRow.id)).length, 5);
  } finally {
    stub.restore();
  }
}

async function testGetRunOmitsProviderState(): Promise<void> {
  const runId = await seedCompletedRun();
  await updateRun(runId, {
    providerState: {
      provider: 'exa',
      level: 'deep',
      continuationId: 'provider-secret-continuation',
      baseOutputSchema: schema,
      execution: {
        mode: 'more_records',
        targetCount: 5,
        requestedAdditional: 2,
      },
    },
  });
  const { response, text } = await getRunRouteResponse(runId);
  const payload = JSON.parse(text) as {
    run?: Record<string, unknown>;
  };
  assert.equal(response.status, 200);
  assert.ok(payload.run);
  assert.equal('providerState' in payload.run, false);
  assert.equal('provider_state' in payload.run, false);
  assert.equal('providerState' in payload, false);
  assert.equal('provider_state' in payload, false);
  assert.doesNotMatch(
    text,
    /provider-secret-continuation|baseOutputSchema|requestedAdditional/,
    'GET /runs/[id] never exposes internal provider_state fields',
  );
}

async function testLegacyZeroIdentityRunRouteAppends(): Promise<void> {
  const runId = await seedCompletedRun({ schema: legacySchema });
  const stub = installLlmStubFetch({
    schema: legacySchema,
    moreRecords: [
      { company: 'Globex', website: 'https://globex.test' },
      { company: 'Initech', website: 'https://initech.test' },
    ],
  });
  try {
    const result = await run({
      runId,
      mode: 'more_records',
      targetCount: 1,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.response.status, 200);
    const completed = result.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 3);
    const stored = await getRun(runId);
    assert.deepEqual(stored?.outputSchema?.identityColumns, []);
    assert.deepEqual(
      (await getRunRecords(runId)).map((record) => record.company),
      ['Acme', 'Globex', 'Initech'],
    );
    const searchCall = stub.calls.find(
      (call) => call.kind === 'search_sub_agent',
    );
    assert.ok(searchCall);
    assert.match(
      callSystem(searchCall),
      /https:\/\/acme\.test/,
      'legacy zero-identity more_records pitfalls include full records, not empty identities',
    );
  } finally {
    stub.restore();
  }
}

async function testBricksContinuationTargetMetFallbackReason(): Promise<void> {
  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  const stub = installLlmStubFetch({ schema });
  try {
    const result = await runBricksContinuation({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      baseOutputSchema: schema,
      existingRecords: initialRecords,
      targetCount: initialRecords.length,
      mode: 'more_records',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 2);
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.equal(coverage.decision, 'sufficient');
    assert.match(
      String(coverage.reason),
      /requested additional record target was already met/,
      'Bricks continuation target-met early exit reports the met-target fallback reason',
    );
    assert.ok(
      events.some(
        (event) =>
          event.event === 'table_records_ready' &&
          event.records.length === 2,
      ),
      'target-met early exit still emits the existing table snapshot',
    );
  } finally {
    unregisterRunListener(run.id);
    stub.restore();
  }
}

async function testEarlyBreakEmitsCoverageCompleted(): Promise<void> {
  const runId = await seedCompletedRun();
  const stub = installLlmStubFetch({ schema });
  try {
    const result = await run({
      runId,
      mode: 'enrich_records',
      outputSchema: schema,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.response.status, 200);
    const coverage = result.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage, 'early break must still emit coverage_review_completed');
    assert.match(String(coverage.reason), /already have the requested enrichment/);
    assert.ok(
      result.events.some((event) => event.event === 'table_records_ready'),
    );
    assert.ok(
      result.events.some((event) => event.event === 'deep_research_completed'),
    );
    assert.equal(
      stub.calls.some((call) => call.kind === 'search_sub_agent'),
      false,
      'fully populated rows skip the Search Sub-Agent round',
    );
  } finally {
    stub.restore();
  }
}


async function testLegacyRunCancelHoldsLockThroughAbortFinalization(): Promise<void> {
  const runRow = await createRun('Find coffee roasters');
  const originalFetch = globalThis.fetch;
  let llmCalls = 0;
  let markFetchStarted: (() => void) | undefined;
  const fetchStarted = new Promise<void>((resolve) => {
    markFetchStarted = resolve;
  });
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
      llmCalls += 1;
      markFetchStarted?.();
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () => {
          // Keep abort finalization in flight long enough to observe the lock.
          setTimeout(
            () => reject(new DOMException('Aborted', 'AbortError')),
            200,
          );
        };
        if (signal?.aborted) {
          fail();
          return;
        }
        signal?.addEventListener('abort', fail, { once: true });
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;
  try {
    const makeRequest = () =>
      new NextRequest('http://localhost:3000/api/deep-research/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: runRow.id, outputSchema: schema }),
      });
    const response = await runRoute(makeRequest());
    assert.equal(response.status, 200);
    assert.ok(response.body);
    await Promise.race([
      fetchStarted,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('LLM fetch did not start')), 3_000),
      ),
    ]);
    assert.ok(llmCalls >= 1, 'legacy run started LLM work before cancel');
    const reader = response.body.getReader();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const overlapping = await runRoute(makeRequest());
    assert.equal(
      overlapping.status,
      409,
      'overlapping legacy /run during abort finalization must be rejected',
    );
    const body = (await overlapping.json()) as { error?: string };
    assert.match(
      String(body.error),
      /already executing/i,
      'execution lock must stay held until the aborted pipeline finishes',
    );

    let lockFree = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (acquireRunExecution(runRow.id)) {
        lockFree = true;
        releaseRunExecution(runRow.id);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(
      lockFree,
      true,
      'execution lock is released after abort finalization completes',
    );
    assert.equal((await getRun(runRow.id))?.status, 'failed');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testPreAbortedProviderRunFinalizesAuthoritativeSnapshots(): Promise<void> {
  const savedParallelKey = process.env.PARALLEL_API_KEY;
  process.env.PARALLEL_API_KEY = 'test-key';
  const provider = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
  });
  const runRow = await createRun('Find coffee roasters');
  const controller = new AbortController();
  controller.abort(new Error('client stopped before start'));
  try {
    const response = await runRoute(
      new NextRequest('http://localhost:3000/api/deep-research/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: runRow.id,
          mode: 'new_run',
          outputSchema: schema,
          targetCount: 5,
          searchProvider: 'parallel',
          providerLevel: 'base',
          model: 'deepseek-v4-pro',
        }),
        signal: controller.signal,
      }),
    );
    assert.equal(response.status, 200);
    const events = sseEvents(await response.text());
    const readyIndexes = events
      .map((event, index) => (event.event === 'table_records_ready' ? index : -1))
      .filter((index) => index >= 0);
    assert.equal(
      readyIndexes.length,
      1,
      'pre-aborted provider /run must emit one authoritative table_records_ready',
    );
    const ready = events[readyIndexes[0]];
    assert.deepEqual(ready.records, []);
    const progressIndexes = events
      .map((event, index) =>
        event.event === 'table_records_progress' ? index : -1,
      )
      .filter((index) => index >= 0);
    assert.ok(progressIndexes.length >= 1);
    assert.ok(
      readyIndexes[0] < progressIndexes[progressIndexes.length - 1],
      'table_records_ready must precede final table_records_progress',
    );
    assert.ok(
      events.some((event) => event.event === 'deep_research_failed'),
      'pre-aborted provider /run must fail explicitly',
    );
    assert.deepEqual(await getRunRecords(runRow.id), []);
    assert.equal((await getRun(runRow.id))?.status, 'failed');
    assert.equal(provider.calls().orchestratorCalls, 0);
    assert.equal(provider.calls().createCalls, 0);
  } finally {
    provider.restore();
    if (savedParallelKey === undefined) delete process.env.PARALLEL_API_KEY;
    else process.env.PARALLEL_API_KEY = savedParallelKey;
  }
}

async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testRunRouteValidationLockAndPopulatedGuards();
    await testLegacyRunCancelHoldsLockThroughAbortFinalization();
    await testPreAbortedProviderRunFinalizesAuthoritativeSnapshots();
    await testEnrichRouteEndToEndAndRetryBaseSchema();
    await testBricksProgressPreservesProviderStateMetadata();
    await testRetriedPopulatedNewRunResumesTowardTarget();
    await testFailedProviderNewRunWithRecordsContinuesViaMoreRecords();
    await testFailedProviderNewRunWithRecordsContinuesViaEnrichRecords();
    await testFailedZeroRecordMoreRecordsRetryResumesPersistedTarget();
    await testGetRunOmitsProviderState();
    await testLegacyZeroIdentityRunRouteAppends();
    await testBricksContinuationTargetMetFallbackReason();
    await testEarlyBreakEmitsCoverageCompleted();
    console.log('deep-research run route tests passed');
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
