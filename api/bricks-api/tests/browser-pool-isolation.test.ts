import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { browserPool } from '../app/api/puppeteer/browser-pool';

const fakePage = () => ({
  setUserAgent: async () => {},
  setViewport: async () => {},
  evaluateOnNewDocument: async () => {},
  setExtraHTTPHeaders: async () => {},
  setRequestInterception: async () => {},
  on: () => {},
  goto: async () => {},
  close: async () => {},
  target: () => ({ createCDPSession: async () => ({ send: async () => {} }) }),
});

describe('browser pool page isolation', () => {
  it('never hands a script page to a public-only caller, or the reverse', async () => {
    const pool = browserPool as unknown as { browsers: Map<string, unknown> };
    pool.browsers.set('fake', { browser: { newPage: async () => fakePage() } });

    const checkout = async (options?: { publicOnly: boolean }) => {
      const { page, release } = await browserPool.getPage('fake', options);
      await release();
      return page;
    };

    const script = await checkout();
    const reader = await checkout({ publicOnly: true });
    assert.notEqual(reader, script);
    assert.equal(await checkout(), script);
    assert.equal(await checkout({ publicOnly: true }), reader);
    pool.browsers.delete('fake');
  });
});
