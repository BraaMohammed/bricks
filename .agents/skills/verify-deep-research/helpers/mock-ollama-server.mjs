#!/usr/bin/env node
/**
 * Deterministic loopback OpenAI-compatible provider for keyless verification.
 * It stands in only for the Ollama provider boundary configured through
 * OLLAMA_BASE_URL; the Bricks API, Mastra workflow, PGlite persistence, SSE
 * route and browser UI all run for real.
 *
 * Usage: node mock-ollama-server.mjs --port 3199
 */

import http from 'node:http';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = Number(portArg >= 0 ? args[portArg + 1] : 3199);
if (!Number.isInteger(port) || port <= 0) {
  console.error('Invalid --port');
  process.exit(1);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
      .join('\n');
  }
  return '';
}

function systemText(body) {
  return (body.messages ?? [])
    .filter((message) => message?.role === 'system')
    .map((message) => messageText(message.content))
    .join('\n');
}

function initialSchema() {
  return {
    fields: [
      { name: 'company_name', description: 'Company name' },
      { name: 'website', description: 'Official website URL' },
    ],
    identityColumns: ['company_name'],
    sampleRows: [
      { company_name: 'Example Roastery 1', website: 'https://example-roastery-1.example.com' },
      { company_name: 'Example Roastery 2', website: 'https://example-roastery-2.example.com' },
      { company_name: 'Example Roastery 3', website: 'https://example-roastery-3.example.com' },
    ],
  };
}

function enrichedSchema() {
  const base = initialSchema();
  return {
    fields: [...base.fields, { name: 'founded', description: 'Founding year' }],
    identityColumns: base.identityColumns,
    sampleRows: base.sampleRows.map((row, index) => ({
      ...row,
      founded: `199${index + 1}`,
    })),
  };
}

function proposalText() {
  const schema = initialSchema();
  return [
    'I will research indie coffee roasters and return a table with their company name and website.',
    '',
    '```proposal',
    JSON.stringify({ kind: 'output_schema_proposal', outputSchema: schema }),
    '```',
  ].join('\n');
}

function mockRecords() {
  return Array.from({ length: 25 }, (_unused, index) => {
    const number = index + 1;
    return {
      company_name: `Roaster ${number}`,
      website: `https://roaster-${number}.example.com`,
    };
  });
}

function extraRecords() {
  return [
    {
      company_name: 'Extra Roaster 1',
      website: 'https://extra-roaster-1.example.com',
    },
    {
      company_name: 'Extra Roaster 2',
      website: 'https://extra-roaster-2.example.com',
    },
  ];
}

function enrichPatches() {
  return [
    // A duplicate identity with a normalized spelling must still match and fill.
    { company_name: ' roaster 1 ', founded: '1998' },
    { company_name: 'Roaster 2', founded: '2001' },
    { company_name: 'Unknown Roastery', founded: '1990' },
  ];
}

function lastUserText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') return messageText(messages[index].content);
  }
  return '';
}

function latestConversationUserText(text) {
  const marker = 'User: ';
  const index = text.lastIndexOf(marker);
  if (index === -1) return text;
  let candidate = text.slice(index + marker.length);
  const cut = candidate.search(
    /\n\n(?:Orchestrator:|Current (?:Output Schema|row count):|Return exactly one continuation mode)/,
  );
  if (cut !== -1) candidate = candidate.slice(0, cut);
  return candidate;
}

function continuationReply(userText) {
  const lower = userText.toLowerCase();
  if (
    lower.includes('germany') ||
    lower.includes('new run') ||
    lower.includes('separate run') ||
    lower.includes('different goal')
  ) {
    return [
      "I'll start a separate Deep Research Run for that goal.",
      '',
      '```continuation',
      JSON.stringify({ kind: 'new_run', text: "I'll start a separate run." }),
      '```',
    ].join('\n');
  }
  if (lower.includes('founded') || lower.includes('enrich')) {
    return [
      "I'll enrich the current rows with founding year.",
      '',
      '```continuation',
      JSON.stringify({
        kind: 'enrich_records',
        text: 'I will enrich the existing rows with founding year.',
        outputSchema: enrichedSchema(),
      }),
      '```',
    ].join('\n');
  }
  if (
    lower.includes('more') ||
    lower.includes('another') ||
    lower.includes('additional')
  ) {
    return [
      "I'll find 2 more unique coffee roasters.",
      '',
      '```continuation',
      JSON.stringify({
        kind: 'more_records',
        text: "I'll find 2 more unique coffee roasters.",
        additionalCount: 2,
      }),
      '```',
    ].join('\n');
  }
  return [
    'Should I add more records, enrich the existing rows, or start a separate run?',
    '',
    '```continuation',
    JSON.stringify({ kind: 'clarification' }),
    '```',
  ].join('\n');
}

