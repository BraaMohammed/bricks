/**
 * workflow.ts
 *
 * The Mastra workflow for one Deep Research Run:
 *
 *   Orchestrator plans Research Sources
 *     → Search Sub-Agents in parallel, round by round
 *     → Coverage Reviewer (LLM-first, hard re-spin cap)
 *     → Table Builder (assemble, dedupe, persist)
 *
 * Caps yield partial results plus a completed run, never a failed one.
 * Client aborts throw/fail explicitly. The client abort signal is carried via
 * AsyncLocalStorage (getDeepResearchSignal), never in persisted workflow
 * schemas/snapshots (AbortSignal is not serializable).
 * See docs/adr/0001-agent-orchestration-server-side-mastra.md and
 * docs/adr/0005-llm-first-coverage-review.md.
 */

import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import { getDeepResearchCaps, getDeepResearchSignal } from './env';
import { resolveRecordLimit } from './limits';
import { emitRunEvent } from './event-bus';
import { createRecordCheckpointer } from './record-checkpoint';
import { streamOpeningBrief, planResearchSources } from './orchestrator';
import { resolveSourceAssignments, type ResearchSourceAssignment } from './sources';
import {
  reviewCoverage,
  type CoverageReviewResult,
  type SourceDigest,
} from './coverage-reviewer';
import { runSearchSubAgent } from './search-sub-agent';
import { buildTable } from './table-builder';
import {
  abortReason,
  combinedSignal,
  isWallClockCapAbort,
} from './signals';
import type { OutputSchema, ResearchRecord } from './types';

// ── Schemas ───────────────────────────────────────────────────────────────────

const outputSchemaZ = z.object({
  fields: z.array(
    z.object({ name: z.string(), description: z.string() }),
  ),
  identityColumns: z.array(z.string()),
  sampleRows: z.array(z.record(z.string(), z.string())),
});

const runInputSchema = z.object({
  runId: z.string(),
  goal: z.string(),
  outputSchema: outputSchemaZ,
  targetCount: z.number().int().positive(),
  model: z.string().min(1).max(200).optional(),
});

const sourceAssignmentZ = z.object({
  agentId: z.string(),
  sourceName: z.string(),
  name: z.string(),
  label: z.string(),
  description: z.string(),
  instructions: z.string(),
  queryHint: z.string(),
});

const planOutputSchema = z.object({
  runId: z.string(),
  goal: z.string(),
  outputSchema: outputSchemaZ,
  targetCount: z.number().int().positive(),
  sources: z.array(sourceAssignmentZ),
  startedAt: z.number(),
  deadline: z.number(),
  model: z.string().optional(),
  capReached: z.boolean().optional(),
});

const sourceDigestZ = z.object({
  sourceName: z.string(),
  recordsFound: z.number().int().nonnegative(),
  summary: z.string(),
  error: z.string().optional(),
});

const coverageSchema = z.object({
  decision: z.enum(['sufficient', 'research_more']),
  reason: z.string(),
  reSpinNumber: z.number().int().nonnegative(),
});

const researchOutputSchema = z.object({
  runId: z.string(),
  goal: z.string(),
  outputSchema: outputSchemaZ,
  targetCount: z.number().int().positive(),
  sources: z.array(sourceAssignmentZ),
  startedAt: z.number(),
  deadline: z.number(),
  records: z.array(z.record(z.string(), z.string())),
  sourceDigests: z.array(sourceDigestZ),
  coverage: coverageSchema,
  model: z.string().optional(),
  capReached: z.boolean().optional(),
});

const tableOutputSchema = z.object({
  records: z.array(z.record(z.string(), z.string())),
  totalRecords: z.number().int().nonnegative(),
  capReached: z.boolean().optional(),
});

// ── Step: Orchestrator plans Research Sources ────────────────────────────────

