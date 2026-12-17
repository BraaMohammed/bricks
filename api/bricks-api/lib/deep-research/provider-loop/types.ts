import type { DeepResearchCaps } from '../env';
import type { ProviderErrorKind } from '../search-providers/continuation';
import type {
  ProviderContinuation,
  SearchProviderAdapter,
  SearchProviderId,
} from '../search-providers/contract';
import type {
  DeepResearchRunExecution,
  DeepResearchRunMode,
  OutputSchema,
  ResearchRecord,
} from '../types';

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
  /** Defaults to `new_run` for legacy provider-loop callers. */
  mode?: DeepResearchRunMode;
  existingRecords?: ResearchRecord[];
  execution?: DeepResearchRunExecution;
  model?: string;
  signal?: AbortSignal;
}

export interface ProviderLoopResult {
  totalRecords: number;
  searchCalls: number;
  orchestratorFailed?: true;
  abortedByClient?: true;
  capReached?: true;
}

export interface ParsedToolCall {
  prompt: string;
  schema: Record<string, unknown>;
  rowIndexes?: number[];
}

export interface ToolResultPayload {
  recordsFound: number;
  records: ResearchRecord[];
  stopReason?: string;
  usage?: { costUsd?: number; credits?: number };
  note?: string;
}

interface ProviderSearchOutcomeBase {
  payload: ToolResultPayload;
  candidates: ResearchRecord[];
  continuationId?: string;
}

export type ProviderSearchOutcome =
  | (ProviderSearchOutcomeBase & {
      successful: true;
      partialStopReason?: string;
      /** Local refusals are failures, never successful calls. */
      local?: false;
      errorKind?: never;
      error?: never;
    })
  | (ProviderSearchOutcomeBase & {
      successful: false;
      /** True for local dispatch refusals (invalid input/budget) rather than provider calls. */
      local?: boolean;
      errorKind?: ProviderErrorKind;
      error?: string;
      partialStopReason?: never;
    });

export interface RetryableStreakState {
  consecutive: number;
  lastError?: string;
}

export interface ProviderCallDescriptor {
  parsed: ParsedToolCall;
  continuation?: ProviderContinuation;
}

export interface OneProviderSearchInput {
  runId: string;
  outputSchema: OutputSchema;
  adapter: SearchProviderAdapter;
  agentId: string;
  sourceName: string;
  prompt: string;
  schema: Record<string, unknown>;
  level: string;
  deadline: number;
  caps: DeepResearchCaps;
  continuation?: ProviderContinuation;
  signal?: AbortSignal;
}

export interface ProviderCallPoolInput {
  input: ProviderLoopInput;
  adapter: SearchProviderAdapter;
  levelLabel: string;
  caps: DeepResearchCaps;
  deadline: number;
  signal: AbortSignal;
  pending: number[];
  descriptors: Map<number, ProviderCallDescriptor>;
  outcomes: ProviderSearchOutcome[];
  availableSlots: number;
  nextSequence: () => number;
}

interface ProviderRunContextBase {
  input: ProviderLoopInput;
  adapter: SearchProviderAdapter;
  caps: DeepResearchCaps;
  deadline: number;
  levelLabel: string;
  signal: AbortSignal;
  nextSequence: () => number;
  execution: DeepResearchRunExecution;
}

/** Shared execution state; enrichment contexts always carry a base schema. */
export type ProviderRunContext =
  | (ProviderRunContextBase & {
      mode: 'enrich_records';
      baseOutputSchema: OutputSchema;
    })
  | (ProviderRunContextBase & {
      mode: 'new_run' | 'more_records';
      baseOutputSchema?: undefined;
    });
