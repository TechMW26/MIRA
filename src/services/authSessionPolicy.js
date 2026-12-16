import { SERVER_SESSION_KEY, readRememberedUser, discardServerToken, saveServerSession } from './authSessionStore.js';
import { isValidServerSessionToken, serverAuth } from './authTransport.js';

export function isPermanentSessionError(error) {
  return error?.status === 401 || error?.status === 403;
}

export async function restoreSessionWithRetry(operation, {
  attempts = 3,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      if (isPermanentSessionError(error) || !error?.retryable || attempt === attempts) throw error;
      await wait(250 * attempt);
    }
  }
  throw lastError;
}

const pendingRestores = new Map();

export function accountChangedError() {
  return Object.assign(new Error('Your MIRA account changed. Reopen this page to continue.'), {
    code: 'auth/account-changed', status: 403,
  });
}

// AuthProvider and protected requests can both encounter the same old token.
// Share the exchange, then update storage only if the original login still owns it.
export function restoreStoredSession(token, dependencies = {}) {
  if (pendingRestores.has(token)) return pendingRestores.get(token);
  const { storage } = dependencies;
  const readUser = dependencies.readUser || (() => readRememberedUser(storage));
  const readToken = dependencies.readToken || (() => (storage || localStorage).getItem(SERVER_SESSION_KEY));
  const owner = readUser()?.uid;
  const isCurrent = () => readToken() === token && readUser()?.uid === owner;
  const restore = restoreSessionWithRetry(() => serverAuth('session', {}, token, dependencies.fetchImpl))
    .then(result => {
      if (!isCurrent()) return;
      if (owner && result.user?.uid !== owner) throw accountChangedError();
      if (!result.user?.uid || !isValidServerSessionToken(result.token)) {
        throw new Error('MIRA could not renew your session. Please try again.');
      }
      saveServerSession(result, storage);
    })
    .catch(error => {
      if (!isCurrent()) return;
      if (isPermanentSessionError(error) && error.code !== 'auth/account-changed') {
        discardServerToken(storage);
      }
      throw error;
    })
    .finally(() => pendingRestores.delete(token));
  pendingRestores.set(token, restore);
  return restore;
}
