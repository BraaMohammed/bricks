/** POST /api/deep-research/chat — initial clarification or one continuation mode. */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  proposeOrClarify,
  streamContinuationTurn,
  streamProposeOrClarify,
  type ChatTurn,
} from '../../../../lib/deep-research/orchestrator';
import {
  buildNewRunGoal,
  newRunHandoffMessages,
} from '../../../../lib/deep-research/handoff';
import {
  appendRunMessage,
  createRun,
  getRun,
  getRunRecords,
  replaceRunMessages,
  updateRun,
} from '../../../../lib/deep-research/repository';
import { parseOutputSchema } from '../../../../lib/deep-research/output-schema';

export const runtime = 'nodejs';
export const maxDuration = 300;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const chatBodySchema = z.object({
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
});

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
    return NextResponse.json(
      { error: 'Invalid chat body', issues: parsed.error.issues },
      { status: 400, headers: corsHeaders },
    );
  }

  const { runId: requestedRunId, messages, model } = parsed.data;
  const turns: ChatTurn[] = messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const latestUserMessage = [...messages]
    .reverse()
    .find((message) => message.role === 'user')?.content.trim();

  try {
    const existing = requestedRunId ? await getRun(requestedRunId) : null;
    const existingRecords = existing ? await getRunRecords(existing.id) : [];
    const existingSchema = existing?.outputSchema
      ? parseOutputSchema(existing.outputSchema)
      : null;
    const continuation = Boolean(
      existing &&
        existingSchema &&
        existingSchema.identityColumns.length > 0 &&
        (existingRecords.length > 0 || existing.status === 'completed'),
    );
    const firstUserMessage =
      messages.find((message) => message.role === 'user')?.content ??
      messages[0].content;
    const goal = firstUserMessage.trim().slice(0, 2_000);
    const run = existing ?? (await createRun(goal));
    if (existing && !continuation && !existing.goal.trim() && goal) {
      await updateRun(run.id, { goal });
    }
    if (!continuation) await replaceRunMessages(run.id, turns);

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: unknown) => {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        };

        try {
          if (continuation && existingSchema) {
            const result = await streamContinuationTurn({
              messages: turns,
              outputSchema: existingSchema,
              records: existingRecords,
              model,
              onTextDelta: (text) =>
                send({ event: 'clarifier_token_delta', text }),
            });

            if (result.reply.kind === 'new_run') {
              const newRun = await createRun(
                buildNewRunGoal(run.goal, latestUserMessage).slice(0, 2_000),
              );
              const handoffTurns = newRunHandoffMessages(
                turns,
                result.reply.text,
              );
              await replaceRunMessages(newRun.id, handoffTurns);

              // Proposal/clarification belongs to the new run, using the
              // retained conversation; the old run stays untouched.
              const proposal = await proposeOrClarify(handoffTurns, model);
              await updateRun(newRun.id, {
                status: proposal.proposed ? 'schema_proposed' : 'clarifying',
                ...(proposal.reply.kind === 'output_schema_proposal'
                  ? { outputSchema: proposal.reply.outputSchema }
                  : {}),
              });
              const newRunMessages: ChatTurn[] = [
                ...handoffTurns,
                { role: 'assistant', content: proposal.reply.text },
              ];
              await replaceRunMessages(newRun.id, newRunMessages);
              send({
                event: 'chat_done',
                runId: newRun.id,
                reply: proposal.reply,
                messages: newRunMessages,
              });
              return;
            }

            await replaceRunMessages(run.id, turns);
            await appendRunMessage(run.id, {
              role: 'assistant',
              content: result.reply.text,
            });
            // more_records and enrich_records keep the run's schema, status and
            // Records untouched until the client auto-runs the approved mode.
            // Clarification likewise never regresses a completed run.
            send({ event: 'chat_done', runId: run.id, reply: result.reply });
            return;
          }

          const result = await streamProposeOrClarify(turns, model, (text) => {
            send({ event: 'clarifier_token_delta', text });
          });
          await updateRun(run.id, {
            ...(existing?.status === 'completed'
              ? {}
              : {
                  status: result.proposed
                    ? ('schema_proposed' as const)
                    : ('clarifying' as const),
                }),
            ...(result.reply.kind === 'output_schema_proposal'
              ? { outputSchema: result.reply.outputSchema }
              : {}),
          });
          await appendRunMessage(run.id, {
            role: 'assistant',
            content: result.reply.text,
          });
          send({ event: 'chat_done', runId: run.id, reply: result.reply });
        } catch (err) {
          console.error('💥 [deep-research] chat failed:', err);
          send({
            event: 'chat_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          try {
            controller.close();
          } catch {
            // Already closed/cancelled by the client.
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err) {
    console.error('💥 [deep-research] chat failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: corsHeaders },
    );
  }
}

export async function OPTIONS(): Promise<Response> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
