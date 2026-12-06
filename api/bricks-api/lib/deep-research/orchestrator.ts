/**
 * orchestrator.ts
 *
 * The Orchestrator: clarifies the goal, proposes the Output Schema, and picks
 * the Research Sources for a run. Vocabulary follows CONTEXT.md.
 */

import {
  availableResearchSources,
  resolveSourceAssignments,
  sourceCatalogForPrompt,
  type ResearchSourceAssignment,
} from './sources';
import {
  extractJsonValue,
  streamChat,
  streamCompletion,
  waterfallJson,
} from './llm';
import { getDeepResearchCaps, getDeepResearchModelCandidates } from './env';
import {
  outputSchemaForPrompt,
  parseOutputSchema,
  validateEnrichmentSchema,
} from './output-schema';
import type {
  DeepResearchChatReply,
  OutputSchema,
  ResearchRecord,
} from './types';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const ORCHESTRATOR_SYSTEM = `You are the Orchestrator of Bricks' AI Deep Researcher.
You turn a free-text research goal into a table of records.

Decide one of two outcomes from the conversation:
1. "clarification" — only when a genuinely essential detail is missing (for
   example the entity type or the geography is ambiguous). Ask one short,
   specific question. Do not ask for permission or make small talk.
2. "output_schema_proposal" — when the goal is clear enough to research. Propose
   the Output Schema for the resulting table.

Output Schema rules:
- 3 to 8 fields. Every field has a stable machine key (lower_snake_case) and a
  one-line description.
- Fields must be exactly what the user needs in the final table; do not add
  filler fields.
- identityColumns is a subset of field names that identifies a record (usually
  the name or the official website). At least one Identity Column is required.
- sampleRows contains EXACTLY 3 clearly fake sample rows. Every row must contain
  every field key, with short obviously-fake values (e.g. "Example Roastery 1").
- The schema must fit the goal, not a fixed template.

Return ONLY valid JSON, no markdown fences, in one of these shapes:
{"kind":"clarification","text":"..."}
{"kind":"output_schema_proposal","text":"...","outputSchema":{"fields":[{"name":"...","description":"..."}],"identityColumns":["..."],"sampleRows":[{...},{...},{...}]}}`;

const REPAIR_SYSTEM = `You repair JSON for Bricks' AI Deep Researcher.
Return ONLY the corrected JSON value, with no prose and no markdown fences.`;

/**
 * Streaming variant of ORCHESTRATOR_SYSTEM: the user-facing text comes first so
 * it can be streamed token-by-token. A proposal only appends one fenced JSON
 * block at the very end; clarifications are pure prose.
 */
const STREAM_ORCHESTRATOR_SYSTEM = `You are the Orchestrator of Bricks' AI Deep Researcher.
You turn a free-text research goal into a table of records.
Your reply streams to the user as it is written, so the visible text must come first.

Decide one of two outcomes from the conversation:
1. "clarification" — only when a genuinely essential detail is missing (for
   example the entity type or the geography is ambiguous). Ask one short,
   specific question. Do not ask for permission or make small talk.
2. "output_schema_proposal" — when the goal is clear enough to research. Propose
   the Output Schema for the resulting table.

Output Schema rules:
- 3 to 8 fields. Every field has a stable machine key (lower_snake_case) and a
  one-line description.
- Fields must be exactly what the user needs in the final table; do not add
  filler fields.
- identityColumns is a subset of field names that identifies a record (usually
  the name or the official website). At least one Identity Column is required.
- sampleRows contains EXACTLY 3 clearly fake sample rows. Every row must contain
  every field key, with short obviously-fake values (e.g. "Example Roastery 1").
- The schema must fit the goal, not a fixed template.

Reply shape:
- Write the user-facing text FIRST, as plain prose. No markdown headings, no
  bullet lists, no small talk.
- For a clarification, the reply is ONLY the prose question — no JSON at all.
- For an output_schema_proposal, after the prose append EXACTLY ONE fenced
  block as the very last thing in the reply, and nothing may follow it:

\`\`\`proposal
{"kind":"output_schema_proposal","outputSchema":{"fields":[{"name":"...","description":"..."}],"identityColumns":["..."],"sampleRows":[{},{},{}]}}
\`\`\``;

