/**
 * Groq adapter (OpenAI-compatible chat completions API).
 */

import {
  CHAT_TIMEOUT_MS,
  GROQ_BASE_URL,
  MODELS_TIMEOUT_MS,
  requireEnv,
} from '../config';
import { filterGroqModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import type { ChatCompletionOptions } from '../types';

export async function listGroqModels(signal?: AbortSignal): Promise<string[]> {
  const key = requireEnv('groq', 'GROQ_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'groq',
    envVar: 'GROQ_API_KEY',
    url: `${GROQ_BASE_URL}/models`,
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    timeoutMs: MODELS_TIMEOUT_MS,
    signal,
  });
  return filterGroqModelIds(extractDataModelIds(payload));
}

export async function groqChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('groq', 'GROQ_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'groq',
    envVar: 'GROQ_API_KEY',
    url: `${GROQ_BASE_URL}/chat/completions`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: buildOpenAiCompatibleBody(options, options.model, 2_048, {
      supportsJsonSchema: true,
    }),
    timeoutMs: CHAT_TIMEOUT_MS,
    signal: options.signal,
  });
  return extractOpenAiChatText(payload, 'groq', [key]);
}
