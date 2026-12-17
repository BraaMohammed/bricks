/**
 * provider-loop.ts
 *
 * Agentic Search Provider execution. The Orchestrator may issue several valid
 * calls in one turn; those calls run concurrently and their results fold in
 * tool-call order. Completed calls and partial stop reasons consume the
 * successful-call budget; failed requests do not, and three consecutive
 * retryable failures fail the run. Every successful round persists and emits
 * an authoritative accepted full-table snapshot.
 *
 * Focused helpers live under ./provider-loop/: prompts, call pooling,
 * retry-streak tracking, round result persistence, coverage summaries and
 * Orchestrator turn streaming.
 */

import * as repository from './repository';
import { createDeadlineSignal } from './deadline-signal';
import { getDeepResearchCaps } from './env';
import { resolveRecordLimit } from './limits';
import { projectRecordsToSchema } from './output-schema';
import { moreRecordsTargetMet } from './provider-round';
import { executeProviderRoundCalls } from './provider-loop/calls';
import { emitProviderCoverageSummary } from './provider-loop/coverage';
import {
  emitTargetMetSnapshot,
  evaluateTurnLimits,
  streamProviderOrchestratorTurn,
} from './provider-loop/orchestrator-stream';
import {
  AGENTIC_SEARCH_TOOL,
  buildProviderConversation,
  buildProviderSystemPrompt,
  buildToolAssistantMessage,
  parseToolCall,
  providerLoopSystemPrompt,
} from './provider-loop/prompts';
import {
  applyProviderRoundResults,
  buildProviderProgressState,
} from './provider-loop/results';
import { createRetryableStreak } from './provider-loop/retry-streak';
import type {
  ProviderLoopInput,
  ProviderLoopResult,
  ProviderRunContext,
} from './provider-loop/types';
import { getSearchProvider } from './search-providers/registry';
import { resolveContinuationMode } from './run-mode';
import { isWallClockCapAbort } from './signals';
import { emitFinalTableSnapshots, persistFinalTable } from './table-builder';

export { MAX_PROVIDER_CONSECUTIVE_RETRYABLE_FAILURES } from './provider-loop/retry-streak';
export { providerLoopSystemPrompt } from './provider-loop/prompts';
export type {
  ProviderLoopInput,
  ProviderLoopResult,
} from './provider-loop/types';

interface TurnAttemptResult {
  turn: Awaited<ReturnType<typeof streamProviderOrchestratorTurn>>;
  abortedByClient: boolean;
  hitDeadline: boolean;
  failed: boolean;
}

async function runProviderOrchestratorTurnWithRetry(
  messages: import('./llm').OpenAiMessage[],
  context: ProviderRunContext,
): Promise<TurnAttemptResult> {
  const deadlineReached = (): boolean =>
    !context.input.signal?.aborted &&
    (context.signal.aborted ||
      Date.now() >= context.deadline ||
      isWallClockCapAbort(context.signal));

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const turn = await streamProviderOrchestratorTurn({
        messages,
        context,
      });
      if (turn) {
        return {
          turn,
          abortedByClient: false,
          hitDeadline: false,
          failed: false,
        };
      }
      if (context.input.signal?.aborted) {
        return {
          turn: null,
          abortedByClient: true,
          hitDeadline: false,
          failed: false,
        };
      }
      if (deadlineReached()) {
        return {
          turn: null,
          abortedByClient: false,
          hitDeadline: true,
          failed: false,
        };
      }
      return {
        turn: null,
        abortedByClient: false,
        hitDeadline: false,
        failed: true,
      };
    } catch (err) {
      if (context.input.signal?.aborted) {
        return {
          turn: null,
          abortedByClient: true,
          hitDeadline: false,
          failed: false,
        };
      }
      if (deadlineReached()) {
        return {
          turn: null,
          abortedByClient: false,
          hitDeadline: true,
          failed: false,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === 0) {
        console.warn(
          `[deep-research] provider Orchestrator turn failed (attempt 1), retrying once: ${message}`,
        );
        continue;
      }
      console.warn(
        `[deep-research] provider Orchestrator turn failed after retry: ${message}`,
      );
      return {
        turn: null,
        abortedByClient: false,
        hitDeadline: false,
        failed: true,
      };
    }
  }
  return {
    turn: null,
    abortedByClient: false,
    hitDeadline: false,
    failed: true,
  };
}

