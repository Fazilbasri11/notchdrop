'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('notchAPI', {
  isElectron: true,
  getServerConfig: () => ipcRenderer.invoke('notch:get-server-config'),
  setMouseIgnore: (ignore) => ipcRenderer.send('notch:set-mouse-ignore', Boolean(ignore)),
  openFolder: () => ipcRenderer.invoke('notch:open-folder'),
  openFile: (filePath) => ipcRenderer.invoke('notch:open-file', filePath),
  showItemInFolder: (filePath) => ipcRenderer.invoke('notch:show-in-folder', filePath),
  copyText: (text) => ipcRenderer.invoke('notch:copy-text', text),
  hideWindow: () => ipcRenderer.send('notch:hide'),
  quitApp: () => ipcRenderer.send('notch:quit'),
  onWindowBlur: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('notch:blur', handler);
    return () => ipcRenderer.removeListener('notch:blur', handler);
  },
  onToggleExpand: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('notch:toggle-expand', handler);
    return () => ipcRenderer.removeListener('notch:toggle-expand', handler);
  }
});
