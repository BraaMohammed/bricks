import { emitRunEvent } from '../event-bus';
import type { OpenAiToolCall } from '../llm';
import {
  coerceRecord,
  identityProjectionForRecords,
} from '../output-schema';
import {
  asSearchProviderError,
  isPartialStopReason,
} from '../search-providers/continuation';
import { isWallClockAbort } from '../signals';
import type { ProviderContinuation } from '../search-providers/contract';
import type { OutputSchema, ResearchRecord } from '../types';
import type {
  OneProviderSearchInput,
  ParsedToolCall,
  ProviderCallDescriptor,
  ProviderCallPoolInput,
  ProviderRunContext,
  ProviderSearchOutcome,
} from './types';

const MAX_RESULT_ROWS_FOR_PROMPT = 10;

function formatStatusText(
  event:
    | { kind: 'status'; text: string }
    | {
        kind: 'progress';
        sourcesRead?: number;
        sourcesConsidered?: number;
        percent?: number;
      },
): string | null {
  if (event.kind === 'status') {
    const text = event.text.trim();
    return text ? `\n· ${text}` : null;
  }
  const read = event.sourcesRead ?? event.sourcesConsidered;
  if (read !== undefined && event.percent !== undefined) {
    return `\n· reading sources (${read} read · ${Math.round(event.percent)}%)`;
  }
  if (read !== undefined) return `\n· reading sources (${read} read)`;
  if (event.percent !== undefined) {
    return `\n· reading sources (${Math.round(event.percent)}%)`;
  }
  return null;
}

