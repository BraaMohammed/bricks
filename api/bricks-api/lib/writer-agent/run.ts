/**
 * Server-side AI Writer Agent loop.
 *
 * The writer drafts a message from the user's instructions and resolved row
 * tags. When roleplay is enabled, a reviewer roleplays the lead prospect,
 * scoring and approving each attempt; the writer sees feedback from every
 * previous round. With roleplay disabled there is a single writer pass and no
 * reviewer call. Logs contain only iteration/provider/model/score/length
 * metadata — never row data, instructions, message content, or keys.
 */

import {
  AiProviderError,
  chatCompletion,
  getProvider,
  isReasoningModelId,
  type AIProviderId,
} from '../ai-providers';
import { parseRoleplayFeedback, parseWriterMessage } from './parse';
import {
  buildRoleplayPrompt,
  buildWriterPrompt,
  resolveRowTags,
  ROLEPLAY_RESPONSE_SCHEMA,
  WRITER_RESPONSE_SCHEMA,
  type FeedbackRound,
  type RowData,
} from './prompts';

export interface WriterAgentConfigInput {
  creatorProvider: string;
  roleplayProvider?: string;
  messageCreatorModel: string;
  leadRoleplayModel?: string;
  messageCreatorThinking?: boolean;
  leadRoleplayThinking?: boolean;
  messageCreatorInstructions?: string;
  leadRoleplayInstructions?: string;
  maxIterations?: number;
  roleplayEnabled?: boolean;
  roleplayPromptEnabled?: boolean;
}

export interface WriterAgentRequestBody {
  config: WriterAgentConfigInput;
  row: RowData;
}

export interface WriterAgentRunOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
}

export interface WriterAgentResult {
  message: string;
  approved: boolean;
  iterations: number;
}

interface SharedWriterAgentConfig {
  creatorProvider: AIProviderId;
  messageCreatorModel: string;
  messageCreatorThinking: boolean;
  leadRoleplayThinking: boolean;
  messageCreatorInstructions: string;
  roleplayInstructions: string;
  maxIterations: number;
}

interface RoleplayEnabledWriterAgentConfig extends SharedWriterAgentConfig {
  roleplayEnabled: true;
  roleplayProvider: AIProviderId;
  leadRoleplayModel: string;
}

interface RoleplayDisabledWriterAgentConfig extends SharedWriterAgentConfig {
  roleplayEnabled: false;
  roleplayProvider: null;
  leadRoleplayModel: null;
}

type NormalizedWriterAgentConfig =
  | RoleplayEnabledWriterAgentConfig
  | RoleplayDisabledWriterAgentConfig;

const DEFAULT_MAX_ITERATIONS = 5;
const MAX_ITERATIONS = 10;
const MAX_INSTRUCTION_CHARS = 20_000;
const MAX_ROW_KEYS = 200;
const MAX_ROW_KEY_CHARS = 200;
const MAX_ROW_STRING_CHARS = 10_000;
const MAX_MODEL_CHARS = 200;
const MAX_PROVIDER_ID_CHARS = 64;
// Route maxDuration is 300s; leave a margin to return a clean error.
export const WRITER_AGENT_DEADLINE_MS = 290_000;

function invalid(message: string): never {
  throw new AiProviderError(message, 400, 'invalid_request_error');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRow(raw: unknown): RowData {
  if (!isRecord(raw)) {
    invalid("Request body must include a 'row' object.");
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_ROW_KEYS) {
    invalid(`row must have at most ${MAX_ROW_KEYS} keys.`);
  }
  const row: RowData = {};
  for (const [key, value] of entries) {
    if (key.length > MAX_ROW_KEY_CHARS) {
      invalid(`row keys must be at most ${MAX_ROW_KEY_CHARS} characters.`);
    }
    if (typeof value === 'string' && value.length > MAX_ROW_STRING_CHARS) {
      invalid(
        `row.${key} must be at most ${MAX_ROW_STRING_CHARS} characters.`,
      );
    }
    if (
      value === undefined ||
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      row[key] = value;
    } else {
      invalid(`row.${key} must be a string, number, boolean, or null.`);
    }
  }
  return row;
}

function readOptionalString(value: unknown, field: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    invalid(`${field} must be a string.`);
  }
  if (value.length > MAX_INSTRUCTION_CHARS) {
    invalid(`${field} must be at most ${MAX_INSTRUCTION_CHARS} characters.`);
  }
  return value;
}

function resolveInstructionTags(
  template: string,
  row: RowData,
  field: string,
): string {
  const resolved = resolveRowTags(template, row);
  if (resolved.length > MAX_INSTRUCTION_CHARS) {
    invalid(
      `${field} must be at most ${MAX_INSTRUCTION_CHARS} characters after resolving row tags.`,
    );
  }
  return resolved;
}

function readOptionalBoolean(
  value: unknown,
  field: string,
  fallback: boolean,
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    invalid(`${field} must be a boolean.`);
  }
  return value;
}

