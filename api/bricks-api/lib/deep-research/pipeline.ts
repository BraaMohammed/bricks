/**
 * pipeline.ts
 *
 * Starts a Deep Research Run through the registered Mastra workflow and turns
 * its terminal state into run status changes plus the closing SSE events.
 */

import { getDeepResearchMastra } from './mastra';
import { emitRunEvent } from './event-bus';
import { errorMessageOf } from './error-message';
import {
  runWithDeepResearchModel,
  runWithDeepResearchSignal,
} from './env';
import { runProviderLoop } from './provider-loop';
import { CLIENT_ABORT_MESSAGE } from './signals';
import { getSearchProvider } from './search-providers/registry';
import type { SearchProviderId } from './search-providers/contract';
import { updateRun } from './repository';
import { resolveContinuationMode } from './run-mode';
import { runBricksContinuation } from './bricks-continuation';
import type {
  DeepResearchRunExecution,
  DeepResearchRunMode,
  OutputSchema,
  ResearchRecord,
} from './types';

export interface ExecuteDeepResearchRunInput {
  runId: string;
  goal: string;
  outputSchema: OutputSchema;
  targetCount: number;
  model?: string;
  /** 'bricks' runs the Mastra workflow; a provider id runs the provider loop. */
  searchProvider?: 'bricks' | SearchProviderId;
  providerLevel?: string;
  maxSearches?: number;
  mode?: DeepResearchRunMode;
  existingRecords?: ResearchRecord[];
  baseOutputSchema?: OutputSchema;
  providerContinuationId?: string;
  execution?: DeepResearchRunExecution;
  signal?: AbortSignal;
}

async function completeRun(
  input: ExecuteDeepResearchRunInput,
  totalRecords: number,
  flags: { capReached?: boolean; orchestratorFailed?: boolean } = {},
): Promise<void> {
  await updateRun(input.runId, { status: 'completed' });
  emitRunEvent(input.runId, {
    event: 'deep_research_completed',
    totalRecords,
    ...(flags.orchestratorFailed ? { orchestratorFailed: true as const } : {}),
    ...(flags.capReached ? { capReached: true as const } : {}),
  });
}

async function failRun(
  input: ExecuteDeepResearchRunInput,
  error: string,
  bestEffortPersistence: boolean = false,
): Promise<void> {
  try {
    await updateRun(input.runId, { status: 'failed' });
  } catch (persistError) {
    if (!bestEffortPersistence) throw persistError;
    // Persistence is best-effort once the run is already failing.
  }
  emitRunEvent(input.runId, {
    event: 'deep_research_failed',
    error,
  });
}

/**
 * Runs the workflow to completion. Does not throw: emits
 * `deep_research_completed` or `deep_research_failed` and updates the run.
 */
export async function executeDeepResearchRun(
  input: ExecuteDeepResearchRunInput,
): Promise<void> {
  try {
    const providerId =
      input.searchProvider && input.searchProvider !== 'bricks'
        ? input.searchProvider
        : null;

    if (providerId) {
      await runProviderPath(input, providerId);
      return;
    }

    const mode = input.mode ?? 'new_run';
    const existingRecords = input.existingRecords ?? [];
    // A new_run retry on a run that already has Records resumes as an append
    // toward the original total target instead of wiping the table.
    const resolvedMode = resolveContinuationMode(mode, existingRecords.length);
    if (resolvedMode !== 'new_run') {
      const result = await runWithDeepResearchSignal(input.signal, () =>
        runWithDeepResearchModel(input.model, () =>
          runBricksContinuation({
            runId: input.runId,
            goal: input.goal,
            outputSchema: input.outputSchema,
            baseOutputSchema: input.baseOutputSchema ?? input.outputSchema,
            existingRecords,
            targetCount: input.targetCount,
            mode: resolvedMode,
            execution: input.execution,
            providerLevel: input.providerLevel,
            providerContinuationId: input.providerContinuationId,
            model: input.model,
            signal: input.signal,
          }),
        ),
      );
      if (input.signal?.aborted) {
        await failRun(input, CLIENT_ABORT_MESSAGE);
        return;
      }
      await completeRun(input, result.totalRecords, {
        capReached: result.capReached,
      });
      return;
    }

    const mastra = await getDeepResearchMastra();
    const workflow = mastra.getWorkflow('deepResearchWorkflow');
    if (!workflow) {
      throw new Error('deepResearchWorkflow is not registered on the Mastra instance');
    }

    const run = await workflow.createRun();
    const inputData = {
      runId: input.runId,
      goal: input.goal,
      outputSchema: input.outputSchema,
      targetCount: input.targetCount,
      ...(input.model ? { model: input.model } : {}),
    };

    const result = await runWithDeepResearchSignal(input.signal, () =>
      runWithDeepResearchModel(input.model, () =>
        run.start({ inputData }),
      ),
    );

    if (result.status === 'success') {
      const tableResult = result.result as
        | { totalRecords?: number; capReached?: boolean }
        | undefined;
      const totalRecords = tableResult?.totalRecords ?? 0;

      if (input.signal?.aborted) {
        await failRun(input, CLIENT_ABORT_MESSAGE);
        return;
      }

      await completeRun(input, totalRecords, {
        capReached: tableResult?.capReached,
      });
      return;
    }

    const failure = input.signal?.aborted
      ? CLIENT_ABORT_MESSAGE
      : 'error' in result && result.error
        ? errorMessageOf(result.error)
        : `Deep Research Run ended with status "${result.status}".`;

    await failRun(input, failure);
  } catch (err) {
    console.error('💥 [deep-research] run failed:', err);
    const message = input.signal?.aborted
      ? CLIENT_ABORT_MESSAGE
      : errorMessageOf(err);
    await failRun(input, message, true);
  }
}

/**
 * Search Provider path: the Orchestrator's agentic tool loop replaces the
 * Mastra workflow. `deep_research_started` opens the stream with an empty
 * source list; the frontend builds cards from `search_sub_agent_started`.
 */
async function runProviderPath(
  input: ExecuteDeepResearchRunInput,
  providerId: SearchProviderId,
): Promise<void> {
  const adapter = getSearchProvider(providerId);
  if (!adapter.isConfigured()) {
    throw new Error(
      `Search Provider "${adapter.label}" is not configured. Add its API key to .env.local and retry.`,
    );
  }

  emitRunEvent(input.runId, {
    event: 'deep_research_started',
    runId: input.runId,
    sources: [],
  });

  const storedRecords = input.existingRecords ?? [];

  const result = await runWithDeepResearchSignal(input.signal, () =>
    runWithDeepResearchModel(input.model, () =>
      runProviderLoop({
        runId: input.runId,
        goal: input.goal,
        outputSchema: input.outputSchema,
        providerId,
        providerLevel: input.providerLevel ?? '',
        maxSearches: Math.max(1, Math.floor(input.maxSearches ?? 3)),
        targetCount: input.targetCount,
        // The provider loop boundary resolves new_run + saved Records once.
        mode: input.mode ?? 'new_run',
        existingRecords: storedRecords,
        baseOutputSchema: input.baseOutputSchema,
        providerContinuationId: input.providerContinuationId,
        execution: input.execution,
        model: input.model,
        signal: input.signal,
      }),
    ),
  );

  if (result.abortedByClient || input.signal?.aborted) {
    await failRun(input, CLIENT_ABORT_MESSAGE);
    return;
  }

  await completeRun(input, result.totalRecords, {
    orchestratorFailed: result.orchestratorFailed,
    capReached: result.capReached,
  });
}
