/**
 * OpenAI adapter (OpenAI-compatible chat completions API).
 */

import {
  CHAT_TIMEOUT_MS,
  MODELS_TIMEOUT_MS,
  OPENAI_BASE_URL,
  requireEnv,
} from '../config';
import { filterOpenAiModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import type { ChatCompletionOptions } from '../types';

export async function listOpenAiModels(
  signal?: AbortSignal,
): Promise<string[]> {
  const key = requireEnv('openai', 'OPENAI_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'openai',
    envVar: 'OPENAI_API_KEY',
    url: `${OPENAI_BASE_URL}/models`,
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    timeoutMs: MODELS_TIMEOUT_MS,
    signal,
  });
  return filterOpenAiModelIds(extractDataModelIds(payload));
}

export async function openAiChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('openai', 'OPENAI_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'openai',
    envVar: 'OPENAI_API_KEY',
    url: `${OPENAI_BASE_URL}/chat/completions`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: buildOpenAiCompatibleBody(options, options.model, undefined, {
      supportsJsonSchema: true,
    }),
    timeoutMs: CHAT_TIMEOUT_MS,
    signal: options.signal,
  });
  return extractOpenAiChatText(payload, 'openai', [key]);
}
