/** Bricks Search Sub-Agent continuation execution (more/enrich). */

import { getDeepResearchCaps } from './env';
import { emitRunEvent } from './event-bus';
import {
  mergeTableRecords,
  selectRecordsForEnrichment,
} from './output-schema';
import { planResearchSources, streamOpeningBrief } from './orchestrator';
import { reviewCoverage } from './coverage-reviewer';
import { saveRunProgress } from './repository';
import { runSearchSubAgent } from './search-sub-agent';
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
  model?: string;
  signal?: AbortSignal;
}

export async function runBricksContinuation(
  input: BricksContinuationInput,
): Promise<{ totalRecords: number }> {
  const caps = getDeepResearchCaps();
  const deadline = Date.now() + caps.maxWallClockMs;
  const sources = await planResearchSources({
    goal: input.goal,
    outputSchema: input.outputSchema,
    model: input.model,
    abortSignal: input.signal,
  });

  emitRunEvent(input.runId, {
    event: 'deep_research_started',
    runId: input.runId,
    sources: sources.map((source) => ({
      agentId: source.agentId,
      sourceName: source.sourceName,
    })),
  });
  await streamOpeningBrief({
    goal: input.goal,
    outputSchema: input.outputSchema,
    sources,
    model: input.model,
    abortSignal: input.signal,
    onTextDelta: (text) =>
      emitRunEvent(input.runId, { event: 'orchestrator_token_delta', text }),
  });

  let accepted = input.existingRecords.map((record) =>
    Object.fromEntries(
      input.outputSchema.fields.map((field) => [
        field.name,
        record[field.name] ?? '',
      ]),
    ),
  );
  const execution: DeepResearchRunExecution = input.execution ?? {
    mode: input.mode,
    targetCount: input.targetCount,
  };
  let feedback = '';

  for (let round = 0; round <= caps.maxRespins; round++) {
    if (Date.now() >= deadline) break;

    const sourceRows =
      input.mode === 'enrich_records'
        ? selectRecordsForEnrichment(
            accepted,
            input.outputSchema,
            input.baseOutputSchema,
          )
        : accepted;
    if (input.mode === 'enrich_records' && sourceRows.length === 0) {
      if (round === 0) {
        await saveRunProgress(input.runId, accepted, { provider: 'bricks', execution });
        emitRunEvent(input.runId, {
          event: 'table_records_ready',
          records: accepted,
        });
      }
      break;
    }
    if (input.mode === 'more_records' && accepted.length >= input.targetCount) {
      if (round === 0) {
        await saveRunProgress(input.runId, accepted, { provider: 'bricks', execution });
        emitRunEvent(input.runId, {
          event: 'table_records_ready',
          records: accepted,
        });
      }
      break;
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

    const results = await Promise.all(
      sources.map((assignment) =>
        runSearchSubAgent({
          runId: input.runId,
          goal: input.goal,
          outputSchema: input.outputSchema,
          baseOutputSchema: input.baseOutputSchema,
          existingRecords: sourceRows,
          mode: input.mode,
          assignment,
          recordTarget: perAgentTarget,
          maxToolCalls: caps.maxToolCallsPerSubAgent,
          round,
          reSpinNumber: round,
          coverateFeedback: feedback || undefined,
          deadline,
          model: input.model,
          abortSignal: input.signal,
        }),
      ),
    );

    for (const result of results) {
      accepted = mergeTableRecords(
        input.mode,
        accepted,
        result.records,
        input.outputSchema,
        input.targetCount,
      );
    }

    await saveRunProgress(input.runId, accepted, { provider: 'bricks', execution });
    emitRunEvent(input.runId, {
      event: 'table_records_ready',
      records: accepted,
    });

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

  return { totalRecords: accepted.length };
}
