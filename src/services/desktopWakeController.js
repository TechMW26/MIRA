import { startWakeRecognition } from './desktopWakeWord.js';

// Only the signed-in primary chat attaches this controller. Panels and Settings
// subscribe to its status and the companion never acquires a wake microphone.
export function createWakeController(listen = startWakeRecognition) {
  const listeners = new Set();
  let session = null;
  let recognition = null;
  let suspended = false;
  const holds = new Set();
  const paused = () => suspended || holds.size > 0;
  let snapshot = { owner: '', enabled: false, status: 'off', error: '' };
  function publish(values) {
    snapshot = { ...snapshot, ...values };
    listeners.forEach(listener => listener());
  }
  function stop() {
    recognition?.abort();
    recognition = null;
  }
  async function start() {
    if (!session || !snapshot.enabled || paused() || recognition) return;
    const current = new AbortController();
    recognition = current;
    publish({ status: 'loading', error: '' });
    const fail = () => {
      if (recognition !== current) return;
      stop();
      publish({ status: 'error', error: 'Wake listening stopped. Check microphone access and try again.' });
    };
    try {
      await listen({ signal: current.signal, onError: fail, onWake() {
        if (recognition !== current || paused()) return;
        suspend(true);
        session?.onWake();
      } });
      if (recognition === current) publish({ status: 'listening' });
    } catch { fail(); }
  }
  function suspend(value) {
    suspended = Boolean(value);
    if (paused()) {
      stop();
      if (snapshot.enabled) publish({ status: 'paused', error: '' });
    } else if (snapshot.enabled && snapshot.status !== 'error') void start();
  }
  function enable(value) {
    if (!session) return;
    try { localStorage.setItem(session.key, String(value)); } catch { /* Session-only consent. */ }
    stop();
    publish({ enabled: Boolean(value), status: value && paused() ? 'paused' : 'off', error: '' });
    if (value) void start();
  }
  function attach(owner, onWake, initiallySuspended) {
    stop();
    suspended = Boolean(initiallySuspended);
    const binding = { key: `mira_wake_enabled:${owner}`, onWake };
    session = binding;
    let enabled = false;
    try { enabled = localStorage.getItem(binding.key) === 'true'; } catch { /* Off by default. */ }
    publish({ owner, enabled, status: enabled && paused() ? 'paused' : 'off', error: '' });
    if (enabled) void start();
    return () => {
      if (session !== binding) return;
      stop(); session = null;
      publish({ owner: '', enabled: false, status: 'off', error: '' });
    };
  }
  function holdMicrophone() {
    const hold = Symbol();
    holds.add(hold);
    suspend(suspended);
    return () => { if (holds.delete(hold)) suspend(suspended); };
  }
  return { attach, suspend, enable, start, holdMicrophone, getSnapshot: () => snapshot, subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  } };
}

export const desktopWake = createWakeController();
