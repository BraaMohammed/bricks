import type { NextRequest } from 'next/server';
import { handleDiscoverJobs } from '../../../../lib/jobs/discover-handler';
import { defaultCorsHeaders, optionsResponse } from '../../../../lib/provider-tools/http';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: NextRequest): Promise<Response> {
  return handleDiscoverJobs(request);
}

export async function OPTIONS(): Promise<Response> {
  return optionsResponse(defaultCorsHeaders);
}
