import { authenticatedAccountRequest } from './authenticatedAccountRequest.js';
import { readRememberedUser } from './authSessionStore.js';

const prefix = 'mira-learning-enrollment-v1:';
const ownerPrefix = uid => prefix + encodeURIComponent(uid) + ':';
const initialRetryMs = 1_000;
const maxRetryMs = 60_000;

export function createLearningEnrollment({ currentUser, storage, enroll, schedule = setTimeout }) {
  const pending = new Map();
  // One active batch or scheduled retry per owner. Reopening the chat and
  // sending other questions during an outage share this backoff.
  const workers = new Map();

  function remove(key) {
    pending.delete(key);
    try { storage()?.removeItem(key); } catch { /* In-memory queue still works. */ }
  }

  async function flush(uid) {
    if (currentUser() !== uid) return false;
    const ownPrefix = ownerPrefix(uid);
    try {
      const local = storage();
      for (let i = 0; i < (local?.length || 0); i++) {
        const key = local.key(i);
        if (!key?.startsWith(ownPrefix) || pending.has(key)) continue;
        try {
          const ids = JSON.parse(local.getItem(key));
          if (ids?.conversationId && ids?.questionId) pending.set(key, ids);
        } catch { /* Ignore an unreadable local entry. */ }
      }
    } catch { /* Browser storage can be unavailable. */ }

    const batch = [...pending].filter(([key]) => key.startsWith(ownPrefix)).slice(0, 8);
    for (const [key, ids] of batch) {
      if (currentUser() !== uid) return false;
      try {
        const result = await enroll(uid, ids);
        if (!['enrolled', 'excluded'].includes(result?.status)) return false;
        remove(key);
      } catch (error) {
        if ([400, 403, 404, 410, 422].includes(error?.status)) remove(key);
        else return false;
      }
    }
    return true;
  }

  function runBatch(uid, worker) {
    worker.run = Promise.resolve().then(() => flush(uid)).then(finished => {
      // enqueue may have appended an item after flush took its snapshot.
      const ownPrefix = ownerPrefix(uid);
      if (currentUser() !== uid || ![...pending.keys()].some(key => key.startsWith(ownPrefix))) {
        workers.delete(uid);
        return;
      }
      const delay = finished ? 0 : worker.retryMs;
      worker.retryMs = finished ? initialRetryMs : Math.min(delay * 2, maxRetryMs);
      schedule(() => runBatch(uid, worker), delay);
    });
    return worker.run;
  }

  function retry(uid) {
    if (!uid || currentUser() !== uid) return;
    const active = workers.get(uid);
    if (active) return active.run;
    const worker = { retryMs: initialRetryMs, run: null };
    workers.set(uid, worker);
    return runBatch(uid, worker);
  }
  return {
    retry,
    enqueue(uid, conversationId, questionId) {
      if (!uid || !conversationId || !questionId || currentUser() !== uid) return;
      const key = ownerPrefix(uid) + encodeURIComponent(conversationId) + ':' + encodeURIComponent(questionId);
      const ids = { conversationId, questionId };
      pending.set(key, ids);
      try { storage()?.setItem(key, JSON.stringify(ids)); } catch { /* Retry from memory. */ }
      return retry(uid);
    },
  };
}

export const learningEnrollment = createLearningEnrollment({
  currentUser: () => readRememberedUser()?.uid,
  storage: () => globalThis.localStorage,
  enroll: (uid, fields) => authenticatedAccountRequest({
    uid, fields, action: 'enroll', endpoint: '/api/learning',
    signInError: 'Sign in to sync learning.', unavailableError: 'Learning is temporarily unavailable.',
  }),
});
