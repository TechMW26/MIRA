'use strict';
const { isSelectedWindow, leavesSelectedWindow } = require('./windowsTarget.cjs');
const { restoreWindowsTarget } = require('./restoreWindowsTarget.cjs');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { validateComputerAction, allowsNewTab, BROWSER_APP, channelContext, nativeAppRoute } = require('./native/actionPlan.cjs');
const { createControlTransport, nativeEnvironment } = require('./native/controlTransport.cjs');
const { getPortableHelper } = require('./native/portableControl.cjs');
const exec = promisify(execFile);
const PROTECTED = /terminal|iterm|powershell|command prompt|^(?:cmd|conhost|wt|pwsh|regedit|mmc|mintty|xterm|uxterm|konsole|alacritty|kitty|wezterm(?:-gui)?|foot|warp|systemsettings)(?:\.exe)?$|keychain|password|bitwarden|keepass|lastpass|system settings/i;

function sameWindow(a, b) {
  if (!a?.success || !b?.success || !a.pid || a.pid !== b.pid || a.windowId !== b.windowId) return false;
  if (!a.frame || !b.frame) return a.frame == null && b.frame == null;
  return ['x', 'y', 'width', 'height'].every(k => Number.isFinite(a.frame[k]) && Number.isFinite(b.frame[k]) && Math.abs(a.frame[k] - b.frame[k]) < 2);
}

function expectedWindow({ pid, windowId, frame }) {
  return { pid, windowId, frame };
}

function observedDisplay(screen, platform, state) {
  const center = state.physicalCenter || state.center;
  const point = platform === 'win32' && state.physicalCenter ? screen.screenToDipPoint(center) : center;
  const display = screen.getDisplayNearestPoint(point || screen.getCursorScreenPoint());
  // UI Automation bounds, the desktop screenshot and SendInput share the monitor's
  // physical pixels. Only Electron's display selection takes DIP coordinates.
  const bounds = platform === 'win32' ? screen.dipToScreenRect(null, display.bounds) : display.bounds;
  return { id: display.id, bounds, rotation: display.rotation };
}

function sameDisplay(a, b) {
  return a.id === b.id && a.rotation === b.rotation &&
    ['x', 'y', 'width', 'height'].every(key => a.bounds[key] === b.bounds[key]);
}

function nativeTargets(ui, state, bounds, windows) {
  if (ui?.pid !== state.pid || !Array.isArray(ui.elements) || (windows && (!ui.success || ui.windowId !== state.windowId))) return [];
  const targets = [];
  for (const e of ui.elements.slice(0, 60)) {
    const f = e?.frame;
    if (!f || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(f[key])) || f.width <= 0 || f.height <= 0) continue;
    const x = (f.x + f.width / 2 - bounds.x) / Math.max(1, bounds.width - (windows ? 1 : 0));
    const y = (f.y + f.height / 2 - bounds.y) / Math.max(1, bounds.height - (windows ? 1 : 0));
    if (x < 0 || y < 0 || x > 1 || y > 1) continue;
    const target = { role: String(e.role || '').slice(0, 50), label: String(e.label || '').slice(0, 120), x, y };
    if (windows && typeof e.runtimeId === 'string' && e.runtimeId.length > 0 && e.runtimeId.length <= 256) {
      target.targetId = 't' + (targets.length + 1);
      target.runtimeId = e.runtimeId;
    }
    targets.push(target);
  }
  return targets;
}

function uncertainInputKey(seen, input) {
  const risky = ['click', 'drag', 'type'].includes(input.type) ||
    (input.type === 'key' && ['enter', 'space', 'backspace', 'paste', 'save', 'close_tab', 'undo', 'redo'].includes(input.key));
  if (!risky) return null;
  return createHash('sha256').update(JSON.stringify([seen.state.pid, seen.state.windowId, seen.screenHash, input])).digest('base64url');
}

