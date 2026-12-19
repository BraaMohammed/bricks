/**
 * Focused provider-loop outer-abort tests (Firecrawl concurrent client and
 * wall-clock aborts, plus error-body abort normalization).
 *
 * Provider HTTP is mocked; this script never makes a paid call.
 */

import assert from 'node:assert/strict';
import { createRun, getRunRecords } from '../lib/deep-research/repository';
import { runProviderLoop } from '../lib/deep-research/provider-loop';
import type { ResearchRecord } from '../lib/deep-research/types';
import {
  assertAuthoritativeFinalSnapshots,
  createProviderLoopTestRuntime,
  installHangingFirecrawlFetch,
  schema,
  withEnv,
  withEvents,
} from './helpers/provider-loop-harness';

const runtime = createProviderLoopTestRuntime({
  tempPrefix: 'bricks-deep-research-provider-loop-aborts-',
  env: {
    FIRECRAWL_KEY: 'test-key',
    DEEP_RESEARCH_MODEL: 'deepseek-v4-pro',
    SELF_BASE_URL: 'http://127.0.0.1:3000',
  },
});

const existing: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.test' },
  { company: 'Globex', website: 'https://globex.test' },
];

async function testFirecrawlConcurrentOuterAbortNeverTripsRetryableCap(): Promise<void> {
  await withEnv(
    { FIRECRAWL_POLL_INTERVAL_MS: '5', DEEP_RESEARCH_MAX_WALL_CLOCK_MS: '60000' },
    async () => {
      const scenario = installHangingFirecrawlFetch({
        toolCallCount: 3,
        mode: 'reject-on-abort',
      });
      const run = await createRun('Find coffee roasters');
      const listener = await withEvents(run.id);
      const controller = new AbortController();
      try {
        const pending = runProviderLoop({
          runId: run.id,
          goal: 'Find coffee roasters',
          outputSchema: schema,
          providerId: 'firecrawl',
          providerLevel: 'medium',
          maxSearches: 3,
          targetCount: 5,
          mode: 'more_records',
          existingRecords: existing,
          execution: { mode: 'more_records', targetCount: 5 },
          signal: controller.signal,
          model: 'deepseek-v4-pro',
        });
        await scenario.allStarted;
        controller.abort(new Error('client stop during Firecrawl calls'));
        const result = await pending;
        assert.equal(result.abortedByClient, true);
        assert.equal(result.totalRecords, 2);
        assert.equal(scenario.calls().createCalls, 3);
        assert.equal(
          scenario.calls().aborted,
          3,
          'all concurrent Firecrawl calls observed the outer abort',
        );
        assert.equal(
          listener.events.some(
            (event) => event.event === 'search_sub_agent_failed',
          ),
          false,
          'outer aborts are partial stops, never provider failures',
        );
        const coverage = listener.events.find(
          (event) => event.event === 'coverage_review_completed',
        );
        assert.ok(coverage);
        assert.match(String(coverage.reason), /Run was stopped/);
        assertAuthoritativeFinalSnapshots(listener.events, 2);
        assert.deepEqual(await getRunRecords(run.id), existing);
      } finally {
        listener.stop();
        scenario.restore();
      }
    },
  );
}

async function testFirecrawlConcurrentWallClockAbortCompletes(): Promise<void> {
  await withEnv(
    { FIRECRAWL_POLL_INTERVAL_MS: '5', DEEP_RESEARCH_MAX_WALL_CLOCK_MS: '200' },
    async () => {
      const scenario = installHangingFirecrawlFetch({
        toolCallCount: 3,
        mode: 'reject-on-abort',
      });
      const run = await createRun('Find coffee roasters');
      const listener = await withEvents(run.id);
      let wallClockGuard: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          runProviderLoop({
            runId: run.id,
            goal: 'Find coffee roasters',
            outputSchema: schema,
            providerId: 'firecrawl',
            providerLevel: 'medium',
            maxSearches: 3,
            targetCount: 5,
            mode: 'more_records',
            existingRecords: existing,
            execution: { mode: 'more_records', targetCount: 5 },
            model: 'deepseek-v4-pro',
          }),
          new Promise<never>((_resolve, reject) => {
            wallClockGuard = setTimeout(
              () =>
                reject(
                  new Error('Firecrawl wall-clock abort did not finish promptly'),
                ),
              3_000,
            );
          }),
        ]);
        assert.equal(
          result.capReached,
          true,
          'wall-clock cap reached during concurrent Firecrawl calls completes, not fails',
        );
        assert.equal(result.totalRecords, 2);
        assert.equal(scenario.calls().createCalls, 3);
        assert.equal(scenario.calls().aborted, 3);
        const coverage = listener.events.find(
          (event) => event.event === 'coverage_review_completed',
        );
        assert.ok(coverage);
        assert.match(String(coverage.reason), /wall-clock cap/);
        assertAuthoritativeFinalSnapshots(listener.events, 2);
        assert.deepEqual(await getRunRecords(run.id), existing);
      } finally {
        if (wallClockGuard) clearTimeout(wallClockGuard);
        listener.stop();
        scenario.restore();
      }
    },
  );
}

async function testFirecrawlOuterAbortDuringErrorBodyNormalizesToPartialStop(): Promise<void> {
  await withEnv({ DEEP_RESEARCH_MAX_WALL_CLOCK_MS: '60000' }, async () => {
    const scenario = installHangingFirecrawlFetch({
      toolCallCount: 3,
      mode: 'error-body',
    });
    const run = await createRun('Find coffee roasters');
    const listener = await withEvents(run.id);
    const controller = new AbortController();
    try {
      const pending = runProviderLoop({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        providerId: 'firecrawl',
        providerLevel: 'medium',
        maxSearches: 3,
        targetCount: 5,
        mode: 'more_records',
        existingRecords: existing,
        execution: { mode: 'more_records', targetCount: 5 },
        signal: controller.signal,
        model: 'deepseek-v4-pro',
      });
      await scenario.allStarted;
      controller.abort(new Error('client stop during error body read'));
      const result = await pending;
      assert.equal(result.abortedByClient, true);
      assert.equal(result.totalRecords, 2);
      assert.equal(scenario.calls().createCalls, 3);
      assert.equal(
        listener.events.some(
          (event) => event.event === 'search_sub_agent_failed',
        ),
        false,
        'outer abort raced with adapter HTTP error normalizes to a partial stop at the provider-loop boundary',
      );
      assertAuthoritativeFinalSnapshots(listener.events, 2);
      assert.deepEqual(await getRunRecords(run.id), existing);
    } finally {
      listener.stop();
      scenario.restore();
    }
  });
}

async function main(): Promise<void> {
  await runtime.setup();
  try {
    await testFirecrawlConcurrentOuterAbortNeverTripsRetryableCap();
    await testFirecrawlConcurrentWallClockAbortCompletes();
    await testFirecrawlOuterAbortDuringErrorBodyNormalizesToPartialStop();
    console.log('deep-research provider loop abort tests passed');
  } finally {
    await runtime.teardown();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
