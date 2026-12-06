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
import {
  getRun,
  getRunMessages,
  getRunRecords,
  updateRun,
} from '../../../../lib/deep-research/repository';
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

export async function POST(request: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON body' },
      { status: 400, headers: corsHeaders },
    );
  }

  const parsed = runBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid run body', issues: parsed.error.issues },
      { status: 400, headers: corsHeaders },
    );
  }

  const { runId } = parsed.data;
  const mode = parseRunMode(parsed.data.mode);
  if (!mode) {
    return NextResponse.json(
      { error: 'mode must be new_run, more_records or enrich_records' },
      { status: 400, headers: corsHeaders },
    );
  }

  const [run, existingRecords, runMessages] = await Promise.all([
    getRun(runId),
    getRunRecords(runId),
    getRunMessages(runId),
  ]);
  if (!run) {
    return NextResponse.json(
      { error: `Deep Research Run not found: ${runId}` },
      { status: 404, headers: corsHeaders },
    );
  }

  if (
    runModeRequiresExistingRecords(mode) &&
    existingRecords.length === 0
  ) {
    return NextResponse.json(
      { error: 'Enrichment requires existing Records.' },
      { status: 400, headers: corsHeaders },
    );
  }

  const resolved = resolveRunSchema(
    mode,
    run.outputSchema,
    parsed.data.outputSchema,
  );
  if (!resolved.schema || resolved.error) {
    return NextResponse.json(
      { error: resolved.error ?? 'Invalid Output Schema' },
      { status: 400, headers: corsHeaders },
    );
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
    priorExecution: run.providerState?.execution ?? null,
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
    mode !== 'new_run' && searchProvider === run.providerState?.provider
      ? run.providerState?.continuationId
      : undefined;

  if (!acquireRunExecution(runId)) {
    return NextResponse.json(
      { error: 'This Deep Research Run is already executing.' },
      { status: 409, headers: corsHeaders },
    );
  }

  try {
    await updateRun(runId, {
      outputSchema,
      status: 'researching',
      providerState: {
        provider: searchProvider,
        ...(providerLevel ? { level: providerLevel } : {}),
        ...(providerContinuationId
          ? { continuationId: providerContinuationId }
          : {}),
        execution: { mode, ...execution },
      },
    });
  } catch (error) {
    releaseRunExecution(runId);
    throw error;
  }

  const latestInstruction = [...runMessages]
    .reverse()
    .find((message) => message.role === 'user')?.content.trim();
  const goal =
    mode === 'new_run'
      ? run.goal
      : `${run.goal}\n\nLatest continuation instruction:\n${latestInstruction || 'Continue the current table.'}`;

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: unknown) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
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
      abortController.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function OPTIONS(): Promise<Response> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
