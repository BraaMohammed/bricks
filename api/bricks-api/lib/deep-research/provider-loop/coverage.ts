import { emitRunEvent } from '../event-bus';
import type { ProviderRunContext } from './types';

export function buildProviderCoverageReason(options: {
  partialStopReason?: string;
  parentAborted: boolean;
  wallClockReached: boolean;
  targetMet?: boolean;
  searchCalls: number;
  maxSearches: number;
  recordCount: number;
}): string {
  if (options.parentAborted) {
    return 'The Deep Research Run was stopped; partial results are returned.';
  }
  if (options.wallClockReached) {
    return 'The wall-clock cap was reached; partial results are returned.';
  }
  if (options.partialStopReason) {
    return `Provider call ended early (${options.partialStopReason}); partial results are kept.`;
  }
  if (options.targetMet) {
    return 'The requested target was already met; existing Records are preserved.';
  }
  if (options.searchCalls >= options.maxSearches) {
    return 'The successful-call budget was reached; partial results are returned.';
  }
  if (options.recordCount === 0) {
    return 'The Orchestrator finished the provider research with no Records.';
  }
  return 'The Orchestrator finished the provider research.';
}

export function emitProviderCoverageSummary(options: {
  context: ProviderRunContext;
  partialStopReason?: string;
  targetMet?: boolean;
  searchCalls: number;
  recordCount: number;
  turnCount: number;
}): void {
  const { context } = options;
  emitRunEvent(context.input.runId, {
    event: 'coverage_review_completed',
    decision: 'sufficient',
    reason: buildProviderCoverageReason({
      partialStopReason: options.partialStopReason,
      parentAborted: Boolean(context.input.signal?.aborted),
      wallClockReached:
        context.signal.aborted || Date.now() >= context.deadline,
      targetMet: options.targetMet,
      searchCalls: options.searchCalls,
      maxSearches: context.input.maxSearches,
      recordCount: options.recordCount,
    }),
    reSpinNumber: Math.max(0, options.turnCount - 1),
  });
}
