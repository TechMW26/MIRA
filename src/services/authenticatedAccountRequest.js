import { SERVER_SESSION_KEY, readRememberedUser } from './authSessionStore.js';

async function accountSession(uid, dependencies) {
  const getAuth = dependencies.getAuth || (async () => (await import('../config/firebase.js')).auth);
  const readUser = dependencies.readUser || readRememberedUser;
  const readToken = dependencies.readToken || (() => localStorage.getItem(SERVER_SESSION_KEY));
  const auth = await getAuth();
  await auth?.authStateReady();
  function checkOwner() {
    if (!uid || readUser()?.uid !== uid || (auth?.currentUser && auth.currentUser.uid !== uid)) {
      throw new Error('Your MIRA account changed. Reopen this page to continue.');
    }
  }
  async function token(renew = false) {
    checkOwner();
    const sessionToken = auth?.currentUser ? await auth.currentUser.getIdToken(renew) : readToken();
    checkOwner();
    return sessionToken;
  }
  return { auth, checkOwner, token };
}

export async function currentAccountToken(uid, dependencies = {}) {
  if (!uid) return null;
  try {
    return await (await accountSession(uid, dependencies)).token() || null;
  } catch {
    return null;
  }
}

export async function authenticatedAccountRequest({ endpoint, uid, action, fields, signal, signInError, unavailableError, bearer = false, timeoutMs = 25_000 }, dependencies = {}) {
  const session = await accountSession(uid, dependencies);
  const requestSignal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let renewToken = false, retriedRead = false;
  for (;;) {
    requestSignal.throwIfAborted();
    const sessionToken = await session.token(renewToken);
    if (!sessionToken || (bearer && (sessionToken.length > 4096 || !/^[\w.-]+$/.test(sessionToken)))) throw new Error(signInError);
    const response = await (dependencies.fetchImpl || fetch)(endpoint, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + sessionToken } : {}) },
      body: JSON.stringify({ ...fields, action, ...(!bearer && { sessionToken }) }), signal: requestSignal,
    });
    const result = await response.json().catch(() => null);
    session.checkOwner();
    if (response.status === 401 && !renewToken && session.auth?.currentUser) {
      renewToken = true;
      continue;
    }
    if (action === 'list' && !retriedRead && [502, 503, 504].includes(response.status)) {
      retriedRead = true;
      await new Promise(resolve => setTimeout(resolve, 750));
      continue;
    }
    if (!response.ok || !result) throw Object.assign(new Error(result?.error || unavailableError), { status: response.status });
    return result;
  }
}
