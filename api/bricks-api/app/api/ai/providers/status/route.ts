/**
 * GET /api/ai/providers/status
 *
 * Reports which direct AI providers have their server-side env configured.
 * Never returns keys — only booleans and the env var name to set.
 */

import { NextResponse } from 'next/server';
import { getProviderStatuses } from '@/lib/ai-providers';

export const runtime = 'nodejs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(
    { providers: getProviderStatuses() },
    { status: 200, headers: corsHeaders },
  );
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
