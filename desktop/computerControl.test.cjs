'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createComputerControl } = require('./computerControl.cjs');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t, overrides = {}) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'mira-computer-test-'));
  const { onNative, ...dependencies } = overrides;
  let now = 1000;
  let state = { success: true, accessibility: true, app: 'Calculator', pid: 10, windowId: 1, frame: { x: 0, y: 0, width: 400, height: 300 }, center: { x: 200, y: 150 }, keyIdleSeconds: 100 };
  const inputs = [];
  const control = createComputerControl({
    app: { getPath: () => folder, getAppPath: () => folder },
    desktopCapturer: { getSources: async () => [{ display_id: '1', thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from('test-image') } }] },
    screen: { getAllDisplays: () => [{ id: 1, scaleFactor: 1 }], getDisplayNearestPoint: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => 'granted' },
    globalShortcut: { register: () => true, unregister: () => {} }, platform: 'darwin', now: () => now,
    runControl: async input => {
      const overridden = await onNative?.(input);
      if (overridden) return overridden;
      if (input.type === 'status') return { ...state };
      if (input.type === 'ui_elements') return { pid: state.pid, elements: [{ role: 'AXTextField', label: 'Search', frame: { x: 400, y: 200, width: 200, height: 80 } }] };
      inputs.push(input); return { success: true };
    }, ...dependencies,
  });
  t.after(async () => { control.cancel(); await fs.rm(folder, { recursive: true, force: true }); });
  const begin = () => control.handle({ operation: 'begin', goal: 'Open Calculator and calculate 2 + 2.' });
  return { control, inputs, begin, setTime: value => { now = value; }, setState: patch => { state = { ...state, ...patch }; } };
}

test('native control requires approval and OS grants before any screen capture', async t => {
  const f = await fixture(t, { systemPreferences: { isTrustedAccessibilityClient: () => false, getMediaAccessStatus: () => 'granted' } });
  await assert.rejects(f.begin(), /Accessibility and Screen Recording/);
  assert.equal(f.inputs.length, 0);
});
test('native control refuses denied application consent', async t => {
  const f = await fixture(t, { dialog: { showMessageBox: async () => ({ response: 0 }) } });
  await assert.rejects(f.begin(), /not approved/);
});
test('fresh grounded input consumes the observation and needs new verification', async t => {
  const f = await fixture(t), { sessionId } = await f.begin();
  const observation = await f.control.handle({ operation: 'observe', sessionId });
  assert.equal(observation.image, Buffer.from('test-image').toString('base64'));
  const result = await f.control.handle({ operation: 'act', sessionId, observationId: observation.observationId, action: { type: 'click', x: .5, y: .25 } });
  assert.equal(result.requiresVerification, true);
  assert.deepEqual(f.inputs, [{ type: 'click', x: 500, y: 200, expectedWindow: { pid: 10, windowId: 1, frame: { x: 0, y: 0, width: 400, height: 300 } } }]);
  assert.equal((await f.control.handle({ operation: 'verify', sessionId, observationId: observation.observationId })).success, false);
  assert.equal((await f.control.handle({ operation: 'act', sessionId, observationId: observation.observationId, action: { type: 'key', key: 'enter' } })).success, false);
});
test('window changes, manual keyboard activity and stale observations block input', async t => {
  const f = await fixture(t), { sessionId } = await f.begin();
  let seen = await f.control.handle({ operation: 'observe', sessionId });
  f.setState({ windowId: 2 });
  assert.equal((await f.control.handle({ operation: 'act', sessionId, observationId: seen.observationId, action: { type: 'key', key: 'enter' } })).success, false);
  seen = await f.control.handle({ operation: 'observe', sessionId });
  f.setTime(3000); f.setState({ keyIdleSeconds: .1 });
  assert.equal((await f.control.handle({ operation: 'act', sessionId, observationId: seen.observationId, action: { type: 'key', key: 'enter' } })).success, false);
  f.setState({ keyIdleSeconds: 100 }); seen = await f.control.handle({ operation: 'observe', sessionId }); f.setTime(50000);
  assert.equal((await f.control.handle({ operation: 'act', sessionId, observationId: seen.observationId, action: { type: 'key', key: 'enter' } })).success, false);
  assert.equal(f.inputs.length, 0);
});
test('predictable editable batches work but submit batches and new tabs are rejected', async t => {
  const f = await fixture(t), { sessionId } = await f.begin();
  let seen = await f.control.handle({ operation: 'observe', sessionId });
  const input = args => f.control.handle({ operation: 'act', sessionId, observationId: seen.observationId, action: args });
  await assert.rejects(input({ type: 'batch', actions: [{ type: 'type', text: 'Message' }, { type: 'key', key: 'enter' }] }), /Unsupported/);
  await assert.rejects(input({ type: 'key', key: 'new_tab' }), /did not request a new tab/);
  assert.equal((await input({ type: 'batch', actions: [{ type: 'click', x: .5, y: .3 }, { type: 'key', key: 'select_all' }, { type: 'type', text: '2+2' }] })).success, true);
  assert.equal(f.inputs.length, 3);
  seen = await f.control.handle({ operation: 'observe', sessionId });
  assert.equal((await f.control.handle({ operation: 'verify', sessionId, observationId: seen.observationId })).success, true);
});
test('protected applications and wrong messaging channels cannot receive generated input', async t => {
  const f = await fixture(t), { sessionId } = await f.control.handle({ operation: 'begin', goal: 'Message Mansi on WhatsApp saying hello.' });
  f.setState({ app: 'Mail' });
  let seen = await f.control.handle({ operation: 'observe', sessionId });
  await assert.rejects(f.control.handle({ operation: 'act', sessionId, observationId: seen.observationId, action: { type: 'type', text: 'hello' } }), /channel/);
  f.setState({ app: 'Terminal' });
  await assert.rejects(f.control.handle({ operation: 'observe', sessionId }), /protected/);
  assert.equal(f.inputs.length, 0);
});
test('revocation cancels a running session and requires new consent', async t => {
  const f = await fixture(t), { sessionId } = await f.begin();
  await f.control.handle({ operation: 'revoke' });
  await assert.rejects(f.control.handle({ operation: 'observe', sessionId }), /stopped or expired/);
});

