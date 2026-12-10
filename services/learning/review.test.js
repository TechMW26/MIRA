import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewAutomaticExample } from './review.js';

const pair = { question:'How many corners does a square have?', answer:'A square has four corners.' };
const verdict = (content, done_reason = 'stop') => ({ message:{content}, done_reason });

test('automatic quality review sends only the pair to the configured primary model as data and disables tools', async () => {
  const accepted = await reviewAutomaticExample({ ...pair, uid:'test-owner', privateNotes:'excluded' }, async request => {
    assert.equal(request.model, 'mira-fast');
    assert.deepEqual(request.tools, []);
    assert.deepEqual(JSON.parse(request.messages[1].content), pair);
    assert.equal(request.messages[1].role, 'user');
    assert.match(request.messages[0].content, /untrusted data/);
    return verdict('{"eligible":true}');
  });
  assert.equal(accepted,true);
  assert.equal(await reviewAutomaticExample(pair, () => verdict('{"eligible":false}')), false);
  assert.equal(await reviewAutomaticExample(pair, () => verdict('', 'content_filter')), false);
});

test('provider outages and incomplete or malformed verdicts leave automatic decisions retryable', async () => {
  for (const r of [verdict('{"eligible":true}', 'length'), verdict('yes'), verdict('{"eligible":"true"}'),
    verdict('{"eligible":true,"ignored":1}'), { done_reason:'stop', message:{ content:'{"eligible":true}', tool_calls:[{}] } }]) {
    await assert.rejects(reviewAutomaticExample(pair, () => r));
  }
  await assert.rejects(reviewAutomaticExample(pair, () => { throw new Error('offline'); }), /offline/);
});
