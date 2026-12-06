import assert from 'node:assert/strict';
import { classifySseEvent } from '../../app/api/ai/waterfall-stream';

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

console.log('repro-waterfall-sse-multiline: PASS');
