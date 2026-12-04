'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('artistQuickApp', {
  snapshot: () => ipcRenderer.invoke('data:snapshot'),
  saveGroups: groups => ipcRenderer.invoke('quick:groups-save', groups),
  copy: text => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  topmost: value => ipcRenderer.invoke('window:quick-topmost', value)
});
