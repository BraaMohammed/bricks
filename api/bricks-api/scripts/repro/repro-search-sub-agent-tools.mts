import assert from 'node:assert/strict';

process.env.APOLLO_API_KEY = 'test-apollo-key';
process.env.APIFY_API_TOKEN = 'test-apify-token';
process.env.APIFY_ACTORS = 'test-org/test-actor';

const fetchedUrls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  fetchedUrls.push(url);
  const body = url.includes('api.apollo.io')
    ? { people: [{ name: 'Ada Lovelace' }] }
    : [{ id: 'item-1' }];
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof globalThis.fetch;

const { toolDefinitions, executeExternalToolCall } = await import(
  '../../lib/deep-research/search-sub-agent'
);

const sampleOutputSchema = {
  fields: [{ name: 'name', description: 'Person name' }],
  identityColumns: ['name'],
  sampleRows: [],
};

const namesFor = (sourceName?: string) =>
  toolDefinitions(sampleOutputSchema, sourceName).map(
    (definition) => definition.function.name,
  );

const webTools = namesFor('web-search');
assert.ok(webTools.includes('web_search') && webTools.includes('read_page'));
assert.ok(
  !webTools.includes('apollo_people_search') && !webTools.includes('apify_actor_run'),
  `web-search source must not expose Apollo/Apify tools: ${webTools.join(', ')}`,
);

const apolloTools = namesFor('apollo-api');
assert.ok(
  apolloTools.includes('apollo_people_search'),
  `apollo-api source should expose apollo_people_search: ${apolloTools.join(', ')}`,
);
assert.ok(
  !apolloTools.includes('apify_actor_run'),
  `apollo-api source must not expose apify_actor_run: ${apolloTools.join(', ')}`,
);

const apifyTools = namesFor('apify');
assert.ok(
  apifyTools.includes('apify_actor_run'),
  `apify source should expose apify_actor_run: ${apifyTools.join(', ')}`,
);
assert.ok(
  !apifyTools.includes('apollo_people_search'),
  `apify source must not expose apollo_people_search: ${apifyTools.join(', ')}`,
);

const savedApolloKey = process.env.APOLLO_API_KEY;
delete process.env.APOLLO_API_KEY;
assert.ok(
  !namesFor('apollo-api').includes('apollo_people_search'),
  'apollo tool must not be exposed when APOLLO_API_KEY is missing',
);
process.env.APOLLO_API_KEY = savedApolloKey;

const options = {
  signal: new AbortController().signal,
  tryClaimExternalToolCall: () => true,
  allowedTools: ['apollo_people_search', 'apify_actor_run'],
};

const apolloResult = await executeExternalToolCall(
  'apollo_people_search',
  { q_organization_domains: 'example.com' },
  options,
);
assert.deepStrictEqual(
  apolloResult,
  { people: [{ name: 'Ada Lovelace' }] },
  `apollo_people_search should return real tool output, got ${JSON.stringify(apolloResult)}`,
);
assert(
  fetchedUrls.some((url) => url.includes('api.apollo.io')),
  'apollo_people_search did not call the Apollo API',
);

const apifyResult = await executeExternalToolCall(
  'apify_actor_run',
  { actorId: 'test-org/test-actor', input: { query: 'x' } },
  options,
);
assert.deepStrictEqual(apifyResult, { items: [{ id: 'item-1' }] });
assert(
  fetchedUrls.some(
    (url) =>
      url.includes('test-org/test-actor/run-sync-get-dataset-items') &&
      url.includes('token=test-apify-token'),
  ),
  'apify_actor_run did not call the Apify API',
);

const disallowedFetchesBefore = fetchedUrls.length;
const disallowed = await executeExternalToolCall(
  'apollo_people_search',
  { q_organization_domains: 'example.com' },
  { ...options, allowedTools: ['web_search'] },
);
assert.ok(
  disallowed && typeof disallowed === 'object' && 'error' in disallowed,
  'executeExternalToolCall must reject tools not exposed for the source',
);
assert.equal(
  fetchedUrls.length,
  disallowedFetchesBefore,
  'disallowed tool must not call the network',
);

let malformedClaimedSlots = 0;
const malformed = await executeExternalToolCall(
  'apollo_people_search',
  { person_titles: 'not-an-array' },
  {
    ...options,
    tryClaimExternalToolCall: () => {
      malformedClaimedSlots += 1;
      return true;
    },
  },
);
assert.ok(
  malformed && typeof malformed === 'object' && 'error' in malformed,
  'malformed Apollo input must return a Zod validation tool error',
);
assert.equal(
  malformedClaimedSlots,
  0,
  'malformed Apollo input must be rejected before claiming a tool-call cap slot',
);
assert.equal(
  fetchedUrls.length,
  disallowedFetchesBefore,
  'malformed input must not call the network',
);

const malformedApify = await executeExternalToolCall(
  'apify_actor_run',
  { actorId: 123 },
  {
    ...options,
    tryClaimExternalToolCall: () => {
      malformedClaimedSlots += 1;
      return true;
    },
  },
);
assert.ok(
  malformedApify && typeof malformedApify === 'object' && 'error' in malformedApify,
  'malformed Apify input must return a Zod validation tool error',
);
assert.equal(
  malformedClaimedSlots,
  0,
  'malformed Apify input must be rejected before claiming a tool-call cap slot',
);

const abortedController = new AbortController();
abortedController.abort(new Error('client stopped'));
globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    signal?.addEventListener(
      'abort',
      () => reject(signal.reason ?? new Error('aborted')),
      { once: true },
    );
  });
}) as typeof fetch;
const abortStarted = Date.now();
const aborted = await Promise.race([
  executeExternalToolCall(
    'apollo_people_search',
    { q_organization_domains: 'example.com' },
    { ...options, signal: abortedController.signal },
  ),
  new Promise<never>((_resolve, reject) => {
    setTimeout(() => reject(new Error('tool call ignored abort signal')), 500);
  }),
]);
assert.ok(
  aborted && typeof aborted === 'object' && 'error' in aborted,
  'aborted tool call must resolve to a tool error rather than hang',
);
assert.ok(Date.now() - abortStarted < 500);

globalThis.fetch = realFetch;
console.log('repro-search-sub-agent-tools: all assertions passed');
