import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

import { createJobPostingHandler, type JobPostingDeps } from '../lib/jobs/job';
import type { DnsLookupFn } from '../lib/jobs/public-url';
import { recorded, type RecordedRequest } from './provider-test-helpers';

export const NOW = new Date('2026-12-22T12:00:00.000Z');

export const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

export const LONG_DESCRIPTION_MARKER = 'END-OF-LONG-JOB-DESCRIPTION-MARKER';

export function longArticleHtml(): string {
  const paragraphs = Array.from(
    { length: 90 },
    (_, index) =>
      `<p>Responsibility ${index + 1}: ${'Build reliable hiring systems and collaborate with the team. '.repeat(2)}</p>`,
  ).join('');
  return `<!doctype html><html><head><title>Long Role</title></head><body><article><h1>Long Role</h1>${paragraphs}<p>${LONG_DESCRIPTION_MARKER}</p></article></body></html>`;
}

export type FetchHandler = (request: RecordedRequest) => Response | Promise<Response>;

export function postRequest(url: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function mockGlobalFetch(handler: FetchHandler) {
  const requests: RecordedRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = recorded(input, init);
    requests.push(request);
    return handler(request);
  }) as unknown as typeof fetch;
  return {
    requests,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export function routedFetch(handler: FetchHandler) {
  const requests: RecordedRequest[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = recorded(input, init);
    requests.push(request);
    return handler(request);
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

export function htmlResponse(
  html: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

export function expectJsonCors(response: Response): void {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
}

export function makeHandler(fetchFn: typeof fetch, overrides: Partial<JobPostingDeps> = {}) {
  return createJobPostingHandler({
    fetchFn,
    env: {},
    now: NOW,
    dnsLookup: publicDns,
    selfBaseUrl: 'http://127.0.0.1:3000',
    ...overrides,
  });
}
