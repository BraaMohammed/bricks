/**
 * Shared types for the AI Deep Researcher backend.
 * Vocabulary: see CONTEXT.md. Decisions: see docs/adr/.
 */

export type RunStatus =
  | 'clarifying'
  | 'schema_proposed'
  | 'researching'
  | 'completed'
  | 'failed';

export interface OutputSchemaField {
  name: string;
  description: string;
}

/** The per-run, user-approved definition of the table's fields (CONTEXT.md). */
export interface OutputSchema {
  fields: OutputSchemaField[];
  /** Field names that identify a record; the Table Builder deduplicates on them. */
  identityColumns: string[];
  /** Three illustrative, clearly-fake rows shown before the run. */
  sampleRows: ResearchRecord[];
}

/** One row of the resulting table; keys are exactly the OutputSchema field names. */
export type ResearchRecord = Record<string, string>;

export interface ResearchSource {
  id: string;
  name: string;
  description: string;
  /** Whether this source can run with the current environment (API keys etc.). */
  isAvailable: () => boolean;
  /** Per-source instructions given to that source's Search Sub-Agent. */
  instructions: (goal: string, outputSchema: OutputSchema) => string;
}

export type DeepResearchRunMode =
  | 'new_run'
  | 'more_records'
  | 'enrich_records';

export type DeepResearchProviderId = 'bricks' | 'exa' | 'firecrawl' | 'parallel';

/**
 * The table size one execution is aiming for. Persisted so a retry resumes
 * toward the original target instead of re-applying an additional count.
 */
export interface DeepResearchRunExecution {
  mode: DeepResearchRunMode;
  /** Final total Records for this execution. */
  targetCount: number;
  /** The number of additional Records requested for more_records. */
  requestedAdditional?: number;
}

/** Internal provider continuation metadata; never exposed by the run API. */
export interface DeepResearchProviderState {
  provider: DeepResearchProviderId;
  level?: string;
  continuationId?: string;
  execution?: DeepResearchRunExecution;
}

export interface DeepResearchRun {
  id: string;
  goal: string;
  status: RunStatus;
  outputSchema: OutputSchema | null;
  providerState: DeepResearchProviderState | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeepResearchMessage {
  id: string;
  runId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface DeepResearchRecordRow {
  id: string;
  runId: string;
  data: ResearchRecord;
  createdAt: string;
}

export interface ChatRequest {
  runId?: string | null;
  messages: { role: 'user' | 'assistant'; content: string }[];
}

export type ChatReply =
  | { kind: 'clarification'; text: string }
  | { kind: 'output_schema_proposal'; text: string; outputSchema: OutputSchema }
  | {
      kind: 'more_records';
      text: string;
      additionalCount?: number;
    }
  | {
      kind: 'enrich_records';
      text: string;
      outputSchema: OutputSchema;
    }
  | { kind: 'new_run'; text: string };

export interface ChatResponse {
  runId: string;
  reply: ChatReply;
}

/** Backwards-compatible alias used by the orchestrator. */
export type DeepResearchChatReply = ChatReply;

export interface RunRequest {
  runId: string;
  outputSchema?: OutputSchema;
  targetCount?: number;
  mode?: DeepResearchRunMode;
}

export interface RunDetailResponse {
  run: {
    id: string;
    goal: string;
    status: RunStatus;
    outputSchema: OutputSchema | null;
    messages: DeepResearchMessage[];
    records: ResearchRecord[];
  };
}

/** Every event streamed by POST /api/deep-research/run. */
export type DeepResearchEvent =
  | {
      event: 'deep_research_started';
      runId: string;
      sources: { agentId: string; sourceName: string }[];
    }
  | { event: 'orchestrator_token_delta'; text: string }
  | { event: 'search_sub_agent_started'; agentId: string; sourceName: string }
  | { event: 'search_sub_agent_token_delta'; agentId: string; text: string }
  | {
      event: 'search_sub_agent_tool_call';
      agentId: string;
      toolName: string;
      toolInput: unknown;
    }
  | {
      event: 'search_sub_agent_finished';
      agentId: string;
      recordsFound: number;
      summary: string;
    }
  | { event: 'search_sub_agent_failed'; agentId: string; error: string }
  | {
      event: 'coverage_review_completed';
      decision: 'sufficient' | 'research_more';
      reason: string;
      reSpinNumber: number;
    }
  | { event: 'table_records_ready'; records: ResearchRecord[] }
  | { event: 'deep_research_completed'; totalRecords: number }
  | { event: 'deep_research_failed'; error: string };
