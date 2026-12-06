/**
 * provider-round.ts
 *
 * Pure fold for one Orchestrator turn of agentic Search Provider calls.
 * Failed requests never consume the successful-call budget; every successful
 * call (including a completed zero-record response) does. Results fold in
 * tool-call order through the single authoritative merge implementation.
 */

import { mergeTableRecords } from './output-schema';
import type {
  DeepResearchRunMode,
  OutputSchema,
  ResearchRecord,
} from './types';

export interface ProviderRoundOutcome {
  successful: boolean;
  candidates: ResearchRecord[];
  continuationId?: string;
}

export interface ProviderRoundState {
  records: ResearchRecord[];
  successfulCalls: number;
  latestContinuationId?: string;
}

/** Only more_records has a hard stop at its final target. */
export function moreRecordsTargetMet(
  mode: DeepResearchRunMode,
  recordCount: number,
  targetCount: number,
): boolean {
  return mode === 'more_records' && recordCount >= targetCount;
}

export function foldProviderRound(
  state: ProviderRoundState,
  outcomes: ProviderRoundOutcome[],
  mode: DeepResearchRunMode,
  outputSchema: OutputSchema,
  targetCount: number,
): ProviderRoundState {
  let records = state.records;
  let successfulCalls = state.successfulCalls;
  let latestContinuationId = state.latestContinuationId;

  for (const outcome of outcomes) {
    if (!outcome.successful) continue;
    successfulCalls += 1;
    records = mergeTableRecords(
      mode,
      records,
      outcome.candidates,
      outputSchema,
      targetCount,
    );
    if (outcome.continuationId) {
      latestContinuationId = outcome.continuationId;
    }
  }

  return { records, successfulCalls, latestContinuationId };
}
