import assert from 'node:assert/strict';

process.env.APOLLO_API_KEY = 'test-apollo-key';
process.env.APIFY_API_TOKEN = 'test-apify-token';
process.env.APIFY_ACTORS = 'test-org/test-actor';

const fetchedUrls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown) => {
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

const toolNames = toolDefinitions(sampleOutputSchema).map(
  (definition) => definition.function.name,
);
assert(
  toolNames.includes('apollo_people_search'),
  `apollo_people_search missing from toolDefinitions: ${toolNames.join(', ')}`,
);
assert(
  toolNames.includes('apify_actor_run'),
  `apify_actor_run missing from toolDefinitions: ${toolNames.join(', ')}`,
);

const options = {
  signal: new AbortController().signal,
  tryClaimExternalToolCall: () => true,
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

globalThis.fetch = realFetch;
console.log('repro-search-sub-agent-tools: all assertions passed');
