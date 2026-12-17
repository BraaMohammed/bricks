import { emitRunEvent } from '../event-bus';
import type { OpenAiMessage, OpenAiToolCall } from '../llm';
import { foldProviderRound } from '../provider-round';
import * as repository from '../repository';
import type {
  DeepResearchProviderState,
  ResearchRecord,
} from '../types';
import { trackConsecutiveRetryableFailures } from './retry-streak';
import type {
  ProviderRunContext,
  ProviderSearchOutcome,
  RetryableStreakState,
} from './types';

export interface ProviderRoundResult {
  records: ResearchRecord[];
  successfulCalls: number;
  latestContinuationId?: string;
  fatalError?: string;
  capFailureError?: string;
  partialStopReason?: string;
  /** True when every outcome in the turn was a local dispatch/input refusal. */
  allLocalFailures?: boolean;
}

function recordToolOutcomes(
  calls: OpenAiToolCall[],
  outcomes: ProviderSearchOutcome[],
  messages: OpenAiMessage[],
): string | undefined {
  let fatalError: string | undefined;
  for (let index = 0; index < calls.length; index++) {
    const outcome = outcomes[index];
    messages.push({
      role: 'tool',
      content: JSON.stringify(outcome.payload),
      tool_call_id: calls[index].id,
    });
    if (!outcome.successful && outcome.errorKind === 'fatal' && !fatalError) {
      fatalError = outcome.error;
    }
  }
  return fatalError;
}

export function buildProviderProgressState(
  context: ProviderRunContext,
  latestContinuationId: string | undefined,
): DeepResearchProviderState {
  return {
    provider: context.input.providerId,
    ...(context.input.providerLevel
      ? { level: context.input.providerLevel }
      : {}),
    ...(latestContinuationId ? { continuationId: latestContinuationId } : {}),
    ...(context.baseOutputSchema
      ? { baseOutputSchema: context.baseOutputSchema }
      : {}),
    execution: context.execution,
  };
}

export async function applyProviderRoundResults(options: {
  context: ProviderRunContext;
  calls: OpenAiToolCall[];
  outcomes: ProviderSearchOutcome[];
  messages: OpenAiMessage[];
  acceptedRecords: ResearchRecord[];
  searchCalls: number;
  latestContinuationId?: string;
  retryableStreak: RetryableStreakState;
}): Promise<ProviderRoundResult> {
  const { context } = options;
  const fatalError = recordToolOutcomes(
    options.calls,
    options.outcomes,
    options.messages,
  );
  const folded = foldProviderRound(
    {
      records: options.acceptedRecords,
      successfulCalls: options.searchCalls,
      latestContinuationId: options.latestContinuationId,
    },
    options.outcomes,
    context.mode,
    context.input.outputSchema,
    context.input.targetCount,
  );
  const partialStopReason = options.outcomes.find(
    (outcome) => outcome.partialStopReason,
  )?.partialStopReason;
  const capFailureError = trackConsecutiveRetryableFailures(
    options.outcomes,
    options.retryableStreak,
  );
  const allLocalFailures =
    options.outcomes.length > 0 &&
    options.outcomes.every((outcome) => outcome.local === true);
  if (folded.successfulCalls > options.searchCalls) {
    const providerState = buildProviderProgressState(
      context,
      folded.latestContinuationId,
    );
    if (typeof repository.saveRunProgress === 'function') {
      await repository.saveRunProgress(
        context.input.runId,
        folded.records,
        providerState,
      );
    } else {
      await repository.replaceRunRecords(context.input.runId, folded.records);
    }
    emitRunEvent(context.input.runId, {
      event: 'table_records_progress',
      count: folded.records.length,
      records: folded.records,
    });
  }
  return {
    records: folded.records,
    successfulCalls: folded.successfulCalls,
    ...(folded.latestContinuationId
      ? { latestContinuationId: folded.latestContinuationId }
      : {}),
    ...(fatalError ? { fatalError } : {}),
    ...(capFailureError ? { capFailureError } : {}),
    ...(partialStopReason ? { partialStopReason } : {}),
    ...(allLocalFailures ? { allLocalFailures: true } : {}),
  };
}