function conversationText(messages: ChatTurn[]): string {
  return messages
    .map((message) =>
      `${message.role === 'user' ? 'User' : 'Orchestrator'}: ${message.content}`,
    )
    .join('\n\n');
}

function normalizeReply(value: unknown): DeepResearchChatReply | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;

  const kind = String(record.kind ?? record.action ?? '').toLowerCase();
  const text =
    typeof record.text === 'string'
      ? record.text.trim()
      : typeof record.message === 'string'
        ? record.message.trim()
        : '';

  if (kind === 'clarification') {
    if (!text) return null;
    return { kind: 'clarification', text };
  }

  if (
    kind === 'output_schema_proposal' ||
    kind === 'proposal' ||
    kind === 'schema_proposal' ||
    record.outputSchema !== undefined ||
    record.schema !== undefined
  ) {
    const schema = parseOutputSchema(record.outputSchema ?? record.schema);
    if (!schema || schema.identityColumns.length === 0) return null;
    return {
      kind: 'output_schema_proposal',
      text:
        text ||
        'Here is the Output Schema I propose for this Deep Research Run.',
      outputSchema: schema,
    };
  }

  return null;
}

export interface ProposeOrClarifyResult {
  reply: DeepResearchChatReply;
  /** True when this turn produced an approved-ready Output Schema. */
  proposed: boolean;
}

/**
 * Runs the Clarify step of a Deep Research Run. Falls back to a clarification
 * when the model cannot produce a valid proposal, so the user can retry.
 */
export async function proposeOrClarify(
  messages: ChatTurn[],
  model?: string,
): Promise<ProposeOrClarifyResult> {
  const history = conversationText(messages);
  const prompt = `Conversation so far:\n\n${history}\n\nReturn the next Orchestrator turn as JSON.`;

  const parsed = await waterfallJson({
    system: ORCHESTRATOR_SYSTEM,
    prompt,
    temperature: 0.2,
    maxTokens: 1_600,
    model,
  });

  let reply = normalizeReply(parsed);

  if (!reply && parsed !== null) {
    const repaired = await waterfallJson({
      system: REPAIR_SYSTEM,
      prompt: `The previous answer was invalid for this schema. Re-emit a valid JSON reply in the required shape.\n\nPrevious answer:\n${JSON.stringify(parsed)}`,
      temperature: 0,
      maxTokens: 1_600,
      model,
    });
    reply = normalizeReply(repaired);
  }

  if (!reply) {
    return {
      reply: {
        kind: 'clarification',
        text: 'I could not pin down the table yet. What exactly should one row represent, and which fields do you need?',
      },
      proposed: false,
    };
  }

  return {
    reply,
    proposed: reply.kind === 'output_schema_proposal',
  };
}

/**
 * Parses a prose-first Orchestrator reply: visible text up front, an optional
 * fenced proposal block at the very end. Strips the fenced tail from the
 * visible text and parses it into kind/outputSchema via normalizeReply.
 */
export function parseProseFirstReply(
  text: string,
): DeepResearchChatReply | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const fenceMatch = trimmed.match(/```[a-zA-Z]*\s*([\s\S]*?)```/);
  const prose = fenceMatch
    ? trimmed.slice(0, trimmed.indexOf(fenceMatch[0])).trim()
    : trimmed;

  if (fenceMatch) {
    const parsed =
      extractJsonValue(fenceMatch[1]) ?? extractJsonValue(trimmed);
    const reply = normalizeReply(parsed);
    if (reply) {
      if (reply.kind === 'output_schema_proposal' && prose) {
        return { ...reply, text: prose };
      }
      return reply;
    }
  }

  // No usable fence: the model may still have emitted legacy inline JSON.
  const inline = extractJsonValue(trimmed);
  if (inline !== undefined) {
    const reply = normalizeReply(inline);
    if (reply) return reply;
  }

  // Pure prose — a clarification is exactly the user-facing text.
  if (prose) {
    return { kind: 'clarification', text: prose };
  }

  return null;
}