const planSourcesStep = createStep({
  id: 'orchestrator-plan-research-sources',
  inputSchema: runInputSchema,
  outputSchema: planOutputSchema,
  execute: async ({ inputData }) => {
    const caps = getDeepResearchCaps();
    const clientSignal = getDeepResearchSignal();
    const startedAt = Date.now();
    const deadline = startedAt + caps.maxWallClockMs;
    const outputSchema = inputData.outputSchema as OutputSchema;
    const capReachedNow = (signal: AbortSignal) =>
      isWallClockCapAbort(signal) || Date.now() >= deadline;
    let capReached = false;

    const { signal, cleanup } = combinedSignal(deadline, clientSignal);
    let sources: ResearchSourceAssignment[] = [];
    try {
      try {
        sources = await planResearchSources({
          goal: inputData.goal,
          outputSchema,
          model: inputData.model,
          abortSignal: signal,
        });
      } catch (err) {
        if (clientSignal?.aborted) {
          sources = [];
        } else if (capReachedNow(signal)) {
          capReached = true;
          console.warn(
            '[deep-research] wall-clock cap reached while planning sources; continuing with default sources and partial completion',
          );
          sources = resolveSourceAssignments(
            [],
            caps.maxSources,
            inputData.goal,
            outputSchema,
          );
        } else {
          throw err;
        }
      }

      if (clientSignal?.aborted) {
        // Stop further LLM work; the partial plan still flows to the final
        // authoritative table snapshot before the pipeline fails explicitly.
      } else {
        emitRunEvent(inputData.runId, {
          event: 'deep_research_started',
          runId: inputData.runId,
          sources: sources.map((source) => ({
            agentId: source.agentId,
            sourceName: source.sourceName,
          })),
        });

        try {
          await streamOpeningBrief({
            goal: inputData.goal,
            outputSchema,
            sources,
            model: inputData.model,
            abortSignal: signal,
            onTextDelta: (text) =>
              emitRunEvent(inputData.runId, {
                event: 'orchestrator_token_delta',
                text,
              }),
          });
        } catch (err) {
          if (clientSignal?.aborted) {
            // Abort during the opening brief: stop further LLM work and let
            // the partial plan continue to final snapshot emission.
          } else if (capReachedNow(signal)) {
            capReached = true;
            console.warn(
              '[deep-research] wall-clock cap reached during opening brief; continuing with partial completion',
            );
          } else {
            console.warn(
              `[deep-research] opening brief failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
      }
    } finally {
      cleanup();
    }

    return {
      runId: inputData.runId,
      goal: inputData.goal,
      outputSchema,
      targetCount: inputData.targetCount,
      sources,
      startedAt,
      deadline,
      model: inputData.model,
      ...(capReached ? { capReached: true } : {}),
    };
  },
});

// ── Step: Search Sub-Agents in parallel + Coverage Reviewer ─────────────────

const researchRoundsStep = createStep({
  id: 'search-sub-agents-and-coverage-review',
  inputSchema: planOutputSchema,
  outputSchema: researchOutputSchema,
  execute: async ({ inputData }) => {
    const caps = getDeepResearchCaps();
    const clientSignal = getDeepResearchSignal();
    const outputSchema = inputData.outputSchema as OutputSchema;
    const maxRounds = caps.maxRespins + 1;
    const capReachedNow = (signal: AbortSignal) =>
      isWallClockCapAbort(signal) || Date.now() >= inputData.deadline;

    const collected: unknown[] = [];
    const recordLimit = resolveRecordLimit(caps.maxRecords, inputData.targetCount);
    const checkpointer = createRecordCheckpointer(
      inputData.runId,
      outputSchema,
      recordLimit,
    );
    const digestsBySource = new Map<string, SourceDigest>();

    let capReached = Boolean(inputData.capReached);
    let clientAborted = false;
    let coverage: CoverageReviewResult = {
      decision: 'sufficient',
      reason: 'The wall-clock cap was reached before a coverage review.',
      reSpinNumber: 0,
    };
    let reviewCompleted = false;

    for (let round = 0; round < maxRounds; round++) {
      if (clientSignal?.aborted) {
        clientAborted = true;
        break;
      }
      const remaining = inputData.deadline - Date.now();
      if (remaining < 2_000) {
        capReached = true;
        break;
      }

      const agentCount = Math.max(1, inputData.sources.length);
      const perAgentTarget = Math.max(
        1,
        Math.ceil(inputData.targetCount / agentCount),
      );

      const results = await Promise.all(
        inputData.sources.map((assignment) =>
          runSearchSubAgent({
            runId: inputData.runId,
            goal: inputData.goal,
            outputSchema,
            assignment,
            recordTarget: perAgentTarget,
            maxToolCalls: caps.maxToolCallsPerSubAgent,
            round,
            reSpinNumber: round,
            coverageFeedback:
              round === 0 ? undefined : coverage.reason,
            deadline: inputData.deadline,
            abortSignal: clientSignal,
            model: inputData.model,
          }),
        ),
      );

      for (const result of results) {
        if (result.records.length > 0) {
          await checkpointer.checkpoint(result.records);
        }
        collected.push(...result.records);

        const digest = digestsBySource.get(result.sourceName);
        if (digest) {
          digest.recordsFound += result.records.length;
          if (result.summary) digest.summary = result.summary;
          if (result.error) digest.error = result.error;
        } else {
          digestsBySource.set(result.sourceName, {
            sourceName: result.sourceName,
            recordsFound: result.records.length,
            summary: result.summary,
            ...(result.error ? { error: result.error } : {}),
          });
        }
      }

      if (clientSignal?.aborted) {
        clientAborted = true;
        break;
      }
      if (Date.now() >= inputData.deadline) {
        capReached = true;
        break;
      }

      const { signal: reviewSignal, cleanup: cleanupReview } = combinedSignal(
        inputData.deadline,
        clientSignal,
      );
      try {
        coverage = await reviewCoverage({
          goal: inputData.goal,
          outputSchema,
          targetCount: inputData.targetCount,
          records: collected as ResearchRecord[],
          sourceDigests: [...digestsBySource.values()],
          reSpinNumber: round,
          maxRespins: caps.maxRespins,
          model: inputData.model,
          abortSignal: reviewSignal,
        });
        if (capReachedNow(reviewSignal)) {
          capReached = true;
        }
      } catch (err) {
        if (clientSignal?.aborted) {
          clientAborted = true;
          coverage = {
            decision: 'sufficient',
            reason: 'The run was stopped by the client before the Coverage Review completed.',
            reSpinNumber: round,
          };
          break;
        }
        if (capReachedNow(reviewSignal)) {
          capReached = true;
          coverage = {
            decision: 'sufficient',
            reason: 'The wall-clock cap was reached before the Coverage Review completed.',
            reSpinNumber: round,
          };
        } else {
          throw err;
        }
      } finally {
        cleanupReview();
      }
      if (clientSignal?.aborted) {
        clientAborted = true;
        break;
      }
      reviewCompleted = true;

      emitRunEvent(inputData.runId, {
        event: 'coverage_review_completed',
        decision: coverage.decision,
        reason: coverage.reason,
        reSpinNumber: coverage.reSpinNumber,
      });

      if (coverage.decision === 'sufficient') break;
      if (round >= maxRounds - 1) break;
      if (inputData.deadline - Date.now() < 5_000) {
        capReached = true;
        break;
      }
    }

    if (!reviewCompleted && !clientAborted) {
      emitRunEvent(inputData.runId, {
        event: 'coverage_review_completed',
        decision: coverage.decision,
        reason: coverage.reason,
        reSpinNumber: coverage.reSpinNumber,
      });
    }

    return {
      runId: inputData.runId,
      goal: inputData.goal,
      outputSchema,
      targetCount: inputData.targetCount,
      sources: inputData.sources,
      startedAt: inputData.startedAt,
      deadline: inputData.deadline,
      records: collected as ResearchRecord[],
      sourceDigests: [...digestsBySource.values()],
      coverage,
      model: inputData.model,
      ...(capReached ? { capReached: true } : {}),
    };
  },
});

// ── Step: Table Builder ──────────────────────────────────────────────────────

const tableBuilderStep = createStep({
  id: 'table-builder',
  inputSchema: researchOutputSchema,
  outputSchema: tableOutputSchema,
  execute: async ({ inputData }) => {
    const clientSignal = getDeepResearchSignal();

    const result = await buildTable({
      runId: inputData.runId,
      outputSchema: inputData.outputSchema as OutputSchema,
      targetCount: inputData.targetCount,
      records: inputData.records,
    });

    if (clientSignal?.aborted) throw abortReason(clientSignal);

    return {
      records: result.records,
      totalRecords: result.totalRecords,
      ...(inputData.capReached ? { capReached: true } : {}),
    };
  },
});

// ── Workflow ─────────────────────────────────────────────────────────────────

export const deepResearchWorkflow = createWorkflow({
  id: 'deep-research-run',
  inputSchema: runInputSchema,
  outputSchema: tableOutputSchema,
})
  .then(planSourcesStep)
  .then(researchRoundsStep)
  .then(tableBuilderStep)
  .commit();

export type DeepResearchWorkflowInput = z.infer<typeof runInputSchema>;
export type DeepResearchWorkflowOutput = z.infer<typeof tableOutputSchema>;
