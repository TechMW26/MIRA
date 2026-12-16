const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed Electron preloads can only require a small built-in module set.
// Keep this queue self-contained so a relative require cannot prevent the
// entire desktop bridge from being exposed.
const capabilities = Object.freeze([
  ...(process.argv.includes('--mira-computer-control') ? ['computer.task', 'computer.control'] : []),
  'filesystem.read',
  'filesystem.list',
  'filesystem.write',
  'filesystem.replace',
  'filesystem.search',
  'filesystem.preview',
  'workspace.index',
  'workspace.search',
  'workspace.validate',
  'workspace.start',
  'shell.run',
  'shell.cancel',
  'test.run',
  'git.status',
  'git.diff',
  'git.info',
  'git.pull',
  'git.push',
  'git.commit',
  'git.remote.set',
  'change.list',
  'change.undo',
  'change.redo',
  'approval.status',
  'approval.set',
]);

contextBridge.exposeInMainWorld('miraDesktop', Object.freeze({
  bridgeVersion: 17,
  platform: process.platform,
  capabilities,
  chooseWorkspace: () => ipcRenderer.invoke('mira:choose-workspace'),
  getRuntimeInfo: () => ipcRenderer.invoke('mira:runtime-info'),
  getPermissionStatus: () => ipcRenderer.invoke('mira:permission-status'),
  requestPermission: (permission) => ipcRenderer.invoke('mira:request-permission', permission),
  getProviderStatus: () => ipcRenderer.invoke('mira:provider-status'),
  configureDeepSeek: (key) => ipcRenderer.invoke('mira:configure-deepseek', key),
  requestAgentChat: (payload) => ipcRenderer.invoke('mira:agent-chat', payload),
  requestCodeAssist: (payload) => ipcRenderer.invoke('mira:code-assist', payload),
  setCompanionExpanded: (expanded) => ipcRenderer.invoke('mira:companion-expanded', Boolean(expanded)),
  moveCompanion: (point) => ipcRenderer.invoke('mira:companion-move', point),
  captureCompanionScreen: () => ipcRenderer.invoke('mira:companion-capture-screen'),
  openMainWindow: () => ipcRenderer.invoke('mira:open-main-window'),
  openVoiceConversation: () => ipcRenderer.invoke('mira:open-voice'),
  onOpenVoiceConversation: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = () => listener();
    ipcRenderer.on('mira:open-voice', handler);
    return () => ipcRenderer.removeListener('mira:open-voice', handler);
  },
  ...(process.platform === 'win32' && capabilities.includes('computer.control') ? {
    stopSystemControl: () => ipcRenderer.invoke('mira:stop-control'),
    onSystemControlStopped: listener => {
      const handler = () => listener();
      ipcRenderer.on('mira:control-stopped', handler);
      return () => ipcRenderer.removeListener('mira:control-stopped', handler);
    },
    onSystemControlActivity: listener => {
      let current = true, received = false;
      const handler = (_event, active) => { received = true; listener(active === true); };
      ipcRenderer.on('mira:control-active', handler);
      ipcRenderer.invoke('mira:control-active').then(active => {
        if (current && !received) listener(active === true);
      }).catch(() => {});
      return () => { current = false; ipcRenderer.removeListener('mira:control-active', handler); };
    },
    setSystemControlShortcut: enabled => ipcRenderer.invoke('mira:control-shortcut', Boolean(enabled)),
    onSystemControlShortcut: listener => {
      if (typeof listener !== 'function') return () => {};
      const handler = (_event, target) => listener(target);
      ipcRenderer.on('mira:open-system-control', handler);
      return () => ipcRenderer.removeListener('mira:open-system-control', handler);
    },
  } : {}),
  onDesktopLockChange: (listener) => {
    if (typeof listener !== 'function') return () => {};
    let active = true, receivedEvent = false;
    const handler = (_event, locked) => { receivedEvent = true; listener(locked === true); };
    ipcRenderer.on('mira:desktop-lock', handler);
    ipcRenderer.invoke('mira:desktop-lock-status').then(locked => {
      if (active && !receivedEvent) listener(locked === true);
    }).catch(() => { if (active && !receivedEvent) listener(true); });
    return () => { active = false; ipcRenderer.removeListener('mira:desktop-lock', handler); };
  },
  notify: (payload) => ipcRenderer.invoke('mira:notify', payload),
  onCompanionState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('mira:companion-state', handler);
    return () => ipcRenderer.removeListener('mira:companion-state', handler);
  },
  getWorkspaceMemory: () => ipcRenderer.invoke('mira:workspace-memory'),
  appendWorkspaceTurn: (turn) => ipcRenderer.invoke('mira:append-workspace-turn', turn),
  saveWorkspaceFile: (payload) => ipcRenderer.invoke('mira:save-workspace-file', payload),
  invokeTool: (call) => ipcRenderer.invoke('mira:invoke-tool', call),
  onSaveShortcut: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = () => listener();
    ipcRenderer.on('mira:save-current-file', handler);
    return () => ipcRenderer.removeListener('mira:save-current-file', handler);
  },
  onTerminalOutput: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const handler = (_event, payload) => listener(payload);
    ipcRenderer.on('mira:terminal-output', handler);
    return () => ipcRenderer.removeListener('mira:terminal-output', handler);
  },
}));