export async function runProviderLoop(
  input: ProviderLoopInput,
): Promise<ProviderLoopResult> {
  const adapter = getSearchProvider(input.providerId);
  const caps = getDeepResearchCaps();
  const deadline = Date.now() + caps.maxWallClockMs;
  const deadlineSignal = createDeadlineSignal(deadline, input.signal);
  const levelLabel =
    adapter.levels().find((level) => level.id === input.providerLevel)?.label ??
    input.providerLevel;
  const requestedMode = input.mode ?? 'new_run';
  const stored = input.existingRecords ?? [];
  const mode = resolveContinuationMode(requestedMode, stored.length);
  const execution = input.execution ?? {
    mode: requestedMode,
    targetCount: input.targetCount,
  };
  let sequence = 0;
  const baseContext = {
    input,
    adapter,
    caps,
    deadline,
    levelLabel,
    signal: deadlineSignal.signal,
    nextSequence: () => {
      sequence += 1;
      return sequence;
    },
    execution,
  };
  const context: ProviderRunContext =
    mode === 'enrich_records'
      ? {
          ...baseContext,
          mode,
          baseOutputSchema:
            input.baseOutputSchema ?? input.outputSchema,
        }
      : { ...baseContext, mode };
  const messages = buildProviderConversation(input, mode);

  let acceptedRecords = projectRecordsToSchema(stored, input.outputSchema);
  let latestContinuationId = input.providerContinuationId;
  let searchCalls = 0;
  let invalidCallStreak = 0;
  let localFailureTurns = 0;
  let budgetExhaustedTurns = 0;
  const retryableStreak = createRetryableStreak();
  let partialStopReason: string | undefined;
  let targetMet = false;
  let turnCount = 0;
  let abortedByClient = false;
  let capReached = false;
  let orchestratorFailed = false;

  try {
    while (!abortedByClient && !orchestratorFailed) {
      if (input.signal?.aborted) {
        abortedByClient = true;
        break;
      }
      if (Date.now() >= deadline) {
        capReached = true;
        break;
      }
      if (moreRecordsTargetMet(mode, acceptedRecords.length, input.targetCount)) {
        targetMet = true;
        emitTargetMetSnapshot(input.runId, acceptedRecords, searchCalls);
        break;
      }
      // Keep the Orchestrator's view of the accepted table current while the
      // execution-local row numbers stay stable across enrichment rounds.
      messages[0] = {
        role: 'system',
        content: buildProviderSystemPrompt(input, mode, acceptedRecords),
      };

      const attempt = await runProviderOrchestratorTurnWithRetry(
        messages,
        context,
      );
      if (!attempt.turn) {
        if (attempt.abortedByClient) abortedByClient = true;
        else if (attempt.hitDeadline) capReached = true;
        else orchestratorFailed = true;
        break;
      }
      const turn = attempt.turn;
      turnCount += 1;

      const calls = turn.toolCalls.filter(
        (call) => call.name === AGENTIC_SEARCH_TOOL.function.name,
      );
      if (calls.length === 0) break;

      const parsedCalls = calls.map(parseToolCall);
      const limits = evaluateTurnLimits({
        searchCalls,
        maxSearches: input.maxSearches,
        budgetExhaustedTurns,
        parsedCalls,
        invalidCallStreak,
      });
      budgetExhaustedTurns = limits.budgetExhaustedTurns;
      invalidCallStreak = limits.invalidCallStreak;
      if (limits.stop) break;

      messages.push(buildToolAssistantMessage(turn, calls));

      const outcomes = await executeProviderRoundCalls({
        context,
        calls,
        parsedCalls,
        acceptedRecords,
        latestContinuationId,
        searchCalls,
      });
      const round = await applyProviderRoundResults({
        context,
        calls,
        outcomes,
        messages,
        acceptedRecords,
        searchCalls,
        latestContinuationId,
        retryableStreak,
      });
      acceptedRecords = round.records;
      searchCalls = round.successfulCalls;
      latestContinuationId = round.latestContinuationId;
      if (round.partialStopReason) partialStopReason = round.partialStopReason;
      if (round.fatalError) throw new Error(round.fatalError);
      if (round.capFailureError) throw new Error(round.capFailureError);
      if (partialStopReason) break;
      if (round.allLocalFailures) {
        localFailureTurns += 1;
        if (localFailureTurns >= 3) break;
      } else {
        localFailureTurns = 0;
      }
    }

    if (!orchestratorFailed && input.signal?.aborted) {
      abortedByClient = true;
    }
    if (!orchestratorFailed && !abortedByClient && Date.now() >= deadline) {
      capReached = true;
    }

    emitProviderCoverageSummary({
      context,
      partialStopReason,
      targetMet,
      searchCalls,
      recordCount: acceptedRecords.length,
      turnCount,
    });

    const recordLimit = resolveRecordLimit(caps.maxRecords, input.targetCount);
    const finalRecords = acceptedRecords.slice(0, recordLimit);
    const providerState = buildProviderProgressState(
      context,
      latestContinuationId,
    );
    if (turnCount > 0 || searchCalls > 0) {
      if (typeof repository.saveRunProgress === 'function') {
        await repository.saveRunProgress(
          input.runId,
          finalRecords,
          providerState,
        );
      } else {
        await persistFinalTable(
          input.runId,
          finalRecords,
          'provider final table',
        );
      }
      emitFinalTableSnapshots(input.runId, finalRecords);
    }

    if (abortedByClient) {
      console.info(
        `[deep-research] provider run ${input.runId} aborted by client after ${searchCalls} search call(s)`,
      );
    } else if (orchestratorFailed) {
      console.warn(
        `[deep-research] provider run ${input.runId} completed with partial results after Orchestrator failure (${finalRecords.length} record(s))`,
      );
    } else if (capReached) {
      console.info(
        `[deep-research] provider run ${input.runId} completed at wall-clock cap with ${finalRecords.length} record(s)`,
      );
    } else {
      console.info(
        `[deep-research] provider run ${input.runId} completed with ${finalRecords.length} record(s)`,
      );
    }

    return {
      totalRecords: finalRecords.length,
      searchCalls,
      ...(abortedByClient
        ? { abortedByClient: true as const }
        : orchestratorFailed
          ? { orchestratorFailed: true as const }
          : capReached
            ? { capReached: true as const }
            : {}),
    };
  } finally {
    deadlineSignal.cleanup();
  }
}
