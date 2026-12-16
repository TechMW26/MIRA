const test = require('node:test');
const assert = require('node:assert/strict');
const { createWindowsShortcut, isSelectedWindow, leavesSelectedWindow } = require('./windowsTarget.cjs');

const source = { success: true, app: 'notepad.exe', pid: 12345, windowId: '301' };
function fixture(overrides = {}) {
  let callback;
  const opened = [], owner = {};
  const shortcut = createWindowsShortcut({
    globalShortcut: { register(_key, fn) { callback = fn; return true; }, unregister() { callback = null; } },
    readForeground: async () => source, available: () => true,
    openPanel: target => opened.push(target), onInterrupt: () => false, ...overrides,
  });
  shortcut.attach(owner);
  return { shortcut, owner, opened, press: () => callback() };
}

test('window handoff uses a single-use choice bound to its requesting window', async () => {
  let clock = 0;
  const { shortcut, owner, opened, press } = fixture({ now: () => clock });
  await press();
  assert.deepEqual(Object.keys(opened[0]).sort(), ['app', 'ticket']);
  const token = opened[0].ticket;
  assert.throws(() => shortcut.claim(token, {}), /expired/);
  assert.equal(shortcut.claim(token, owner), source);
  assert.throws(() => shortcut.claim(token, owner), /expired/);
  await press();
  clock += 181000;
  assert.throws(() => shortcut.claim(opened[1].ticket, owner), /expired/);
});

test('locking or detaching during the foreground query discards its result', async () => {
  let finish;
  const { shortcut, owner, opened, press } = fixture({ readForeground: () => new Promise(resolve => { finish = resolve; }) });
  const opening = press();
  shortcut.invalidate();
  finish(source); await opening;
  assert.deepEqual(opened, []);
  const after = press();
  shortcut.detach(owner);
  finish(source); await after;
  assert.deepEqual(opened, []);
});

test('protected app contexts do not silently become unrestricted tasks', async () => {
  const f = fixture({ readForeground: async () => ({...source, protected: true}) });
  await f.press();
  assert.deepEqual(f.opened, [{unavailable:true}]);
  const busy = fixture({ onInterrupt: () => true, readForeground: assert.fail });
  await busy.press(); assert.deepEqual(busy.opened, [{stopped:true}]);
});

test('pinning checks process, window and protected state and restricts transitions', () => {
  assert(isSelectedWindow(source, {...source}));
  for (const change of [{success:false}, {pid:2}, {windowId:'2'}, {protected:true}, {app:'another.exe'}]) {
    assert(!isSelectedWindow(source, {...source, ...change}));
  }
  assert(leavesSelectedWindow({type:'batch',actions:[{type:'key',key:'app_switch'}]}));
  assert(leavesSelectedWindow({type:'open_app'}));
  assert(!leavesSelectedWindow({type:'key',key:'find'}));
});
