import assert from 'node:assert/strict';

process.env.SELF_BASE_URL = 'http://127.0.0.1:3997';

const originalFetch = globalThis.fetch;
let fetchCalls = 0;

function sseText(text: string): Response {
  const chunk = {
    choices: [
      {
        index: 0,
        delta: { content: text },
        finish_reason: null,
      },
    ],
  };
  const finish = { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  return new Response(
    `data: ${JSON.stringify(chunk)}\n\n` +
      `data: ${JSON.stringify(finish)}\n\n` +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

async function main() {
  const {
    parseProseFirstReply,
    streamProposeOrClarify,
  } = await import('../../lib/deep-research/orchestrator');

  const proposalReply = parseProseFirstReply(
    'I will look for Berlin roasters.\n\n```proposal\n' +
      JSON.stringify({
        kind: 'output_schema_proposal',
        outputSchema: {
          fields: [{ name: 'name', description: 'Company name' }],
          identityColumns: ['name'],
          sampleRows: [{ name: 'Example name 1' }],
        },
      }) +
      '\n```',
  );
  assert.equal(proposalReply?.kind, 'output_schema_proposal');
  assert.equal(proposalReply?.text, 'I will look for Berlin roasters.');
  assert.equal(proposalReply?.outputSchema.fields[0].name, 'name');

  const clarificationReply = parseProseFirstReply('Which city should I search?');
  assert.deepEqual(clarificationReply, {
    kind: 'clarification',
    text: 'Which city should I search?',
  });
  assert.equal(parseProseFirstReply('   '), null);

  // streamProposeOrClarify streams prose-first proposal through production
  // streamChat HTTP boundary.
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return sseText(
      'I will look for Berlin roasters.\n\n```proposal\n' +
        JSON.stringify({
          kind: 'output_schema_proposal',
          outputSchema: {
            fields: [{ name: 'name', description: 'Company name' }],
            identityColumns: ['name'],
            sampleRows: [{ name: 'Example name 1' }],
          },
        }) +
        '\n```',
    );
  }) as typeof fetch;

  const deltas: string[] = [];
  const streamed = await streamProposeOrClarify(
    [{ role: 'user', content: 'Find indie coffee roasters in Berlin' }],
    'deepseek-v4-flash',
    (delta) => deltas.push(delta),
  );
  assert.equal(fetchCalls, 1);
  assert.equal(streamed.proposed, true);
  assert.equal(streamed.reply.kind, 'output_schema_proposal');
  assert.equal(streamed.reply.text, 'I will look for Berlin roasters.');
  assert.ok(deltas.join('').includes('I will look for Berlin roasters.'));

  // Pre-aborted signal rejects before any network/fetch.
  const callsBeforeAbort = fetchCalls;
  const controller = new AbortController();
  controller.abort(new Error('client stopped'));
  await assert.rejects(
    () =>
      streamProposeOrClarify(
        [{ role: 'user', content: 'Find coffee roasters' }],
        'deepseek-v4-flash',
        () => {},
        controller.signal,
      ),
    /stopped/i,
  );
  assert.equal(fetchCalls, callsBeforeAbort, 'pre-aborted clarify must not fetch');

  console.log(
    'PASS: parseProseFirstReply and streamProposeOrClarify production paths verified',
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });
