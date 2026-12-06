import { create } from 'zustand';
import { useDataStore, type DataRow } from '@/stores/useDataStore';
import { deepResearchUrl } from '@/lib/deepResearch/backendUrl';
import { consumeSseStream } from '@/lib/deepResearch/sse';
import type {
  ChatMessage,
  ChatResponseBody,
  DeepResearchRunMode,
  CoverageReviewState,
  DeepResearchEvent,
  OutputSchema,
} from '@/lib/deepResearch/types';

export type DeepResearchPhase =
  | 'idle'
  | 'clarifying'
  | 'schema_review'
  | 'researching'
  | 'results_review'
  | 'failed';

export type AgentRunStatus = 'running' | 'finished' | 'failed';

export interface AgentStatus {
  sourceName: string;
  status: AgentRunStatus;
  recordsFound: number;
  error?: string;
}

export type TranscriptItem =
  | { type: 'token'; agentId: string; text: string }
  | { type: 'tool_call'; agentId: string; toolName: string; toolInput: unknown }
  | { type: 'status'; agentId: string; text: string };

export const ORCHESTRATOR_AGENT_ID = 'orchestrator';

export const DEEP_RESEARCH_MODEL_STORAGE_KEY = 'deep_research_model';
export const DEFAULT_DEEP_RESEARCH_MODEL = 'deepseek-v4.1-flash';

export type DeepResearchSearchProvider = 'bricks' | 'exa' | 'firecrawl' | 'parallel';

export const DEEP_RESEARCH_SEARCH_PROVIDER_STORAGE_KEY = 'deep_research_search_provider';
export const DEEP_RESEARCH_MAX_SEARCHES_STORAGE_KEY = 'deep_research_max_searches';
export const DEEP_RESEARCH_PROVIDER_LEVELS_STORAGE_KEY = 'deep_research_provider_levels';

const DEFAULT_SEARCH_PROVIDER: DeepResearchSearchProvider = 'bricks';
const DEFAULT_MAX_SEARCHES = 3;
const MIN_MAX_SEARCHES = 1;
const MAX_MAX_SEARCHES = 8;

const SEARCH_PROVIDER_IDS: DeepResearchSearchProvider[] = [
  'bricks',
  'exa',
  'firecrawl',
  'parallel',
];

const readStoredModel = (): string => {
  try {
    const stored = localStorage.getItem(DEEP_RESEARCH_MODEL_STORAGE_KEY);
    return stored && stored.trim() ? stored.trim() : DEFAULT_DEEP_RESEARCH_MODEL;
  } catch {
    return DEFAULT_DEEP_RESEARCH_MODEL;
  }
};

const readStoredSearchProvider = (): DeepResearchSearchProvider => {
  try {
    const stored = localStorage.getItem(DEEP_RESEARCH_SEARCH_PROVIDER_STORAGE_KEY);
    if (stored && SEARCH_PROVIDER_IDS.includes(stored as DeepResearchSearchProvider)) {
      return stored as DeepResearchSearchProvider;
    }
  } catch {
    return DEFAULT_SEARCH_PROVIDER;
  }
  return DEFAULT_SEARCH_PROVIDER;
};

const readStoredMaxSearches = (): number => {
  try {
    const stored = localStorage.getItem(DEEP_RESEARCH_MAX_SEARCHES_STORAGE_KEY);
    const parsed = stored ? Number.parseInt(stored, 10) : Number.NaN;
    if (
      Number.isInteger(parsed) &&
      parsed >= MIN_MAX_SEARCHES &&
      parsed <= MAX_MAX_SEARCHES
    ) {
      return parsed;
    }
  } catch {
    return DEFAULT_MAX_SEARCHES;
  }
  return DEFAULT_MAX_SEARCHES;
};

const readStoredProviderLevels = (): Record<string, string> => {
  try {
    const stored = localStorage.getItem(DEEP_RESEARCH_PROVIDER_LEVELS_STORAGE_KEY);
    if (!stored) return {};
    const parsed = JSON.parse(stored) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const levels: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.trim()) {
        levels[key] = value.trim();
      }
    }
    return levels;
  } catch {
    return {};
  }
};

