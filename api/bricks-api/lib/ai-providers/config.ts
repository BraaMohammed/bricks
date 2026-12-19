/**
 * Provider endpoints, env helpers and shared budgets for the AI provider layer.
 *
 * Keys are read from process.env on the server only; missing-key errors name
 * the env var to add in api/bricks-api/.env.local. Keys, request bodies and
 * row data are never logged.
 */

import { AiProviderError, type AIProviderId } from './types';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2026-10-21';
export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';

export const MODELS_TIMEOUT_MS = 20_000;
export const CHAT_TIMEOUT_MS = 120_000;

export const OPENCODE_GO_SESSION_ID = `bricks-ai-providers-${process.pid}`;
export const DEFAULT_NON_REASONING_MAX_TOKENS = 1_024;
export const DEFAULT_REASONING_MAX_TOKENS = 25_000;
export const DEFAULT_GEMINI_MAX_TOKENS = 2_048;
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 1_024;

export const ENV_VARS: Record<AIProviderId, string | null> = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GOOGLE_AI_STUDIO_API_KEY',
  groq: 'GROQ_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  'opencode-go': 'OPENCODE_GO_API_KEY',
  waterfall: null,
  ollama: 'OLLAMA_BASE_URL',
};

export function readEnv(envVar: string): string {
  return process.env[envVar]?.trim() ?? '';
}

export function requireEnv(provider: AIProviderId, envVar: string): string {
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
