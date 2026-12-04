const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('artistApp', {
  snapshot: () => ipcRenderer.invoke('data:snapshot'), save: g => ipcRenderer.invoke('groups:save',g),
  saveSections: s => ipcRenderer.invoke('sections:save', s),
  deleteGroup: n => ipcRenderer.invoke('groups:delete',n), pickImages: m => ipcRenderer.invoke('images:files',m),
  importImages: (g,t,f) => ipcRenderer.invoke('images:import',g,t,f), firstImage: (p, preferred) => ipcRenderer.invoke('images:first',p,preferred), setPreviewImage: (p, file) => ipcRenderer.invoke('images:set-preview',p,file),
  clearImages: p => ipcRenderer.invoke('images:clear',p), moveImages: (p,g,c) => ipcRenderer.invoke('images:move',p,g,c), moveImagesMany: m => ipcRenderer.invoke('images:move-many',m), importLegacy: () => ipcRenderer.invoke('dialog:import'),
  exportData: () => ipcRenderer.invoke('dialog:export'), openFolder: p => ipcRenderer.invoke('dialog:open-folder',p),
  openLink: u => ipcRenderer.invoke('dialog:open-link',u), copy: t => ipcRenderer.invoke('clipboard:write',t),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  topmost: v => ipcRenderer.invoke('window:topmost',v), openQuickPalette: () => ipcRenderer.invoke('window:quick-open'), root: () => ipcRenderer.invoke('store:root'),
  loadHistory: () => ipcRenderer.invoke('history:load'), saveHistory: h => ipcRenderer.invoke('history:save',h),
  promptParse: t => ipcRenderer.invoke('prompt:parse', t), promptCommit: p => ipcRenderer.invoke('prompt:commit', p),
  translate: (t, c) => ipcRenderer.invoke('prompt:translate', t, c),
  retranslateGroup: g => ipcRenderer.invoke('notes:retranslate', g),
  undoRetranslate: payload => ipcRenderer.invoke('notes:undo', payload),
  translationStatus: () => ipcRenderer.invoke('translation:status'),
  translationSave: key => ipcRenderer.invoke('translation:save', key),
  translateGoogle: texts => ipcRenderer.invoke('translation:google', texts),
  listImports: () => ipcRenderer.invoke('prompt:imports'),
  dictStatus: () => ipcRenderer.invoke('dict:status'),
  dictSearch: (q, l) => ipcRenderer.invoke('dict:search', q, l),
  dictLookup: texts => ipcRenderer.invoke('dict:lookup', texts),
  dictImport: () => ipcRenderer.invoke('dict:import'),
  dictDownload: () => ipcRenderer.invoke('dict:download'),
  dictUrls: () => ipcRenderer.invoke('dict:urls'),
  danbooruSearch: (q, l) => ipcRenderer.invoke('danbooru:search', q, l),
  danbooruImage: u => ipcRenderer.invoke('danbooru:image', u),
  danbooruImport: p => ipcRenderer.invoke('danbooru:import', p),
  pngRead: () => ipcRenderer.invoke('png:read'),
  promptReadFile: path => ipcRenderer.invoke('prompt:read-file', path),
  genOptions: () => ipcRenderer.invoke('gen:options'),
  genSettings: () => ipcRenderer.invoke('gen:settings'),
  genSave: p => ipcRenderer.invoke('gen:save', p),
  genTest: () => ipcRenderer.invoke('gen:test'),
  genRun: p => ipcRenderer.invoke('gen:run', p),
  genHistory: () => ipcRenderer.invoke('gen:history'),
  genDelete: id => ipcRenderer.invoke('gen:delete', id),
  genOpenFolder: () => ipcRenderer.invoke('gen:open-folder'),
  trashImages: rel => ipcRenderer.invoke('images:trash', rel), trashImagesMany: rels => ipcRenderer.invoke('images:trash-many', rels),
  trashRestore: (trash, rel) => ipcRenderer.invoke('trash:restore', trash, rel),
  filePath: file => webUtils.getPathForFile(file)
});










