import { emitRunEvent } from '../event-bus';
import {
  streamChat,
  type OpenAiMessage,
  type StreamChatResult,
} from '../llm';
import type { ResearchRecord } from '../types';
import { AGENTIC_SEARCH_TOOL } from './prompts';
import type {
  ParsedToolCall,
  ProviderRunContext,
} from './types';

export async function streamProviderOrchestratorTurn(options: {
  messages: OpenAiMessage[];
  context: ProviderRunContext;
}): Promise<StreamChatResult | null> {
  const { context } = options;
  try {
    return await streamChat({
      messages: options.messages,
      tools: [AGENTIC_SEARCH_TOOL],
      onTextDelta: (text) =>
        emitRunEvent(context.input.runId, {
          event: 'orchestrator_token_delta',
          text,
        }),
      abortSignal: context.signal,
      maxTokens: 1_800,
      temperature: 0.3,
      model: context.input.model,
    });
  } catch (err) {
    if (
      context.input.signal?.aborted ||
      context.signal.aborted ||
      Date.now() >= context.deadline
    ) {
      return null;
    }
    throw new Error(
      `Orchestrator turn failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function evaluateTurnLimits(options: {
  searchCalls: number;
  maxSearches: number;
  budgetExhaustedTurns: number;
  parsedCalls: Array<ParsedToolCall | null>;
  invalidCallStreak: number;
}): {
  stop: boolean;
  budgetExhaustedTurns: number;
  invalidCallStreak: number;
} {
  let budgetExhaustedTurns = options.budgetExhaustedTurns;
  if (options.searchCalls >= options.maxSearches) {
    budgetExhaustedTurns += 1;
    if (budgetExhaustedTurns >= 3) {
      return {
        stop: true,
        budgetExhaustedTurns,
        invalidCallStreak: options.invalidCallStreak,
      };
    }
  } else {
    budgetExhaustedTurns = 0;
  }

  let invalidCallStreak = options.invalidCallStreak;
  if (options.parsedCalls.every((call) => call === null)) {
    invalidCallStreak += 1;
    if (invalidCallStreak >= 3) {
      return { stop: true, budgetExhaustedTurns, invalidCallStreak };
    }
  } else {
    invalidCallStreak = 0;
  }
  return { stop: false, budgetExhaustedTurns, invalidCallStreak };
}

export function emitTargetMetSnapshot(
  runId: string,
  records: ResearchRecord[],
  searchCalls: number,
): void {
  if (searchCalls === 0 && records.length > 0) {
    emitRunEvent(runId, {
      event: 'table_records_progress',
      count: records.length,
      records,
    });
  }
}
