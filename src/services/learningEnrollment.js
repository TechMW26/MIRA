import { authenticatedAccountRequest } from './authenticatedAccountRequest.js';
import { readRememberedUser } from './authSessionStore.js';

const prefix = 'mira-learning-enrollment-v1:';
const ownerPrefix = uid => prefix + encodeURIComponent(uid) + ':';

export function createLearningEnrollment({ currentUser, storage, enroll }) {
  const pending = new Map();
  const flushing = new Map();

  function remove(key) {
    pending.delete(key);
    try { storage()?.removeItem(key); } catch { /* In-memory queue still works. */ }
  }

  async function flush(uid) {
    if (!uid || currentUser() !== uid) return;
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
      if (currentUser() !== uid) return;
      try {
        const result = await enroll(uid, ids);
        if (!['enrolled', 'excluded'].includes(result?.status)) return;
        remove(key);
      } catch (error) {
        if ([400, 403, 404, 410, 422].includes(error?.status)) remove(key);
        else return;
      }
    }
  }

  function retry(uid) {
    if (flushing.has(uid)) return flushing.get(uid);
    const run = flush(uid).finally(() => flushing.delete(uid));
    flushing.set(uid, run);
    return run;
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
