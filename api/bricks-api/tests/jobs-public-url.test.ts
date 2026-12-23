import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createPinnedLookup,
  isPublicIpAddress,
  plainFetchHtml,
  validatePublicUrl,
  type PinnedLookupFn,
} from '../lib/public-url';

interface LookupResult {
  error: NodeJS.ErrnoException | null;
  address: string | Array<{ address: string; family: number }> | undefined;
  family?: number;
}

function runLookup(
  lookup: PinnedLookupFn,
  hostname: string,
  options: { all?: boolean; family?: number },
): Promise<LookupResult> {
  return new Promise((resolve) => {
    lookup(hostname, options, (error, address, family) => {
      resolve({ error, address, family });
    });
  });
}

describe('public URL IPv6 classification', () => {
  it('rejects NAT64 and IPv4-translatable IPv6 prefixes', () => {
    for (const address of [
      '64:ff9b::127.0.0.1',
      '64:ff9b:1::a9fe:a9fe',
      '::ffff:0:127.0.0.1',
    ]) {
      assert.equal(isPublicIpAddress(address), false, `expected ${address} to be non-public`);
    }
  });

  it('keeps classifying ordinary public and private IPv6 addresses correctly', () => {
    assert.equal(isPublicIpAddress('93.184.216.34'), true);
    assert.equal(isPublicIpAddress('2606:2800:220:1:248:1893:25c8:1946'), true);
    assert.equal(isPublicIpAddress('::ffff:93.184.216.34'), true);
    assert.equal(isPublicIpAddress('::ffff:127.0.0.1'), false);
    assert.equal(isPublicIpAddress('::1'), false);
    assert.equal(isPublicIpAddress('fe80::1'), false);
  });
});

describe('public URL DNS pinning', () => {
  it('returns the validated public addresses from validatePublicUrl', async () => {
    const addresses = [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ];
    const result = await validatePublicUrl('https://jobs.example.com/1', async () => addresses);
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.addresses, addresses);
  });

  it('pinned lookup only returns the validated addresses for all and single lookups', async () => {
    const addresses = [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ];
    const lookup = createPinnedLookup(addresses);

    const all = await runLookup(lookup, 'rebind.example.com', { all: true });
    assert.equal(all.error, null);
    assert.deepEqual(all.address, addresses);

    const single = await runLookup(lookup, 'rebind.example.com', {});
    assert.equal(single.error, null);
    assert.equal(single.address, '93.184.216.34');
    assert.equal(single.family, 4);

    const ipv4Only = await runLookup(lookup, 'rebind.example.com', { all: true, family: 4 });
    assert.equal(ipv4Only.error, null);
    assert.deepEqual(ipv4Only.address, [{ address: '93.184.216.34', family: 4 }]);
  });

  it('resolves DNS once per fetch and pins the request to the validated public address', async () => {
    let lookups = 0;
    const dnsLookup = async () => {
      lookups += 1;
      return lookups === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };
    const captured: Array<RequestInit & { dispatcher?: unknown }> = [];
    const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured.push(init as RequestInit & { dispatcher?: unknown });
      return new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }) as unknown as typeof fetch;

    const outcome = await plainFetchHtml(new URL('https://rebind.example.com/job'), {
      fetchFn,
      dnsLookup,
    });

    assert.equal(outcome.kind, 'ok');
    assert.equal(lookups, 1);
    assert.equal(captured.length, 1);
    assert.ok(captured[0].dispatcher, 'expected a pinned dispatcher on the fetch request');
  });

  it('blocks a request before fetching when DNS resolves to a private address', async () => {
    let fetches = 0;
    const fetchFn = (async () => {
      fetches += 1;
      return new Response('should not fetch');
    }) as unknown as typeof fetch;
    const outcome = await plainFetchHtml(new URL('https://rebind.example.com/job'), {
      fetchFn,
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    assert.equal(outcome.kind, 'blocked');
    assert.equal(fetches, 0);
  });

  it('revalidates and pins each redirect hop to its own validated addresses', async () => {
    const lookupsByHost: Record<string, number> = {};
    const dnsLookup = async (hostname: string) => {
      lookupsByHost[hostname] = (lookupsByHost[hostname] ?? 0) + 1;
      if (hostname === 'first.example.com') return [{ address: '93.184.216.34', family: 4 }];
      if (hostname === 'second.example.com') return [{ address: '93.184.216.35', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    };
    const captured: Array<{ url: string; init: RequestInit & { dispatcher?: unknown } }> = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      captured.push({ url, init: init as RequestInit & { dispatcher?: unknown } });
      if (url === 'https://first.example.com/start') {
        return new Response(null, { status: 302, headers: { Location: 'https://second.example.com/job' } });
      }
      if (url === 'https://second.example.com/job') {
        return new Response('<html><body>ok</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const outcome = await plainFetchHtml(new URL('https://first.example.com/start'), {
      fetchFn,
      dnsLookup,
    });

    assert.equal(outcome.kind, 'ok');
    if (outcome.kind === 'ok') assert.equal(outcome.finalUrl, 'https://second.example.com/job');
    assert.deepEqual(lookupsByHost, { 'first.example.com': 1, 'second.example.com': 1 });
    assert.equal(captured.length, 2);
    assert.ok(captured[0].init.dispatcher);
    assert.ok(captured[1].init.dispatcher);
    assert.notEqual(captured[0].init.dispatcher, captured[1].init.dispatcher);
  });

  it('blocks redirects whose hostname resolves to a private address', async () => {
    let fetches = 0;
    const dnsLookup = async (hostname: string) => {
      if (hostname === 'public.example.com') return [{ address: '93.184.216.34', family: 4 }];
      return [{ address: '169.254.169.254', family: 4 }];
    };
    const fetchFn = (async (input: RequestInfo | URL) => {
      fetches += 1;
      assert.equal(String(input), 'https://public.example.com/start');
      return new Response(null, {
        status: 307,
        headers: { Location: 'https://metadata.example.com/latest' },
      });
    }) as unknown as typeof fetch;

    const outcome = await plainFetchHtml(new URL('https://public.example.com/start'), {
      fetchFn,
      dnsLookup,
    });

    assert.equal(outcome.kind, 'blocked');
    if (outcome.kind === 'blocked') assert.match(outcome.error, /Redirect target blocked/i);
    assert.equal(fetches, 1);
  });
});