export interface StreamProposeOrClarifyResult extends ProposeOrClarifyResult {
  /** True when the reply was produced by the streaming attempt (deltas emitted). */
  streamed: boolean;
}

/**
 * Streaming Clarify step for the chat route. Streams the Orchestrator's visible
 * text through `onTextDelta` as it arrives, then settles the structured reply.
 * Retries other configured models only until the first text delta reaches the
 * caller; after that it falls back to the non-streaming repair waterfall.
 */
export async function streamProposeOrClarify(
  messages: ChatTurn[],
  model: string | undefined,
  onTextDelta: (text: string) => void,
): Promise<StreamProposeOrClarifyResult> {
  const history = conversationText(messages);
  const prompt = `Conversation so far:\n\n${history}\n\nWrite the next Orchestrator turn.`;

  let text = '';
  let sawDelta = false;

  for (const candidate of getDeepResearchModelCandidates(model)) {
    text = '';
    try {
      await streamChat({
        messages: [
          { role: 'system', content: STREAM_ORCHESTRATOR_SYSTEM },
          { role: 'user', content: prompt },
        ],
        onTextDelta: (delta) => {
          text += delta;
          sawDelta = true;
          onTextDelta(delta);
        },
        temperature: 0.2,
        maxTokens: 1_600,
        model: candidate,
      });
    } catch (err) {
      console.warn(
        `  ⚠️ [deep-research] streaming clarify via ${candidate} failed: ${String(err)}`,
      );
    }

    const reply = parseProseFirstReply(text);
    if (reply) {
      return {
        reply,
        proposed: reply.kind === 'output_schema_proposal',
        streamed: true,
      };
    }

    // Deltas already reached the user for this turn: no silent failover past
    // the first visible token, mirroring waterfallJson's parity rule.
    if (sawDelta) break;
  }

  // No valid reply emerged: invisible non-streaming repair pass, no deltas.
  const parsed = text.trim() ? extractJsonValue(text) : null;
  let reply = normalizeReply(parsed);

  if (!reply && parsed !== null && parsed !== undefined) {
    const repaired = await waterfallJson({
      system: REPAIR_SYSTEM,
      prompt: `The previous answer was invalid for this schema. Re-emit a valid JSON reply in the required shape.\n\nPrevious answer:\n${JSON.stringify(parsed)}`,
      temperature: 0,
      maxTokens: 1_600,
      model,
    });
    reply = normalizeReply(repaired);
  }

  if (!reply) {
    return {
      reply: {
        kind: 'clarification',
        text: 'I could not pin down the table yet. What exactly should one row represent, and which fields do you need?',
      },
      proposed: false,
      streamed: false,
    };
  }

  return {
    reply,
    proposed: reply.kind === 'output_schema_proposal',
    streamed: false,
  };
}

// ── Continuation turns ───────────────────────────────────────────────────────

const CONTINUATION_SYSTEM = `You are the Orchestrator of Bricks' AI Deep Researcher continuing an existing run.
Choose EXACTLY ONE mode for the latest user turn:
- more_records: keep the same run/table and locked Output Schema, and append additional unique Records.
- enrich_records: keep the same run/rows and only add or fill fields.
- new_run: the user wants a different research goal or a separate table. Never modify the old run.
- clarification: the instruction is too ambiguous to execute. Ask one short question.

more_records JSON may include additionalCount, the number of NEW rows requested (not the final total). enrich_records may include an additive outputSchema; omit it for fill-only. Enrichment must preserve every existing field name and description, keep Identity Columns unchanged, and append any new fields after existing fields. Never choose enrich_records when the current row count is 0; choose more_records, new_run or clarification instead.
Never execute research in this turn. Write visible prose first, then exactly one fenced continuation JSON block and nothing after it:
\`\`\`continuation
{"kind":"more_records","text":"I’ll find additional unique records.","additionalCount":5}
\`\`\`
Other shapes: {"kind":"enrich_records","text":"...","outputSchema":{"fields":[],"identityColumns":[],"sampleRows":[]}}, {"kind":"new_run","text":"..."}, {"kind":"clarification","text":"..."}`;

