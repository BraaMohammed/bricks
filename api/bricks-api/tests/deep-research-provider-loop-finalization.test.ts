/**
 * Focused provider-loop finalization tests: fatal/streak-cap snapshots,
 * pre-aborted/first-turn/orchestrator-failure exits, and maxRecords progress.
 *
 * Provider HTTP is mocked; this script never makes a paid call.
 */

import assert from 'node:assert/strict';
import {
  createRun,
  getRun,
  getRunRecords,
} from '../lib/deep-research/repository';
import { executeDeepResearchRun } from '../lib/deep-research/pipeline';
import { runProviderLoop } from '../lib/deep-research/provider-loop';
import {
  assertAuthoritativeFinalSnapshots,
  createProviderLoopTestRuntime,
  installParallelFetch,
  schema,
  withEvents,
} from './helpers/provider-loop-harness';

const runtime = createProviderLoopTestRuntime({
  tempPrefix: 'bricks-deep-research-provider-loop-finalization-',
  env: {
    PARALLEL_API_KEY: 'test-key',
    DEEP_RESEARCH_MODEL: 'deepseek-v4-pro',
    SELF_BASE_URL: 'http://127.0.0.1:3000',
  },
});

async function testFatalProviderErrorsFailImmediately(): Promise<void> {
  for (const status of [401, 403]) {
    const scenario = installParallelFetch({
      records: [],
      status: 'completed',
      isActive: false,
      createStatus: status,
      alwaysToolCall: true,
    });
    const run = await createRun('Find coffee roasters');
    const listener = await withEvents(run.id);
    try {
      await assert.rejects(
        () =>
          runProviderLoop({
            runId: run.id,
            goal: 'Find coffee roasters',
            outputSchema: schema,
            providerId: 'parallel',
            providerLevel: 'base',
            maxSearches: 5,
            targetCount: 5,
            mode: 'new_run',
            model: 'deepseek-v4-pro',
          }),
        new RegExp(`HTTP ${status}`),
        `fatal HTTP ${status} fails the run immediately`,
      );
      assert.equal(
        scenario.calls().createCalls,
        1,
        `fatal HTTP ${status} is not retried or used to spin the loop`,
      );
      assertAuthoritativeFinalSnapshots(listener.events, 0);
      assert.deepEqual(await getRunRecords(run.id), []);
    } finally {
      listener.stop();
      scenario.restore();
    }
  }
}

async function testFatalProviderErrorFinalizesAcceptedRecords(): Promise<void> {
  const scenario = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'completed',
    isActive: false,
    toolCallCount: 2,
    createSequence: [200, 401],
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  try {
    await assert.rejects(
      () =>
        runProviderLoop({
          runId: run.id,
          goal: 'Find coffee roasters',
          outputSchema: schema,
          providerId: 'parallel',
          providerLevel: 'base',
          maxSearches: 2,
          targetCount: 5,
          mode: 'new_run',
          model: 'deepseek-v4-pro',
        }),
      /HTTP 401/,
    );
    assert.equal(scenario.calls().createCalls, 2);
    assertAuthoritativeFinalSnapshots(listener.events, 1);
    assert.deepEqual(await getRunRecords(run.id), [
      { company: 'Acme', website: 'https://acme.test' },
    ]);
  } finally {
    listener.stop();
    scenario.restore();
  }
}

async function testProviderLoopPreAbortedFinalizesEmptyTable(): Promise<void> {
  const provider = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  const controller = new AbortController();
  controller.abort(new Error('client stopped before start'));
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 2,
      targetCount: 5,
      mode: 'new_run',
      signal: controller.signal,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.abortedByClient, true);
    assert.equal(result.totalRecords, 0);
    assert.equal(provider.calls().orchestratorCalls, 0);
    assert.equal(provider.calls().createCalls, 0);
    assertAuthoritativeFinalSnapshots(listener.events, 0);
    assert.deepEqual(await getRunRecords(run.id), []);
    const stored = await getRun(run.id);
    assert.equal(stored?.providerState?.provider, 'parallel');
  } finally {
    listener.stop();
    provider.restore();
  }
}

async function testProviderLoopFirstTurnAbortFinalizes(): Promise<void> {
  const provider = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    hangOrchestrator: true,
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('client stop')), 30);
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 2,
      targetCount: 5,
      mode: 'new_run',
      signal: controller.signal,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.abortedByClient, true);
    assert.equal(result.totalRecords, 0);
    assert.equal(provider.calls().orchestratorCalls, 1);
    assert.equal(provider.calls().createCalls, 0);
    assertAuthoritativeFinalSnapshots(listener.events, 0);
    assert.deepEqual(await getRunRecords(run.id), []);
  } finally {
    clearTimeout(timer);
    listener.stop();
    provider.restore();
  }
}

