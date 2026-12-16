'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { nativeEnvironment } = require('./native/controlTransport.cjs');
const { getPortableHelper } = require('./native/portableControl.cjs');
const exec = promisify(execFile);

// Only the main process can supply the BrowserWindow and the result of a claimed shortcut ticket.
async function restoreWindowsTarget(app, owner, target) {
  if (owner.isDestroyed() || !owner.isFocused()) throw new Error('Window transfer stopped because MIRA lost focus.');
  const helper = getPortableHelper(app);
  if (!helper) throw new Error('The Windows control helper is unavailable.');
  const ownerWindowId = owner.getNativeWindowHandle().readBigUInt64LE().toString();
  const selected = { ownerWindowId, pid: target.pid, windowId: target.windowId, app: target.app };
  const { stdout } = await exec(helper, ['--restore-selected-window', JSON.stringify(selected)], {
    timeout: 2500, maxBuffer: 8192, env: nativeEnvironment(), windowsHide: true,
  });
  const result = JSON.parse(stdout);
  if (!result.success) throw new Error(result.message || 'Windows could not restore the selected window.');
  return true;
}

module.exports = { restoreWindowsTarget };
