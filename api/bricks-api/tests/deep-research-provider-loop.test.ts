import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient } from '../lib/db/client';
import {
  createRun,
  getRun,
  getRunRecords,
} from '../lib/deep-research/repository';
import { executeDeepResearchRun } from '../lib/deep-research/pipeline';
import {
  MAX_PROVIDER_CONSECUTIVE_RETRYABLE_FAILURES,
  runProviderLoop,
} from '../lib/deep-research/provider-loop';
import {
  createRetryableStreak,
  trackConsecutiveRetryableFailures,
} from '../lib/deep-research/provider-loop/retry-streak';
import type { ProviderSearchOutcome } from '../lib/deep-research/provider-loop/types';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import type {
  DeepResearchEvent,
  OutputSchema,
  ResearchRecord,
} from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';
import {
  installParallelFetch,
  schema,
  withEvents,
} from './helpers/provider-loop-harness';

const tempDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'bricks-deep-research-provider-loop-'),
);
const savedEnv = {
  PARALLEL_API_KEY: process.env.PARALLEL_API_KEY,
  SELF_BASE_URL: process.env.SELF_BASE_URL,
  DEEP_RESEARCH_MODEL: process.env.DEEP_RESEARCH_MODEL,
  DEEP_RESEARCH_HOSTED_MAX_MS: process.env.DEEP_RESEARCH_HOSTED_MAX_MS,
  DEEP_RESEARCH_MAX_WALL_CLOCK_MS: process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS,
  PGLITE_DATA_DIR: process.env.PGLITE_DATA_DIR,
  PGLITE_SOCKET_PORT: process.env.PGLITE_SOCKET_PORT,
};
process.env.PARALLEL_API_KEY = 'test-key';
process.env.SELF_BASE_URL = 'http://127.0.0.1:3000';
process.env.DEEP_RESEARCH_MODEL = 'deepseek-v4-pro';
process.env.PGLITE_DATA_DIR = tempDataDir;

async function testPartialProviderPipelineCompletes(): Promise<void> {
  const partial = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'cancelled',
    isActive: false,
  });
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
      maxSearches: 3,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    const stored = await getRun(run.id);
    assert.equal(stored?.status, 'completed');
    assert.deepEqual(await getRunRecords(run.id), [
      { company: 'Acme', website: 'https://acme.test' },
    ]);
    const completed = listener.events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.equal(completed?.totalRecords, 1);
    assert.equal(
      listener.events.some((event) => event.event === 'deep_research_failed'),
      false,
    );
    const coverage = listener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage, 'partial provider stop emits coverage_review_completed');
    assert.equal(coverage.decision, 'sufficient');
    assert.match(coverage.reason, /cancelled|partial|early/i);
    const started = listener.events.find(
      (event) => event.event === 'search_sub_agent_started',
    );
    assert.ok(started);
    assert.equal(
      started.sourceName,
      'Parallel · Base',
      'provider Search Sub-Agent sourceName uses the restored middle-dot separator',
    );
    assert.equal(
      listener.events.some((event) =>
        JSON.stringify(event).includes('\uFFFD'),
      ),
      false,
      'provider loop events contain no replacement-character corruption',
    );
  } finally {
    listener.stop();
    partial.restore();
  }
}

async function testProviderCapsEmitCoverage(): Promise<void> {
  const capped = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'completed',
    isActive: false,
    alwaysToolCall: true,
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
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(result.searchCalls, 1);
    assert.equal(capped.calls().createCalls, 1);
    const coverage = listener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage, 'provider search-cap exit emits coverage_review_completed');
    assert.match(coverage.reason, /successful-call budget/);
  } finally {
    listener.stop();
    capped.restore();
  }
}

async function testProviderOrchestratorWallClockAbort(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '400';
  const hanging = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    hangOrchestrator: true,
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  const existing: ResearchRecord[] = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];
  try {
    const result = await Promise.race([
      runProviderLoop({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        providerId: 'parallel',
        providerLevel: 'base',
        maxSearches: 2,
        targetCount: 3,
        mode: 'more_records',
        existingRecords: existing,
        model: 'deepseek-v4-pro',
      }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(
          () => reject(new Error('provider orchestrator ignored wall clock')),
          3000,
        );
      }),
    ]);
    assert.equal(result.totalRecords, 2);
    const coverage = listener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(coverage.reason, /wall-clock cap/);
  } finally {
    listener.stop();
    hanging.restore();
    if (savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS === undefined) {
      delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    } else {
      process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS =
        savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    }
  }
}

