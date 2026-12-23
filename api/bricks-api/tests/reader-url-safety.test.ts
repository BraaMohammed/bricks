import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { POST as readerPost } from '../app/api/reader/route';
import { isPublicPageRequest } from '../lib/public-url';
import { htmlResponse, longArticleHtml, mockGlobalFetch, postRequest } from './jobs-job-route-helpers';

const originalFlag = process.env.READER_USE_FETCH_PAGE;
beforeEach(() => {
  delete process.env.READER_USE_FETCH_PAGE;
});
afterEach(() => {
  if (originalFlag !== undefined) process.env.READER_USE_FETCH_PAGE = originalFlag;
});

const read = async (url: string) => {
  const response = await readerPost(postRequest('http://127.0.0.1:3000/api/reader', { url }));
  return { status: response.status, body: (await response.json()) as { content: string; error: string | null } };
};

describe('POST /api/reader URL safety', () => {
  it('refuses local files and private addresses without fetching', async () => {
    const mock = mockGlobalFetch(() => {
      throw new Error('must not fetch');
    });
    try {
      for (const url of [
        'file:///C:/secrets/.env.local',
        'data:text/html,hi',
        'http://localhost:3000/api',
        'http://127.0.0.1/admin',
        'http://192.168.1.10/',
        'http://169.254.169.254/latest/meta-data',
        'http://[::1]/',
      ]) {
        const { status, body } = await read(url);
        assert.equal(status, 400, url);
        assert.equal(body.content, '', url);
      }
      assert.equal(mock.requests.length, 0);
    } finally {
      mock.restore();
    }
  });

  it('still reads a public page', async () => {
    const mock = mockGlobalFetch(() => htmlResponse(longArticleHtml()));
    try {
      const { status, body } = await read('https://93.184.216.34/job');
      assert.equal(status, 200);
      assert.equal(body.error, null);
      assert.match(body.content, /Responsibility 1/);
    } finally {
      mock.restore();
    }
  });
});

describe('isPublicPageRequest', () => {
  const dns = async () => [{ address: '10.0.0.5', family: 4 }];

  it('lets a page load public and inline resources only', async () => {
    for (const url of ['https://93.184.216.34/a.js', 'data:text/plain,a', 'blob:https://x/1', 'about:blank']) {
      assert.equal(await isPublicPageRequest(url, dns), true, url);
    }
    for (const url of ['file:///etc/passwd', 'http://127.0.0.1:3000/api', 'https://rebound.example/']) {
      assert.equal(await isPublicPageRequest(url, dns), false, url);
    }
  });
});
