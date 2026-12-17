/**
 * Focused provider continuation HTTP request tests (Exa and Parallel).
 *
 * All provider HTTP is mocked; this script never makes a paid call.
 * Run with: npx tsx tests/deep-research-provider-http.test.ts
 */

import assert from 'node:assert/strict';
import { exaSearchProvider } from '../lib/deep-research/search-providers/exa';
import { parallelSearchProvider } from '../lib/deep-research/search-providers/parallel';
async function testExaContinuationHttp(): Promise<void> {
  const previousKey = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = 'test-key';
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    const sse = [
      'event: agent_run.created',
      'data: {"id":"run_exa_1"}',
      '',
      'event: agent_run.completed',
      'data: {"id":"run_exa_1","output":{"structured":{"records":[{"company":"Acme"}]},"text":"done"},"costDollars":{"total":0.1}}',
      '',
    ].join('\n');
    return new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const result = await exaSearchProvider.runSearch({
      prompt: 'find more companies',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 5_000,
      continuation: {
        mode: 'more_records',
        previousId: 'run_prev',
        exclusions: [{ company: 'Globex' }],
      },
      signal: controller.signal,
      onEvent: () => {},
    });

    assert.ok(capturedBody, 'Exa create request was made');
    assert.ok(
      capturedBody.input &&
        typeof capturedBody.input === 'object' &&
        'exclusion' in (capturedBody.input as Record<string, unknown>),
    );
    assert.equal(capturedBody.previousRunId, 'run_prev');
    assert.equal(result.continuationId, 'run_exa_1');
    assert.equal(result.records?.length, 1);
    assert.equal(result.records?.[0].company, 'Acme');
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousKey;
  }
}

async function testParallelContinuationHttp(): Promise<void> {
  const previousKey = process.env.PARALLEL_API_KEY;
  process.env.PARALLEL_API_KEY = 'test-key';
  const originalFetch = globalThis.fetch;
  let createBody: Record<string, unknown> | undefined;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (init?.method === 'POST') {
      createBody = JSON.parse(String(init.body ?? '{}')) as Record<
        string,
        unknown
      >;
      return new Response(
        JSON.stringify({ run_id: 'run_par_1', interaction_id: 'int_1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    assert.match(target, /\/v1\/tasks\/runs\/run_par_1\/events/);
    const sse =
      'event: task_run.state\n' +
      'data: {"type":"task_run.state","run":{"status":"completed","is_active":false},"output":{"content":{"records":[{"company":"Acme"}]}}}\n\n';
    return new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const result = await parallelSearchProvider.runSearch({
      prompt: 'enrich selected rows',
      schema: { type: 'object' },
      level: 'base',
      maxWaitMs: 5_000,
      continuation: {
        mode: 'enrich_records',
        previousId: 'int_prev',
        selectedRecords: [
          { rowIndex: 1, record: { company: 'Acme', city: '' } },
        ],
      },
      signal: controller.signal,
      onEvent: () => {},
    });

    assert.ok(createBody, 'Parallel create request was made');
    assert.equal(createBody.previous_interaction_id, 'int_prev');
    assert.deepEqual(createBody.input, {
      query: 'enrich selected rows',
      records: [{ company: 'Acme', city: '' }],
    });
    assert.equal(result.continuationId, 'int_1');
    assert.equal(result.records?.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.PARALLEL_API_KEY;
    else process.env.PARALLEL_API_KEY = previousKey;
  }
}

async function main(): Promise<void> {
  await testExaContinuationHttp();
  await testParallelContinuationHttp();
  console.log('deep-research provider http tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
