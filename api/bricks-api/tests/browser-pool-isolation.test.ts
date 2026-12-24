import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { POST as readerPost } from '../app/api/reader/route';
import { browserPool } from '../app/api/puppeteer/browser-pool';
import { htmlResponse, longArticleHtml, mockGlobalFetch, postRequest } from './jobs-job-route-helpers';

type Listener = (request: unknown) => void;

// The browser is the system boundary: a fake one records what the pool does to it.
function fakePage() {
  let listener: Listener = () => {};
  const verdicts: string[] = [];
  const request = (url: string) =>
    new Promise<string>((resolve) => {
      const settle = async (verdict: string) => {
        verdicts.push(`${verdict} ${url}`);
        resolve(verdict);
      };
      listener({
        url: () => url,
        resourceType: () => 'document',
        continue: () => settle('loaded'),
        abort: () => settle('refused'),
      });
    });
  return {
    request,
    verdicts,
    setUserAgent: async () => {},
    setViewport: async () => {},
    evaluateOnNewDocument: async () => {},
    setExtraHTTPHeaders: async () => {},
    setRequestInterception: async () => {},
    on: (_event: string, next: Listener) => {
      listener = next;
    },
    goto: async (url: string) => {
      if (url !== 'about:blank') await request('http://127.0.0.1:3000/from-page');
    },
    content: async () => longArticleHtml(),
    close: async () => {},
    target: () => ({ createCDPSession: async () => ({ send: async () => {} }) }),
  };
}

const pages: Array<ReturnType<typeof fakePage>> = [];
const originalGetBrowser = browserPool.getBrowser;
let released = 0;

before(() => {
  const pool = browserPool as unknown as { browsers: Map<string, unknown> };
  pool.browsers.set('fake', {
    browser: {
      newPage: async () => {
        const page = fakePage();
        pages.push(page);
        return page;
      },
    },
  });
  browserPool.getBrowser = async () =>
    ({ browserId: 'fake', release: () => { released += 1; } }) as never;
});

after(() => {
  browserPool.getBrowser = originalGetBrowser;
  (browserPool as unknown as { browsers: Map<string, unknown> }).browsers.delete('fake');
});

const checkout = async (options?: { publicOnly: boolean }) => {
  const { page, release } = await browserPool.getPage('fake', options);
  await release();
  return page as unknown as ReturnType<typeof fakePage>;
};

describe('browser pool page isolation', () => {
  it('never hands a script page to a public-only caller, or the reverse', async () => {
    const script = await checkout();
    const reader = await checkout({ publicOnly: true });
    assert.notEqual(reader, script);
    assert.equal(await checkout(), script);
    assert.equal(await checkout({ publicOnly: true }), reader);
  });

  it('refuses private and file requests on public-only pages only', async () => {
    const script = await checkout();
    const reader = await checkout({ publicOnly: true });
    for (const url of ['file:///etc/passwd', 'http://127.0.0.1:3000/api']) {
      assert.equal(await script.request(url), 'loaded', url);
      assert.equal(await reader.request(url), 'refused', url);
    }
    assert.equal(await reader.request('https://93.184.216.34/app.js'), 'loaded');
  });

  it('reads through a public-only page and releases it', async () => {
    // Too little text for the plain fetch, so the reader falls back to the browser.
    const mock = mockGlobalFetch(() => htmlResponse('<html><body>app</body></html>'));
    const before = released;
    try {
      const response = await readerPost(
        postRequest('http://127.0.0.1:3000/api/reader', { url: 'https://93.184.216.34/spa' }),
      );
      assert.equal(((await response.json()) as { provider: string }).provider, 'puppeteer');
    } finally {
      mock.restore();
    }
    assert.ok(pages.some((page) => page.verdicts.includes('refused http://127.0.0.1:3000/from-page')));
    assert.equal(released, before + 1);
  });
});
