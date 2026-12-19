/**
 * Model-family helpers and OpenAI-compatible request builders.
 */

import {
  DEFAULT_NON_REASONING_MAX_TOKENS,
  DEFAULT_REASONING_MAX_TOKENS,
} from './config';
import type { ChatCompletionOptions, ChatMessage } from './types';

function normalizeModelIdForFamily(model: string): string {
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

function toOpenAiMessage(message: ChatMessage): {
  role: ChatMessage['role'];
  content: string;
} {
  return { role: message.role, content: message.content };
}

interface OpenAiCompatibleBodyOptions {
  /** Provider accepts `response_format: { type: 'json_schema', ... }`. */
  supportsJsonSchema?: boolean;
  /**
   * `plain_json_object` asks for `json_object` without adding a JSON-only
   * instruction to the messages. Default mode adds that instruction when
   * falling back to `json_object`.
   */
  responseFormatMode?: 'default' | 'plain_json_object';
}

type OpenAiCompatibleBody = {
  model: string;
  messages: Array<{ role: ChatMessage['role']; content: string }>;
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  response_format?: Record<string, unknown>;
  [key: string]: unknown;
};

const JSON_ONLY_INSTRUCTION =
  'Respond with only a valid JSON object and no extra text.';

function appendJsonOnlyInstruction(
  messages: ChatMessage[],
): ChatMessage[] {
  const alreadyMentionsJson = messages.some((message) =>
    /json/i.test(message.content),
  );
  if (alreadyMentionsJson) return messages;
  const systemIndex = messages.findIndex((message) => message.role === 'system');
  if (systemIndex === -1) {
    return [
      { role: 'system', content: JSON_ONLY_INSTRUCTION },
      ...messages,
    ];
  }
  return messages.map((message, index) =>
    index === systemIndex
      ? {
          ...message,
          content: message.content.trim()
            ? `${message.content}\n\n${JSON_ONLY_INSTRUCTION}`
            : JSON_ONLY_INSTRUCTION,
        }
      : message,
  );
}

export function buildOpenAiCompatibleBody(
  options: ChatCompletionOptions,
  modelForFamily: string,
  defaultMaxTokens: number = DEFAULT_NON_REASONING_MAX_TOKENS,
  bodyOptions: OpenAiCompatibleBodyOptions = {},
): OpenAiCompatibleBody {
  const reasoning = isReasoningModelId(modelForFamily);
  const maxTokens =
    options.maxTokens ??
    (reasoning ? DEFAULT_REASONING_MAX_TOKENS : defaultMaxTokens);

  let messages = options.messages.map(toOpenAiMessage);
  let responseFormat: Record<string, unknown> | undefined;
  if (options.responseSchema || options.jsonMode) {
    if (bodyOptions.responseFormatMode === 'plain_json_object') {
      responseFormat = { type: 'json_object' };
    } else if (options.responseSchema && bodyOptions.supportsJsonSchema) {
      responseFormat = {
        type: 'json_schema',
        json_schema: {
          name: 'response',
          schema: options.responseSchema,
        },
      };
    } else {
      responseFormat = { type: 'json_object' };
      messages = appendJsonOnlyInstruction(messages).map(toOpenAiMessage);
    }
  }

  const body: OpenAiCompatibleBody = {
    model: options.model,
    messages,
  };
  if (usesMaxCompletionTokensField(modelForFamily)) {
    body.max_completion_tokens = maxTokens;
  } else {
    body.max_tokens = maxTokens;
  }
  if (
    typeof options.temperature === 'number' &&
    Number.isFinite(options.temperature)
  ) {
    body.temperature = options.temperature;
  }
  if (responseFormat) {
    body.response_format = responseFormat;
  }
  return body;
}
