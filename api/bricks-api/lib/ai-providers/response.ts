/**
 * Response extractors for OpenAI-compatible, Gemini and Anthropic payloads.
 *
 * Empty or error payloads become AiProviderError with diagnostics that never
 * include credentials or request bodies.
 */

import { redactErrorDetail } from '../redact';
import { extractErrorMessage } from './http';
import { AiProviderError, type AIProviderId } from './types';

export function getModelList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data;
  if (Array.isArray(record.models)) return record.models;
  return [];
}

export function extractDataModelIds(payload: unknown): string[] {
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

const MAX_DIAGNOSTIC_DETAIL_CHARS = 200;

function redactedDiagnostic(
  value: string,
  secrets: readonly string[],
): string {
  return redactErrorDetail(value, secrets).slice(
    0,
    MAX_DIAGNOSTIC_DETAIL_CHARS,
  );
}

function describeEmptyOpenAiChoice(
  choiceRecord: Record<string, unknown> | null,
  messageRecord: Record<string, unknown> | null,
  secrets: readonly string[] = [],
): string {
  const details: string[] = [];
  const finishReason = choiceRecord?.finish_reason;
  if (typeof finishReason === 'string' && finishReason.trim()) {
    details.push(
      `finish_reason: ${redactedDiagnostic(finishReason.trim(), secrets)}`,
    );
  }
  const refusal = messageRecord?.refusal;
  if (typeof refusal === 'string' && refusal.trim()) {
    details.push(
      `refusal: ${redactedDiagnostic(refusal.trim(), secrets)}`,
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

export function extractOpenAiChatText(
  payload: unknown,
  provider: AIProviderId,
  secrets: readonly string[] = [],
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
    const detail = extractErrorMessage(JSON.stringify(data), secrets);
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
    const detail = describeEmptyOpenAiChoice(
      choiceRecord,
      messageRecord,
      secrets,
    );
    throw new AiProviderError(
      `${provider} returned an empty chat response${detail}.`,
      502,
      'upstream_error',
      provider,
    );
  }
  return text;
}

export function extractGeminiChatText(
  payload: unknown,
  secrets: readonly string[] = [],
): string {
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
    const detail = extractErrorMessage(JSON.stringify(data), secrets);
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

  if (!visibleText.trim()) {
    const feedback =
      data.promptFeedback && typeof data.promptFeedback === 'object'
        ? (data.promptFeedback as Record<string, unknown>)
        : null;
    const details: string[] = [];
    if (
      typeof feedback?.blockReason === 'string' &&
      feedback.blockReason.trim()
    ) {
      details.push(
        `blocked: ${redactedDiagnostic(feedback.blockReason.trim(), secrets)}`,
      );
    }
    const finishReason = firstRecord?.finishReason;
    if (typeof finishReason === 'string' && finishReason.trim()) {
      details.push(
        `finish_reason: ${redactedDiagnostic(finishReason.trim(), secrets)}`,
      );
    }
    if (textParts.some((part) => part.thought)) {
      details.push('reasoning present but no final content');
    }
    const reason = details.length > 0 ? ` (${details.join('; ')})` : '';
    throw new AiProviderError(
      `gemini returned an empty chat response${reason}.`,
      502,
      'upstream_error',
      'gemini',
    );
  }
  return visibleText;
}

export function extractAnthropicChatText(
  payload: unknown,
  secrets: readonly string[] = [],
): string {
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
    const detail = extractErrorMessage(JSON.stringify(data), secrets);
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
      details.push(
        `stop_reason: ${redactedDiagnostic(data.stop_reason.trim(), secrets)}`,
      );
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
