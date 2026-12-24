import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createDiscoverJobsHandler } from '../lib/jobs/discover-handler';
import { parseLocation } from '../lib/jobs/location';
import type { DiscoverJobsResponse } from '../lib/jobs/types';
import { json, postJson, type RecordedRequest } from './provider-test-helpers';
import { NOW, routedFetch, type FetchHandler } from './jobs-source-test-helpers';

const freshUnix = Date.parse('2026-12-20T12:00:00.000Z') / 1000;
const KEYS = { APIFY_API_KEY: 'apify-token', EXA_API_KEY: 'exa-key' };

async function discover(
  body: Record<string, unknown>,
  handlerFn: FetchHandler = () => json({ jobs: [] }),
) {
  const { fetchFn, requests } = routedFetch(handlerFn);
  const handler = createDiscoverJobsHandler({ env: KEYS, now: NOW, fetchFn });
  const { response, json: result } = await postJson<DiscoverJobsResponse>(handler, body);
  assert.equal(response.status, 200);
  return { result, requests };
}

/** The query-string parameters that decide what and where a keyword source searches. */
function searched(request: RecordedRequest): Record<string, string> {
  const params = new URL(request.url).searchParams;
  return Object.fromEntries(
    ['q', 'query', 'country', 'worldwide', 'location']
      .filter((name) => params.has(name))
      .map((name) => [name, params.get(name) as string]),
  );
}

const sentBody = (request: RecordedRequest): Record<string, unknown> =>
  request.body as Record<string, unknown>;

describe('discover follows the locations the client asks for', () => {
  it('uses the Himalayas filter for countries and search words for regions', async () => {
    const { result, requests } = await discover({
      query: 'react',
      sources: ['himalayas'],
      locations: ['Germany', 'eg', 'EMEA', 'worldwide'],
    });

    assert.deepEqual(requests.map(searched), [
      { q: 'react', country: 'DE' },
      { q: 'react', country: 'EG' },
      { q: 'react EMEA' },
      { q: 'react', worldwide: 'true' },
    ]);
    assert.deepEqual(result.sources[0].locations, [
      { requested: 'Germany', how: 'filter', sent: 'DE' },
      { requested: 'eg', how: 'filter', sent: 'EG' },
      { requested: 'EMEA', how: 'keyword' },
      { requested: 'worldwide', how: 'filter', sent: 'worldwide' },
    ]);
  });

  it('adds no location of its own when the client sends none', async () => {
    const { result, requests } = await discover({ query: 'react', sources: ['himalayas'], remote: true });

    assert.deepEqual(requests.map(searched), [{ q: 'react' }]);
    assert.equal(result.sources[0].locations, undefined);
  });

  it('gives Workable countries and cities as its filter and regions as search words', async () => {
    const { requests } = await discover({
      query: 'react',
      sources: ['workable'],
      locations: ['eg', 'Berlin', 'MENA'],
    });

    assert.deepEqual(requests.map(searched), [
      { query: 'react', location: 'Egypt' },
      { query: 'react', location: 'Berlin' },
      { query: 'react MENA' },
    ]);
  });

  it('runs Indeed once per requested country and reports what it could not use', async () => {
    const { result, requests } = await discover(
      { query: 'react', sources: ['indeed'], locations: ['Germany', 'UK', 'EMEA'] },
      () => json([]),
    );

    assert.deepEqual(requests.map((request) => sentBody(request).country), ['de', 'uk']);
    assert.deepEqual(result.sources[0].locations, [
      { requested: 'Germany', how: 'filter', sent: 'de' },
      { requested: 'UK', how: 'filter', sent: 'uk' },
      { requested: 'EMEA', how: 'ignored' },
    ]);
  });

  it('skips a source that cannot use any requested location instead of searching elsewhere', async () => {
    const { result, requests } = await discover({
      query: 'react',
      sources: ['indeed'],
      locations: ['EMEA'],
    });

    assert.equal(requests.length, 0);
    assert.equal(result.sources[0].status, 'skipped');
    assert.match(result.sources[0].error ?? '', /EMEA/);
  });

  it('reports the country Indeed had to assume when none was requested', async () => {
    const { result, requests } = await discover({ query: 'react', sources: ['indeed'] }, () => json([]));

    assert.equal(sentBody(requests[0]).country, 'us');
    assert.deepEqual(result.sources[0].locations, [{ how: 'default', sent: 'us' }]);
  });

  it('passes every location to LinkedIn, Wellfound and YC as given', async () => {
    const { requests } = await discover(
      { query: 'react', sources: ['linkedin', 'wellfound', 'yc'], locations: ['Germany', 'EMEA'] },
      () => json([]),
    );
    const bodies = (actor: string) =>
      requests.filter((request) => request.url.includes(actor)).map(sentBody);

    assert.deepEqual(bodies('linkedin').map((body) => body.location), ['Germany', 'EMEA']);
    assert.deepEqual(bodies('wellfound').map((body) => body.locations), [['Germany', 'EMEA']]);
    assert.deepEqual(bodies('workatastartup').map((body) => body.locations), [['Germany', 'EMEA']]);
  });

  it('adds the location words to ATS searches', async () => {
    const { requests } = await discover(
      { query: 'react', sources: ['ats'], locations: ['EMEA'], remote: true },
      () => json({ results: [] }),
    );

    assert.equal(sentBody(requests[0]).query, 'react EMEA remote');
  });

  it('never requires a job to mention the requested location', async () => {
    const { result } = await discover(
      { query: 'react', sources: ['himalayas'], locations: ['EMEA'] },
      () =>
        json({
          jobs: [{ guid: 'https://jobs.example/1', companyName: 'Acme', title: 'React', pubDate: freshUnix }],
        }),
    );

    assert.equal(result.count, 1);
  });

  it('covers every role and location early, within the client limit', async () => {
    const { requests, result } = await discover({
      query: 'alpha OR beta OR gamma',
      sources: ['himalayas'],
      locations: ['EG', 'DE'],
      maxQueries: 4,
    });

    assert.deepEqual(requests.map(searched), [
      { q: 'alpha', country: 'EG' },
      { q: 'beta', country: 'EG' },
      { q: 'alpha', country: 'DE' },
      { q: 'gamma', country: 'EG' },
    ]);
    assert.deepEqual(result.sources[0].skippedQueries, ['beta [DE]', 'gamma [DE]']);
  });

  it('rejects malformed locations and maxQueries', async () => {
    const handler = createDiscoverJobsHandler({ env: KEYS, now: NOW });
    for (const extra of [
      { locations: 'EG' },
      { locations: [''] },
      { locations: [5] },
      { locations: Array.from({ length: 11 }, (_, index) => `place ${index}`) },
      { maxQueries: '4' },
    ]) {
      const { response } = await postJson(handler, { query: 'react', ...extra });
      assert.equal(response.status, 400, JSON.stringify(extra));
    }
  });
});

