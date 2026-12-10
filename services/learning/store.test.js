import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningStore } from './store.js';

const question = 'How does a sundial tell the time?';
const answer = 'A sundial uses the shadow cast by a gnomon to indicate the hour on its calibrated dial.';
const scope = { conversationId: 'original', questionId: 'm100', answerId: 'm101' };
const query = { conversationId: 'personal', query: question };
const day = '2026-12-10';

function fixture() {
  const blobs = new Map(), db = new Map(), calls = [];
  const account = uid => 'learning/v1/accounts/' + uid;
  const read = async path => ({ value: structuredClone(blobs.get(path)) || null });
  const change = async (path, changeFn) => {
    const previous = blobs.get(path);
    const result = changeFn(structuredClone(previous));
    if (result?.value) blobs.set(path, { ...structuredClone(result.value), revision: (previous?.revision || 0) + 1 });
    return result?.reply;
  };
  const dbRead = async (path, params) => {
    calls.push([path, params]);
    const row = db.get(path);
    if (!row || !params?.orderBy) return structuredClone(row) || null;
    const keys = Object.keys(row).sort().filter(key => (!params.startAt || key >= params.startAt) && (!params.endAt || key <= params.endAt));
    return Object.fromEntries(keys.slice(0, params.limitToFirst).map(key => [key, structuredClone(row[key])]));
  };
  db.set('conversations/alice/original', { learningVisibility: 'private' });
  db.set('conversations/alice/personal', { learningVisibility: 'private' });
  db.set('messages/original', {
    m100: { role: 'user', author: { uid: 'alice' }, content: question, timestamp: 101 },
    m101: { role: 'assistant', generatedBy: { uid: 'alice' }, content: answer, timestamp: 102 }
  });
  const store = createLearningStore({ account, read, change, database: dbRead });
  return { blobs, db, calls, account, read, change, dbRead, ...store,
    approve: () => store.learningAction('alice', { ...scope, action: 'approve' }),
    run: () => store.processAccount(account('alice'), day) };
}

test('approval contains only a digest; daily fitting, source-verified retrieval and immediate removal stay owner scoped', async () => {
  const f = fixture();
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  await assert.rejects(f.learningAction('bob', { ...scope, action: 'approve' }), { status: 422 });
  assert.deepEqual(await f.approve(), { status: 'pending' });
  assert.ok(!JSON.stringify([...f.blobs.values()]).includes('sundial'));
  assert.deepEqual(await f.approve(), { status: 'pending' });
  assert.deepEqual(await f.run(), { done: true, processed: 1 });
  assert.deepEqual(await f.run(), { done: true, processed: 0 });
  assert.deepEqual(await f.approve(), { status: 'indexed' });
  assert.deepEqual(await f.retrieveLearning('alice', query), [{ question, answer }]);
  assert.deepEqual(await f.retrieveLearning('bob', query), []);
  assert.ok(!f.calls.some(([path]) => path === 'messages' || path === 'conversations'));
  assert.deepEqual(await f.learningAction('alice', { action: 'list', conversationId: 'original' }), { items: [
    { questionId: scope.questionId, answerId: scope.answerId, status: 'indexed' }
  ] });
  await f.learningAction('bob', { action: 'revoke', ...scope });
  assert.equal((await f.retrieveLearning('alice', query)).length, 1);
  assert.deepEqual(await f.learningAction('alice', { action: 'revoke', ...scope }), { status: 'revoked' });
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  assert.ok(!JSON.stringify([...f.blobs.values()]).includes('sundial'));
});

test('edited, moved, deleted and sealed sources are immediately withdrawn, including learned vocabulary', async t => {
  for (const [name, mutate] of [
    ['edited', f => { f.db.get('messages/original').m101.content = 'Edited answer requiring fresh consent before it can be learned.'; }],
    ['project', f => { f.db.get('conversations/alice/original').projectId = 'private-project'; }],
    ['deleted', f => f.db.delete('conversations/alice/original')],
    ['shared', f => { f.db.get('conversations/alice/original').learningVisibility = 'excluded'; }],
    ['sealed row', f => { f.db.get('messages/original').m101.privateTalio = true; }],
    ['other author', f => { f.db.get('messages/original').m100.author.uid = 'bob'; }]
  ]) await t.test(name, async () => {
    const f = fixture();
    await f.approve(); await f.run(); mutate(f);
    assert.deepEqual(await f.retrieveLearning('alice', query), []);
    assert.ok(!JSON.stringify([...f.blobs.values()]).includes('sundial'));
    const result = await f.learningAction('alice', { action: 'list', conversationId: 'original' });
    assert.equal(result.items[0].status, 'excluded');
  });
});

