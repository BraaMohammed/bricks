/**
 * Anthropic adapter (Messages API, anthropic-version 2026-10-21).
 */

import {
  ANTHROPIC_BASE_URL,
  ANTHROPIC_VERSION,
  CHAT_TIMEOUT_MS,
  DEFAULT_ANTHROPIC_MAX_TOKENS,
  MODELS_TIMEOUT_MS,
  requireEnv,
} from '../config';
import { filterAnthropicModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { extractAnthropicChatText } from '../response';
import { withAdditionalPropertiesFalse } from '../schema';
import {
  AiProviderError,
  type ChatCompletionOptions,
  type ChatMessage,
} from '../types';

export async function listAnthropicModels(
  signal?: AbortSignal,
): Promise<string[]> {
  const key = requireEnv('anthropic', 'ANTHROPIC_API_KEY');
  const entries: unknown[] = [];
  let afterId: string | undefined;

  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({ limit: '1000' });
    if (afterId) params.set('after_id', afterId);
    const payload = await fetchProviderJson({
      provider: 'anthropic',
      envVar: 'ANTHROPIC_API_KEY',
      url: `${ANTHROPIC_BASE_URL}/v1/models?${params.toString()}`,
      method: 'GET',
      headers: {
        'x-api-key': key,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      timeoutMs: MODELS_TIMEOUT_MS,
      signal,
    });
    const record =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {};
    if (Array.isArray(record.data)) entries.push(...record.data);
    const lastId = typeof record.last_id === 'string' ? record.last_id : '';
    if (record.has_more === true && lastId) {
      afterId = lastId;
      continue;
    }
    break;
  }

  return filterAnthropicModelIds(entries);
}

function normalizeAnthropicMessages(
  messages: ChatMessage[],
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${message.content}`;
    } else {
      out.push({ role, content: message.content });
    }
  }
  return out;
}

export async function anthropicChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('anthropic', 'ANTHROPIC_API_KEY');

  const system = options.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .filter((content) => content.trim().length > 0)
    .join('\n\n');
  const messages = normalizeAnthropicMessages(options.messages);
  if (messages.length === 0) {
    throw new AiProviderError(
      'anthropic requires at least one user or assistant message.',
      400,
      'invalid_request_error',
      'anthropic',
    );
  }

  const wantsJson = Boolean(options.responseSchema || options.jsonMode);
  let systemText = system;
  if (wantsJson && !options.responseSchema) {
    const jsonInstruction =
      'Respond with only a valid JSON object and no extra text.';
    systemText = systemText
      ? `${systemText}\n\n${jsonInstruction}`
      : jsonInstruction;
  }

  const body: Record<string, unknown> = {
    model: options.model,
    max_tokens: options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS,
    messages,
  };
  if (systemText) body.system = systemText;
  if (options.responseSchema) {
    body.output_config = {
      format: {
        type: 'json_schema',
        schema: withAdditionalPropertiesFalse(options.responseSchema),
      },
    };
  }

  // anthropic-version 2026-10-21 removed temperature, top_p and top_k, so
  // they are intentionally omitted here.
  const payload = await fetchProviderJson({
    provider: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    url: `${ANTHROPIC_BASE_URL}/v1/messages`,
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': ANTHROPIC_VERSION,
      'Content-Type': 'application/json',
    },
    body,
    timeoutMs: CHAT_TIMEOUT_MS,
    signal: options.signal,
  });
  return extractAnthropicChatText(payload, [key]);
}
