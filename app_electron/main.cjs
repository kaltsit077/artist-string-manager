const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, net, safeStorage, Menu } = require('electron');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const parser = require('./prompt-parser.cjs');
const dictionary = require('./tag-dictionary.cjs');
const pngMeta = require('./png-metadata.cjs');
const nai = require('./nai-api.cjs');
const translationService = require('./translation-service.cjs');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const SORT_MODES = ['asc', 'desc', 'uses', 'fav'];
// 旧版排序模式迁移：只保留正序 / 倒序 / 使用次数 / 我的偏好。
const SORT_ALIASES = { manual: 'asc', name_asc: 'asc', name_desc: 'desc', weight_asc: 'asc', weight_desc: 'desc', shuffle: 'asc' };
const CATEGORY_DEFS = new Map(parser.CATEGORY_TREE.map(item => [item.key, item]));
let win;
let quickPaletteWin;
let rootDir;
let groups = {};
let sections = [];
let migrated = false;
let dict = dictionary.empty();
let dictMeta = { loaded: false, count: 0, source: '', fileName: '', importedAt: '', format: '' };
let translationKey = '';
const translationSettingsPath = () => path.join(rootDir, 'translation-settings.json');
function loadTranslationSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(translationSettingsPath(), 'utf8'));
    if (settings.apiKey && safeStorage.isEncryptionAvailable()) translationKey = safeStorage.decryptString(Buffer.from(settings.apiKey, 'base64'));
  } catch { translationKey = ''; }
}
function saveTranslationSettings(apiKey) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法安全保存 API Key');
  translationKey = String(apiKey || '').trim();
  fs.mkdirSync(rootDir, { recursive: true });
  writeJsonFile(translationSettingsPath(), { provider: 'google-cloud', apiKey: translationKey ? safeStorage.encryptString(translationKey).toString('base64') : '' });
}

function logError(error) {
  const message = error?.stack || String(error);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'artist-manager-startup.log'), `${new Date().toISOString()}\n${message}\n\n`, 'utf8'); } catch {}
}
const dataPath = () => path.join(rootDir, 'artist_group_tags.json');
const sectionsPath = () => path.join(rootDir, 'sections.json');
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
  groups[key] = { prefix: '', suffix: '', sort_mode: 'asc', dir: safeName(key.replaceAll('/', '_')), tags: [], category: true, layout: def ? def.layout : 'compact' };
  if (parent) groups[key].parent = parent;
  migrated = true;
  return groups[key];
}