test('app-only activation verifies the foreground without a capture and consumes its route', async t => {
  const f = await fixture(t, { desktopCapturer: { getSources: () => assert.fail('App-only activation should not capture') } });
  const { sessionId, fastApp } = await f.control.handle({ operation: 'begin', goal: 'Please open Calculator.' });
  assert.equal(fastApp, 'Calculator');
  const result = await f.control.handle({ operation: 'fast', sessionId, action: { type: 'open_app', name: 'Mail' } });
  assert.equal(result.done, true);
  assert.deepEqual(f.inputs, [{ type: 'open_app', name: 'Calculator' }]);
  await assert.rejects(f.control.handle({ operation: 'fast', sessionId }), /No pending/);
});

test('compound, browser-specific, ambiguous and unverified requests cannot finish on app activation', async t => {
  for (const [goal, app, expectedFast] of [
    ['Open Calculator and add 2 + 2', 'Calculator', 'Calculator'],
    ['Open Notes', 'Finder', 'Notes'],
    ['Play my album on Spotify', 'Spotify', 'Spotify'],
    ['Open YouTube Music Player', 'YouTube Music', undefined],
    ['Open Spotify in the browser', 'Spotify', undefined],
  ]) {
    const f = await fixture(t);
    const { sessionId, fastApp } = await f.control.handle({ operation: 'begin', goal });
    assert.equal(fastApp, expectedFast);
    f.setState({ app });
    if (fastApp) assert.equal((await f.control.handle({ operation: 'fast', sessionId })).done, false);
  }
});

test('stop during preflight cannot create a new session after native status resolves', async t => {
  const pending = deferred(), entered = deferred();
  let registered = 0;
  const f = await fixture(t, {
    onNative: async () => { entered.resolve(); return pending.promise; },
    globalShortcut: { register: () => { registered++; return true; }, unregister: () => {} },
  });
  const starting = f.begin();
  await entered.promise;
  f.control.cancel();
  pending.resolve({ success: true, accessibility: true });
  await assert.rejects(starting, /stopped during setup/);
  assert.equal(registered, 0);
});

test('revocation during the consent prompt invalidates the answer and persists denial', async t => {
  const pending = deferred(), entered = deferred();
  let prompts = 0;
  const f = await fixture(t, { dialog: { showMessageBox: async () => { prompts++; entered.resolve(); return prompts === 1 ? pending.promise : { response: 0 }; } } });
  const starting = f.begin();
  await entered.promise;
  await f.control.handle({ operation: 'revoke' });
  pending.resolve({ response: 1 });
  await assert.rejects(starting, /stopped during setup/);
  await assert.rejects(f.begin(), /not approved/);
  assert.equal(prompts, 2);
});

test('cancellation after a batch input preserves the receipt and never delivers the next input', async t => {
  const f = await fixture(t, { onNative: input => { if (input.key === 'select_all') f.control.cancel(); } });
  const { sessionId } = await f.begin();
  const { observationId } = await f.control.handle({ operation: 'observe', sessionId });
  const result = await f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'batch', actions: [{ type: 'key', key: 'select_all' }, { type: 'type', text: '5' }] } });
  assert.equal(result.success, false);
  assert.equal(result.stopped, true);
  assert.equal(result.completedActions, 1);
  assert.equal(f.inputs.length, 1);
  await assert.rejects(f.control.handle({ operation: 'observe', sessionId }), /stopped/);
});