describe('parseLocation', () => {
  it('reads countries from codes, names and aliases, and tells regions from places', () => {
    const cases: Array<[string, string, string | undefined]> = [
      ['eg', 'country', 'EG'],
      ['United Kingdom', 'country', 'GB'],
      ['UK', 'country', 'GB'],
      ['usa', 'country', 'US'],
      ['Turkey', 'country', 'TR'],
      ['EU', 'region', undefined],
      ['Middle East', 'region', undefined],
      ['Berlin', 'place', undefined],
      ['zz', 'place', undefined],
    ];
    for (const [input, kind, countryCode] of cases) {
      const location = parseLocation(input);
      assert.deepEqual([location.kind, location.countryCode], [kind, countryCode], input);
    }
  });
});

describe('discover reads client locations safely', () => {
  it('treats inherited object keys as ordinary places', async () => {
    const { result } = await discover({
      query: 'react',
      sources: ['himalayas'],
      locations: ['constructor', '__proto__'],
    });
    assert.equal(result.sources[0].status, 'ok');
    assert.equal(parseLocation('toString').kind, 'place');
  });

  it('reads common country spellings and region names', () => {
    const countries: Array<[string, string]> = [
      ['Hong Kong', 'HK'],
      ['The Netherlands', 'NL'],
      ['Holland', 'NL'],
      ['Great Britain', 'GB'],
      ['U.S.', 'US'],
      ['U.K.', 'GB'],
      ['Bosnia and Herzegovina', 'BA'],
      ['Saint Lucia', 'LC'],
      ['Ivory Coast', 'CI'],
      ['Myanmar', 'MM'],
      ['South Africa', 'ZA'],
    ];
    for (const [input, code] of countries) {
      assert.equal(parseLocation(input).countryCode, code, input);
    }
    for (const input of ['Western Europe', 'Scandinavia', 'Southeast Asia', 'EEA', 'the EU']) {
      assert.equal(parseLocation(input).kind, 'region', input);
    }
  });

  it('holds country to the same limits as locations', async () => {
    const handler = createDiscoverJobsHandler({ env: KEYS, now: NOW });
    for (const extra of [
      { country: 'x'.repeat(101) },
      { locations: Array.from({ length: 10 }, (_, index) => `place ${index}`), country: 'Peru' },
    ]) {
      const { response } = await postJson(handler, { query: 'react', ...extra });
      assert.equal(response.status, 400, JSON.stringify(extra).slice(0, 80));
    }
  });

  it('searches a location once however it is capitalised or spaced', async () => {
    const { requests } = await discover(
      { query: 'react', sources: ['linkedin'], locations: ['New  York', 'new york'], country: 'NEW YORK' },
      () => json([]),
    );
    assert.deepEqual(requests.map((request) => sentBody(request).location), ['New York']);
  });

  it('keeps client line breaks out of status messages', async () => {
    const { result } = await discover({
      query: 'react',
      sources: ['indeed'],
      locations: ['x\n[jobs/discover] status=ok'],
    });
    assert.equal(result.sources[0].status, 'skipped');
    assert.doesNotMatch(result.sources[0].error ?? '', /\n/);
  });
});

