'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The renderer never sees Node or Electron objects: only these calls and the
// state pushes they subscribe to.
contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('state', listener);
    return () => ipcRenderer.removeListener('state', listener);
  },
  refresh: () => ipcRenderer.invoke('refresh'),
  refreshSpend: (force) => ipcRenderer.invoke('spend:refresh', { force: Boolean(force) }),
  setSpendRange: (range) => ipcRenderer.invoke('spend:set-range', { range }),
  setMenuBarItems: (items) => ipcRenderer.invoke('prefs:set-items', { items }),
  saveCredential: (kind, value) => ipcRenderer.invoke('credential:save', { kind, value }),
  clearCredential: (kind) => ipcRenderer.invoke('credential:clear', { kind }),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  openSettings: () => ipcRenderer.invoke('settings:open'),
  copyDiagnostics: () => ipcRenderer.invoke('diagnostics:copy'),
  quit: () => ipcRenderer.invoke('app:quit'),
});