export function normalizeContinuationReply(
  value: unknown,
  storedSchema: OutputSchema,
  recordCount: number,
): DeepResearchChatReply | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const kind = String(record.kind ?? '').toLowerCase();
  const text =
    typeof record.text === 'string' && record.text.trim()
      ? record.text.trim()
      : 'Understood.';

  if (kind === 'clarification' || kind === 'new_run') {
    return { kind, text };
  }
  if (kind === 'more_records') {
    const additionalCount = Number(record.additionalCount);
    return {
      kind,
      text,
      ...(Number.isInteger(additionalCount) && additionalCount > 0
        ? { additionalCount }
        : {}),
    };
  }
  if (kind === 'enrich_records') {
    if (recordCount === 0) {
      return {
        kind: 'clarification',
        text: 'The table has no rows to enrich yet. Should I find additional records or start a new run?',
      };
    }
    const proposed = record.outputSchema
      ? parseOutputSchema(record.outputSchema)
      : storedSchema;
    if (
      !proposed ||
      proposed.identityColumns.length === 0 ||
      validateEnrichmentSchema(storedSchema, proposed)
    ) {
      return null;
    }
    return { kind, text, outputSchema: proposed };
  }
  return null;
}

export function parseContinuationReply(
  text: string,
  storedSchema: OutputSchema,
  recordCount: number,
): DeepResearchChatReply | null {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```[a-zA-Z]*\s*([\s\S]*?)```/);
  const prose = fenceMatch
    ? trimmed.slice(0, trimmed.indexOf(fenceMatch[0])).trim()
    : trimmed;
  const parsed = fenceMatch
    ? extractJsonValue(fenceMatch[1])
    : extractJsonValue(trimmed);
  const reply = normalizeContinuationReply(parsed, storedSchema, recordCount);
  if (!reply) return null;
  return prose && reply.kind !== 'clarification'
    ? ({ ...reply, text: prose } as DeepResearchChatReply)
    : reply;
}

export interface StreamContinuationInput {
  messages: ChatTurn[];
  outputSchema: OutputSchema;
  records: ResearchRecord[];
  model?: string;
  onTextDelta: (text: string) => void;
}

export async function streamContinuationTurn(
  input: StreamContinuationInput,
): Promise<StreamProposeOrClarifyResult> {
  const identities = input.records.map((record) =>
    Object.fromEntries(
      input.outputSchema.identityColumns.map((name) => [
        name,
        record[name] ?? '',
      ]),
    ),
  );
  const prompt = `${conversationText(input.messages)}

Current Output Schema:
${JSON.stringify({ fields: input.outputSchema.fields, identityColumns: input.outputSchema.identityColumns })}
Current row count: ${input.records.length}
Current identities:
${JSON.stringify(identities)}

Return exactly one continuation mode.`;

  let streamedText = '';
  for (const candidate of getDeepResearchModelCandidates(input.model)) {
    streamedText = '';
    let sawDelta = false;
    try {
      await streamChat({
        messages: [
          { role: 'system', content: CONTINUATION_SYSTEM },
          { role: 'user', content: prompt },
        ],
        onTextDelta: (delta) => {
          streamedText += delta;
          sawDelta = true;
          input.onTextDelta(delta);
        },
        temperature: 0.1,
        maxTokens: 1_600,
        model: candidate,
      });
    } catch (err) {
      console.warn(
        `  ⚠️ [deep-research] continuation via ${candidate} failed: ${String(err)}`,
      );
    }

    const reply = parseContinuationReply(
      streamedText,
      input.outputSchema,
      input.records.length,
    );
    if (reply) return { reply, proposed: false, streamed: sawDelta };
    if (sawDelta) break;
  }

  return {
    reply: {
      kind: 'clarification',
      text: 'Should I add more records, enrich the current rows, or start a separate run?',
    },
    proposed: false,
    streamed: false,
  };
}

