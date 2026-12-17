import assert from 'node:assert/strict';

process.env.APOLLO_API_KEY = 'apollo-secret-value';
process.env.APIFY_API_TOKEN = 'apify-secret-value';
process.env.APIFY_ACTORS = 'user/some-actor';

async function main() {
  const { runApifyActorRun, runApolloPeopleSearch } = await import(
    '../../lib/deep-research/tools'
  );

  // Force errors from the outer catch (after credentials are read) that carry
  // the configured secrets; both must be redacted before returning.
  const apifyInput = {
    actorId: 'user/some-actor',
    get input(): Record<string, unknown> {
      throw new Error('outer leak apify-secret-value');
    },
  };
  const apifyResult = await runApifyActorRun(apifyInput as never);
  assert.ok(typeof apifyResult === 'object' && 'error' in apifyResult);
  assert.ok(
    !apifyResult.error.includes('apify-secret-value'),
    `Apify outer catch leaked secret: ${apifyResult.error}`,
  );
  assert.ok(
    apifyResult.error.includes('[redacted]'),
    `expected redaction marker: ${apifyResult.error}`,
  );

  const apolloInput = {
    get q_organization_domains(): string {
      throw new Error('outer leak apollo-secret-value');
    },
  };
  const apolloResult = await runApolloPeopleSearch(apolloInput as never);
  assert.ok(typeof apolloResult === 'object' && 'error' in apolloResult);
  assert.ok(
    !apolloResult.error.includes('apollo-secret-value'),
    `Apollo outer catch leaked secret: ${apolloResult.error}`,
  );
  assert.ok(
    apolloResult.error.includes('[redacted]'),
    `expected redaction marker: ${apolloResult.error}`,
  );

  console.log('PASS: tool outer catches redact configured Apollo/Apify secrets');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
