import { nextOccurrence, parseLocalRunAt } from '../../services/scheduler/recurrence.js';
import { SERVER_SESSION_KEY, readRememberedUser } from './authSessionStore.js';

export async function scheduleRequest(uid, action, fields = {}, signal, dependencies = {}) {
  const getAuth = dependencies.getAuth || (async () => (await import('../config/firebase.js')).auth);
  const readUser = dependencies.readUser || readRememberedUser;
  const readToken = dependencies.readToken || (() => localStorage.getItem(SERVER_SESSION_KEY));
  const auth = await getAuth();
  await auth?.authStateReady();
  const checkOwner = () => {
    if (!uid || readUser()?.uid !== uid || (auth?.currentUser && auth.currentUser.uid !== uid)) {
      throw new Error('Your MIRA account changed. Reopen Activity to continue.');
    }
  };
  const requestSignal = AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
  let renewToken = false, retriedRead = false;
  for (;;) {
    requestSignal.throwIfAborted();
    checkOwner();
    const sessionToken = auth?.currentUser ? await auth.currentUser.getIdToken(renewToken) : readToken();
    checkOwner();
    if (!sessionToken) throw new Error('Sign in to manage scheduled prompts.');
    const response = await (dependencies.fetchImpl || fetch)('/api/schedules', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ ...fields, action, sessionToken }), signal: requestSignal,
    });
    const result = await response.json().catch(() => null);
    checkOwner();
    if (response.status === 401 && !renewToken && auth?.currentUser) {
      renewToken = true;
      continue;
    }
    if (action === 'list' && !retriedRead && [502, 503, 504].includes(response.status)) {
      retriedRead = true;
      await new Promise(resolve => setTimeout(resolve, 750));
      continue;
    }
    if (!response.ok || !result) throw new Error(result?.error || 'Scheduled prompts are temporarily unavailable.');
    return result;
  }
}

export function scheduleTiming({ frequency, dateTime, localTime, weekday, timeZone, cronExpression }, now = Date.now()) {
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw new Error('Enter a valid time zone, such as Asia/Kolkata.'); }
  if (frequency === 'once') {
    const runAt = parseLocalRunAt(dateTime, timeZone);
    if (!Number.isFinite(runAt) || runAt <= now) throw new Error('Choose a future date and time.');
    return { frequency, timeZone, runAt };
  }
  if (frequency === 'cron') {
    const timing = { frequency, timeZone, cronExpression: String(cronExpression || '').trim() };
    nextOccurrence(timing, now);
    return timing;
  }
  if (!['hourly', 'daily', 'weekly'].includes(frequency)) throw new Error('Choose a frequency.');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)) throw new Error('Choose a valid local time.');
  if (frequency === 'weekly' && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) throw new Error('Choose a day of the week.');
  return { frequency, timeZone, localTime, ...(frequency === 'weekly' ? { weekday } : {}) };
}

export function acknowledgedStorageKey(uid) {
  return 'mira-scheduled-seen-' + uid;
}

export function acknowledgedReplies(uid, storage) {
  if (!uid) return [];
  try {
    const saved = JSON.parse((storage || globalThis.localStorage).getItem(acknowledgedStorageKey(uid)) || '[]');
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string').slice(-128) : [];
  } catch { return []; }
}

// Store only run IDs after the server acknowledges them. This also prevents
// an older CDN/list response from reopening a dismissed popup in another tab.
export function rememberAcknowledgedReplies(uid, ids, storage) {
  if (!uid) return;
  try {
    const saved = [...new Set([...acknowledgedReplies(uid, storage), ...ids])].slice(-128);
    (storage || globalThis.localStorage).setItem(acknowledgedStorageKey(uid), JSON.stringify(saved));
  } catch { /* The server remains authoritative when device storage is unavailable. */ }
}
