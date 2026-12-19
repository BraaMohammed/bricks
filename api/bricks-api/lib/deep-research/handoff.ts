/**
 * handoff.ts
 *
 * Builds the state of a new Deep Research Run when the Orchestrator splits a
 * conversation with `new_run`. The original run is left untouched; the new run
 * keeps enough history to resolve instructions like "do the same for Germany".
 */

import type { ChatTurn } from './orchestrator';
import { throwIfAborted } from './signals';
import type { DeepResearchChatReply, OutputSchema } from './types';

const MAX_HANDOFF_TURNS = 12;

export function buildNewRunGoal(
  priorGoal: string,
  latestInstruction?: string,
): string {
  const prior = priorGoal.trim();
  const latest = (latestInstruction ?? '').trim();
  if (!latest) return prior;
  if (!prior || prior === latest) return latest;
  return `${prior}\n\nLatest instruction: ${latest}`;
}

/**
 * Keeps recent conversation turns for the new run and enforces the handoff
 * invariant: no consecutive assistant messages and no trailing assistant turn
 * (the new run's proposal is appended as the single final assistant message).
 */
export function newRunHandoffMessages(
  turns: ChatTurn[],
  limit = MAX_HANDOFF_TURNS,
): ChatTurn[] {
  const normalized: ChatTurn[] = [];
  for (const turn of turns.slice(-Math.max(1, Math.floor(limit)))) {
    const previous = normalized[normalized.length - 1];
    if (previous?.role === 'assistant' && turn.role === 'assistant') {
      normalized[normalized.length - 1] = {
        role: 'assistant',
        content: `${previous.content}\n\n${turn.content}`,
      };
    } else {
      normalized.push({ role: turn.role, content: turn.content });
    }
  }
  while (
    normalized.length > 0 &&
    normalized[normalized.length - 1].role === 'assistant'
  ) {
    normalized.pop();
  }
  return normalized;
}

export interface NewRunSplitDeps {
  createRun: (goal: string) => Promise<{ id: string }>;
  proposeOrClarify: (
    turns: ChatTurn[],
    model?: string,
    abortSignal?: AbortSignal,
  ) => Promise<{ reply: DeepResearchChatReply; proposed: boolean }>;
  updateRun: (
    id: string,
    patch: {
      status?: 'clarifying' | 'schema_proposed';
      outputSchema?: OutputSchema;
    },
  ) => Promise<void>;
  replaceRunMessages: (id: string, turns: ChatTurn[]) => Promise<void>;
  discardDraftRun: (id: string) => Promise<unknown>;
}

export interface NewRunSplitInput {
  priorGoal: string;
  latestUserMessage?: string;
  turns: ChatTurn[];
  model?: string;
  abortSignal?: AbortSignal;
}

export interface NewRunSplitResult {
  runId: string;
  reply: DeepResearchChatReply;
  messages: ChatTurn[];
}

/**
 * Creates the separate draft run, builds its handoff + one proposal reply and
 * removes the empty draft if proposal/persistence fails so no orphan remains.
 */
export async function createNewRunSplit(
  deps: NewRunSplitDeps,
  input: NewRunSplitInput,
): Promise<NewRunSplitResult> {
  throwIfAborted(input.abortSignal);
  const newRun = await deps.createRun(
    buildNewRunGoal(input.priorGoal, input.latestUserMessage).slice(0, 2_000),
  );
  try {
    throwIfAborted(input.abortSignal);
    const handoffTurns = newRunHandoffMessages(input.turns);
    const proposal = await deps.proposeOrClarify(
      handoffTurns,
      input.model,
      input.abortSignal,
    );
    throwIfAborted(input.abortSignal);
    await deps.updateRun(newRun.id, {
      status: proposal.proposed ? 'schema_proposed' : 'clarifying',
      ...(proposal.reply.kind === 'output_schema_proposal'
        ? { outputSchema: proposal.reply.outputSchema }
        : {}),
    });
    throwIfAborted(input.abortSignal);
    const messages: ChatTurn[] = [
      ...handoffTurns,
      { role: 'assistant', content: proposal.reply.text },
    ];
    await deps.replaceRunMessages(newRun.id, messages);
    throwIfAborted(input.abortSignal);
    return { runId: newRun.id, reply: proposal.reply, messages };
  } catch (error) {
    await discardDraftRunSafely(newRun.id, deps.discardDraftRun);
    throw error;
  }
}

/**
 * Best-effort draft discard for split failures/cancellations. Logs cleanup
 * errors without masking the original failure.
 */
export async function discardDraftRunSafely(
  draftRunId: string,
  discardDraftRun: (id: string) => Promise<unknown>,
): Promise<void> {
  try {
    await discardDraftRun(draftRunId);
  } catch (cleanupError) {
    console.warn(
      `[deep-research] failed to discard draft run ${draftRunId}:`,
      cleanupError,
    );
  }
}
