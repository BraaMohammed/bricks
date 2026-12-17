/**
 * POST /api/deep-research/run
 *
 * Starts a Deep Research Run with the user-approved Output Schema and streams
 * its events as SSE. Each event is one `data: {JSON}\n\n` line shaped
 * `{event:'<name>', ...payload}`.
 *
 * Body: { runId, outputSchema, targetCount? }
 */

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
import { parseOutputSchema } from '../../../../lib/deep-research/output-schema';
import { executeDeepResearchRun } from '../../../../lib/deep-research/pipeline';
import { claimRunForResearch } from '../../../../lib/deep-research/repository';
import { resolveRecordLimit } from '../../../../lib/deep-research/limits';
import { CLIENT_ABORT_MESSAGE } from '../../../../lib/deep-research/signals';

export const runtime = 'nodejs';
export const maxDuration = 900;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const runBodySchema = z.object({
  runId: z.string().uuid(),
  outputSchema: z.unknown(),
  targetCount: z.number().int().positive().optional(),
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
      {
        error: 'Invalid body: expected { runId, outputSchema, targetCount? }',
        issues: parsed.error.issues,
      },
      { status: 400, headers: corsHeaders },
    );
  }

  const { runId } = parsed.data;
  const outputSchema = parseOutputSchema(parsed.data.outputSchema);
  if (!outputSchema) {
    return NextResponse.json(
      { error: 'outputSchema must contain at least one valid field' },
      { status: 400, headers: corsHeaders },
    );
  }

  const claim = await claimRunForResearch(runId, outputSchema);
  if (claim.status === 'not_found') {
    return NextResponse.json(
      { error: `Deep Research Run not found: ${runId}` },
      { status: 404, headers: corsHeaders },
    );
  }
  if (claim.status === 'in_progress') {
    return NextResponse.json(
      { error: 'Run is already in progress' },
      { status: 409, headers: corsHeaders },
    );
  }
  const run = claim.run;

  const caps = getDeepResearchCaps();
  const targetCount = resolveRecordLimit(
    caps.maxRecords,
    parsed.data.targetCount ?? getDefaultTargetCount(caps.maxRecords),
  );

  const searchProvider = parsed.data.searchProvider ?? 'bricks';
  const maxSearches = searchProvider === 'bricks'
    ? undefined
    : Math.min(8, Math.max(1, Math.floor(parsed.data.maxSearches ?? 3)));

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
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
      };

      registerRunListener(runId, send);

      void executeDeepResearchRun({
        runId,
        goal: run.goal,
        outputSchema,
        targetCount,
        model: parsed.data.model,
        searchProvider,
        maxSearches,
        providerLevel: parsed.data.providerLevel,
        signal: abortController.signal,
      }).finally(() => {
        unregisterRunListener(runId);
        requestSignal?.removeEventListener('abort', onRequestAbort);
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

  return new Response(stream, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function OPTIONS(): Promise<Response> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
