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
  await assert.rejects(f.begin(), /Allow Accessibility/);
  assert.equal(f.inputs.length, 0);
});
test('native control refuses denied application consent', async t => {
  const f = await fixture(t, { dialog: { showMessageBox: async () => ({ response: 0 }) } });
  await assert.rejects(f.begin(), /not approved/);
});
test('macOS requests only missing task permissions after consent and rechecks the result', async t => {
  const events = [];
  let allowed = false;
  const f = await fixture(t, {
    systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => allowed ? 'granted' : 'denied' },
    dialog: { showMessageBox: async () => { events.push('consent'); return { response: 1 }; } },
    requestSystemPermission: async key => { events.push(key); },
  });
  await assert.rejects(f.begin(), /Allow Screen Recording/);
  assert.deepEqual(events, ['consent', 'screen-capture']);
  assert.deepEqual(f.inputs, []);
  allowed = true;
  assert.equal((await f.begin()).success, true);
  assert.deepEqual(events, ['consent', 'screen-capture']);
});

test('a verified native app launch needs no screen access until visual observation', async t => {
  const prompts = [];
  const f = await fixture(t, {
    systemPreferences: { isTrustedAccessibilityClient: () => true, getMediaAccessStatus: () => 'denied' },
    requestSystemPermission: async key => prompts.push(key),
  });
  const { sessionId, fastApp } = await f.control.handle({ operation: 'begin', goal: 'Open Calculator' });
  assert.equal(fastApp, 'Calculator');
  assert.equal((await f.control.handle({ operation: 'fast', sessionId })).done, true);
  assert.deepEqual(prompts, []);
  await assert.rejects(f.control.handle({ operation: 'observe', sessionId }), /Screen Recording/);
  assert.deepEqual(prompts, ['screen-capture']);
});

