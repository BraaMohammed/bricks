import type { NextRequest } from 'next/server';
import { handleValidateEmail } from '../../../lib/provider-tools/handlers/validate-email';
import { defaultCorsHeaders, optionsResponse } from '../../../lib/provider-tools/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: NextRequest): Promise<Response> {
    return handleValidateEmail(request);
}

export async function OPTIONS(): Promise<Response> {
    return optionsResponse(defaultCorsHeaders);
}
