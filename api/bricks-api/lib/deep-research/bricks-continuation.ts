/** Bricks Search Sub-Agent continuation execution (more/enrich). */

import { getDeepResearchCaps } from './env';
import {
  combinedSignal,
  coverageInterruptionReason,
  isWallClockAbort,
  WALL_CLOCK_BEFORE_COVERAGE_REASON,
} from './signals';
import { emitRunEvent } from './event-bus';
import {
  mergeTableRecords,
  projectRecordsToSchema,
  selectRecordsForEnrichment,
} from './output-schema';
import { planResearchSources, streamOpeningBrief } from './orchestrator';
import { reviewCoverage } from './coverage-reviewer';
import { saveRunProgress } from './repository';
import { runSearchSubAgentRound } from './search-round';
import type {
  DeepResearchRunExecution,
  DeepResearchRunMode,
  OutputSchema,
  ResearchRecord,
} from './types';

export interface BricksContinuationInput {
  runId: string;
  goal: string;
  outputSchema: OutputSchema;
  baseOutputSchema: OutputSchema;
  existingRecords: ResearchRecord[];
  targetCount: number;
  mode: Exclude<DeepResearchRunMode, 'new_run'>;
  execution?: DeepResearchRunExecution;
  providerLevel?: string;
  providerContinuationId?: string;
  model?: string;
  signal?: AbortSignal;
}

export interface BricksContinuationResult {
  totalRecords: number;
  capReached?: true;
}

