/**
 * Model-family helpers and OpenAI-compatible request builders.
 */

import {
  DEFAULT_NON_REASONING_MAX_TOKENS,
  DEFAULT_REASONING_MAX_TOKENS,
} from './config';
import type { ChatCompletionOptions, ChatMessage } from './types';

export function normalizeModelIdForFamily(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slash = normalized.lastIndexOf('/');
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

/**
 * Models whose OpenAI-compatible API expects `max_completion_tokens` instead
 * of `max_tokens`. This is only a wire-format concern: other models, including
 * opencode-go reasoning models, must keep using `max_tokens`.
 */
export function usesMaxCompletionTokensField(model: string): boolean {
  const id = normalizeModelIdForFamily(model);
  return (
    id.startsWith('gpt-5') ||
    id.startsWith('gpt-6') ||
    /^o[1-9]\d*(-|$)/.test(id)
  );
}

/**
 * Model families known to spend completion tokens on hidden reasoning before
 * emitting visible content. Drives output-token budgets only; the wire field
 * is chosen separately by `usesMaxCompletionTokensField`.
 */
export function isReasoningModelId(model: string): boolean {
  const id = normalizeModelIdForFamily(model);
  if (usesMaxCompletionTokensField(id)) return true;
  if (id.startsWith('deepseek-') || id === 'deepseek') return true;
  if (id.startsWith('gpt-oss-') || id === 'gpt-oss') return true;
  return /(^|[-_.:])(reasoning|thinking|reasoner|qwq|r1)([-_.:]|$)/.test(id);
}

export function toOpenAiMessage(message: ChatMessage): {
  role: ChatMessage['role'];
  content: string;
} {
  return { role: message.role, content: message.content };
}

export function buildOpenAiCompatibleBody(
  options: ChatCompletionOptions,
  modelForFamily: string,
  defaultMaxTokens: number = DEFAULT_NON_REASONING_MAX_TOKENS,
): Record<string, unknown> {
  const reasoning = isReasoningModelId(modelForFamily);
  const maxTokens =
    options.maxTokens ??
    (reasoning ? DEFAULT_REASONING_MAX_TOKENS : defaultMaxTokens);

  const tokenField = usesMaxCompletionTokensField(modelForFamily)
    ? 'max_completion_tokens'
    : 'max_tokens';
  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages.map(toOpenAiMessage),
    [tokenField]: maxTokens,
  };
  if (
    typeof options.temperature === 'number' &&
    Number.isFinite(options.temperature)
  ) {
    body.temperature = options.temperature;
  }
  if (options.responseSchema || options.jsonMode) {
    body.response_format = { type: 'json_object' };
  }
  return body;
}