async function testProviderLoopOrchestratorFailureFinalizes(): Promise<void> {
  const provider = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    orchestratorStatus: 503,
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 2,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.orchestratorFailed, true);
    assert.equal(result.totalRecords, 0);
    assert.equal(provider.calls().orchestratorCalls, 2);
    assert.equal(provider.calls().createCalls, 0);
    assertAuthoritativeFinalSnapshots(listener.events, 0);
    assert.deepEqual(await getRunRecords(run.id), []);
  } finally {
    listener.stop();
    provider.restore();
  }
}

async function testDirectProviderLoopProgressRespectsMaxRecords(): Promise<void> {
  const records = Array.from({ length: 300 }, (_unused, index) => ({
    company: `Company ${index}`,
    website: `https://company-${index}.test`,
  }));
  const provider = installParallelFetch({
    records,
    status: 'completed',
    isActive: false,
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 1,
      targetCount: 5000,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 150);
    assert.equal((await getRunRecords(run.id)).length, 150);
    const progressEvents = listener.events.filter(
      (event) => event.event === 'table_records_progress',
    );
    assert.ok(progressEvents.length >= 1);
    for (const event of progressEvents) {
      assert.ok(
        event.records.length <= 150 && event.count <= 150,
        `intermediate progress snapshot exceeded maxRecords: ${JSON.stringify({ count: event.count, records: event.records.length })}`,
      );
    }
    assertAuthoritativeFinalSnapshots(listener.events, 150);
  } finally {
    listener.stop();
    provider.restore();
  }
}

async function testTerminalProviderFailuresEmitSnapshotsButNoCoverageSummary(): Promise<void> {
  const cases: Array<{
    label: string;
    scenario: Parameters<typeof installParallelFetch>[0];
    maxSearches: number;
    expectedRecords: number;
    expectedError: RegExp;
  }> = [
    {
      label: 'fatal provider error',
      scenario: {
        records: [{ company: 'Acme', website: 'https://acme.test' }],
        status: 'completed',
        isActive: false,
        toolCallCount: 2,
        createSequence: [200, 401],
      },
      maxSearches: 2,
      expectedRecords: 1,
      expectedError: /HTTP 401/,
    },
    {
      label: 'retryable streak cap',
      scenario: {
        records: [],
        status: 'completed',
        isActive: false,
        createStatus: 503,
        alwaysToolCall: true,
      },
      maxSearches: 10,
      expectedRecords: 0,
      expectedError: /HTTP 503/,
    },
  ];
  for (const entry of cases) {
    const scenario = installParallelFetch(entry.scenario);
    const run = await createRun('Find coffee roasters');
    const listener = await withEvents(run.id);
    try {
      await executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        targetCount: 5,
        searchProvider: 'parallel',
        providerLevel: 'base',
        maxSearches: entry.maxSearches,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
      });
      assert.equal(
        (await getRun(run.id))?.status,
        'failed',
        `${entry.label} fails the run`,
      );
      assert.equal(
        listener.events.some(
          (event) => event.event === 'coverage_review_completed',
        ),
        false,
        `${entry.label} must not emit a success-path coverage summary`,
      );
      assertAuthoritativeFinalSnapshots(listener.events, entry.expectedRecords);
      const ready = listener.events.find(
        (event) => event.event === 'table_records_ready',
      );
      const progressEvents = listener.events.filter(
        (event) => event.event === 'table_records_progress',
      );
      const finalProgress = progressEvents[progressEvents.length - 1];
      const failed = listener.events.find(
        (event) => event.event === 'deep_research_failed',
      );
      assert.ok(ready);
      assert.ok(finalProgress);
      assert.ok(failed);
      assert.ok(
        listener.events.indexOf(ready) < listener.events.indexOf(failed),
        `${entry.label} emits table_records_ready before deep_research_failed`,
      );
      assert.ok(
        listener.events.indexOf(finalProgress) <
          listener.events.indexOf(failed),
        `${entry.label} emits final table_records_progress before deep_research_failed`,
      );
      assert.match(String(failed.error), entry.expectedError);
      assert.deepEqual(
        (await getRunRecords(run.id)).length,
        entry.expectedRecords,
      );
    } finally {
      listener.stop();
      scenario.restore();
    }
  }
}

async function main(): Promise<void> {
  await runtime.setup();
  try {
    await testFatalProviderErrorsFailImmediately();
    await testFatalProviderErrorFinalizesAcceptedRecords();
    await testTerminalProviderFailuresEmitSnapshotsButNoCoverageSummary();
    await testProviderLoopPreAbortedFinalizesEmptyTable();
    await testProviderLoopFirstTurnAbortFinalizes();
    await testProviderLoopOrchestratorFailureFinalizes();
    await testDirectProviderLoopProgressRespectsMaxRecords();
    console.log('deep-research provider loop finalization tests passed');
  } finally {
    await runtime.teardown();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
