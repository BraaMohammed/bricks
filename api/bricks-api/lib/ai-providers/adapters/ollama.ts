/**
 * Ollama adapter (OpenAI-compatible local endpoint).
 */

import { collectEnvSecrets, redactErrorDetail, stripControlChars } from '../../redact';
import {
  CHAT_TIMEOUT_MS,
  ENV_VARS,
  MODELS_TIMEOUT_MS,
  getOllamaBaseUrl,
} from '../config';
import { filterOllamaModelIds } from '../filters';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import { AiProviderError, type ChatCompletionOptions } from '../types';

const MAX_BASE_URL_DISPLAY_CHARS = 200;
const MAX_OLLAMA_ERROR_DETAIL_CHARS = 300;
const EMBEDDED_URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;

function safeDecodeUrlPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function dedupeSecrets(secrets: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function appendSecretValue(
  secrets: string[],
  value: string | null | undefined,
  minLength = 3,
): void {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (trimmed.length < minLength) return;
  secrets.push(trimmed);
  const encoded = encodeURIComponent(trimmed);
  if (encoded !== trimmed) secrets.push(encoded);
  const decoded = safeDecodeUrlPart(trimmed);
  if (decoded !== trimmed && decoded.trim().length >= minLength) {
    const trimmedDecoded = decoded.trim();
    secrets.push(trimmedDecoded);
    const encodedDecoded = encodeURIComponent(trimmedDecoded);
    if (encodedDecoded !== trimmedDecoded) secrets.push(encodedDecoded);
  }
}

/**
 * Collects OLLAMA_BASE_URL plus its URL userinfo, query values and fragment
 * as redaction secrets so provider fetch errors cannot echo credentials even
 * when Node normalizes or decodes them differently.
 */
function collectOllamaBaseUrlSecrets(
  baseUrl?: string,
): string[] {
  const secrets = collectEnvSecrets([ENV_VARS.ollama]);
  const raw = (baseUrl ?? process.env[ENV_VARS.ollama] ?? '').trim();
  if (!raw) return dedupeSecrets(secrets);
  const add = (value: string | null | undefined): void =>
    appendSecretValue(secrets, value);

  add(raw);
  try {
    const url = new URL(raw);
    const username = safeDecodeUrlPart(url.username);
    const password = safeDecodeUrlPart(url.password);
    if (password) {
      add(url.password);
      add(password);
      add(url.username ? `${url.username}:${url.password}` : url.password);
      add(username ? `${username}:${password}` : password);
    } else if (username) {
      add(url.username);
      add(username);
    }
    for (const value of url.searchParams.values()) {
      add(value);
    }
    const fragment = url.hash.replace(/^#/, '');
    if (fragment) {
      add(fragment);
      add(safeDecodeUrlPart(fragment));
    }
  } catch {
    const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const queryIndex = withoutScheme.indexOf('?');
    const fragmentIndex = withoutScheme.indexOf('#');
    const candidateIndexes = [queryIndex, fragmentIndex].filter(
      (index) => index >= 0,
    );
    const authorityEnd =
      candidateIndexes.length > 0
        ? Math.min(...candidateIndexes)
        : withoutScheme.length;
    const authority = withoutScheme.slice(0, authorityEnd);
    const atIndex = authority.lastIndexOf('@');
    if (atIndex >= 0) {
      const userinfo = authority.slice(0, atIndex);
      add(userinfo);
      add(safeDecodeUrlPart(userinfo));
      const colon = userinfo.indexOf(':');
      if (colon >= 0) {
        const user = userinfo.slice(0, colon);
        const pass = userinfo.slice(colon + 1);
        add(user);
        add(safeDecodeUrlPart(user));
        add(pass);
        add(safeDecodeUrlPart(pass));
      }
    }
    const queryStart = withoutScheme.indexOf('?');
    if (queryStart >= 0) {
      const hashIndex = withoutScheme.indexOf('#', queryStart);
      const query = withoutScheme.slice(
        queryStart + 1,
        hashIndex >= 0 ? hashIndex : undefined,
      );
      for (const pair of query.split('&')) {
        const eq = pair.indexOf('=');
        const value = eq >= 0 ? pair.slice(eq + 1) : pair;
        add(value);
        add(safeDecodeUrlPart(value));
      }
    }
    const hashStart = withoutScheme.indexOf('#');
    if (hashStart >= 0) {
      const fragment = withoutScheme.slice(hashStart + 1);
      add(fragment);
      add(safeDecodeUrlPart(fragment));
    }
  }
  return dedupeSecrets(secrets);
}

/**
 * Strips credentials, query tokens, fragments and control characters before
 * a configured Ollama base URL appears in an error message.
 */
function sanitizeOllamaBaseUrlForError(baseUrl: string): string {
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
    sanitized === baseUrl ? [] : collectEnvSecrets([ENV_VARS.ollama]);
  const redacted = stripControlChars(
    redactErrorDetail(sanitized, secrets),
  );
  return redacted.length > MAX_BASE_URL_DISPLAY_CHARS
    ? `${redacted.slice(0, MAX_BASE_URL_DISPLAY_CHARS - 3)}...`
    : redacted;
}

function sanitizeOllamaErrorMessage(
  message: string,
  baseUrl: string,
): string {
  const safeUrls = message.replace(EMBEDDED_URL_PATTERN, (candidate) =>
    sanitizeOllamaBaseUrlForError(candidate),
  );
  const secrets = collectOllamaBaseUrlSecrets(baseUrl);
  const redacted = stripControlChars(redactErrorDetail(safeUrls, secrets));
  return redacted.slice(0, MAX_OLLAMA_ERROR_DETAIL_CHARS);
}

function addOllamaHint(error: unknown, baseUrl: string): unknown {
  if (error instanceof AiProviderError) {
    const safeBaseUrl = sanitizeOllamaBaseUrlForError(baseUrl);
    const safeMessage = sanitizeOllamaErrorMessage(error.message, baseUrl);
    return new AiProviderError(
      `${safeMessage}. Make sure Ollama is running at ${safeBaseUrl} or set ${ENV_VARS.ollama} in api/bricks-api/.env.local.`,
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
    envVar: ENV_VARS.ollama,
    secrets: collectOllamaBaseUrlSecrets(baseUrl),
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
    envVar: ENV_VARS.ollama,
    secrets: collectOllamaBaseUrlSecrets(baseUrl),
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
