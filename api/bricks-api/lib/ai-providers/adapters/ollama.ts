/**
 * Ollama adapter (OpenAI-compatible local endpoint).
 */

import { collectEnvSecrets, redactErrorDetail, stripControlChars } from '../../redact';
import {
  CHAT_TIMEOUT_MS,
  MODELS_TIMEOUT_MS,
  getOllamaBaseUrl,
} from '../config';
import { filterOllamaModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import { AiProviderError, type ChatCompletionOptions } from '../types';

const MAX_BASE_URL_DISPLAY_CHARS = 200;

/**
 * Strips credentials, query tokens, fragments and control characters before
 * a configured Ollama base URL appears in an error message.
 */
export function sanitizeOllamaBaseUrlForError(baseUrl: string): string {
  let sanitized: string;
  try {
    const url = new URL(baseUrl);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.host) {
      throw new Error('not an http(s) URL');
    }
    sanitized = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    sanitized = baseUrl
      .replace(/(^|\/\/)[^/@\s]+@/g, '$1')
      .replace(/[?#][\s\S]*$/, '');
  }
  const secrets =
    sanitized === baseUrl ? [] : collectEnvSecrets(['OLLAMA_BASE_URL']);
  const redacted = stripControlChars(
    redactErrorDetail(sanitized, secrets),
  );
  return redacted.length > MAX_BASE_URL_DISPLAY_CHARS
    ? `${redacted.slice(0, MAX_BASE_URL_DISPLAY_CHARS - 3)}...`
    : redacted;
}

function addOllamaHint(error: unknown, baseUrl: string): unknown {
  if (error instanceof AiProviderError) {
    const safeBaseUrl = sanitizeOllamaBaseUrlForError(baseUrl);
    return new AiProviderError(
      `${error.message}. Make sure Ollama is running at ${safeBaseUrl} or set OLLAMA_BASE_URL in api/bricks-api/.env.local.`,
      error.status,
      error.type,
      'ollama',
    );
  }
  return error;
}

export async function listOllamaModels(
  signal?: AbortSignal,
): Promise<string[]> {
  const baseUrl = getOllamaBaseUrl();
  const payload = await fetchProviderJson({
    provider: 'ollama',
    url: `${baseUrl}/v1/models`,
    method: 'GET',
    headers: {},
    timeoutMs: MODELS_TIMEOUT_MS,
    signal,
  }).catch((error: unknown) => {
    throw addOllamaHint(error, baseUrl);
  });
  return filterOllamaModelIds(extractDataModelIds(payload));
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
    signal: options.signal,
  }).catch((error: unknown) => {
    throw addOllamaHint(error, baseUrl);
  });
  return extractOpenAiChatText(payload, 'ollama');
}
