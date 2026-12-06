/**
 * provider-loop.ts
 *
 * Agentic Search Provider execution. The Orchestrator may issue several valid
 * calls in one turn; those calls run concurrently and their results fold in
 * tool-call order. Only successful calls consume budget. Every successful
 * round persists and emits an authoritative accepted full-table snapshot.
 */

import { getDeepResearchCaps } from './env';
import { emitRunEvent } from './event-bus';
import {
  streamChat,
  type OpenAiMessage,
  type OpenAiToolCall,
} from './llm';
import {
  coerceRecord,
} from './output-schema';
import { foldProviderRound, moreRecordsTargetMet } from './provider-round';
import { saveRunProgress } from './repository';
import { getSearchProvider } from './search-providers/registry';
import {
  asSearchProviderError,
  type ProviderErrorKind,
} from './search-providers/continuation';
import type {
  ProviderContinuation,
  SearchProviderId,
} from './search-providers/contract';
import type {
  DeepResearchProviderState,
  DeepResearchRunExecution,
  DeepResearchRunMode,
  OutputSchema,
  ResearchRecord,
} from './types';

const AGENTIC_SEARCH_TOOL = {
  type: 'function' as const,
  function: {
    name: 'agentic_search',
    description:
      'Run one agentic search with the Search Provider. You author the prompt and JSON Schema; enrichment calls also select rowIndexes.',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description:
            'Specific, self-contained research prompt. Refine the angle or scope on later calls.',
        },
        schema: {
          type: 'object',
          description:
            'Valid JSON Schema with a top-level records array of string-valued record objects.',
        },
        rowIndexes: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          description:
            'Enrichment only: execution-local row numbers to process in this call. Choose the chunk size yourself.',
        },
      },
      required: ['prompt', 'schema'],
    },
  },
};

const MAX_RESULT_ROWS_FOR_PROMPT = 10;

interface ParsedToolCall {
  prompt: string;
  schema: Record<string, unknown>;
  rowIndexes?: number[];
}

function parseToolCall(call: OpenAiToolCall): ParsedToolCall | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(call.arguments);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
  const schema = record.schema;
  if (!prompt || !schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return null;
  }

  let rowIndexes: number[] | undefined;
  if (record.rowIndexes !== undefined) {
    if (!Array.isArray(record.rowIndexes)) return null;
    rowIndexes = record.rowIndexes.map(Number);
  }

  return { prompt, schema: schema as Record<string, unknown>, rowIndexes };
}

function identitiesForPrompt(
  records: ResearchRecord[],
  outputSchema: OutputSchema,
): Record<string, string>[] {
  return records.map((record) =>
    Object.fromEntries(
      outputSchema.identityColumns.map((name) => [name, record[name] ?? '']),
    ),
  );
}

function providerLoopSystemPrompt(input: ProviderLoopInput): string {
  const adapter = getSearchProvider(input.providerId);
  const fields = input.outputSchema.fields
    .map((field) => `- "${field.name}": ${field.description}`)
    .join('\n');
  const baseFieldNames = new Set(
    (input.baseOutputSchema ?? input.outputSchema).fields.map(
      (field) => field.name,
    ),
  );
  const addedFields = input.outputSchema.fields.filter(
    (field) => !baseFieldNames.has(field.name),
  );
  const identity = input.outputSchema.identityColumns.join(', ');
  const existing = input.existingRecords ?? [];
  const identities = identitiesForPrompt(existing, input.outputSchema);
  const numberedRows = existing.map((record, index) => ({
    rowIndex: index + 1,
    ...record,
  }));

  const common = `You are the Orchestrator of Bricks' AI Deep Researcher using Search Provider "${adapter.label}".
Use agentic_search for every provider run. Author a fresh, valid JSON Schema on each call: a top-level object with a required records array; every property is an object like {"type":"string"}, never the bare string "string".
You may issue several independent tool calls in one turn; they run concurrently. Judge quality and relevance, but do not perform a separate duplicate-decision step: deterministic backend code is authoritative for identity dedupe and joins.
Failed requests do not consume the successful-call budget. A completed response with zero records is successful. Two zero-progress rounds is only a stopping suggestion, not a hard rule. Stop with a short plain-text wrap-up when the goal is satisfied.

Research goal:
${input.goal}

Approved fields:
${fields}
Identity Columns: ${identity}`;

  if (input.mode === 'more_records') {
    return `${common}

Mode: more_records. The current schema is locked. Find only additional unique Records; never pad with duplicates. Existing rows are preserved by the backend.
Current accepted rows: ${existing.length}. Desired final total: ${input.targetCount}.
Existing identities (provider avoidance is also applied by the backend):
${JSON.stringify(identities)}
Use different angles or segments across calls. Do not ask for or return the existing rows again.`;
  }

  if (input.mode === 'enrich_records') {
    return `${common}

Mode: enrich_records. Add/fill fields only. Return Identity Columns plus these additive fields: ${addedFields.map((field) => field.name).join(', ') || '(fill existing blank fields only)'}.
Never append Records. Missing answers remain blank. Do not copy full input rows back.
Current table with stable execution-local row numbers:
${JSON.stringify(numberedRows)}
Every call must include rowIndexes selecting exact rows from that table. You control adaptive chunk sizes and counts across rounds; issue independent chunks concurrently when useful. Provider output must contain Identity Columns and enrichment fields only.`;
  }

  return `${common}

Mode: new_run. Collect distinct Records that satisfy the goal, up to ${input.targetCount}. Each tool call returns one agentic provider result. Refine prompts instead of repeating them.`;
}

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

