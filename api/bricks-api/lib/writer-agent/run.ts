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
  const row: RowData = {};
  for (const [key, value] of Object.entries(raw)) {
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
  return value;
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
  return getProvider(value.trim()).id;
}

function requireModel(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    invalid(`${field} is required.`);
  }
  return value.trim();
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
  const resolvedCreatorInstructions = resolveRowTags(
    rawCreatorInstructions,
    row,
  );
  const resolvedLeadInstructions = resolveRowTags(rawLeadInstructions, row);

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

async function callWriter(
  config: NormalizedWriterAgentConfig,
  history: readonly FeedbackRound[],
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
    ...(temperature !== undefined ? { temperature } : {}),
  });
  return parseWriterMessage(raw);
}

async function callReviewer(
  config: RoleplayEnabledWriterAgentConfig,
  message: string,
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
    ...(temperature !== undefined ? { temperature } : {}),
  });
  const feedback = parseRoleplayFeedback(raw);
  return {
    ...feedback,
    approved: feedback.approved && feedback.score >= 8,
  };
}

export async function runWriterAgent(body: unknown): Promise<WriterAgentResult> {
  const { config } = prepareWriterAgentRequest(body);
  const totalIterations = config.roleplayEnabled ? config.maxIterations : 1;

  console.log(
    `[writer-agent] start — writer=${config.creatorProvider}/${config.messageCreatorModel} reviewer=${
      config.roleplayEnabled
        ? `${config.roleplayProvider}/${config.leadRoleplayModel}`
        : 'disabled'
    } iterations=${totalIterations}`,
  );

  if (!config.roleplayEnabled) {
    const message = await callWriter(config, []);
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
    iterations = i;
    currentMessage = await callWriter(config, history);
    console.log(
      `[writer-agent] iteration ${i}/${config.maxIterations} — writer ${config.creatorProvider}/${config.messageCreatorModel} produced ${currentMessage.length} chars feedbackRounds=${history.length}`,
    );

    const feedback = await callReviewer(config, currentMessage);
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
