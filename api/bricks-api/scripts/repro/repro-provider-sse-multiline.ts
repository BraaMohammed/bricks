import assert from 'node:assert/strict';

process.env.EXA_API_KEY = 'exa-multiline-test-key';
process.env.PARALLEL_API_KEY = 'parallel-multiline-test-key';

const realFetch = globalThis.fetch;

async function testExa(): Promise<void> {
  const exaSse = [
    'event: agent_run.created',
    'data: {"id":"exa-run-1"}',
    '',
    'event: agent_run.completed',
    'data: {"id":"exa-run-1",',
    'data:  "stopReason":"completed","output":{"structured":[{"name":"Alpha","site":"https://alpha.example"}]}}',
    '',
    '',
  ].join('\n');
  globalThis.fetch = (async () =>
    new Response(exaSse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })) as typeof fetch;

  const { exaSearchProvider } = await import(
    '../../lib/deep-research/search-providers/exa'
  );
  const result = await exaSearchProvider.runSearch({
    prompt: 'Find Alpha',
    level: 'medium',
    maxWaitMs: 5_000,
    signal: new AbortController().signal,
    onEvent: () => {},
  });
  assert.equal(result.stopReason, 'completed');
  assert.deepEqual(result.records, [{ name: 'Alpha', site: 'https://alpha.example' }]);
}

async function testParallel(): Promise<void> {
  const parallelSse = [
    'event: task_run.state',
    'data: {"type":"task_run.state","run":',
    'data:  {"status":"completed","is_active":false},"output":',
    'data:  {"content":[{"name":"Beta","site":"https://beta.example"}]}}',
    '',
    '',
  ].join('\n');
  globalThis.fetch = (async (input: unknown) => {
    const href = String(input);
    if (href.endsWith('/v1/tasks/runs')) {
      return new Response(JSON.stringify({ run_id: 'parallel-run-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (href.endsWith('/parallel-run-1/events')) {
      return new Response(parallelSse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    throw new Error(`unexpected fetch ${href}`);
  }) as typeof fetch;

  const { parallelSearchProvider } = await import(
    '../../lib/deep-research/search-providers/parallel'
  );
  const result = await parallelSearchProvider.runSearch({
    prompt: 'Find Beta',
    level: 'base',
    maxWaitMs: 5_000,
    signal: new AbortController().signal,
    onEvent: () => {},
  });
  assert.equal(result.stopReason, 'completed');
  assert.deepEqual(result.records, [{ name: 'Beta', site: 'https://beta.example' }]);
}

async function main(): Promise<void> {
  await testExa();
  await testParallel();
  console.log('PASS: Exa and Parallel parse multi-line SSE data through shared extractSseData');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });
