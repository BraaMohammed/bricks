import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { JobPostingResponse } from '../lib/jobs/types';
import { json, postJson, recorded, type RecordedRequest } from './provider-test-helpers';
import {
  LONG_DESCRIPTION_MARKER,
  NOW,
  expectJsonCors,
  htmlResponse,
  longArticleHtml,
  makeHandler,
  mockGlobalFetch,
  postRequest,
  routedFetch,
} from './jobs-job-route-helpers';
import * as jobRoute from '../app/api/jobs/job/route';
import * as fetchPageRoute from '../app/api/fetch-page/route';

describe('POST /api/jobs/job scraper fallback and redirects', () => {
  it('falls back to the public scraper when the page has no JSON-LD', async () => {
    const inputUrl = 'https://careers.example.com/jobs/88';
    const longMarkdown = `# Scraped Role\n\n${'M'.repeat(9000)}\nend`;
    let scraperBody: unknown = null;
    let scraperMethod = '';
    let scraperOrigin = '';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return htmlResponse('<html><body><div id="app"></div></body></html>');
      }
      if (request.url === 'http://self.test/api/fetch-page') {
        scraperOrigin = request.headers.origin;
        scraperMethod = request.method;
        scraperBody = request.body;
        return json({
          url: inputUrl,
          content: longMarkdown,
          title: 'Scraped Role',
          provider: 'firecrawl',
          error: null,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { selfBaseUrl: 'http://self.test/' });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.deepEqual(
      requests.map((request) => request.url),
      [inputUrl, 'http://self.test/api/fetch-page'],
    );
    assert.equal(scraperMethod, 'POST');
    // The origin allowlist refuses self-calls that do not identify themselves.
    assert.equal(scraperOrigin, 'http://127.0.0.1:3000');
    const scraperBodyRecord = scraperBody as Record<string, unknown>;
    assert.equal(scraperBodyRecord.url, inputUrl);
    assert.equal(typeof scraperBodyRecord.maxContentLength, 'number');
    const requestedMaxContentLength = scraperBodyRecord.maxContentLength as number;
    assert.ok(Number.isInteger(requestedMaxContentLength));
    assert.ok(requestedMaxContentLength > 8000);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'scraper');
    assert.equal(
      body.error,
      'Page fetched via public scraper; structured job metadata could not be verified',
    );
    const job = body.job!;
    assert.equal(job.source, 'scraper');
    assert.equal(job.source_id, inputUrl);
    assert.equal(job.company, 'careers.example.com');
    assert.equal(job.title, 'Scraped Role');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, inputUrl);
    assert.equal(job.location_raw, null);
    assert.equal(job.workplace_type, null);
    assert.equal(job.employment_type, null);
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_max, null);
    assert.equal(job.salary_currency, null);
    assert.equal(job.salary_period, null);
    assert.equal(job.published_at, null);
    assert.equal(job.description_html, longMarkdown);
    assert.equal(job.fetched_at, NOW.toISOString());
  });

  it('falls back to the scraper after a plain fetch network failure', async () => {
    const inputUrl = 'https://careers.example.com/jobs/network';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) throw new Error('fetch ECONNREFUSED');
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({
          url: inputUrl,
          content: 'Scraped after network failure',
          title: '',
          provider: 'fetch',
          error: null,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'scraper');
    assert.equal(body.job?.title, 'careers.example.com');
    assert.equal(body.job?.description_html, 'Scraped after network failure');
  });

  it('falls back to the scraper for non-HTML or oversized pages', async () => {
    const inputUrl = 'https://careers.example.com/jobs/data';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response('{"hello":"world"}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({ url: inputUrl, content: 'Scraped data page', title: 'Data Role', error: null });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(body.method, 'scraper');
    assert.equal(body.job?.title, 'Data Role');

    const { fetchFn: oversizedFetch, requests: oversizedRequests } = routedFetch(
      (request) => {
        if (request.url === inputUrl) return htmlResponse(`<html>${'a'.repeat(200)}</html>`);
        if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
          return json({ url: inputUrl, content: 'Scraped small', title: 'Small', error: null });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    );
    const oversizedHandler = makeHandler(oversizedFetch, { maxPageBytes: 50 });
    const oversizedResult = await postJson<JobPostingResponse>(oversizedHandler, {
      url: inputUrl,
    });
    assert.equal(oversizedResult.response.status, 200);
    assert.equal(oversizedRequests.length, 2);
    assert.equal(oversizedResult.json.method, 'scraper');
  });

  it('returns unknown/none with redacted error when the scraper fails', async () => {
    const inputUrl = 'https://careers.example.com/jobs/secret';
    const secret = 'super-secret-value-abc';
    const encoded = encodeURIComponent(secret);
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) {
        throw new Error(
          `fetch rejected key ${secret} (${encoded}) Authorization: Bearer bearer-secret`,
        );
      }
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({
          url: inputUrl,
          content: '',
          title: '',
          provider: 'none',
          error: `upstream failed token ${secret} Authorization: Bearer bearer-secret`,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { env: { EXA_API_KEY: secret } });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    const error = body.error ?? '';
    assert.match(error, /\[redacted\]/);
    assert.equal(error.includes(secret), false);
    assert.equal(error.includes(encoded), false);
    assert.equal(error.includes('bearer-secret'), false);
    assert.ok(error.length <= 300, `error too long: ${error.length}`);
  });

  it('returns unknown/none with a bounded error when the scraper request throws', async () => {
    const inputUrl = 'https://careers.example.com/jobs/scraper-throw';
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse('<html><body>No JSON-LD</body></html>');
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        throw new Error('scraper connection refused');
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    assert.match(body.error ?? '', /Scraper request failed/);
  });

  it('blocks redirects to private targets without following or scraping', async () => {
    const inputUrl = 'https://careers.example.com/go';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'http://127.0.0.1/admin' },
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    assert.match(body.error ?? '', /Redirect target blocked/i);
  });

  it('follows public redirects and keeps the input URL as canonical job URL', async () => {
    const inputUrl = 'https://careers.example.com/old';
    const newUrl = 'https://careers.example.com/new';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Redirected Role',
      description: '<p>Redirected description</p>',
    })}</script>`;
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response(null, { status: 301, headers: { Location: '/new' } });
      }
      if (request.url === newUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      requests.map((request) => request.url),
      [inputUrl, newUrl],
    );
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.job?.title, 'Redirected Role');
    assert.equal(body.job?.url, inputUrl);
    assert.equal(body.job?.apply_url, inputUrl);
  });

  it('blocks redirect loops after the configured limit', async () => {
    const inputUrl = 'https://careers.example.com/loop-0';
    const { fetchFn, requests } = routedFetch((request) => {
      const match = /\/loop-(\d+)$/.exec(request.url);
      if (match) {
        const next = Number(match[1]) + 1;
        return new Response(null, {
          status: 302,
          headers: { Location: `https://careers.example.com/loop-${next}` },
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { maxRedirects: 3 });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 4);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.match(body.error ?? '', /Too many redirects/i);
  });

  it('is wired into a thin Next route module with CORS', async () => {
    assert.equal(jobRoute.runtime, 'nodejs');
    assert.equal(typeof jobRoute.POST, 'function');
    assert.equal(typeof jobRoute.OPTIONS, 'function');
    const options = await jobRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    const allowedHeaders = options.headers.get('Access-Control-Allow-Headers') ?? '';
    assert.match(allowedHeaders, /Content-Type/);
    assert.match(allowedHeaders, /Authorization/);
  });

  it('preserves full scraper descriptions above 8,000 chars through the real fetch-page route', async () => {
    const inputUrl = 'https://93.184.216.34/jobs/long-description';
    const scraperBody: Record<string, unknown> = {};
    const globalFetchMock = mockGlobalFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(longArticleHtml());
      throw new Error(`unexpected global fetch to ${request.url}`);
    });
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = recorded(input, init);
      if (request.url === inputUrl) {
        return htmlResponse('<html><body><div id="app"></div></body></html>');
      }
      if (request.url === 'http://self.test/api/fetch-page') {
        Object.assign(scraperBody, request.body as Record<string, unknown>);
        return fetchPageRoute.POST(postRequest('http://localhost:3000/api/fetch-page', request.body));
      }
      throw new Error(`unexpected url ${request.url}`);
    }) as unknown as typeof fetch;
    try {
      const handler = makeHandler(fetchFn, { selfBaseUrl: 'http://self.test' });
      const { response, json: body } = await postJson<JobPostingResponse>(handler, {
        url: inputUrl,
      });
      assert.equal(response.status, 200);
      assert.equal(body.method, 'scraper');
      const description = body.job?.description_html ?? '';
      assert.ok(description.length > 8000, `expected >8000 chars, got ${description.length}`);
      assert.ok(description.includes(LONG_DESCRIPTION_MARKER));
      assert.equal(scraperBody.url, inputUrl);
      assert.equal(typeof scraperBody.maxContentLength, 'number');
      assert.ok((scraperBody.maxContentLength as number) > 8000);
      assert.deepEqual(
        globalFetchMock.requests.map((request) => request.url),
        [inputUrl],
      );
    } finally {
      globalFetchMock.restore();
    }
  });

  it('cannot reach a private redirect target through the real fetch-page scraper fallback', async () => {
    const inputUrl = 'https://93.184.216.34/jobs/redirect-private';
    const privateTarget = 'http://169.254.169.254/latest/meta-data';
    const globalFetchMock = mockGlobalFetch((request) => {
      if (request.url === inputUrl) {
        return new Response(null, { status: 302, headers: { Location: privateTarget } });
      }
      throw new Error(`unexpected global fetch to ${request.url}`);
    });
    const jobRequests: RecordedRequest[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = recorded(input, init);
      jobRequests.push(request);
      if (request.url === inputUrl) {
        return htmlResponse('<html><body><div id="app"></div></body></html>');
      }
      if (request.url === 'http://self.test/api/fetch-page') {
        return fetchPageRoute.POST(postRequest('http://localhost:3000/api/fetch-page', request.body));
      }
      throw new Error(`unexpected url ${request.url}`);
    }) as unknown as typeof fetch;
    try {
      const handler = makeHandler(fetchFn, { selfBaseUrl: 'http://self.test' });
      const { response, json: body } = await postJson<JobPostingResponse>(handler, {
        url: inputUrl,
      });
      assert.equal(response.status, 200);
      assert.equal(body.status, 'unknown');
      assert.equal(body.method, 'none');
      assert.equal(body.job, null);
      assert.match(body.error ?? '', /Redirect target blocked/i);
      assert.deepEqual(
        globalFetchMock.requests.map((request) => request.url),
        [inputUrl],
      );
      assert.equal(
        jobRequests.some((request) => request.url.includes('169.254.169.254')),
        false,
      );
    } finally {
      globalFetchMock.restore();
    }
  });
});