export interface ProviderLoopInput {
  runId: string;
  goal: string;
  outputSchema: OutputSchema;
  baseOutputSchema?: OutputSchema;
  providerId: SearchProviderId;
  providerLevel: string;
  providerContinuationId?: string;
  maxSearches: number;
  targetCount: number;
  mode: DeepResearchRunMode;
  existingRecords?: ResearchRecord[];
  execution?: DeepResearchRunExecution;
  model?: string;
  signal?: AbortSignal;
}

export interface ProviderLoopResult {
  totalRecords: number;
  searchCalls: number;
}

interface ToolResultPayload {
  recordsFound: number;
  records: ResearchRecord[];
  stopReason?: string;
  usage?: { costUsd?: number; credits?: number };
  note?: string;
}

interface ProviderSearchOutcome {
  payload: ToolResultPayload;
  successful: boolean;
  candidates: ResearchRecord[];
  continuationId?: string;
  errorKind?: ProviderErrorKind;
  error?: string;
}

interface OneProviderSearchInput {
  runId: string;
  outputSchema: OutputSchema;
  adapter: ReturnType<typeof getSearchProvider>;
  agentId: string;
  sourceName: string;
  prompt: string;
  schema: Record<string, unknown>;
  level: string;
  deadline: number;
  caps: ReturnType<typeof getDeepResearchCaps>;
  continuation?: ProviderContinuation;
  signal?: AbortSignal;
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
    const timeout = AbortSignal.timeout(Math.max(1_000, maxWaitMs));
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout;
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

    const incomplete = new Set([
      'aborted',
      'action_required',
      'cancelled',
      'stopped',
      'timeout',
      'max_wait_timeout',
      'time_limit_reached',
    ]);
    if (result.stopReason && incomplete.has(result.stopReason)) {
      throw asSearchProviderError(
        new Error(`Provider call ended early: ${result.stopReason}`),
        input.adapter.label,
      );
    }

    const candidates: ResearchRecord[] = [];
    for (const record of result.records ?? []) {
      const coerced = coerceRecord(record, input.outputSchema);
      if (coerced) candidates.push(coerced);
    }
    const summary = candidates.length
      ? `${candidates.length} record(s) returned.`
      : result.text?.slice(0, 200) || 'Completed with no records.';
    emitRunEvent(input.runId, {
      event: 'search_sub_agent_finished',
      agentId: input.agentId,
      recordsFound: candidates.length,
      summary,
    });