function createComputerControl({ app, desktopCapturer, screen, dialog, systemPreferences, requestSystemPermission, globalShortcut, windowsShortcut, restoreTarget = restoreWindowsTarget, onSessionChange, onEmergencyStop, runControl, platform = process.platform, now = Date.now }) {
  let session = null;
  let running = false;
  let timer;
  let consent = false;
  let consentWrites = Promise.resolve();
  let generation = 0;
  let shortcutRegistered = false;
  const shortcut = platform === 'darwin' ? 'CommandOrControl+Shift+Escape' : 'Control+Alt+Shift+Escape';
  const consentFile = path.join(app.getPath('userData'), 'computer-control-consent.json');
  const helper = platform === 'darwin' ? path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'desktop/native/bin', `mira-control-${process.arch}`)
    : getPortableHelper(app, platform);
  const saveConsent = allowed => {
    const write = consentWrites.then(() => fs.writeFile(consentFile, JSON.stringify({ allowed }), { mode: 0o600 }));
    consentWrites = write.catch(() => {});
    return write;
  };
  const cancel = () => {
    generation++;
    session?.transport?.stop();
    if (session) onSessionChange?.(false);
    session = null;
    clearTimeout(timer);
    if (shortcutRegistered) globalShortcut.unregister(shortcut);
    shortcutRegistered = false;
    return { success: true };
  };
  const hasPermissions = (needsScreen) => platform !== 'darwin' || (systemPreferences.isTrustedAccessibilityClient(false) &&
    (!needsScreen || systemPreferences.getMediaAccessStatus('screen') === 'granted'));
  const ensureScreenAccess = async (checkActive) => {
    if (platform !== 'darwin' || systemPreferences.getMediaAccessStatus('screen') === 'granted') return;
    await requestSystemPermission?.('screen-capture');
    checkActive();
    if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      throw new Error('Allow Screen Recording for MIRA in System Settings, reopen MIRA if macOS asks, then run the task again.');
    }
  };
  const checkDisplayLayout = () => {
    if (platform !== 'linux') return;
    const displays = screen.getAllDisplays();
    if (displays.length !== 1 || displays[0].scaleFactor !== 1) throw new Error('Linux desktop control requires one X11 display at 100% scale.');
  };
  const assertSession = id => {
    if (!session || session.id !== id) throw new Error('Computer task stopped or expired.');
    if (!consent || !hasPermissions(session.needsScreen) || now() >= session.expiresAt) { cancel(); throw new Error('Computer task stopped or expired. Check desktop permissions before retrying.'); }
    return session;
  };
  async function control(active, action) {
    assertSession(active.id);
    let result;
    try {
      result = await (runControl ? runControl(action) : active.transport.request(action));
    } catch {
      if (session === active) cancel();
      throw new Error('Native desktop task stopped. The last input may have taken effect. Inspect before retrying.');
    }
    if (active.target && action.type === 'status' && !isSelectedWindow(active.target, result)) {
      if (session === active) cancel();
      throw new Error('Computer task stopped because the selected window lost focus.');
    }
    return result;
  }
  async function begin(goal, window, targetTicket) {
    if (session) throw new Error('Another computer task is running. Stop it before starting a new one.');
    if (!helper && !runControl) throw new Error('The native desktop control helper is unavailable for this session. Check the desktop installation and, on Linux, use X11.');
    if (platform === 'darwin' && !runControl && Number.parseInt(os.release(), 10) < 23) throw new Error('General computer control requires macOS 14 or later. Browser and workspace tools remain available.');
    if (typeof goal !== 'string' || !goal.trim() || goal.length > 3000) throw new Error('A complete computer task under 3000 characters is required.');
    let target;
    if (targetTicket !== undefined) {
      if (!windowsShortcut || platform !== 'win32') throw new Error('Window selection is unavailable.');
      target = windowsShortcut.claim(targetTicket, window);
    }
    const route = target ? null : nativeAppRoute(goal, platform);
    const needsScreen = !route?.appOnly;
    const startingGeneration = generation;
    const assertStarting = () => {
      if (startingGeneration !== generation) throw new Error('Computer task stopped during setup.');
    };
    checkDisplayLayout();
    assertStarting();
    if (!consent) {
      await consentWrites;
      let stored = false;
      try { stored = JSON.parse(await fs.readFile(consentFile, 'utf8')).allowed === true; } catch {}
      assertStarting();
      consent = stored;
      if (!consent) {
        const answer = await dialog.showMessageBox(window, { type: 'question', title: 'MIRA computer control', message: 'Allow Mira to carry out your computer commands?', detail: `Mira can send screen captures to its configured vision provider and use the mouse and keyboard for tasks you request. Press ${shortcut} to stop. You can revoke access in MIRA settings.`, buttons: ['Not now', 'Allow'], defaultId: 0, cancelId: 0, noLink: true });
        if (answer.response !== 1) throw new Error('Computer control was not approved.');
        assertStarting();
        await saveConsent(true);
        assertStarting();
        consent = true;
      }
    }
    // Request OS access only after the user approves a computer task.
    if (platform === 'darwin') {
      if (!systemPreferences.isTrustedAccessibilityClient(false)) {
        await requestSystemPermission?.('accessibility');
        assertStarting();
        if (!systemPreferences.isTrustedAccessibilityClient(false)) {
          throw new Error('Allow Accessibility for MIRA in System Settings, then run the task again.');
        }
      }
      if (needsScreen) await ensureScreenAccess(assertStarting);
      assertStarting();
    }
    const readStatus = () => runControl ? runControl({ type: 'status' }) :
      exec(helper, ['{"type":"status"}'], { timeout: 12_000, maxBuffer: 100_000, env: nativeEnvironment(), windowsHide: true })
        .then(r => JSON.parse(r.stdout)).catch(() => { throw new Error('Could not verify the foreground window. Computer control stopped.'); });
    if (target) {
      await restoreTarget(app, window, target);
      assertStarting();
      window.hide();
    }
    try {
      const state = await readStatus();
      assertStarting();
      if (target && !isSelectedWindow(target, state)) throw new Error('The selected window lost focus. Switch to it and press Ctrl+Alt+Space again.');
      if (!hasPermissions(needsScreen)) throw new Error('Desktop access changed during setup. Run the task again.');
      if (!state?.success || state.accessibility === false) throw new Error(state?.message || 'Native computer control is unavailable.');
      if (!globalShortcut.register(shortcut, () => { cancel(); onEmergencyStop?.(); })) throw new Error('Emergency stop shortcut is unavailable.');
    } catch (error) {
      if (target && generation === startingGeneration && !window.isDestroyed()) window.showInactive();
      throw error;
    }
    shortcutRegistered = true;
    session = { id: randomUUID(), goal: goal.trim(), expiresAt: now() + 300_000, steps: 0, observation: null, uncertainInputs: new Set(),
      target, route, needsScreen, transport: runControl ? null : createControlTransport(helper, ['--serve']) };
    onSessionChange?.(true);
    timer = setTimeout(cancel, 300_000); timer.unref?.();
    return { success: true, sessionId: session.id, stopShortcut: shortcut, platform, ...(session.route ? { fastApp: session.route.name } : {}) };
  }
  async function fast(id) {
    const active = assertSession(id), route = active.route;
    if (!route || active.steps || active.observation) throw new Error('No pending native app activation.');
    active.route = null;
    active.steps++;
    const result = await control(active, { type: 'open_app', name: route.name });
    assertSession(id);
    if (result.notInstalled === true && result.notExecuted === true) return { success: false, retryable: true, done: false,
      message: `Native lookup did not find ${route.name}. Inspect installed app search results before choosing a browser fallback.` };
    if (!result.success) return { success: false, done: false, message: result.message || 'The application could not be focused.' };
    const state = await control(active, { type: 'status' });
    assertSession(id);
    const normalize = name => {
      const key = String(name || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().toLowerCase();
      if (platform !== 'win32') return key;
      const executable = key.replace(/\.exe$/, '');
      return ({ chrome: 'google chrome', calculatorapp: 'calculator', mspaint: 'paint', msedge: 'microsoft edge' })[executable] || executable;
    };
    const focused = state.success && state.pid > 0 && state.accessibility !== false && normalize(state.app) === normalize(route.name);
    return { success: true, done: Boolean(focused && route.appOnly), message: focused ? `${state.app} is open.` : 'App activation requested. Verify the foreground before continuing.' };
  }
  async function observe(id) {
    const active = assertSession(id);
    checkDisplayLayout();
    if (!active.needsScreen) {
      await ensureScreenAccess(() => assertSession(id));
      assertSession(id);
      active.needsScreen = true;
    }
    active.observation = null;
    const before = await control(active, { type: 'status' });
    assertSession(id);
    if (!before.success || !before.pid) throw new Error(before.message || 'No foreground application.');
    if (before.protected === true || PROTECTED.test(before.app || '')) throw new Error('This protected application needs manual control.');
    const display = observedDisplay(screen, platform, before);
    const captureStarted = now();
    const [sources, ui] = await Promise.all([
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1440, height: 1000 }, fetchWindowIcons: false }).catch(() => []),
      platform === 'win32' ? control(active, { type: 'ui_elements', expectedWindow: expectedWindow(before) }) :
        platform === 'darwin' ? control(active, { type: 'ui_elements' }) : null,
    ]);
    assertSession(id);
    if (ui?.protected === true) throw new Error('This protected field needs manual control.');
    if (platform === 'win32' && (!ui?.success || ui.pid !== before.pid || ui.windowId !== before.windowId)) {
      return { success: false, retryable: true, message: 'Windows could not verify the foreground window for capture. Observe again.' };
    }
    const source = sources.find(s => String(s.display_id) === String(display.id)) ||
      (sources.length === 1 && !sources[0].display_id && screen.getAllDisplays?.().length === 1 ? sources[0] : null);
    let image = source && !source.thumbnail.isEmpty() ? source.thumbnail.toJPEG(75).toString('base64') : '';
    if (!image && platform === 'darwin') {
      const captured = await control(active, { type: 'capture', displayId: display.id });
      if (captured.success && typeof captured.image === 'string' && captured.image.length < 2_000_000) image = captured.image;
    }
    if (!image) throw new Error('The active screen could not be captured. Check Screen Recording and the connected displays.');
    const targets = nativeTargets(ui, before, display.bounds, platform === 'win32');
    const after = await control(active, { type: 'status' });
    assertSession(id);
    if (after.protected === true || PROTECTED.test(after.app || '')) throw new Error('This protected application needs manual control.');
    if (platform === 'win32' && Number.isFinite(after.keyIdleSeconds) && after.keyIdleSeconds < (now() - captureStarted) / 1000 - .1) {
      cancel();
      return { success: false, stopped: true, message: 'Stopped because you used the computer during observation.' };
    }
    if (!sameWindow(before, after) || (platform === 'win32' && !sameDisplay(display, observedDisplay(screen, platform, after)))) return { success: false, retryable: true, message: 'The foreground window or display changed. Observe again.' };
    const observation = { id: randomUUID(), at: now(), state: after, display, targets, screenHash: createHash('sha256').update(image).digest('base64url') };
    active.observation = observation;
    const publicTargets = targets.map(({ runtimeId, ...target }) => target);
    return { success: true, observationId: observation.id, image, mimeType: 'image/jpeg', app: after.app, targets: publicTargets, platform };
  }
  async function act(id, observationId, value) {
    const active = assertSession(id), seen = active.observation;
    checkDisplayLayout();
    const action = validateComputerAction(value);
    if (active.target && action && leavesSelectedWindow(action)) throw new Error('Task stopped. The requested action would leave the selected window.');
    if (!action || ['create_file', 'reveal_file', 'lock'].includes(action.type)) throw new Error('Unsupported computer input. Use workspace tools for file operations.');
    if (!seen || seen.id !== observationId || now() - seen.at > 45_000) return { success: false, retryable: true, message: 'Observe the current screen before acting.' };
    if (active.steps >= 32) throw new Error('The computer task reached its input limit.');
    const state = await control(active, { type: 'status' });
    assertSession(id);
    const manualInput = Number.isFinite(state.keyIdleSeconds) && state.keyIdleSeconds < (now() - seen.at) / 1000 - .1;
    if (platform === 'win32' && manualInput) {
      cancel();
      return { success: false, stopped: true, message: 'Stopped because you used the computer. This input was not sent.' };
    }
    if (!sameWindow(seen.state, state) || manualInput || (platform === 'win32' && !sameDisplay(seen.display, observedDisplay(screen, platform, state)))) {
      active.observation = null; return { success: false, retryable: true, message: 'Desktop input or layout changed. Observe again; this input was not sent.' };
    }
    if ((state.protected === true || PROTECTED.test(state.app || '')) && action.type !== 'open_app') throw new Error('This protected application needs manual control.');
    if (action.type !== 'open_app' && channelContext(active.goal, state.app, seen.targets).mismatch) throw new Error('The visible messaging channel does not match the requested channel. Observe and focus the correct application.');
    if ((action.type === 'key' && action.key === 'new_tab' || action.type === 'navigate' && action.newTab) && !allowsNewTab(active.goal)) throw new Error('Reuse the current tab; the user did not request a new tab.');
    const actions = action.type === 'navigate' ? [...(action.newTab ? [{ type: 'key', key: 'new_tab' }] : []), { type: 'key', key: 'browser_address' }, { type: 'type', text: action.url }, { type: 'key', key: 'enter' }] : action.type === 'batch' ? action.actions : [action];
    if (active.steps + actions.length > 32) throw new Error('The computer task reached its input limit.');
    const firstClick = actions[0].type === 'click' ? actions[0] : null;
    const editable = target => /^(?:AX)?(?:TextField|TextArea|SearchField|textbox|combobox)$/i.test(target.role);
    let selected;
    if (firstClick?.targetId) {
      selected = seen.targets.find(target => target.targetId === firstClick.targetId);
      if (!selected) return { success: false, retryable: true, message: 'That control does not belong to this observation. Observe again.' };
    } else if (firstClick && action.type === 'batch') {
      // A coordinate from an older renderer must still identify a specific editable field.
      selected = seen.targets.find(target => editable(target) && (platform === 'win32'
        ? target.runtimeId && Math.abs(target.x - firstClick.x) * seen.display.bounds.width <= 2 && Math.abs(target.y - firstClick.y) * seen.display.bounds.height <= 2
        : Math.abs(target.x - firstClick.x) < .025 && Math.abs(target.y - firstClick.y) < .025));
    }
    if (firstClick && action.type === 'batch' && (!selected || !editable(selected))) throw new Error('The batch must start at a verified editable field. Use a single click and observe the field when accessibility targets are unavailable.');
    if (selected?.runtimeId) actions[0] = { type: 'click', x: selected.x, y: selected.y };
    if (active.uncertainInputs.size && actions.some(input => active.uncertainInputs.has(uncertainInputKey(seen, input)))) {
      cancel();
      return { success: false, stopped: true, message: 'The previous input has an uncertain result and the screen is unchanged. Inspect it before starting another task.' };
    }
    if (actions.some(a => a.type === 'key' && a.key === 'browser_address') && !BROWSER_APP.test(state.app || '')) throw new Error('Browser navigation requires a verified foreground browser.');
    active.observation = null;
    const receipts = [];
    const bounds = seen.display.bounds;
    const point = (x, y) => ({ x: bounds.x + Math.round(x * (bounds.width - 1)), y: bounds.y + Math.round(y * (bounds.height - 1)) });
    let checkpoint = seen.at;
    for (const input of actions) {
      const completedActions = receipts.length;
      let dispatched = false;
      try {
        const current = completedActions ? await control(active, { type: 'status' }) : state;
        assertSession(id);
        checkDisplayLayout();
        const userIntervened = Number.isFinite(current.keyIdleSeconds) && current.keyIdleSeconds < (now() - checkpoint) / 1000 - .1;
        if (platform === 'win32' && userIntervened) {
          cancel();
          return { success: false, stopped: true, completedActions, receipts, message: 'Stopped because you used the computer. No further input was sent.' };
        }
        if (current.protected === true || !sameWindow(seen.state, current) || now() - seen.at > 45_000 || (platform === 'win32' && !sameDisplay(seen.display, observedDisplay(screen, platform, current))) || userIntervened) {
          return { success: false, completedActions, receipts, retryable: completedActions === 0, message: 'Desktop changed. Inspect before sending any further input.' };
        }
        if (selected?.runtimeId && input.type === 'click') {
          const ui = await control(active, { type: 'ui_elements', expectedWindow: expectedWindow(current) });
          assertSession(id);
          const target = nativeTargets(ui, current, bounds, true).find(t => t.runtimeId === selected.runtimeId);
          if (ui?.protected || !target || target.role !== selected.role || target.label !== selected.label ||
            target.x !== selected.x || target.y !== selected.y) {
            if (ui?.protected) cancel();
            return { success: false, completedActions, receipts, retryable: !ui?.protected, stopped: Boolean(ui?.protected),
              message: 'The selected Windows control changed. No input was sent.' };
          }
        }
        let converted = input;
        if (input.type === 'click' || input.type === 'drag') {
          converted = { ...input, ...point(input.x, input.y) };
          if (input.type === 'drag') {
            const end = point(input.toX, input.toY);
            Object.assign(converted, { toX: end.x, toY: end.y });
          }
        }
        active.steps++;
        dispatched = true;
        // Windows checks the actual focused UIA runtime ID inside the input worker before sending each batched keystroke.
        const focusGuard = completedActions && selected?.runtimeId ? { expectedFocusedTarget: selected.runtimeId } : {};
        const result = await control(active, { ...converted, expectedWindow: expectedWindow(current), ...focusGuard });
        receipts.push(result);
        if (!result.success) {
          if (focusGuard.expectedFocusedTarget) {
            cancel();
            return { success: false, stopped: true, receipts, completedActions, uncertain: result.notExecuted !== true,
              message: result.message || 'Could not verify typing in the selected Windows field. No further input was sent.' };
          }
          if (result.notExecuted !== true) {
            const key = uncertainInputKey(seen, input);
            if (key) active.uncertainInputs.add(key); // At most one entry per charged native input, 32 per session.
          }
          return { success: false, message: result.message || 'Input failed. Inspect before continuing.', receipts, completedActions, uncertain: result.notExecuted !== true, retryable: !completedActions && result.notExecuted === true };
        }
        checkpoint = now();
        assertSession(id);
      } catch {
        if (session === active) cancel();
        return { success: false, receipts, completedActions: receipts.length, uncertain: dispatched && receipts.length === completedActions, stopped: true, message: 'Computer task stopped. Inspect the result before retrying.' };
      }
    }
    return { success: true, receipts, completedActions: receipts.length, requiresVerification: true };
  }
  async function handle(args = {}, window) {
    if (args.operation === 'cancel') { if (!args.sessionId || args.sessionId === session?.id) return cancel(); return { success: false }; }
    if (args.operation === 'revoke') { cancel(); consent = false; await saveConsent(false); return { success: true }; }
    if (running) throw new Error('A computer observation or input is already running.');
    running = true;
    try {
      if (args.operation === 'begin') return await begin(args.goal, window, args.targetTicket);
      if (args.operation === 'fast') return await fast(args.sessionId);
      if (args.operation === 'observe') return await observe(args.sessionId);
      if (args.operation === 'act') return await act(args.sessionId, args.observationId, args.action);
      if (args.operation === 'verify') {
        const active = assertSession(args.sessionId), seen = active.observation;
        if (!seen || seen.id !== args.observationId) return { success: false };
        const state = await control(active, { type: 'status' });
        assertSession(args.sessionId);
        const age = seen ? now() - seen.at : Infinity;
        const verified = age < 45_000 && sameWindow(seen.state, state) && !state.protected &&
          (platform !== 'win32' || sameDisplay(seen.display, observedDisplay(screen, platform, state))) &&
          (!Number.isFinite(state.keyIdleSeconds) || state.keyIdleSeconds >= age / 1000 - .1);
        return { success: verified, verifiedAt: new Date(now()).toISOString() };
      }
      throw new Error('Unknown computer operation.');
    } finally { running = false; }
  }
  return { handle, cancel, busy: () => running || Boolean(session) };
}
module.exports = { createComputerControl, sameWindow };
