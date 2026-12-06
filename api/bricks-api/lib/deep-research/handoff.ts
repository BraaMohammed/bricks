/**
 * handoff.ts
 *
 * Builds the state of a new Deep Research Run when the Orchestrator splits a
 * conversation with `new_run`. The original run is left untouched; the new run
 * keeps enough history to resolve instructions like "do the same for Germany".
 */

import type { ChatTurn } from './orchestrator';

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

export function newRunHandoffMessages(
  turns: ChatTurn[],
  assistantText: string,
  limit = MAX_HANDOFF_TURNS,
): ChatTurn[] {
  const recent = turns.slice(-Math.max(1, Math.floor(limit)));
  const assistant = assistantText.trim();
  return [
    ...recent,
    ...(assistant ? [{ role: 'assistant' as const, content: assistant }] : []),
  ];
}
