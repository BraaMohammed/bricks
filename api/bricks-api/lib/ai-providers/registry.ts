/**
 * Server-side AI provider registry.
 *
 * Each adapter exposes metadata, model listing and non-streaming chat
 * completion returning the assistant text. Keys are read from process.env on
 * the server only; missing-key errors name the env var to add in
 * api/bricks-api/.env.local. Keys, request bodies and row data are never
 * logged.
 */

import { getSelfBaseUrl } from '../deep-research/env';
import {
  SORTED_PROVIDERS,
  isProviderConfigured as isWaterfallProviderConfigured,
} from '../../app/api/ai/providers.config';
import { isWaterfallError, runWaterfall } from '../../app/api/ai/waterfall';
import {
  filterAnthropicModelIds,
  filterGeminiModelIds,
  filterGroqModelIds,
  filterOpenAiModelIds,
} from './filters';
import { extractErrorMessage, fetchProviderJson } from './http';
import { withAdditionalPropertiesFalse } from './schema';
import {
  AI_PROVIDER_IDS,
  AiProviderError,
  type AIProviderId,
  type ChatCompletionOptions,
  type ChatCompletionRequest,
  type ChatMessage,
  type ProviderAdapter,
} from './types';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2026-10-21';
const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';

const MODELS_TIMEOUT_MS = 20_000;
const CHAT_TIMEOUT_MS = 120_000;

const OPENCODE_GO_SESSION_ID = `bricks-ai-providers-${process.pid}`;
const DEFAULT_NON_REASONING_MAX_TOKENS = 1_024;
const DEFAULT_REASONING_MAX_TOKENS = 25_000;
const DEFAULT_GEMINI_MAX_TOKENS = 2_048;
const DEFAULT_ANTHROPIC_MAX_TOKENS = 1_024;

const ENV_VARS: Record<AIProviderId, string | null> = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GOOGLE_AI_STUDIO_API_KEY',
  groq: 'GROQ_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  'opencode-go': 'OPENCODE_GO_API_KEY',
  waterfall: null,
  ollama: 'OLLAMA_BASE_URL',
};

// ── Env helpers ──────────────────────────────────────────────────────────────

function readEnv(envVar: string): string {
  return process.env[envVar]?.trim() ?? '';
}

function requireEnv(provider: AIProviderId, envVar: string): string {
  const value = readEnv(envVar);
  if (!value) {
    throw new AiProviderError(
      `${envVar} is not set. Set ${envVar} in api/bricks-api/.env.local to use the ${provider} provider.`,
      400,
      'configuration_error',
      provider,
    );
  }
  return value;
}

export function getOllamaBaseUrl(): string {
  const raw = readEnv('OLLAMA_BASE_URL');
  return (raw || DEFAULT_OLLAMA_BASE_URL).replace(/\/+$/, '');
}

// ── Shared response helpers ──────────────────────────────────────────────────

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

function getModelList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.models)) return record.models;
  return [];
}

function extractDataModelIds(payload: unknown): string[] {
  const ids: string[] = [];
  for (const entry of getModelList(payload)) {
    if (typeof entry === 'string') {
      ids.push(entry.trim());
    } else if (entry && typeof entry === 'object') {
      const id = (entry as { id?: unknown }).id;
      if (typeof id === 'string') ids.push(id.trim());
    }
  }
  return ids.filter((id) => id.length > 0);
}

function describeEmptyOpenAiChoice(
  choiceRecord: Record<string, unknown> | null,
  messageRecord: Record<string, unknown> | null,
): string {
  const details: string[] = [];
  const finishReason = choiceRecord?.finish_reason;
  if (typeof finishReason === 'string' && finishReason.trim()) {
    details.push(`finish_reason: ${finishReason.trim()}`);
  }
  const refusal = messageRecord?.refusal;
  if (typeof refusal === 'string' && refusal.trim()) {
    const text = refusal.trim();
    details.push(
      `refusal: ${text.length > 200 ? `${text.slice(0, 200)}…` : text}`,
    );
  }
  const hasReasoning =
    (typeof messageRecord?.reasoning_content === 'string' &&
      messageRecord.reasoning_content.trim().length > 0) ||
    (typeof messageRecord?.reasoning === 'string' &&
      messageRecord.reasoning.trim().length > 0);
  if (hasReasoning) {
    details.push('reasoning present but no final content');
  }
  return details.length > 0 ? ` (${details.join('; ')})` : '';
}