// 合并两个分组：同名（规范化后）词条去重，图片路径保持原样，避免导入后重复。
function mergeGroups(target, source) {
  if (target === source || !groups[target] || !groups[source]) return;
  const seen = new Set((groups[target].tags || []).map(tag => parser.normalizeTextKey(tag.text)));
  for (const tag of groups[source].tags || []) {
    const key = parser.normalizeTextKey(tag.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    groups[target].tags.push(tag);
  }
  delete groups[source];
  migrated = true;
}

// 把旧分组名收敛到需求里的分类体系；目标已存在时合并去重，不再跳过。
function migrateSchema(seedCategories = false) {
  if (seedCategories) for (const key of parser.CATEGORY_KEYS) ensureCategory(key);
  // 折叠重复段（2D/2D/油画 → 2D/油画），并让 key 与 parent/label 保持一致。
  for (const name of Object.keys(groups)) {
    const parts = name.split('/');
    const fixed = parts.filter((part, index) => index === 0 || part !== parts[index - 1]).join('/');
    if (!fixed || fixed === name) continue;
    if (groups[fixed]) mergeGroups(fixed, name);
    else { groups[fixed] = groups[name]; delete groups[name]; migrated = true; }
  }
  for (const [name, group] of Object.entries(groups)) {
    if (!group) continue;
    if (name.includes('/')) {
      group.parent = name.slice(0, name.lastIndexOf('/'));
      group.label = name.slice(name.lastIndexOf('/') + 1);
    } else if (group.parent) { delete group.parent; delete group.label; migrated = true; }
  }
  // 自己当自己父级的坏数据（会导致侧栏出现「画师 / 画师」两层）。
  for (const [name, group] of Object.entries(groups)) {
    if (group && group.parent === name) { delete group.parent; delete group.label; group.category = true; migrated = true; }
  }
  for (const [from, to] of [['质量标签', '画质'], ['动作姿势', '动作与姿势'], ['镜头', '构图与镜头'], ['构图', '构图与镜头'], ['外貌和身体', '人物与角色']]) {
    if (!groups[from]) continue;
    if (groups[to]) mergeGroups(to, from);
    else { groups[to] = groups[from]; delete groups[from]; migrated = true; }
  }
  // 导入旧数据时产生的「X（导入 N）」并回 X。
  for (const name of Object.keys(groups)) {
    const match = name.match(/^(.+?)（导入 \d+）$/);
    if (match && groups[match[1]]) mergeGroups(match[1], name);
  }
  // 自己套自己的子分组（如 画师/画师）并回父级。
  for (const name of Object.keys(groups)) {
    const parts = name.split('/');
    if (parts.length === 2 && parts[0] === parts[1]) mergeGroups(parts[0], name);
  }
  for (const label of ['2D', '油画']) {
    if (!groups[label] || !groups['画师']) continue;
    const key = `画师/${label}`;
    if (groups[key]) { mergeGroups(key, label); continue; }
    const source = groups[label]; delete groups[label];
    groups[key] = { ...source, parent: '画师', label, category: true, layout: 'cards' };
    migrated = true;
  }
  // 旧的两层画师分组（2D/油画、2D/xxx、油画/xxx）并回画师子分类。
  for (const name of Object.keys(groups)) {
    if (name.startsWith('画师/')) continue;
    const [head, second] = name.split('/');
    if (head === '2D' && second === '油画') {
      if (groups['画师/油画']) mergeGroups('画师/油画', name);
      else if (groups['画师']) { const source = groups[name]; delete groups[name]; groups['画师/油画'] = { ...source, parent: '画师', label: '油画' }; migrated = true; }
    } else if (head === '2D' && second && groups['画师/2D']) mergeGroups('画师/2D', name);
    else if (head === '油画' && second && groups['画师/油画']) mergeGroups('画师/油画', name);
  }
  // 父分类自己挂着词条时，并进第一个子分类，避免侧栏为了它多出一层。
  for (const [name, group] of Object.entries(groups)) {
    if (!group || !(group.tags || []).length) continue;
    const children = Object.keys(groups).filter(key => groups[key].parent === name);
    if (!children.length) continue;
    const target = groups[children[0]];
    target.tags = target.tags || [];
    const seen = new Set(target.tags.map(tag => parser.normalizeTextKey(tag.text)));
    for (const tag of group.tags) {
      const key = parser.normalizeTextKey(tag.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      target.tags.push(tag);
    }
    group.tags = [];
    migrated = true;
  }
}

function normalize(seedCategories = false) {
  migrateSchema(seedCategories);
  const usedDirs = new Set();
  for (const [name, g] of Object.entries(groups)) {
    if (!g || typeof g !== 'object') { delete groups[name]; continue; }
    g.prefix ??= ''; g.suffix ??= ''; g.tags = Array.isArray(g.tags) ? g.tags : [];
    // 旧版曾把 <画风> / ＜画师＞ 这类段落标记当成 tag 入库，启动时清掉。
    const beforeClean = g.tags.length;
    g.tags = g.tags.filter(tag => !(tag && typeof tag === 'object' && parser.isSectionMarker(tag.text)));
    if (g.tags.length !== beforeClean) migrated = true;
    // 画师分组的 artist: 由分组前缀统一输出，词条名不再保留；旧数据在这里就地清洗。
    const artistGroup = name.startsWith('画师') || /artist/i.test(g.prefix || '') || /artist/i.test(g.suffix || '');
    if (artistGroup) {
      for (const t of g.tags) {
        if (!t || typeof t.text !== 'string') continue;
        const m = t.text.match(/^\s*artist\s*[:：]\s*(.+)$/i);
        if (m) { t.text = m[1].trim(); migrated = true; }
      }
      // 去掉 artist: 后可能出现同名副本，合并成一条，别让清洗制造重复。
      const seen = new Map();
      const kept = [];
      for (const t of g.tags) {
        if (!t || typeof t !== 'object') continue;
        const key = String(t.text || '').trim().toLowerCase();
        const prev = key ? seen.get(key) : null;
        if (!key || !prev) { if (key) seen.set(key, t); kept.push(t); continue; }
        if (!prev.folder && t.folder) prev.folder = t.folder;
        if (!prev.note && t.note) prev.note = t.note;
        if (!prev.display_name && t.display_name) prev.display_name = t.display_name;
        if (!prev.link && t.link) prev.link = t.link;
        if (t.favorite) prev.favorite = true;
        if ((Number(t.uses) || 0) > (Number(prev.uses) || 0)) prev.uses = t.uses;
        migrated = true;
      }
      if (kept.length !== g.tags.length) g.tags = kept;
    }
    if (name.includes('/')) g.parent ??= name.slice(0, name.indexOf('/'));
    if (g.parent) g.label ??= name.slice(name.indexOf('/') + 1);
    if (g.category && !g.layout) g.layout = (CATEGORY_DEFS.get(name) || {}).layout || (g.parent ? 'cards' : 'compact');
    if (!SORT_MODES.includes(g.sort_mode)) g.sort_mode = SORT_ALIASES[g.sort_mode] || 'asc';
    let dir = safeName(g.dir || name);
    const base = dir; let suffix = 2;
    while (usedDirs.has(dir.toLowerCase())) dir = `${base}_${suffix++}`;
    g.dir = dir; usedDirs.add(dir.toLowerCase());
    for (const t of g.tags) {
      if (!t || typeof t !== 'object') continue;
      t.folder ??= '';
      const rawWeight = Number(t.weight);
      t.weight = Number.isFinite(rawWeight) ? Math.round(Math.min(10, Math.max(-10, rawWeight)) * 100) / 100 : 1;
      t.link ??= ''; t.display_name ??= ''; t.labels = normalizeLabels(t.labels); t.note ??= '';
      // 使用次数 = 点击「＋ 组合」成功加入组合的次数；收藏 = 我的偏好。
      const rawUses = Number(t.uses);
      t.uses = Number.isFinite(rawUses) && rawUses > 0 ? Math.floor(rawUses) : 0;
      t.favorite = Boolean(t.favorite);
      const note = String(t.note || '');
      // 旧版逐词翻译会留下「连衣裙ruff」这种半中半英说明，启动时用当前（含新词表/词典）的翻译覆盖。
      const mixedNote = /[\u4e00-\u9fff]/.test(note) && /[a-zA-Z]/.test(note);
      if ((!t.note || mixedNote) && !t.display_name && !name.startsWith('画师') && name !== parser.MERGE_STRING) {
        const autoZh = parser.translateTag(t.text, name, dict);
        if (autoZh && autoZh !== t.text) t.note = autoZh;
      }
      delete t.category;
      if (t.img) { const old = path.resolve(rootDir, t.img); if (fs.existsSync(old) && fs.statSync(old).isFile()) { const folder = itemFolder(name, t); fs.copyFileSync(old, path.join(folder, path.basename(old))); } delete t.img; }
    }
  }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
  }
  fs.writeFileSync(file, text, 'utf8');
}

function save() {
  writeJsonFile(dataPath(), groups);
}

// 目录是可自定义实体：{key,label}。key 稳定，改名只动 label；删除目录后其下分组变独立顶级。
function normalizeSections(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const key = safeName(item.key, 60);
    const label = String(item.label ?? key).trim().slice(0, 60) || key;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}
function loadSections() {
  let value = null;
  try { value = JSON.parse(fs.readFileSync(sectionsPath(), 'utf8')); } catch {}
  sections = normalizeSections(value) || parser.DEFAULT_SECTIONS.map(s => ({ ...s }));
  saveSections();
}
function saveSections() { writeJsonFile(sectionsPath(), sections); }

// 首次给没有 section 的顶级分组补归属（沿用旧 FOLDER_OF 名字映射），老数据外观不变。
// 未知名字的顶级分组保持无 section —— 它们会作为独立顶级分组显示，不再塞进「其他」。
function migrateGroupSections() {
  const legacy = {
    '画师': '画师',
    '画质': '画面与风格', '画风': '画面与风格', '肌肤与材质': '画面与风格', '光影': '画面与风格', '色彩': '画面与风格',
    '人物与角色': '主体与场景', '动作与姿势': '主体与场景', '服装': '主体与场景', '表情': '主体与场景', '背景': '主体与场景', '构图与镜头': '主体与场景',
    '其他': '其他与留档', '整合串': '其他与留档'
  };
  const keys = new Set(sections.map(s => s.key));
  for (const [name, group] of Object.entries(groups)) {
    if (!group || name.includes('/')) continue;
    if (group.section === undefined && legacy[name]) {
      group.section = legacy[name];
      migrated = true;
    }
    // 清掉指向已删除目录的归属，让它变回独立顶级分组。
    if (group.section && !keys.has(group.section)) { delete group.section; migrated = true; }
  }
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
  loadSections();
  const marker = path.join(rootDir, '.initialized');
  const seed = Object.keys(groups).length === 0 && !fs.existsSync(marker);
  normalize(seed);
  migrateGroupSections();
  try { fs.writeFileSync(marker, new Date().toISOString(), 'utf8'); } catch {}
  // 分类迁移前留一份原始快照，避免改名/合并无法回退。
  if (migrated && rawText) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    try { fs.writeFileSync(`${dataPath()}.before-${stamp}.bak`, rawText, 'utf8'); } catch {}
  }
  save();
  // 词典已存在时顺手把旧的半中半英说明替换成词典译名，用户不用重新导入。
  if (dict.size) annotateLibraryFromDictionary();
}

