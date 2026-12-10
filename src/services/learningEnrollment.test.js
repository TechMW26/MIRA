import test from 'node:test';
import assert from 'node:assert/strict';
import { createLearningEnrollment } from './learningEnrollment.js';

function fixture(initial) {
  const values = initial || new Map();
  const timers = [];
  const schedule = (callback, delay) => timers.push({ callback, delay });
  const storage = () => ({
    get length(){return values.size;}, key:i=>[...values.keys()][i],
    getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k),
  });
  let owner = 'alice';
  const currentUser = () => owner;
  const queue = enroll => createLearningEnrollment({ storage, currentUser, enroll, schedule });
  async function advance() {
    assert.ok(timers.length, 'expected a scheduled retry');
    const { callback, delay } = timers.shift();
    await callback();
    return delay;
  }
  return { values, queue, advance, timers, switchTo: value => { owner = value; } };
}

test('automatically enrolls saved message IDs and retries under the same owner after reload', async () => {
  const f=fixture();
  const offline = f.queue(() => { throw Error('offline'); });
  await offline.enqueue('alice','chat','question');
  assert.deepEqual([...f.values.values()].map(JSON.parse), [{conversationId:'chat',questionId:'question'}]);
  const calls=[];
  const restarted = f.queue(async (uid, ids) => { calls.push([uid,ids]); return {status:'enrolled'}; });
  f.switchTo('bob'); await restarted.retry('alice'); await restarted.retry('bob');
  assert.deepEqual(calls, []);
  f.switchTo('alice'); await restarted.retry('alice');
  assert.deepEqual(calls, [['alice',{conversationId:'chat',questionId:'question'}]]);
  assert.equal(f.values.size,0);
});

test('does not duplicate in-flight enrollments or retry disallowed sources', async () => {
  const f=fixture(); let calls=0;
  let resolve; const result=new Promise(done=>{resolve=done;});
  const q=f.queue(async ()=>{ calls++; return result; });
  const one=q.enqueue('alice','c','q');
  const two=q.retry('alice');
  resolve({status:'excluded'});
  await Promise.all([one,two]);
  await q.retry('alice');
  assert.equal(calls,1);assert.equal(f.values.size,0);
});

test('enrollments appended during a request are drained across batches without another event', async () => {
  const f = fixture(), calls = [];
  let startFirst, finishFirst;
  const started = new Promise(resolve => { startFirst = resolve; });
  const firstResult = new Promise(resolve => { finishFirst = resolve; });
  const q = f.queue(async (_, { questionId }) => {
    calls.push(questionId);
    if (calls.length === 1) { startFirst(); await firstResult; }
    return { status: 'enrolled' };
  });
  const first = q.enqueue('alice', 'chat', 'first');
  await started;
  const next = Array.from({ length: 11 }, (_, i) => 'question' + i);
  for (const id of next) q.enqueue('alice', 'chat', id);
  finishFirst(); await first;
  assert.deepEqual(calls, ['first']);
  assert.equal(f.timers.length, 1);
  assert.equal(await f.advance(), 0);
  assert.deepEqual(calls, ['first', ...next.slice(0, 8)]);
  assert.equal(await f.advance(), 0);
  assert.deepEqual(calls, ['first', ...next]);
  assert.equal(f.values.size, 0);
  assert.equal(f.timers.length, 0);
});

test('a 503 backs off to a bounded delay, then succeeds while the tab is idle', async () => {
  const f = fixture(), calls = [];
  let healthy = false;
  const q = f.queue(async (_, { questionId }) => {
    calls.push(questionId);
    if (!healthy) throw Object.assign(Error('temporarily unavailable'), { status: 503 });
    return { status: 'enrolled' };
  });
  await q.enqueue('alice', 'chat', 'first');
  await q.retry('alice');
  await q.enqueue('alice', 'chat', 'second');
  assert.deepEqual(calls, ['first']);
  for (const expected of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    assert.equal(f.timers.length, 1);
    assert.equal(await f.advance(), expected);
    assert.equal(f.values.size, 2);
  }
  healthy = true;
  assert.equal(await f.advance(), 60000);
  assert.deepEqual(calls.slice(-2), ['first', 'second']);
  assert.equal(f.values.size, 0);
  assert.equal(f.timers.length, 0);
});

test('a timer that fires after switching accounts retains the entry until its owner returns', async () => {
  const f = fixture(), calls = [];
  const q = f.queue(async uid => {
    calls.push(uid);
    if (calls.length === 1) throw Error('Offline');
    return { status: 'enrolled' };
  });
  await q.enqueue('alice', 'chat', 'question');
  f.switchTo('bob');
  await f.advance();
  assert.deepEqual(calls, ['alice']);
  assert.equal(f.values.size, 1);
  assert.equal(f.timers.length, 0);
  f.switchTo('alice'); await q.retry('alice');
  assert.deepEqual(calls, ['alice', 'alice']);
  assert.equal(f.values.size, 0);
});