function extractOpenAiChatText(
  payload: unknown,
  provider: AIProviderId,
): string {
  if (!payload || typeof payload !== 'object') {
    throw new AiProviderError(
      `${provider} returned an unexpected response.`,
      502,
      'upstream_error',
      provider,
    );
  }
  const data = payload as Record<string, unknown>;
  if (data.error) {
    const detail = extractErrorMessage(JSON.stringify(data));
    throw new AiProviderError(
      `${provider} returned an error: ${detail || 'unknown error'}`,
      502,
      'upstream_error',
      provider,
    );
  }

  const choices = Array.isArray(data.choices) ? data.choices : [];
  const choice = choices[0];
  const choiceRecord =
    choice && typeof choice === 'object'
      ? (choice as Record<string, unknown>)
      : null;
  const messageRecord =
    choiceRecord?.message &&
    typeof choiceRecord.message === 'object'
      ? (choiceRecord.message as Record<string, unknown>)
      : null;
  const content = messageRecord?.content ?? choiceRecord?.content;

  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const partText = (part as { text?: unknown }).text;
          if (typeof partText === 'string') return partText;
        }
        return '';
      })
      .join('');
  }

  if (!text.trim()) {
    const detail = describeEmptyOpenAiChoice(choiceRecord, messageRecord);
    throw new AiProviderError(
      `${provider} returned an empty chat response${detail}.`,
      502,
      'upstream_error',
      provider,
    );
  }
  return text;
}

function extractGeminiChatText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    throw new AiProviderError(
      'gemini returned an unexpected response.',
      502,
      'upstream_error',
      'gemini',
    );
  }
  const data = payload as Record<string, unknown>;
  if (data.error) {
    const detail = extractErrorMessage(JSON.stringify(data));
    throw new AiProviderError(
      `gemini returned an error: ${detail || 'unknown error'}`,
      502,
      'upstream_error',
      'gemini',
    );
  }

  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const first = candidates[0];
  const firstRecord =
    first && typeof first === 'object'
      ? (first as Record<string, unknown>)
      : null;
  const contentRecord =
    firstRecord?.content && typeof firstRecord.content === 'object'
      ? (firstRecord.content as Record<string, unknown>)
      : null;
  const parts = Array.isArray(contentRecord?.parts)
    ? (contentRecord!.parts as unknown[])
    : [];

  const textParts: Array<{ text: string; thought: boolean }> = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const record = part as { text?: unknown; thought?: unknown };
    if (typeof record.text === 'string') {
      textParts.push({ text: record.text, thought: record.thought === true });
    }
  }
  const visibleText = textParts
    .filter((part) => !part.thought)
    .map((part) => part.text)
    .join('');
  const text = visibleText.trim()
    ? visibleText
    : textParts.map((part) => part.text).join('');

  if (!text.trim()) {
    const feedback =
      data.promptFeedback && typeof data.promptFeedback === 'object'
        ? (data.promptFeedback as Record<string, unknown>)
        : null;
    const details: string[] = [];
    if (typeof feedback?.blockReason === 'string' && feedback.blockReason.trim()) {
      details.push(`blocked: ${feedback.blockReason.trim()}`);
    }
    const finishReason = firstRecord?.finishReason;
    if (typeof finishReason === 'string' && finishReason.trim()) {
      details.push(`finish_reason: ${finishReason.trim()}`);
    }
    const reason = details.length > 0 ? ` (${details.join('; ')})` : '';
    throw new AiProviderError(
      `gemini returned an empty chat response${reason}.`,
      502,
      'upstream_error',
      'gemini',
    );
  }
  return text;
}

function extractAnthropicChatText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    throw new AiProviderError(
      'anthropic returned an unexpected response.',
      502,
      'upstream_error',
      'anthropic',
    );
  }
  const data = payload as Record<string, unknown>;
  if (data.error) {
    const detail = extractErrorMessage(JSON.stringify(data));
    throw new AiProviderError(
      `anthropic returned an error: ${detail || 'unknown error'}`,
      502,
      'upstream_error',
      'anthropic',
    );
  }

  const blocks = Array.isArray(data.content) ? data.content : [];
  const text = blocks
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const record = block as Record<string, unknown>;
      return record.type === 'text' && typeof record.text === 'string'
        ? record.text
        : '';
    })
    .join('');

  if (!text.trim()) {
    const details: string[] = [];
    if (typeof data.stop_reason === 'string' && data.stop_reason.trim()) {
      details.push(`stop_reason: ${data.stop_reason.trim()}`);
    }
    const hasReasoning = blocks.some((block) => {
      if (!block || typeof block !== 'object') return false;
      const type = (block as Record<string, unknown>).type;
      return type === 'thinking' || type === 'redacted_thinking';
    });
    if (hasReasoning) {
      details.push('reasoning present but no final content');
    }
    const reason = details.length > 0 ? ` (${details.join('; ')})` : '';
    throw new AiProviderError(
      `anthropic returned no text content${reason}.`,
      502,
      'upstream_error',
      'anthropic',
    );
  }
  return text;
}

// ── OpenAI-compatible request builder ────────────────────────────────────────

function buildOpenAiCompatibleBody(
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

// ── OpenAI ───────────────────────────────────────────────────────────────────

async function listOpenAiModels(): Promise<string[]> {
  const key = requireEnv('openai', 'OPENAI_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'openai',
    envVar: 'OPENAI_API_KEY',
    url: `${OPENAI_BASE_URL}/models`,
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    timeoutMs: MODELS_TIMEOUT_MS,
  });
  return filterOpenAiModelIds(extractDataModelIds(payload));
}

async function openAiChatCompletion(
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
    body: buildOpenAiCompatibleBody(options, options.model),
    timeoutMs: CHAT_TIMEOUT_MS,
  });
  return extractOpenAiChatText(payload, 'openai');
}