export async function runBricksContinuation(
  input: BricksContinuationInput,
): Promise<BricksContinuationResult> {
  const caps = getDeepResearchCaps();
  const deadline = Date.now() + caps.maxWallClockMs;
  const { signal, cleanup } = combinedSignal(deadline, input.signal);

  try {
    let accepted = projectRecordsToSchema(
      input.existingRecords,
      input.outputSchema,
    );
    const execution: DeepResearchRunExecution = input.execution ?? {
      mode: input.mode,
      targetCount: input.targetCount,
    };
    const providerState = {
      provider: 'bricks' as const,
      ...(input.providerLevel ? { level: input.providerLevel } : {}),
      ...(input.providerContinuationId
        ? { continuationId: input.providerContinuationId }
        : {}),
      ...(input.mode === 'enrich_records'
        ? { baseOutputSchema: input.baseOutputSchema }
        : {}),
      execution,
    };
    let capReached = false;
    let snapshotEmitted = false;
    const refreshCapReached = (): void => {
      if (Date.now() >= deadline || isWallClockAbort(signal)) capReached = true;
    };
    const interruptionReason = (): string =>
      signal.aborted
        ? coverageInterruptionReason(signal)
        : WALL_CLOCK_BEFORE_COVERAGE_REASON;
    const emitCoverageFallback = (reason: string, round: number): void => {
      emitRunEvent(input.runId, {
        event: 'coverage_review_completed',
        decision: 'sufficient',
        reason,
        reSpinNumber: round,
      });
    };
    const persistAndEmitSnapshot = async (
      records: ResearchRecord[],
    ): Promise<void> => {
      await saveRunProgress(input.runId, records, providerState);
      snapshotEmitted = true;
      emitRunEvent(input.runId, {
        event: 'table_records_ready',
        records,
      });
    };
    const finishEarly = async (
      reason: string,
      round: number,
    ): Promise<BricksContinuationResult> => {
      refreshCapReached();
      emitCoverageFallback(reason, round);
      if (!snapshotEmitted) await persistAndEmitSnapshot(accepted);
      return {
        totalRecords: accepted.length,
        ...(capReached ? { capReached: true as const } : {}),
      };
    };
    const emitStarted = (
      sources: Awaited<ReturnType<typeof planResearchSources>>,
    ): void => {
      emitRunEvent(input.runId, {
        event: 'deep_research_started',
        runId: input.runId,
        sources: sources.map((source) => ({
          agentId: source.agentId,
          sourceName: source.sourceName,
        })),
      });
    };

    let sources: Awaited<ReturnType<typeof planResearchSources>> = [];
    try {
      sources = await planResearchSources({
        goal: input.goal,
        outputSchema: input.outputSchema,
        model: input.model,
        abortSignal: signal,
      });
    } catch (err) {
      if (signal.aborted || Date.now() >= deadline) {
        return await finishEarly(interruptionReason(), 0);
      }
      throw err;
    }
    if (signal.aborted || Date.now() >= deadline) {
      emitStarted(sources);
      return await finishEarly(interruptionReason(), 0);
    }
    emitStarted(sources);
    try {
      await streamOpeningBrief({
        goal: input.goal,
        outputSchema: input.outputSchema,
        sources,
        model: input.model,
        abortSignal: signal,
        onTextDelta: (text) =>
          emitRunEvent(input.runId, { event: 'orchestrator_token_delta', text }),
      });
    } catch (err) {
      if (signal.aborted || Date.now() >= deadline) {
        return await finishEarly(interruptionReason(), 0);
      }
      console.warn(
        `[deep-research] continuation opening brief failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    let feedback = '';
    for (let round = 0; round <= caps.maxRespins; round++) {
      if (Date.now() >= deadline || signal.aborted) {
        return await finishEarly(interruptionReason(), round);
      }

      const sourceRows =
        input.mode === 'enrich_records'
          ? selectRecordsForEnrichment(
              accepted,
              input.outputSchema,
              input.baseOutputSchema,
            )
          : accepted;
      if (input.mode === 'enrich_records' && sourceRows.length === 0) {
        return await finishEarly(
          'All existing rows already have the requested enrichment fields.',
          round,
        );
      }
      if (input.mode === 'more_records' && accepted.length >= input.targetCount) {
        return await finishEarly(
          'The requested additional record target was already met.',
          round,
        );
      }

      const agentCount = Math.max(1, sources.length);
      const additionalTarget = Math.max(
        0,
        input.targetCount - input.existingRecords.length,
      );
      const perAgentTarget = Math.max(
        1,
        Math.ceil(
          (input.mode === 'more_records' ? additionalTarget : sourceRows.length) /
            agentCount,
        ),
      );

      const results = await runSearchSubAgentRound({
        runId: input.runId,
        goal: input.goal,
        outputSchema: input.outputSchema,
        baseOutputSchema: input.baseOutputSchema,
        existingRecords: sourceRows,
        mode: input.mode,
        sources,
        recordTarget: perAgentTarget,
        maxToolCalls: caps.maxToolCallsPerSubAgent,
        round,
        reSpinNumber: round,
        coverageFeedback: feedback || undefined,
        deadline,
        model: input.model,
        abortSignal: signal,
      });

      for (const result of results) {
        accepted = mergeTableRecords(
          input.mode,
          accepted,
          result.records,
          input.outputSchema,
          input.targetCount,
        );
      }

      await persistAndEmitSnapshot(accepted);

      if (Date.now() >= deadline || signal.aborted) {
        return await finishEarly(interruptionReason(), round);
      }

      const coverage = await reviewCoverage({
        goal: input.goal,
        outputSchema: input.outputSchema,
        targetCount: input.targetCount,
        records: accepted,
        sourceDigests: results.map((result) => ({
          sourceName: result.sourceName,
          recordsFound: result.records.length,
          summary: result.summary,
          ...(result.error ? { error: result.error } : {}),
        })),
        reSpinNumber: round,
        maxRespins: caps.maxRespins,
        model: input.model,
        abortSignal: signal,
      });
      emitRunEvent(input.runId, {
        event: 'coverage_review_completed',
        decision: coverage.decision,
        reason: coverage.reason,
        reSpinNumber: round,
      });
      if (coverage.decision === 'sufficient') break;
      feedback = coverage.reason;
    }

    refreshCapReached();
    return {
      totalRecords: accepted.length,
      ...(capReached ? { capReached: true as const } : {}),
    };
  } finally {
    cleanup();
  }
}
