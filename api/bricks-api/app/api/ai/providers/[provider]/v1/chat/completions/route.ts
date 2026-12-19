/**
 * POST /api/ai/providers/[provider]/v1/chat/completions
 *
 * Minimal OpenAI-compatible non-streaming gateway built on the shared
 * chatCompletion layer. Accepts standard `{ model, messages, max_tokens /
 * max_completion_tokens, temperature, response_format }` and returns an
 * OpenAI-shaped chat.completion object.
 */

import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  AiProviderError,
  chatCompletion,
  getProvider,
  type ChatMessage,
} from '@/lib/ai-providers';

export const runtime = 'nodejs';

const MAX_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 32_000;
const MAX_TOTAL_CONTENT_CHARS = 128_000;
const MAX_MODEL_CHARS = 200;
const MAX_TOKENS_LIMIT = 100_000;
const MAX_TEMPERATURE = 2;
const MAX_RESPONSE_SCHEMA_CHARS = 32_000;
const MAX_RESPONSE_SCHEMA_DEPTH = 16;
const MAX_REQUEST_BODY_BYTES = 1_048_576;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-bricks-session',
};

interface RouteContext {
  params: Promise<{ provider: string }>;
}

interface ParsedResponseFormat {
  responseSchema?: Record<string, unknown>;
  jsonMode?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exceedsMaxJsonDepth(value: unknown, depth = 1): boolean {
  if (Array.isArray(value)) {
    if (depth > MAX_RESPONSE_SCHEMA_DEPTH) return true;
    return value.some((entry) => exceedsMaxJsonDepth(entry, depth + 1));
  }
  if (isRecord(value)) {
    if (depth > MAX_RESPONSE_SCHEMA_DEPTH) return true;
    return Object.values(value).some((entry) =>
      exceedsMaxJsonDepth(entry, depth + 1),
    );
  }
  return false;
}

function jsonError(status: number, message: string, type: string): NextResponse {
  return NextResponse.json(
    { error: { message, type } },
    { status, headers: corsHeaders },
  );
}

function normalizeMessageContent(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return null;
  const parts: string[] = [];
  for (const part of raw) {
    if (typeof part === 'string') {
      parts.push(part);
    } else if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    } else {
      return null;
    }
  }
  return parts.join('');
}

function normalizeMessages(raw: unknown): ChatMessage[] | string {
  if (!Array.isArray(raw) || raw.length === 0) {
    return "Missing required field: 'messages'";
  }
  if (raw.length > MAX_MESSAGES) {
    return `messages must contain at most ${MAX_MESSAGES} entries.`;
  }
  const messages: ChatMessage[] = [];
  let totalChars = 0;
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!isRecord(entry)) return `messages[${i}] must be an object.`;
    const role = entry.role === 'developer' ? 'system' : entry.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      return `messages[${i}].role must be system, user, assistant, or developer.`;
    }
    const content = normalizeMessageContent(entry.content);
    if (content === null) {
      return `messages[${i}].content must be a string or text content parts.`;
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return `messages[${i}].content must be at most ${MAX_MESSAGE_CHARS} characters.`;
    }
    totalChars += content.length;
    if (totalChars > MAX_TOTAL_CONTENT_CHARS) {
      return `Total message content must be at most ${MAX_TOTAL_CONTENT_CHARS} characters.`;
    }
    messages.push({ role, content });
  }
  return messages;
}

