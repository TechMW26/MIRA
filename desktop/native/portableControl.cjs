'use strict';
const fs = require('node:fs');
const path = require('node:path');

const x11Utilities = ['loginctl', 'xprop', 'xdotool', 'wmctrl', 'gio'];

function portableHelperName(platform, arch) {
  if (!['x64', 'arm64'].includes(arch) || !['linux', 'win32'].includes(platform)) return null;
  return `mira-control-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`;
}

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
}

function getPortableHelper(app, platform = process.platform, arch = process.arch) {
  const name = portableHelperName(platform, arch);
  if (!name) return null;
  if (platform === 'linux' && (process.env.XDG_SESSION_TYPE !== 'x11' || process.env.WAYLAND_DISPLAY ||
      !/^:\d+(?:\.\d+)?$/.test(process.env.DISPLAY || '') ||
      !x11Utilities.every(tool => executable(path.join('/usr/bin', tool))))) return null;
  const helper = path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'desktop/native/bin', name);
  return executable(helper) ? helper : null;
}

module.exports = { portableHelperName, getPortableHelper };