function classify(body) {
  const system = systemText(body);
  const toolNames = (body.tools ?? [])
    .map((tool) => tool?.function?.name ?? tool?.name)
    .filter(Boolean);

  if (system.includes('Coverage Reviewer')) return 'coverage';
  if (system.includes('planning one Deep Research Run')) return 'plan';
  if (system.includes('continuing an existing run')) return 'continuation';
  if (
    system.includes('Decide one of two outcomes') &&
    system.includes('Return ONLY valid JSON')
  ) {
    return 'clarify_json';
  }
  if (
    system.includes('Speak briefly and concretely') ||
    system.includes('Write 2-4 sentences')
  ) {
    return 'brief';
  }
  if (system.includes("You repair JSON") || system.includes('You repair JSON')) return 'repair';
  if (
    system.includes('Search Sub-Agent') ||
    toolNames.includes('save_records')
  ) {
    if (system.includes('Mode: more_records')) return 'search_more';
    if (system.includes('Mode: enrich_records')) return 'search_enrich';
    return 'search';
  }
  return 'clarify';
}

function completionText(kind, body) {
  switch (kind) {
    case 'coverage':
      return JSON.stringify({
        decision: 'sufficient',
        reason: 'The collected records satisfy the goal.',
      });
    case 'plan':
      return JSON.stringify({ sourceNames: ['web-search'], reason: 'verification' });
    case 'continuation':
      return continuationReply(latestConversationUserText(lastUserText(body)));
    case 'clarify_json':
      return JSON.stringify({
        kind: 'output_schema_proposal',
        text: 'Here is the Output Schema for the new Deep Research Run.',
        outputSchema: initialSchema(),
      });
    case 'brief':
      return 'I will search the web for indie coffee roasters and collect their names and websites.';
    case 'search_more':
      return JSON.stringify({ records: extraRecords() });
    case 'search_enrich':
      return JSON.stringify({ records: enrichPatches() });
    case 'search':
      return JSON.stringify({ records: mockRecords() });
    case 'repair':
      return JSON.stringify({ kind: 'clarification', text: 'Could you clarify the table you need?' });
    case 'clarify':
    default:
      return proposalText();
  }
}

function mockToolRecords(kind) {
  if (kind === 'search_more') return extraRecords();
  if (kind === 'search_enrich') return enrichPatches();
  return mockRecords();
}

function writeSseChunk(res, payload, finishReason = null) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
  if (finishReason !== null) {
    // Caller closes with [DONE].
  }
}

function sendStreaming(res, body, kind) {
  const model = typeof body.model === 'string' ? body.model : 'mock-model';
  const base = {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
  };
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });

  void (async () => {
    try {
      if (
        kind === 'search' ||
        kind === 'search_more' ||
        kind === 'search_enrich'
      ) {
        await delay(kind === 'search' ? 3000 : 1200);
        const records = mockToolRecords(kind);
        writeSseChunk(res, {
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_mock_save_1',
                    type: 'function',
                    function: {
                      name: 'save_records',
                      arguments: JSON.stringify({ records }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        writeSseChunk(res, {
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      await delay(kind === 'plan' ? 300 : kind === 'brief' ? 300 : 150);
      const text = completionText(kind, body);
      const midpoint = Math.max(1, Math.floor(text.length / 2));
      for (const piece of [text.slice(0, midpoint), text.slice(midpoint)]) {
        if (!piece) continue;
        writeSseChunk(res, {
          ...base,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: piece },
              finish_reason: null,
            },
          ],
        });
        await delay(60);
      }
      writeSseChunk(res, {
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (error) {
      try {
        res.destroy(error instanceof Error ? error : undefined);
      } catch {
        // Client already closed.
      }
    }
  })();
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true, provider: 'mock-ollama' });
    return;
  }
  if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
    sendJson(res, 200, {
      object: 'list',
      data: [
        { id: 'qwen-3.6-35b', object: 'model', created: 0, owned_by: 'mock-ollama' },
      ],
    });
    return;
  }
  if (req.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
    sendJson(res, 404, { error: { message: 'Not found' } });
    return;
  }

  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: { message: 'Invalid JSON' } });
      return;
    }
    const kind = classify(body);
    console.log(`[mock-ollama] ${kind} ${body.stream === true ? 'stream' : 'json'}`);
    if (body.stream === true) {
      sendStreaming(res, body, kind);
      return;
    }
    const content = completionText(kind, body);
    sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: typeof body.model === 'string' ? body.model : 'mock-model',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-ollama] listening on http://127.0.0.1:${port}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
