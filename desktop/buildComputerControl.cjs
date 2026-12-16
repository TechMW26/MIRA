'use strict';
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function buildComputerControl(context) {
  if (['win32', 'linux'].includes(context.electronPlatformName)) {
    const { portableHelperName } = require('./native/portableControl.cjs');
    const platform = context.electronPlatformName;
    const arch = { 1: 'x64', 3: 'arm64' }[context.arch];
    const name = portableHelperName(platform, arch);
    if (!name) return; // Existing builds for other architectures retain browser/workspace tools.
    const output = path.join(__dirname, 'native/bin', name);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    execFileSync('go', ['build', '-mod=readonly', '-buildvcs=false', '-trimpath', '-ldflags=-s -w', '-o', output, '.'], {
      cwd: path.join(__dirname, 'native/portable'),
      env: { ...process.env, GOOS: platform === 'win32' ? 'windows' : 'linux', GOARCH: arch === 'x64' ? 'amd64' : 'arm64',
        CGO_ENABLED: '0', GOTOOLCHAIN: 'local', GOFLAGS: '', GOPROXY: 'off', GOWORK: 'off' },
      stdio: 'inherit',
    });
    return;
  }
  if (context.electronPlatformName !== 'darwin') return;
  if (process.platform !== 'darwin') throw new Error('Build the macOS native control helper on a Mac with Xcode command-line tools.');
  const arch = context.arch === 1 ? 'x64' : context.arch === 3 ? 'arm64' : null;
  if (!arch) throw new Error('Computer control supports macOS arm64 and x64 builds.');
  const output = path.join(__dirname, 'native/bin', `mira-control-${arch}`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync('xcrun', ['swiftc', '-O', '-target', `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos14.0`, path.join(__dirname, 'native/miraControl.swift'), '-o', output], { stdio: 'inherit' });
  fs.chmodSync(output, 0o755);
};
