import test from 'node:test';
import assert from 'node:assert/strict';
import { createLearningEnrollment } from './learningEnrollment.js';

function fixture(initial) {
  const values = initial || new Map();
  const storage = () => ({
    get length(){return values.size;}, key:i=>[...values.keys()][i],
    getItem:k=>values.get(k), setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k),
  });
  let owner = 'alice';
  const currentUser = () => owner;
  const queue = enroll => createLearningEnrollment({ storage, currentUser, enroll });
  return { values, queue, switchTo: value => { owner = value; } };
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
