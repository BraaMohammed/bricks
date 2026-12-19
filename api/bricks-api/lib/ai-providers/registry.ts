/**
 * Server-side AI provider registry.
 *
 * Each adapter exposes metadata, model listing and non-streaming chat
 * completion returning the assistant text. Keys are read from process.env on
 * the server only; missing-key errors name the env var to add in
 * api/bricks-api/.env.local. Keys, request bodies and row data are never
 * logged.
 */

import { stripControlChars } from '../redact';
import { ENV_VARS, readEnv } from './config';
import { listOpenAiModels, openAiChatCompletion } from './adapters/openai';
import { listGeminiModels, geminiChatCompletion } from './adapters/gemini';
import { listGroqModels, groqChatCompletion } from './adapters/groq';
import {
  anthropicChatCompletion,
  listAnthropicModels,
} from './adapters/anthropic';
import {
  listOpenCodeGoModels,
  openCodeGoChatCompletion,
} from './adapters/opencodeGo';
import {
  isWaterfallConfigured,
  waterfallChatCompletion,
} from './adapters/waterfall';
import {
  listOllamaModels,
  ollamaChatCompletion,
} from './adapters/ollama';
import {
  AI_PROVIDER_IDS,
  AiProviderError,
  type AIProviderId,
  type ChatCompletionRequest,
  type ProviderAdapter,
} from './types';

export { getOllamaBaseUrl } from './config';
export { isReasoningModelId, usesMaxCompletionTokensField } from './request';

const MAX_PROVIDER_ID_ECHO_CHARS = 64;

/**
 * Normalizes an untrusted provider id before echoing it in an error message:
 * strips control characters, collapses whitespace, and bounds length.
 */
export function sanitizeProviderIdForError(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = stripControlChars(value)
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= MAX_PROVIDER_ID_ECHO_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_PROVIDER_ID_ECHO_CHARS - 3)}...`;
}

// ── Adapter registry ─────────────────────────────────────────────────────────

const adapters: Record<AIProviderId, ProviderAdapter> = {
  openai: {
    id: 'openai',
    envVar: ENV_VARS.openai,
    isConfigured: () => Boolean(readEnv('OPENAI_API_KEY')),
    listModels: listOpenAiModels,
    chatCompletion: openAiChatCompletion,
  },
  gemini: {
    id: 'gemini',
    envVar: ENV_VARS.gemini,
    isConfigured: () => Boolean(readEnv('GOOGLE_AI_STUDIO_API_KEY')),
    listModels: listGeminiModels,
    chatCompletion: geminiChatCompletion,
  },
  groq: {
    id: 'groq',
    envVar: ENV_VARS.groq,
    isConfigured: () => Boolean(readEnv('GROQ_API_KEY')),
    listModels: listGroqModels,
    chatCompletion: groqChatCompletion,
  },
  anthropic: {
    id: 'anthropic',
    envVar: ENV_VARS.anthropic,
    isConfigured: () => Boolean(readEnv('ANTHROPIC_API_KEY')),
    listModels: listAnthropicModels,
    chatCompletion: anthropicChatCompletion,
  },
  'opencode-go': {
    id: 'opencode-go',
    envVar: ENV_VARS['opencode-go'],
    isConfigured: () => Boolean(readEnv('OPENCODE_GO_API_KEY')),
    listModels: listOpenCodeGoModels,
    chatCompletion: openCodeGoChatCompletion,
  },
  waterfall: {
    id: 'waterfall',
    envVar: ENV_VARS.waterfall,
    isConfigured: isWaterfallConfigured,
    listModels: async () => {
      throw new AiProviderError(
        'Model listing for waterfall is not supported on this endpoint. Use GET /api/ai/v1/models instead.',
        400,
        'not_supported_error',
        'waterfall',
      );
    },
    chatCompletion: waterfallChatCompletion,
  },
  ollama: {
    id: 'ollama',
    envVar: ENV_VARS.ollama,
    isConfigured: () => true,
    listModels: listOllamaModels,
    chatCompletion: ollamaChatCompletion,
  },
};

export const AI_PROVIDERS: readonly ProviderAdapter[] = AI_PROVIDER_IDS.map(
  (id) => adapters[id],
);

export function getProvider(id: string): ProviderAdapter {
  const normalized = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (
    !normalized ||
    !Object.prototype.hasOwnProperty.call(adapters, normalized)
  ) {
    throw new AiProviderError(
      `Unknown AI provider "${sanitizeProviderIdForError(id)}". Supported providers: ${AI_PROVIDER_IDS.join(', ')}.`,
      400,
      'invalid_request_error',
    );
  }
  return adapters[normalized as AIProviderId];
}

export function getProviderStatuses(): Record<
  AIProviderId,
  { configured: boolean; envVar: string | null }
> {
  const statuses = {} as Record<
    AIProviderId,
    { configured: boolean; envVar: string | null }
  >;
  for (const provider of AI_PROVIDERS) {
    statuses[provider.id] = {
      configured: provider.isConfigured(),
      envVar: provider.envVar,
    };
  }
  return statuses;
}

export async function listModels(
  providerId: string,
  signal?: AbortSignal,
): Promise<string[]> {
  return getProvider(providerId).listModels(signal);
}

function assertChatRequest(
  request: ChatCompletionRequest,
  provider: AIProviderId,
): void {
  if (typeof request.model !== 'string' || !request.model.trim()) {
    throw new AiProviderError(
      `A model is required for ${provider}.`,
      400,
      'invalid_request_error',
      provider,
    );
  }
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw new AiProviderError(
      `At least one message is required for ${provider}.`,
      400,
      'invalid_request_error',
      provider,
    );
  }
}

export async function chatCompletion(
  request: ChatCompletionRequest,
): Promise<string> {
  const provider = getProvider(request.provider);
  assertChatRequest(request, provider.id);
  const {
    model,
    messages,
    maxTokens,
    temperature,
    thinking,
    responseSchema,
    jsonMode,
    signal,
  } = request;
  return provider.chatCompletion({
    model,
    messages,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
    ...(responseSchema !== undefined ? { responseSchema } : {}),
    ...(jsonMode !== undefined ? { jsonMode } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
}
