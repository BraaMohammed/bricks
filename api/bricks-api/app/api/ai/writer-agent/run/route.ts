/**
 * POST /api/ai/writer-agent/run
 *
 * Runs the server-side AI Writer Agent loop for one row. Body is
 * `{ config, row }`; returns `{ message, approved, iterations }`.
 */

import { NextRequest, NextResponse } from 'next/server';
import { AiProviderError } from '@/lib/ai-providers';
import {
  BoundedJsonBodyError,
  readJsonBody,
} from '@/lib/http/readJsonBody';
import { runWriterAgent } from '@/lib/writer-agent';

export const runtime = 'nodejs';
export const maxDuration = 300;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-bricks-session',
};

function jsonError(status: number, message: string, type: string): NextResponse {
  return NextResponse.json(
    { error: { message, type } },
    { status, headers: corsHeaders },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof BoundedJsonBodyError) {
      return jsonError(error.status, error.message, error.type);
    }
    throw error;
  }

  try {
    const result = await runWriterAgent(body, { signal: request.signal });
    return NextResponse.json(result, { status: 200, headers: corsHeaders });
  } catch (error) {
    if (error instanceof AiProviderError) {
      console.error(
        `[writer-agent] request failed — status=${error.status} type=${error.type} provider=${error.provider ?? 'none'}`,
      );
      return jsonError(error.status, error.message, error.type);
    }
    console.error(
      `[writer-agent] unexpected error — ${error instanceof Error ? error.name : 'unknown'}`,
    );
    return jsonError(502, 'Writer agent failed.', 'upstream_error');
  }
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