// ── Gemini (native generateContent API) ──────────────────────────────────────

async function listGeminiModels(): Promise<string[]> {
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

async function geminiChatCompletion(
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

// ── Groq ─────────────────────────────────────────────────────────────────────

async function listGroqModels(): Promise<string[]> {
  const key = requireEnv('groq', 'GROQ_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'groq',
    envVar: 'GROQ_API_KEY',
    url: `${GROQ_BASE_URL}/models`,
    method: 'GET',
    headers: { Authorization: `Bearer ${key}` },
    timeoutMs: MODELS_TIMEOUT_MS,
  });
  return filterGroqModelIds(extractDataModelIds(payload));
}

async function groqChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('groq', 'GROQ_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'groq',
    envVar: 'GROQ_API_KEY',
    url: `${GROQ_BASE_URL}/chat/completions`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: buildOpenAiCompatibleBody(options, options.model, 2_048),
    timeoutMs: CHAT_TIMEOUT_MS,
  });
  return extractOpenAiChatText(payload, 'groq');
}

// ── Anthropic (Messages API) ─────────────────────────────────────────────────

async function listAnthropicModels(): Promise<string[]> {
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

async function anthropicChatCompletion(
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
  });
  return extractAnthropicChatText(payload);
}

// ── OpenCode Go (via the backend's own proxy route) ──────────────────────────

async function listOpenCodeGoModels(): Promise<string[]> {
  requireEnv('opencode-go', 'OPENCODE_GO_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'opencode-go',
    envVar: 'OPENCODE_GO_API_KEY',
    url: `${getSelfBaseUrl()}/api/ai/opencode-go/v1/models`,
    method: 'GET',
    headers: {
      'x-bricks-session': OPENCODE_GO_SESSION_ID,
    },
    timeoutMs: MODELS_TIMEOUT_MS,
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

async function openCodeGoChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  requireEnv('opencode-go', 'OPENCODE_GO_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'opencode-go',
    envVar: 'OPENCODE_GO_API_KEY',
    url: `${getSelfBaseUrl()}/api/ai/opencode-go/v1/chat/completions`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-bricks-session': OPENCODE_GO_SESSION_ID,
    },
    body: buildOpenAiCompatibleBody(options, options.model),
    timeoutMs: CHAT_TIMEOUT_MS,
  });
  return extractOpenAiChatText(payload, 'opencode-go');
}

// ── Waterfall (in-process runWaterfall) ──────────────────────────────────────

function isWaterfallConfigured(): boolean {
  return SORTED_PROVIDERS.some(isWaterfallProviderConfigured);
}

async function waterfallChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  if (!isWaterfallConfigured()) {
    throw new AiProviderError(
      'No waterfall providers are configured. Set at least one provider API key in api/bricks-api/.env.local.',
      400,
      'configuration_error',
      'waterfall',
    );
  }

  const reasoning = isReasoningModelId(options.model);
  const maxTokens =
    options.maxTokens ??
    (reasoning
      ? DEFAULT_REASONING_MAX_TOKENS
      : DEFAULT_NON_REASONING_MAX_TOKENS);
  const body = {
    model: options.model,
    messages: options.messages.map(toOpenAiMessage),
    ...(usesMaxCompletionTokensField(options.model)
      ? { max_completion_tokens: maxTokens }
      : { max_tokens: maxTokens }),
    ...(typeof options.temperature === 'number' &&
    Number.isFinite(options.temperature)
      ? { temperature: options.temperature }
      : {}),
    ...(options.responseSchema || options.jsonMode
      ? { response_format: { type: 'json_object' } }
      : {}),
  };

  const result = await runWaterfall(body);
  if (isWaterfallError(result)) {
    const error = result.error;
    if (error.type === 'no_providers_configured') {
      throw new AiProviderError(
        'No waterfall providers are configured. Set at least one provider API key in api/bricks-api/.env.local.',
        400,
        'configuration_error',
        'waterfall',
      );
    }
    if (error.type === 'model_not_found') {
      throw new AiProviderError(
        error.message,
        400,
        'invalid_request_error',
        'waterfall',
      );
    }
    throw new AiProviderError(
      error.message,
      502,
      'upstream_error',
      'waterfall',
    );
  }

  return extractOpenAiChatText(result.response, 'waterfall');
}

// ── Ollama (OpenAI-compatible local endpoint) ────────────────────────────────

async function listOllamaModels(): Promise<string[]> {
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

async function ollamaChatCompletion(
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
      `Unknown AI provider "${String(id)}". Supported providers: ${AI_PROVIDER_IDS.join(', ')}.`,
      400,
      'invalid_request_error',
    );
  }
  return adapters[normalized as AIProviderId];
}

export function listProviders(): readonly ProviderAdapter[] {
  return AI_PROVIDERS;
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

export async function listModels(providerId: string): Promise<string[]> {
  return getProvider(providerId).listModels();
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
  const { provider: _providerId, ...options } = request;
  return provider.chatCompletion(options);
}
