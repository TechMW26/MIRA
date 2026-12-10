import { randomUUID } from 'node:crypto';
import { list } from '@vercel/blob';
import { changeRecord, readRecord } from '../scheduler/store.js';
import { ACCOUNT_PREFIX, processAccount } from './store.js';
import { discoverAccount } from './discovery.js';

const CONTROL = 'learning/v1/daily-progress';
const LEASE_MS = 4 * 60_000;
const PAGE_SIZE = 4;

async function accountPage(cursor) {
  const page = await list({ prefix: ACCOUNT_PREFIX, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) });
  return { paths: page.blobs.map(blob => blob.pathname), next: page.hasMore ? page.cursor : null };
}

export async function learnFromAccount(path, day, discover = discoverAccount, fit = processAccount) {
  let discovered, discoveryError;
  try { discovered = await discover(path, day); }
  catch (error) { discoveryError = error; }
  // A temporarily unreadable question must not block validation of this
  // owner's other examples. Both operations verify the account independently.
  const result = await fit(path, day);
  if (discoveryError) throw discoveryError;
  return { ...result, done: discovered.done && result.done };
}

// The timer polls so larger installations and interrupted daily runs can resume.
// Per-owner checkpoints make duplicate invocations and retried pages idempotent.
export async function runDailyLearning({ change = changeRecord, read = readRecord, listPage = accountPage,
  process = learnFromAccount, now = Date.now } = {}) {
  const today = new Date(now()).toISOString().slice(0, 10);
  const saved = (await read(CONTROL)).value;
  if (saved?.completedDay >= today) return { status: 'complete', processed: 0, errors: 0 };
  const lease = randomUUID();
  const state = await change(CONTROL, previous => {
    if (previous?.completedDay >= today) return { reply: { status: 'complete' } };
    if (previous?.leaseUntil > now()) return { reply: { status: 'busy' } };
    const sameDay = previous?.day === today;
    // Keep advancing through a large account list at midnight. A fresh pass
    // also visits its prefix so accounts on either side receive today's work.
    const cursor = previous?.cursor || null;
    const value = { ...previous, day: today, cursor,
      anotherPass: sameDay ? previous.anotherPass : Boolean(cursor), lease, leaseUntil: now() + LEASE_MS };
    return { value, reply: value };
  });
  if (!state.lease) return { ...state, processed: 0, errors: 0 };
  let processed = 0;
  let errors = 0;
  const started = now();
  try {
    let cursor = state.cursor || null;
    let anotherPass = Boolean(state.anotherPass);
    let complete = false;
    for (let pages = 0; pages < 8 && now() - started < 70_000; pages++) {
      const page = await listPage(cursor);
      // Account updates never share user data, models, or returned examples.
      const outcomes = await Promise.allSettled(page.paths.map(path => process(path, state.day)));
      for (const result of outcomes) {
        if (result.status === 'rejected') { errors++; anotherPass = true; }
        else {
          processed += result.value.processed;
          if (!result.value.done) anotherPass = true;
        }
      }
      cursor = page.next || null;
      complete = !cursor && !anotherPass;
      // On the next invocation, revisit partial/failed accounts after every
      // other owner had an opportunity to run.
      if (!cursor) { anotherPass = false; break; }
    }
    const status = await change(CONTROL, previous => {
      if (previous?.lease !== lease) return { reply: 'superseded' };
      const value = { ...previous, cursor, anotherPass, lease: null, leaseUntil: 0 };
      if (complete) Object.assign(value, { day: null, completedDay: state.day });
      return { value, reply: complete ? 'complete' : 'pending' };
    });
    return { status, processed, errors };
  } catch (error) {
    await change(CONTROL, previous => previous?.lease === lease
      ? { value: { ...previous, lease: null, leaseUntil: 0 } } : {});
    throw error;
  }
}