test('legacy sources require complete non-workplace history; strict ownership, adjacency and private destinations', async () => {
  const f = fixture();
  f.db.set('conversations/alice/original', { createdAt: 1 });
  await f.approve();
  f.db.get('messages/original').z = { privateTalio: true };
  await assert.rejects(f.approve(), { status: 422 });
  delete f.db.get('messages/original').z;
  f.db.get('messages/original').m100z = { role: 'user' };
  await assert.rejects(f.approve(), { status: 422 });
  delete f.db.get('messages/original').m100z;
  await f.run();
  for (const meta of [{}, { learningVisibility: 'private', projectId: 'p' }, { learningVisibility: 'private', privateTalio: true },
    { learningVisibility: 'private', ownerUid: 'bob' }, { learningVisibility: 'private', spaceId: 'public' }]) {
    f.db.set('conversations/alice/personal', meta);
    assert.deepEqual(await f.retrieveLearning('alice', query), []);
  }
  await assert.rejects(f.learningAction('alice', { ...scope, questionId: '../users', action: 'approve' }), { status: 400 });
  delete f.db.get('messages/original').m101.generatedBy;
  await assert.rejects(f.approve(), { status: 422 });
});

test('a concurrent revocation during nightly validation cannot resurrect the example', async () => {
  const f = fixture();
  await f.approve();
  const store = createLearningStore({ account: f.account, read: f.read, change: f.change, database: async (...args) => {
    if (args[0].startsWith('messages/')) await f.learningAction('alice', { action: 'revoke', ...scope });
    return f.dbRead(...args);
  } });
  assert.equal((await store.processAccount(f.account('alice'), day)).done, false);
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  assert.equal(f.blobs.get(f.account('alice')).model.documents, 0);
});

test('nightly source recheck prunes deleted examples even without a retrieval request', async () => {
  const f = fixture();
  await f.approve(); await f.run(); f.db.delete('messages/original');
  assert.equal((await f.processAccount(f.account('alice'), '2026-12-11')).processed, 1);
  const saved = f.blobs.get(f.account('alice'));
  assert.equal(saved.model.documents, 0);
  assert.ok(!JSON.stringify(saved).includes('sundial'));
});

test('large daily portfolios checkpoint and resume per owner without rerunning completed pairs', async () => {
  const f = fixture();
  const rows = f.db.get('messages/original');
  for (let i = 0; i < 15; i++) {
    const questionId = 'k' + String(i).padStart(2, '0') + 'a', answerId = questionId + 'b';
    rows[questionId] = { ...rows.m100 };
    rows[answerId] = { ...rows.m101 };
    await f.learningAction('alice', { action: 'approve', conversationId: 'original', questionId, answerId });
  }
  const first = await f.run();
  assert.ok(first.processed > 0 && first.processed < 15);
  assert.equal(first.done, false);
  const second = await f.run();
  assert.equal(second.done, true);
  assert.equal(first.processed + second.processed, 15);
  assert.deepEqual(await f.run(), { done: true, processed: 0 });
  const { items } = await f.learningAction('alice', { action: 'list', conversationId: 'original' });
  assert.equal(items.filter(pair => pair.status === 'indexed').length, 15);
});

test('source revocation or a changed destination while retrieving blocks the in-flight match', async () => {
  for (const mode of ['revoke', 'workplace']) {
    const f = fixture();
    await f.approve(); await f.run();
    const racing = createLearningStore({ account: f.account, read: f.read, change: f.change, database: async (...args) => {
      if (args[0] === 'messages/original') {
        if (mode === 'revoke') await f.learningAction('alice', { ...scope, action: 'revoke' });
        else f.db.get('conversations/alice/personal').learningVisibility = 'excluded';
      }
      return f.dbRead(...args);
    } });
    assert.deepEqual(await racing.retrieveLearning('alice', query), []);
  }
});
