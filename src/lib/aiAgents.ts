import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
import type { AIProvider } from './constants/aiModels';

export interface AgentConfig {
  creatorProvider: AIProvider;
  roleplayProvider: AIProvider;
  messageCreatorModel: string;
  leadRoleplayModel: string;
  messageCreatorThinking: boolean;
  leadRoleplayThinking: boolean;
  messageCreatorInstructions: string;
  leadRoleplayInstructions: string;
  maxIterations: number;
  roleplayEnabled?: boolean;
  roleplayPromptEnabled?: boolean;
}

type RowData = Record<string, string | number | boolean | null | undefined>;

interface WriterAgentResponse {
  message?: string;
  approved?: boolean;
  iterations?: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function tryParseRecord(source: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(source);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function findMatchingBrace(source: string, start: number): number {
  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function stripTrailingCommas(json: string): string {
  let output = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (inString) {
      output += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      output += ch;
      continue;
    }
    if (ch === ',') {
      let next = i + 1;
      while (next < json.length && /\s/.test(json[next])) next++;
      if (json[next] === '}' || json[next] === ']') continue;
    }
    output += ch;
  }
  return output;
}

function singleQuotedToJson(source: string): string | null {
  let output = '';
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch === "'") {
      let value = '';
      let closed = false;
      i++;
      while (i < source.length) {
        const c = source[i];
        if (c === '\\') {
          const next = source[i + 1];
          if (next === undefined) return null;
          if (next === 'n') value += '\n';
          else if (next === 'r') value += '\r';
          else if (next === 't') value += '\t';
          else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) {
            value += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
            i += 4;
          } else {
            value += next;
          }
          i += 2;
          continue;
        }
        if (c === "'") {
          closed = true;
          i++;
          break;
        }
        if (c === '\n' || c === '\r') return null;
        value += c;
        i++;
      }
      if (!closed) return null;
      output += JSON.stringify(value);
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let escaped = false;
      while (j < source.length) {
        const c = source[j];
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') {
          j++;
          break;
        }
        j++;
      }
      output += source.slice(i, j);
      i = j;
      continue;
    }
    output += ch;
    i++;
  }

  return stripTrailingCommas(output);
}

function findConfigLiteral(formula: string): string | null {
  const assignment = /\b(?:const|let|var)\s+config\s*=\s*/g.exec(formula);
  if (assignment) {
    const braceStart = formula.indexOf('{', assignment.index + assignment[0].length);
    if (braceStart !== -1) {
      const end = findMatchingBrace(formula, braceStart);
      if (end !== -1) return formula.slice(braceStart, end + 1);
    }
  }

  const inlineCall = /\brunAIAgents\s*\(\s*\{/.exec(formula);
  if (inlineCall) {
    const braceStart = formula.indexOf('{', inlineCall.index);
    const end = findMatchingBrace(formula, braceStart);
    if (end !== -1) return formula.slice(braceStart, end + 1);
  }
  return null;
}

function normalizeProvider(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : 'openai';
}

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseConfigObject(literal: string): Record<string, unknown> | null {
  const direct = tryParseRecord(literal);
  if (direct) return direct;

  // Legacy AI Copy Agents formulas used single-quoted JS object literals.
  const jsonLike = singleQuotedToJson(literal);
  return jsonLike ? tryParseRecord(jsonLike) : null;
}

/**
 * Safely decode a generated (or legacy) AI Writer Agent formula into its
 * config. Never executes formula code; returns null when no valid config
 * object can be recovered.
 */
export function decodeAIAgentsFormula(formula: string): AgentConfig | null {
  if (!formula || !/\brunAIAgents\s*\(/.test(formula)) return null;
  const literal = findConfigLiteral(formula);
  if (!literal) return null;
  const parsed = parseConfigObject(literal);
  if (!parsed) return null;

  const rawMaxIterations = parsed.maxIterations;
  const maxIterations =
    typeof rawMaxIterations === 'number' &&
    Number.isInteger(rawMaxIterations) &&
    rawMaxIterations >= 1
      ? rawMaxIterations
      : 5;

  const config: AgentConfig = {
    creatorProvider: normalizeProvider(parsed.creatorProvider),
    roleplayProvider: normalizeProvider(parsed.roleplayProvider),
    messageCreatorModel: normalizeString(parsed.messageCreatorModel),
    leadRoleplayModel: normalizeString(parsed.leadRoleplayModel),
    messageCreatorThinking: parsed.messageCreatorThinking === true,
    leadRoleplayThinking: parsed.leadRoleplayThinking === true,
    messageCreatorInstructions: normalizeString(parsed.messageCreatorInstructions),
    leadRoleplayInstructions: normalizeString(parsed.leadRoleplayInstructions),
    maxIterations,
  };
  if (typeof parsed.roleplayEnabled === 'boolean') {
    config.roleplayEnabled = parsed.roleplayEnabled;
  }
  if (typeof parsed.roleplayPromptEnabled === 'boolean') {
    config.roleplayPromptEnabled = parsed.roleplayPromptEnabled;
  }
  return config;
}

export async function runAIAgents(config: AgentConfig, row: RowData): Promise<string> {
  console.log('🤖 AI Writer Agent starting...', {
    creatorProvider: config.creatorProvider,
    roleplayEnabled: config.roleplayEnabled !== false,
  });

  try {
    const response = await fetch(`${getBackendUrl()}/api/ai/writer-agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, row }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      let errorMessage = `Writer Agent request failed (${response.status})`;

      try {
        const errorData = JSON.parse(errorText) as {
          error?: string | { message?: string };
          message?: string;
        };
        const nestedError =
          typeof errorData?.error === 'string' ? errorData.error : errorData?.error?.message;
        if (nestedError?.trim()) {
          errorMessage = nestedError.trim();
        } else if (errorData?.message?.trim()) {
          errorMessage = errorData.message.trim();
        }
      } catch {
        if (errorText.trim()) {
          errorMessage = errorText.trim();
        }
      }

      console.error('❌ AI Writer Agent request failed:', response.status, errorMessage);
      return `Error: ${errorMessage}`;
    }

    const data = (await response.json()) as WriterAgentResponse;
    if (!data || typeof data.message !== 'string' || !data.message.trim()) {
      console.error('❌ AI Writer Agent returned no message');
      return 'Error: Writer Agent returned no message';
    }

    console.log('✅ AI Writer Agent completed', {
      approved: data.approved,
      iterations: data.iterations,
    });
    return data.message;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ AI Writer Agent error:', message);
    return `Error: ${message}`;
  }
}
