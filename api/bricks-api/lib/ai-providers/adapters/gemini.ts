/**
 * Gemini adapter (native generateContent API).
 */

import {
  CHAT_TIMEOUT_MS,
  DEFAULT_GEMINI_MAX_TOKENS,
  GEMINI_BASE_URL,
  MODELS_TIMEOUT_MS,
  requireEnv,
} from '../config';
import { filterGeminiModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { extractGeminiChatText } from '../response';
import type { ChatCompletionOptions } from '../types';

export async function listGeminiModels(): Promise<string[]> {
  const key = requireEnv('gemini', 'GOOGLE_AI_STUDIO_API_KEY');
  const entries: unknown[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 10; page++) {
    const url = pageToken
      ? `${GEMINI_BASE_URL}/models?pageToken=${encodeURIComponent(pageToken)}`
      : `${GEMINI_BASE_URL}/models`;
    const payload = await fetchProviderJson({
      provider: 'gemini',
      envVar: 'GOOGLE_AI_STUDIO_API_KEY',
      url,
      method: 'GET',
      headers: { 'x-goog-api-key': key },
      timeoutMs: MODELS_TIMEOUT_MS,
    });
    const record =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    if (Array.isArray(record.models)) entries.push(...record.models);
    const next = record.nextPageToken;
    if (typeof next !== 'string' || !next.trim()) break;
    pageToken = next.trim();
  }

  return filterGeminiModelIds(entries);
}

export async function geminiChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('gemini', 'GOOGLE_AI_STUDIO_API_KEY');
  const model = options.model.trim().replace(/^models\//, '');
  const wantsJson = Boolean(options.responseSchema || options.jsonMode);
  const joined = options.messages.map((m) => m.content).join('\n\n');
  const text =
    wantsJson && !options.responseSchema
      ? `${joined}\n\nRespond with only a valid JSON object.`
      : joined;

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: options.maxTokens ?? DEFAULT_GEMINI_MAX_TOKENS,
  };
  if (
    typeof options.temperature === 'number' &&
    Number.isFinite(options.temperature)
  ) {
    generationConfig.temperature = options.temperature;
  }
  if (wantsJson) {
    generationConfig.responseMimeType = 'application/json';
  }

  const payload = await fetchProviderJson({
    provider: 'gemini',
    envVar: 'GOOGLE_AI_STUDIO_API_KEY',
    url: `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`,
    method: 'POST',
    headers: {
      'x-goog-api-key': key,
      'Content-Type': 'application/json',
    },
    body: {
      contents: [{ parts: [{ text }] }],
      generationConfig,
    },
    timeoutMs: CHAT_TIMEOUT_MS,
  });
  return extractGeminiChatText(payload);
}
