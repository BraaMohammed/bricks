import { deepResearchUrl } from '@/lib/deepResearch/backendUrl';
import type { DeepResearchEvent } from '@/lib/deepResearch/types';

export interface ReconnectOutcome {
  events: DeepResearchEvent[];
  notice?: string;
}

export interface ReconnectStoreTarget {
  applyEvent: (event: DeepResearchEvent) => void;
  setRunNotice: (message: string) => void;
  getError: () => string | null;
}

/**
 * Applies reconciled terminal events and any honest refresh/in-progress notice.
 * The notice is never dropped just because a failed event changed phase first.
 */
export function applyReconnectOutcome(
  store: ReconnectStoreTarget,
  outcome: ReconnectOutcome,
): void {
  for (const event of outcome.events) store.applyEvent(event);
  if (outcome.notice) {
    const currentError = store.getError();
    const notice =
      currentError && !outcome.notice.includes(currentError)
        ? `${currentError} ${outcome.notice}`
        : outcome.notice;
    store.setRunNotice(notice);
  }
}

interface RunDetail {
  run?: {
    status?: string;
    records?: Record<string, string>[];
  };
}

const REFRESH_NOTICE =
  'The live run stream disconnected and its status could not be loaded — refresh to see results.';
const STILL_RUNNING_NOTICE =
  'The live stream disconnected while the run is still in progress — refresh to check its status.';

/**
 * Reconciles the local store after a live SSE stream ends without a terminal
 * event (or fails mid-stream). Returns authoritative synthetic events when the
 * backend finished, or an honest notice when the run failed/finished/continues
 * elsewhere. A stream error is superseded by authoritative backend state; it
 * only becomes the failure reason when the backend cannot confirm a terminal
 * state.
 */
export async function reconcileRunAfterStreamEnd(
  runId: string,
  fetcher: typeof fetch = fetch,
  streamError?: string | null,
): Promise<ReconnectOutcome> {
  try {
    const response = await fetcher(deepResearchUrl(`/runs/${runId}`), {
      method: 'GET',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      return streamError
        ? {
            events: [
              {
                event: 'deep_research_failed',
                error: streamError,
              },
            ],
            notice: REFRESH_NOTICE,
          }
        : { events: [], notice: REFRESH_NOTICE };
    }
    const body = (await response.json()) as RunDetail;
    const run = body.run;
    if (run?.status === 'completed') {
      const records = Array.isArray(run.records) ? run.records : [];
      // Known limitation: run detail GET does not persist capReached or
      // orchestratorFailed, so a synthetic reconnect completion carries the
      // authoritative records/status but cannot restore those two hints.
      return {
        events: [
          {
            event: 'table_records_progress',
            count: records.length,
            records,
          },
          {
            event: 'deep_research_completed',
            totalRecords: records.length,
          },
        ],
      };
    }
    if (run?.status === 'failed') {
      const records = Array.isArray(run.records) ? run.records : [];
      return {
        events: [
          {
            event: 'table_records_progress',
            count: records.length,
            records,
          },
          {
            event: 'deep_research_failed',
            error:
              'The Deep Research Run failed on the backend. Refresh to see its status.',
          },
        ],
      };
    }
    if (streamError) {
      return {
        events: [],
        notice: `${streamError} ${STILL_RUNNING_NOTICE}`,
      };
    }
    return {
      events: [],
      notice: STILL_RUNNING_NOTICE,
    };
  } catch {
    if (streamError) {
      return {
        events: [
          {
            event: 'deep_research_failed',
            error: streamError,
          },
        ],
        notice: REFRESH_NOTICE,
      };
    }
    return {
      events: [],
      notice:
        'The live stream disconnected and its status could not be checked — refresh to see results.',
    };
  }
}