async function testProviderCallClientStopCoverageReason(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
  const controller = new AbortController();
  const hanging = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    hangProvider: true,
    onEventsRequest: () => controller.abort(),
  });
  const run = await createRun('Find coffee roasters');
  const listener = await withEvents(run.id);
  const existing: ResearchRecord[] = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 2,
      targetCount: 5,
      mode: 'more_records',
      existingRecords: existing,
      signal: controller.signal,
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 2);
    const coverage = listener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(
      String(coverage.reason),
      /Run was stopped/,
      'a client stop during a provider call wins over the provider partial-stop reason',
    );
    assert.doesNotMatch(String(coverage.reason), /ended early|wall-clock/i);
  } finally {
    listener.stop();
    hanging.restore();
    if (savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS === undefined) {
      delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    } else {
      process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS =
        savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    }
  }
}

async function testProviderCallWallClockCoverageReason(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '350';
  const hanging = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    hangProvider: true,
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
    assert.equal(result.totalRecords, 0);
    const coverage = listener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(
      String(coverage.reason),
      /wall-clock cap/,
      'a wall-clock abort during a provider call wins over the provider partial-stop reason',
    );
    assert.doesNotMatch(String(coverage.reason), /ended early|stopped/i);
  } finally {
    listener.stop();
    hanging.restore();
    if (savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS === undefined) {
      delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    } else {
      process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS =
        savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    }
  }
}

async function testRepeatedInvalidEnrichmentRowIndexesStopsPromptly(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '400';
  const existing: ResearchRecord[] = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];
  const scenario = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    alwaysToolCall: true,
    roundToolArgs: Array.from({ length: 100 }, () => ({
      prompt: 'Enrich selected rows',
      schema: { type: 'object' },
      rowIndexes: [99],
    })),
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await Promise.race([
      runProviderLoop({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        providerId: 'parallel',
        providerLevel: 'base',
        maxSearches: 5,
        targetCount: 2,
        mode: 'enrich_records',
        existingRecords: existing,
        execution: { mode: 'enrich_records', targetCount: 2 },
        model: 'deepseek-v4-pro',
      }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(
          () => reject(new Error('invalid enrichment rowIndexes spun until wall clock')),
          3000,
        );
      }),
    ]);
    assert.equal(result.totalRecords, 2);
    assert.equal(
      scenario.calls().orchestratorCalls,
      3,
      'three locally invalid rowIndexes turns stop the provider loop promptly',
    );
    assert.equal(
      scenario.calls().createCalls,
      0,
      'locally invalid enrichment rowIndexes make no paid provider call',
    );
  } finally {
    scenario.restore();
    if (savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS === undefined) {
      delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    } else {
      process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS =
        savedEnv.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    }
  }
}

async function testSameRoundRetryableStreakOrder(): Promise<void> {
  for (const [sequence, label] of [
    [[503, 503, 503, 200], 'three retryable then success'],
    [[200, 503, 503, 503], 'success then three retryable'],
  ] as Array<[number[], string]>) {
    const scenario = installParallelFetch({
      records: [{ company: 'Acme', website: 'https://acme.test' }],
      status: 'completed',
      isActive: false,
      toolCallCount: 4,
      createSequence: sequence,
    });
    const run = await createRun('Find coffee roasters');
    try {
      await assert.rejects(
        () =>
          runProviderLoop({
            runId: run.id,
            goal: 'Find coffee roasters',
            outputSchema: schema,
            providerId: 'parallel',
            providerLevel: 'base',
            maxSearches: 4,
            targetCount: 5,
            mode: 'new_run',
            model: 'deepseek-v4-pro',
          }),
        /HTTP 503/,
        label,
      );
      assert.equal(
        scenario.calls().createCalls,
        4,
        'all concurrent calls in the round ran',
      );
      assert.equal(
        (await getRunRecords(run.id)).length,
        1,
        `successful progress is preserved (${label})`,
      );
    } finally {
      scenario.restore();
    }
  }

  const ordered = installParallelFetch({
    records: [{ company: 'Initech', website: 'https://initech.test' }],
    status: 'completed',
    isActive: false,
    toolCallCount: 4,
    createSequence: [503, 503, 200, 503],
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 4,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(
      (await getRunRecords(run.id)).length,
      1,
      'two retryable failures before a success do not hit the three-streak cap',
    );
  } finally {
    ordered.restore();
  }
}

async function testWithinTurnFailureReleasesBudgetSlot(): Promise<void> {
  const scenario = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'completed',
    isActive: false,
    toolCallCount: 2,
    createSequence: [503, 200],
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 1,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(result.searchCalls, 1);
    assert.equal(
      scenario.calls().createCalls,
      2,
      'failed first call releases the single budget slot to the second call',
    );
    assert.deepEqual(await getRunRecords(run.id), [
      { company: 'Acme', website: 'https://acme.test' },
    ]);
  } finally {
    scenario.restore();
  }
}

