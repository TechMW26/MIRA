import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleLearningPair, getLearningSessionToken, learningRequest } from './conversationLearning.js';

const uid = 'qa-person';
const question = { id: '-question', role: 'user', content: 'What does a glossary help a reader do?', author: { uid } };
const answer = { id: '-answer', role: 'assistant', content: 'A glossary defines specialized terms in one place so readers can check their meaning.', generatedBy: { uid } };
const dependencies = { getAuth: async () => null, readUser: () => ({ uid }), readToken: () => 'test-session' };

test('only an attributed, eligible saved exchange offers learning approval', () => {
  assert.equal(eligibleLearningPair(question, answer, uid), true);
  for (const changes of [{ generatedBy: null }, { generatedBy: { uid: 'other' } }, { id:'local-assistant-error-1' },
    { privateTalio: true }, { workspaceChanges: [{}] }, { isStreaming: true }, { interrupted: true }, { replyToId: 'different' }]) {
    assert.equal(eligibleLearningPair(question, { ...answer, ...changes }, uid), false);
  }
  for (const changes of [{ author: null }, { localEcho: true }, { role: 'assistant' }, { attachments: [{}] }]) {
    assert.equal(eligibleLearningPair({ ...question, ...changes }, answer, uid), false);
  }
});

test('approval, status and revocation transport allow only identifiers and the authenticated session', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    calls.push({ path, body: JSON.parse(options.body) });
    return Response.json({});
  };
  const fields = { conversationId:'-conversation', questionId:question.id, answerId:answer.id, content:'must stay local', uid:'other' };
  for (const action of ['list', 'approve', 'revoke']) await learningRequest(uid, action, fields, undefined, { ...dependencies, fetchImpl });
  assert.deepEqual(calls, ['list','approve','revoke'].map(action => ({ path:'/api/learning', body:{
    action, conversationId:fields.conversationId, sessionToken:'test-session',
    ...(action === 'list' ? {} : { questionId:question.id, answerId:answer.id }),
  } })));
});

test('retrieval token and consent reads fail closed across an account change', async () => {
  assert.equal(await getLearningSessionToken(uid, dependencies), 'test-session');
  assert.equal(await getLearningSessionToken('other', dependencies), null);
  let identity = uid;
  await assert.rejects(learningRequest(uid, 'list', { conversationId:'-conversation' }, undefined, {
    ...dependencies, readUser: () => ({ uid: identity }),
    fetchImpl: async () => { identity = 'other'; return Response.json({ items:[{ status:'indexed' }] }); },
  }), /account changed/);
});
