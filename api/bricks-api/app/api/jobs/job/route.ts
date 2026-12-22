import type { NextRequest } from 'next/server';
import { handleJobPosting } from '../../../../lib/jobs/job';
import { defaultCorsHeaders, optionsResponse } from '../../../../lib/provider-tools/http';

export const runtime = 'nodejs';
export const maxDuration = 90;

export async function POST(request: NextRequest): Promise<Response> {
  return handleJobPosting(request);
}

export async function OPTIONS(): Promise<Response> {
  return optionsResponse(defaultCorsHeaders);
}