async function testLegacyZeroIdentityProviderExclusions(): Promise<void> {
  const legacySchema: OutputSchema = { ...schema, identityColumns: [] };
  const existing: ResearchRecord[] = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];
  const scenario = installParallelFetch({
    records: [{ company: 'Initech', website: 'https://initech.test' }],
    status: 'completed',
    isActive: false,
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: legacySchema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 2,
      targetCount: 3,
      mode: 'new_run',
      existingRecords: existing,
      execution: { mode: 'new_run', targetCount: 3 },
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 3);
    const createBody = scenario.calls().createBody;
    assert.ok(createBody);
    assert.deepEqual(createBody.input, {
      query: 'Find additional unique coffee roasters',
      exclusions: existing,
    });
  } finally {
    scenario.restore();
  }
}

async function testPartialStopReasonsPreserveRecords(): Promise<void> {
  const cancelled = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'cancelled',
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
      maxSearches: 3,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(result.searchCalls, 1);
    assert.deepEqual(await getRunRecords(run.id), [
      { company: 'Acme', website: 'https://acme.test' },
    ]);
    assert.ok(
      listener.events.some(
        (event) =>
          event.event === 'search_sub_agent_finished' &&
          event.recordsFound === 1,
      ),
    );
    assert.ok(
      listener.events.some(
        (event) =>
          event.event === 'table_records_ready' &&
          event.records.length === 1,
      ),
    );
    assert.equal(
      listener.events.some((event) => event.event === 'search_sub_agent_failed'),
      false,
    );
  } finally {
    listener.stop();
    cancelled.restore();
  }

  process.env.DEEP_RESEARCH_HOSTED_MAX_MS = '150';
  const timedOut = installParallelFetch({
    records: [{ company: 'Globex', website: 'https://globex.test' }],
    status: 'processing',
    isActive: true,
  });
  const timedRun = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: timedRun.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 3,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(result.searchCalls, 1);
    assert.deepEqual(await getRunRecords(timedRun.id), [
      { company: 'Globex', website: 'https://globex.test' },
    ]);
  } finally {
    timedOut.restore();
    if (savedEnv.DEEP_RESEARCH_HOSTED_MAX_MS === undefined) {
      delete process.env.DEEP_RESEARCH_HOSTED_MAX_MS;
    } else {
      process.env.DEEP_RESEARCH_HOSTED_MAX_MS =
        savedEnv.DEEP_RESEARCH_HOSTED_MAX_MS;
    }
  }
}

