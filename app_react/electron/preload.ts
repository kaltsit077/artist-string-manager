// 阶段 4 等价迁移：app_electron/preload.cjs → TypeScript。
// 主窗与小窗共用这一份清单（小窗 = 同一个渲染入口 ?quick=1）；方法名、channel、参数顺序
// 与 docs/baselines/ipc-contract.json 的主窗部分一致，禁止改名或调整顺序。

import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('artistApp', {
  snapshot: () => ipcRenderer.invoke('data:snapshot'), save: (g: any) => ipcRenderer.invoke('groups:save', g),
  saveSections: (s: any) => ipcRenderer.invoke('sections:save', s),
  // 另一个窗口（主窗 / 词库小窗）改写词库后，主进程推一次通知，本窗口重读同一份数据。
  onLibraryChanged: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('library:changed', listener);
    return () => ipcRenderer.removeListener('library:changed', listener);
  },
  libraryStamp: () => ipcRenderer.invoke('data:stamp'),
  deleteGroup: (n: any) => ipcRenderer.invoke('groups:delete', n), pickImages: (m: any) => ipcRenderer.invoke('images:files', m),
  importImages: (g: any, t: any, f: any) => ipcRenderer.invoke('images:import', g, t, f), firstImage: (p: any, preferred: any) => ipcRenderer.invoke('images:first', p, preferred), firstImages: (items: any) => ipcRenderer.invoke('images:first-many', items), setPreviewImage: (p: any, file: any) => ipcRenderer.invoke('images:set-preview', p, file),
  clearImages: (p: any) => ipcRenderer.invoke('images:clear', p), moveImages: (p: any, g: any, c: any) => ipcRenderer.invoke('images:move', p, g, c), moveImagesMany: (m: any) => ipcRenderer.invoke('images:move-many', m), importLegacy: () => ipcRenderer.invoke('dialog:import'),
  listImages: (p: any) => ipcRenderer.invoke('images:list', p),
  showInFolder: (p: any, f: any) => ipcRenderer.invoke('images:show-in-folder', p, f),
  exportData: () => ipcRenderer.invoke('dialog:export'), openFolder: (p: any) => ipcRenderer.invoke('dialog:open-folder', p),
  comicExportStart: (names: any) => ipcRenderer.invoke('comic:export-start', names),
  comicExportWrite: (payload: any) => ipcRenderer.invoke('comic:export-write', payload),
  openLink: (u: any) => ipcRenderer.invoke('dialog:open-link', u), copy: (t: any) => ipcRenderer.invoke('clipboard:write', t),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  topmost: (v: any) => ipcRenderer.invoke('window:topmost', v), openQuickPalette: () => ipcRenderer.invoke('window:quick-open'), root: () => ipcRenderer.invoke('store:root'),
  loadHistory: () => ipcRenderer.invoke('history:load'), saveHistory: (h: any) => ipcRenderer.invoke('history:save', h),
  promptParse: (t: any) => ipcRenderer.invoke('prompt:parse', t), promptCommit: (p: any) => ipcRenderer.invoke('prompt:commit', p),
  translate: (t: any, c: any) => ipcRenderer.invoke('prompt:translate', t, c),
  retranslateGroup: (g: any) => ipcRenderer.invoke('notes:retranslate', g),
  undoRetranslate: (payload: any) => ipcRenderer.invoke('notes:undo', payload),
  translationStatus: () => ipcRenderer.invoke('translation:status'),
  translationSave: (key: any) => ipcRenderer.invoke('translation:save', key),
  translateGoogle: (texts: any, target?: any) => ipcRenderer.invoke('translation:google', texts, target),
  listImports: () => ipcRenderer.invoke('prompt:imports'),
  dictStatus: () => ipcRenderer.invoke('dict:status'),
  dictSearch: (q: any, l: any) => ipcRenderer.invoke('dict:search', q, l),
  dictSearchPage: (q: any, l: any, o: any) => ipcRenderer.invoke('dict:search-page', q, l, o),
  dictLookup: (texts: any) => ipcRenderer.invoke('dict:lookup', texts),
  dictImport: () => ipcRenderer.invoke('dict:import'),
  dictDownload: () => ipcRenderer.invoke('dict:download'),
  dictUrls: () => ipcRenderer.invoke('dict:urls'),
  // 艺术字体包：下载与读取都在主进程，渲染层只拿字节注册 FontFace。
  fontList: () => ipcRenderer.invoke('font:list'),
  fontDownload: (id: any) => ipcRenderer.invoke('font:download', id),
  fontBuffer: (id: any) => ipcRenderer.invoke('font:buffer', id),
  // 法典（nai4.top 三套）：首次进入无缓存时由主进程联网拉取，之后读写 data/.cache 快照。
  codexLoad: () => ipcRenderer.invoke('codex:load'),
  codexUpdate: () => ipcRenderer.invoke('codex:update'),
  danbooruSearch: (q: any, l: any, p: any) => ipcRenderer.invoke('danbooru:search', q, l, p),
  danbooruCount: (q: any) => ipcRenderer.invoke('danbooru:count', q),
  danbooruImage: (u: any) => ipcRenderer.invoke('danbooru:image', u),
  danbooruImport: (p: any) => ipcRenderer.invoke('danbooru:import', p),
  pngRead: (p?: string) => ipcRenderer.invoke('png:read', p),
  imageBase64: (p: any) => ipcRenderer.invoke('image:base64', p),
  promptReadFile: (path: any) => ipcRenderer.invoke('prompt:read-file', path),
  genOptions: () => ipcRenderer.invoke('gen:options'),
  genSettings: () => ipcRenderer.invoke('gen:settings'),
  genAccountKey: (id: any) => ipcRenderer.invoke('gen:account-key', id),
  genSave: (p: any) => ipcRenderer.invoke('gen:save', p),
  genTest: () => ipcRenderer.invoke('gen:test'),
  genRun: (p: any) => ipcRenderer.invoke('gen:run', p),
  // 生图队列控制：取消在飞生成 / 暂停张与张之间的推进（不是打断单张采样）。
  genCancel: () => ipcRenderer.invoke('gen:cancel'),
  genPause: (paused: any) => ipcRenderer.invoke('gen:pause', paused),
  // 生成进度回推：返回取消订阅函数，渲染层卸载/换页时不会留下监听器。
  onGenProgress: (cb: (evt: any) => void) => {
    const listener = (_e: unknown, evt: any) => cb(evt);
    ipcRenderer.on('gen:progress', listener);
    return () => ipcRenderer.removeListener('gen:progress', listener);
  },
  // 余额 / 免费额度刷新（测试连接、生成完成）后主进程推给所有窗口，顶栏据此更新剩余 Anlas。
  onGenSubscription: (cb: (sub: any) => void) => {
    const listener = (_e: unknown, sub: any) => cb(sub);
    ipcRenderer.on('gen:subscription', listener);
    return () => ipcRenderer.removeListener('gen:subscription', listener);
  },
  genHistory: () => ipcRenderer.invoke('gen:history'),
  genHistoryStamp: () => ipcRenderer.invoke('gen:history-stamp'),
  genRecord: (id: any) => ipcRenderer.invoke('gen:record', id),
  genHistoryPatch: (p: any) => ipcRenderer.invoke('gen:history-patch', p),
  genHistoryPatchMany: (p: any) => ipcRenderer.invoke('gen:history-patch-many', p),
  genHistoryRemoveImages: (t: any) => ipcRenderer.invoke('gen:history-remove-images', t),
  genConvertCommit: () => ipcRenderer.invoke('gen:convert-commit'),
  // 历史网格缩略图：主进程缩放并缓存，渲染层只拿缓存文件地址。
  genThumb: (rel: any) => ipcRenderer.invoke('gen:thumb', rel),
  genSaveHistory: (h: any) => ipcRenderer.invoke('gen:save-history', h),
  genDelete: (id: any) => ipcRenderer.invoke('gen:delete', id),
  genDeleteMany: (ids: any) => ipcRenderer.invoke('gen:delete-many', ids),
  genOpenFolder: () => ipcRenderer.invoke('gen:open-folder'),
  genShowInFolder: (rel: any) => ipcRenderer.invoke('gen:show-in-folder', rel),
  genQuote: (p: any) => ipcRenderer.invoke('gen:quote', p),
  genExportZip: (ids: any) => ipcRenderer.invoke('gen:export-zip', ids),
  genBackupExport: (items: any, mode: any) => ipcRenderer.invoke('gen:backup-export', items, mode),
  genConvertIndex: () => ipcRenderer.invoke('gen:convert-index'),
  genCopyImage: (f: any) => ipcRenderer.invoke('gen:copy-image', f),
  // AI 创作（阶段 1）：服务商配置与真实连接测试。密钥只在主进程解密，渲染层只拿 hasKey / 尾号。
  aiProviders: () => ipcRenderer.invoke('ai:providers'),
  aiProviderSave: (p: any) => ipcRenderer.invoke('ai:provider-save', p),
  aiProviderTest: (p: any) => ipcRenderer.invoke('ai:provider-test', p),
  aiProviderDelete: (id: any) => ipcRenderer.invoke('ai:provider-delete', id),
  aiModelSave: (m: any) => ipcRenderer.invoke('ai:model-save', m),
  aiModelDelete: (id: any) => ipcRenderer.invoke('ai:model-delete', id),
  aiRouteSave: (r: any) => ipcRenderer.invoke('ai:route-save', r),
  // 预设（S2.2）：系统预设随包只读，用户预设可增删改克隆回滚。
  aiPresets: () => ipcRenderer.invoke('ai:presets'),
  aiPresetSave: (p: any) => ipcRenderer.invoke('ai:preset-save', p),
  aiPresetDelete: (id: any) => ipcRenderer.invoke('ai:preset-delete', id),
  aiPresetClone: (p: any) => ipcRenderer.invoke('ai:preset-clone', p),
  aiPresetRestore: (p: any) => ipcRenderer.invoke('ai:preset-restore', p),
  // 会话与对话（S1.6 + S2.3/S2.5）。流式增量走 ai:event，渲染层按 seq 去重。
  aiSessions: () => ipcRenderer.invoke('ai:sessions'),
  aiSession: (id: any) => ipcRenderer.invoke('ai:session', id),
  aiSessionNew: (p: any) => ipcRenderer.invoke('ai:session-new', p),
  aiSessionPatch: (p: any) => ipcRenderer.invoke('ai:session-patch', p),
  aiSessionDelete: (id: any) => ipcRenderer.invoke('ai:session-delete', id),
  aiRefAdd: (p: any) => ipcRenderer.invoke('ai:ref-add', p),
  aiRefRemove: (p: any) => ipcRenderer.invoke('ai:ref-remove', p),
  aiSend: (p: any) => ipcRenderer.invoke('ai:send', p),
  aiCancel: (p: any) => ipcRenderer.invoke('ai:cancel', p),
  // P3：提案写回与授权生图（一次性票据）。gen:changed 用于生成页重读设置/历史。
  aiProposalApply: (p: any) => ipcRenderer.invoke('ai:proposal-apply', p),
  aiProposalReject: (p: any) => ipcRenderer.invoke('ai:proposal-reject', p),
  aiActionIssue: (p: any) => ipcRenderer.invoke('ai:action-issue', p),
  aiActionClaim: (p: any) => ipcRenderer.invoke('ai:action-claim', p),
  aiActionResult: (p: any) => ipcRenderer.invoke('ai:action-result', p),
  onGenChanged: (cb: (evt: any) => void) => {
    const listener = (_e: unknown, evt: any) => cb(evt);
    ipcRenderer.on('gen:changed', listener);
    return () => ipcRenderer.removeListener('gen:changed', listener);
  },
  onAiEvent: (cb: (evt: any) => void) => {
    const listener = (_e: unknown, evt: any) => cb(evt);
    ipcRenderer.on('ai:event', listener);
    return () => ipcRenderer.removeListener('ai:event', listener);
  },
  trashImages: (rel: any) => ipcRenderer.invoke('images:trash', rel), trashImagesMany: (rels: any) => ipcRenderer.invoke('images:trash-many', rels),
  trashRestore: (trash: any, rel: any) => ipcRenderer.invoke('trash:restore', trash, rel),
  filePath: (file: any) => webUtils.getPathForFile(file)
});
