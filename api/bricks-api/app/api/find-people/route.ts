import type { NextRequest } from 'next/server';
import { handleFindPeople } from '../../../lib/provider-tools/handlers/find-people';
import { defaultCorsHeaders, optionsResponse } from '../../../lib/provider-tools/http';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function POST(request: NextRequest): Promise<Response> {
    return handleFindPeople(request);
}

export async function OPTIONS(): Promise<Response> {
    return optionsResponse(defaultCorsHeaders);
}
