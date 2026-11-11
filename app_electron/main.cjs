const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const parser = require('./prompt-parser.cjs');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const SORT_MODES = ['manual', 'name_asc', 'name_desc', 'weight_desc', 'weight_asc', 'shuffle'];
const CATEGORY_DEFS = new Map(parser.CATEGORY_TREE.map(item => [item.key, item]));
let win;
let rootDir;
let groups = {};
let migrated = false;
function logError(error) {
  const message = error?.stack || String(error);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'artist-manager-startup.log'), `${new Date().toISOString()}\n${message}\n\n`, 'utf8'); } catch {}
}
const dataPath = () => path.join(rootDir, 'artist_group_tags.json');
const imageRoot = () => path.join(rootDir, 'images');
const safeName = (s, max = 40) => {
  let name = String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[ .]+$/g, '') || 'unnamed';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  if (name.length > max) name = `${name.slice(0, max - 7).trim()}_${crypto.createHash('md5').update(s).digest('hex').slice(0, 6)}`;
  return name;
};
const uniqueDir = (parent, base) => { let p = path.join(parent, base), i = 2; while (fs.existsSync(p)) p = path.join(parent, `${base}_${i++}`); return p; };
function normalizeLabels(labels) {
  if (typeof labels === 'string') labels = labels.split(/[,，;；]/);
  if (!Array.isArray(labels)) return [];
  return [...new Set(labels.map(x => String(x).trim().replace(/^#/, '')).filter(Boolean))];
}
function ensureCategory(key) {
  const def = CATEGORY_DEFS.get(key);
  const parent = key.includes('/') ? key.slice(0, key.indexOf('/')) : null;
  if (groups[key] && typeof groups[key] === 'object') {
    groups[key].category = true;
    if (parent && !groups[key].parent) groups[key].parent = parent;
    if (def && !groups[key].layout) groups[key].layout = def.layout;
    return groups[key];
  }
  groups[key] = { prefix: '', suffix: '', sort_mode: 'manual', dir: safeName(key.replaceAll('/', '_')), tags: [], category: true, layout: def ? def.layout : 'compact' };
  if (parent) groups[key].parent = parent;
  migrated = true;
  return groups[key];
}

// 把旧分组名收敛到需求里的分类体系。只做空组重命名/合并与画师两级化，不丢弃任何词条。
function migrateSchema() {
  const renames = [['质量标签', '画质'], ['动作姿势', '动作与姿势']];
  for (const [from, to] of renames) {
    if (!groups[from] || groups[to]) continue;
    groups[to] = groups[from]; delete groups[from]; migrated = true;
  }
  const merges = [['镜头', '构图与镜头'], ['构图', '构图与镜头'], ['外貌和身体', '人物与角色']];
  for (const [from, to] of merges) {
    if (!groups[from]) continue;
    const source = groups[from]; delete groups[from];
    if (groups[to]) groups[to].tags = [...(groups[to].tags || []), ...(source.tags || [])];
    else groups[to] = source;
    migrated = true;
  }
  ensureCategory('画师');
  for (const label of ['2D', '油画']) {
    if (!groups[label]) continue;
    const key = `画师/${label}`;
    const source = groups[label]; delete groups[label];
    if (groups[key]) groups[key].tags = [...(groups[key].tags || []), ...(source.tags || [])];
    else groups[key] = { ...source, parent: '画师', label, category: true, layout: 'cards' };
    migrated = true;
  }
  for (const key of parser.CATEGORY_KEYS) ensureCategory(key);
}

function normalize() {
  migrateSchema();
  const usedDirs = new Set();
  for (const [name, g] of Object.entries(groups)) {
    if (!g || typeof g !== 'object') { delete groups[name]; continue; }
    g.prefix ??= ''; g.suffix ??= ''; g.tags = Array.isArray(g.tags) ? g.tags : [];
    if (name.includes('/')) g.parent ??= name.slice(0, name.indexOf('/'));
    if (g.parent) g.label ??= name.slice(name.indexOf('/') + 1);
    if (g.category && !g.layout) g.layout = (CATEGORY_DEFS.get(name) || {}).layout || (g.parent ? 'cards' : 'compact');
    if (!SORT_MODES.includes(g.sort_mode)) g.sort_mode = 'manual';
    let dir = safeName(g.dir || name);
    const base = dir; let suffix = 2;
    while (usedDirs.has(dir.toLowerCase())) dir = `${base}_${suffix++}`;
    g.dir = dir; usedDirs.add(dir.toLowerCase());
    for (const t of g.tags) {
      if (!t || typeof t !== 'object') continue;
      t.folder ??= ''; const rawWeight = Number(t.weight); t.weight = Number.isFinite(rawWeight) ? Math.round(Math.min(10, Math.max(0, rawWeight)) * 100) / 100 : 1;
      t.link ??= ''; t.display_name ??= ''; t.labels = normalizeLabels(t.labels); t.note ??= '';
      delete t.category;
      if (t.img) { const old = path.resolve(rootDir, t.img); if (fs.existsSync(old) && fs.statSync(old).isFile()) { const folder = itemFolder(name, t); fs.copyFileSync(old, path.join(folder, path.basename(old))); } delete t.img; }
    }
  }
}
function save() {
  fs.mkdirSync(rootDir, { recursive: true });
  const tmp = `${dataPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(groups, null, 2), 'utf8'); fs.renameSync(tmp, dataPath());
}
function load() {
  fs.mkdirSync(imageRoot(), { recursive: true });
  let rawText = '';
  try {
    rawText = fs.readFileSync(dataPath(), 'utf8');
    const value = JSON.parse(rawText);
    groups = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    if (e.code !== 'ENOENT') { try { fs.copyFileSync(dataPath(), `${dataPath()}.bak`); } catch {} }
    groups = {};
  }
  migrated = false;
  normalize();
  // 分类迁移前留一份原始快照，避免改名/合并无法回退。
  if (migrated && rawText) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    try { fs.writeFileSync(`${dataPath()}.before-${stamp}.bak`, rawText, 'utf8'); } catch {}
  }
  save();
}
function groupDir(name) { const g = groups[name]; if (!g) throw new Error('分组不存在'); return path.join(imageRoot(), g.dir); }
function itemFolder(group, tag) {
  let folder = tag.folder ? path.resolve(rootDir, tag.folder) : '';
  if (folder && folder.startsWith(`${imageRoot()}${path.sep}`) && fs.existsSync(folder)) return folder;
  fs.mkdirSync(groupDir(group), { recursive: true });
  folder = uniqueDir(groupDir(group), safeName(tag.text)); fs.mkdirSync(folder, { recursive: true });
  tag.folder = path.relative(rootDir, folder).replaceAll('\\', '/'); return folder;
}
function sortGroup(name) {
  const g = groups[name]; const mode = g.sort_mode;
  if (mode === 'name_asc' || mode === 'name_desc') g.tags.sort((a,b) => (a.display_name || a.text).localeCompare(b.display_name || b.text) * (mode === 'name_asc' ? 1 : -1));
  if (mode === 'weight_asc' || mode === 'weight_desc') g.tags.sort((a,b) => (a.weight-b.weight) * (mode === 'weight_asc' ? 1 : -1));
  if (mode === 'shuffle') g.tags.sort((a,b) => crypto.createHash('sha256').update(`${name}\0${a.text}\0${a.link}\0${a.weight}`).digest('hex').localeCompare(crypto.createHash('sha256').update(`${name}\0${b.text}\0${b.link}\0${b.weight}`).digest('hex')));
}
function snapshot() { return { groups, rootDir }; }
function createWindow() {
  win = new BrowserWindow({ width: 1500, height: 920, minWidth: 1120, minHeight: 650, title: '画师串管理器', backgroundColor: '#0b1117', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on('did-fail-load', (_event, code, description, url) => { const error = new Error(`Renderer load failed (${code}): ${description}; ${url}`); logError(error); dialog.showErrorBox('画师串管理器启动失败', error.message); });
  win.webContents.on('console-message', (_event, details) => { if (details.level >= 2) logError(new Error(`Renderer: ${details.message} (${details.sourceId}:${details.lineNumber})`)); });
  win.loadFile(path.join(__dirname, 'index.html'));
}
process.on('uncaughtException', error => { logError(error); dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error)); });
// 数据放在 userData 下，与打包目录分离：重新打包不会连带删掉词库和图片。开发态另用一个隔离目录。
if (!app.isPackaged) app.setPath('userData', path.join(__dirname, '.dev-data'));
function migrateLegacyData(target) {
  const candidates = [
    app.isPackaged ? path.dirname(app.getPath('exe')) : '',
    path.join(__dirname, '..', 'artist_manager'),
    path.join(__dirname, 'data')
  ].filter(Boolean);
  const source = candidates.find(dir => { try { return fs.existsSync(path.join(dir, 'artist_group_tags.json')); } catch { return false; } });
  if (!source) return null;
  fs.mkdirSync(target, { recursive: true });
  for (const name of ['artist_group_tags.json', 'artist_combo_history.json', 'prompt_imports.json']) {
    const file = path.join(source, name);
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(target, name));
  }
  const images = path.join(source, 'images');
  if (fs.existsSync(images)) fs.cpSync(images, path.join(target, 'images'), { recursive: true });
  return source;
}
app.whenReady().then(() => {
  rootDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(rootDir, { recursive: true });
  if (!fs.existsSync(path.join(rootDir, 'artist_group_tags.json'))) migrateLegacyData(rootDir);
  load(); createWindow(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
}).catch(error => { logError(error); dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error)); app.quit(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('data:snapshot', () => snapshot());
ipcMain.handle('groups:save', (_e, next) => { groups = next; normalize(); save(); return snapshot(); });
ipcMain.handle('groups:delete', (_e, name) => {
  const dir = path.resolve(groupDir(name)); if (dir.startsWith(`${imageRoot()}${path.sep}`)) fs.rmSync(dir, { recursive: true, force: true });
  delete groups[name]; save(); return snapshot();
});
ipcMain.handle('images:files', async (_e, multiple = true) => {
  const result = await dialog.showOpenDialog(win, { properties: multiple ? ['openFile','multiSelections'] : ['openFile'], filters: [{ name: '图片', extensions: [...IMAGE_EXTS].map(x => x.slice(1)) }] }); return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('images:import', (_e, group, tag, files) => {
  const folder = itemFolder(group, tag); let count = 0;
  for (const src of files) { if (!IMAGE_EXTS.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) continue; let target = path.join(folder, path.basename(src)), i = 1; while (fs.existsSync(target)) target = path.join(folder, `${path.parse(src).name}_${i++}${path.extname(src)}`); if (path.resolve(src) !== path.resolve(target)) { fs.copyFileSync(src, target); count++; } }
  save(); return { count, folder: tag.folder };
});
ipcMain.handle('images:first', (_e, rel) => { if (!rel) return null; const folder = path.resolve(rootDir, rel); if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(folder)) return null; const file = fs.readdirSync(folder).filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase())).sort()[0]; return file ? pathToFileURL(path.join(folder,file)).href : null; });
ipcMain.handle('images:clear', (_e, rel) => { if (rel) { const folder = path.resolve(rootDir,rel); if (folder.startsWith(`${imageRoot()}${path.sep}`)) fs.rmSync(folder,{recursive:true,force:true}); } return true; });
ipcMain.handle('images:move', (_e, rel, targetGroup, copy) => { if (!rel || !groups[targetGroup]) return ''; const src=path.resolve(rootDir,rel); if(!src.startsWith(`${imageRoot()}${path.sep}`)||!fs.existsSync(src))return ''; const parent=groupDir(targetGroup);fs.mkdirSync(parent,{recursive:true});const dst=uniqueDir(parent,path.basename(src));if(copy)fs.cpSync(src,dst,{recursive:true});else fs.renameSync(src,dst);return path.relative(rootDir,dst).replaceAll('\\','/'); });
ipcMain.handle('dialog:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON 数据', extensions: ['json'] }] });
  if (r.canceled) return null;
  const sourcePath = r.filePaths[0];
  const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8').replace(/^\uFEFF/, ''));
  const incoming = raw?.groups && typeof raw.groups === 'object' ? raw.groups : raw;
  let addedGroups = 0, addedTags = 0;
  for (const [base, old] of Object.entries(incoming || {})) {
    if (!old || !Array.isArray(old.tags)) continue;
    let name = base.trim() || '导入分组', i = 2;
    while (groups[name]) name = `${base}（导入 ${i++}）`;
    groups[name] = { prefix: old.prefix || '', suffix: old.suffix || '', sort_mode: 'manual', dir: safeName(name), tags: [] };
    const tags = [];
    for (const oldTag of old.tags) {
      if (!(typeof oldTag === 'string' || oldTag?.text)) continue;
      const sourceTag = typeof oldTag === 'string' ? { text: oldTag } : oldTag;
      const tag = { ...sourceTag, text: String(sourceTag.text).trim(), weight: Number(sourceTag.weight) || 1,
        link: sourceTag.link || '', display_name: sourceTag.display_name || '', labels: normalizeLabels(sourceTag.labels),
        note: sourceTag.note || '', folder: '' };
      const assetRel = sourceTag.folder || sourceTag.img || '';
      if (assetRel) {
        let asset = path.resolve(path.dirname(sourcePath), assetRel);
        if (!fs.existsSync(asset)) asset = path.resolve(rootDir, assetRel);
        if (fs.existsSync(asset)) {
          const target = itemFolder(name, tag);
          if (fs.statSync(asset).isDirectory()) {
            for (const file of fs.readdirSync(asset)) if (IMAGE_EXTS.has(path.extname(file).toLowerCase())) {
              const dest = path.join(target, path.basename(file)); if (!fs.existsSync(dest)) fs.copyFileSync(path.join(asset, file), dest);
            }
          } else if (IMAGE_EXTS.has(path.extname(asset).toLowerCase())) {
            const dest = path.join(target, path.basename(asset)); if (!fs.existsSync(dest)) fs.copyFileSync(asset, dest);
          }
        }
      }
      tags.push(tag);
    }
    groups[name].tags = tags;
    addedGroups++; addedTags += tags.length;
  }
  save(); return { addedGroups, addedTags, snapshot: snapshot() };
});
ipcMain.handle('dialog:export', async () => { const r=await dialog.showSaveDialog(win,{defaultPath:'artist_group_tags.json',filters:[{name:'JSON 数据',extensions:['json']}]}); if(r.canceled)return false; fs.writeFileSync(r.filePath,JSON.stringify(groups,null,2),'utf8'); return true; });
ipcMain.handle('dialog:open-folder', (_e, rel) => { if (!rel) return; const p=path.resolve(rootDir,rel); if(p.startsWith(`${imageRoot()}${path.sep}`)&&fs.existsSync(p))shell.openPath(p); });
ipcMain.handle('dialog:open-link', (_e,url) => { if(/^https?:\/\//i.test(url))shell.openExternal(url); });
ipcMain.handle('clipboard:write', (_e,text) => clipboard.writeText(text));
ipcMain.handle('window:topmost', (_e,value) => win?.setAlwaysOnTop(Boolean(value)));
ipcMain.handle('store:root', () => rootDir);
ipcMain.handle('history:load', () => { try { return JSON.parse(fs.readFileSync(path.join(rootDir,'artist_combo_history.json'),'utf8')); } catch { return []; } });
ipcMain.handle('history:save', (_e, items) => { const p=path.join(rootDir,'artist_combo_history.json'), tmp=`${p}.tmp`; fs.writeFileSync(tmp,JSON.stringify(items,null,2),'utf8'); fs.renameSync(tmp,p); return true; });

const importsPath = () => path.join(rootDir, 'prompt_imports.json');
function readImports() { try { const value = JSON.parse(fs.readFileSync(importsPath(), 'utf8')); return Array.isArray(value) ? value : []; } catch { return []; } }
function cleanWeight(value) { const n = Number(value); return Number.isFinite(n) ? Math.round(Math.min(10, Math.max(0, n)) * 100) / 100 : 1; }
function writeJsonFile(file, data) { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, file); }

ipcMain.handle('prompt:parse', (_e, text) => parser.parsePrompt(text));
// 入库：词条按用户确认的分类写入，同时把整段原始提示词留档到「整合串」。
ipcMain.handle('prompt:commit', (_e, payload) => {
  const data = payload && typeof payload === 'object' ? payload : {};
  const raw = String(data.raw || '');
  const name = String(data.name || '').trim();
  const list = Array.isArray(data.entries) ? data.entries : [];
  const created = new Date().toLocaleString('zh-CN', { hour12: false });
  const affected = new Map();
  let added = 0, skipped = 0;
  for (const item of list) {
    const text = String(item && item.text || '').trim();
    const target = String(item && item.target || '');
    if (!text || !groups[target]) { skipped++; continue; }
    groups[target].tags.push({ text, weight: cleanWeight(item.weight), link: '', folder: '', display_name: '', labels: item.section ? [String(item.section)] : [], note: '' });
    affected.set(target, (affected.get(target) || 0) + 1);
    added++;
  }
  let mergeSaved = false;
  if (raw.trim()) {
    ensureCategory(parser.MERGE_STRING);
    groups[parser.MERGE_STRING].tags.push({ text: raw, weight: 1, link: '', folder: '', display_name: name || raw.slice(0, 24), labels: ['导入'], note: `${added} 条 · ${created}` });
    mergeSaved = true;
  }
  save();
  const record = { id: Date.now(), created, name, raw, count: added, skipped, mergeSaved, breakdown: Object.fromEntries(affected) };
  const imports = readImports();
  imports.unshift(record);
  writeJsonFile(importsPath(), imports.slice(0, 200));
  return { added, skipped, created, mergeSaved, breakdown: record.breakdown };
});
ipcMain.handle('prompt:imports', () => readImports());
