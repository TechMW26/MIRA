const { randomUUID } = require('node:crypto');

const SHORTCUT = 'Control+Alt+Space';

// The renderer sees the application name and a single-use ticket. The native
// process owns the window identity, which a model or webpage cannot supply.
function createWindowsShortcut({ globalShortcut, readForeground, openPanel, available, onInterrupt, now = Date.now }) {
  let owner;
  let selection;
  let generation = 0;

  function invalidate() { generation++; selection = undefined; }
  async function press() {
    if (!owner || !available(owner)) return;
    invalidate();
    const current = generation;
    if (onInterrupt()) {
      openPanel({ stopped: true });
      return;
    }
    let state;
    try { state = await readForeground(); } catch { /* The panel can still open. */ }
    if (generation !== current || !owner || !available(owner)) return;
    if (state?.success && state.pid > 0 && state.pid !== process.pid && state.windowId && state.app && !state.protected) {
      selection = { state, token: randomUUID(), expires: now() + 180000 };
    }
    if (selection) openPanel({ app: state.app, ticket: selection.token });
    else openPanel(state?.success && state.pid === process.pid ? null : { unavailable: true });
  }
  function detach(window) {
    if (!owner || window !== owner) return;
    invalidate();
    globalShortcut.unregister(SHORTCUT);
    owner = undefined;
  }
  return {
    invalidate, detach,
    attach(window) {
      if (owner === window) return true;
      if (owner) detach(owner);
      if (!globalShortcut.register(SHORTCUT, press)) return false;
      owner = window;
      return true;
    },
    claim(token, window) {
      if (!selection || window !== owner || !available(owner) || token !== selection.token || now() >= selection.expires) {
        throw new Error('Window selection expired. Switch to the app and press Ctrl+Alt+Space again.');
      }
      const target = selection.state;
      invalidate();
      return target;
    },
  };
}

function isSelectedWindow(target, current) {
  return current?.success && !current.protected && current.pid === target.pid &&
    current.windowId === target.windowId && current.app === target.app;
}

function leavesSelectedWindow(action) {
  if (action.type === 'batch') return action.actions.some(leavesSelectedWindow);
  return action.type === 'open_app' || (action.type === 'key' && ['app_switch', 'app_search'].includes(action.key));
}

module.exports = { createWindowsShortcut, isSelectedWindow, leavesSelectedWindow };
