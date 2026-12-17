import { useCallback, useEffect, useRef } from 'react';
import { deepResearchUrl } from '@/lib/deepResearch/backendUrl';
import {
  applyReconnectOutcome,
  reconcileRunAfterStreamEnd,
} from '@/lib/deepResearch/reconnect';
import { consumeSseStream } from '@/lib/deepResearch/sse';
import type {
  DeepResearchEvent,
  DeepResearchRunMode,
} from '@/lib/deepResearch/types';
import {
  setDeepResearchAbortController,
  useDeepResearchStore,
} from '@/stores/useDeepResearchStore';

const dispatchPayload = (payload: string) => {
  try {
    const event = JSON.parse(payload) as DeepResearchEvent;
    if (event && typeof event.event === 'string') {
      useDeepResearchStore.getState().applyEvent(event);
    }
  } catch {
    return;
  }
};

export function useDeepResearchSSE() {
  const abortRef = useRef<AbortController | null>(null);

  const startRun = useCallback(
    async (mode: DeepResearchRunMode = 'new_run', targetCount?: number) => {
      if (abortRef.current) {
        const previous = abortRef.current;
        abortRef.current = null;
        setDeepResearchAbortController(null);
        previous.abort(new Error('Deep Research Run replaced by a new run'));
      }

      const store = useDeepResearchStore.getState();
      if (!store.startRun(mode, targetCount)) return;

      const {
        runId,
        outputSchema,
        model,
        searchProvider,
        maxSearches,
        providerLevel,
      } = useDeepResearchStore.getState();
      if (!runId || !outputSchema) return;

      const runBody: Record<string, unknown> = {
        runId,
        outputSchema,
        mode,
        model,
        searchProvider,
        maxSearches,
      };
      if (
        typeof targetCount === 'number' &&
        Number.isFinite(targetCount) &&
        targetCount > 0
      ) {
        runBody.targetCount = Math.floor(targetCount);
      }
      if (searchProvider !== 'bricks') {
        const level = providerLevel[searchProvider];
        if (level) runBody.providerLevel = level;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setDeepResearchAbortController(controller);

      let streamError: string | null = null;
      try {
        const response = await fetch(deepResearchUrl('/run'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(runBody),
        });

        if (!response.ok) {
          let message = `The Deep Research Run request failed (${response.status}).`;
          const body = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          if (typeof body?.error === 'string' && body.error) {
            message = body.error;
          }
          throw new Error(message);
        }
        if (!response.body) {
          throw new Error('The Deep Research Run response has no stream body.');
        }

        await consumeSseStream(response.body, dispatchPayload);
      } catch (err) {
        if (!controller.signal.aborted) {
          streamError =
            err instanceof Error
              ? err.message
              : 'The Deep Research Run stream failed.';
        }
      } finally {
        const state = useDeepResearchStore.getState();
        if (!controller.signal.aborted && state.phase === 'researching' && runId) {
          const outcome = await reconcileRunAfterStreamEnd(runId, fetch, streamError);
          const latest = useDeepResearchStore.getState();
          if (
            abortRef.current === controller &&
            latest.phase === 'researching'
          ) {
            applyReconnectOutcome(
              {
                applyEvent: (event) =>
                  useDeepResearchStore.getState().applyEvent(event),
                setRunNotice: (message) =>
                  useDeepResearchStore.getState().setRunNotice(message),
                getError: () => useDeepResearchStore.getState().error,
              },
              outcome,
            );
          }
        }
        if (abortRef.current === controller) {
          abortRef.current = null;
          setDeepResearchAbortController(null);
        }
      }
    },
    []
  );

  const stopRun = useCallback(() => {
    abortRef.current = null;
    useDeepResearchStore.getState().stopRun();
  }, []);

  useEffect(() => {
    return () => {
      if (abortRef.current) {
        abortRef.current = null;
        useDeepResearchStore.getState().stopRun();
      }
    };
  }, []);

  return { startRun, stopRun };
}
