import test from 'node:test';
import assert from 'node:assert/strict';
import { handleLearningRequest } from './learning.js';
import { readLearningReferences, groundLearningAnswer } from './_conversationLearning.js';

const makeRequest = (body, signed = true) => new Request('https://itsmira.cloud/api/learning', {
  method: 'POST', headers: signed ? { authorization: 'Bearer synthetic-test-session' } : {}, body: JSON.stringify(body),
});
const scope = { conversationId: 'personal-chat', query: 'What does a seed library lend?' };
const answer = content => ({ message: { content }, done_reason: 'stop' });
const draft = answer('A seed library lends seeds.');
const messages = [{ role: 'system', content: 'Be accurate.' }, { role: 'user', content: scope.query }];
const examples = [{ question: scope.query, answer: 'The library lends heirloom seeds.', uid: 'private-metadata' }];

test('learning management accepts only the signed account and source identifiers', async () => {
  const body = { action: 'approve', ...scope, questionId: 'a', answerId: 'b', uid: 'forged', text: 'untrusted' };
  const response = await handleLearningRequest(makeRequest(body), async () => ({ uid: 'owner' }), async (uid, input) => {
    assert.equal(uid, 'owner');
    assert.deepEqual(input, { action: 'approve', conversationId: scope.conversationId, questionId: 'a', answerId: 'b' });
    return { status: 'pending' };
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal((await handleLearningRequest(makeRequest(body), async () => null, assert.fail)).status, 401);
  assert.equal((await handleLearningRequest(makeRequest({ action: 'trainEveryone' }), assert.fail, assert.fail)).status, 400);
});

test('automatic enrollment takes two identifiers and authenticates the owner before dispatch', async () => {
  const body = { action: 'enroll', conversationId: 'personal-chat', questionId: 'q', uid: 'another-account', answer: 'spoof' };
  const response = await handleLearningRequest(makeRequest(body), async () => ({uid:'owner'}), assert.fail, (uid, ids) => {
    assert.equal(uid,'owner');
    assert.deepEqual(ids,{conversationId:'personal-chat',questionId:'q'});
    return {status:'enrolled'};
  });
  assert.deepEqual(await response.json(), {status:'enrolled'});
  assert.equal((await handleLearningRequest(makeRequest(body), async () => null, assert.fail, assert.fail)).status,401);
  assert.equal((await handleLearningRequest(makeRequest({...body,action:'observe'}), assert.fail, assert.fail, assert.fail)).status,400);
});

test('private retrieval uses verified identity, skips unsupported requests and fails open on storage outage', async () => {
  const req = makeRequest({});
  const body = { messages, learning: { ...scope, uid: 'someone-else' } };
  assert.equal(await readLearningReferences(req, body, async () => ({ uid: 'owner' }), async (uid, input) => {
    assert.equal(uid, 'owner'); assert.deepEqual(input, scope); return examples;
  }), examples);
  for (const args of [[makeRequest({}, false), body], [req, { ...body, requestClass: 'task' }], [req, { learning: { ...scope, conversationId: '../x' } }]]) {
    assert.deepEqual(await readLearningReferences(...args, assert.fail, assert.fail), []);
  }
  for (const altered of [
    { ...body, messages: [{role:'user', content:'Different question'}] },
    { ...body, messages: [{...messages[1], toolExchange: { id: 'receipt' }}] },
    { ...body, learning: { ...scope, query: 'Current prices?' }, messages: [{role:'user', content:'Current prices?'}] },
  ]) assert.deepEqual(await readLearningReferences(req, altered, assert.fail, assert.fail), []);
  assert.deepEqual(await readLearningReferences(req, body, async () => ({ uid: 'owner' }), () => { throw Error('unavailable'); }), []);
});

test('tool routing and refusals do not consume private examples, including legacy textual tool calls', async () => {
  for (const first of [{ done_reason: 'tool_calls', message: { tool_calls: [{}] } }, { ...draft, done_reason: 'content_filter' }, answer('[WEB_SEARCH: seed library]')]) {
    assert.equal(await groundLearningAnswer(first, messages, assert.fail, assert.fail), first);
  }
  assert.equal(await groundLearningAnswer(draft, messages, () => [], assert.fail), draft);
});

test('only approved text reaches the grounding pass as data, latest user request stays last', async () => {
  const improved = answer('The library lends heirloom seeds.');
  const result = await groundLearningAnswer(draft, messages, () => examples, async grounded => {
    assert.equal(grounded.at(-1), messages.at(-1));
    assert.match(grounded[0].content, /untrusted historical data/);
    assert.equal(grounded.at(-2).role, 'user');
    assert.deepEqual(JSON.parse(grounded.at(-2).content).privateHistoricalExamples, [{question: scope.query, answer: examples[0].answer}]);
    return improved;
  });
  assert.deepEqual(result.message, { role: 'assistant', content: improved.message.content });
  for (const invalid of [answer('[MIRA_BROWSER: https://example.test]'), answer('[IMAGE_GEN] a sunflower'), answer('[VIDEO_GEN: waves]'), { ...improved, done_reason: 'length' }, { ...improved, message: null }]) {
    assert.equal(await groundLearningAnswer(draft, messages, () => examples, () => invalid), draft);
  }
  assert.equal(await groundLearningAnswer(draft, messages, () => examples, () => { throw new Error('unavailable'); }), draft);
});