const dictionaryPath = () => path.join(rootDir, 'dictionary.json');
// 词典是用户自己导入的本地数据（D站 tag 5 万条左右），不随发布包分发。
function loadDictionary() {
  try {
    const raw = JSON.parse(fs.readFileSync(dictionaryPath(), 'utf8'));
    dict = dictionary.createApi(raw);
    dictMeta = {
      loaded: dict.size > 0,
      count: dict.size,
      source: raw?.source?.name || '',
      fileName: raw?.source?.fileName || '',
      importedAt: raw?.source?.importedAt || '',
      format: raw?.source?.format || ''
    };
  } catch {
    dict = dictionary.empty();
    dictMeta = { loaded: false, count: 0, source: '', fileName: '', importedAt: '', format: '' };
  }
}
// 导入词典后，把库里缺中文说明的词条补一遍；画师名不翻译。
// 旧版逐词拼出来的「连衣裙ruff」这类半中半英说明也会被词典译名覆盖。
function annotateLibraryFromDictionary() {
  if (!dict.size) return 0;
  const hasZh = value => /[\u4e00-\u9fff]/.test(String(value || ''));
  const mixed = value => hasZh(value) && /[a-zA-Z]/.test(String(value || ''));
  let filled = 0;
  for (const [name, g] of Object.entries(groups)) {
    if (name === parser.MERGE_STRING || name.startsWith('画师')) continue;
    for (const t of g.tags || []) {
      const zh = dict.zh(t.text);
      if (!zh || zh === t.text) continue;
      const current = String(t.note || '');
      if (current && hasZh(current) && !mixed(current)) continue;
      t.note = zh;
      filled++;
    }
  }
  if (filled) save();
  return filled;
}
function groupDir(name) { const g = groups[name]; if (!g) throw new Error('分组不存在'); return path.join(imageRoot(), g.dir); }
function itemFolder(group, tag) {
  let folder = tag.folder ? path.resolve(rootDir, tag.folder) : '';
  if (folder && folder.startsWith(`${imageRoot()}${path.sep}`) && fs.existsSync(folder)) return folder;
  fs.mkdirSync(groupDir(group), { recursive: true });
  folder = uniqueDir(groupDir(group), safeName(tag.text)); fs.mkdirSync(folder, { recursive: true });
  tag.folder = path.relative(rootDir, folder).replaceAll('\\', '/'); return folder;
}
function snapshot() { return { groups, rootDir, migrated, sections }; }
// 右键「粘贴/复制/剪切/全选」由应用菜单的编辑角色提供；没有应用菜单时在 Windows/Linux 上
// 输入框右键只有「检查」等项，粘贴不可用。这里补一份标准编辑菜单，保持原生粘贴可用。
function installEditMenu() {
  const template = [
    { role: 'editMenu' },
    ...(process.platform === 'darwin' ? [{ role: 'windowMenu' }] : []),
    { role: 'help', submenu: [{ label: '关于', role: 'about' }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
function createWindow() {
  win = new BrowserWindow({ width: 1500, height: 920, minWidth: 1120, minHeight: 650, title: '画师串管理器', backgroundColor: '#0b1117', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on('did-fail-load', (_event, code, description, url) => { const error = new Error(`Renderer load failed (${code}): ${description}; ${url}`); logError(error); dialog.showErrorBox('画师串管理器启动失败', error.message); });
  win.webContents.on('console-message', (_event, details) => { if (details.level >= 2) logError(new Error(`Renderer: ${details.message} (${details.sourceId}:${details.lineNumber})`)); });
  win.loadFile(path.join(__dirname, 'index.html'));
}
function openQuickPalette() {
  if (quickPaletteWin && !quickPaletteWin.isDestroyed()) {
    quickPaletteWin.show();
    quickPaletteWin.focus();
    return quickPaletteWin;
  }
  quickPaletteWin = new BrowserWindow({
    width: 520, height: 760, minWidth: 380, minHeight: 480,
    title: '提示词小窗', backgroundColor: '#181818', alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'quick-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  quickPaletteWin.on('closed', () => { quickPaletteWin = null; });
  quickPaletteWin.loadFile(path.join(__dirname, 'quick-palette.html'));
  return quickPaletteWin;
}
process.on('uncaughtException', error => { logError(error); dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error)); });
// 开发态把 userData 留作旧数据迁移源；正式数据放在 app 文件夹旁，便于便携使用。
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
function migrateUserData(target) {
  const source = path.join(app.getPath('userData'), 'data');
  if (path.resolve(source) === path.resolve(target) || !fs.existsSync(path.join(source, 'artist_group_tags.json'))) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source)) {
    const from = path.join(source, entry);
    const to = path.join(target, entry);
    if (!fs.existsSync(to)) fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
  }
  return true;
}

const singleInstance = typeof app.requestSingleInstanceLock === 'function' ? app.requestSingleInstanceLock() : true;
if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  app.whenReady().then(() => {
    // 开发版和项目内打包版共用项目根目录的 data 文件夹，避免每个 release 目录各自生成数据库。
    const projectRoot = app.isPackaged
      ? path.resolve(path.dirname(app.getPath('exe')), '..', '..')
      : path.resolve(__dirname, '..');
    rootDir = path.join(projectRoot, 'data');
    fs.mkdirSync(rootDir, { recursive: true });
    if (!fs.existsSync(path.join(rootDir, 'artist_group_tags.json')) && !migrateUserData(rootDir)) migrateLegacyData(rootDir);
    loadDictionary();
    loadGenSettings();
    loadTranslationSettings();
    pruneTrash();
    load(); installEditMenu(); createWindow(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  }).catch(error => { logError(error); dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error)); app.quit(); });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('data:snapshot', () => snapshot());
ipcMain.handle('sections:save', (_e, value) => {
  const normalized = normalizeSections(value);
  if (!normalized) throw new Error('目录数据无效');
  sections = normalized;
  saveSections();
  return snapshot();
});
ipcMain.handle('quick:groups-save', (event, next) => {
  if (!quickPaletteWin || event.sender !== quickPaletteWin.webContents) throw new Error('无权修改词库');
  if (!next || typeof next !== 'object' || Array.isArray(next) || JSON.stringify(next).length > 20_000_000) throw new Error('词库数据无效');
  groups = next; normalize(); save(); return snapshot();
});
ipcMain.handle('groups:save', (_e, next) => { groups = next; normalize(); save(); return snapshot(); });
// 删除不直接抹掉图片：先挪到 .trash，撤回时再挪回来。
const trashRoot = () => path.join(rootDir, '.trash');
function trashPath(rel) {
  const abs = path.resolve(rootDir, String(rel || ''));
  if (!abs.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(abs)) return '';
  const dest = path.join(trashRoot(), `${path.basename(abs)}-${Date.now()}`);
  fs.mkdirSync(trashRoot(), { recursive: true });
  fs.renameSync(abs, dest);
  return path.relative(rootDir, dest).replaceAll('\\', '/');
}
function restoreTrash(trashRel, rel) {
  const src = path.resolve(rootDir, String(trashRel || ''));
  const dst = path.resolve(rootDir, String(rel || ''));
  if (!src.startsWith(`${trashRoot()}${path.sep}`) || !dst.startsWith(`${imageRoot()}${path.sep}`)) return false;
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
  fs.renameSync(src, dst);
  return true;
}
function pruneTrash() {
  try {
    const dir = trashRoot();
    if (!fs.existsSync(dir)) return;
    const items = fs.readdirSync(dir).map(name => path.join(dir, name)).filter(item => { try { return fs.statSync(item).isDirectory(); } catch { return false; } });
    items.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const item of items.slice(30)) fs.rmSync(item, { recursive: true, force: true });
  } catch {}
}
ipcMain.handle('groups:delete', (_e, name) => {
  const dir = path.resolve(groupDir(name));
  const trash = dir.startsWith(`${imageRoot()}${path.sep}`) ? trashPath(path.relative(rootDir, dir)) : '';
  const saved = JSON.parse(JSON.stringify(groups[name] || {}));
  delete groups[name]; save();
  return { trash, group: saved };
});
// 批量进回收站（批量删除词条时用），返回 [{rel, trash}]。
ipcMain.handle('images:trash-many', (_e, rels = []) => (Array.isArray(rels) ? rels : []).map(rel => ({ rel, trash: trashPath(rel) })));
ipcMain.handle('images:trash', (_e, rel) => trashPath(rel));
ipcMain.handle('trash:restore', (_e, trashRel, rel) => restoreTrash(trashRel, rel));
ipcMain.handle('images:files', async (_e, multiple = true) => {
  const result = await dialog.showOpenDialog(win, { properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name: '图片', extensions: [...IMAGE_EXTS].map(x => x.slice(1)) }] }); return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('images:import', (_e, group, tag, files) => {
  const folder = itemFolder(group, tag); let count = 0; const imported = [];
  for (const src of Array.isArray(files) ? files : []) { if (!IMAGE_EXTS.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) continue; let target = path.join(folder, path.basename(src)), i = 1; while (fs.existsSync(target)) target = path.join(folder, `${path.parse(src).name}_${i++}${path.extname(src)}`); if (path.resolve(src) !== path.resolve(target)) { fs.copyFileSync(src, target); imported.push(path.basename(target)); count++; } }
  save(); return { count, folder: tag.folder, files: imported };
});
ipcMain.handle('images:set-preview', (_e, rel, fileName) => {
  if (!rel || typeof fileName !== 'string' || path.basename(fileName) !== fileName || !IMAGE_EXTS.has(path.extname(fileName).toLowerCase())) return false;
  const folder = path.resolve(rootDir, rel);
  if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(path.join(folder, fileName))) return false;
  const item = Object.values(groups).flatMap(group => group.tags || []).find(tag => tag.folder === rel);
  if (!item) return false;
  item.preview_file = fileName; save(); return true;
});
ipcMain.handle('images:first', (_e, rel, preferred) => { if (!rel) return null; const folder = path.resolve(rootDir, rel); if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(folder)) return null; const files = fs.readdirSync(folder).filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase())).sort(); const chosen = typeof preferred === 'string' && path.basename(preferred) === preferred && files.includes(preferred) ? preferred : files[0]; return chosen ? pathToFileURL(path.join(folder, chosen)).href : null; });
ipcMain.handle('images:clear', (_e, rel) => { if (rel) { const folder = path.resolve(rootDir, rel); if (folder.startsWith(`${imageRoot()}${path.sep}`)) fs.rmSync(folder, { recursive: true, force: true }); } return true; });
// 批量搬图：一次 IPC 处理多条，避免逐个 await 造成长时间等待。
ipcMain.handle('images:move-many', (_e, moves = []) => {
  const results = [];
  for (const move of Array.isArray(moves) ? moves : []) {
    const rel = String(move?.rel || '');
    const target = String(move?.target || '');
    if (!rel || !groups[target]) { results.push({ rel, moved: '' }); continue; }
    const src = path.resolve(rootDir, rel);
    if (!src.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(src)) { results.push({ rel, moved: '' }); continue; }
    const parent = groupDir(target);
    fs.mkdirSync(parent, { recursive: true });
    const dst = uniqueDir(parent, path.basename(src));
    fs.renameSync(src, dst);
    results.push({ rel, moved: path.relative(rootDir, dst).replaceAll('\\', '/') });
  }
  return results;
});
ipcMain.handle('images:move', (_e, rel, targetGroup, copy) => { if (!rel || !groups[targetGroup]) return ''; const src = path.resolve(rootDir, rel); if (!src.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(src)) return ''; const parent = groupDir(targetGroup); fs.mkdirSync(parent, { recursive: true }); const dst = uniqueDir(parent, path.basename(src)); if (copy) fs.cpSync(src, dst, { recursive: true }); else fs.renameSync(src, dst); return path.relative(rootDir, dst).replaceAll('\\', '/'); });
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
    groups[name] = { prefix: old.prefix || '', suffix: old.suffix || '', sort_mode: 'asc', dir: safeName(name), tags: [] };
    const tags = [];
    for (const oldTag of old.tags) {
      if (!(typeof oldTag === 'string' || oldTag?.text)) continue;
      const sourceTag = typeof oldTag === 'string' ? { text: oldTag } : oldTag;
      const tag = {
        ...sourceTag, text: String(sourceTag.text).trim(), weight: Number(sourceTag.weight) || 1,
        link: sourceTag.link || '', display_name: sourceTag.display_name || '', labels: normalizeLabels(sourceTag.labels),
        note: sourceTag.note || '', folder: ''
      };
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
ipcMain.handle('dialog:export', async () => { const r = await dialog.showSaveDialog(win, { defaultPath: 'artist_group_tags.json', filters: [{ name: 'JSON 数据', extensions: ['json'] }] }); if (r.canceled) return false; fs.writeFileSync(r.filePath, JSON.stringify(groups, null, 2), 'utf8'); return true; });
ipcMain.handle('dialog:open-folder', async (_e, rel) => { if (!rel) return false; const p = path.resolve(rootDir, rel); if (!p.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(p)) return false; return (await shell.openPath(p)) === ''; });
ipcMain.handle('dialog:open-link', (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(text));
ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.handle('window:topmost', (_e, value) => win?.setAlwaysOnTop(Boolean(value)));
ipcMain.handle('window:quick-open', () => { openQuickPalette(); return true; });
ipcMain.handle('window:quick-topmost', (event, value) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (senderWindow && senderWindow === quickPaletteWin && !senderWindow.isDestroyed()) senderWindow.setAlwaysOnTop(Boolean(value));
});
ipcMain.handle('store:root', () => rootDir);
ipcMain.handle('history:load', () => { try { return JSON.parse(fs.readFileSync(path.join(rootDir, 'artist_combo_history.json'), 'utf8')); } catch { return []; } });
ipcMain.handle('history:save', (_e, items) => { writeJsonFile(path.join(rootDir, 'artist_combo_history.json'), items); return true; });

// ===== 生图模块（独立数据目录 data/generate，独立 gen:* IPC） =====
const genRoot = () => path.join(rootDir, 'generate');
const genImages = () => path.join(genRoot(), 'images');
const genSettingsPath = () => path.join(genRoot(), 'settings.json');
const genHistoryPath = () => path.join(genRoot(), 'history.json');
let genSettings = { apiKey: '', model: 'nai-diffusion-5-full', endpoint: '' };
let genBusy = false;
function loadGenSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(genSettingsPath(), 'utf8'));
    genSettings = { apiKey: String(raw.apiKey || ''), model: String(raw.model || 'nai-diffusion-4-5-full'), endpoint: String(raw.endpoint || '') };
  } catch {
    genSettings = { apiKey: '', model: 'nai-diffusion-5-full', endpoint: '' };
  }
}
function genSettingsView() {
  return { hasKey: Boolean(genSettings.apiKey), model: genSettings.model, endpoint: genSettings.endpoint, keyTail: genSettings.apiKey.slice(-4) };
}
function readGenHistory() { try { const value = JSON.parse(fs.readFileSync(genHistoryPath(), 'utf8')); return Array.isArray(value) ? value : []; } catch { return []; } }
function writeGenHistory(list) { fs.mkdirSync(genRoot(), { recursive: true }); writeJsonFile(genHistoryPath(), list); }
function genHistoryWithUrls(list) {
  return list.map(record => ({
    ...record,
    images: (record.files || []).map(rel => ({ file: rel, url: pathToFileURL(path.join(rootDir, rel)).href }))
  }));
}