function requireProvider(value: unknown, field: string): AIProviderId {
  if (typeof value !== 'string' || !value.trim()) {
    invalid(`${field} is required.`);
  }
  const provider = value.trim();
  if (provider.length > MAX_PROVIDER_ID_CHARS) {
    invalid(
      `${field} must be at most ${MAX_PROVIDER_ID_CHARS} characters.`,
    );
  }
  return getProvider(provider).id;
}

function requireModel(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    invalid(`${field} is required.`);
  }
  const model = value.trim();
  if (model.length > MAX_MODEL_CHARS) {
    invalid(`${field} must be at most ${MAX_MODEL_CHARS} characters.`);
  }
  return model;
}

function parseConfig(
  raw: Record<string, unknown>,
  row: RowData,
): NormalizedWriterAgentConfig {
  const roleplayEnabled = readOptionalBoolean(
    raw.roleplayEnabled,
    'config.roleplayEnabled',
    true,
  );

  let maxIterations = DEFAULT_MAX_ITERATIONS;
  if (raw.maxIterations !== undefined && raw.maxIterations !== null) {
    if (
      typeof raw.maxIterations !== 'number' ||
      !Number.isFinite(raw.maxIterations) ||
      !Number.isInteger(raw.maxIterations) ||
      raw.maxIterations < 1 ||
      raw.maxIterations > MAX_ITERATIONS
    ) {
      invalid(
        `config.maxIterations must be a positive integer between 1 and ${MAX_ITERATIONS}.`,
      );
    }
    maxIterations = raw.maxIterations;
  }

  const creatorProvider = requireProvider(
    raw.creatorProvider,
    'config.creatorProvider',
  );
  const messageCreatorModel = requireModel(
    raw.messageCreatorModel,
    'config.messageCreatorModel',
  );

  const rawCreatorInstructions = readOptionalString(
    raw.messageCreatorInstructions,
    'config.messageCreatorInstructions',
  );
  const rawLeadInstructions = readOptionalString(
    raw.leadRoleplayInstructions,
    'config.leadRoleplayInstructions',
  );
  const resolvedCreatorInstructions = resolveInstructionTags(
    rawCreatorInstructions,
    row,
    'config.messageCreatorInstructions',
  );
  const resolvedLeadInstructions = resolveInstructionTags(
    rawLeadInstructions,
    row,
    'config.leadRoleplayInstructions',
  );

  const roleplayPromptEnabled = readOptionalBoolean(
    raw.roleplayPromptEnabled,
    'config.roleplayPromptEnabled',
    resolvedLeadInstructions.trim().length > 0,
  );
  const useCustomRoleplayPrompt =
    roleplayEnabled &&
    roleplayPromptEnabled &&
    resolvedLeadInstructions.trim().length > 0;

  const shared = {
    creatorProvider,
    messageCreatorModel,
    messageCreatorThinking: raw.messageCreatorThinking === true,
    leadRoleplayThinking: raw.leadRoleplayThinking === true,
    messageCreatorInstructions: resolvedCreatorInstructions.trim()
      ? resolvedCreatorInstructions
      : 'No additional instructions.',
    roleplayInstructions: useCustomRoleplayPrompt
      ? resolvedLeadInstructions
      : 'No additional instructions.',
  };

  if (!roleplayEnabled) {
    return {
      ...shared,
      roleplayEnabled: false,
      roleplayProvider: null,
      leadRoleplayModel: null,
      maxIterations: 1,
    };
  }

  const roleplayProvider = requireProvider(
    raw.roleplayProvider,
    'config.roleplayProvider',
  );
  const leadRoleplayModel = requireModel(
    raw.leadRoleplayModel,
    'config.leadRoleplayModel',
  );

  return {
    ...shared,
    roleplayEnabled: true,
    roleplayProvider,
    leadRoleplayModel,
    maxIterations,
  };
}

export function prepareWriterAgentRequest(body: unknown): {
  config: NormalizedWriterAgentConfig;
  row: RowData;
} {
  if (!isRecord(body)) {
    invalid("Request body must be a JSON object with 'config' and 'row'.");
  }
  if (!isRecord(body.config)) {
    invalid("Request body must include a 'config' object.");
  }
  const row = parseRow(body.row);
  const config = parseConfig(body.config, row);
  return { config, row };
}

const WRITER_AGENT_REASONING_MAX_TOKENS = 25_000;
const WRITER_AGENT_DEFAULT_MAX_TOKENS = 4_096;

export function maxTokensForModel(model: string): number {
  return isReasoningModelId(model)
    ? WRITER_AGENT_REASONING_MAX_TOKENS
    : WRITER_AGENT_DEFAULT_MAX_TOKENS;
}

function defaultTemperature(provider: AIProviderId): number | undefined {
  return provider === 'gemini' || provider === 'groq' ? 0.7 : undefined;
}

function abortedError(): AiProviderError {
  return new AiProviderError(
    'Writer agent request was aborted.',
    502,
    'upstream_error',
  );
}

function deadlineExceededError(): AiProviderError {
  return new AiProviderError(
    'Writer agent deadline exceeded.',
    502,
    'upstream_error',
  );
}