function parseResponseFormat(raw: unknown): ParsedResponseFormat | string {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) return 'response_format must be an object.';
  const type = raw.type;
  if (type === undefined || type === 'text') return {};
  if (type === 'json_object') return { jsonMode: true };
  if (type === 'json_schema') {
    const jsonSchema = isRecord(raw.json_schema) ? raw.json_schema : null;
    const schema = jsonSchema && isRecord(jsonSchema.schema)
      ? jsonSchema.schema
      : isRecord(raw.schema)
        ? raw.schema
        : null;
    if (!schema) {
      return 'response_format.json_schema.schema must be an object.';
    }
    if (schema.type !== 'object') {
      return 'response_format.json_schema.schema.type must be "object".';
    }
    if (exceedsMaxJsonDepth(schema)) {
      return `response_format.json_schema.schema must have a nesting depth of at most ${MAX_RESPONSE_SCHEMA_DEPTH}.`;
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(schema);
    } catch {
      return 'response_format.json_schema.schema must be valid JSON.';
    }
    if (serialized.length > MAX_RESPONSE_SCHEMA_CHARS) {
      return `response_format.json_schema.schema must be at most ${MAX_RESPONSE_SCHEMA_CHARS} characters when serialized.`;
    }
    return { responseSchema: schema };
  }
  return 'response_format.type must be text, json_object, or json_schema.';
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { provider: rawProvider } = await context.params;
  const providerId = rawProvider?.trim().toLowerCase() ?? '';

  let provider;
  try {
    provider = getProvider(providerId);
  } catch (error) {
    if (error instanceof AiProviderError) {
      return jsonError(error.status, error.message, error.type);
    }
    throw error;
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REQUEST_BODY_BYTES) {
      return jsonError(
        400,
        `Request body must be at most ${MAX_REQUEST_BODY_BYTES} bytes.`,
        'invalid_request_error',
      );
    }
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonError(400, 'Invalid JSON body', 'invalid_request_error');
  }
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_REQUEST_BODY_BYTES) {
    return jsonError(
      400,
      `Request body must be at most ${MAX_REQUEST_BODY_BYTES} bytes.`,
      'invalid_request_error',
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonError(400, 'Invalid JSON body', 'invalid_request_error');
  }
  if (!isRecord(body)) {
    return jsonError(400, 'Request body must be a JSON object.', 'invalid_request_error');
  }

  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model) {
    return jsonError(400, "Missing required field: 'model'", 'invalid_request_error');
  }
  if (model.length > MAX_MODEL_CHARS) {
    return jsonError(
      400,
      `model must be at most ${MAX_MODEL_CHARS} characters.`,
      'invalid_request_error',
    );
  }

  const messages = normalizeMessages(body.messages);
  if (typeof messages === 'string') {
    return jsonError(400, messages, 'invalid_request_error');
  }

  let maxTokens: number | undefined;
  const rawMax =
    body.max_completion_tokens !== undefined && body.max_completion_tokens !== null
      ? body.max_completion_tokens
      : body.max_tokens;
  if (rawMax !== undefined && rawMax !== null) {
    if (
      typeof rawMax !== 'number' ||
      !Number.isFinite(rawMax) ||
      !Number.isInteger(rawMax) ||
      rawMax < 1 ||
      rawMax > MAX_TOKENS_LIMIT
    ) {
      return jsonError(
        400,
        `max_tokens/max_completion_tokens must be an integer between 1 and ${MAX_TOKENS_LIMIT}.`,
        'invalid_request_error',
      );
    }
    maxTokens = rawMax;
  }

  let temperature: number | undefined;
  if (body.temperature !== undefined && body.temperature !== null) {
    if (
      typeof body.temperature !== 'number' ||
      !Number.isFinite(body.temperature) ||
      body.temperature < 0 ||
      body.temperature > MAX_TEMPERATURE
    ) {
      return jsonError(
        400,
        `temperature must be a number between 0 and ${MAX_TEMPERATURE}.`,
        'invalid_request_error',
      );
    }
    temperature = body.temperature;
  }

  const responseFormat = parseResponseFormat(body.response_format);
  if (typeof responseFormat === 'string') {
    return jsonError(400, responseFormat, 'invalid_request_error');
  }

  try {
    const content = await chatCompletion({
      provider: provider.id,
      model,
      messages,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(responseFormat.responseSchema
        ? { responseSchema: responseFormat.responseSchema }
        : {}),
      ...(responseFormat.jsonMode ? { jsonMode: true } : {}),
      signal: request.signal,
    });

    return NextResponse.json(
      {
        id: `chatcmpl-${randomUUID()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop',
          },
        ],
      },
      { status: 200, headers: corsHeaders },
    );
  } catch (error) {
    if (error instanceof AiProviderError) {
      return jsonError(error.status, error.message, error.type);
    }
    console.error(`[ai/providers/chat] ${provider.id} failed unexpectedly`);
    return jsonError(502, 'Chat completion failed.', 'upstream_error');
  }
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
