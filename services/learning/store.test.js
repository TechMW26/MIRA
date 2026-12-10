import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningStore } from './store.js';

const question = 'How does a sundial tell the time?';
const answer = 'A sundial uses the shadow cast by a gnomon to indicate the hour on its calibrated dial.';
const scope = { conversationId: 'original', questionId: 'm100', answerId: 'm101' };
const query = { conversationId: 'personal', query: question };
const day = '2026-12-10';

function fixture({ review = async () => true } = {}) {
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
    if (!row || !params?.orderBy) return structuredClone(row) ?? null;
    const keys = Object.keys(row).sort().filter(key => (!params.startAt || key >= params.startAt) && (!params.endAt || key <= params.endAt));
    return Object.fromEntries(keys.slice(0, params.limitToFirst).map(key => [key, structuredClone(row[key])]));
  };
  db.set('conversations/alice/original', { learningVisibility: 'private' });
  db.set('conversations/alice/personal', { learningVisibility: 'private' });
  db.set('messages/original', {
    m100: { role: 'user', author: { uid: 'alice' }, content: question, timestamp: 101 },
    m101: { role: 'assistant', generatedBy: { uid: 'alice' }, content: answer, timestamp: 102 }
  });
  const store = createLearningStore({ account, read, change, database: dbRead, review });
  return { blobs, db, calls, account, read, change, dbRead, ...store,
    approve: () => store.learningAction('alice', { ...scope, action: 'approve' }),
    observe: () => store.learningAction('alice', { ...scope, action: 'observe' }),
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

test('new personal exchanges enroll automatically, with per-source checks before daily review and indexing', async () => {
  const reviews = [];
  const f = fixture({ review: async example => { reviews.push(example); return true; } });
  const rows = f.db.get('messages/original');
  // Existing withdrawals in the first release left no receipt. Old text is
  // never automatically enrolled, even when a client asks for it by ID.
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  assert.equal(f.blobs.size, 0);
  rows.m100.automaticLearning = true;
  rows.m101.isStreaming = true;
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  delete rows.m101.isStreaming;
  rows.m100.author.uid = 'bob';
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  rows.m100.author.uid = 'alice';
  f.db.get('conversations/alice/original').projectId = 'project';
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  delete f.db.get('conversations/alice/original').projectId;
  assert.equal(f.blobs.size, 0);
  assert.deepEqual(await f.observe(), { status: 'pending' });
  const saved = structuredClone(f.blobs.get(f.account('alice')));
  assert.ok(!JSON.stringify(saved).includes(question));
  assert.deepEqual(await f.observe(), { status: 'pending' });
  assert.deepEqual(f.blobs.get(f.account('alice')), saved);
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  assert.deepEqual(await f.run(), { done: true, processed: 1 });
  assert.deepEqual(await f.observe(), { status: 'indexed' });
  assert.deepEqual(await f.retrieveLearning('alice', query), [{ question, answer }]);
  await f.processAccount(f.account('alice'), '2026-12-11');
  assert.deepEqual(reviews, [{ question, answer }]);
});

test('automatic learning cannot revive a withdrawn, rejected or edited exchange; a deliberate restore requires an eligible source', async () => {
  const f = fixture({ review: async () => false });
  f.db.get('messages/original').m100.automaticLearning = true;
  await f.learningAction('alice', { ...scope, action: 'revoke' });
  assert.deepEqual(await f.observe(), { status: 'revoked' });
  assert.equal((await f.run()).processed, 0);
  const listed = await f.learningAction('alice', { action: 'list', conversationId: scope.conversationId });
  assert.equal(listed.items[0].status, 'revoked');
  await f.approve();
  await f.run();
  f.db.get('messages/original').m101.content = 'A changed response that must be checked before it can be learned.';
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  f.db.get('messages/original').m101.content = answer;
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  assert.deepEqual(await f.retrieveLearning('alice', query), []);

  const rejected = fixture({ review: async () => false });
  rejected.db.get('messages/original').m100.automaticLearning = true;
  await rejected.observe();
  assert.deepEqual(await rejected.run(), { done: true, processed: 1 });
  assert.deepEqual(await rejected.observe(), { status: 'excluded' });
  assert.deepEqual(await rejected.retrieveLearning('alice', query), []);
  assert.ok(!JSON.stringify(rejected.blobs.get(rejected.account('alice'))).includes(answer));
});

test('the account preference blocks automatic enrollment, source reads, review and retrieval', async () => {
  const f = fixture({ review: async () => assert.fail('disabled accounts must not send a sample for review') });
  f.db.get('messages/original').m100.automaticLearning = true;
  const prefPath = 'users/alice/preferences/adaptiveLearning';
  f.db.set(prefPath, false);
  assert.deepEqual(await f.observe(), { status: 'excluded' });
  assert.deepEqual(f.calls.map(([path]) => path), [prefPath]);
  assert.equal(f.blobs.size, 0);
  f.db.set(prefPath, true);
  await f.observe();
  f.db.set(prefPath, false);
  f.calls.length = 0;
  assert.deepEqual(await f.run(), { done: true, processed: 0 });
  assert.deepEqual(f.calls.map(([path]) => path), [prefPath]);
  await f.learningAction('alice', { ...scope, action: 'revoke' });
  const other = fixture();
  await other.approve(); await other.run();
  other.db.set(prefPath, false);
  other.calls.length = 0;
  assert.deepEqual(await other.retrieveLearning('alice', query), []);
  assert.deepEqual(other.calls.map(([path]) => path), [prefPath]);
});

test('failed automatic reviews cannot starve other pairs or stay on the same day indefinitely', async () => {
  let unavailable = true;
  let reviews = 0;
  const f = fixture({ review: async pair => {
    reviews++;
    if (unavailable && pair.question === question) throw Error('temporary reviewer outage');
    return true;
  } });
  const rows = f.db.get('messages/original');
  rows.m100.automaticLearning = true;
  await f.observe();
  rows.m200 = { ...rows.m100, content: 'Why are sundial hour lines marked on the dial?' };
  rows.m201 = { ...rows.m101 };
  await f.learningAction('alice', { action: 'observe', conversationId: 'original', questionId: 'm200', answerId: 'm201' });
  assert.deepEqual(await f.run(), { done: false, processed: 1 });
  assert.deepEqual(await f.run(), { done: true, processed: 0 });
  assert.equal(reviews, 3);
  const rowsAfter = Object.values(f.blobs.get(f.account('alice')).pairs);
  assert.equal(rowsAfter.find(row => row.questionId === 'm100').status, 'pending');
  assert.equal(rowsAfter.find(row => row.questionId === 'm200').status, 'indexed');
  unavailable = false;
  await f.processAccount(f.account('alice'), '2026-12-11');
  assert.equal(reviews, 4);
  assert.equal(Object.values(f.blobs.get(f.account('alice')).pairs).filter(row => row.status === 'indexed').length, 2);
});

test('a newly observed pair fits even if another exchange was processed earlier that day', async () => {
  const f = fixture();
  await f.approve(); await f.run();
  const rows = f.db.get('messages/original');
  rows.m300 = { ...rows.m100, automaticLearning: true };
  rows.m301 = { ...rows.m101 };
  await f.learningAction('alice', { action: 'observe', conversationId: 'original', questionId: 'm300', answerId: 'm301' });
  assert.deepEqual(await f.run(), { done: true, processed: 1 });
  assert.deepEqual(await f.run(), { done: true, processed: 0 });
  assert.ok(Object.values(f.blobs.get(f.account('alice')).pairs).every(row => row.status === 'indexed'));
});

test('restoring a marked exchange queues the same model review as automatic discovery', async () => {
  let reviews = 0;
  const f = fixture({ review: async () => { reviews++; return false; } });
  f.db.get('messages/original').m100.automaticLearning = true;
  await f.learningAction('alice', { ...scope, action: 'revoke' });
  assert.deepEqual(await f.approve(), { status: 'pending' });
  assert.equal((await f.run()).done, true);
  assert.equal(reviews, 1);
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  assert.deepEqual(await f.observe(), { status: 'excluded' });
});

test('an immediate owner correction excludes an automatically observed example without sending the follow-up to review', async () => {
  let reviews = 0;
  const f = fixture({ review: async example => {
    reviews++;
    assert.deepEqual(example, { question, answer });
    return true;
  } });
  const rows = f.db.get('messages/original');
  rows.m100.automaticLearning = true;
  await f.observe();
  rows.m102 = { role: 'user', author: { uid: 'alice' }, content: "No, that's incorrect. A correction to your answer follows." };
  assert.deepEqual(await f.run(), { done: true, processed: 1 });
  assert.equal(reviews, 0);
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
  rows.m102.content = 'Can you explain the role of the gnomon?';
  await f.approve();
  await f.run();
  assert.equal(reviews, 1);
  rows.m102.content = "That's not accurate.";
  assert.deepEqual(await f.retrieveLearning('alice', query), []);
});

test('first-time withdrawals require actual owned adjacent messages and cannot fill storage with fabricated IDs', async () => {
  const f = fixture();
  for (const uid of ['alice', 'bob']) {
    await f.learningAction(uid, { ...scope, questionId: 'invented1', answerId: 'invented2', action: 'revoke' });
    assert.deepEqual(f.blobs.get(f.account(uid))?.pairs || {}, {});
  }
  const last = f.calls.findLastIndex(([path]) => path === 'conversations/bob/original');
  assert.ok(last >= 0);
  assert.ok(!f.calls.slice(last).some(([path]) => path === 'messages/original'));
  await f.approve(); await f.run();
  f.db.delete('conversations/alice/original');
  f.calls.length = 0;
  await f.learningAction('alice', { ...scope, action: 'revoke' });
  assert.deepEqual(f.calls, []);
  const record = f.blobs.get(f.account('alice'));
  assert.equal(Object.values(record.pairs)[0].status, 'revoked');
  assert.ok(!JSON.stringify(record).includes(answer));
});

test('a withdrawal also removes a concurrently visible receipt after the original chat has disappeared', async () => {
  const f = fixture();
  await f.approve(); await f.run();
  f.db.delete('conversations/alice/original');
  const racing = createLearningStore({ account: f.account, database: f.dbRead, change: f.change,
    read: async () => ({ value: null }) });
  await racing.learningAction('alice', { ...scope, action: 'revoke' });
  const saved = f.blobs.get(f.account('alice'));
  assert.equal(Object.values(saved.pairs)[0].status, 'revoked');
  assert.equal(saved.model.documents, 0);
  assert.ok(!JSON.stringify(saved).includes(answer));
});
