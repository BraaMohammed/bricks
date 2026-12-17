/** POST /api/deep-research/run — start one new or continuation execution. */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getDeepResearchCaps,
  getDefaultTargetCount,
} from '../../../../lib/deep-research/env';
import {
  registerRunListener,
  unregisterRunListener,
} from '../../../../lib/deep-research/event-bus';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../../../../lib/deep-research/execution-lock';
import { executeDeepResearchRun } from '../../../../lib/deep-research/pipeline';
import { latestUserMessageContent } from '../../../../lib/deep-research/chat-turn';
import * as repository from '../../../../lib/deep-research/repository';
import { parseOutputSchema } from '../../../../lib/deep-research/output-schema';
import { resolveRecordLimit } from '../../../../lib/deep-research/limits';
import { CLIENT_ABORT_MESSAGE } from '../../../../lib/deep-research/signals';
import {
  parseRunMode,
  resolveRunExecution,
  resolveRunSchema,
  runModeRequiresExistingRecords,
} from '../../../../lib/deep-research/run-mode';

export const runtime = 'nodejs';
export const maxDuration = 900;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const runBodySchema = z.object({
  runId: z.string().uuid(),
  outputSchema: z.unknown().optional(),
  targetCount: z.number().int().positive().optional(),
  mode: z.unknown().optional(),
  model: z.string().min(1).max(200).optional(),
  searchProvider: z.enum(['bricks', 'exa', 'firecrawl', 'parallel']).optional(),
  maxSearches: z.number().int().optional(),
  providerLevel: z.string().min(1).max(64).optional(),
});

function jsonError(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ error, ...extra }, { status, headers: corsHeaders });
}

function sseHeaders(): Record<string, string> {
  return {
    ...corsHeaders,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  };
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON body');
  }

  const parsed = runBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(400, 'Invalid body: expected { runId, outputSchema, targetCount? }', {
      issues: parsed.error.issues,
    });
  }

  const { runId } = parsed.data;
  const explicitMode = parsed.data.mode !== undefined;
  const mode = parseRunMode(parsed.data.mode);
  if (!mode) {
    return jsonError(400, 'mode must be new_run, more_records or enrich_records');
  }

  if (!acquireRunExecution(runId)) {
    return jsonError(409, 'This Deep Research Run is already executing.');
  }
  let keepLock = false;

  try {
    if (!explicitMode) {
      return await runLegacyBrickExecution(request, parsed.data, () => {
        keepLock = true;
      });
    }

    // Read all mutable state only after the process-local execution lock is
    // held so a concurrent request cannot act on a stale snapshot.
    const [run, existingRecords, runMessages] = await Promise.all([
      repository.getRun(runId),
      repository.getRunRecords(runId),
      repository.getRunMessages(runId),
    ]);
    if (!run) {
      return jsonError(404, `Deep Research Run not found: ${runId}`);
    }

    const priorExecution = run.providerState?.execution ?? null;
    const populated = existingRecords.length > 0;
    const resumingFailedNewRun =
      mode === 'new_run' &&
      run.status === 'failed' &&
      priorExecution?.mode === 'new_run';
    // A failed run with saved Records may continue on the same run via a
    // chat-approved more_records or enrich_records turn even when the failed
    // execution used another mode. Existing Records stay preserved and the
    // stored schema is locked (more_records) or validated as additive
    // (enrich_records) below. Zero-record failed retries still must keep mode.
    const continuingFailedRunWithRecords =
      run.status === 'failed' && populated && mode !== 'new_run';

    if (mode === 'new_run' && run.status === 'completed') {
      return jsonError(
        409,
        'new_run cannot mutate a completed Deep Research Run. Start a separate run from chat.',
      );
    }
    if (mode === 'new_run' && populated && !resumingFailedNewRun) {
      return jsonError(
        409,
        'new_run cannot replace a populated Deep Research Run. Start a separate run from chat.',
      );
    }
    if (
      run.status === 'failed' &&
      priorExecution?.mode &&
      mode !== priorExecution.mode &&
      !continuingFailedRunWithRecords
    ) {
      return jsonError(
        409,
        `A failed run retry must resume the same mode (${priorExecution.mode}).`,
      );
    }

    if (runModeRequiresExistingRecords(mode) && !populated) {
      return jsonError(400, 'Enrichment requires existing Records.');
    }

    const resumingFailedEnrich =
      mode === 'enrich_records' &&
      run.status !== 'completed' &&
      priorExecution?.mode === 'enrich_records' &&
      Boolean(run.providerState?.baseOutputSchema);
    const resolved = resolveRunSchema(
      mode,
      run.outputSchema,
      resumingFailedNewRun ? run.outputSchema : parsed.data.outputSchema,
      resumingFailedEnrich
        ? { persistedBaseSchema: run.providerState?.baseOutputSchema }
        : undefined,
    );
    if (!resolved.schema || resolved.error) {
      return jsonError(400, resolved.error ?? 'Invalid Output Schema');
    }
    const outputSchema = resolved.schema;
    const baseOutputSchema = resolved.baseSchema ?? outputSchema;
    const caps = getDeepResearchCaps();
    const defaultTarget = getDefaultTargetCount(caps.maxRecords);
    // requestedTarget means ADDITIONAL Records for more_records, and is ignored
    // for enrich_records (enrichment never trims the existing table). A retry of
    // an unfinished execution resumes the persisted final target.
    const execution = resolveRunExecution({
      mode,
      existingCount: existingRecords.length,
      requestedTarget: parsed.data.targetCount,
      defaultTarget,
      maxRecords: caps.maxRecords,
      status: run.status,
      priorExecution,
    });
    const targetCount = execution.targetCount;

    const searchProvider =
      parsed.data.searchProvider ?? run.providerState?.provider ?? 'bricks';
    const providerLevel =
      parsed.data.providerLevel ??
      (searchProvider === run.providerState?.provider
        ? run.providerState?.level
        : undefined);
    const maxSearches =
      searchProvider === 'bricks'
        ? undefined
        : Math.min(8, Math.max(1, Math.floor(parsed.data.maxSearches ?? 3)));
    const providerContinuationId =
      populated && searchProvider === run.providerState?.provider
        ? run.providerState?.continuationId
        : undefined;
    const providerState = {
      provider: searchProvider,
      ...(providerLevel ? { level: providerLevel } : {}),
      ...(providerContinuationId
        ? { continuationId: providerContinuationId }
        : {}),
      ...(mode === 'enrich_records' ? { baseOutputSchema } : {}),
      execution: { mode, ...execution },
    };

    const claim = await repository.claimRunForExecution(
      runId,
      outputSchema,
      providerState,
    );
    if (claim.status === 'not_found') {
      return jsonError(404, `Deep Research Run not found: ${runId}`);
    }
    if (claim.status === 'in_progress') {
      return jsonError(409, 'Run is already in progress');
    }

    const latestInstruction = latestUserMessageContent(runMessages);
    const goal =
      mode === 'new_run'
        ? run.goal
        : `${run.goal}\n\nLatest continuation instruction:\n${latestInstruction || 'Continue the current table.'}`;

    const encoder = new TextEncoder();
    const abortController = new AbortController();
    const requestSignal: AbortSignal | undefined = request.signal;
    const onRequestAbort = () => {
      abortController.abort(
        requestSignal?.reason ?? new Error(CLIENT_ABORT_MESSAGE),
      );
    };
    if (requestSignal?.aborted) onRequestAbort();
    else requestSignal?.addEventListener('abort', onRequestAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: unknown) => {
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          } catch {
            return;
          }
        };
        registerRunListener(runId, send);
        void executeDeepResearchRun({
          runId,
          goal,
          outputSchema,
          baseOutputSchema,
          targetCount,
          model: parsed.data.model,
          searchProvider,
          maxSearches,
          providerLevel,
          providerContinuationId,
          existingRecords,
          execution: { mode, ...execution },
          mode,
          signal: abortController.signal,
        }).finally(() => {
          requestSignal?.removeEventListener('abort', onRequestAbort);
          releaseRunExecution(runId);
          unregisterRunListener(runId);
          try {
            controller.close();
          } catch {
            // Already closed/cancelled by the client.
          }
        });
      },
      cancel() {
        unregisterRunListener(runId);
        requestSignal?.removeEventListener('abort', onRequestAbort);
        abortController.abort(new Error(CLIENT_ABORT_MESSAGE));
      },
    });

    const response = new Response(stream, {
      status: 200,
      headers: sseHeaders(),
    });
    keepLock = true;
    return response;
  } finally {
    if (!keepLock) releaseRunExecution(runId);
  }
}

