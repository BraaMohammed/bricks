import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { JobPostingResponse } from '../lib/jobs/types';
import { findJsonLdJobPosting } from '../lib/jobs/json-ld';
import { postJson } from './provider-test-helpers';
import { NOW, expectJsonCors, htmlResponse, makeHandler, routedFetch } from './jobs-job-route-helpers';

describe('POST /api/jobs/job public page JSON-LD', () => {
  it('maps a JSON-LD JobPosting with full description and structured fields', async () => {
    const description = `<div>${'D'.repeat(9000)}</div>`;
    const html = `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      identifier: { value: 'job-77' },
      title: 'JSON-LD Engineer',
      hiringOrganization: { '@type': 'Organization', name: 'Acme Corp' },
      jobLocation: {
        '@type': 'Place',
        address: {
          '@type': 'PostalAddress',
          addressLocality: 'Boston',
          addressRegion: 'MA',
          addressCountry: 'US',
        },
      },
      jobLocationType: 'TELECOMMUTE',
      employmentType: ['FULL_TIME', 'CONTRACTOR'],
      baseSalary: {
        '@type': 'MonetaryAmount',
        currency: 'USD',
        value: {
          '@type': 'QuantitativeValue',
          minValue: 120000,
          maxValue: 160000,
          unitText: 'YEAR',
        },
      },
      datePosted: '2026-12-19T08:00:00Z',
      description,
    })}</script></head><body></body></html>`;
    const inputUrl = 'https://careers.example.com/jobs/77';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.error, null);
    assert.equal(body.ats, undefined);
    const job = body.job!;
    assert.equal(job.source, 'json-ld');
    assert.equal(job.source_id, 'job-77');
    assert.equal(job.company, 'Acme Corp');
    assert.equal(job.title, 'JSON-LD Engineer');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, inputUrl);
    assert.equal(job.location_raw, 'Boston, MA, US');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'FULL_TIME, CONTRACTOR');
    assert.equal(job.salary_min, 120000);
    assert.equal(job.salary_max, 160000);
    assert.equal(job.salary_currency, 'USD');
    assert.equal(job.salary_period, 'year');
    assert.equal(job.published_at, '2026-12-19T08:00:00.000Z');
    assert.equal(job.description_html, description);
    assert.equal(job.description_html?.length, description.length);
    assert.equal(job.fetched_at, NOW.toISOString());
  });

  it('tolerates bad JSON and @graph/array scripts and avoids free-text salary parsing', async () => {
    const html = `<script type="application/ld+json">{bad json</script>
<script type="application/ld+json">
[{"@type":"WebSite"},
 {"@graph":[
   {"@type":"Organization","name":"Acme"},
   {"@type":["JobPosting","Thing"],"title":"Graph Role",
    "hiringOrganization":"Fallback Co",
    "jobLocation":{"@type":"Place","address":{"addressLocality":"Denver","addressCountry":{"name":"USA"}}},
    "baseSalary":{"currency":"USD","value":"$120,000 - $140,000 per year"},
    "employmentType":"FULL_TIME",
    "description":"Plain description with <b>bold</b>",
    "datePosted":"2026-12-20"}
 ]}]
</script>`;
    const inputUrl = 'https://careers.example.com/jobs/graph';
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    const job = body.job!;
    assert.equal(job.title, 'Graph Role');
    assert.equal(job.company, 'Fallback Co');
    assert.equal(job.source_id, inputUrl);
    assert.equal(job.location_raw, 'Denver, USA');
    assert.equal(job.workplace_type, null);
    assert.equal(job.employment_type, 'FULL_TIME');
    assert.equal(job.description_html, 'Plain description with <b>bold</b>');
    assert.equal(job.published_at, '2026-12-20T00:00:00.000Z');
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_max, null);
    assert.equal(job.salary_currency, null);
    assert.equal(job.salary_period, null);
  });

  it('marks a JSON-LD posting with a past validThrough as closed', async () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Expired Role',
      validThrough: '2026-12-01T00:00:00Z',
      datePosted: '2026-11-01',
      description: '<p>Expired</p>',
    })}</script>`;
    const inputUrl = 'https://careers.example.com/jobs/expired';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'closed');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.error, null);
    assert.equal(body.job?.title, 'Expired Role');
    assert.equal(body.job?.source, 'json-ld');
  });

  it('returns closed for custom page 404 and 410 without scraping', async () => {
    const urls = [
      ['https://careers.example.com/missing-404', 404],
      ['https://careers.example.com/missing-410', 410],
    ] as const;
    const { fetchFn, requests } = routedFetch((request) => {
      const entry = urls.find(([url]) => url === request.url);
      if (entry) return htmlResponse('missing', entry[1]);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    for (const [url, status] of urls) {
      const { response, json: body } = await postJson<JobPostingResponse>(handler, {
        url,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(body, {
        status: 'closed',
        method: 'none',
        job: null,
        error: `Posting not found (HTTP ${status})`,
      });
    }
    assert.equal(requests.length, 2);
  });
});

describe('JSON-LD scanner hardening', () => {
  it('scans many unclosed script tags in linear time and returns null', () => {
    const hostile = '<script>'.repeat(60_000);
    const started = Date.now();
    const result = findJsonLdJobPosting(hostile);
    const elapsed = Date.now() - started;
    assert.equal(result, null);
    assert.ok(elapsed < 500, `expected linear script scan, took ${elapsed}ms`);
  });

  it('preserves JSON-LD extraction for uppercase attributes and spaced closing tags', () => {
    const html =
      '<SCRIPT TYPE="application/ld+json; charset=utf-8">' +
      JSON.stringify({ '@type': 'JobPosting', title: 'Case Role' }) +
      '</SCRIPT >';
    const posting = findJsonLdJobPosting(html);
    assert.equal(posting?.title, 'Case Role');
  });

  it('keeps string indices aligned after Unicode characters that change on lowercasing', () => {
    const html =
      '<p>İstanbul</p><script type="application/ld+json">' +
      JSON.stringify({ '@type': 'JobPosting', title: 'Unicode Role' }) +
      '</script>';
    const posting = findJsonLdJobPosting(html);
    assert.equal(posting?.title, 'Unicode Role');
  });

  it('caps the number of JSON-LD script blocks it parses', () => {
    const filler = Array.from(
      { length: 64 },
      () => '<script type="application/ld+json">{"@type":"Thing"}</script>',
    ).join('');
    const latePosting =
      '<script type="application/ld+json">{"@type":"JobPosting","title":"Too Late"}</script>';
    assert.equal(findJsonLdJobPosting(`${filler}${latePosting}`), null);
  });

  it('caps total extracted JSON-LD characters', () => {
    const oversized = JSON.stringify({
      '@type': 'JobPosting',
      title: 'Giant',
      description: 'x'.repeat(1_000_001),
    });
    const html = `<script type="application/ld+json">${oversized}</script>`;
    assert.equal(findJsonLdJobPosting(html), null);
  });
});
