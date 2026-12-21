import { NextRequest } from 'next/server';
import { POST as chatCompletionsRoute } from '../../app/api/ai/providers/[provider]/v1/chat/completions/route';
import { AiProviderError } from '../../lib/ai-providers';

export async function captureAiProviderError(
  fn: () => unknown | Promise<unknown>,
): Promise<AiProviderError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof AiProviderError) return error;
    throw error;
  }
  throw new Error('Expected AiProviderError, but call succeeded');
}

export async function withEnvAndFetch(
  env: Record<string, string | undefined>,
  fetchMock: typeof fetch,
  fn: () => Promise<void>,
): Promise<void> {
  const savedFetch = globalThis.fetch;
  const savedEnv = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = fetchMock;
  try {
    await fn();
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export function buildChatRouteRequest(
  body: unknown,
  signal?: AbortSignal,
): NextRequest {
  return new NextRequest(
    'http://localhost/api/ai/providers/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
  );
}

export async function callChatRoute(
  body: unknown,
  provider = 'openai',
  signal?: AbortSignal,
): Promise<Response> {
  return chatCompletionsRoute(buildChatRouteRequest(body, signal), {
    params: Promise.resolve({ provider }),
  });
}
