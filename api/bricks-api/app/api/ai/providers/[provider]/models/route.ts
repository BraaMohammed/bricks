/**
 * GET /api/ai/providers/[provider]/models
 *
 * OpenAI-compatible model listing for a direct AI provider. Models are
 * filtered to chat-capable families and returned with a fixed `created` epoch
 * so browser lists stay stable.
 */

import { NextResponse } from 'next/server';
import { AiProviderError, listModels } from '@/lib/ai-providers';

export const runtime = 'nodejs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const FIXED_CREATED = Math.floor(new Date('2025-01-01').getTime() / 1000);

interface RouteContext {
  params: Promise<{ provider: string }>;
}

function jsonError(status: number, message: string, type: string): NextResponse {
  return NextResponse.json(
    { error: { message, type } },
    { status, headers: corsHeaders },
  );
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const { provider: rawProvider } = await context.params;
  const provider = rawProvider?.trim().toLowerCase() ?? '';

  try {
    const modelIds = await listModels(provider, request.signal);
    return NextResponse.json(
      {
        object: 'list',
        data: modelIds.map((id) => ({
          id,
          object: 'model',
          created: FIXED_CREATED,
          owned_by: provider,
        })),
      },
      { status: 200, headers: corsHeaders },
    );
  } catch (error) {
    if (error instanceof AiProviderError) {
      return jsonError(error.status, error.message, error.type);
    }
    console.error(`[ai/providers/models] ${provider || 'unknown'} failed unexpectedly`);
    return jsonError(502, 'Failed to list models.', 'upstream_error');
  }
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
