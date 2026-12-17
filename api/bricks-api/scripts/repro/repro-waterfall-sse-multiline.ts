import assert from 'node:assert/strict';
import {
  classifySseEvent,
  extractSseData,
} from '../../app/api/ai/waterfall-stream';

const tokenDelta = JSON.stringify({
  choices: [{ delta: { content: 'Hi' } }],
});

const firstHalf = tokenDelta.slice(0, tokenDelta.length - 2);
const secondHalf = tokenDelta.slice(tokenDelta.length - 2);

const joined = JSON.parse(firstHalf + secondHalf);
assert.deepEqual(joined, { choices: [{ delta: { content: 'Hi' } }] });

const event = `data: ${firstHalf}\ndata: ${secondHalf}`;

const classified = classifySseEvent(event);

assert.equal(classified, 'token', `expected 'token', got '${classified}'`);

const doneEvent = 'data: [DONE]';
assert.equal(classifySseEvent(doneEvent), 'done');

const spacedEvent = 'event: message\ndata: line one\ndata:  line two';
assert.equal(
  extractSseData(spacedEvent),
  'line one\n line two',
  'SSE data joining must remove only one leading space per data line and preserve other whitespace',
);
assert.equal(
  classifySseEvent('data:  [DONE]'),
  'other',
  'two spaces after data: must not be treated as the [DONE] payload',
);

console.log('repro-waterfall-sse-multiline: PASS');
