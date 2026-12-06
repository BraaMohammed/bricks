import assert from 'node:assert/strict';

process.env.APIFY_API_TOKEN = 'test-token';
process.env.APIFY_ACTORS = 'user/some-actor';

const originalFetch = globalThis.fetch;
let capturedUrl: string | undefined;
globalThis.fetch = (async (url: unknown) => {
  capturedUrl = String(url);
  return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

try {
  const { apifyActorRunTool } = await import('../../lib/deep-research/tools');
  const tool = apifyActorRunTool as unknown as {
    execute?: (input: { actorId: string; input: Record<string, unknown> }) => Promise<{
      items?: unknown[];
      error?: string;
    }>;
  };
  assert.ok(tool?.execute, 'apify_actor_run tool not available');

  const result = await tool.execute({ actorId: 'user/some-actor', input: {} });
  assert.ok(result && !result.error, `tool call failed: ${result?.error ?? 'no result'}`);

  assert.ok(capturedUrl, 'no fetch captured');
  assert.ok(
    capturedUrl!.includes('/v2/acts/user/some-actor/run-sync-get-dataset-items'),
    `slash-form actor id must survive in the URL path, got: ${capturedUrl}`,
  );
  console.log(`PASS: URL contains preserved slash: ${capturedUrl}`);
} finally {
  globalThis.fetch = originalFetch;
}
