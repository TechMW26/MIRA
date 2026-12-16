'use strict';
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

function nativeEnvironment() {
  const names = /^(?:HOME|USER|USERPROFILE|PATH|LANG|LC_ALL|TMPDIR|TMP|TEMP|SYSTEMROOT|WINDIR|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_(?:RUNTIME_DIR|SESSION_ID|SESSION_TYPE|DATA_HOME|DATA_DIRS)|LOGNAME)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => names.test(key)));
}

// One request in flight. Closing a broken pipe must never replay its last input.
function createControlTransport(command, args = [], spawnProcess = spawn) {
  let child;
  let pending;
  let buffer = '';
  let bytes = 0;
  let stopped = false;
  const decoder = new StringDecoder('utf8');

  function stop() {
    if (stopped) return;
    stopped = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error('Native input interrupted; outcome uncertain.'), { uncertain: true }));
      pending = null;
    }
    child?.kill();
  }

  function receive(chunk) {
    if (stopped) return;
    bytes += Buffer.byteLength(chunk);
    if (!pending || bytes > pending.maxReplyBytes) return stop();
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const end = buffer.indexOf('\n');
    if (end < 0) return;
    if (end !== buffer.length - 1 || decoder.lastNeed) return stop();
    try {
      const value = JSON.parse(buffer.slice(0, end));
      if (typeof value?.success !== 'boolean') return stop();
      clearTimeout(pending.timer);
      pending.resolve(value);
      pending = null;
      buffer = '';
      bytes = 0;
    } catch { stop(); }
  }

  return {
    async request(action) {
      if (stopped) throw new Error('Native desktop session stopped.');
      if (pending) throw new Error('A native input is already running.');
      const frame = JSON.stringify(action) + '\n';
      if (Buffer.byteLength(frame) > 10000) throw new Error('Native input exceeds the helper limit.');
      if (!child) {
        child = spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'ignore'], env: nativeEnvironment(), windowsHide: true });
        child.on('error', stop);
        child.on('exit', stop);
        child.stdin.on('error', stop);
        child.stdout.on('error', stop);
        child.stdout.on('data', receive);
      }
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, maxReplyBytes: action.type === 'capture' ? 2_000_000 : 100_000, timer: setTimeout(stop, 12_000) };
        try { child.stdin.write(frame, error => { if (error) stop(); }); } catch { stop(); }
      });
    },
    stop,
  };
}
module.exports = { createControlTransport, nativeEnvironment };
