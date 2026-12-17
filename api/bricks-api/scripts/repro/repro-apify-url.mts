import assert from 'node:assert/strict';

process.env.APIFY_API_TOKEN = 'test-token';
process.env.APIFY_ACTORS = 'user/some-actor';

const originalFetch = globalThis.fetch;
const originalInfo = console.info;
let capturedUrl: string | undefined;
const logs: string[] = [];

globalThis.fetch = (async (url: unknown) => {
  capturedUrl = String(url);
  return new Response('[]', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;
console.info = (...args: unknown[]) => {
  logs.push(args.map(String).join(' '));
};

async function main() {
  const { runApifyActorRun } = await import('../../lib/deep-research/tools');
  const result = await runApifyActorRun({
    actorId: 'user/some-actor',
    input: {},
  });
  assert.ok(!('error' in result), `tool call failed: ${'error' in result ? result.error : ''}`);

  assert.ok(capturedUrl, 'no fetch captured');
  assert.ok(
    capturedUrl.includes('/v2/acts/user/some-actor/run-sync-get-dataset-items'),
    `slash-form actor id must survive in the URL path, got: ${capturedUrl}`,
  );
  const log = logs.join('\n');
  assert.ok(log.includes('/v2/acts/user/some-actor/run-sync-get-dataset-items'));
  assert.ok(log.includes('[redacted]'), `production log should redact token: ${log}`);
  assert.ok(!log.includes('test-token'), `production log leaked token: ${log}`);
  assert.ok(!capturedUrl.includes('[redacted]'), 'actual fetch URL needs the real token');
  console.log(
    `PASS: production Apify request logged redacted URL with slash preserved: ${log}`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  });
