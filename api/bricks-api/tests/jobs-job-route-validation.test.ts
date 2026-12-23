import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createJobPostingHandler } from '../lib/jobs/job';
import { json, postJson, postRaw } from './provider-test-helpers';
import { NOW, expectJsonCors, publicDns } from './jobs-job-route-helpers';

describe('POST /api/jobs/job validation', () => {
  it('returns 400 for malformed or unsafe URLs without fetching', async () => {
    let fetchCalls = 0;
    const handler = createJobPostingHandler({
      env: {},
      now: NOW,
      dnsLookup: publicDns,
      fetchFn: (async () => {
        fetchCalls += 1;
        return json({});
      }) as unknown as typeof fetch,
    });

    const cases: unknown[] = [
      [],
      'not-an-object',
      null,
      {},
      { url: 123 },
      { url: '   ' },
      { url: 'not-a-url' },
      { url: 'ftp://example.com/job' },
      { url: 'file:///etc/passwd' },
      { url: 'javascript:alert(1)' },
      { url: 'https://user:pass@example.com/job' },
      { url: 'http://localhost:3000/job' },
      { url: 'http://127.0.0.1/job' },
      { url: 'http://10.0.0.5/job' },
      { url: 'http://172.16.0.1/job' },
      { url: 'http://192.168.1.10/job' },
      { url: 'http://169.254.169.254/latest/meta-data' },
      { url: 'http://100.64.0.1/job' },
      { url: 'http://0.0.0.0/job' },
      { url: 'http://[::1]/job' },
      { url: 'http://[fe80::1]/job' },
      { url: 'http://[fd12:3456::1]/job' },
      { url: 'http://printer.local/job' },
      { url: 'http://service.internal/job' },
    ];

    for (const body of cases) {
      const { response, json: payload } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof payload.error, 'string');
      assert.ok((payload.error ?? '').length > 0);
      expectJsonCors(response);
    }

    const raw = await postRaw<{ error?: string }>(handler, '{not json');
    assert.equal(raw.response.status, 400);
    assert.equal(typeof raw.json.error, 'string');
    assert.equal(fetchCalls, 0);
  });

  it('never fetches when DNS rebinds to a private address after initial validation', async () => {
    let lookups = 0;
    const dnsLookup = async () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };
    let fetchCalls = 0;
    const handler = createJobPostingHandler({
      env: {},
      now: NOW,
      dnsLookup,
      fetchFn: (async () => {
        fetchCalls += 1;
        return json({});
      }) as unknown as typeof fetch,
    });
    const result = await postJson<{ error?: string }>(handler, {
      url: 'https://rebind.example.com/job/1',
    });
    assert.equal(result.response.status, 200);
    assert.equal(result.json.error !== undefined, true);
    assert.match(result.json.error ?? '', /non-public/i);
    assert.equal(fetchCalls, 0);
    assert.equal(lookups, 2);
  });

  it('returns 400 when DNS resolves to a private address or resolution fails', async () => {
    let fetchCalls = 0;
    const fetchFn = (async () => {
      fetchCalls += 1;
      return json({});
    }) as unknown as typeof fetch;

    const privateHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => [{ address: '10.0.0.5', family: 4 }],
    });
    const privateResult = await postJson<{ error?: string }>(privateHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(privateResult.response.status, 400);
    assert.match(privateResult.json.error ?? '', /non-public/i);

    const mixedHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '192.168.0.5', family: 4 },
      ],
    });
    const mixedResult = await postJson<{ error?: string }>(mixedHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(mixedResult.response.status, 400);
    assert.match(mixedResult.json.error ?? '', /non-public/i);

    const failedDnsHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    const failedResult = await postJson<{ error?: string }>(failedDnsHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(failedResult.response.status, 400);
    assert.match(failedResult.json.error ?? '', /could not be resolved/i);
    assert.equal(fetchCalls, 0);
  });
});
