// 阶段 4 等价迁移：app_electron/quick-preload.cjs → TypeScript。
// 小窗 5 个方法，方法名与 channel 不可漂移。

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('artistQuickApp', {
  snapshot: () => ipcRenderer.invoke('data:snapshot'),
  saveGroups: (groups: any) => ipcRenderer.invoke('quick:groups-save', groups),
  copy: (text: any) => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  topmost: (value: any) => ipcRenderer.invoke('window:quick-topmost', value)
});
