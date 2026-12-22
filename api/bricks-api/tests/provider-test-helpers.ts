import assert from 'node:assert/strict';

import type {
  Env,
  NormalizedLead,
  RouteProvider,
} from '../lib/provider-tools/types';

export async function postJson<T = Record<string, unknown>>(
  handler: (request: Request) => Promise<Response>,
  body: unknown,
): Promise<{ response: Response; json: T }> {
  const response = await handler(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { response, json: (await response.json()) as T };
}

export async function postRaw<T = Record<string, unknown>>(
  handler: (request: Request) => Promise<Response>,
  raw: string,
): Promise<{ response: Response; json: T }> {
  const response = await handler(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw,
    }),
  );
  return { response, json: (await response.json()) as T };
}

export function fakeProvider<TInput, TResult>(
  name: string,
  resultOrError: TResult | Error | ((input: TInput, env: Env) => Promise<TResult>),
  configured = true,
): RouteProvider<TInput, TResult> & { inputs: TInput[]; calls: number } {
  const provider = {
    name,
    calls: 0,
    inputs: [] as TInput[],
    isConfigured: (_env: Env) => configured,
    run: async (input: TInput, env: Env) => {
      provider.calls += 1;
      provider.inputs.push(input);
      if (typeof resultOrError === 'function') {
        return (resultOrError as (i: TInput, e: Env) => Promise<TResult>)(input, env);
      }
      if (resultOrError instanceof Error) throw resultOrError;
      return resultOrError;
    },
  };
  return provider;
}

export function normalizedLead(overrides: Partial<NormalizedLead> = {}): NormalizedLead {
  return {
    fullName: '',
    firstName: '',
    lastName: '',
    headline: '',
    profileUrl: '',
    jobTitle: '',
    companyName: '',
    companyWebsite: '',
    companyLinkedin: '',
    location: '',
    ...overrides,
  };
}

export function expectCors(response: Response, methods = 'GET, POST, OPTIONS') {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), methods);
  const allowedHeaders = response.headers.get('Access-Control-Allow-Headers') ?? '';
  assert.match(allowedHeaders, /Content-Type/);
  assert.match(allowedHeaders, /Authorization/);
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
}

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export type FetchResponder = (
  request: RecordedRequest,
) => Response | Promise<Response>;

export function recorded(url: RequestInfo | URL, init?: RequestInit): RecordedRequest {
  const headers: Record<string, string> = {};
  if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
    for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[key.toLowerCase()] = String(value);
    }
  }
  let body: unknown;
  if (typeof init?.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  return {
    url: String(url),
    method: init?.method ?? 'GET',
    headers,
    body,
  };
}

export function scriptedFetch(responders: FetchResponder[]) {
  const requests: RecordedRequest[] = [];
  const fetchFn = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = recorded(url, init);
    requests.push(request);
    const responder = responders[requests.length - 1] ?? responders[responders.length - 1];
    if (!responder) throw new Error(`Unexpected fetch call: ${request.url}`);
    return responder(request);
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, requests };
}

export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export const mxRecords = [{ exchange: 'mx.acme.com', priority: 1 }];
