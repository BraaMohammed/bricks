import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { POST as fetchPagePost } from '../app/api/fetch-page/route';
import {
  LONG_DESCRIPTION_MARKER,
  expectJsonCors,
  htmlResponse,
  longArticleHtml,
  mockGlobalFetch,
  postRequest,
} from './jobs-job-route-helpers';

async function postFetchPage(body: unknown): Promise<{ response: Response; json: Record<string, unknown> }> {
  const response = await fetchPagePost(postRequest('http://localhost:3000/api/fetch-page', body));
  return { response, json: (await response.json()) as Record<string, unknown> };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('POST /api/fetch-page URL safety', () => {
  it('rejects missing, invalid, credential-bearing, and private initial URLs without fetching', async () => {
    const fetchMock = mockGlobalFetch(() => {
      throw new Error('global fetch must not be called for rejected URLs');
    });
    try {
      const cases: Array<{ body: unknown; pattern: RegExp }> = [
        { body: {}, pattern: /Missing required field: url/ },
        { body: { url: 'not-a-url' }, pattern: /valid/i },
        { body: { url: 'ftp://93.184.216.34/job' }, pattern: /http/i },
        { body: { url: 'https://user:pass@93.184.216.34/job' }, pattern: /credentials/i },
        { body: { url: 'http://localhost:3000/job' }, pattern: /public/i },
        { body: { url: 'http://127.0.0.1/job' }, pattern: /publicly routable/i },
        { body: { url: 'http://10.0.0.5/job' }, pattern: /publicly routable/i },
        { body: { url: 'http://192.168.1.10/job' }, pattern: /publicly routable/i },
        { body: { url: 'http://169.254.169.254/latest/meta-data' }, pattern: /publicly routable/i },
        { body: { url: 'http://[::1]/job' }, pattern: /publicly routable/i },
        { body: { url: 'http://[fd12:3456::1]/job' }, pattern: /publicly routable/i },
      ];
      for (const { body, pattern } of cases) {
        const { response, json } = await postFetchPage(body);
        assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
        expectJsonCors(response);
        assert.equal(json.provider, 'none');
        assert.equal(json.content, '');
        assert.equal(json.title, '');
        assert.match(String(json.error ?? ''), pattern);
      }
      assert.equal(fetchMock.requests.length, 0);
    } finally {
      fetchMock.restore();
    }
  });

  it('follows public redirects through manual revalidation', async () => {
    const startUrl = 'https://93.184.216.34/old';
    const finalUrl = 'https://93.184.216.34/new';
    const html = `<html><body><article><h1>Redirected Role</h1><p>${'A'.repeat(200)}</p></article></body></html>`;
    const fetchMock = mockGlobalFetch((request) => {
      if (request.url === startUrl) {
        return new Response(null, { status: 301, headers: { Location: '/new' } });
      }
      if (request.url === finalUrl) return htmlResponse(html);
      throw new Error(`unexpected fetch to ${request.url}`);
    });
    try {
      const { response, json } = await postFetchPage({ url: startUrl });
      assert.equal(response.status, 200);
      assert.equal(json.provider, 'fetch');
      assert.ok(String(json.content).includes('A'.repeat(200)));
      assert.deepEqual(
        fetchMock.requests.map((request) => request.url),
        [startUrl, finalUrl],
      );
    } finally {
      fetchMock.restore();
    }
  });

  it('blocks public URLs that redirect to loopback or cloud metadata targets', async () => {
    const startUrl = 'https://93.184.216.34/start';
    for (const target of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data']) {
      const fetchMock = mockGlobalFetch((request) => {
        if (request.url === startUrl) {
          return new Response(null, { status: 302, headers: { Location: target } });
        }
        throw new Error(`unexpected fetch to ${request.url}`);
      });
      try {
        const { response, json } = await postFetchPage({ url: startUrl });
        assert.equal(response.status, 400);
        expectJsonCors(response);
        assert.equal(json.provider, 'none');
        assert.equal(json.content, '');
        assert.match(String(json.error ?? ''), /Redirect target blocked/i);
        assert.deepEqual(
          fetchMock.requests.map((request) => request.url),
          [startUrl],
        );
        assert.equal(fetchMock.requests[0].method, 'GET');
      } finally {
        fetchMock.restore();
      }
    }
  });
});

describe('POST /api/fetch-page content length option', () => {
  it('validates maxContentLength values before fetching', async () => {
    const fetchMock = mockGlobalFetch(() => {
      throw new Error('global fetch must not be called for invalid maxContentLength');
    });
    try {
      for (const invalid of [0, -1, 1.5, '9000', null, true, 100_000_000]) {
        const { response, json } = await postFetchPage({
          url: 'https://93.184.216.34/job',
          maxContentLength: invalid,
        });
        assert.equal(response.status, 400, `expected 400 for maxContentLength=${String(invalid)}`);
        expectJsonCors(response);
        assert.equal(json.provider, 'none');
        assert.match(String(json.error ?? ''), /maxContentLength/i);
      }
      assert.equal(fetchMock.requests.length, 0);
    } finally {
      fetchMock.restore();
    }
  });

  it('returns untruncated content above 8,000 chars when maxContentLength is raised', async () => {
    const startUrl = 'https://93.184.216.34/jobs/long';
    const fetchMock = mockGlobalFetch((request) => {
      if (request.url === startUrl) return htmlResponse(longArticleHtml());
      throw new Error(`unexpected fetch to ${request.url}`);
    });
    try {
      const full = await postFetchPage({ url: startUrl, maxContentLength: 50_000 });
      assert.equal(full.response.status, 200);
      assert.equal(full.json.provider, 'fetch');
      assert.equal(full.json.error, null);
      const fullContent = String(full.json.content);
      assert.ok(fullContent.length > 8000, `expected >8000 chars, got ${fullContent.length}`);
      assert.ok(fullContent.includes(LONG_DESCRIPTION_MARKER));

      const capped = await postFetchPage({ url: startUrl });
      assert.equal(capped.response.status, 200);
      assert.equal(capped.json.provider, 'fetch');
      const cappedContent = String(capped.json.content);
      assert.equal(cappedContent.length, 8000);
      assert.equal(cappedContent, fullContent.slice(0, 8000));
      assert.equal(cappedContent.includes(LONG_DESCRIPTION_MARKER), false);
    } finally {
      fetchMock.restore();
    }
  });

  it('threads maxContentLength through paid provider fallback responses', async () => {
    const startUrl = 'https://93.184.216.34/jobs/spa';
    const longMarkdown = `# Firecrawl Role\n\n${'F'.repeat(9000)}\n${LONG_DESCRIPTION_MARKER}`;
    const fetchMock = mockGlobalFetch((request) => {
      if (request.url === startUrl) {
        return htmlResponse('<html><body><div id="app"></div></body></html>');
      }
      if (request.url === 'https://api.firecrawl.dev/v1/scrape') {
        return jsonResponse({
          success: true,
          data: { markdown: longMarkdown, metadata: { title: 'Firecrawl Role' } },
        });
      }
      throw new Error(`unexpected fetch to ${request.url}`);
    });
    const previousKey = process.env.FIRECRAWL_KEY;
    process.env.FIRECRAWL_KEY = 'test-firecrawl-key';
    try {
      const full = await postFetchPage({ url: startUrl, maxContentLength: 50_000 });
      assert.equal(full.response.status, 200);
      assert.equal(full.json.provider, 'firecrawl');
      assert.equal(full.json.content, longMarkdown);

      const capped = await postFetchPage({ url: startUrl });
      assert.equal(capped.response.status, 200);
      assert.equal(capped.json.provider, 'firecrawl');
      assert.equal(capped.json.content, longMarkdown.slice(0, 8000));
    } finally {
      if (previousKey === undefined) delete process.env.FIRECRAWL_KEY;
      else process.env.FIRECRAWL_KEY = previousKey;
      fetchMock.restore();
    }
  });
});