/**
 * Pre-continuation clients omit `mode`. Preserve their rerun behavior: parse
 * the proposed schema and atomically claim the run for research (clearing stale
 * state) before starting the orchestration pipeline.
 */
async function runLegacyBrickExecution(
  request: NextRequest,
  data: z.infer<typeof runBodySchema>,
  markLockKept: () => void,
): Promise<Response> {
  const { runId } = data;
  const outputSchema = parseOutputSchema(data.outputSchema);
  if (!outputSchema) {
    return jsonError(400, 'outputSchema must contain at least one valid field');
  }

  const claim = await repository.claimRunForResearch(runId, outputSchema);
  if (claim.status === 'not_found') {
    return jsonError(404, `Deep Research Run not found: ${runId}`);
  }
  if (claim.status === 'in_progress') {
    return jsonError(409, 'Run is already in progress');
  }
  const run = claim.run;

  const caps = getDeepResearchCaps();
  const targetCount = resolveRecordLimit(
    caps.maxRecords,
    data.targetCount ?? getDefaultTargetCount(caps.maxRecords),
  );
  const searchProvider = data.searchProvider ?? 'bricks';
  const maxSearches =
    searchProvider === 'bricks'
      ? undefined
      : Math.min(8, Math.max(1, Math.floor(data.maxSearches ?? 3)));

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const requestSignal: AbortSignal | undefined = request.signal;
  const onRequestAbort = () => {
    abortController.abort(
      requestSignal?.reason ?? new Error(CLIENT_ABORT_MESSAGE),
    );
  };
  if (requestSignal?.aborted) onRequestAbort();
  else requestSignal?.addEventListener('abort', onRequestAbort, { once: true });

  let released = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    releaseRunExecution(runId);
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        } catch {
          return;
        }
      };
      registerRunListener(runId, send);
      void executeDeepResearchRun({
        runId,
        goal: run.goal,
        outputSchema,
        targetCount,
        model: data.model,
        searchProvider,
        maxSearches,
        providerLevel: data.providerLevel,
        signal: abortController.signal,
      }).finally(() => {
        unregisterRunListener(runId);
        requestSignal?.removeEventListener('abort', onRequestAbort);
        releaseOnce();
        try {
          controller.close();
        } catch {
          // Already closed/cancelled by the client.
        }
      });
    },

    cancel() {
      unregisterRunListener(runId);
      releaseOnce();
      requestSignal?.removeEventListener('abort', onRequestAbort);
      abortController.abort(new Error(CLIENT_ABORT_MESSAGE));
    },
  });

  const response = new Response(stream, {
    status: 200,
    headers: sseHeaders(),
  });
  markLockKept();
  return response;
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, {
    status: 200,
    headers: corsHeaders,
  });
}