test('declining control consent prevents OS prompts and cancellation stops subsequent requests', async t => {
  const pending = deferred(), asked = deferred(), requests = [];
  const settings = { isTrustedAccessibilityClient: () => false, getMediaAccessStatus: () => 'denied' };
  const blocked = await fixture(t, { systemPreferences: settings, dialog: { showMessageBox: async () => ({response: 0}) }, requestSystemPermission: () => assert.fail() });
  await assert.rejects(blocked.begin(), /not approved/);
  const f = await fixture(t, { systemPreferences: settings, requestSystemPermission: async key => {
    requests.push(key); asked.resolve(); await pending.promise;
  } });
  const result = f.begin();
  await asked.promise;
  f.control.cancel();
  pending.resolve();
  await assert.rejects(result, /stopped/);
  assert.deepEqual(requests, ['accessibility']);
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
  const f = await fixture(t, { platform: 'win32', onNative: input => {
    if (input.type === 'ui_elements') return { success: true, pid: 10, windowId: 1, elements: [] };
  }, screen: {
    screenToDipPoint: ({ x, y }) => ({ x: x / 2, y: y / 2 }),
    dipToScreenRect: (_, { x, y, width, height }) => ({ x: 2 * x, y: 2 * y, width: 2 * width, height: 2 * height }),
    getDisplayNearestPoint: p => { assert.deepEqual(p, { x: 100, y: 75 }); return { id: 1, bounds: { x: 10, y: 10, width: 101, height: 81 } }; },
  } });
  f.setState({ physicalCenter: { x: 200, y: 150 } });
  const { sessionId } = await f.begin();
  const { observationId, targets } = await f.control.handle({ operation: 'observe', sessionId });
  assert.deepEqual(targets, []);
  const result = await f.control.handle({ operation: 'act', sessionId, observationId, action: { type: 'click', x: 1, y: 1 } });
  assert.equal(result.success, true);
  assert.equal(f.inputs[0].x, 221);
  assert.equal(f.inputs[0].y, 181);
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

async function windowsFixture(t) {
  // A secondary monitor left of primary at 150% DPI. UIA and SendInput use physical pixels.
  const bounds = { x: -1800, y: -300, width: 1800, height: 1200 };
  const textField = { role: 'TextField', label: 'Search', runtimeId: 'aabbcc', frame: { x: -1500, y: 0, width: 140, height: 40 } };
  let rotation = 0, guardResult;
  const nativeLog = [];
  const ui = { success: true, pid: 10, windowId: '101', elements: [textField] };
  const f = await fixture(t, { platform: 'win32', onNative: input => {
    nativeLog.push(input);
    if (input.type === 'ui_elements') return ui;
    if (input.expectedFocusedTarget && guardResult) return guardResult;
  }, screen: {
    screenToDipPoint: ({x,y}) => ({ x: Math.round(x / 1.5), y: Math.round(y / 1.5) }),
    dipToScreenRect: () => bounds,
    getDisplayNearestPoint: () => ({ id: 1, bounds: { x: -1200, y: -200, width: 1200, height: 800 }, rotation }),
  } });
  f.setState({ windowId: '101', frame: bounds, physicalCenter: { x: -900, y: 300 } });
  const { sessionId } = await f.begin();
  return { ...f, ui, nativeLog, bounds, textField, rotate: () => { rotation = 90; }, loseFocus: () => { guardResult = { success: false, notExecuted: true }; },
    observe: () => f.control.handle({ operation: 'observe', sessionId }),
    act: (observation, action) => f.control.handle({ operation: 'act', sessionId, observationId: observation.observationId, action }) };
}

test('Windows native targets use captured monitor pixels and keep runtime IDs in the main process', async t => {
  const f = await windowsFixture(t);
  f.ui.elements.push({ role: 'Button', label: 'Outside', frame: { x: 110, y: 0, width: 20, height: 20 } });
  const seen = await f.observe();
  assert.equal(seen.success, true);
  assert.deepEqual(seen.targets, [{ role: 'TextField', label: 'Search', x: 370 / 1799, y: 320 / 1199, targetId: 't1' }]);
  assert.deepEqual(f.nativeLog.find(i => i.type === 'ui_elements').expectedWindow, { pid: 10, windowId: '101', frame: f.bounds });
  const done = await f.act(seen, { type: 'batch', actions: [{ type: 'click', targetId: 't1' }, { type: 'type', text: 'hello' }] });
  assert.equal(done.success, true);
  assert.deepEqual(f.inputs.map(({ type,x,y,expectedFocusedTarget })=>[type,x,y,expectedFocusedTarget]), [
    ['click', -1430, 20, undefined], ['type', undefined, undefined, f.textField.runtimeId],
  ]);
  assert.equal(f.nativeLog.filter(i=>i.type==='ui_elements').length, 2);
});

test('Windows requires a fresh verified target, refuses ambiguous click parameters, and stops on field focus loss', async t => {
  const f = await windowsFixture(t);
  const old = await f.observe();
  const seen = await f.observe();
  assert.equal((await f.act(old, {type:'click',targetId:'t1'})).success, false);
  assert.equal((await f.act(seen, {type:'click',targetId:'t2'})).success, false);
  await assert.rejects(f.act(seen, {type:'click',targetId:'t1',x:0,y:0}), /Unsupported/);
  f.ui.elements = [{ ...f.textField, runtimeId:'replaced' }];
  assert.equal((await f.act(seen, {type:'click',targetId:'t1'})).success, false);
  assert.equal(f.inputs.length, 0);
  const current = await f.observe();
  f.loseFocus();
  const result = await f.act(current,{type:'batch',actions:[{type:'click',targetId:'t1'},{type:'key',key:'select_all'},{type:'type',text:'hello'}]});
  assert.equal(result.stopped,true);
  assert.equal(result.completedActions,1);
  assert.deepEqual(f.inputs.map(i=>i.type),['click']);
  assert.equal(f.nativeLog.some(i=>i.type==='type'),false);
});

test('Windows withholds private and wrong-window captures; verified apps without accessible controls retain visual grounding', async t => {
  const f = await windowsFixture(t);
  f.ui.protected = true;
  await assert.rejects(f.observe(), /protected/);
  f.ui.protected = false;
  f.ui.windowId = '102';
  assert.equal((await f.observe()).image, undefined);
  f.ui.windowId = '101';
  f.ui.elements = [];
  const seen = await f.observe();
  assert.ok(seen.image);
  assert.deepEqual(seen.targets,[]);
  f.rotate();
  assert.equal((await f.act(seen,{type:'click',x:.4,y:.4})).success,false);
  const next = await f.observe();
  f.setTime(2500); f.setState({keyIdleSeconds:.1});
  assert.equal((await f.act(next,{type:'key',key:'enter'})).stopped,true);
  assert.equal(f.inputs.length,0);
});

test('standard Windows launch names use native lookup and verify the executable for the requested app', async t => {
  for (const [name, exe] of [['Notepad','Notepad.exe'],['Paint','mspaint.exe'],['Microsoft Edge','msedge.exe']]) {
    const f = await fixture(t, {platform:'win32'});
    const run = await f.control.handle({operation:'begin', goal:'Open '+name});
    assert.equal(run.fastApp,name);
    f.setState({app:exe});
    assert.equal((await f.control.handle({operation:'fast',sessionId:run.sessionId})).done,true);
  }
});

test('a shortcut task returns focus before hiding the panel and stops if another app takes focus', async t => {
  const events = [];
  const target = { success: true, app: 'notepad.exe', pid: 7, windowId: '101' };
  const owner = { hide() { events.push('hide'); }, isDestroyed: () => false };
  const f = await fixture(t, {
    platform: 'win32',
    windowsShortcut: { claim(token, window) { assert.equal(token, 'fixture'); assert.equal(window, owner); return target; } },
    restoreTarget(_app, window, selection) {
      assert.equal(window, owner); assert.equal(selection, target);
      events.push('restore'); f.setState(target);
    },
    onSessionChange: active => events.push(active),
  });
  const { sessionId, fastApp } = await f.control.handle({ operation: 'begin', goal: 'Open Calculator', targetTicket:'fixture' }, owner);
  assert(sessionId); assert.equal(fastApp, undefined);
  assert.deepEqual(events, ['restore', 'hide', true]);
  await assert.rejects(f.control.handle({ operation:'act', sessionId, action:{type:'open_app',name:'Calculator'} }), /leave the selected window/);
  f.setState({ ...target, windowId: '102' });
  await assert.rejects(f.control.handle({ operation:'observe', sessionId }), /lost focus/);
  assert.deepEqual(events, ['restore', 'hide', true, false]);
  assert.deepEqual(f.inputs, []);
});

test('failed handback or a subsequent foreground change keeps the panel available and sends no input', async t => {
  const selection = { success: true, app: 'notepad.exe', pid: 7, windowId: '101' };
  for (const refused of [true, false]) {
    const calls = [];
    const owner = { hide: () => calls.push('hide'), showInactive: () => calls.push('show'), isDestroyed: () => false };
    const f = await fixture(t, {
      platform: 'win32', windowsShortcut: { claim: () => selection },
      restoreTarget() { if (refused) throw new Error('Windows declined to restore the selected window.'); },
    });
    await assert.rejects(f.control.handle({ operation: 'begin', goal: 'Type hello', targetTicket: 'fixture' }, owner), /selected window/);
    assert.deepEqual(calls, refused ? [] : ['hide', 'show']);
    assert.equal(f.control.busy(), false);
    assert.deepEqual(f.inputs, []);
  }
});
