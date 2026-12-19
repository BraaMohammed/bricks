import type { NextRequest } from 'next/server';
import { handleFindPhone } from '../../../lib/provider-tools/handlers/find-phone';
import { defaultCorsHeaders, optionsResponse } from '../../../lib/provider-tools/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest): Promise<Response> {
    return handleFindPhone(request);
}

export async function OPTIONS(): Promise<Response> {
    return optionsResponse(defaultCorsHeaders);
}
