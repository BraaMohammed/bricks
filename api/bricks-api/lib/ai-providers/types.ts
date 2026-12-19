/**
 * Shared types for the server-side AI provider layer.
 *
 * Adapters speak each provider's native HTTP protocol with raw fetch so
 * features can share one registry without adding SDK dependencies.
 */

export const AI_PROVIDER_IDS = [
  'openai',
  'gemini',
  'groq',
  'anthropic',
  'opencode-go',
  'waterfall',
  'ollama',
] as const;

export type AIProviderId = (typeof AI_PROVIDER_IDS)[number];

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionOptions {
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Accepted for callers that toggle reasoning UI; providers use native defaults. */
  thinking?: boolean;
  /** Requests JSON output and gives schema-aware providers a shape to enforce. */
  responseSchema?: Record<string, unknown>;
  /** Requests JSON output without a schema (OpenAI response_format json_object). */
  jsonMode?: boolean;
  /** Caller abort signal; cancels the upstream fetch when aborted. */
  signal?: AbortSignal;
}

export interface ChatCompletionRequest extends ChatCompletionOptions {
  provider: AIProviderId | string;
}

export interface ProviderAdapter {
  readonly id: AIProviderId;
  /** Env var that configures this provider, or null when it uses several. */
  readonly envVar: string | null;
  isConfigured(): boolean;
  listModels(signal?: AbortSignal): Promise<string[]>;
  chatCompletion(options: ChatCompletionOptions): Promise<string>;
}

export type AiProviderErrorType =
  | 'invalid_request_error'
  | 'configuration_error'
  | 'not_supported_error'
  | 'upstream_error';

/** Error carrying the HTTP status and JSON `type` that routes return. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 502,
    readonly type: AiProviderErrorType,
    readonly provider?: string,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}
