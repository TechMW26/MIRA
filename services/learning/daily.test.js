import test from 'node:test';
import assert from 'node:assert/strict';
import { learnFromAccount, runDailyLearning } from './daily.js';
import { handleDailyLearning } from '../../api/run-learning.js';

function fixture() {
  let record;
  const state = {
    now: () => Date.UTC(2026, 11, 10, 3),
    read: async () => ({ value: structuredClone(record) }),
    change: async (_path, updater) => {
      const result = updater(structuredClone(record));
      if (result?.value) record = structuredClone(result.value);
      return result?.reply;
    },
    listPage: async cursor => cursor ? { paths: ['b'], next: null } : { paths: ['a'], next: 'page2' },
    process: async () => ({ done: true, processed: 1 })
  };
  return state;
}

test('daily checkpoint visits all owners despite temporary failure; retries and day rollover are idempotent', async () => {
  const env = fixture();
  let failure = true;
  const seen = [];
  env.process = async (path, day) => {
    seen.push([path, day]);
    if (path === 'a' && failure) throw new Error('temporarily unavailable');
    return { done: true, processed: 1 };
  };
  assert.deepEqual(await runDailyLearning(env), { status: 'pending', processed: 1, errors: 1 });
  assert.deepEqual(seen.map(([path]) => path), ['a', 'b']);
  failure = false;
  assert.deepEqual(await runDailyLearning(env), { status: 'complete', processed: 2, errors: 0 });
  assert.deepEqual(await runDailyLearning(env), { status: 'complete', processed: 0, errors: 0 });
  env.now = () => Date.UTC(2026, 11, 11);
  await runDailyLearning(env);
  assert.deepEqual(seen.at(-1), ['b', '2026-12-11']);
});

test('overlapping cron calls use one lease and interrupted listings can resume', async () => {
  const env = fixture();
  let start, release;
  const running = new Promise(done => { start = done; });
  env.listPage = async () => { start(); await new Promise(done => { release = done; }); throw new Error('offline'); };
  const first = runDailyLearning(env);
  await running;
  assert.equal((await runDailyLearning(env)).status, 'busy');
  release();
  await assert.rejects(first, /offline/);
  env.listPage = async () => ({ paths: [], next: null });
  assert.equal((await runDailyLearning(env)).status, 'complete');
});

test('cron rejects unknown callers and sanitized transient failures stay retryable', async () => {
  const old = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'isolated-synthetic-cron';
  try {
    const url = 'https://example.test/api/run-learning';
    assert.equal((await handleDailyLearning(new Request(url), () => assert.fail())).status, 401);
    const authorized = new Request(url, { headers: { Authorization: 'Bearer isolated-synthetic-cron' } });
    const error = await handleDailyLearning(authorized, async () => { throw new Error('private-source-material'); });
    assert.equal(error.status, 503);
    assert.doesNotMatch(await error.text(), /private-source-material/);
  } finally {
    if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old;
  }
});


test('newly discovered samples are fit in the same daily pass and unfinished discovery schedules a retry', async () => {
  const calls = [];
  const result = await learnFromAccount('path','2026-12-11',
    async (...args) => { calls.push(['discover', ...args]); return { done:false }; },
    async (...args) => { calls.push(['fit', ...args]); return { done:true, processed:3 }; });
  assert.deepEqual(calls, [['discover','path','2026-12-11'],['fit','path','2026-12-11']]);
  assert.deepEqual(result, { done:false, processed:3 });
});

test('unresolved work from yesterday does not pin every other account to yesterday', async () => {
  const f = fixture();
  const dates = new Set();
  f.process = async (path, day) => { dates.add(day); return { done:path !== 'a', processed:0 }; };
  assert.equal((await runDailyLearning(f)).status, 'pending');
  f.now = () => Date.UTC(2026,11,11);
  assert.equal((await runDailyLearning(f)).status, 'pending');
  assert.deepEqual([...dates], ['2026-12-10','2026-12-11']);
});


test('an unavailable discovery source leaves already enrolled examples eligible for the daily review', async () => {
  let fitted = false;
  await assert.rejects(learnFromAccount('path', '2026-12-11',
    async () => { throw new Error('Source unavailable'); },
    async () => { fitted = true; return {done:true, processed:1}; }), /Source unavailable/);
  assert.ok(fitted);
});