ipcMain.handle('gen:options', () => ({ models: nai.MODELS, samplers: nai.SAMPLERS, sizes: nai.SIZES }));
ipcMain.handle('gen:settings', () => genSettingsView());
ipcMain.handle('gen:save', (_e, payload = {}) => {
  if (payload.clearKey) genSettings.apiKey = '';
  else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) genSettings.apiKey = payload.apiKey.trim();
  if (typeof payload.model === 'string' && nai.MODELS.some(item => item.key === payload.model)) genSettings.model = payload.model;
  if (typeof payload.endpoint === 'string') genSettings.endpoint = payload.endpoint.trim();
  fs.mkdirSync(genRoot(), { recursive: true });
  writeJsonFile(genSettingsPath(), genSettings);
  return genSettingsView();
});
ipcMain.handle('gen:test', async () => { await nai.testConnection(genSettings); return true; });
ipcMain.handle('gen:history', () => genHistoryWithUrls(readGenHistory()));
ipcMain.handle('gen:open-folder', () => { fs.mkdirSync(genImages(), { recursive: true }); shell.openPath(genImages()); });
ipcMain.handle('gen:run', async (_e, payload = {}) => {
  if (genBusy) throw new Error('上一张还在生成，稍等一下');
  if (!genSettings.apiKey) throw new Error('先在「连接设置」里填 NovelAI API Key');
  const prompt = String(payload.prompt || '').trim();
  if (!prompt) throw new Error('提示词不能为空');
  genBusy = true;
  try {
    const options = { ...payload, prompt, model: payload.model || genSettings.model };
    const images = await nai.generate(options, genSettings);
    fs.mkdirSync(genImages(), { recursive: true });
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const id = `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
    const files = [];
    images.forEach((image, index) => {
      const name = `${id}_${index + 1}.png`;
      fs.writeFileSync(path.join(genImages(), name), image.data);
      files.push(path.relative(rootDir, path.join(genImages(), name)).replaceAll('\\', '/'));
    });
    const record = {
      id,
      createdAt: now.toLocaleString('zh-CN', { hour12: false }),
      model: options.model,
      prompt,
      negative: String(payload.negative || ''),
      params: {
        width: Number(payload.width) || 832, height: Number(payload.height) || 1216,
        steps: Number(payload.steps) || 28, scale: Number(payload.scale) || 5,
        sampler: String(payload.sampler || 'k_euler'), seed: Number(payload.seed) || 0, count: files.length
      },
      files
    };
    const history = readGenHistory();
    history.unshift(record);
    writeGenHistory(history.slice(0, 200));
    return { record: genHistoryWithUrls([record])[0], total: history.length };
  } finally {
    genBusy = false;
  }
});
ipcMain.handle('gen:delete', (_e, id) => {
  const history = readGenHistory();
  const record = history.find(item => item.id === id);
  if (!record) return false;
  for (const rel of record.files || []) {
    const abs = path.resolve(rootDir, rel);
    if (abs.startsWith(`${genRoot()}${path.sep}`)) { try { fs.unlinkSync(abs); } catch {} }
  }
  writeGenHistory(history.filter(item => item.id !== id));
  return true;
});

const importsPath = () => path.join(rootDir, 'prompt_imports.json');
function readImports() { try { const value = JSON.parse(fs.readFileSync(importsPath(), 'utf8')); return Array.isArray(value) ? value : []; } catch { return []; } }
function cleanWeight(value) { const n = Number(value); return Number.isFinite(n) ? Math.round(Math.min(10, Math.max(-10, n)) * 100) / 100 : 1; }

// 从 PNG 读提示词：NovelAI 的 Comment JSON 或 WebUI 的 parameters 文本。
ipcMain.handle('png:read', async (_e, chosenPath) => {
  let file = typeof chosenPath === 'string' ? chosenPath : '';
  if (!file) {
    const result = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'PNG 图片', extensions: ['png'] }] });
    if (result.canceled || !result.filePaths.length) return null;
    file = result.filePaths[0];
  }
  return { ...pngMeta.extract(fs.readFileSync(file)), fileName: path.basename(file) };
});
ipcMain.handle('prompt:read-file', (_e, filePath) => {
  const file = String(filePath || '');
  if (!/\.(txt|json|csv|prompt)$/i.test(file)) throw new Error('只支持 TXT、JSON、CSV 或 PROMPT 文本文件');
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('文本文件不能超过 2 MB');
  return { text: fs.readFileSync(file, 'utf8'), fileName: path.basename(file) };
});
// Danbooru 在线搜索 + 图片缓存：CDN 对 file:// 页面不认 referer，改由主进程带 Referer 拉取并缓存。
const danbooruCache = () => path.join(rootDir, 'cache', 'danbooru');
const DANBOORU_UA = 'artist-string-manager';
const DANBOORU_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const danbooruJsonHeaders = { 'User-Agent': DANBOORU_UA, Accept: 'application/json' };
const danbooruImageHeaders = { 'User-Agent': DANBOORU_UA, Referer: 'https://danbooru.donmai.us/', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
function danbooruImagePath(url) {
  const parsed = new URL(String(url));
  if (!/(^|\.)donmai\.us$/i.test(parsed.hostname)) throw new Error('不支持的图片域名');
  const hash = crypto.createHash('md5').update(parsed.href).digest('hex');
  const ext = (parsed.pathname.match(/\.(jpe?g|png|webp|gif)$/i) || [null, 'jpg'])[1].toLowerCase();
  return path.join(danbooruCache(), `${hash}.${ext}`);
}
// 通用网络请求：Chromium 网络栈（继承系统代理）和 Node fetch 互为兜底，失败时带底层原因。
async function fetchOnce(url, headers, timeoutMs = 20000, preferNode = false) {
  const failures = [];
  const nodeLoader = signal => fetch(url, { headers, signal });
  const netLoader = net && typeof net.fetch === 'function' ? signal => net.fetch(url, { headers, signal }) : null;
  const loaders = preferNode
    ? [nodeLoader, ...(netLoader ? [netLoader] : [])]
    : [...(netLoader ? [netLoader] : []), nodeLoader];
  for (const loader of loaders) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await loader(controller.signal);
    } catch (error) {
      const cause = error?.cause?.code || error?.cause?.message || '';
      failures.push(`${error?.name || 'Error'}${cause ? `:${cause}` : ''}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`网络请求失败（${failures.join(' → ') || '未知原因'}）`);
}
async function fetchDanbooru(url, headers, timeoutMs = 20000, preferNode = true) {
  return fetchOnce(url, headers, timeoutMs, preferNode);
}
ipcMain.handle('danbooru:search', async (_e, query, limit = 24) => {
  const q = String(query || '').trim().replace(/^artist\s*[:：]\s*/i, '').trim();
  if (!q) return [];
  const url = `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(q)}&limit=${Math.min(48, Number(limit) || 24)}`;
  const response = await fetchDanbooru(url, danbooruJsonHeaders, 12000);
  if (!response.ok) throw new Error(`Danbooru 返回 ${response.status}`);
  const posts = await response.json();
  return posts.filter(post => post.preview_file_url || post.large_file_url || post.file_url).map(post => ({
    id: post.id,
    preview: post.preview_file_url || post.large_file_url || post.file_url,
    // 列表缩略图用 sample（最长边 850），150px 预览放大后会很糊。
    thumb: post.large_file_url || post.file_url || post.preview_file_url,
    file: post.large_file_url || post.file_url || post.preview_file_url,
    url: `https://danbooru.donmai.us/posts/${post.id}`,
    artist: post.tag_string_artist || '',
    artistTags: (post.tag_string_artist || '').split(' ').filter(Boolean),
    copyrightTags: (post.tag_string_copyright || '').split(' ').filter(Boolean),
    characterTags: (post.tag_string_character || '').split(' ').filter(Boolean),
    generalTags: (post.tag_string_general || '').split(' ').filter(Boolean),
    metaTags: (post.tag_string_meta || '').split(' ').filter(Boolean),
    tagString: post.tag_string || '',
    width: post.image_width || 0,
    height: post.image_height || 0
  }));
});
async function ensureDanbooruImage(imageUrl) {
  const target = danbooruImagePath(imageUrl);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(danbooruCache(), { recursive: true });
    let response = await fetchDanbooru(String(imageUrl), danbooruImageHeaders, 30000, true);
    if (!response.ok && (response.status === 401 || response.status === 403)) {
      response = await fetchDanbooru(String(imageUrl), { ...danbooruImageHeaders, 'User-Agent': DANBOORU_BROWSER_UA }, 30000, true);
    }
    if (!response.ok) throw new Error(`图片下载失败 ${response.status}`);
    fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  }
  return target;
}
ipcMain.handle('danbooru:image', async (_e, imageUrl) => pathToFileURL(await ensureDanbooruImage(imageUrl)).href);
// 把 Danbooru 大图复制进指定词条的图片目录，作为预览图。
ipcMain.handle('danbooru:import', async (_e, payload = {}) => {
  const groupName = String(payload.group || '');
  const tagText = String(payload.tag?.text || '');
  const imageUrl = String(payload.url || '');
  if (!groups[groupName]) throw new Error('目标分组不存在');
  const item = (groups[groupName].tags || []).find(tag => parser.normalizeTextKey(tag.text) === parser.normalizeTextKey(tagText));
  if (!item) throw new Error('目标词条不存在');
  if (!imageUrl) throw new Error('没有可导入的图片');
  const source = await ensureDanbooruImage(imageUrl);
  const folder = itemFolder(groupName, item);
  const ext = path.extname(source) || '.jpg';
  const file = `${safeName(item.text, 24)}_danbooru${String(Date.now()).slice(-6)}${ext}`;
  let target = path.join(folder, file), index = 1;
  while (fs.existsSync(target)) target = path.join(folder, `${path.parse(file).name}_${index++}${ext}`);
  fs.copyFileSync(source, target);
  item.preview_file = path.basename(target);
  save();
  return { folder: item.folder, file: path.basename(target), count: 1 };
});

