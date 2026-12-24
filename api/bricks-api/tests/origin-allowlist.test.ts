import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import { config, middleware } from '../middleware';
import { selfRequestHeaders } from '../lib/selfUrl';

const originalEnv = {
  BRICKS_ALLOWED_ORIGINS: process.env.BRICKS_ALLOWED_ORIGINS,
  SELF_BASE_URL: process.env.SELF_BASE_URL,
};

afterEach(() => {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function call(headers: Record<string, string>, method = 'POST') {
  return middleware(
    new NextRequest('http://127.0.0.1:3000/api/puppeteer', { method, headers }),
  );
}

const passes = (origin: string) =>
  call({ Origin: origin }).headers.get('x-middleware-next') === '1';

describe('API origin allowlist', () => {
  it('allows the local UI with no configuration', () => {
    delete process.env.BRICKS_ALLOWED_ORIGINS;
    assert.equal(passes('http://localhost:8080'), true);
    assert.equal(passes('http://127.0.0.1:8080'), true);
  });

  it('allows no website by default', () => {
    delete process.env.BRICKS_ALLOWED_ORIGINS;
    for (const origin of [
      'https://usebricks.xyz',
      'https://evil.example',
      'http://localhost:5173',
      'null',
    ]) {
      assert.equal(call({ Origin: origin }).status, 403, origin);
    }
  });

  it('refuses a request with no Origin', () => {
    assert.equal(call({}).status, 403);
    assert.equal(call({}, 'GET').status, 403);
  });

  it('refuses a disallowed preflight', () => {
    assert.equal(call({ Origin: 'https://evil.example' }, 'OPTIONS').status, 403);
  });

  it('allows exactly the origins listed in BRICKS_ALLOWED_ORIGINS', () => {
    process.env.BRICKS_ALLOWED_ORIGINS =
      ' https://usebricks.xyz/ , http://localhost:5173';
    assert.equal(passes('https://usebricks.xyz'), true);
    assert.equal(passes('http://localhost:5173'), true);
    assert.equal(passes('https://usebricks.xyz.evil.example'), false);
    assert.equal(passes('http://usebricks.xyz'), false);
  });

  it('ignores wildcard, null and malformed entries', () => {
    process.env.BRICKS_ALLOWED_ORIGINS = '*,null,not a url,file:///tmp/x';
    assert.equal(passes('https://evil.example'), false);
    assert.equal(passes('null'), false);
  });

  it('tells the caller what to add, readably from that origin', async () => {
    const response = call({ Origin: 'https://usebricks.xyz' }, 'GET');
    assert.equal(
      response.headers.get('access-control-allow-origin'),
      'https://usebricks.xyz',
    );
    const body = await response.json();
    assert.match(body.error, /Add https:\/\/usebricks\.xyz to BRICKS_ALLOWED_ORIGINS/i);
  });

  it('never trusts Origin: null, even with a SELF_BASE_URL lacking a scheme', () => {
    for (const selfUrl of ['localhost:3000', '127.0.0.1:3000']) {
      process.env.SELF_BASE_URL = selfUrl;
      assert.equal(call({ Origin: 'null' }).status, 403, selfUrl);
      assert.equal(passes('http://localhost:8080'), true, selfUrl);
    }
  });

  it('guards every path, not only /api', () => {
    assert.equal(config.matcher, '/:path*');
  });

  it('lets the server call its own routes', () => {
    process.env.SELF_BASE_URL = 'http://127.0.0.1:3107/';
    assert.equal(
      call(selfRequestHeaders()).headers.get('x-middleware-next'),
      '1',
    );
  });
});