describe('discover sends clean, distinct location values', () => {
  it('keeps a parenthetical in the client name from turning a state into a country', () => {
    for (const input of ['Georgia (US state)', 'Jordan (Minnesota)']) {
      assert.equal(parseLocation(input).kind, 'place', input);
    }
    for (const [input, code] of [['Myanmar (Burma)', 'MM'], ['Guinea-Bissau', 'GW']]) {
      assert.equal(parseLocation(input).countryCode, code, input);
    }
    assert.equal(parseLocation('Middle-East').kind, 'region');
  });

  it('treats punctuated "anywhere" as worldwide', async () => {
    const { requests } = await discover({ query: 'react', sources: ['himalayas'], locations: ['Anywhere.'] });
    assert.deepEqual(requests.map(searched), [{ q: 'react', worldwide: 'true' }]);
  });

  it('does not send the same location or word twice', async () => {
    const yc = await discover({ query: 'react', sources: ['yc'], locations: ['eg', 'Egypt'] }, () => json([]));
    assert.deepEqual(sentBody(yc.requests[0]).locations, ['Egypt']);
    const himalayas = await discover({ query: 'react AND emea', sources: ['himalayas'], locations: ['EMEA'] });
    assert.deepEqual(himalayas.requests.map(searched), [{ q: 'react emea' }]);
  });

  it('strips control characters from location names', async () => {
    const { result } = await discover({ query: 'react', sources: ['himalayas'], locations: ['a\u0007b'] });
    assert.deepEqual(result.sources[0].locations, [{ requested: 'ab', how: 'keyword' }]);
    assert.deepEqual(result.sources[0].queries, ['react ab']);
  });
});

describe('discover tidies client location names', () => {
  it('reads a country that only repeats or says remote in brackets', () => {
    for (const [input, code] of [['United States (US)', 'US'], ['United Kingdom (UK)', 'GB'], ['Egypt (remote)', 'EG']]) {
      assert.equal(parseLocation(input).countryCode, code, input);
    }
    assert.equal(parseLocation('Egypt (remote)').countryName, 'Egypt');
    assert.equal(parseLocation('Germany (Berlin)').kind, 'place');
  });

  it('leaves single spaces where control characters were removed', async () => {
    const { result } = await discover({ query: 'react', sources: ['himalayas'], locations: ['New \u0001 York'] });
    assert.equal(result.sources[0].locations?.[0].requested, 'New York');
  });

  it('does not add remote to a search that already says it', async () => {
    const { result } = await discover(
      { query: 'react AND remote', sources: ['ats'], remote: true },
      () => json({ results: [] }),
    );
    assert.deepEqual(result.sources[0].queries, ['react remote']);
  });
});
