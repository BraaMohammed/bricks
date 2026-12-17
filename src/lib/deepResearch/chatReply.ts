import {
  discardDraftRunWithNotice,
  type DiscardFailureNotice,
} from './draftDiscard';
import type { ChatResponseBody, DeepResearchChatReply } from './types';

export interface AutoRunRequest {
  mode: 'more_records' | 'enrich_records';
  targetCount?: number;
}

/** Maps an executable continuation reply to the /run request it triggers. */
export function autoRunRequestForReply(reply: DeepResearchChatReply): AutoRunRequest | null {
  if (reply.kind === 'more_records') {
    const targetCount =
      typeof reply.additionalCount === 'number' && reply.additionalCount > 0
        ? reply.additionalCount
        : undefined;
    return {
      mode: 'more_records',
      ...(targetCount !== undefined ? { targetCount } : {}),
    };
  }
  if (reply.kind === 'enrich_records') {
    return { mode: 'enrich_records' };
  }
  return null;
}

export interface ChatCompletionDeps {
  current: { runId: string | null; records: unknown[] };
  confirm: (message: string) => boolean;
  discardDraftRun: (draftRunId: string) => Promise<boolean>;
  notifyDiscardFailure: (notice: DiscardFailureNotice) => void;
  activateNewRun: (completion: ChatResponseBody) => void;
  startRun: (
    mode: 'more_records' | 'enrich_records',
    targetCount?: number,
  ) => void | Promise<void>;
}

export type ChatCompletionOutcome =
  | 'accepted'
  | 'dismissed'
  | 'auto_run'
  | 'none';

export const NEW_RUN_REPLACEMENT_CONFIRM =
  'This starts a new Deep Research Run and replaces the table shown for the current run. The current run is kept on the server. Continue?';

/** Page-level chat completion flow: confirm/discard new-run splits, activate, or auto-run. */
export async function processChatCompletion(
  completion: ChatResponseBody,
  deps: ChatCompletionDeps,
): Promise<ChatCompletionOutcome> {
  if (completion.runId && completion.runId !== deps.current.runId) {
    if (
      deps.current.records.length > 0 &&
      !deps.confirm(NEW_RUN_REPLACEMENT_CONFIRM)
    ) {
      await discardDraftRunWithNotice(
        completion.runId,
        deps.discardDraftRun,
        deps.notifyDiscardFailure,
      );
      return 'dismissed';
    }
    deps.activateNewRun(completion);
    return 'accepted';
  }
  const autoRun = autoRunRequestForReply(completion.reply);
  if (autoRun) {
    await deps.startRun(autoRun.mode, autoRun.targetCount);
    return 'auto_run';
  }
  return 'none';
}
