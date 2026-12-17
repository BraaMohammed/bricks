/**
 * POST /api/deep-research/chat
 *
 * The Clarify step of a Deep Research Run, streamed as SSE. The Orchestrator
 * either asks one clarifying question or proposes the Output Schema (with 3
 * fake sample rows and Identity Columns) for the user to approve. Visible text
 * arrives token-by-token as `clarifier_token_delta` events, then one terminal
 * `chat_done` (or `chat_failed`) event closes the stream.
 *
 * Body: { runId?: string|null, messages: {role:'user'|'assistant',content:string}[], model? }
 * Out:  data: {"event":"clarifier_token_delta","text":"..."}*
 *       data: {"event":"chat_done","runId":"...","reply":{kind:'clarification',text} |
 *                                            {kind:'output_schema_proposal',text,outputSchema}}
 *       data: {"event":"chat_failed","error":"..."}
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  streamProposeOrClarify,
  type ChatTurn,
} from '../../../../lib/deep-research/orchestrator';
import {
  appendRunMessage,
  createRun,
  getRun,
  replaceRunMessages,
  updateRun,
} from '../../../../lib/deep-research/repository';

export const runtime = 'nodejs';
export const maxDuration = 300;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const chatBodySchema = z
  .object({
    runId: z.string().uuid().nullish(),
    messages: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().min(1),
        }),
      )
      .min(1),
    model: z.string().min(1).max(200).optional(),
  })
  .refine(
    (body) =>
      body.messages.some(
        (message) => message.role === 'user' && message.content.trim().length > 0,
      ),
    {
      message:
        'messages must include a non-empty user research goal',
      path: ['messages'],
    },
  );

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

  const parsed = chatBodySchema.safeParse(body);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => issue.message)
      .filter(Boolean)
      .join('; ');
    return NextResponse.json(
      {
        error: detail
          ? `Invalid body: ${detail}`
          : 'Invalid body: expected { runId?, messages: [{role,content}] }',
        issues: parsed.error.issues,
      },
      { status: 400, headers: corsHeaders },
    );
  }

  const { runId: requestedRunId, messages, model } = parsed.data;
  const turns: ChatTurn[] = messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));

  try {
    const firstUserMessage =
      messages.find((message) => message.role === 'user')?.content ?? '';
    const goal = firstUserMessage.trim().slice(0, 2_000);
    if (!goal) {
      return NextResponse.json(
        { error: 'messages must include a non-empty user research goal' },
        { status: 400, headers: corsHeaders },
      );
    }

    const existing = requestedRunId ? await getRun(requestedRunId) : null;
    const run = existing ?? (await createRun(goal));
    if (existing && !existing.goal.trim() && goal) {
      await updateRun(run.id, { goal });
    }

    await replaceRunMessages(run.id, turns);

    const encoder = new TextEncoder();
    const abortController = new AbortController();
    const requestSignal = (request as { signal?: AbortSignal }).signal;
    const abortFromRequest = () => {
      if (!abortController.signal.aborted) {
        abortController.abort(
          requestSignal?.reason ?? new Error('Deep Research chat stopped by the client'),
        );
      }
    };
    const cleanupRequestSignal = () => {
      requestSignal?.removeEventListener('abort', abortFromRequest);
    };
    if (requestSignal) {
      if (requestSignal.aborted) abortFromRequest();
      else requestSignal.addEventListener('abort', abortFromRequest, { once: true });
    }

    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown) => {
          if (cancelled || abortController.signal.aborted) return;
          try {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
            );
          } catch {
            return;
          }
        };

        try {
          const result = await streamProposeOrClarify(
            turns,
            model,
            (text) => {
              send({ event: 'clarifier_token_delta', text });
            },
            abortController.signal,
          );

          if (abortController.signal.aborted) return;

          await updateRun(run.id, {
            status: result.proposed ? 'schema_proposed' : 'clarifying',
            ...(result.reply.kind === 'output_schema_proposal'
              ? { outputSchema: result.reply.outputSchema }
              : {}),
          });

          if (abortController.signal.aborted) return;

          await appendRunMessage(run.id, {
            role: 'assistant',
            content: result.reply.text,
          });

          if (abortController.signal.aborted) return;

          send({ event: 'chat_done', runId: run.id, reply: result.reply });
        } catch (err) {
          if (!cancelled && !abortController.signal.aborted) {
            console.error('[deep-research] chat failed:', err);
          }
          send({
            event: 'chat_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          cleanupRequestSignal();
          try {
            controller.close();
          } catch {
            // Already closed/cancelled by the client.
          }
        }
      },

      cancel() {
        cleanupRequestSignal();
        cancelled = true;
        abortController.abort(new Error('Deep Research chat stopped by the client'));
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
  } catch (err) {
    console.error('[deep-research] chat failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: corsHeaders },
    );
  }
}

export async function OPTIONS(): Promise<Response> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
