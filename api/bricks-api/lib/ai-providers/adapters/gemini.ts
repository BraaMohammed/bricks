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
import { toGeminiResponseSchema } from '../schema';
import {
  AiProviderError,
  type ChatCompletionOptions,
  type ChatMessage,
} from '../types';

export async function listGeminiModels(
  signal?: AbortSignal,
): Promise<string[]> {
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
      signal,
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

interface GeminiContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

function buildGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const contents: GeminiContent[] = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role = message.role === 'assistant' ? 'model' : 'user';
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts[0].text = `${last.parts[0].text}\n\n${message.content}`;
    } else {
      contents.push({ role, parts: [{ text: message.content }] });
    }
  }
  return contents;
}

export async function geminiChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('gemini', 'GOOGLE_AI_STUDIO_API_KEY');
  const model = options.model.trim().replace(/^models\//, '');
  const wantsJson = Boolean(options.responseSchema || options.jsonMode);

  let systemInstruction = options.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .filter((content) => content.trim().length > 0)
    .join('\n\n');
  if (wantsJson && !options.responseSchema) {
    const jsonInstruction = 'Respond with only a valid JSON object.';
    systemInstruction = systemInstruction
      ? `${systemInstruction}\n\n${jsonInstruction}`
      : jsonInstruction;
  }

  const contents = buildGeminiContents(options.messages);
  if (contents.length === 0) {
    throw new AiProviderError(
      'gemini requires at least one user or assistant message.',
      400,
      'invalid_request_error',
      'gemini',
    );
  }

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
  if (options.responseSchema) {
    generationConfig.responseSchema = toGeminiResponseSchema(
      options.responseSchema,
    );
  }

  const body: Record<string, unknown> = { contents, generationConfig };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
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
    body,
    timeoutMs: CHAT_TIMEOUT_MS,
    signal: options.signal,
  });
  return extractGeminiChatText(payload, [key]);
}