interface WriterAgentRunControl {
  checkActive(): void;
  run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

function createRunControl(options: WriterAgentRunOptions): WriterAgentRunControl {
  const callerSignal = options.signal;
  const deadlineMs =
    typeof options.deadlineMs === 'number' &&
    Number.isFinite(options.deadlineMs)
      ? options.deadlineMs
      : WRITER_AGENT_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;
  let deadlineExceeded = false;

  const checkActive = (): void => {
    if (callerSignal?.aborted) throw abortedError();
    if (deadlineExceeded || Date.now() >= deadlineAt) {
      deadlineExceeded = true;
      throw deadlineExceededError();
    }
  };

  const run = async <T>(
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    checkActive();
    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = (): void => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const remainingMs = Math.max(0, deadlineAt - Date.now());
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, remainingMs);
    try {
      const result = await operation(controller.signal);
      checkActive();
      return result;
    } catch (error) {
      if (callerSignal?.aborted) throw abortedError();
      if (timedOut || deadlineExceeded || Date.now() >= deadlineAt) {
        deadlineExceeded = true;
        throw deadlineExceededError();
      }
      throw error;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };

  return { checkActive, run };
}

async function callWriter(
  config: NormalizedWriterAgentConfig,
  history: readonly FeedbackRound[],
  signal: AbortSignal,
): Promise<string> {
  const prompt = buildWriterPrompt(config.messageCreatorInstructions, history);
  const temperature = defaultTemperature(config.creatorProvider);
  const raw = await chatCompletion({
    provider: config.creatorProvider,
    model: config.messageCreatorModel,
    messages: [{ role: 'user', content: prompt }],
    maxTokens: maxTokensForModel(config.messageCreatorModel),
    thinking: config.messageCreatorThinking,
    responseSchema: WRITER_RESPONSE_SCHEMA,
    signal,
    ...(temperature !== undefined ? { temperature } : {}),
  });
  return parseWriterMessage(raw);
}

async function callReviewer(
  config: RoleplayEnabledWriterAgentConfig,
  message: string,
  signal: AbortSignal,
): Promise<{ approved: boolean; score: number; feedback: string }> {
  const prompt = buildRoleplayPrompt(config.roleplayInstructions, message);
  const temperature = defaultTemperature(config.roleplayProvider);
  const raw = await chatCompletion({
    provider: config.roleplayProvider,
    model: config.leadRoleplayModel,
    messages: [{ role: 'user', content: prompt }],
    maxTokens: maxTokensForModel(config.leadRoleplayModel),
    thinking: config.leadRoleplayThinking,
    responseSchema: ROLEPLAY_RESPONSE_SCHEMA,
    signal,
    ...(temperature !== undefined ? { temperature } : {}),
  });
  const feedback = parseRoleplayFeedback(raw);
  return {
    ...feedback,
    approved: feedback.approved && feedback.score >= 8,
  };
}

export async function runWriterAgent(
  body: unknown,
  options: WriterAgentRunOptions = {},
): Promise<WriterAgentResult> {
  const { config } = prepareWriterAgentRequest(body);
  const control = createRunControl(options);
  control.checkActive();
  const totalIterations = config.roleplayEnabled ? config.maxIterations : 1;

  console.log(
    `[writer-agent] start — writer=${config.creatorProvider}/${config.messageCreatorModel} reviewer=${
      config.roleplayEnabled
        ? `${config.roleplayProvider}/${config.leadRoleplayModel}`
        : 'disabled'
    } iterations=${totalIterations}`,
  );

  if (!config.roleplayEnabled) {
    const message = await control.run((signal) =>
      callWriter(config, [], signal),
    );
    console.log(
      `[writer-agent] iteration 1/1 — writer ${config.creatorProvider}/${config.messageCreatorModel} produced ${message.length} chars`,
    );
    console.log(
      `[writer-agent] complete — approved=false iterations=1 finalLength=${message.length}`,
    );
    return { message, approved: false, iterations: 1 };
  }

  const history: FeedbackRound[] = [];
  let currentMessage = '';
  let approved = false;
  let iterations = 0;

  for (let i = 1; i <= config.maxIterations; i++) {
    control.checkActive();
    iterations = i;
    currentMessage = await control.run((signal) =>
      callWriter(config, history, signal),
    );
    console.log(
      `[writer-agent] iteration ${i}/${config.maxIterations} — writer ${config.creatorProvider}/${config.messageCreatorModel} produced ${currentMessage.length} chars feedbackRounds=${history.length}`,
    );

    const feedback = await control.run((signal) =>
      callReviewer(config, currentMessage, signal),
    );
    console.log(
      `[writer-agent] iteration ${i}/${config.maxIterations} — reviewer ${config.roleplayProvider}/${config.leadRoleplayModel} approved=${feedback.approved} score=${feedback.score}/10`,
    );

    history.push({
      iteration: i,
      message: currentMessage,
      score: feedback.score,
      feedback: feedback.feedback,
    });
    approved = feedback.approved;
    if (approved) break;
  }

  console.log(
    `[writer-agent] complete — approved=${approved} iterations=${iterations} finalLength=${currentMessage.length}`,
  );
  return { message: currentMessage, approved, iterations };
}