test('a focus change during a batch stops subsequent inputs and retains the completed count', async t => {
  const f = await fixture(t, { onNative: input => { if (input.key === 'select_all') f.setState({ app: 'Mail', pid: 11 }); } });
  const { sessionId } = await f.begin();
  const { observationId } = await f.control.handle({ operation: 'observe', sessionId });
  const result = await f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'batch', actions: [{ type: 'key', key: 'select_all' }, { type: 'type', text: '5' }] } });
  assert.equal(result.success, false);
  assert.equal(result.completedActions, 1);
  assert.equal(result.retryable, false);
  assert.equal(f.inputs.length, 1);
});

test('native capture fallback uses only the active display when Electron returns a different screen', async t => {
  const captures = [];
  const f = await fixture(t, {
    desktopCapturer: { getSources: async () => [{ display_id: '2', thumbnail: { isEmpty: () => false, toJPEG: () => assert.fail('Wrong screen') } }] },
    onNative: input => { if (input.type === 'capture') { captures.push(input.displayId); return { success: true, image: 'ZmFrZQ==' }; } },
  });
  const { sessionId } = await f.begin();
  const seen = await f.control.handle({ operation: 'observe', sessionId });
  assert.equal(seen.image, 'ZmFrZQ==');
  assert.deepEqual(captures, [1]);
});

test('Windows converts physical foreground center and screenshot coordinates for mixed-DPI monitors', async t => {
  const f = await fixture(t, { platform: 'win32', screen: {
    screenToDipPoint: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
    dipToScreenPoint: ({ x, y }) => ({ x: 2 * x, y: 2 * y }),
    getDisplayNearestPoint: p => { assert.deepEqual(p, { x: 100, y: 75 }); return { id: 1, bounds: { x: 10, y: 10, width: 101, height: 81 } }; },
  } });
  f.setState({ physicalCenter: { x: 200, y: 150 } });
  const { sessionId } = await f.begin();
  const { observationId, targets } = await f.control.handle({ operation: 'observe', sessionId });
  assert.deepEqual(targets, []);
  const result = await f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'click', x: 1, y: 1 } });
  assert.equal(result.success, true);
  assert.equal(f.inputs[0].x, 220);
  assert.equal(f.inputs[0].y, 180);
  assert.equal(f.inputs[0].expectedWindow.pid, 10);
});

test('X11 control refuses ambiguous display scaling before consent', async t => {
  const f = await fixture(t, { platform: 'linux', screen: { getAllDisplays: () => [{ scaleFactor: 2 }] }, dialog: { showMessageBox: () => assert.fail('No consent prompt') } });
  await assert.rejects(f.begin(), /100% scale/);
});

test('an uncertain effect on an unchanged screen cannot be replayed', async t => {
  let attempts = 0;
  const f = await fixture(t, { onNative: input => {
    if (input.key === 'enter') { attempts++; return { success: false, message: 'Delivery uncertain.' }; }
  } });
  const { sessionId } = await f.begin();
  const enter = async () => {
    const { observationId } = await f.control.handle({ operation: 'observe', sessionId });
    return f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'key', key: 'enter' } });
  };
  assert.equal((await enter()).uncertain, true);
  assert.equal((await enter()).stopped, true);
  assert.equal(attempts, 1);
});

test('an explicitly undelivered input may be reconsidered after a fresh observation', async t => {
  let attempts = 0;
  const f = await fixture(t, { onNative: input => {
    if (input.key === 'enter' && attempts++ === 0) return { success: false, notExecuted: true };
  } });
  const { sessionId } = await f.begin();
  const enter = async () => {
    const { observationId } = await f.control.handle({ operation: 'observe', sessionId });
    return f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'key', key: 'enter' } });
  };
  const first = await enter();
  assert.equal(first.uncertain, false);
  assert.equal(first.retryable, true);
  assert.equal((await enter()).success, true);
  assert.equal(attempts, 2);
});

test('an exact native app lookup miss continues with visual app search; an ambiguous launch stops', async t => {
  for (const outcome of [
    { success: false, notExecuted: true, notInstalled: true },
    { success: false, notExecuted: true, message: 'Multiple installed apps match.' },
  ]) {
    const f = await fixture(t, { onNative: input => input.type === 'open_app' ? outcome : null });
    const { sessionId } = await f.control.handle({ operation: 'begin', goal: 'Open Spotify' });
    const result = await f.control.handle({ operation: 'fast', sessionId });
    assert.equal(result.done, false);
    assert.equal(result.retryable === true, Boolean(outcome.notInstalled));
  }
});
