'use strict';
// node scripts/windows/check-control.cjs [path-to-packaged-or-built-helper.exe]
// Runs only in an unlocked Windows desktop and exits on a focus mismatch.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { createControlTransport } = require('../../desktop/native/controlTransport.cjs');

function fixtureClient(exe) {
  const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function read() {
    let timer;
    try {
      const { value, done } = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Fixture did not respond.')), 8000);
      })]);
      assert(!done, 'Fixture exited unexpectedly.');
      return JSON.parse(value);
    } finally { clearTimeout(timer); }
  }
  return { child, read, request(command) { child.stdin.write(command + '\n'); return read(); }, async close() {
    if (child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit'); child.stdin.end('exit\n');
    const timer = setTimeout(() => child.kill(), 2000);
    try { await exited; } finally { clearTimeout(timer); }
  } };
}

function center(rect) {
  return { x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2) };
}

function summarizeTimings(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(1));
  return { samples: sorted.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) };
}

function fixtureContains(rect, { x, y }) {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
}

function compileFixture(directory) {
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const exe = path.join(directory, 'MiraFixture.exe');
  execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x64', '/out:' + exe, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', path.join(__dirname, 'ControlFixture.cs')], { stdio: 'inherit' });
  return exe;
}

async function main() {
  assert(process.platform === 'win32', 'Run this fixture on Windows.');
  const helper = path.resolve(process.argv[2] || path.join(__dirname, '../../desktop/native/bin', 'mira-control-win32-' + process.arch + '.exe'));
  const directory = mkdtempSync(path.join(tmpdir(), 'mira-control-qa-'));
  let fixture, worker;
  try {
    const exe = compileFixture(directory);
    fixture = fixtureClient(exe);
    let ui = await fixture.read();
    if (ui.unavailable) throw new Error(ui.unavailable);
    async function until(check, reason) {
      for (let i = 0; i < 30; i++) {
        const view = await fixture.request('report');
        if (check(view)) return view;
        await delay(50);
      }
      throw new Error(reason);
    }
    const first = ui.first;
    ui = await until(view => view.foreground === first, 'Fixture could not take focus on this Windows input desktop.');
    worker = createControlTransport(helper, ['--serve']);
    const request = action => worker.request(action);
    async function onFixture(id) {
      const details = await fixture.request('report');
      assert.equal(details.foreground, id, 'Another window has focus. No input will be sent.');
      const s = await request({ type: 'status' });
      assert.ok(s.success && s.pid === fixture.child.pid && s.windowId === id, 'Foreground window is not the fixture.');
      return { pid: s.pid, windowId: s.windowId, frame: s.frame };
    }
    const observe = async () => {
      const expectedWindow = await onFixture(first);
      const v = await request({ type: 'ui_elements', expectedWindow });
      assert.ok(v.success && v.pid === fixture.child.pid && v.windowId === first);
      return v;
    };
    let tree;
    // Some providers lazily initialize after their first accessibility client connects.
    for (let i = 0; i < 5; i++) {
      tree = await observe();
      if (tree.elements.some(e => e.role === 'TextField') && tree.elements.some(e => e.role === 'Button')) break;
      await delay(100);
    }
    assert.ok(!JSON.stringify(tree.elements).includes('Test-only-private-value'));
    assert.ok(!JSON.stringify(tree.elements).includes('FixtureExcluded'));
    assert.ok(!JSON.stringify(tree.elements).includes('Fixture excluded password'));
    const statusTimes = [], treeTimes = [];
    const observedWindow = await onFixture(first);
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const status = await request({ type: 'status' });
      const boundary = performance.now();
      assert.ok(status.success && status.pid === fixture.child.pid && status.windowId === first);
      const treeStart = performance.now();
      const seen = await request({ type: 'ui_elements', expectedWindow: observedWindow });
      const end = performance.now();
      assert.ok(seen.success && seen.pid === fixture.child.pid && seen.windowId === first &&
        seen.elements.some(e => e.role === 'Button' && e.label === 'Apply fixture change'));
      statusTimes.push(boundary - start);
      treeTimes.push(end - treeStart);
    }
    console.log('Warm Windows worker round trips in the foreground fixture, excluding model and capture ' +
      JSON.stringify({ foreground: summarizeTimings(statusTimes), accessibility: summarizeTimings(treeTimes) }));
    async function clickControl(role, fieldBounds, label) {
      const current = await observe();
      const target = current.elements.find(e => e.role === role && (!label || e.label === label) && fixtureContains(fieldBounds, center(e.frame)));
      assert.ok(target, 'Expected fixture control missing: ' + role);
      const expectedWindow = await onFixture(first);
      const receipt = await request({ type: 'click', expectedWindow, ...center(target.frame) });
      assert.equal(receipt.success, true, 'Guarded click failed.');
      return target;
    }
    const field = await clickControl('TextField', ui.noteBounds);
    assert.ok(typeof field.runtimeId === 'string' && field.runtimeId.length > 0);
    ui = await until(view => view.noteFocused, 'The fixture did not receive the click.');
    const marker = 'MIRA ' + randomUUID() + ' café';
    let expectedWindow = await onFixture(first);
    assert.equal((await request({ type: 'type', expectedWindow, expectedFocusedTarget: field.runtimeId, text: marker })).success, true);
    ui = await until(view => view.note === marker, 'The fixture did not receive the exact text.');
    await clickControl('Button', ui.applyBounds, 'Apply fixture change');
    ui = await until(view => view.clicks === 1, 'The fixture did not receive the button click.');
    assert.equal(ui.note, marker);
    assert.equal(ui.clicks, 1);
    // Focus is now on the button in the same HWND. A previously observed editor is stale.
    const changedField = await request({ type: 'type', expectedWindow: await onFixture(first), expectedFocusedTarget: field.runtimeId, text: 'must not be sent' });
    assert.ok(!changedField.success && changedField.notExecuted);

    ui = await fixture.request('password');
    assert.ok(ui.passwordFocused);
    const secret = await observe();
    assert.equal(secret.protected, true);
    assert.deepEqual(secret.elements, []);
    const locked = await request({ type: 'type', expectedWindow: await onFixture(first), text: 'must not be sent' });
    assert.ok(!locked.success && locked.notExecuted);
    assert.equal((await fixture.request('report')).dummyPasswordUnchanged, true);
    await fixture.request('handoff');
    ui = await until(view => view.second && view.foreground === view.second, 'The second fixture window did not take focus.');
    await onFixture(ui.second);
    const stale = await request({ type: 'type', expectedWindow, text: 'must not be sent' });
    assert.ok(!stale.success && stale.notExecuted);
    ui = await fixture.request('report');
    assert.equal(ui.other, '');
    assert.equal(ui.note, marker);
    console.log('Windows native acceptance passed: UIA control geometry, verified text and click, password exclusion and stale-window input refusal.');
  } finally {
    worker?.stop();
    if (fixture) await fixture.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
module.exports = { compileFixture, fixtureClient };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