async function testRetriedProviderNewRunStopsAndContinuesContext(): Promise<void> {
  const existing: ResearchRecord[] = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];

  // Target already met on a retried new_run: no provider/LLM call is needed,
  // but the authoritative table snapshot still finalizes.
  const noCall = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
  });
  const noCallRun = await createRun('Find coffee roasters');
  const noCallRunId = noCallRun.id;
  const noCallListener = await withEvents(noCallRunId);
  try {
    const result = await runProviderLoop({
      runId: noCallRunId,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      providerContinuationId: 'int_prev',
      maxSearches: 3,
      targetCount: 2,
      mode: 'new_run',
      existingRecords: existing,
      execution: { mode: 'new_run', targetCount: 2 },
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 2);
    assert.equal(noCall.calls().orchestratorCalls, 0);
    assert.equal(noCall.calls().createCalls, 0);
    const noCallCoverage = noCallListener.events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(noCallCoverage);
    assert.match(
      String(noCallCoverage.reason),
      /target was already met/i,
      'provider target-met early exit reports an accurate coverage reason',
    );
    assertAuthoritativeFinalSnapshots(noCallListener.events, 2);
    assert.deepEqual(await getRunRecords(noCallRunId), existing);
  } finally {
    noCallListener.stop();
    noCall.restore();
  }

  // Target still open: internal more_records mode carries continuation context
  // and the previous provider interaction id, then stops at the total target.
  const continued = installParallelFetch({
    records: [{ company: 'Initech', website: 'https://initech.test' }],
    status: 'completed',
    isActive: false,
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      providerContinuationId: 'int_prev',
      maxSearches: 3,
      targetCount: 3,
      mode: 'new_run',
      existingRecords: existing,
      execution: { mode: 'new_run', targetCount: 3 },
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 3);
    const { createBody, orchestratorCalls } = continued.calls();
    assert.equal(orchestratorCalls, 1, 'stops after target total is met');
    assert.ok(createBody);
    assert.equal(createBody.previous_interaction_id, 'int_prev');
    assert.deepEqual(createBody.input, {
      query: 'Find additional unique coffee roasters',
      exclusions: [{ company: 'Acme' }, { company: 'Globex' }],
    });
    assert.deepEqual(
      (await getRunRecords(run.id)).map((record) => record.company),
      ['Acme', 'Globex', 'Initech'],
    );
  } finally {
    continued.restore();
  }
}

async function testRetryableFailureCap(): Promise<void> {
  const failing = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    createStatus: 503,
    alwaysToolCall: true,
  });
  const run = await createRun('Find coffee roasters');
  try {
    await assert.rejects(
      () =>
        runProviderLoop({
          runId: run.id,
          goal: 'Find coffee roasters',
          outputSchema: schema,
          providerId: 'parallel',
          providerLevel: 'base',
          maxSearches: 10,
          targetCount: 5,
          mode: 'new_run',
          model: 'deepseek-v4-pro',
        }),
      /HTTP 503/,
    );
    assert.equal(
      failing.calls().createCalls,
      MAX_PROVIDER_CONSECUTIVE_RETRYABLE_FAILURES,
      'three consecutive retryable failures stop the loop instead of spinning to wall clock',
    );
  } finally {
    failing.restore();
  }
}

async function testAcrossRoundRetryableStreakOrdering(): Promise<void> {
  const failing = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    alwaysToolCall: true,
    createSequence: [503, 503, 503],
    roundToolCallCounts: [1, 1, 1],
  });
  const run = await createRun('Find coffee roasters');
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
      /HTTP 503/,
      'three retryable failures across consecutive rounds hit the streak cap',
    );
    assert.equal(failing.calls().createCalls, 3);
    assert.equal(
      failing.calls().orchestratorCalls,
      3,
      'each failed round returns to the Orchestrator before the third failure fails the run',
    );
  } finally {
    failing.restore();
  }

  const reset = installParallelFetch({
    records: [{ company: 'Acme', website: 'https://acme.test' }],
    status: 'completed',
    isActive: false,
    alwaysToolCall: true,
    createSequence: [503, 503, 200, 503, 503],
    roundToolCallCounts: [1, 1, 1, 2, 0],
  });
  const resetRun = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: resetRun.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      maxSearches: 10,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 1);
    assert.equal(
      reset.calls().createCalls,
      5,
      'a successful call resets retryable failure state across rounds',
    );
  } finally {
    reset.restore();
  }
}

