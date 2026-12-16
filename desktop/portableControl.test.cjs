'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { getPortableHelper, portableHelperName } = require('./native/portableControl.cjs');

test('advertises the executable for the installed architecture and ASAR layout', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mira-portable-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const app = { getAppPath: () => path.join(folder, 'app.asar') };
  const bin = path.join(folder, 'app.asar.unpacked', 'desktop/native/bin');
  assert.equal(getPortableHelper(app, 'win32', 'x64'), null);
  fs.mkdirSync(bin, { recursive: true });
  const worker = path.join(bin, 'mira-control-win32-x64.exe');
  fs.writeFileSync(worker, 'test fixture', { mode: 0o755 });
  assert.equal(getPortableHelper(app, 'win32', 'x64'), worker);
  assert.equal(getPortableHelper(app, 'win32', 'arm64'), null);
  assert.equal(getPortableHelper(app, 'win32', 'ia32'), null);
  assert.equal(portableHelperName('linux', 'arm64'), 'mira-control-linux-arm64');
});

test('Wayland with XWayland DISPLAY is unavailable even when a helper exists', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mira-wayland-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const bin = path.join(folder, 'desktop/native/bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, portableHelperName('linux', 'x64')), 'test fixture', { mode: 0o755 });
  const keys = { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' };
  for (const [key, value] of Object.entries(keys)) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }
  assert.equal(getPortableHelper({ getAppPath: () => folder }, 'linux', 'x64'), null);
});