ipcMain.handle('dict:status', () => ({ ...dictMeta }));
ipcMain.handle('dict:lookup', (_e, texts) => (Array.isArray(texts) ? texts : []).map(text => dict.zh(String(text))));
ipcMain.handle('dict:search', (_e, query, limit) => dict.search(query, limit));
// 词典下载：GitHub raw 在国内经常连不上，按「CDN → 镜像 → 原站」多地址回退，net/Node 两种网络栈都试。
const DICT_DOWNLOAD_URLS = [
  'https://cdn.jsdelivr.net/gh/LBEILC/NovelAIPromptStudio@main/electron/data/dso-dictionary.json',
  'https://ghproxy.net/https://raw.githubusercontent.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json',
  'https://raw.gitmirror.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json',
  'https://raw.githubusercontent.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json'
];
async function downloadDictionaryFile() {
  const failures = [];
  for (const url of DICT_DOWNLOAD_URLS) {
    const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
    for (const preferNode of [false, true]) {
      try {
        const response = await fetchOnce(url, { 'User-Agent': 'artist-string-manager', Accept: 'application/json' }, 20000, preferNode);
        if (!response.ok) { failures.push(`${host} HTTP ${response.status}`); break; }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 1024) { failures.push(`${host} 内容过短（${buffer.length}B）`); break; }
        return { buffer, url, host };
      } catch (error) {
        failures.push(`${host}（${preferNode ? 'Node' : 'Chromium'}）：${error?.cause?.code || error?.cause?.message || error?.message || '失败'}`);
      }
    }
  }
  throw new Error(`下载失败，已尝试 ${DICT_DOWNLOAD_URLS.length} 个地址。${failures.slice(0, 8).join('；')}`);
}
// 词典自动下载：用户点开词典且本地没有时，主进程直接拉取并落盘，不需要手动导入。
ipcMain.handle('dict:download', async () => {
  const { buffer, url, host } = await downloadDictionaryFile();
  const parsed = dictionary.parse(dictionary.decodeBuffer(buffer), { fileName: 'dso-dictionary.json' });
  const importedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  writeJsonFile(dictionaryPath(), dictionary.serialize(parsed, { fileName: `dso-dictionary.json（自动下载 · ${host}）`, importedAt }));
  loadDictionary();
  const filled = annotateLibraryFromDictionary();
  return { ...dictMeta, filled, sourceUrl: url };
});
ipcMain.handle('dict:urls', () => DICT_DOWNLOAD_URLS.slice());
ipcMain.handle('dict:import', async (_e, chosenPath) => {
  let file = typeof chosenPath === 'string' ? chosenPath : '';
  if (!file) {
    const result = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: '词典文件', extensions: ['json', 'csv', 'txt'] }] });
    if (result.canceled || !result.filePaths.length) return null;
    file = result.filePaths[0];
  }
  const parsed = dictionary.parse(dictionary.decodeBuffer(fs.readFileSync(file)), { fileName: path.basename(file) });
  const importedAt = new Date().toLocaleString('zh-CN', { hour12: false });
  writeJsonFile(dictionaryPath(), dictionary.serialize(parsed, { fileName: path.basename(file), importedAt }));
  loadDictionary();
  const filled = annotateLibraryFromDictionary();
  return { ...dictMeta, filled };
});
ipcMain.handle('prompt:parse', (_e, text) => parser.parsePrompt(text, groups, dict));
ipcMain.handle('prompt:translate', (_e, text, cat = '') => ({
  zh: parser.translateTag(text, cat, dict),
  en: parser.translateToEn(text, dict)
}));
ipcMain.handle('translation:status', () => ({ configured: Boolean(translationKey), provider: 'Google Cloud Translation' }));
ipcMain.handle('translation:save', (_e, key) => { saveTranslationSettings(key); return { configured: Boolean(translationKey), provider: 'Google Cloud Translation' }; });
ipcMain.handle('translation:google', async (_e, texts) => {
  const fetchImpl = net?.fetch ? net.fetch.bind(net) : fetch;
  return translationService.translateGoogle(texts, translationKey, fetchImpl);
});
// 按分组批量修正译名：词典优先、Google 补漏、强制覆盖旧 note（不再因"已有说明"跳过）。
// 覆盖前整库备份，返回旧 note 快照供一键撤回。画师分组与整串不动。
ipcMain.handle('notes:retranslate', async (_e, groupName) => {
  const g = groups[groupName];
  if (!g || !Array.isArray(g.tags) || groupName.startsWith('画师') || groupName === parser.MERGE_STRING) throw new Error('该分组不支持批量修正译名');
  const tags = g.tags.filter(t => t && typeof t === 'object' && String(t.text || '').trim());
  if (!tags.length) return { changed: 0, byDictionary: 0, byGoogle: 0, backup: '', notes: {} };
  // 覆盖前备份整库（沿用现有 .bak 约定，pruneTrash 不管它，永久保留）。
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backup = `${dataPath()}.notes-${stamp}.bak`;
  try { fs.copyFileSync(dataPath(), backup); } catch (e) { throw new Error(`备份失败，已中止：${e.message}`); }
  const oldNotes = Object.fromEntries(tags.map(t => [t.text, String(t.note ?? '')]));
  const hasZh = value => /[\u4e00-\u9fff]/.test(String(value || ''));
  const results = new Array(tags.length).fill('');
  const pending = [];
  tags.forEach((t, i) => {
    const zh = String(dict?.zh?.(t.text) || '').trim();
    if (zh && zh !== t.text && hasZh(zh)) results[i] = zh;
    else pending.push(i);
  });
  let byDictionary = tags.length - pending.length;
  let byGoogle = 0;
  if (pending.length) {
    if (!translationKey) throw new Error('词典未覆盖的词需要 Google 翻译，但尚未配置密钥；请在「在线翻译设置」里配置后重试');
    const fetchImpl = net?.fetch ? net.fetch.bind(net) : fetch;
    let translated = [];
    for (let i = 0; i < pending.length; i += 128) translated.push(...await translationService.translateGoogle(pending.slice(i, i + 128).map(j => tags[j].text), translationKey, fetchImpl));
    pending.forEach((tagIndex, n) => { const zh = String(translated[n] || '').trim(); if (zh && zh !== tags[tagIndex].text && hasZh(zh)) { results[tagIndex] = zh; byGoogle++; } });
  }
  let changed = 0;
  tags.forEach((t, i) => { if (results[i] && results[i] !== String(t.note ?? '')) { t.note = results[i]; changed++; } });
  if (changed) save();
  return { changed, byDictionary, byGoogle, backup, notes: oldNotes };
});
// 撤回批量修正：只把备份里该分组各词条的 note 还原，不动备份之后的其它改动。
ipcMain.handle('notes:undo', (_e, { backup, group, notes }) => {
  if (!backup || typeof backup !== 'string' || !/^artist_group_tags\.json\.notes-\d+\.bak$/.test(path.basename(backup))) throw new Error('无效的备份文件');
  const abs = path.resolve(path.dirname(dataPath()), path.basename(backup));
  if (!abs.startsWith(`${path.dirname(dataPath())}${path.sep}`) || !fs.existsSync(abs)) throw new Error('备份文件不存在');
  const saved = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const g = groups[group];
  if (!g || !Array.isArray(g.tags) || !saved?.[group] || !notes || typeof notes !== 'object') throw new Error('撤回数据无效');
  // 以调用方传来的旧 note 为准还原（back up 里的同名字段也核对，防止备份被换）。
  let restored = 0;
  for (const t of g.tags) {
    if (!t || !Object.prototype.hasOwnProperty.call(notes, t.text)) continue;
    const old = notes[t.text];
    const inBackup = (saved[group].tags || []).find(x => x && x.text === t.text);
    if (!inBackup || String(inBackup.note ?? '') !== String(old)) continue;
    t.note = old;
    restored++;
  }
  if (restored) save();
  return { restored, snapshot: snapshot() };
});
// 入库：粘贴来的内容可以「只解析入库」「只留档整串」「两者都要」，由渲染层的两个勾选决定。
ipcMain.handle('prompt:commit', (_e, payload) => {
  const data = payload && typeof payload === 'object' ? payload : {};
  const raw = String(data.raw || '');
  const name = String(data.name || '').trim();
  const skipDuplicates = Boolean(data.skipDuplicates);
  const importEntries = data.importEntries !== false;
  const saveRaw = data.saveRaw !== false;
  const mode = ['merge', 'artist', 'tag'].includes(data.mode) ? data.mode : 'merge';
  const list = Array.isArray(data.entries) ? data.entries : [];
  const created = new Date().toLocaleString('zh-CN', { hour12: false });
  const affected = new Map();
  let added = 0, skipped = 0;
  for (const item of importEntries ? list : []) {
    let text = String(item && item.text || '').trim();
    const target = String(item && item.target || '');
    if (!text || !groups[target] || parser.isSectionMarker(text)) { skipped++; continue; }
    const g = groups[target];
    // 画师名只存名字本身：artist: 由分组前缀（或输出时）统一补，不再写进词条名。
    const isArtistTarget = String(target).startsWith('画师') || /artist/i.test(g.prefix || '') || /artist/i.test(g.suffix || '');
    if (isArtistTarget) {
      text = text.replace(/^\s*artist\s*[:：]\s*/i, '').trim();
      if (!text) { skipped++; continue; }
    }
    const w = cleanWeight(item.weight);
    const normKey = parser.normalizeTextKey(text);
    const existing = (g.tags || []).find(t => parser.normalizeTextKey(t.text) === normKey);
    if (skipDuplicates && existing) {
      if (!existing.note && item.zh && !target.startsWith('画师')) existing.note = String(item.zh).trim();
      skipped++;
      continue;
    }
    const zhNote = String(item.zh || '').trim() || (!target.startsWith('画师') ? parser.translateTag(text, target, dict) : '');
    g.tags.push({
      text,
      weight: w,
      link: '',
      folder: '',
      display_name: '',
      labels: item.section ? [String(item.section)] : [],
      note: target.startsWith('画师') ? '' : zhNote,
      uses: 0,
      favorite: false
    });
    affected.set(target, (affected.get(target) || 0) + 1);
    added++;
  }
  let mergeSaved = false;
  if (saveRaw && raw.trim()) {
    ensureCategory(parser.MERGE_STRING);
    const breakdownSummary = [...affected.entries()].map(([k, v]) => `${k.replace('画师/', '')} ${v}`).join(' · ');
    groups[parser.MERGE_STRING].tags.unshift({
      text: raw,
      weight: 1,
      link: '',
      folder: '',
      display_name: name || raw.replace(/\s+/g, ' ').slice(0, 28),
      labels: ['整串', list.length ? `${list.length}词` : '仅留档'],
      note: `${created}${breakdownSummary ? ` · ${breakdownSummary}` : list.length ? ` · 入库 ${added} 条` : ' · 仅留档，未解析'}`
    });
    mergeSaved = true;
  }
  save();
  const record = { id: Date.now(), created, name, raw, mode, count: added, skipped, importEntries, saveRaw, mergeSaved, breakdown: Object.fromEntries(affected) };
  // 只有真正的「粘贴/导入」才写导入历史；Danbooru 整组入库（raw 为空）不污染时间线。
  if (raw.trim()) {
    const imports = readImports();
    imports.unshift(record);
    writeJsonFile(importsPath(), imports.slice(0, 200));
  }
  return { added, skipped, created, mergeSaved, breakdown: record.breakdown };
});
ipcMain.handle('prompt:imports', () => readImports());






















