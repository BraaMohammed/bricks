/**
 * Ollama adapter (OpenAI-compatible local endpoint).
 */

import {
  CHAT_TIMEOUT_MS,
  MODELS_TIMEOUT_MS,
  getOllamaBaseUrl,
} from '../config';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import { AiProviderError, type ChatCompletionOptions } from '../types';

function addOllamaHint(error: unknown, baseUrl: string): unknown {
  if (error instanceof AiProviderError) {
    return new AiProviderError(
      `${error.message}. Make sure Ollama is running at ${baseUrl} or set OLLAMA_BASE_URL in api/bricks-api/.env.local.`,
      error.status,
      error.type,
      'ollama',
    );
  }
  return error;
}

export async function listOllamaModels(): Promise<string[]> {
  const baseUrl = getOllamaBaseUrl();
  const payload = await fetchProviderJson({
    provider: 'ollama',
    url: `${baseUrl}/v1/models`,
    method: 'GET',
    headers: {},
    timeoutMs: MODELS_TIMEOUT_MS,
  }).catch((error: unknown) => {
    throw addOllamaHint(error, baseUrl);
  });
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of extractDataModelIds(payload)) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export async function ollamaChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const baseUrl = getOllamaBaseUrl();
  const payload = await fetchProviderJson({
    provider: 'ollama',
    url: `${baseUrl}/v1/chat/completions`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: buildOpenAiCompatibleBody(options, options.model),
    timeoutMs: CHAT_TIMEOUT_MS,
  }).catch((error: unknown) => {
    throw addOllamaHint(error, baseUrl);
  });
  return extractOpenAiChatText(payload, 'ollama');
}
