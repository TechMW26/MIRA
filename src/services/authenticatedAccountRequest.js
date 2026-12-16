import { SERVER_SESSION_KEY, readRememberedUser } from './authSessionStore.js';
import { accountChangedError, restoreStoredSession } from './authSessionPolicy.js';
import { MAX_SESSION_TOKEN_CHARS, isLegacyServerSessionToken } from './authTransport.js';

const defaultAuth = async () => (await import('../config/firebase.js')).auth;

async function readyAuth(dependencies) {
  const auth = await (dependencies.getAuth || defaultAuth)();
  await auth?.authStateReady();
  return auth;
}

export async function resolveAccountUid(dependencies = {}) {
  const readUser = dependencies.readUser || (() => readRememberedUser(dependencies.storage));
  const before = readUser()?.uid;
  const auth = await readyAuth(dependencies);
  const remembered = readUser()?.uid;
  const firebaseUid = auth?.currentUser?.uid;
  if ((before && before !== remembered) || (firebaseUid && remembered && firebaseUid !== remembered)) {
    throw accountChangedError();
  }
  return firebaseUid || remembered || null;
}

async function accountSession(uid, dependencies) {
  const readUser = dependencies.readUser || (() => readRememberedUser(dependencies.storage));
  const readToken = dependencies.readToken || (() => (dependencies.storage || localStorage).getItem(SERVER_SESSION_KEY));
  const auth = await readyAuth(dependencies);
  const startedWithFirebase = Boolean(auth?.currentUser);
  function checkOwner() {
    const remembered = readUser()?.uid;
    const firebaseUid = auth?.currentUser?.uid;
    if ((firebaseUid && firebaseUid !== uid) || (remembered && remembered !== uid)
      || !(firebaseUid || remembered) || (startedWithFirebase && !firebaseUid)) {
      throw accountChangedError();
    }
  }
  async function token(renew = false) {
    checkOwner();
    let sessionToken;
    if (auth?.currentUser) {
      sessionToken = await auth.currentUser.getIdToken(renew);
    } else {
      sessionToken = readToken();
      if (isLegacyServerSessionToken(sessionToken)) {
        await restoreStoredSession(sessionToken, { ...dependencies, readToken, readUser });
        sessionToken = readToken();
      }
    }
    checkOwner();
    return sessionToken;
  }
  return { auth, checkOwner, token };
}

export async function currentAccountToken(uid, dependencies = {}) {
  if (!uid) return null;
  try {
    const token = await (await accountSession(uid, dependencies)).token();
    return token && token.length <= MAX_SESSION_TOKEN_CHARS ? token : null;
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
    session.checkOwner();
    requestSignal.throwIfAborted();
    if (!sessionToken || sessionToken.length > MAX_SESSION_TOKEN_CHARS || (bearer && !/^[\w.-]+$/.test(sessionToken))) {
      throw Object.assign(new Error(signInError), { status: 401 });
    }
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