function buildProviderCallOutcome(options: {
  runId: string;
  agentId: string;
  candidates: ResearchRecord[];
  partialStopReason?: string;
  stopReason?: string;
  text?: string;
  statusNote?: string;
  continuationId?: string;
  usage?: ProviderSearchOutcome['payload']['usage'];
}): ProviderSearchOutcome {
  const { candidates, partialStopReason } = options;
  const summary = candidates.length
    ? `${candidates.length} record(s) returned${partialStopReason ? ` before ${partialStopReason}` : ''}.`
    : options.text?.slice(0, 200) ||
      (partialStopReason
        ? `Ended early (${partialStopReason}) with no records.`
        : 'Completed with no records.');
  emitRunEvent(options.runId, {
    event: 'search_sub_agent_finished',
    agentId: options.agentId,
    recordsFound: candidates.length,
    summary,
  });

  const note = [
    partialStopReason && candidates.length
      ? `Partial results kept (${partialStopReason}).`
      : '',
    options.statusNote ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const stopReason = partialStopReason ?? options.stopReason;
  return {
    successful: true,
    candidates,
    ...(options.continuationId !== undefined
      ? { continuationId: options.continuationId }
      : {}),
    ...(partialStopReason ? { partialStopReason } : {}),
    payload: {
      recordsFound: candidates.length,
      records: candidates.slice(0, MAX_RESULT_ROWS_FOR_PROMPT),
      ...(stopReason ? { stopReason } : {}),
      ...(options.usage ? { usage: options.usage } : {}),
      ...(note ? { note } : {}),
    },
  };
}

async function runOneProviderSearch(
  input: OneProviderSearchInput,
): Promise<ProviderSearchOutcome> {
  emitRunEvent(input.runId, {
    event: 'search_sub_agent_started',
    agentId: input.agentId,
    sourceName: input.sourceName,
  });

  const statusNote: string[] = [];
  const maxWaitMs = Math.max(
    0,
    Math.min(input.caps.hostedMaxCallMs, input.deadline - Date.now()),
  );

  try {
    // The adapter owns its per-call maxWaitMs timer so it can report its own
    // documented timeout stop reason (timeout / time_limit_reached /
    // max_wait_timeout). Passing only the outer deadline/client signal avoids
    // a wrapper timer firing first and masking the adapter timeout as abort.
    const signal = input.signal ?? new AbortController().signal;
    const result = await input.adapter.runSearch({
      prompt: input.prompt,
      schema: input.schema,
      level: input.level,
      maxWaitMs,
      continuation: input.continuation,
      signal,
      onEvent: (event) => {
        if (event.kind === 'token') {
          emitRunEvent(input.runId, {
            event: 'search_sub_agent_token_delta',
            agentId: input.agentId,
            text: event.text,
          });
          return;
        }
        if (event.kind === 'tool_call') {
          emitRunEvent(input.runId, {
            event: 'search_sub_agent_tool_call',
            agentId: input.agentId,
            toolName: event.toolName,
            toolInput: event.toolInput,
          });
          return;
        }
        const text = formatStatusText(event);
        if (!text) return;
        statusNote.push(text);
        emitRunEvent(input.runId, {
          event: 'search_sub_agent_token_delta',
          agentId: input.agentId,
          text,
        });
      },
    });

    const candidates: ResearchRecord[] = [];
    for (const record of result.records ?? []) {
      const coerced = coerceRecord(record, input.outputSchema);
      if (coerced) candidates.push(coerced);
    }
    const partialStop = isPartialStopReason(result.stopReason);
    return buildProviderCallOutcome({
      runId: input.runId,
      agentId: input.agentId,
      candidates,
      partialStopReason: partialStop ? result.stopReason : undefined,
      stopReason: result.stopReason,
      text: result.text,
      statusNote: statusNote.join(' '),
      continuationId: result.continuationId,
      usage: result.usage,
    });
  } catch (err) {
    if (input.signal?.aborted) {
      // Outer client/wall-clock aborts are partial stops; a thrown transport
      // abort must never enter retryable-provider-failure/streak accounting.
      return buildProviderCallOutcome({
        runId: input.runId,
        agentId: input.agentId,
        candidates: [],
        partialStopReason: isWallClockAbort(input.signal)
          ? 'timeout'
          : 'aborted',
      });
    }
    const providerError = asSearchProviderError(err, input.adapter.label);
    emitRunEvent(input.runId, {
      event: 'search_sub_agent_failed',
      agentId: input.agentId,
      error: providerError.message,
    });

    const guidance =
      providerError.kind === 'fatal'
        ? 'Fatal provider authentication/configuration error. Stop; do not make another provider call.'
        : providerError.kind === 'correctable'
          ? 'Correct the prompt or JSON Schema and call again if useful. This failed request did not consume budget.'
          : 'Retryable provider/network error. Retry once with adjusted guidance if useful; the run fails after 3 consecutive retryable failures. This failed request did not consume budget.';

    return {
      successful: false,
      candidates: [],
      errorKind: providerError.kind,
      error: providerError.message,
      payload: {
        recordsFound: 0,
        records: [],
        note: `${providerError.message} ${guidance}`,
      },
    };
  }
}

function localFailureOutcome(note: string): ProviderSearchOutcome {
  return {
    successful: false,
    candidates: [],
    local: true,
    payload: { recordsFound: 0, records: [], note },
  };
}

function buildContinuationForCall(
  mode: ProviderRunContext['mode'],
  parsed: ParsedToolCall,
  selectionPool: ResearchRecord[],
  latestContinuationId: string | undefined,
  outputSchema: OutputSchema,
): { continuation?: ProviderContinuation; error?: string } {
  if (mode === 'new_run') return {};
  if (mode === 'more_records') {
    return {
      continuation: {
        mode,
        previousId: latestContinuationId,
        exclusions: identityProjectionForRecords(selectionPool, outputSchema),
      },
    };
  }
  const rowIndexes = parsed.rowIndexes ?? [];
  if (
    rowIndexes.length === 0 ||
    rowIndexes.some(
      (rowIndex) =>
        !Number.isInteger(rowIndex) ||
        rowIndex < 1 ||
        rowIndex > selectionPool.length,
    )
  ) {
    return {
      error: `Enrichment requires valid rowIndexes from 1 to ${selectionPool.length}. Correct the call.`,
    };
  }
  return {
    continuation: {
      mode,
      previousId: latestContinuationId,
      selectedRecords: [...new Set(rowIndexes)].map((rowIndex) => ({
        rowIndex,
        record: selectionPool[rowIndex - 1],
      })),
    },
  };
}

function prepareCallDescriptors(options: {
  calls: OpenAiToolCall[];
  parsedCalls: Array<ParsedToolCall | null>;
  mode: ProviderRunContext['mode'];
  acceptedRecords: ResearchRecord[];
  latestContinuationId?: string;
  outputSchema: OutputSchema;
  outcomes: ProviderSearchOutcome[];
}): {
  descriptors: Map<number, ProviderCallDescriptor>;
  pending: number[];
} {
  const descriptors = new Map<number, ProviderCallDescriptor>();
  const pending: number[] = [];
  for (let index = 0; index < options.calls.length; index += 1) {
    const parsed = options.parsedCalls[index];
    if (!parsed) {
      options.outcomes[index] = localFailureOutcome(
        'Invalid tool input: prompt must be non-empty and schema must be an object. Correct the call.',
      );
      continue;
    }
    const continuation = buildContinuationForCall(
      options.mode,
      parsed,
      options.acceptedRecords,
      options.latestContinuationId,
      options.outputSchema,
    );
    if (continuation.error) {
      options.outcomes[index] = localFailureOutcome(continuation.error);
      continue;
    }
    descriptors.set(index, {
      parsed,
      continuation: continuation.continuation,
    });
    pending.push(index);
  }
  return { descriptors, pending };
}

async function runProviderCallPool(pool: ProviderCallPoolInput): Promise<void> {
  const { pending, outcomes, descriptors, signal } = pool;
  let availableSlots = pool.availableSlots;
  let activeCount = 0;
  let resolveAll!: () => void;
  const allDone = new Promise<void>((resolve) => {
    resolveAll = resolve;
  });

  const pump = (): void => {
    while (
      availableSlots > 0 &&
      pending.length > 0 &&
      !signal.aborted &&
      Date.now() < pool.deadline
    ) {
      const index = pending.shift()!;
      const descriptor = descriptors.get(index)!;
      availableSlots -= 1;
      activeCount += 1;
      const agentId = `${pool.input.providerId}-${pool.nextSequence()}`;
      const settle = (outcome: ProviderSearchOutcome): void => {
        outcomes[index] = outcome;
        activeCount -= 1;
        if (!outcome.successful) availableSlots += 1;
        pump();
        if (activeCount === 0) resolveAll();
      };
      void runOneProviderSearch({
        runId: pool.input.runId,
        adapter: pool.adapter,
        agentId,
        sourceName: `${pool.adapter.label} · ${pool.levelLabel}`,
        prompt: descriptor.parsed.prompt,
        schema: descriptor.parsed.schema,
        level: pool.input.providerLevel,
        deadline: pool.deadline,
        caps: pool.caps,
        continuation: descriptor.continuation,
        signal,
        outputSchema: pool.input.outputSchema,
      })
        .then(settle)
        .catch((error) => {
          settle(
            localFailureOutcome(
              `Provider search dispatch failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            ),
          );
        });
    }
    if (
      pending.length > 0 &&
      (signal.aborted ||
        Date.now() >= pool.deadline ||
        (activeCount === 0 && availableSlots <= 0))
    ) {
      const note =
        availableSlots <= 0
          ? 'The successful-call budget is exhausted. Wrap up.'
          : 'The successful-call budget or wall-clock cap is exhausted. Wrap up.';
      for (const index of pending.splice(0)) {
        outcomes[index] = localFailureOutcome(note);
      }
    }
    if (activeCount === 0) resolveAll();
  };
  pump();
  await allDone;
  for (let index = 0; index < outcomes.length; index += 1) {
    if (!outcomes[index]) {
      outcomes[index] = localFailureOutcome(
        'The successful-call budget or wall-clock cap is exhausted. Wrap up.',
      );
    }
  }
}

export async function executeProviderRoundCalls(options: {
  context: ProviderRunContext;
  calls: OpenAiToolCall[];
  parsedCalls: Array<ParsedToolCall | null>;
  acceptedRecords: ResearchRecord[];
  latestContinuationId?: string;
  searchCalls: number;
}): Promise<ProviderSearchOutcome[]> {
  const { context } = options;
  const outcomes: ProviderSearchOutcome[] = new Array(options.calls.length);
  const { descriptors, pending } = prepareCallDescriptors({
    calls: options.calls,
    parsedCalls: options.parsedCalls,
    mode: context.mode,
    acceptedRecords: options.acceptedRecords,
    latestContinuationId: options.latestContinuationId,
    outputSchema: context.input.outputSchema,
    outcomes,
  });
  await runProviderCallPool({
    input: context.input,
    adapter: context.adapter,
    levelLabel: context.levelLabel,
    caps: context.caps,
    deadline: context.deadline,
    signal: context.signal,
    pending,
    descriptors,
    outcomes,
    availableSlots: Math.max(
      0,
      context.input.maxSearches - options.searchCalls,
    ),
    nextSequence: context.nextSequence,
  });
  return outcomes;
}