async function testLocalInvalidRefusalPreservesRetryableStreak(): Promise<void> {
  const scenario = installParallelFetch({
    records: [],
    status: 'completed',
    isActive: false,
    alwaysToolCall: true,
    createSequence: [503, 503, 503],
    roundToolCallCounts: [1, 1, 1, 1],
    roundToolArgs: [undefined, { prompt: '', schema: {} }, undefined, undefined],
  });
  const run = await createRun('Find coffee roasters');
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
      /HTTP 503/,
      'a local invalid-input refusal between provider failures must not reset the streak',
    );
    assert.equal(
      scenario.calls().createCalls,
      3,
      'local invalid refusal makes no provider call and still allows the third retryable failure to cap',
    );
  } finally {
    scenario.restore();
  }
}

function testRetryStreakIgnoresLocalRefusals(): void {
  const retryable = (error: string): ProviderSearchOutcome => ({
    payload: { recordsFound: 0, records: [] },
    successful: false,
    candidates: [],
    errorKind: 'retryable',
    error,
  });
  const local = (note: string): ProviderSearchOutcome => ({
    payload: { recordsFound: 0, records: [], note },
    successful: false,
    candidates: [],
    local: true,
  });
  const streak = createRetryableStreak();
  const capError = trackConsecutiveRetryableFailures(
    [
      retryable('first'),
      local('Invalid tool input'),
      local('The successful-call budget is exhausted. Wrap up.'),
      retryable('second'),
      local('Enrichment requires valid rowIndexes'),
      retryable('third'),
    ],
    streak,
  );
  assert.equal(
    capError,
    'third',
    'local invalid and budget refusals neither consume nor reset the retryable streak',
  );
  assert.equal(streak.consecutive, 3);

  const resetStreak = createRetryableStreak();
  const resetError = trackConsecutiveRetryableFailures(
    [
      retryable('one'),
      retryable('two'),
      {
        payload: { recordsFound: 0, records: [] },
        successful: true,
        candidates: [],
      },
      retryable('three'),
      retryable('four'),
    ],
    resetStreak,
  );
  assert.equal(resetError, undefined);
  assert.equal(
    resetStreak.consecutive,
    2,
    'a successful provider call resets the retryable streak',
  );
}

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
    } finally {
      scenario.restore();
    }
  }
}

function assertAuthoritativeFinalSnapshots(
  events: DeepResearchEvent[],
  expectedCount: number,
): void {
  const readyEvents = events.filter(
    (event) => event.event === 'table_records_ready',
  );
  assert.equal(
    readyEvents.length,
    1,
    'provider loop must emit exactly one final table_records_ready',
  );
  const ready = readyEvents[0];
  assert.equal(ready.records.length, expectedCount);
  const progressEvents = events.filter(
    (event) => event.event === 'table_records_progress',
  );
  assert.ok(
    progressEvents.length >= 1,
    'provider loop must emit a final table_records_progress snapshot',
  );
  const finalProgress = progressEvents[progressEvents.length - 1];
  assert.ok(
    events.indexOf(ready) < events.lastIndexOf(finalProgress),
    'table_records_ready must precede the final table_records_progress',
  );
  assert.equal(finalProgress.count, expectedCount);
  assert.equal(finalProgress.records.length, expectedCount);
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

async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testPartialProviderPipelineCompletes();
    await testPartialStopReasonsPreserveRecords();
    await testProviderCapsEmitCoverage();
    await testProviderOrchestratorWallClockAbort();
    await testProviderCallClientStopCoverageReason();
    await testProviderCallWallClockCoverageReason();
    await testProviderLoopPreAbortedFinalizesEmptyTable();
    await testProviderLoopFirstTurnAbortFinalizes();
    await testProviderLoopOrchestratorFailureFinalizes();
    await testDirectProviderLoopProgressRespectsMaxRecords();
    await testRepeatedInvalidEnrichmentRowIndexesStopsPromptly();
    await testRetriedProviderNewRunStopsAndContinuesContext();
    await testRetryableFailureCap();
    await testSameRoundRetryableStreakOrder();
    await testAcrossRoundRetryableStreakOrdering();
    await testLocalInvalidRefusalPreservesRetryableStreak();
    testRetryStreakIgnoresLocalRefusals();
    await testFatalProviderErrorsFailImmediately();
    await testWithinTurnFailureReleasesBudgetSlot();
    await testLegacyZeroIdentityProviderExclusions();
    console.log('deep-research provider loop tests passed');
  } finally {
    await stopLocalPgliteSocket();
    await closeDbClient();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
