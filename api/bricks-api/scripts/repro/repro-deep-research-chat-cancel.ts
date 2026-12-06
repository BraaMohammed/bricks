import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const routeSource = fs.readFileSync(
  path.join(__dirname, '..', '..', 'app', 'api', 'deep-research', 'chat', 'route.ts'),
  'utf-8',
);

async function replicateRouteSend(
  fixed: boolean,
): Promise<{ threw: boolean; delivered: boolean }> {
  const encoder = new TextEncoder();
  let cancelled = false;
  let threw = false;
  let delivered = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: unknown) => {
        if (fixed && cancelled) return;
        if (fixed) {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          } catch {
            return;
          }
        } else {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        }
        delivered = true;
      };

      try {
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new Error('orchestrator blew up');
      } catch (err) {
        try {
          send({
            event: 'chat_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        } catch {
          threw = true;
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed/cancelled by the client.
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  const reader = stream.getReader();
  reader.cancel().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 100));
  return { threw, delivered };
}

async function main(): Promise<void> {
  const oldResult = await replicateRouteSend(false);
  assert.equal(
    oldResult.threw,
    true,
    'unfixed failure-path send must throw once the client has cancelled (this throw escapes start())',
  );
  assert.equal(oldResult.delivered, false, 'unfixed send must not deliver after cancel');

  const fixedResult = await replicateRouteSend(true);
  assert.equal(fixedResult.threw, false, 'fixed failure-path send must not throw');
  assert.equal(fixedResult.delivered, false, 'fixed send must no-op after cancel');

  assert.match(routeSource, /let cancelled = false/, 'route.ts must track a cancelled flag');
  assert.match(
    routeSource,
    /cancel\(\) \{[^}]*?cancelled = true/,
    'route.ts cancel() must set the cancelled flag',
  );
  assert.match(
    routeSource,
    /const send = \(event: unknown\) => \{\s*if \(cancelled\) return;/,
    'route.ts send() must no-op when cancelled',
  );
  assert.match(
    routeSource,
    /catch \(err\) \{[\s\S]*?try \{\s*send\(\{\s*event: 'chat_failed'/,
    'route.ts failure path must guard the chat_failed send',
  );

  console.log('repro-deep-research-chat-cancel: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