const writeLocalStorage = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
};

export interface DeepResearchState {
  phase: DeepResearchPhase;
  runId: string | null;
  messages: ChatMessage[];
  outputSchema: OutputSchema | null;
  agentStatuses: Record<string, AgentStatus>;
  transcript: TranscriptItem[];
  records: DataRow[];
  totalRecords: number | null;
  coverageReview: CoverageReviewState | null;
  error: string | null;
  isSendingChat: boolean;
  model: string;
  searchProvider: DeepResearchSearchProvider;
  maxSearches: number;
  providerLevel: Record<string, string>;
  runMode: DeepResearchRunMode;
  targetCount: number | null;
}

export interface DeepResearchActions {
  setModel: (model: string) => void;
  setSearchProvider: (searchProvider: DeepResearchSearchProvider) => void;
  setMaxSearches: (maxSearches: number) => void;
  setProviderLevel: (providerId: string, levelId: string) => void;
  sendClarificationMessage: (content: string) => Promise<ChatResponseBody | null>;
  activateNewRun: (completion: ChatResponseBody) => void;
  approveOutputSchema: () => boolean;
  editOutputSchema: (updater: (schema: OutputSchema) => OutputSchema) => void;
  addOutputSchemaField: () => void;
  removeOutputSchemaField: (name: string) => void;
  renameOutputSchemaField: (oldName: string, newName: string) => string;
  setOutputSchemaFieldDescription: (name: string, description: string) => void;
  toggleIdentityColumn: (name: string) => void;
  startRun: (mode?: DeepResearchRunMode, targetCount?: number) => boolean;
  stopRun: () => void;
  resetRun: () => void;
  continueChatting: () => void;
  reviewResults: () => void;
  pushToEnrichment: () => boolean;
  applyEvent: (event: DeepResearchEvent) => void;
}

let activeAbortController: AbortController | null = null;

export function setDeepResearchAbortController(controller: AbortController | null) {
  activeAbortController = controller;
}

const initialState: DeepResearchState = {
  phase: 'idle',
  runId: null,
  messages: [],
  outputSchema: null,
  agentStatuses: {},
  transcript: [],
  records: [],
  totalRecords: null,
  coverageReview: null,
  error: null,
  isSendingChat: false,
  model: readStoredModel(),
  searchProvider: readStoredSearchProvider(),
  maxSearches: readStoredMaxSearches(),
  providerLevel: readStoredProviderLevels(),
  runMode: 'new_run',
  targetCount: null,
};

const normalizeOutputSchema = (schema: OutputSchema | null | undefined): OutputSchema => {
  const fields = (schema?.fields ?? [])
    .filter((field) => field && typeof field.name === 'string')
    .map((field) => ({
      name: field.name,
      description: typeof field.description === 'string' ? field.description : '',
    }));
  const fieldNames = new Set(fields.map((field) => field.name));
  const identityColumns = (schema?.identityColumns ?? []).filter((name) =>
    fieldNames.has(name)
  );
  const sampleRows = (schema?.sampleRows ?? [])
    .filter((row) => row && typeof row === 'object')
    .map((row) => {
      const normalized: Record<string, string> = {};
      for (const [key, value] of Object.entries(row)) {
        normalized[key] = value === null || value === undefined ? '' : String(value);
      }
      return normalized;
    });
  return { fields, identityColumns, sampleRows };
};

export const IDENTITY_COLUMNS_ERROR =
  'Select at least one unique key before starting research.';

export function validateOutputSchema(schema: OutputSchema | null): string | null {
  if (!schema || schema.fields.length === 0) {
    return 'The Output Schema needs at least one field.';
  }
  const names = schema.fields.map((field) => field.name.trim());
  if (names.some((name) => name.length === 0)) {
    return 'Every Output Schema field needs a name.';
  }
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) {
      return `"${name}" is used twice. Field names must be unique.`;
    }
    seen.add(key);
  }
  if (!schema || schema.identityColumns.length === 0) {
    return IDENTITY_COLUMNS_ERROR;
  }
  return null;
}