    return {
      successful: true,
      candidates,
      continuationId: result.continuationId,
      payload: {
        recordsFound: candidates.length,
        records: candidates.slice(0, MAX_RESULT_ROWS_FOR_PROMPT),
        ...(result.stopReason ? { stopReason: result.stopReason } : {}),
        ...(result.usage ? { usage: result.usage } : {}),
        ...(statusNote.length ? { note: statusNote.join(' ') } : {}),
      },
    };
  } catch (err) {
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
          : 'Retryable provider/network error. You may retry this request at most 3 times with prompt guidance; this failed request did not consume budget.';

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

export async function runProviderLoop(
  input: ProviderLoopInput,
): Promise<ProviderLoopResult> {
  const adapter = getSearchProvider(input.providerId);
  const caps = getDeepResearchCaps();
  const deadline = Date.now() + caps.maxWallClockMs;
  const levelLabel =
    adapter.levels().find((level) => level.id === input.providerLevel)?.label ??
    input.providerLevel;
  const mode = input.mode ?? 'new_run';
  const normalizedInput = { ...input, mode };
  const messages: OpenAiMessage[] = [
    { role: 'system', content: providerLoopSystemPrompt(normalizedInput) },
    {
      role: 'user',
      content:
        mode === 'enrich_records'
          ? 'Start enrichment. Select rows with rowIndexes and call agentic_search.'
          : mode === 'more_records'
            ? 'Find additional unique Records now. Call agentic_search.'
            : 'Start the research. Call agentic_search with your first authored prompt and schema.',
    },
  ];

  const stored = input.existingRecords ?? [];
  let acceptedRecords = stored.map((record) =>
    Object.fromEntries(
      input.outputSchema.fields.map((field) => [
        field.name,
        record[field.name] ?? '',
      ]),
    ),
  );
  let latestContinuationId = input.providerContinuationId;
  let searchCalls = 0;
  let providerCallSequence = 0;
  let invalidCallStreak = 0;
  let budgetExhaustedTurns = 0;
  const execution: DeepResearchRunExecution = input.execution ?? {
    mode,
    targetCount: input.targetCount,
  };

  while (Date.now() < deadline) {
    if (moreRecordsTargetMet(mode, acceptedRecords.length, input.targetCount)) {
      break;
    }
    // Keep the Orchestrator's view of the accepted table current while the
    // execution-local row numbers stay stable across enrichment rounds.
    messages[0] = {
      role: 'system',
      content: providerLoopSystemPrompt({
        ...normalizedInput,
        existingRecords: acceptedRecords,
      }),
    };

    let turn;
    try {
      turn = await streamChat({
        messages,
        tools: [AGENTIC_SEARCH_TOOL],
        onTextDelta: (text) =>
          emitRunEvent(input.runId, { event: 'orchestrator_token_delta', text }),
        abortSignal: input.signal,
        maxTokens: 1_800,
        temperature: 0.3,
        model: input.model,
      });
    } catch (err) {
      throw new Error(
        `Orchestrator turn failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const calls = turn.toolCalls.filter(
      (call) => call.name === AGENTIC_SEARCH_TOOL.function.name,
    );
    if (calls.length === 0) break;

    if (searchCalls >= input.maxSearches) {
      budgetExhaustedTurns += 1;
      if (budgetExhaustedTurns >= 3) break;
    } else {
      budgetExhaustedTurns = 0;
    }

    const parsedCalls = calls.map(parseToolCall);
    if (parsedCalls.every((call) => call === null)) {
      invalidCallStreak += 1;
      if (invalidCallStreak >= 3) break;
    } else {
      invalidCallStreak = 0;
    }

    messages.push({
      role: 'assistant',
      content: turn.text || null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    const outcomes: ProviderSearchOutcome[] = new Array(calls.length);
    const runnable: Promise<void>[] = [];
    let reservedSlots = Math.max(0, input.maxSearches - searchCalls);

    calls.forEach((call, index) => {
      const parsed = parsedCalls[index];
      const fail = (note: string): void => {
        outcomes[index] = {
          successful: false,
          candidates: [],
          payload: { recordsFound: 0, records: [], note },
        };
      };

      if (!parsed) {
        fail('Invalid tool input: prompt must be non-empty and schema must be an object. Correct the call.');
        return;
      }
      if (reservedSlots <= 0 || Date.now() >= deadline) {
        fail('The successful-call budget or wall-clock cap is exhausted. Wrap up.');
        return;
      }

      let continuation: ProviderContinuation | undefined;
      if (mode !== 'new_run') {
        const selectionPool = acceptedRecords;
        if (mode === 'more_records') {
          continuation = {
            mode,
            previousId: latestContinuationId,
            exclusions: identitiesForPrompt(selectionPool, input.outputSchema),
            selectedRecords: [],
          };
        } else {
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
            fail(
              `Enrichment requires valid rowIndexes from 1 to ${selectionPool.length}. Correct the call.`,
            );
            return;
          }
          continuation = {
            mode,
            previousId: latestContinuationId,
            exclusions: [],
            selectedRecords: [...new Set(rowIndexes)].map((rowIndex) => ({
              rowIndex,
              record: selectionPool[rowIndex - 1],
            })),
          };
        }
      }

      reservedSlots -= 1;
      providerCallSequence += 1;
      const agentId = `${input.providerId}-${providerCallSequence}`;
      runnable.push(
        runOneProviderSearch({
          runId: input.runId,
          adapter,
          agentId,
          sourceName: `${adapter.label} · ${levelLabel}`,
          prompt: parsed.prompt,
          schema: parsed.schema,
          level: input.providerLevel,
          deadline,
          caps,
          continuation,
          signal: input.signal,
          outputSchema: input.outputSchema,
        }).then((outcome) => {
          outcomes[index] = outcome;
        }),
      );
    });

    await Promise.all(runnable);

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

    const successfulBefore = searchCalls;
    const folded = foldProviderRound(
      { records: acceptedRecords, successfulCalls: searchCalls, latestContinuationId },
      outcomes,
      mode,
      input.outputSchema,
      input.targetCount,
    );
    acceptedRecords = folded.records;
    searchCalls = folded.successfulCalls;
    latestContinuationId = folded.latestContinuationId;
    const anySuccess = searchCalls > successfulBefore;

    if (anySuccess) {
      const providerState: DeepResearchProviderState = {
        provider: input.providerId,
        ...(input.providerLevel ? { level: input.providerLevel } : {}),
        ...(latestContinuationId
          ? { continuationId: latestContinuationId }
          : {}),
        execution,
      };
      await saveRunProgress(input.runId, acceptedRecords, providerState);
      emitRunEvent(input.runId, {
        event: 'table_records_ready',
        records: acceptedRecords,
      });
    }

    if (fatalError) throw new Error(fatalError);
  }

  return { totalRecords: acceptedRecords.length, searchCalls };
}
