import assert from 'node:assert/strict';

const APOLLO_SECRET = 'apollo-secret-key';
const APIFY_SECRET = 'apify secret/token';
const APIFY_ENCODED = encodeURIComponent(APIFY_SECRET);

process.env.APOLLO_API_KEY = APOLLO_SECRET;
process.env.APIFY_API_TOKEN = APIFY_SECRET;
process.env.APIFY_ACTORS = 'test-org/test-actor';

const originalFetch = globalThis.fetch;
let fetchHandler: (url: string, init?: RequestInit) => Promise<Response> = async () =>
  new Response('{}', { status: 500 });
let fetchCalls = 0;

globalThis.fetch = ((input: unknown, init?: RequestInit) => {
  fetchCalls += 1;
  return fetchHandler(String(input), init);
}) as typeof fetch;

async function main() {
  const { runApifyActorRun, runApolloPeopleSearch } = await import(
    '../../lib/deep-research/tools'
  );
  const { toolDefinitions, executeExternalToolCall } = await import(
    '../../lib/deep-research/search-sub-agent'
  );
  const schema = {
    fields: [{ name: 'name', description: 'Person name' }],
    identityColumns: ['name'],
    sampleRows: [],
  };
  const namesFor = (sourceName?: string) =>
    toolDefinitions(schema, sourceName).map((definition) => definition.function.name);

  // 1. Source + credential gating.
  assert.ok(namesFor('apify').includes('apify_actor_run'));
  assert.ok(!namesFor('apify').includes('apollo_people_search'));
  assert.ok(namesFor('apollo-api').includes('apollo_people_search'));
  assert.ok(!namesFor('apollo-api').includes('apify_actor_run'));
  assert.ok(
    !namesFor('web-search').includes('apify_actor_run') &&
      !namesFor('web-search').includes('apollo_people_search'),
  );

  delete process.env.APIFY_API_TOKEN;
  assert.ok(
    !namesFor('apify').includes('apify_actor_run'),
    'apify tool must be hidden when APIFY_API_TOKEN is missing',
  );
  process.env.APIFY_API_TOKEN = APIFY_SECRET;
  delete process.env.APIFY_ACTORS;
  assert.ok(
    !namesFor('apify').includes('apify_actor_run'),
    'apify tool must be hidden when APIFY_ACTORS is missing',
  );
  process.env.APIFY_ACTORS = 'test-org/test-actor';

  // 2. Allowlist invariant holds even when allowedTools is omitted or empty.
  const liveSignal = new AbortController().signal;
  fetchCalls = 0;
  const omittedAllowlist = await executeExternalToolCall(
    'apollo_people_search',
    { q_organization_domains: 'example.com' },
    { signal: liveSignal, tryClaimExternalToolCall: () => true },
  );
  assert.ok(
    omittedAllowlist &&
      typeof omittedAllowlist === 'object' &&
      'error' in omittedAllowlist &&
      /not available/i.test(String(omittedAllowlist.error)),
    `omitted allowedTools must deny external tools: ${JSON.stringify(omittedAllowlist)}`,
  );
  assert.equal(fetchCalls, 0, 'omitted allowlist must not call the network');

  const emptyAllowlist = await executeExternalToolCall(
    'apify_actor_run',
    { actorId: 'test-org/test-actor', input: {} },
    { signal: liveSignal, tryClaimExternalToolCall: () => true, allowedTools: [] },
  );
  assert.ok(emptyAllowlist && typeof emptyAllowlist === 'object' && 'error' in emptyAllowlist);
  assert.equal(fetchCalls, 0, 'empty allowlist must not call the network');

  // 3. Invalid actor ids are rejected before fetch/URL construction.
  fetchCalls = 0;
  const invalidActor = await runApifyActorRun(
    { actorId: 'other/actor', input: {} },
    { signal: liveSignal },
  );
  assert.ok('error' in invalidActor && /not allowed/i.test(invalidActor.error));
  assert.equal(fetchCalls, 0, 'rejected actor id must not call the network');

  // 4. maxToolCalls cap error is returned and prevents the network call.
  fetchCalls = 0;
  const capped = await executeExternalToolCall(
    'apollo_people_search',
    { q_organization_domains: 'example.com' },
    {
      signal: liveSignal,
      allowedTools: ['apollo_people_search'],
      tryClaimExternalToolCall: () => false,
    },
  );
  assert.ok(
    capped &&
      typeof capped === 'object' &&
      'error' in capped &&
      /Tool-call cap reached/i.test(String(capped.error)),
    `cap error missing: ${JSON.stringify(capped)}`,
  );
  assert.equal(fetchCalls, 0, 'capped tool call must not call the network');

  // 5. Network failures redact configured secrets from returned errors.
  fetchHandler = async () => {
    throw new Error(`connect failed ${APOLLO_SECRET}`);
  };
  const apolloLeak = await runApolloPeopleSearch(
    { q_organization_domains: 'example.com' },
    { signal: liveSignal },
  );
  assert.ok('error' in apolloLeak);
  assert.ok(!apolloLeak.error.includes(APOLLO_SECRET), 'Apollo error leaked secret');
  assert.ok(apolloLeak.error.includes('[redacted]'), 'Apollo error missing redaction marker');

  fetchHandler = async () => {
    throw new Error(`connect failed ${APIFY_SECRET} ${APIFY_ENCODED}`);
  };
  const apifyLeak = await runApifyActorRun(
    { actorId: 'test-org/test-actor', input: {} },
    { signal: liveSignal },
  );
  assert.ok('error' in apifyLeak);
  assert.ok(!apifyLeak.error.includes(APIFY_SECRET), 'Apify error leaked raw secret');
  assert.ok(!apifyLeak.error.includes(APIFY_ENCODED), 'Apify error leaked encoded secret');
  assert.ok(apifyLeak.error.includes('[redacted]'), 'Apify error missing redaction marker');

  // 6. Non-pre-aborted requests still enforce the per-call timeout.
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const requestedTimeouts: number[] = [];
  (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = (
    ms: number,
  ) => {
    requestedTimeouts.push(ms);
    const controller = new AbortController();
    // Keep the timer ref'd so the repro's mocked fetch cannot exit early.
    setTimeout(
      () =>
        controller.abort(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
        ),
      30,
    );
    return controller.signal;
  };
  fetchHandler = async (_url, init) => {
    const signal = init?.signal;
    assert.ok(signal, 'fetch must receive a combined timeout signal');
    assert.equal(signal.aborted, false, 'request signal must not be pre-aborted');
    return await new Promise<Response>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  };
  try {
    const apolloStarted = Date.now();
    const apolloTimeout = await runApolloPeopleSearch(
      { q_organization_domains: 'example.com' },
      { signal: new AbortController().signal },
    );
    assert.ok('error' in apolloTimeout);
    assert.ok(Date.now() - apolloStarted < 1_000, 'Apollo timeout did not settle promptly');

    const apifyStarted = Date.now();
    const apifyTimeout = await runApifyActorRun(
      { actorId: 'test-org/test-actor', input: {} },
      { signal: new AbortController().signal },
    );
    assert.ok('error' in apifyTimeout);
    assert.ok(Date.now() - apifyStarted < 1_000, 'Apify timeout did not settle promptly');
    assert.ok(!apifyTimeout.error.includes(APIFY_SECRET), 'timeout error leaked Apify secret');
    assert.deepEqual(requestedTimeouts, [30_000, 120_000]);
  } finally {
    (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout =
      originalTimeout;
  }

  console.log('PASS: Apollo/Apify gating, allowlist, caps, redaction, and timeouts verified');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });
