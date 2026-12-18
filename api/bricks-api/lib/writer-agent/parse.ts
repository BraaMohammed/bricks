/**
 * Lenient parsing of writer and reviewer model output.
 *
 * Models occasionally wrap JSON in fences or add a thinking prefix despite the
 * prompt. We extract the first balanced JSON object and keep the legacy raw
 * text fallback for the writer message.
 */

import { AiProviderError } from '../ai-providers/types';

export interface RoleplayFeedback {
  approved: boolean;
  score: number;
  feedback: string;
}

function stripThinkBlocks(text: string): string {
  return text
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .trim();
}

function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not valid JSON — caller tries the next candidate.
  }
  return null;
}

function parseBalancedAt(
  text: string,
  start: number,
): Record<string, unknown> | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return tryParseObject(text.slice(start, i + 1));
      }
    }
  }
  return null;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const text = stripThinkBlocks(raw);
  if (!text) return null;

  const whole = tryParseObject(text);
  if (whole) return whole;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParseObject(fenced[1].trim());
    if (parsed) return parsed;
  }

  for (
    let start = text.indexOf('{');
    start !== -1;
    start = text.indexOf('{', start + 1)
  ) {
    const parsed = parseBalancedAt(text, start);
    if (parsed) return parsed;
  }
  return null;
}

export function parseWriterMessage(raw: string): string {
  const parsed = extractJsonObject(raw);
  if (parsed) {
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
    throw new AiProviderError(
      'The writer response did not include a non-empty "message" field.',
      502,
      'upstream_error',
    );
  }

  const fallback = stripThinkBlocks(raw);
  if (fallback) return fallback;
  throw new AiProviderError(
    'The writer returned an empty message.',
    502,
    'upstream_error',
  );
}

export function parseRoleplayFeedback(raw: string): RoleplayFeedback {
  const parsed = extractJsonObject(raw);
  if (!parsed) {
    return {
      approved: false,
      score: 5,
      feedback:
        stripThinkBlocks(raw) || 'Reviewer response could not be parsed as JSON.',
    };
  }

  const approved = parsed.approved === true || parsed.approved === 'true';
  const rawScore =
    typeof parsed.score === 'number' ? parsed.score : Number(parsed.score);
  const score = Number.isFinite(rawScore)
    ? Math.min(10, Math.max(1, rawScore))
    : 5;
  const feedback =
    typeof parsed.feedback === 'string' && parsed.feedback.trim()
      ? parsed.feedback.trim()
      : 'No feedback provided.';

  return { approved, score, feedback };
}
