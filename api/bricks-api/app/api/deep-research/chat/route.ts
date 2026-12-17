/** POST /api/deep-research/chat — initial clarification or one continuation mode. */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  proposeOrClarify,
  streamContinuationTurn,
  streamProposeOrClarify,
  type ChatTurn,
} from '../../../../lib/deep-research/orchestrator';
import { createNewRunSplit } from '../../../../lib/deep-research/handoff';
import {
  firstUserMessageContent,
  latestUserMessageContent,
} from '../../../../lib/deep-research/chat-turn';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../../../../lib/deep-research/execution-lock';
import {
  appendRunMessage,
  createRun,
  deleteDraftRun,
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

function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status, headers: corsHeaders });
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON body');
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
  const latestUserMessage = latestUserMessageContent(messages);
  const goal = firstUserMessageContent(messages).trim().slice(0, 2_000);
  if (!goal) {
    return jsonError(400, 'messages must include a non-empty user research goal');
  }

  const lockRunId = requestedRunId ?? null;
  if (lockRunId && !acquireRunExecution(lockRunId)) {
    return jsonError(409, 'This Deep Research Run is already executing.');
  }
  let keepLock = false;

  try {
    const existing = requestedRunId ? await getRun(requestedRunId) : null;
    if (existing?.status === 'researching') {
      return jsonError(
        409,
        'This Deep Research Run is still researching; stop it before continuing chat.',
      );
    }
    const existingRecords = existing ? await getRunRecords(existing.id) : [];
    const existingSchema = existing?.outputSchema
      ? parseOutputSchema(existing.outputSchema)
      : null;
    if (
      existing &&
      !existingSchema &&
      (existing.status === 'completed' || existingRecords.length > 0)
    ) {
      return jsonError(
        409,
        existing.status === 'completed'
          ? 'This completed Deep Research Run has a missing or invalid Output Schema and cannot continue. Start a new run instead.'
          : 'This Deep Research Run has Records but a missing or invalid Output Schema and cannot continue in chat. Start a new run instead.',
      );
    }
    // Legacy completed runs may have Records with zero Identity Columns; they
    // must continue on the continuation path instead of replacing the schema.
    const continuation = Boolean(
      existing &&
        existingSchema &&
        (existingRecords.length > 0 || existing.status === 'completed'),
    );
    const run = existing ?? (await createRun(goal));
    if (existing && !continuation && !existing.goal.trim() && goal) {
      await updateRun(run.id, { goal });
    }

    const encoder = new TextEncoder();
    const abortController = new AbortController();
    const requestSignal = (request as { signal?: AbortSignal }).signal;
    const abortFromRequest = () => {
      if (!abortController.signal.aborted) {
        abortController.abort(
          requestSignal?.reason ??
            new Error('Deep Research chat stopped by the client'),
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
          if (!continuation) await replaceRunMessages(run.id, turns);

          if (abortController.signal.aborted) return;

          if (continuation && existingSchema) {
            const result = await streamContinuationTurn({
              messages: turns,
              outputSchema: existingSchema,
              records: existingRecords,
              model,
              abortSignal: abortController.signal,
              onTextDelta: (text) =>
                send({ event: 'clarifier_token_delta', text }),
            });

            if (abortController.signal.aborted) return;

            if (result.reply.kind === 'new_run') {
              const split = await createNewRunSplit(
                {
                  createRun: (splitGoal) => createRun(splitGoal),
                  proposeOrClarify: (handoffTurns, splitModel, abortSignal) =>
                    proposeOrClarify(handoffTurns, splitModel, abortSignal),
                  updateRun: (id, patch) => updateRun(id, patch),
                  replaceRunMessages: (id, splitTurns) =>
                    replaceRunMessages(id, splitTurns),
                  discardDraftRun: (id) => deleteDraftRun(id),
                },
                {
                  priorGoal: run.goal,
                  latestUserMessage,
                  turns,
                  model,
                  abortSignal: abortController.signal,
                },
              );
              if (abortController.signal.aborted) {
                try {
                  await deleteDraftRun(split.runId);
                } catch (cleanupError) {
                  console.warn(
                    `[deep-research] failed to discard aborted split draft run ${split.runId}:`,
                    cleanupError,
                  );
                }
                return;
              }
              send({
                event: 'chat_done',
                runId: split.runId,
                reply: split.reply,
                messages: split.messages,
              });
              return;
            }

            await replaceRunMessages(run.id, turns);
            if (abortController.signal.aborted) return;
            await appendRunMessage(run.id, {
              role: 'assistant',
              content: result.reply.text,
            });
            if (abortController.signal.aborted) return;
            // more_records and enrich_records keep the run's schema, status and
            // Records untouched until the client auto-runs the approved mode.
            // Clarification likewise never regresses a completed run.
            send({ event: 'chat_done', runId: run.id, reply: result.reply });
            return;
          }

          const result = await streamProposeOrClarify(
            turns,
            model,
            (text) => {
              send({ event: 'clarifier_token_delta', text });
            },
            abortController.signal,
          );

          if (abortController.signal.aborted) return;

          const completedRun = existing?.status === 'completed';
          await updateRun(run.id, {
            ...(completedRun
              ? {}
              : {
                  status: result.proposed
                    ? ('schema_proposed' as const)
                    : ('clarifying' as const),
                }),
            // A completed run's schema is immutable here, even if its stored
            // value is missing or invalid; proposals never replace it.
            ...(!completedRun && result.reply.kind === 'output_schema_proposal'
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
          if (lockRunId) releaseRunExecution(lockRunId);
        }
      },

      cancel() {
        cleanupRequestSignal();
        cancelled = true;
        abortController.abort(new Error('Deep Research chat stopped by the client'));
      },
    });

    const response = new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    });
    keepLock = true;
    return response;
  } catch (err) {
    console.error('[deep-research] chat failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500, headers: corsHeaders },
    );
  } finally {
    if (lockRunId && !keepLock) releaseRunExecution(lockRunId);
  }
}

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