// ── Source selection ──────────────────────────────────────────────────────────

export interface PlanSourcesInput {
  goal: string;
  outputSchema: OutputSchema;
  onTextDelta?: (text: string) => void;
  abortSignal?: AbortSignal;
  model?: string;
}

/**
 * Asks the Orchestrator to choose Research Sources for this run, streaming its
 * visible reasoning. Falls back to `web-search` if the model output is unusable;
 * source selection is always derived from the goal + Output Schema.
 */
export async function planResearchSources(
  input: PlanSourcesInput,
): Promise<ResearchSourceAssignment[]> {
  const caps = getDeepResearchCaps();
  const available = availableResearchSources();
  const catalog = sourceCatalogForPrompt(available);

  const system = `You are the Orchestrator of Bricks' AI Deep Researcher, planning one Deep Research Run.
Choose which Research Sources the Search Sub-Agents should use.

Available Research Sources:
${catalog}

Rules:
- Choose between 1 and ${caps.maxSources} sources.
- "web-search" is always included.
- Prefer sources whose evidence actually matches this goal. Do not pick every
  source by default.
- Sources are assignment contexts: each selected source gets its own Search
  Sub-Agent using web_search and read_page.

Research goal:
${input.goal}

Output Schema:
${outputSchemaForPrompt(input.outputSchema)}

Return ONLY valid JSON:
{"sourceNames":["web-search","hacker-news"],"reason":"short reason"}`;

  let text = '';
  try {
    text = await streamCompletion({
      system,
      prompt: 'Select the Research Sources for this run. Return JSON only.',
      onTextDelta: input.onTextDelta,
      abortSignal: input.abortSignal,
      maxOutputTokens: 500,
      temperature: 0.1,
      model: input.model,
    });
  } catch (err) {
    console.warn(
      `  ⚠️ [deep-research] streaming source plan failed: ${String(err)}`,
    );
  }

  let parsed = extractJsonValue(text);
  if (!parsed || typeof parsed !== 'object') {
    parsed = await waterfallJson({
      system,
      prompt: 'Select the Research Sources for this run. Return JSON only.',
      temperature: 0.1,
      maxTokens: 500,
      model: input.model,
    });
  }

  let requested: string[] = [];
  if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    const raw = record.sourceNames ?? record.sources;
    if (Array.isArray(raw)) {
      requested = raw
        .map((entry) =>
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object'
              ? String((entry as Record<string, unknown>).name ?? '')
              : '',
        )
        .filter(Boolean);
    }
  }

  return resolveSourceAssignments(requested, caps.maxSources);
}

// ── Orchestrator run text (streamed into the transcript) ─────────────────────

export interface OpeningBriefInput {
  goal: string;
  outputSchema: OutputSchema;
  sources: ResearchSourceAssignment[];
  onTextDelta?: (text: string) => void;
  abortSignal?: AbortSignal;
  model?: string;
}

/**
 * Produces the Orchestrator's short opening brief after source selection. This
 * is the main producer of `orchestrator_token_delta` events during a run.
 */
export async function streamOpeningBrief(
  input: OpeningBriefInput,
): Promise<string> {
  const sourceList = input.sources
    .map((source) => `${source.label} (${source.name})`)
    .join(', ');

  return streamCompletion({
    system:
      "You are the Orchestrator of Bricks' AI Deep Researcher. Speak briefly and concretely to the user about the research you are starting. No markdown headings, no promises about data you have not found yet.",
    prompt: `Goal: ${input.goal}\nOutput Schema:\n${outputSchemaForPrompt(input.outputSchema)}\nSelected Research Sources: ${sourceList}\n\nWrite 2-4 sentences: what you will search, which sources you are using and how a Record will be identified. Do not invent findings.`,
    onTextDelta: input.onTextDelta,
    abortSignal: input.abortSignal,
    maxOutputTokens: 300,
    temperature: 0.3,
    model: input.model,
  }).catch(() => '');
}

// Re-exported for callers that only need the record shape.
export type { ResearchRecord };