const appendTokenDelta = (
  transcript: TranscriptItem[],
  agentId: string,
  text: string
): TranscriptItem[] => {
  const last = transcript[transcript.length - 1];
  if (last && last.type === 'token' && last.agentId === agentId) {
    return [...transcript.slice(0, -1), { type: 'token', agentId, text: last.text + text }];
  }
  return [...transcript, { type: 'token', agentId, text }];
};

const appendStatusItem = (
  transcript: TranscriptItem[],
  agentId: string,
  text: string
): TranscriptItem[] => [...transcript, { type: 'status', agentId, text }];

const normalizeRecords = (
  incoming: DataRow[] | undefined,
  schema: OutputSchema | null
): DataRow[] => {
  if (!Array.isArray(incoming)) return [];
  const fieldNames = schema?.fields.map((field) => field.name) ?? [];
  const records: DataRow[] = [];

  for (const record of incoming) {
    if (!record || typeof record !== 'object') continue;
    const keys = fieldNames.length > 0 ? fieldNames : Object.keys(record);
    const normalized: DataRow = {};
    for (const key of keys) {
      const value = record[key];
      normalized[key] = value === null || value === undefined ? '' : String(value);
    }
    records.push(normalized);
  }
  return records;
};

const normalizeIdentityPart = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return trimmed.toLowerCase();
    }
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${pathname}${url.search}${url.hash}`;
  } catch {
    return trimmed.toLowerCase();
  }
};

const identityKeyForRecord = (
  record: DataRow,
  schema: OutputSchema | null
): string | null => {
  if (!schema) return null;
  const columns = schema.identityColumns.filter((name) =>
    schema.fields.some((field) => field.name === name)
  );
  if (columns.length === 0) return null;
  const parts = columns.map((column) => normalizeIdentityPart(record[column] ?? ''));
  if (parts.some((part) => !part)) return null;
  return JSON.stringify(parts);
};

const fullRecordKey = (record: DataRow, schema: OutputSchema | null): string => {
  const fieldNames = schema?.fields.map((field) => field.name) ?? Object.keys(record);
  return JSON.stringify(fieldNames.map((name) => record[name] ?? ''));
};

const mergeTableSnapshot = (
  mode: DeepResearchRunMode,
  existing: DataRow[],
  incoming: DataRow[],
  schema: OutputSchema | null
): DataRow[] => {
  const normalizedIncoming = normalizeRecords(incoming, schema);
  if (mode === 'new_run') return normalizedIncoming;

  if (mode === 'enrich_records') {
    const fieldNames = schema?.fields.map((field) => field.name) ?? [];
    const patches = new Map<string, DataRow>();
    const ambiguousIdentities = new Set<string>();
    const existingKeyCounts = new Map<string, number>();

    for (const record of existing) {
      const key = identityKeyForRecord(record, schema);
      if (!key) continue;
      existingKeyCounts.set(key, (existingKeyCounts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of existingKeyCounts) {
      if (count > 1) ambiguousIdentities.add(key);
    }

    for (const record of normalizedIncoming) {
      const key = identityKeyForRecord(record, schema);
      if (!key) continue;
      if (patches.has(key)) ambiguousIdentities.add(key);
      patches.set(key, record);
    }

    return existing.map((record) => {
      const key = identityKeyForRecord(record, schema);
      if (!key || ambiguousIdentities.has(key)) return record;
      const patch = patches.get(key);
      if (!patch) return record;

      const keysToFill = fieldNames.length > 0 ? fieldNames : Object.keys(patch);
      let changed = false;
      const next: DataRow = { ...record };
      for (const name of keysToFill) {
        if (schema?.identityColumns.includes(name)) continue;
        const currentValue = (next[name] ?? '').trim();
        const patchValue = (patch[name] ?? '').trim();
        if (!currentValue && patchValue) {
          next[name] = patch[name] ?? '';
          changed = true;
        }
      }
      return changed ? next : record;
    });
  }

  const merged = [...existing];
  const byIdentity = new Map<string, number>();
  const byFullRecord = new Map<string, number>();
  merged.forEach((record, index) => {
    const key = identityKeyForRecord(record, schema);
    if (key) byIdentity.set(key, index);
    byFullRecord.set(fullRecordKey(record, schema), index);
  });

  for (const record of normalizedIncoming) {
    const key = identityKeyForRecord(record, schema);
    const fullKey = fullRecordKey(record, schema);
    if (key ? byIdentity.has(key) : byFullRecord.has(fullKey)) continue;
    const index = merged.length;
    merged.push(record);
    if (key) byIdentity.set(key, index);
    byFullRecord.set(fullKey, index);
  }
  return merged;
};

export const useDeepResearchStore = create<DeepResearchState & DeepResearchActions>()(
  (set, get) => ({
    ...initialState,

    setModel: (model) => {
      set({ model });
      writeLocalStorage(DEEP_RESEARCH_MODEL_STORAGE_KEY, model);
    },

    setSearchProvider: (searchProvider) => {
      set({ searchProvider });
      writeLocalStorage(DEEP_RESEARCH_SEARCH_PROVIDER_STORAGE_KEY, searchProvider);
    },

    setMaxSearches: (maxSearches) => {
      const clamped = Math.min(
        MAX_MAX_SEARCHES,
        Math.max(MIN_MAX_SEARCHES, Math.round(maxSearches))
      );
      set({ maxSearches: clamped });
      writeLocalStorage(DEEP_RESEARCH_MAX_SEARCHES_STORAGE_KEY, String(clamped));
    },

    setProviderLevel: (providerId, levelId) => {
      if (!providerId || !levelId) return;
      const next = { ...get().providerLevel, [providerId]: levelId };
      set({ providerLevel: next });
      writeLocalStorage(DEEP_RESEARCH_PROVIDER_LEVELS_STORAGE_KEY, JSON.stringify(next));
    },

    sendClarificationMessage: async (content) => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const { isSendingChat, phase, runId, messages, model } = get();
      if (isSendingChat || phase === 'researching') return null;

      const nextMessages: ChatMessage[] = [...messages, { role: 'user', content: trimmed }];
      set({
        messages: nextMessages,
        isSendingChat: true,
        error: null,
        phase: phase === 'idle' ? 'clarifying' : phase,
      });

      let streamingText = '';
      let completed: ChatResponseBody | null = null;
      let streamError: string | null = null;

      const showStreamingBubble = () => {
        set({
          messages: [...nextMessages, { role: 'assistant', content: streamingText }],
        });
      };

      const handleChatEvent = (payload: string) => {
        let event: DeepResearchEvent;
        try {
          event = JSON.parse(payload) as DeepResearchEvent;
        } catch {
          return;
        }

        switch (event.event) {
          case 'clarifier_token_delta': {
            if (event.text) {
              streamingText += event.text;
              showStreamingBubble();
            }
            break;
          }
          case 'chat_done': {
            completed = {
              runId: event.runId,
              reply: event.reply,
              ...(event.messages ? { messages: event.messages } : {}),
            };
            break;
          }
          case 'chat_failed': {
            streamError = event.error || 'The Orchestrator chat failed.';
            break;
          }
          default:
            break;
        }
      };

      try {
        const response = await fetch(deepResearchUrl('/chat'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId, messages: nextMessages, model }),
        });
        if (!response.ok) {
          throw new Error(`The Orchestrator chat request failed (${response.status}).`);
        }
        if (!response.body) {
          throw new Error('The Orchestrator chat response has no stream body.');
        }

        await consumeSseStream(response.body, handleChatEvent);

        if (!completed) {
          throw new Error(
            streamError ?? 'The Orchestrator chat stream ended without a reply.',
          );
        }

        const { reply } = completed;
        const finalText = reply.text?.trim() ? reply.text : streamingText;

        if (completed.runId && completed.runId !== runId) {
          // The Orchestrator split the conversation into a new run. Do not
          // switch tables here: the page confirms first when a visible table
          // would be replaced, then calls activateNewRun.
          set({
            messages: [
              ...nextMessages,
              { role: 'assistant', content: finalText },
            ],
            isSendingChat: false,
            error: null,
          });
          return { ...completed, reply: { ...reply, text: finalText } };
        }

        if (reply.kind === 'new_run') {
          set({ messages, isSendingChat: false, error: null });
          return { ...completed, reply: { ...reply, text: finalText } };
        }

        const nextState: Partial<DeepResearchState> = {
          runId: completed.runId ?? runId,
          messages: [...nextMessages, { role: 'assistant', content: finalText }],
          isSendingChat: false,
          error: null,
        };

        if (reply.kind === 'output_schema_proposal') {
          nextState.outputSchema = normalizeOutputSchema(reply.outputSchema);
          nextState.phase = 'schema_review';
        } else if (reply.kind === 'enrich_records') {
          nextState.outputSchema = normalizeOutputSchema(reply.outputSchema);
          nextState.phase = 'schema_review';
        }
        set(nextState);
        return { ...completed, reply: { ...reply, text: finalText } };
      } catch (err) {
        set({
          isSendingChat: false,
          error:
            err instanceof Error
              ? err.message
              : 'Failed to reach the AI Deep Researcher backend.',
        });
        return null;
      }
    },

    activateNewRun: (completion) => {
      const current = get();
      const switchedSchema =
        completion.reply.kind === 'output_schema_proposal' ||
        completion.reply.kind === 'enrich_records'
          ? normalizeOutputSchema(completion.reply.outputSchema)
          : null;
      set({
        ...initialState,
        runId: completion.runId,
        messages:
          completion.messages && completion.messages.length > 0
            ? completion.messages
            : [{ role: 'assistant', content: completion.reply.text }],
        outputSchema: switchedSchema,
        phase: switchedSchema ? 'schema_review' : 'clarifying',
        model: current.model,
        searchProvider: current.searchProvider,
        maxSearches: current.maxSearches,
        providerLevel: current.providerLevel,
      });
    },

    approveOutputSchema: () => {
      const { outputSchema } = get();
      const problem = validateOutputSchema(outputSchema);
      if (problem) {
        set({ phase: 'schema_review', error: problem });
        return false;
      }
      set({ error: null });
      return true;
    },

    editOutputSchema: (updater) => {
      const { outputSchema } = get();
      if (!outputSchema) return;
      set({ outputSchema: updater(outputSchema) });
    },

    addOutputSchemaField: () => {
      const { outputSchema } = get();
      if (!outputSchema) return;
      const taken = new Set(outputSchema.fields.map((field) => field.name.toLowerCase()));
      let index = outputSchema.fields.length + 1;
      while (taken.has(`field ${index}`)) index += 1;
      const name = `Field ${index}`;
      set({
        outputSchema: {
          ...outputSchema,
          fields: [...outputSchema.fields, { name, description: '' }],
          sampleRows: outputSchema.sampleRows.map((row) => ({ ...row, [name]: '' })),
        },
      });
    },

    removeOutputSchemaField: (name) => {
      const { outputSchema } = get();
      if (!outputSchema) return;
      set({
        outputSchema: {
          fields: outputSchema.fields.filter((field) => field.name !== name),
          identityColumns: outputSchema.identityColumns.filter((column) => column !== name),
          sampleRows: outputSchema.sampleRows.map((row) => {
            const { [name]: _removed, ...rest } = row;
            return rest;
          }),
        },
      });
    },

    renameOutputSchemaField: (oldName, newName) => {
      const { outputSchema } = get();
      if (!outputSchema) return oldName;
      const trimmed = newName.trim();
      if (!trimmed || trimmed === oldName) return oldName;
      const isDuplicate = outputSchema.fields.some(
        (field) =>
          field.name !== oldName && field.name.toLowerCase() === trimmed.toLowerCase()
      );
      if (isDuplicate) return oldName;
      set({
        outputSchema: {
          fields: outputSchema.fields.map((field) =>
            field.name === oldName ? { ...field, name: trimmed } : field
          ),
          identityColumns: outputSchema.identityColumns.map((column) =>
            column === oldName ? trimmed : column
          ),
          sampleRows: outputSchema.sampleRows.map((row) => {
            const { [oldName]: value, ...rest } = row;
            return { ...rest, [trimmed]: value ?? '' };
          }),
        },
      });
      return trimmed;
    },

    setOutputSchemaFieldDescription: (name, description) => {
      get().editOutputSchema((schema) => ({
        ...schema,
        fields: schema.fields.map((field) =>
          field.name === name ? { ...field, description } : field
        ),
      }));
    },

    toggleIdentityColumn: (name) => {
      get().editOutputSchema((schema) => ({
        ...schema,
        identityColumns: schema.identityColumns.includes(name)
          ? schema.identityColumns.filter((column) => column !== name)
          : [...schema.identityColumns, name],
      }));
    },

    startRun: (mode = 'new_run', targetCount) => {
      const { runId } = get();
      if (!runId) {
        set({ error: 'The Deep Research Run has no run id yet. Send a goal first.' });
        return false;
      }
      if (!get().approveOutputSchema()) return false;
      set({
        phase: 'researching',
        agentStatuses: {},
        transcript: [],
        ...(mode === 'new_run' ? { totalRecords: null } : {}),
        coverageReview: null,
        error: null,
        runMode: mode,
        targetCount: targetCount ?? null,
      });
      return true;
    },

    stopRun: () => {
      const controller = activeAbortController;
      activeAbortController = null;
      if (controller) controller.abort();

      const { phase, records, outputSchema, transcript } = get();
      if (phase !== 'researching') return;
      set({
        phase:
          records.length > 0 ? 'results_review' : outputSchema ? 'schema_review' : 'clarifying',
        transcript: appendStatusItem(
          transcript,
          ORCHESTRATOR_AGENT_ID,
          'Deep Research Run stopped by the user.'
        ),
      });
    },

    resetRun: () => {
      const controller = activeAbortController;
      activeAbortController = null;
      if (controller) controller.abort();
      set({
        ...initialState,
        model: get().model,
        searchProvider: get().searchProvider,
        maxSearches: get().maxSearches,
        providerLevel: get().providerLevel,
      });
    },

    continueChatting: () => {
      const { outputSchema, phase } = get();
      set({
        phase: outputSchema ? 'schema_review' : 'clarifying',
        ...(phase === 'failed' ? {} : { error: null }),
      });
    },

    reviewResults: () => {
      if (get().records.length === 0) return;
      set({ phase: 'results_review', error: null });
    },

    pushToEnrichment: () => {
      const { outputSchema, records } = get();
      if (!outputSchema || records.length === 0) return false;
      const headers = outputSchema.fields.map((field) => field.name);
      if (headers.length === 0) return false;
      const rows: DataRow[] = records.map((record) => {
        const row: DataRow = {};
        for (const header of headers) {
          row[header] = record[header] ?? '';
        }
        return row;
      });
      useDataStore.getState().setData(headers, rows);
      return true;
    },

    applyEvent: (event) => {
      switch (event.event) {
        case 'deep_research_started': {
          const agentStatuses: Record<string, AgentStatus> = {};
          for (const source of event.sources ?? []) {
            agentStatuses[source.agentId] = {
              sourceName: source.sourceName,
              status: 'running',
              recordsFound: 0,
            };
          }
          const sourceCount = Object.keys(agentStatuses).length;
          set({
            phase: 'researching',
            runId: event.runId ?? get().runId,
            agentStatuses,
            transcript: appendStatusItem(
              get().transcript,
              ORCHESTRATOR_AGENT_ID,
              `Deep Research Run started — ${sourceCount} Research Source${
                sourceCount === 1 ? '' : 's'
              } assigned.`
            ),
          });
          break;
        }

        case 'orchestrator_token_delta': {
          if (event.text) {
            set({
              transcript: appendTokenDelta(
                get().transcript,
                ORCHESTRATOR_AGENT_ID,
                event.text
              ),
            });
          }
          break;
        }

        case 'search_sub_agent_started': {
          set({
            agentStatuses: {
              ...get().agentStatuses,
              [event.agentId]: {
                sourceName: event.sourceName,
                status: 'running',
                recordsFound: 0,
              },
            },
            transcript: appendStatusItem(
              get().transcript,
              event.agentId,
              `Searching ${event.sourceName}.`
            ),
          });
          break;
        }

        case 'search_sub_agent_token_delta': {
          if (event.text) {
            set({
              transcript: appendTokenDelta(get().transcript, event.agentId, event.text),
            });
          }
          break;
        }

        case 'search_sub_agent_tool_call': {
          set({
            transcript: [
              ...get().transcript,
              {
                type: 'tool_call',
                agentId: event.agentId,
                toolName: event.toolName,
                toolInput: event.toolInput,
              },
            ],
          });
          break;
        }

        case 'search_sub_agent_finished': {
          const { agentStatuses } = get();
          const current = agentStatuses[event.agentId];
          const recordsFound =
            typeof event.recordsFound === 'number'
              ? event.recordsFound
              : current?.recordsFound ?? 0;
          set({
            agentStatuses: {
              ...agentStatuses,
              [event.agentId]: {
                sourceName: current?.sourceName ?? `Search Sub-Agent ${event.agentId}`,
                status: 'finished',
                recordsFound,
              },
            },
            transcript: appendStatusItem(
              get().transcript,
              event.agentId,
              `Finished — ${recordsFound} record${recordsFound === 1 ? '' : 's'} found${
                event.summary ? ` — ${event.summary}` : ''
              }.`
            ),
          });
          break;
        }

        case 'search_sub_agent_failed': {
          const { agentStatuses } = get();
          const current = agentStatuses[event.agentId];
          set({
            agentStatuses: {
              ...agentStatuses,
              [event.agentId]: {
                sourceName: current?.sourceName ?? `Search Sub-Agent ${event.agentId}`,
                status: 'failed',
                recordsFound: current?.recordsFound ?? 0,
                error: event.error,
              },
            },
            transcript: appendStatusItem(
              get().transcript,
              event.agentId,
              `Failed — ${event.error}`
            ),
          });
          break;
        }

        case 'coverage_review_completed': {
          set({
            coverageReview: {
              decision: event.decision,
              reason: event.reason,
              reSpinNumber: event.reSpinNumber,
            },
            transcript: appendStatusItem(
              get().transcript,
              ORCHESTRATOR_AGENT_ID,
              `Coverage Reviewer — ${event.decision.replace(/_/g, ' ')}${
                event.reason ? `: ${event.reason}` : ''
              } (round ${(Number.isFinite(event.reSpinNumber) ? event.reSpinNumber : 0) + 1})`
            ),
          });
          break;
        }

        case 'table_records_ready': {
          const { outputSchema, records, runMode } = get();
          set({
            records: mergeTableSnapshot(runMode, records, event.records, outputSchema),
          });
          break;
        }

        case 'deep_research_completed': {
          const totalRecords =
            typeof event.totalRecords === 'number'
              ? event.totalRecords
              : get().records.length;
          set({
            phase: 'results_review',
            totalRecords,
            transcript: appendStatusItem(
              get().transcript,
              ORCHESTRATOR_AGENT_ID,
              `Deep Research Run completed — ${totalRecords} record${
                totalRecords === 1 ? '' : 's'
              }.`
            ),
          });
          break;
        }

        case 'deep_research_failed': {
          set({
            phase: 'failed',
            error: event.error ?? 'The Deep Research Run failed.',
            transcript: appendStatusItem(
              get().transcript,
              ORCHESTRATOR_AGENT_ID,
              `Deep Research Run failed — ${event.error ?? 'unknown error'}`
            ),
          });
          break;
        }
      }
    },
  })
);
