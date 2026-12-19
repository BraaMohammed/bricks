/**
 * GET /api/deep-research/runs/[id]
 *
 * Returns the persisted Deep Research Run, its messages and its Records.
 */

import { NextResponse } from 'next/server';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../../../../../lib/deep-research/execution-lock';
import {
  deleteDraftRun,
  getRunMessages,
  getRun,
  getRunRecords,
} from '../../../../../lib/deep-research/repository';

export const runtime = 'nodejs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: 'Invalid Deep Research Run ID' },
      { status: 400, headers: corsHeaders },
    );
  }

  try {
    const run = await getRun(id);
    if (!run) {
      return NextResponse.json(
        { error: `Deep Research Run not found: ${id}` },
        { status: 404, headers: corsHeaders },
      );
    }

    const [messages, records] = await Promise.all([
      getRunMessages(id),
      getRunRecords(id),
    ]);

    return NextResponse.json(
      {
        run: {
          id: run.id,
          goal: run.goal,
          status: run.status,
          outputSchema: run.outputSchema,
          messages,
          records,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
        },
      },
      { headers: corsHeaders },
    );
  } catch (err) {
    console.error('💥 [deep-research] get run failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: corsHeaders },
    );
  }
}

/**
 * DELETE /api/deep-research/runs/[id]
 *
 * Discards a draft run created by a new_run chat split that the user chose not
 * to replace their visible table with. Only empty draft statuses are deletable;
 * runs with Records or any research/failed/completed status are kept.
 */
export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;

  if (!UUID_RE.test(id)) {
    return NextResponse.json(
      { error: 'Invalid Deep Research Run ID' },
      { status: 400, headers: corsHeaders },
    );
  }

  if (!acquireRunExecution(id)) {
    return NextResponse.json(
      { error: 'This Deep Research Run is already executing.' },
      { status: 409, headers: corsHeaders },
    );
  }
  try {
    const outcome = await deleteDraftRun(id);
    if (outcome === 'not_found') {
      return NextResponse.json(
        { error: `Deep Research Run not found: ${id}` },
        { status: 404, headers: corsHeaders },
      );
    }
    if (outcome === 'not_draft') {
      return NextResponse.json(
        { error: 'Only empty draft Deep Research Runs can be discarded.' },
        { status: 409, headers: corsHeaders },
      );
    }
    console.log(`🧹 [deep-research] discarded empty draft run ${id}`);
    return NextResponse.json(
      { discarded: true, runId: id },
      { status: 200, headers: corsHeaders },
    );
  } catch (err) {
    console.error('💥 [deep-research] discard run failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: corsHeaders },
    );
  } finally {
    releaseRunExecution(id);
  }
}

export async function OPTIONS(): Promise<Response> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
