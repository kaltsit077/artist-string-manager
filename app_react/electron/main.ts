// 阶段 4 等价迁移：app_electron/main.cjs → TypeScript（单文件，结构不变）。
// 纪律：函数体与注释逐字保留；仅 import、路径常量（__dirname 变为 app_react/dist-electron）、
// 参数/动态对象补类型。严格禁止顺手优化或重构；代码去重留到阶段 7。
// 数据目录与旧版共用「项目根/data」，迁移前由脚本在副本上完成 migrateSchema 对照。

import { app, BrowserWindow, ipcMain, dialog, clipboard, shell, net, safeStorage, Menu, nativeImage } from 'electron';
import { PNG } from 'pngjs';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as parser from './lib/prompt-parser';
import * as dictionary from './lib/tag-dictionary';
import * as pngMeta from './lib/png-metadata';
import * as nai from './lib/nai-api';
import * as naiStream from './lib/nai-stream';
import * as genExtras from './lib/gen-extras';
import { ART_FONTS, artFontOf, isArtFontId } from './lib/art-fonts';
import * as zipWriter from './lib/zip-writer';
import * as imageSanitize from './lib/image-sanitize';
import * as translationService from './lib/translation-service';
import * as lineage from './lib/lineage';
import { registerAiIpc } from './ipc/ai';
import { registerCodexIpc } from './ipc/codex';

// 编译后 __dirname = app_react/dist-electron；APP_DIR = app_react；PROJECT_ROOT = 项目根
const APP_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(APP_DIR, '..');
const RENDERER_INDEX = path.join(APP_DIR, 'dist', 'index.html');
// 仅测试/便携用：未设置 ARTIST_DATA_DIR 时完全沿用「项目根/data」，行为与旧版一致。
const DATA_DIR_OVERRIDE = process.env.ARTIST_DATA_DIR;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
const SORT_MODES = ['asc', 'desc', 'uses', 'fav'];
// 旧版排序模式迁移：只保留正序 / 倒序 / 使用次数 / 我的偏好。
const SORT_ALIASES: Record<string, string> = { manual: 'asc', name_asc: 'asc', name_desc: 'desc', weight_asc: 'asc', weight_desc: 'desc', shuffle: 'asc' };
const CATEGORY_DEFS = new Map(parser.CATEGORY_TREE.map(item => [item.key, item]));
let win: BrowserWindow | null = null;
let quickPaletteWin: BrowserWindow | null = null;
let rootDir = '';
let groups: any = {};
let sections: any[] = [];
let migrated = false;
let dict: any = dictionary.empty();
let dictMeta: any = { loaded: false, count: 0, source: '', fileName: '', importedAt: '', format: '' };
let translationKey = '';
const translationSettingsPath = () => path.join(rootDir, 'translation-settings.json');
function loadTranslationSettings() {
  try {
    const settings = JSON.parse(fs.readFileSync(translationSettingsPath(), 'utf8'));
    if (settings.apiKey && safeStorage.isEncryptionAvailable()) translationKey = safeStorage.decryptString(Buffer.from(settings.apiKey, 'base64'));
  } catch { translationKey = ''; }
}
function saveTranslationSettings(apiKey: any) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法安全保存 API Key');
  translationKey = String(apiKey || '').trim();
  fs.mkdirSync(rootDir, { recursive: true });
  writeJsonFile(translationSettingsPath(), { provider: 'google-cloud', apiKey: translationKey ? safeStorage.encryptString(translationKey).toString('base64') : '' });
}

function logError(error: any) {
  const message = error?.stack || String(error);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'artist-manager-startup.log'), `${new Date().toISOString()}\n${message}\n\n`, 'utf8'); } catch {}
}
const dataPath = () => path.join(rootDir, 'artist_group_tags.json');
const sectionsPath = () => path.join(rootDir, 'sections.json');
const imageRoot = () => path.join(rootDir, 'images');
const safeName = (s: any, max = 40) => {
  let name = String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[ .]+$/g, '') || 'unnamed';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  if (name.length > max) name = `${name.slice(0, max - 7).trim()}_${crypto.createHash('md5').update(s).digest('hex').slice(0, 6)}`;
  return name;
};
const uniqueDir = (parent: string, base: string) => { let p = path.join(parent, base), i = 2; while (fs.existsSync(p)) p = path.join(parent, `${base}_${i++}`); return p; };
function normalizeLabels(labels: any) {
  if (typeof labels === 'string') labels = labels.split(/[,，;；]/);
  if (!Array.isArray(labels)) return [];
  return [...new Set(labels.map((x: any) => String(x).trim().replace(/^#/, '')).filter(Boolean))];
}
function ensureCategory(key: string) {
  const def = CATEGORY_DEFS.get(key);
  const parent = key.includes('/') ? key.slice(0, key.indexOf('/')) : null;
  if (groups[key] && typeof groups[key] === 'object') {
    groups[key].category = true;
    if (parent && !groups[key].parent) groups[key].parent = parent;
    if (def && !groups[key].layout) groups[key].layout = def.layout;
    return groups[key];
  }
  groups[key] = { prefix: '', suffix: '', sort_mode: 'asc', dir: safeName(key.replaceAll('/', '_')), tags: [], category: true, layout: def ? def.layout : 'compact', ...(def?.sectionGroup ? { section: def.sectionGroup } : {}) };
  if (parent) groups[key].parent = parent;
  migrated = true;
  return groups[key];
}

// 合并两个分组：同名（规范化后）词条去重，图片路径保持原样，避免导入后重复。
function mergeGroups(target: string, source: string) {
  if (target === source || !groups[target] || !groups[source]) return;
  const seen = new Set((groups[target].tags || []).map((tag: any) => parser.normalizeTextKey(tag.text)));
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
  for (const [name, group] of Object.entries(groups) as [string, any][]) {
    if (!group) continue;
    if (name.includes('/')) {
      group.parent = name.slice(0, name.lastIndexOf('/'));
      group.label = name.slice(name.lastIndexOf('/') + 1);
    } else if (group.parent) { delete group.parent; delete group.label; migrated = true; }
  }
  // 自己当自己父级的坏数据（会导致侧栏出现「画师 / 画师」两层）。
  for (const [name, group] of Object.entries(groups) as [string, any][]) {
    if (group && group.parent === name) { delete group.parent; delete group.label; group.category = true; migrated = true; }
  }
  for (const [from, to] of [['质量标签', '画质'], ['动作姿势', '动作与姿势'], ['镜头', '构图与镜头'], ['构图', '构图与镜头'], ['外貌和身体', '人物与角色']] as [string, string][]) {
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
  // 注意：这里曾有一段「父分类自己挂着词条就并进第一个子分类」的迁移，
  // 它会在每次 groups:save 后把父文件夹的词条搬走（新建子文件夹后父级立刻变空），
  // 与「父文件夹可以有自己的词条」的约定冲突，已移除。父级的词条原地保留。
}

function normalize(seedCategories = false) {
  migrateSchema(seedCategories);
  const usedDirs = new Set<string>();
  for (const [name, g] of Object.entries(groups) as [string, any][]) {
    if (!g || typeof g !== 'object') { delete groups[name]; continue; }
    g.prefix ??= ''; g.suffix ??= ''; g.tags = Array.isArray(g.tags) ? g.tags : [];
    // 旧版曾把 <画风> / ＜画师＞ 这类段落标记当成 tag 入库，启动时清掉。
    const beforeClean = g.tags.length;
    g.tags = g.tags.filter((tag: any) => !(tag && typeof tag === 'object' && parser.isSectionMarker(tag.text)));
    if (g.tags.length !== beforeClean) migrated = true;
    // 画师分组的 artist: 由分组前缀统一输出，词条名不再保留；旧数据在这里就地清洗。
    const artistGroup = name.startsWith('画师') || /artist/i.test(g.prefix || '') || /artist/i.test(g.suffix || '');
    if (artistGroup) {
      for (const t of g.tags) {
        if (!t || typeof t.text !== 'string') continue;
        // 整串记录是一整段提示词，不能按画师词条规则剥 artist:，否则原文会被改坏。
        if (Array.isArray(t.labels) && t.labels.includes('整串')) continue;
        const m = t.text.match(/^\s*artist\s*[:：]\s*(.+)$/i);
        if (m) { t.text = m[1].trim(); migrated = true; }
      }
      // 去掉 artist: 后可能出现同名副本，合并成一条，别让清洗制造重复。
      const seen = new Map<string, any>();
      const kept: any[] = [];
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
    if (g.category && !g.layout) g.layout = (CATEGORY_DEFS.get(name) || ({} as any)).layout || (g.parent ? 'cards' : 'compact');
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

function writeJsonFile(file: string, data: any) {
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

// 本地备份统一收进 data/.backups/：活动数据目录只留当前数据，备份按时间戳排开。
const backupRoot = () => path.join(rootDir, '.backups');
function backupName(file: string, tag: string) { return `${path.basename(file)}.${tag}.bak`; }
function backupFile(file: string, tag: string) {
  if (!fs.existsSync(file)) return '';
  fs.mkdirSync(backupRoot(), { recursive: true });
  const dest = path.join(backupRoot(), backupName(file, tag));
  fs.copyFileSync(file, dest);
  return dest;
}

function save() {
  writeJsonFile(dataPath(), groups);
}

// 读取 JSON 数组文件：解析失败或不是数组时返回空数组。
// 阶段 7 去重：history:load / readGenHistory / readImports 三处原本逐字重复同一 try/catch。
function readJsonArray(file: string): any[] {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

// 目录是可自定义实体：{key,label}。key 稳定，改名只动 label；删除目录后其下分组变独立顶级。
function normalizeSections(value: any): any[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const out: any[] = [];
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
  let value: any = null;
  try { value = JSON.parse(fs.readFileSync(sectionsPath(), 'utf8')); } catch {}
  sections = normalizeSections(value) || parser.DEFAULT_SECTIONS.map((s: any) => ({ ...s }));
  saveSections();
}
function saveSections() { writeJsonFile(sectionsPath(), sections); }

// 统一大组：除「画师」「组件」外的所有普通词条只归这一组，靠检索找词。
const TAG_GROUP = '词条';
const TAG_GROUP_MARKER = '.tags-group-v1';
const KEEP_SECTIONS = ['画师', '组件', TAG_GROUP];
const LEGACY_SECTION_KEYS = new Set(['画面与风格', '主体与场景', '角色', '其他与留档']);
// 漫画布局预设是功能组件（渲染层缺少时会自动重建），保留并归到「组件」目录。
const KEEP_LEGACY_GROUPS = new Set(['漫画预设']);

// 首次给没有 section 的顶级分组补归属（沿用旧 FOLDER_OF 名字映射），老数据外观不变。
// 未知名字的顶级分组保持无 section —— 它们会作为独立顶级分组显示，不再塞进「其他」。
function migrateGroupSections() {
  const legacy: Record<string, string> = {
    '画师': '画师', '词条': TAG_GROUP, '画面质量': '组件', '画师串': '组件',
    '画质': TAG_GROUP, '画风': TAG_GROUP, '肌肤与材质': TAG_GROUP, '光影': TAG_GROUP, '色彩': TAG_GROUP,
    '人物与角色': TAG_GROUP, '动作与姿势': TAG_GROUP, '服装': TAG_GROUP, '表情': TAG_GROUP, '背景': TAG_GROUP, '构图与镜头': TAG_GROUP,
    '其他': TAG_GROUP, '整合串': TAG_GROUP
  };
  const keys = new Set(sections.map(s => s.key));
  for (const [name, group] of Object.entries(groups) as [string, any][]) {
    if (!group || name.includes('/')) continue;
    if (group.section === undefined && legacy[name]) {
      group.section = legacy[name];
      migrated = true;
    }
    // 清掉指向已删除目录的归属，让它变回独立顶级分组。
    if (group.section && !keys.has(group.section)) { delete group.section; migrated = true; }
  }
}

// 一次性收敛：把「画师」「组件」之外的所有目录与细分组并进「词条」大组。
// 重复词条按规范 key 去重，并保留收藏、显示名、译名、权重、使用次数、图片目录、标签与变体引用。
function mergeLegacyTag(prev: any, tag: any) {
  if (tag.favorite) prev.favorite = true;
  for (const key of ['display_name', 'note', 'link', 'folder']) {
    if (!prev[key] && tag[key]) prev[key] = tag[key];
  }
  const prevUses = Number(prev.uses) || 0, tagUses = Number(tag.uses) || 0;
  if (tagUses > prevUses) prev.uses = tagUses;
  const prevWeight = Number(prev.weight), tagWeight = Number(tag.weight);
  if (Number.isFinite(tagWeight) && (!Number.isFinite(prevWeight) || prevWeight === 1) && tagWeight !== 1) prev.weight = tagWeight;
  const prevLabels = Array.isArray(prev.labels) ? prev.labels : [];
  const tagLabels = Array.isArray(tag.labels) ? tag.labels : [];
  if (tagLabels.length) prev.labels = normalizeLabels([...prevLabels, ...tagLabels]);
  if (Array.isArray(tag.variants) && tag.variants.length) {
    const existing = Array.isArray(prev.variants) ? prev.variants : [];
    const seen = new Set(existing.map((v: any) => `${v?.group || ''}\u0000${v?.name || ''}`));
    prev.variants = [...existing, ...tag.variants.filter((v: any) => !seen.has(`${v?.group || ''}\u0000${v?.name || ''}`))];
  }
}
function migrateToSingleTagGroup() {
  const marker = path.join(rootDir, TAG_GROUP_MARKER);
  if (fs.existsSync(marker)) return;
  const sectionName = (key: string) => sections.find(s => s.key === key)?.label || key;
  const legacy = new Set<string>();
  for (const [name, g] of Object.entries(groups) as [string, any][]) {
    if (!g || KEEP_LEGACY_GROUPS.has(name)) continue;
    const section = String(g.section || '');
    if (LEGACY_SECTION_KEYS.has(section) || LEGACY_SECTION_KEYS.has(sectionName(section))) legacy.add(name);
  }
  // 连带这些分组的子分组一并并入，避免留下空壳。
  for (const [name, g] of Object.entries(groups) as [string, any][]) {
    if (g?.parent && legacy.has(String(g.parent))) legacy.add(name);
  }
  const alreadyClean = !legacy.size && sections.every(s => KEEP_SECTIONS.includes(s.key) || KEEP_SECTIONS.includes(s.label));
  if (alreadyClean) {
    try { fs.writeFileSync(marker, new Date().toISOString(), 'utf8'); } catch {}
    return;
  }
  try { backupFile(sectionsPath(), 'before-tags-group'); } catch {}
  if (!groups[TAG_GROUP]) {
    groups[TAG_GROUP] = { prefix: '', suffix: '', sort_mode: 'asc', dir: safeName(TAG_GROUP), tags: [], category: true, layout: 'compact', section: TAG_GROUP };
  }
  const target = groups[TAG_GROUP];
  target.tags = Array.isArray(target.tags) ? target.tags : [];
  target.section = TAG_GROUP;
  target.layout = 'compact';
  delete target.parent;
  delete target.label;
  const seen = new Map<string, any>();
  for (const tag of target.tags) {
    const key = parser.normalizeTextKey(tag?.text);
    if (key && !seen.has(key)) seen.set(key, tag);
  }
  for (const name of [...legacy].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
    const g = groups[name];
    if (!g || name === TAG_GROUP) continue;
    for (const tag of g.tags || []) {
      const key = parser.normalizeTextKey(tag?.text);
      if (!key) continue;
      const prev = seen.get(key);
      if (!prev) { seen.set(key, tag); target.tags.push(tag); continue; }
      mergeLegacyTag(prev, tag);
      migrated = true;
    }
    delete groups[name];
    migrated = true;
  }
  // 目录收敛为「画师 / 组件 / 词条」，并把分组的 section 别名（如 section_4）归一到目录 key。
  sections = KEEP_SECTIONS.map(key => ({ key, label: key }));
  for (const g of Object.values(groups) as any[]) {
    if (!g?.section) continue;
    const cur = sections.find(s => s.key === g.section || s.label === g.section);
    if (!cur) { delete g.section; migrated = true; }
    else if (cur.key !== g.section) { g.section = cur.key; migrated = true; }
  }
  if (groups['漫画预设']) groups['漫画预设'].section = '组件';
  saveSections();
  migrated = true;
  try { fs.writeFileSync(marker, new Date().toISOString(), 'utf8'); } catch {}
}

function load() {
  fs.mkdirSync(imageRoot(), { recursive: true });
  let rawText = '';
  try {
    rawText = fs.readFileSync(dataPath(), 'utf8');
    const value = JSON.parse(rawText);
    groups = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e: any) {
    if (e.code !== 'ENOENT') { try { backupFile(dataPath(), 'corrupt'); } catch {} }
    groups = {};
  }
  migrated = false;
  loadSections();
  const marker = path.join(rootDir, '.initialized');
  const seed = Object.keys(groups).length === 0 && !fs.existsSync(marker);
  normalize(seed);
  migrateGroupSections();
  migrateToSingleTagGroup();
  try { fs.writeFileSync(marker, new Date().toISOString(), 'utf8'); } catch {}
  // 分类迁移前留一份原始快照，避免改名/合并无法回退。
  if (migrated && rawText) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    try { fs.mkdirSync(backupRoot(), { recursive: true }); fs.writeFileSync(path.join(backupRoot(), backupName(dataPath(), `before-${stamp}`)), rawText, 'utf8'); } catch {}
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
  const hasZh = (value: any) => /[\u4e00-\u9fff]/.test(String(value || ''));
  const mixed = (value: any) => hasZh(value) && /[a-zA-Z]/.test(String(value || ''));
  let filled = 0;
  for (const [name, g] of Object.entries(groups) as [string, any][]) {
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
function groupDir(name: string) { const g = groups[name]; if (!g) throw new Error('分组不存在'); return path.join(imageRoot(), g.dir); }
// 词条换组时把它的图片目录一起搬过去，返回新的相对路径；失败就保留原路径。
function moveFolderToGroup(rel: string, targetGroup: string) {
  const src = path.resolve(rootDir, rel);
  if (!rel || !groups[targetGroup] || !src.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(src)) return rel;
  try {
    const parent = groupDir(targetGroup);
    // 已经在该分组目录下：直接返回，避免搬成「同名_2」这样的重复目录。
    if (path.dirname(src) === parent) return rel;
    fs.mkdirSync(parent, { recursive: true });
    const dst = uniqueDir(parent, path.basename(src));
    fs.renameSync(src, dst);
    return path.relative(rootDir, dst).replaceAll('\\', '/');
  } catch { return rel; }
}
function itemFolder(group: string, tag: any) {
  let folder = tag.folder ? path.resolve(rootDir, tag.folder) : '';
  if (folder && folder.startsWith(`${imageRoot()}${path.sep}`) && fs.existsSync(folder)) return folder;
  fs.mkdirSync(groupDir(group), { recursive: true });
  folder = uniqueDir(groupDir(group), safeName(tag.text)); fs.mkdirSync(folder, { recursive: true });
  tag.folder = path.relative(rootDir, folder).replaceAll('\\', '/'); return folder;
}

function snapshot() { return { groups, rootDir, migrated, sections }; }
/** 词库是同一份数据、两个窗口（主窗 + 词库小窗）都能写：写盘后通知其它窗口重读，
 *  否则各自拿着旧副本再保存，会把对方的修改覆盖掉。发送方自己不用重读。 */
function broadcastLibrary(sender: any) {
  for (const target of BrowserWindow.getAllWindows()) {
    if (target.isDestroyed() || target.webContents === sender) continue;
    target.webContents.send('library:changed');
  }
}
// 右键「粘贴/复制/剪切/全选」由应用菜单的编辑角色提供；没有应用菜单时在 Windows/Linux 上
// 输入框右键只有「检查」等项，粘贴不可用。这里补一份标准编辑菜单，保持原生粘贴可用。
function installEditMenu() {
  const template: any[] = [
    { role: 'editMenu' },
    ...(process.platform === 'darwin' ? [{ role: 'windowMenu' }] : []),
    { role: 'help', submenu: [{ label: '关于', role: 'about' }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
function createWindow() {
  win = new BrowserWindow({ width: 1500, height: 920, minWidth: 1120, minHeight: 650, title: '画师串管理器', backgroundColor: '#0b1117', autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.webContents.on('did-fail-load', (_event: any, code: any, description: any, url: any) => { const error = new Error(`Renderer load failed (${code}): ${description}; ${url}`); logError(error); dialog.showErrorBox('画师串管理器启动失败', error.message); });
  win.webContents.on('console-message', (_event: any, details: any) => { if (details.level >= 2) logError(new Error(`Renderer: ${details.message} (${details.sourceId}:${details.lineNumber})`)); });
  // 窗口关闭后清掉引用：否则单实例 second-instance 会拿已销毁的 win 调 isMinimized()，
  // 抛「Object has been destroyed」并被 uncaughtException 误报成「启动失败」。
  const current = win;
  current.on('closed', () => { if (win === current) win = null; });
  // 开发模式可指向 Vite dev server；生产仍加载打包产物，与旧版加载 index.html 等价。
  const devUrl = process.env.VITE_DEV_URL;
  if (devUrl) void win.loadURL(devUrl); else win.loadFile(RENDERER_INDEX);
}
/** 小窗就是词库本体：加载同一个渲染入口（?quick=1），用同一份 preload、同一个 store、
 *  同一条 groups:save 写盘。旧的 quick/quick-palette.html 自研界面已删除。 */
function openQuickPalette(): any {
  if (quickPaletteWin && !quickPaletteWin.isDestroyed()) {
    quickPaletteWin.show();
    quickPaletteWin.focus();
    return quickPaletteWin;
  }
  quickPaletteWin = new BrowserWindow({
    width: 520, height: 760, minWidth: 380, minHeight: 460,
    title: '词库小窗', backgroundColor: '#0b1117', alwaysOnTop: true,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  quickPaletteWin.on('closed', () => { quickPaletteWin = null; });
  const devUrl = process.env.VITE_DEV_URL;
  if (devUrl) void quickPaletteWin.loadURL(`${devUrl}?quick=1`);
  else void quickPaletteWin.loadFile(RENDERER_INDEX, { query: { quick: '1' } });
  return quickPaletteWin;
}
process.on('uncaughtException', (error: any) => {
  logError(error);
  // EPIPE 只是标准输出管道对端没了（从已关闭的控制台启动、父进程先退出），
  // 应用本身照常运行，弹「启动失败」纯属误报，记日志即可。
  if (error?.code === 'EPIPE' || /\bEPIPE\b/.test(String(error?.message || ''))) return;
  dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error));
});
// 开发态把 userData 留作旧数据迁移源；正式数据放在 app 文件夹旁，便于便携使用。
// ARTIST_USER_DATA_DIR 供冒烟/多实例使用：换一个 userData 就不会抢单实例锁。
if (!app.isPackaged) app.setPath('userData', process.env.ARTIST_USER_DATA_DIR || path.join(APP_DIR, '.dev-data'));
function migrateLegacyData(target: string) {
  const candidates = [
    app.isPackaged ? path.dirname(app.getPath('exe')) : '',
    path.join(APP_DIR, '..', 'artist_manager'),
    path.join(APP_DIR, 'data')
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
function migrateUserData(target: string) {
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
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } else {
      createWindow();
    }
  });
  app.whenReady().then(() => {
    // 开发版和项目内打包版共用项目根目录的 data 文件夹，避免每个 release 目录各自生成数据库。
    const projectRoot = app.isPackaged
      ? path.resolve(path.dirname(app.getPath('exe')), '..', '..')
      : PROJECT_ROOT;
    rootDir = DATA_DIR_OVERRIDE ? path.resolve(DATA_DIR_OVERRIDE) : path.join(projectRoot, 'data');
    fs.mkdirSync(rootDir, { recursive: true });
    if (!fs.existsSync(path.join(rootDir, 'artist_group_tags.json')) && !migrateUserData(rootDir)) migrateLegacyData(rootDir);
    loadDictionary();
    loadGenSettings();
    loadTranslationSettings();
    pruneTrash();
    migrateGenImagesToDateFolders();
    load(); installEditMenu(); createWindow(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  }).catch((error: any) => { logError(error); dialog.showErrorBox('画师串管理器启动失败', error?.message || String(error)); app.quit(); });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

function fileStamp(file: string) {
  try { const stat = fs.statSync(file); return `${Math.round(stat.mtimeMs)}:${stat.size}`; } catch { return 'none'; }
}
// 词库数据文件的版本戳：窗口重新聚焦时先比这个，没变就不重读 snapshot（0.34MB）。
function libraryStamp() { return `${fileStamp(dataPath())}|${fileStamp(sectionsPath())}`; }
ipcMain.handle('data:snapshot', () => snapshot());
ipcMain.handle('data:stamp', () => libraryStamp());
ipcMain.handle('sections:save', (event, value) => {
  const normalized = normalizeSections(value);
  if (!normalized) throw new Error('目录数据无效');
  sections = normalized;
  saveSections();
  broadcastLibrary(event.sender);
  return snapshot();
});
ipcMain.handle('groups:save', (event, next) => {
  groups = next; normalize(); save(); broadcastLibrary(event.sender); return snapshot();
});
// 删除不直接抹掉图片：先挪到 .trash，撤回时再挪回来。
const trashRoot = () => path.join(rootDir, '.trash');
/** 应用托管的两个图片根：词库 `images/` 与生成图 `generate/images/`。回收站对两者一视同仁，
 *  否则「删除历史里的一张图」会因为路径不在词库根下而静默失败、文件留在原地。 */
function appImageRoots() { return [imageRoot(), genImages()]; }
function inAppImages(abs: string) { return appImageRoots().some(root => abs.startsWith(`${root}${path.sep}`)); }
function trashPath(rel: any) {
  const abs = path.resolve(rootDir, String(rel || ''));
  if (!inAppImages(abs) || !fs.existsSync(abs)) return '';
  const dest = path.join(trashRoot(), `${path.basename(abs)}-${Date.now()}`);
  fs.mkdirSync(trashRoot(), { recursive: true });
  fs.renameSync(abs, dest);
  return path.relative(rootDir, dest).replaceAll('\\', '/');
}
function restoreTrash(trashRel: any, rel: any) {
  const src = path.resolve(rootDir, String(trashRel || ''));
  const dst = path.resolve(rootDir, String(rel || ''));
  if (!src.startsWith(`${trashRoot()}${path.sep}`) || !inAppImages(dst)) return false;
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
    // 词库分组进回收站是目录，生成图是一张一张的文件：两者一起按时间留着最近的 30 项。
    const items = fs.readdirSync(dir).map(name => path.join(dir, name));
    items.sort((a, b) => {
      try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; }
    });
    for (const item of items.slice(30)) fs.rmSync(item, { recursive: true, force: true });
  } catch {}
}
// 旧版本把生成图平铺在 generate/images/ 根目录；首次启动时按文件修改日期挪进日期目录，
// 并同步改写引用这些图的 JSON（历史 files / archive.image / 转换记录 prompt、词库 source.image）。
// 只移动根目录下的图片文件；单张失败就留原处且不改引用，重复执行无副作用。
function migrateGenImagesToDateFolders() {
  const root = genImages();
  if (!fs.existsSync(root)) return;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  const renamed = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isFile() || !IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
    const abs = path.join(root, entry.name);
    let mtime = new Date();
    try { mtime = fs.statSync(abs).mtime; } catch { /* 拿不到时间就按今天归档 */ }
    const dir = genDateDir(mtime);
    let dest = path.join(dir, entry.name);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(dest)) {
        const ext = path.extname(entry.name);
        const base = entry.name.slice(0, -ext.length);
        let n = 1;
        while (fs.existsSync(path.join(dir, `${base}-${n}${ext}`))) n += 1;
        dest = path.join(dir, `${base}-${n}${ext}`);
      }
      fs.renameSync(abs, dest);
      renamed.set(`generate/images/${entry.name}`, path.relative(rootDir, dest).replaceAll('\\', '/'));
    } catch { /* 单张挪不动：留在原处，引用不变 */ }
  }
  if (!renamed.size) return;
  try {
    const list = readJsonArray(genHistoryPath());
    let changed = false;
    for (const rec of list) {
      if (!rec || typeof rec !== 'object') continue;
      if (Array.isArray(rec.files)) {
        rec.files = rec.files.map((rel: any) => {
          const next = renamed.get(String(rel));
          if (next) { changed = true; return next; }
          return rel;
        });
      }
      if (rec.archive && typeof rec.archive.image === 'string' && renamed.has(rec.archive.image)) {
        rec.archive = { ...rec.archive, image: renamed.get(rec.archive.image) };
        changed = true;
      }
      if (typeof rec.prompt === 'string' && renamed.has(rec.prompt)) {
        rec.prompt = renamed.get(rec.prompt);
        changed = true;
      }
      // 旧版落盘的 images 快照是派生字段（带绝对 URL），删掉让读取时按 files 重建。
      if (rec.images !== undefined) { delete rec.images; changed = true; }
    }
    if (changed) {
      backupFile(genHistoryPath(), 'before-date-folders');
      writeGenHistory(list);
    }
  } catch (err: any) { logError(err); }
  try {
    const file = dataPath();
    if (!fs.existsSync(file)) return;
    const assets = JSON.parse(fs.readFileSync(file, 'utf8'));
    let changed = false;
    const rewrite = (node: any): any => {
      if (Array.isArray(node)) return node.map(rewrite);
      if (node && typeof node === 'object') {
        const out: any = {};
        for (const [key, value] of Object.entries(node)) out[key] = rewrite(value);
        return out;
      }
      if (typeof node === 'string' && renamed.has(node)) { changed = true; return renamed.get(node); }
      return node;
    };
    const next = rewrite(assets);
    if (changed) {
      backupFile(file, 'before-date-folders');
      writeJsonFile(file, next);
    }
  } catch (err: any) { logError(err); }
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
  const result = await dialog.showOpenDialog(win!, { properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: [{ name: '图片', extensions: [...IMAGE_EXTS].map(x => x.slice(1)) }] }); return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('images:import', (_e, group, tag, files) => {
  const folder = itemFolder(group, tag); let count = 0; const imported: string[] = [];
  for (const src of Array.isArray(files) ? files : []) { if (!IMAGE_EXTS.has(path.extname(src).toLowerCase()) || !fs.existsSync(src)) continue; let target = path.join(folder, path.basename(src)), i = 1; while (fs.existsSync(target)) target = path.join(folder, `${path.parse(src).name}_${i++}${path.extname(src)}`); if (path.resolve(src) !== path.resolve(target)) { fs.copyFileSync(src, target); imported.push(path.basename(target)); count++; } }
  save(); return { count, folder: tag.folder, files: imported };
});
// 列出词条图片目录的全部图片（缩略图条用）；返回相对文件名与 file:// URL。
ipcMain.handle('images:list', (_e, rel) => {
  if (!rel) return [];
  const folder = path.resolve(rootDir, rel);
  if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase())).sort()
    .map(f => ({ file: f, url: pathToFileURL(path.join(folder, f)).href }));
});
// 打开文件夹 / 在文件夹中选中文件的唯一入口。
// Windows 上不用 Electron shell：它会在 COM 线程池里等 ShellExecuteEx / SHOpenFolderAndSelectItems
// 返回，第三方资源管理器扩展一慢，每次点击都要卡几秒。改为分离进程异步拉起 explorer.exe，
// 调用立即返回；windowsVerbatimArguments 保证含空格与中文的路径被 /select,"..." 正确解析。
function revealInExplorer(target: string, select = false) {
  if (process.platform === 'win32') {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
    const arg = select ? `/select,"${target}"` : `"${target}"`;
    const child = spawn(exe, [arg], {
      detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true
    });
    child.on('error', () => { /* 拉起失败不阻塞 IPC */ });
    child.unref();
    return true;
  }
  if (select) shell.showItemInFolder(target);
  else void shell.openPath(target);
  return true;
}
// 在资源管理器中打开词条图片目录并选中指定文件（不传文件名则只打开目录）。
ipcMain.handle('images:show-in-folder', (_e, rel, fileName) => {
  if (!rel) return false;
  const folder = path.resolve(rootDir, rel);
  if (!folder.startsWith(`${imageRoot()}${path.sep}`)) return false;
  const target = typeof fileName === 'string' && fileName && path.basename(fileName) === fileName
    ? path.join(folder, fileName)
    : folder;
  if (!fs.existsSync(target)) return false;
  return revealInExplorer(target, Boolean(fileName));
});
ipcMain.handle('images:set-preview', (_e, rel, fileName) => {
  if (!rel || typeof fileName !== 'string' || path.basename(fileName) !== fileName || !IMAGE_EXTS.has(path.extname(fileName).toLowerCase())) return false;
  const folder = path.resolve(rootDir, rel);
  if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(path.join(folder, fileName))) return false;
  const item = Object.values(groups).flatMap((group: any) => group.tags || []).find((tag: any) => tag.folder === rel);
  if (!item) return false;
  (item as any).preview_file = fileName; save(); return true;
});
// 词条目录首图：单条与批量共用同一份判定（preferred 还在目录里就用它，否则取排序后的第一张）。
function firstImageOf(rel: any, preferred: any): string | null {
  if (!rel) return null;
  const folder = path.resolve(rootDir, rel);
  if (!folder.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(folder)) return null;
  const files = fs.readdirSync(folder).filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase())).sort();
  const chosen = typeof preferred === 'string' && path.basename(preferred) === preferred && files.includes(preferred) ? preferred : files[0];
  return chosen ? pathToFileURL(path.join(folder, chosen)).href : null;
}
ipcMain.handle('images:first', (_e, rel, preferred) => firstImageOf(rel, preferred));
// 批量取首图：卡片网格一屏几十张时一次 IPC 解决，避免每个词条各走一次 readdir。
ipcMain.handle('images:first-many', (_e, items = []) => (Array.isArray(items) ? items : []).map((item: any) => firstImageOf(item?.folder, item?.preferred)));
ipcMain.handle('images:clear', (_e, rel) => { if (rel) { const folder = path.resolve(rootDir, rel); if (folder.startsWith(`${imageRoot()}${path.sep}`)) fs.rmSync(folder, { recursive: true, force: true }); } return true; });
// 批量搬图：一次 IPC 处理多条，避免逐个 await 造成长时间等待。
ipcMain.handle('images:move-many', (_e, moves = []) => {
  const results: any[] = [];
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
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'JSON 数据', extensions: ['json'] }] });
  if (r.canceled) return null;
  const sourcePath = r.filePaths[0];
  const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8').replace(/^\uFEFF/, ''));
  const incoming = raw?.groups && typeof raw.groups === 'object' ? raw.groups : raw;
  let addedGroups = 0, addedTags = 0;
  for (const [base, old] of Object.entries(incoming || {}) as [string, any][]) {
    if (!old || !Array.isArray(old.tags)) continue;
    let name = base.trim() || '导入分组', i = 2;
    while (groups[name]) name = `${base}（导入 ${i++}）`;
    groups[name] = { prefix: old.prefix || '', suffix: old.suffix || '', sort_mode: 'asc', dir: safeName(name), tags: [] };
    const tags: any[] = [];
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
ipcMain.handle('dialog:export', async () => { const r = await dialog.showSaveDialog(win!, { defaultPath: 'artist_group_tags.json', filters: [{ name: 'JSON 数据', extensions: ['json'] }] }); if (r.canceled) return false; fs.writeFileSync(r.filePath, JSON.stringify(groups, null, 2), 'utf8'); return true; });
// 图片创作导出：先只弹一次系统对话框（单张 → 另存为文件；多张 → 选文件夹并确认覆盖），
// 之后渲染层逐张调 comic:export-write，避免多文件连弹多个保存窗口，也避免批量出图全堆在内存里。
const cleanComicExportName = (value: unknown) => path.basename(String(value ?? '')).replace(/[\\/:*?"<>|]+/g, '').trim();
ipcMain.handle('comic:export-start', async (_e, names = []) => {
  const list = (Array.isArray(names) ? names : []).map(cleanComicExportName).filter(Boolean);
  if (!list.length) throw new Error('没有可导出的图片');
  if (list.length === 1) {
    const result = await dialog.showSaveDialog(win!, {
      defaultPath: list[0],
      filters: [{ name: 'PNG 图片', extensions: ['png'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    return { canceled: false, target: { kind: 'file', path: result.filePath } };
  }
  const picked = await dialog.showOpenDialog(win!, {
    title: `选择导出文件夹（共 ${list.length} 张 PNG）`,
    properties: ['openDirectory', 'createDirectory']
  });
  const dir = picked.filePaths?.[0];
  if (picked.canceled || !dir) return { canceled: true };
  const clashes = Array.from(new Set(list)).filter(name => fs.existsSync(path.join(dir, name)));
  if (clashes.length) {
    const confirm = await dialog.showMessageBox(win!, {
      type: 'warning', buttons: ['取消', '覆盖'], defaultId: 0, cancelId: 0,
      title: '目标文件夹已有同名文件',
      message: `目标文件夹已有 ${clashes.length} 个同名文件（如 ${clashes[0]}）`,
      detail: '继续会覆盖这些同名 PNG；文件夹里的其他文件不受影响。'
    });
    if (confirm.response !== 1) return { canceled: true };
  }
  return { canceled: false, target: { kind: 'dir', path: dir } };
});
ipcMain.handle('comic:export-write', async (_e, payload = {}) => {
  const target = payload?.target;
  const name = cleanComicExportName(payload?.name);
  const raw = payload?.data;
  const data = raw instanceof Uint8Array ? Buffer.from(raw)
    : raw instanceof ArrayBuffer ? Buffer.from(new Uint8Array(raw))
    : Buffer.isBuffer(raw) ? raw : null;
  if (!name || !data) throw new Error('导出数据无效');
  const filePath = target?.kind === 'file' ? String(target.path || '')
    : target?.kind === 'dir' ? path.join(String(target.path || ''), name) : '';
  if (!filePath) throw new Error('导出位置无效');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, data);
  return { path: filePath };
});
ipcMain.handle('dialog:open-folder', (_e, rel) => { if (!rel) return false; const p = path.resolve(rootDir, rel); if (!p.startsWith(`${imageRoot()}${path.sep}`) || !fs.existsSync(p)) return false; return revealInExplorer(p); });
ipcMain.handle('dialog:open-link', (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });
ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(text));
ipcMain.handle('clipboard:read', () => clipboard.readText());
// 置顶作用于「发起请求的那个窗口」：主窗与小窗共用同一个通道，各自设自己的置顶。
ipcMain.handle('window:topmost', (event, value) => {
  const target = BrowserWindow.fromWebContents(event.sender);
  if (target && !target.isDestroyed()) target.setAlwaysOnTop(Boolean(value));
});
ipcMain.handle('window:quick-open', () => { openQuickPalette(); return true; });
ipcMain.handle('store:root', () => rootDir);
ipcMain.handle('history:load', () => readJsonArray(path.join(rootDir, 'artist_combo_history.json')));
ipcMain.handle('history:save', (_e, items) => { writeJsonFile(path.join(rootDir, 'artist_combo_history.json'), items); return true; });

// ===== 生图模块（独立数据目录 data/generate，独立 gen:* IPC） =====
const genRoot = () => path.join(rootDir, 'generate');
const genImages = () => path.join(genRoot(), 'images');
// 生图按日期分目录（generate/images/YYYY-MM-DD/）：平铺单目录堆到几千张时，资源管理器打开/选中会卡很久。
// 对齐参考项目的 outputDir/<date>/ 结构；根目录只剩日期文件夹，打开也是瞬间。
const genDateDir = (date: Date = new Date()) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return path.join(genImages(), `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`);
};
const genSettingsPath = () => path.join(genRoot(), 'settings.json');
const genHistoryPath = () => path.join(genRoot(), 'history.json');
// 生图设置每天第一次写入前留一份备份：画布布局、分段、账户都在这一个文件里，
// 被别的流程覆盖（冒烟脚本、旧实例退出写回）时还能从 data/.backups 找回上一天的样子。
const GEN_BACKUP_KEEP = 7;
function writeGenSettings() {
  try {
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const dir = backupRoot();
    const dest = path.join(dir, `settings.json.before-save-${day}.bak`);
    if (fs.existsSync(genSettingsPath()) && !fs.existsSync(dest)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(genSettingsPath(), dest);
      const olds = fs.readdirSync(dir)
        .filter(name => /^settings\.json\.before-save-\d{8}\.bak$/.test(name))
        .sort();
      for (const name of olds.slice(0, Math.max(0, olds.length - GEN_BACKUP_KEEP))) {
        try { fs.unlinkSync(path.join(dir, name)); } catch {}
      }
    }
  } catch {}
  writeJsonFile(genSettingsPath(), genSettings);
}
const DEFAULT_PROXY: any = { mode: 'auto', url: '' };
let genSettings: any = { apiKey: '', model: 'nai-diffusion-5-full', endpoint: '', groups: [], accounts: [], activeId: '', steps: 14, proxy: { ...DEFAULT_PROXY }, subscription: null };
let genBusy = false;
// 生图队列的当前运行控制：暂停只在「张与张之间」生效（不打断正在采样的一帧）；
// 取消会中止在飞请求（AbortController）；已落盘的张仍作为一条记录返回。
type GenRunControl = { cancelled: boolean; paused: boolean; abort: AbortController };
let genControl: GenRunControl | null = null;
const accountTail = (key: any) => String(key || '').trim().slice(-6);
// 接口地址规范化：补协议、去尾斜杠；路径前缀原样保留（部分中转要求 /v1 之类的前缀）。
function normalizeEndpoint(value: any): string {
  let text = String(value || '').trim();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  return text.replace(/\/+$/, '');
}
function normalizeAccounts(raw: any): any[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((a: any, i: number) => {
    const kind = a?.kind === 'relay' ? 'relay' : 'official';
    return {
      id: String(a?.id || `acc-${i}-${String(a?.key || '').slice(-4)}`),
      name: String(a?.name || '').trim().slice(0, 40) || `账户 ${i + 1}`,
      key: String(a?.key || '').trim(),
      kind,
      // 官方账户不需要自定义地址，避免旧字段留在 JSON 里误导。
      endpoint: kind === 'relay' ? normalizeEndpoint(a?.endpoint) : '',
      imageEndpoint: kind === 'relay' ? normalizeEndpoint(a?.imageEndpoint) : ''
    };
  }).filter((a: any) => a.key).slice(0, 30);
}
function loadGenSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(genSettingsPath(), 'utf8'));
    const accounts = normalizeAccounts(raw.accounts);
    // 旧版只有单个 apiKey：迁移为首账户，保证升级后仍可生成。
    if (!accounts.length && String(raw.apiKey || '').trim()) {
      accounts.push({ id: 'acc-legacy', name: '主账户', key: String(raw.apiKey).trim() });
    }
    const activeId = String(raw.activeId || '') || accounts[0]?.id || '';
    genSettings = {
      ...raw,
      apiKey: String(raw.apiKey || ''),
      model: String(raw.model || 'nai-diffusion-5-full'),
      endpoint: String(raw.endpoint || ''),
      steps: Math.min(50, Math.max(1, Math.round(Number(raw.steps) || 14))),
      groups: Array.isArray(raw.groups) ? raw.groups : [],
      accounts,
      activeId,
      proxy: { ...DEFAULT_PROXY, ...(raw.proxy && typeof raw.proxy === 'object' ? raw.proxy : {}) },
      subscription: raw.subscription && typeof raw.subscription === 'object' ? raw.subscription : null
    };
  } catch {
    genSettings = { apiKey: '', model: 'nai-diffusion-5-full', endpoint: '', groups: [], accounts: [], activeId: '', steps: 14, proxy: { ...DEFAULT_PROXY }, subscription: null };
  }
}
function activeAccount(): any {
  return (genSettings.accounts || []).find((a: any) => a.id === genSettings.activeId) || null;
}
function activeKey(): string {
  const hit = activeAccount();
  return hit?.key || genSettings.apiKey || '';
}
// 中转账户用自己的接口地址，官方账户与老数据沿用全局 endpoint。
function endpointOfActive(): string {
  const own = activeAccount()?.kind === 'relay' ? normalizeEndpoint(activeAccount()?.endpoint) : '';
  return own || normalizeEndpoint(genSettings.endpoint) || 'https://image.novelai.net';
}
function imageEndpointOfActive(): string {
  const own = activeAccount()?.kind === 'relay' ? normalizeEndpoint(activeAccount()?.imageEndpoint) : '';
  return own || endpointOfActive();
}
// NAI 走 Electron 网络栈（继承系统代理 / VPN），手动代理用独立 session 设置，不影响 Danbooru 等其它请求。
let naiProxySession: any = null;
function proxyRules(): string {
  const proxy = genSettings.proxy || DEFAULT_PROXY;
  const raw = String(proxy.url || '').trim();
  if (proxy.mode === 'direct') return 'direct://';
  if ((proxy.mode === 'http' || proxy.mode === 'socks5' || proxy.mode === 'custom') && raw) {
    return /^[a-z]+:\/\//i.test(raw) ? raw : `${proxy.mode === 'socks5' ? 'socks5' : 'http'}://${raw}`;
  }
  return '';
}
async function naiFetch(url: string, init: any): Promise<any> {
  const rules = proxyRules();
  if (!net || typeof net.fetch !== 'function') return fetch(url, init);
  if (!rules) return net.fetch(url, init);
  if (!naiProxySession) naiProxySession = (await import('electron')).session.fromPartition('nai-proxy');
  await naiProxySession.setProxy({ proxyRules: rules });
  return net.fetch(url, { ...init, session: naiProxySession });
}
function naiSettings() {
  const account = activeAccount();
  return {
    ...genSettings, apiKey: activeKey(),
    endpoint: endpointOfActive(), imageEndpoint: imageEndpointOfActive(),
    accountKind: account?.kind === 'relay' ? 'relay' : 'official',
    fetcher: naiFetch
  };
}
/**
 * 从官方 /user/subscription 拉取并解析订阅，写回缓存与 settings.json。
 * 测试连接、生成完成后同步余额都走这里，保证 anlas / tier 的解释只有一份。
 * 失败时保留上一次缓存，返回 null 表示这次没拿到（调用方据此判断能否算实际扣费）。
 */
async function refreshSubscription(account?: any): Promise<any | null> {
  const target = account || activeAccount();
  try {
    const ownEndpoint = target?.kind === 'relay' ? normalizeEndpoint(target.endpoint) : '';
    const endpoint = ownEndpoint || normalizeEndpoint(genSettings.endpoint) || 'https://image.novelai.net';
    const key = String(target?.key || genSettings.apiKey || '');
    const res = await naiFetch(`${endpoint}/user/subscription`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    if (!res?.ok) return null;
    const parsed = genExtras.parseSubscription(await res.json());
    // 生成途中切了账户：不把另一个账户的余额写进当前缓存；返回值仍可用于本次实测。
    if (!account || String(activeAccount()?.id || '') === String(account.id || '')) {
      genSettings.subscription = parsed;
      writeGenSettings();
      broadcastSubscription();
    }
    return parsed;
  } catch { return null; }
}
/** 余额/订阅更新后推给所有窗口：顶栏的剩余 Anlas 不用等切页签或重开才能变。 */
function broadcastSubscription() {
  for (const target of BrowserWindow.getAllWindows()) {
    if (target.isDestroyed()) continue;
    try { target.webContents.send('gen:subscription', genSettings.subscription); } catch { /* 窗口已关 */ }
  }
}

function genSettingsView() {
  const accounts = (genSettings.accounts || []).map((a: any) => ({
    id: a.id, name: a.name, tail: accountTail(a.key),
    kind: a.kind === 'relay' ? 'relay' : 'official',
    endpoint: String(a.endpoint || ''), imageEndpoint: String(a.imageEndpoint || ''),
    hasKey: Boolean(String(a.key || '').trim())
  }));
  return {
    hasKey: Boolean(activeKey()), model: genSettings.model, endpoint: genSettings.endpoint,
    keyTail: accountTail(activeKey()), accounts, activeId: genSettings.activeId,
    proxy: { ...(genSettings.proxy || DEFAULT_PROXY) }, subscription: genSettings.subscription,
    groups: genSettings.groups || [],
    stylePresets: Array.isArray(genSettings.stylePresets) ? genSettings.stylePresets : [],
    favorites: Array.isArray(genSettings.favorites) ? genSettings.favorites : [],
    generationGroup: String(genSettings.generationGroup || ''),
    fileNamePrefix: String(genSettings.fileNamePrefix || ''),
    steps: Number(genSettings.steps) || 14,
    batchCount: Number(genSettings.batchCount) || 1,
    batchInterval: Number(genSettings.batchInterval) || 0,
    canvasMode: Boolean(genSettings.canvasMode),
    canvasLayout: genSettings.canvasLayout && typeof genSettings.canvasLayout === 'object' ? genSettings.canvasLayout : null,
    textView: genSettings.textView === 'canvas' ? 'canvas' : 'bench',
    // 打字联想是否顺带查离线词典：默认开（不写这个键就是开），关掉只联想自己的词库。
    dictSuggest: genSettings.dictSuggest !== false,
    promptSegments: Array.isArray(genSettings.promptSegments) ? genSettings.promptSegments : [],
    negativeSegments: Array.isArray(genSettings.negativeSegments) ? genSettings.negativeSegments : [],
    promptSegmentPresets: Array.isArray(genSettings.promptSegmentPresets) ? genSettings.promptSegmentPresets : [],
    // 分段名预设：用户显式存下的常用段名，渲染层下拉直接读这份。
    segmentNamePresets: Array.isArray(genSettings.segmentNamePresets) ? genSettings.segmentNamePresets : [],
    charCaptions: Array.isArray(genSettings.charCaptions) ? genSettings.charCaptions : [],
    charPromptPresets: Array.isArray(genSettings.charPromptPresets) ? genSettings.charPromptPresets : []
  };
}

/** 分段列表落盘规范化：最多 30 段、单段 20k 字符；正负两套共用。 */
function normalizeSegmentList(list: any[]) {
  return list.slice(0, 30).map((item: any, index: number) => {
    if (!item || typeof item !== 'object') return null;
    return {
      id: String(item.id || `seg-${index + 1}`).slice(0, 60),
      name: String(item.name || `分段 ${index + 1}`).slice(0, 40),
      text: String(item.text ?? '').slice(0, 20000),
      negative: String(item.negative ?? '').slice(0, 20000),
      group: String(item.group || '').slice(0, 120),
      // 停用的分段只影响拼接，内容照样要落盘，下次启动还原。
      enabled: item.enabled !== false,
      // 锁定状态跟分段一起存：重启后回填仍要跳过这一段。
      locked: item.locked === true
    };
  }).filter(Boolean);
}
// NAI 角色提示词的落盘规范：settings 当前值与生成记录快照共用同一份，避免两处各写一版。
function normalizeCharCaptions(value: any[]) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 22).map((item: any, index: number) => ({
    id: String(item?.id || `char-${index + 1}`).slice(0, 60),
    name: String(item?.name || `角色 ${index + 1}`).slice(0, 80),
    enabled: item?.enabled !== false,
    prompt: String(item?.prompt || '').slice(0, 20000),
    negativePrompt: String(item?.negativePrompt || '').slice(0, 20000),
    // 从图片原数据回填的角色保留中心坐标（仅在 useCoords=true 时生效）；手动角色的这两个字段不写。
    ...(item?.useCoords === true && Number.isFinite(Number(item?.x)) && Number.isFinite(Number(item?.y))
      ? { useCoords: true, x: Math.min(1, Math.max(0, Number(item.x))), y: Math.min(1, Math.max(0, Number(item.y))) }
      : {})
  }));
}
// 分段名预设落盘规范：去空去重、单条 40 字、最多 100 条；与渲染层 format.ts#normalizeNamePresets 同口径。
function normalizeSegmentNamePresets(value: any) {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const name = String(raw ?? '').trim().slice(0, 40);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 100) break;
  }
  return out;
}

// 角色预设与运行时的 charCaptions 同形，但只是一份快照清单，不受模型 22 角色上限约束。
// 上限 100 与渲染层 saveCharPreset 的 slice(0, 100) 对齐；字段校验沿用同一套规则。
function normalizeCharPresets(value: any[]) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).map((item: any, index: number) => ({
    id: String(item?.id || `charpreset-${index + 1}`).slice(0, 60),
    name: String(item?.name || `角色 ${index + 1}`).slice(0, 80),
    enabled: item?.enabled !== false,
    prompt: String(item?.prompt || '').slice(0, 20000),
    negativePrompt: String(item?.negativePrompt || '').slice(0, 20000)
  }));
}
// 读历史时顺手规范化关系字段：老记录补成「各自一条线」，悬空父版 / 重号 / 环就地修好。
// 只迁移一次：改动过就写回，并在旁边留一份 .before-<时间>.bak。
// 缓存按 mtime+size 失效：history.json 十几 MB，主进程读一次解析一次（约 400ms），之后命中缓存。
let genHistoryCache: { stamp: string; list: any[] } | null = null;
function genHistoryStamp() { return fileStamp(genHistoryPath()); }
function readGenHistory() {
  const stamp = genHistoryStamp();
  if (genHistoryCache && genHistoryCache.stamp === stamp) return genHistoryCache.list;
  const { list, migrated } = lineage.normalizeHistory(readJsonArray(genHistoryPath()));
  if (migrated) {
    try {
      if (fs.existsSync(genHistoryPath())) {
        const stampName = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        backupFile(genHistoryPath(), `before-${stampName}`);
      }
    } catch { /* 备份失败不阻塞读取 */ }
    writeGenHistory(list);
  } else {
    genHistoryCache = { stamp, list };
  }
  return list;
}
function writeGenHistory(list: any) {
  fs.mkdirSync(genRoot(), { recursive: true });
  writeJsonFile(genHistoryPath(), list);
  genHistoryCache = { stamp: genHistoryStamp(), list };
}
function genHistoryWithUrls(list: any[]) {
  return list.map(record => {
    const seeds = Array.isArray(record?.params?.seeds) ? record.params.seeds : [];
    return {
      ...record,
      images: (record.files || []).map((rel: any, index: number) => ({
        file: rel,
        url: pathToFileURL(path.join(rootDir, rel)).href,
        // 词库从历史生成选图时要拿它当 images:import 的源路径；渲染层不碰 fs。
        abs: path.resolve(rootDir, rel),
        seed: seeds[index] ?? record?.params?.seed
      }))
    };
  });
}
// 列表只回摘要：去掉 fields / charCaptions / negative 这些整段快照（占 history.json 约三分之二），
// 保留卡片、筛选、版本线需要的字段；全文（回填参数 / 对照差异）按需走 gen:record。
function genHistorySummary(record: any) {
  const seeds = Array.isArray(record?.params?.seeds) ? record.params.seeds : [];
  const files = Array.isArray(record?.files) ? record.files : [];
  return {
    summarized: true,
    id: String(record.id ?? ''),
    createdAt: record.createdAt ?? '',
    model: record.model ?? '',
    prompt: String(record.prompt ?? ''),
    group: record.group ?? '',
    params: record.params || null,
    files,
    images: files.map((rel: any, index: number) => ({
      file: rel,
      url: pathToFileURL(path.join(rootDir, rel)).href,
      abs: path.resolve(rootDir, rel),
      seed: seeds[index] ?? record?.params?.seed
    })),
    cost: record.cost ?? null,
    archive: record.archive ?? null,
    effort: record.effort,
    reference: !!record.reference,
    precise: !!record.precise,
    vibe: !!record.vibe,
    number: record.number,
    workId: record.workId,
    parentId: record.parentId ?? null,
    branchId: record.branchId,
    branchNumber: record.branchNumber,
    operation: record.operation,
    trashed: !!record.trashed
  };
}

ipcMain.handle('gen:options', () => ({ models: nai.MODELS, samplers: nai.SAMPLERS, sizes: nai.SIZES }));
ipcMain.handle('gen:settings', () => genSettingsView());
// 账户面板显示 / 复制时才回传明文 Token；平时 gen:settings 只给 hasKey / tail。
ipcMain.handle('gen:account-key', (_e, id: any) => {
  const hit = (genSettings.accounts || []).find((a: any) => String(a.id) === String(id));
  return hit ? String(hit.key || '') : '';
});

ipcMain.handle('gen:save', (_e, payload = {}) => {
  const beforeActiveId = genSettings.activeId;
  if (Array.isArray(payload.accounts)) {
    // 面板不回传已保存的 Key：同 id 沿用旧 Key，避免「改个名字或地址就把账户删了」。
    const previous = new Map<string, any>((genSettings.accounts || []).map((a: any) => [String(a.id), a]));
    genSettings.accounts = normalizeAccounts(payload.accounts.map((a: any) => ({
      ...a,
      key: String(a?.key || '').trim() || String(previous.get(a?.id)?.key || '')
    })));
    if (!genSettings.accounts.some((a: any) => a.id === genSettings.activeId)) genSettings.activeId = genSettings.accounts[0]?.id || '';
  }
  if (typeof payload.activeId === 'string') {
    genSettings.activeId = payload.activeId.trim();
    if (!genSettings.accounts.some((a: any) => a.id === genSettings.activeId)) genSettings.activeId = genSettings.accounts[0]?.id || '';
  }
  if (payload.proxy && typeof payload.proxy === 'object') {
    const mode = ['auto', 'direct', 'http', 'socks5', 'custom'].includes(payload.proxy.mode) ? payload.proxy.mode : 'auto';
    genSettings.proxy = { mode, url: String(payload.proxy.url || '').trim().slice(0, 200) };
  }
  if (payload.clearKey) { genSettings.apiKey = ''; genSettings.accounts = []; genSettings.activeId = ''; }
  else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
    genSettings.apiKey = payload.apiKey.trim();
    const current = (genSettings.accounts || []).find((a: any) => a.id === genSettings.activeId);
    if (current) current.key = genSettings.apiKey;
    else if (genSettings.accounts.length) genSettings.accounts[0].key = genSettings.apiKey;
    else { genSettings.activeId = 'acc-legacy'; genSettings.accounts = [{ id: genSettings.activeId, name: '主账户', key: genSettings.apiKey }]; }
  }
  if (typeof payload.model === 'string' && nai.MODELS.some(item => item.key === payload.model)) genSettings.model = payload.model;
  if (typeof payload.endpoint === 'string') genSettings.endpoint = payload.endpoint.trim();
  if (Array.isArray(payload.groups)) genSettings.groups = payload.groups.map((g: any) => String(g).trim()).filter(Boolean).slice(0, 50);
  if (Array.isArray(payload.stylePresets)) genSettings.stylePresets = payload.stylePresets.slice(0, 100);
  if (Array.isArray(payload.favorites)) genSettings.favorites = payload.favorites.slice(0, 500);
  if (typeof payload.generationGroup === 'string') genSettings.generationGroup = payload.generationGroup.trim();
  if (typeof payload.fileNamePrefix === 'string') genSettings.fileNamePrefix = payload.fileNamePrefix.trim().slice(0, 80);
  if (payload.steps != null) genSettings.steps = Math.min(50, Math.max(1, Math.round(Number(payload.steps) || 14)));
  if (payload.batchCount != null) genSettings.batchCount = Math.min(999, Math.max(1, Math.round(Number(payload.batchCount) || 1)));
  if (payload.batchInterval != null) genSettings.batchInterval = Math.min(3600, Math.max(0, Math.round(Number(payload.batchInterval) || 0)));
  if (typeof payload.canvasMode === 'boolean') genSettings.canvasMode = payload.canvasMode;
  // 文生图视图：固定工作台（默认）或自由画布模式。
  if (payload.textView === 'bench' || payload.textView === 'canvas') genSettings.textView = payload.textView;
  // 打字联想是否查离线词典；只存显式的 false，省得把默认值写进文件。
  if (typeof payload.dictSuggest === 'boolean') genSettings.dictSuggest = payload.dictSuggest;
  // 提示词分段：名称只用于界面区分，正文原样保存；最多 30 段、单段 20k 字符。
  if (Array.isArray(payload.promptSegments)) {
    genSettings.promptSegments = normalizeSegmentList(payload.promptSegments);
  }
  // 负面分段与正面解绑，单独存一份。
  if (Array.isArray(payload.negativeSegments)) {
    genSettings.negativeSegments = normalizeSegmentList(payload.negativeSegments);
  }
  // 分段预设：保存整组分块（名称 / 词库分组 / 正文），最多 50 个、每组 30 段。
  if (Array.isArray(payload.promptSegmentPresets)) {
    genSettings.promptSegmentPresets = payload.promptSegmentPresets.slice(0, 50).map((preset: any, index: number) => {
      if (!preset || typeof preset !== 'object') return null;
      const segments = Array.isArray(preset.segments) ? normalizeSegmentList(preset.segments) : [];
      const out: any = {
        id: String(preset.id || `preset-${index + 1}`).slice(0, 60),
        name: String(preset.name || `预设 ${index + 1}`).slice(0, 40),
        segments
      };
      // 老预设没有独立负面分段，不写这个键，读回时就知道该保持当前负面不动。
      if (Array.isArray(preset.negativeSegments)) out.negativeSegments = normalizeSegmentList(preset.negativeSegments);
      return out;
    }).filter(Boolean);
  }
  if (Array.isArray(payload.segmentNamePresets)) {
    genSettings.segmentNamePresets = normalizeSegmentNamePresets(payload.segmentNamePresets);
  }
  if (Array.isArray(payload.charCaptions)) genSettings.charCaptions = normalizeCharCaptions(payload.charCaptions);
  if (Array.isArray(payload.charPromptPresets)) genSettings.charPromptPresets = normalizeCharPresets(payload.charPromptPresets);
  if (payload.canvasLayout && typeof payload.canvasLayout === 'object') {
    const c = payload.canvasLayout;
    const seen = new Set<string>();
    genSettings.canvasLayout = {
      v: 1,
      preset: ['classic', 'focus', 'prompt', 'blank'].includes(String(c.preset)) ? c.preset : 'classic',
      snap: c.snap !== false, grid: Boolean(c.grid),
      zoom: Math.min(1.6, Math.max(0.5, Number(c.zoom) || 1)),
      panX: Number(c.panX) || 0, panY: Number(c.panY) || 0,
      windows: (Array.isArray(c.windows) ? c.windows : []).slice(0, 20).map((item: any) => {
        if (!item || typeof item !== 'object') return null;
        // 一个窗口可带多个标签（tabs，按标签条顺序；module 是当前激活标签）。
        // 同一模块全局只保留第一次出现：窗口之间、标签之间都去重，旧布局的 module 当单标签窗口读入。
        const tabs: string[] = [];
        const put = (one: any) => {
          const id = String(one || '');
          if (id && !tabs.includes(id)) tabs.push(id);
        };
        if (Array.isArray(item.tabs)) item.tabs.forEach(put);
        put(item.module);
        const kept = tabs.filter(id => !seen.has(id));
        if (!kept.length) return null;
        kept.forEach(id => seen.add(id));
        const want = String(item.module || '');
        const module = kept.includes(want) ? want : kept[0];
        return {
          id: String(item.id || ''), module, tabs: kept,
          x: Number(item.x) || 0, y: Number(item.y) || 0,
          w: Math.max(220, Number(item.w) || 300), h: Math.max(120, Number(item.h) || 200),
          z: Number(item.z) || 10, min: Boolean(item.min), max: Boolean(item.max),
          fold: Boolean(item.fold), expandedH: Number(item.expandedH) || 0, prev: item.prev || null
        };
      }).filter(Boolean)
    };
  }
  // 切换账户后旧余额不属于新账户：先清空并广播，再异步刷新新账户（结果通过 gen:subscription 广播）。
  const switchedAccount = genSettings.activeId !== beforeActiveId;
  if (switchedAccount) genSettings.subscription = null;
  fs.mkdirSync(genRoot(), { recursive: true });
  writeGenSettings();
  if (switchedAccount) {
    broadcastSubscription();
    if (activeKey()) void refreshSubscription();
  }
  return genSettingsView();
});
ipcMain.handle('gen:test', async () => {
  if (!activeKey()) throw new Error('请先填写并保存 API Token');
  const settings = naiSettings();
  let relayOnly = false;
  try {
    await nai.testConnection(settings);
  } catch (error) {
    // 中转站不一定实现 /user/subscription：探一下根地址，能连上就认为配置可用。
    if (settings.accountKind !== 'relay') throw error;
    const probe = await naiFetch(`${settings.endpoint}/`, { method: 'GET', headers: { Accept: 'application/json' } }).catch(() => null);
    if (!probe || Number(probe.status) >= 500) throw error;
    relayOnly = true;
  }
  // 订阅余额/到期用于账户条与报价；失败不影响连接结论，保留上次缓存。
  await refreshSubscription();
  return { ok: true, relay: relayOnly, subscription: genSettings.subscription };
});
ipcMain.handle('gen:history', () => readGenHistory().map(genHistorySummary));
ipcMain.handle('gen:history-stamp', () => genHistoryStamp());
// 单条全文：回填参数、对照差异、历史页弹层才需要 fields / charCaptions / negative。
ipcMain.handle('gen:record', (_e, id) => {
  const key = String(id ?? '');
  if (!key) return null;
  const hit = readGenHistory().find((rec: any) => String(rec?.id) === key);
  return hit ? genHistoryWithUrls([hit])[0] : null;
});
ipcMain.handle('gen:open-folder', () => {
  fs.mkdirSync(genImages(), { recursive: true });
  // 根目录下是日期夹：直接打开最新一天的目录，还没生成过图时退回根目录。
  let target = genImages();
  try {
    const days = fs.readdirSync(genImages(), { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
      .map(entry => entry.name)
      .sort();
    if (days.length) target = path.join(genImages(), days[days.length - 1]);
  } catch { /* 读不了目录就打开根目录 */ }
  revealInExplorer(target);
});
// 在资源管理器中打开单张生成图所在的目录并选中它；只认 generate/ 下的相对路径。
ipcMain.handle('gen:show-in-folder', (_e, rel) => {
  if (typeof rel !== 'string' || !rel) return false;
  const target = path.resolve(rootDir, rel);
  if (!target.startsWith(`${genRoot()}${path.sep}`) || !fs.existsSync(target)) return false;
  return revealInExplorer(target, true);
});
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const safeFilePart = (value: any) => String(value || '').replace(/[\\/:*?"<>|\r\n]/g, '_').trim().slice(0, 60);

/**
 * 生图队列的等待闸门：毫秒等待拆成 250ms 小片，随时可暂停（暂停不计时）也可取消。
 * 返回 false = 已取消，调用方应立刻结束本轮；true = 等待完成（或无需等待）。
 */
async function waitGenTurn(control: GenRunControl, ms: number): Promise<boolean> {
  let remaining = Math.max(0, Number(ms) || 0);
  while (true) {
    if (control.cancelled) return false;
    if (control.paused) { await sleep(100); continue; }
    if (remaining <= 0) return true;
    const slice = Math.min(250, remaining);
    await sleep(slice);
    if (control.cancelled) return false;
    if (!control.paused) remaining -= slice;
  }
}

/** 精准参考图上传前处理（对齐参考项目）：按官方参考画布等比缩放、居中白底补边并压平透明像素。
 *  V4.5 走三档画布（1024×1536 / 1472×1472 / 1536×1024）；V5 走 64px 网格且面积 ≤1MP。
 *  图片无法解码或尺寸无效时直接报错，避免发出模型读不了的参考图却照常扣费。 */
function preparePreciseReferences(refs: any[], model: string): any[] {
  const v5 = genExtras.isV5Model(model);
  return refs.map((ref, index) => {
    const raw = String(ref?.base64 || '').replace(/^data:[^,]*,/, '').trim();
    let image: any;
    try {
      image = nativeImage.createFromBuffer(Buffer.from(raw, 'base64'));
    } catch { image = null; }
    if (!image || image.isEmpty()) {
      throw new Error(`精准参考图 #${index + 1} 无法解码，请换用有效的 PNG、JPG 或 WebP 图片。`);
    }
    const { width, height } = image.getSize();
    if (!width || !height) {
      throw new Error(`精准参考图 #${index + 1} 尺寸无效，请换用有效的 PNG、JPG 或 WebP 图片。`);
    }
    const target = genExtras.preciseReferenceTarget(width, height, v5);
    const scale = Math.min(target.width / width, target.height / height);
    const fitW = Math.max(1, Math.round(width * scale));
    const fitH = Math.max(1, Math.round(height * scale));
    const fg = PNG.sync.read(image.resize({ width: fitW, height: fitH, quality: 'best' }).toPNG());
    const canvas = new PNG({ width: target.width, height: target.height });
    canvas.data.fill(255);
    const offsetX = Math.floor((target.width - fg.width) / 2);
    const offsetY = Math.floor((target.height - fg.height) / 2);
    for (let y = 0; y < fg.height; y += 1) {
      for (let x = 0; x < fg.width; x += 1) {
        const src = (y * fg.width + x) * 4;
        const dst = ((y + offsetY) * target.width + (x + offsetX)) * 4;
        const a = fg.data[src + 3] / 255;
        canvas.data[dst] = Math.round(fg.data[src] * a + 255 * (1 - a));
        canvas.data[dst + 1] = Math.round(fg.data[src + 1] * a + 255 * (1 - a));
        canvas.data[dst + 2] = Math.round(fg.data[src + 2] * a + 255 * (1 - a));
        canvas.data[dst + 3] = 255;
      }
    }
    return { ...ref, base64: PNG.sync.write(canvas).toString('base64') };
  });
}

ipcMain.handle('gen:run', async (event, payload = {}) => {
  if (genBusy) throw new Error('上一张还在生成，稍等一下');
  if (!activeKey()) throw new Error('先在「账户管理」里添加 NovelAI API Key');
  const prompt = String(payload.prompt || '').trim();
  if (!prompt) throw new Error('提示词不能为空');
  // 参考图与模型档位不匹配时在扣费/提交前拦下，请求里不会静默丢掉参考图。
  const baseOptions = nai.applyEffort({ ...payload, prompt, model: payload.model || genSettings.model, count: 1 });
  genExtras.validateGenerateExtras(baseOptions);
  // 精准参考图发送前先按官方参考画布缩放并白底补边；整批只处理一次，各张请求共用。
  const preparedPrecise = Array.isArray(baseOptions.preciseReferences) && baseOptions.preciseReferences.length
    ? preparePreciseReferences(baseOptions.preciseReferences, String(baseOptions.model || genSettings.model))
    : null;
  const batchCount = Math.min(100, Math.max(1, Math.round(Number(payload.batchCount) || 1)));
  const intervalMs = Math.min(3600, Math.max(0, Number(payload.batchInterval) || 0)) * 1000;
  const randomSeed = payload.seedMode === 'random';
  const group = String(payload.group || '').trim();
  // 接在哪一版后面；不传就是新开一条作品线。
  const parentId = typeof payload.parentId === 'string' ? payload.parentId.trim() : '';
  genBusy = true;
  const control: GenRunControl = { cancelled: false, paused: false, abort: new AbortController() };
  genControl = control;
  try {
    // 一次点击 = 一个版本：批量出的 N 张同属一版（files + seeds 一一对应），不再拆成 N 条记录。
    const now = new Date();
    const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
    const id = `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
    // 逐张进度只发给发起这次生成的窗口：事件里只有图片地址与本张种子，不依赖渲染层再去读历史。
    const sendProgress = (info: any) => {
      try { if (!event.sender.isDestroyed()) event.sender.send('gen:progress', { runId: id, ...info }); }
      catch { /* 窗口关掉不能中断生成 */ }
    };
    sendProgress({ stage: 'start', done: 0, total: batchCount });
    // 生成前取一次余额：与生成后的余额相减就是这次真实扣费（官方以 Actual 为准）。
    // 拿不到就记 null，不影响生成；刷新内部会更新余额缓存（当天的备份只留一份，不会重复堆文件）。
    const runAccount = activeAccount();
    const runKind = runAccount?.kind === 'relay' ? 'relay' : 'official';
    const preciseRefCount = Array.isArray(payload.preciseReferences) ? payload.preciseReferences.length : 0;
    const vibeRefCount = Array.isArray(payload.vibeImages) ? payload.vibeImages.length : 0;
    const beforeSub = await refreshSubscription(runAccount);
    const beforeAnlas = beforeSub?.anlas != null ? Number(beforeSub.anlas) : null;
    // 按真正要发出的参数再算一次预估（不依赖渲染层报价），落进记录里便于事后对账。
    const plannedEstimate = genExtras.estimateAnlas({
      model: String(baseOptions.model || payload.model || genSettings.model),
      effort: baseOptions.effort || payload.effort,
      width: payload.width, height: payload.height, steps: payload.steps, scale: payload.scale,
      action: payload.image ? 'img2img' : 'generate', strength: payload.strength,
      count: batchCount,
      preciseReferences: new Array(preciseRefCount).fill(1),
      vibeImages: new Array(vibeRefCount).fill(1),
      subscription: beforeSub || genSettings.subscription
    });
    const files: string[] = [];
    const seeds: number[] = [];
    let model = String(payload.model || genSettings.model || '');
    for (let batch = 0; batch < batchCount; batch++) {
      if (control.cancelled) break;
      // 张与张之间（batch > 0）：间隔等待、暂停、取消都在这里生效；暂停不计入间隔时间。
      if (batch > 0) {
        const turn = await waitGenTurn(control, intervalMs);
        if (!turn) break;
      }
      const seed = genExtras.batchSeed(payload.seed, batch, randomSeed || batch > 0);
      const userOptions = { ...payload, prompt, model: payload.model || genSettings.model, seed, count: 1, ...(preparedPrecise ? { preciseReferences: preparedPrecise } : {}) };
      const options = nai.applyEffort(userOptions);
      model = options.model;
      const built = nai.buildPayload(options);
      genExtras.applyGenerateExtras(built, options);
      // 只走普通出图请求（POST /ai/generate-image，一次返回整包 ZIP）：官方与中转都稳定。
      // 流式接口（generate-image-stream）经常中途被掐断，断了还要再补一次普通请求重画一轮，
      // 界面长时间挂着「流式中断，重画中」；这里不再尝试流式，也不再做回退，只留这一条稳定链路。
      const naiOpts = { ...naiSettings(), signal: control.abort.signal };
      const images: any[] = await nai.generateBuilt(built, naiOpts);
      if (control.cancelled) break;
      const dayDir = genDateDir();
      fs.mkdirSync(dayDir, { recursive: true });
      const prefix = safeFilePart(payload.fileNamePrefix);
      images.forEach((image: any) => {
        const ext = naiStream.detectImageExt(image.data);
        const name = prefix ? `${prefix}_${id}_${files.length + 1}.${ext}` : `${id}_${files.length + 1}.${ext}`;
        const abs = path.join(dayDir, name);
        fs.writeFileSync(abs, image.data);
        const rel = path.relative(rootDir, abs).replaceAll('\\', '/');
        files.push(rel);
        seeds.push(Number(seed));
        // 一张落盘就推一张：批量生成时先出的图先在画布里看得到。
        sendProgress({ stage: 'image', done: files.length, total: batchCount, batch,
          image: { file: rel, url: pathToFileURL(abs).href, seed: Number(seed) } });
      });
    }
    if (control.cancelled && !files.length) throw new Error('已停止生成');
    if (!files.length) throw new Error('没有返回图片');

    // 生成完成后同步余额并持久化缓存；与生成前的余额相减得到这次真实扣费。
    // 有订阅免费/电量抵扣时差值可能是 0，这也是有效的实测值，只有任一侧缺数才记 null。
    // 取消时跳过余额刷新（尽快把已落盘的张交回渲染层），本次扣费记 null。
    const afterSub = control.cancelled ? null : await refreshSubscription(runAccount);
    const afterAnlas = afterSub?.anlas != null ? Number(afterSub.anlas) : null;
    // 单次扣费理论上限：单张公式硬顶 140 Anlas + 参考附加费（精准 5/张/图、氛围 2/张且超 4 张另计）。
    // 超过上限的余额差不是本次扣费：中转站上游账号池切换/其它消费都会造成余额跳变（曾出现单张 1MP 被记 7103）。
    const costCeiling = Math.max(140 * batchCount
      + 5 * preciseRefCount * batchCount + 2 * vibeRefCount + 2 * Math.max(0, vibeRefCount - 4) * batchCount,
      plannedEstimate.amount * 3) + 60;
    const rawDiff = beforeAnlas != null && afterAnlas != null && afterAnlas <= beforeAnlas
      ? Math.max(0, Math.round((beforeAnlas - afterAnlas) * 100) / 100)
      : null;
    // 实测只信「同账户、且没超过理论上限」的余额差；其余记为 anomaly，界面标「余额异动」而不是实测扣费。
    const actualCost = rawDiff != null && rawDiff <= costCeiling ? rawDiff : null;
    const costAnomaly = rawDiff != null && rawDiff > costCeiling ? rawDiff : null;
    const history = readGenHistory();
    const fields = lineage.appendLineage(history, { id, parentId });
    const record = {
      id,
      createdAt: now.toLocaleString('zh-CN', { hour12: false }),
      model,
      prompt,
      negative: String(payload.negative || ''),
      effort: nai.normalizeEffort(payload.effort),
      reference: typeof payload.image === 'string' && payload.image.trim().length > 0,
      precise: Array.isArray(payload.preciseReferences) && payload.preciseReferences.length > 0,
      vibe: Array.isArray(payload.vibeImages) && payload.vibeImages.length > 0,
      group,
      fields: payload.fields && typeof payload.fields === 'object' ? payload.fields : null,
      // 角色提示词快照：settings 里只有当前值，历史必须自带当时的版本，回填才拿得回来。
      charCaptions: normalizeCharCaptions(payload.charCaptions),
      params: {
        width: Number(payload.width) || 832, height: Number(payload.height) || 1216,
        steps: Number(payload.steps) || 14, scale: Number(payload.scale) || 5,
        sampler: String(payload.sampler || 'k_euler'), seed: seeds[0], seeds, count: files.length,
        strength: payload.strength != null ? Number(payload.strength) : undefined,
        noise: payload.noise != null ? Number(payload.noise) : undefined,
        batchCount, interval: intervalMs / 1000,
        // 原数据回填时的采样标记与高级字段：历史版本线再次加载要能还原同一组参数。
        ...(payload.variety === true ? { variety: true } : {}),
        ...(typeof payload.ucPreset === 'number' ? { ucPreset: payload.ucPreset } : {}),
        ...(typeof payload.qualityToggle === 'boolean' ? { qualityToggle: payload.qualityToggle } : {}),
        ...(payload.noiseSchedule ? { noiseSchedule: String(payload.noiseSchedule) } : {}),
        ...(payload.cfgRescale != null && Number.isFinite(Number(payload.cfgRescale)) ? { cfgRescale: Number(payload.cfgRescale) } : {}),
        ...(typeof payload.sm === 'boolean' ? { sm: payload.sm } : {}),
        ...(typeof payload.smDyn === 'boolean' ? { smDyn: payload.smDyn } : {}),
        ...(payload.metaReplay && typeof payload.metaReplay === 'object'
          ? (() => { const replay = genExtras.normalizeMetaReplay(payload.metaReplay); return replay ? { metaReplay: replay } : {}; })()
          : {})
      },
      files,
      // 实测扣费：前后端余额差（官方 Actual），null 表示这次没取到两侧余额、无法实测。
      // 与报价的预估分开存，界面上分别标注「预估 / 实测」，不混为一谈。
      cost: { anlas: actualCost, before: beforeAnlas, after: afterAnlas, anomaly: costAnomaly, estimate: plannedEstimate.amount, accountKind: runKind },
      ...fields,
      operation: { kind: payload.image ? 'img2img' : 'generate' }
    };
    history.unshift(record);
    const kept = lineage.trimHistory(history);
    writeGenHistory(kept);
    const withUrls = genHistoryWithUrls([record])[0];
    return {
      record: withUrls, records: [withUrls], summary: genHistorySummary(record), total: kept.length,
      subscription: genSettings.subscription,
      ...(control.cancelled ? { cancelled: true } : {})
    };
  } finally {
    if (genControl === control) genControl = null;
    genBusy = false;
  }
});
// 生图队列控制：pause 只在当前批量的张与张之间生效（不打断正在采样的一帧，暂停不计入间隔）；
// cancel 中止在飞请求并唤醒暂停中的等待；已落盘的张由 gen:run 正常写成一条记录（带 cancelled: true）。
ipcMain.handle('gen:cancel', () => {
  const control = genControl;
  if (!control) return { ok: true, cancelled: false };
  control.cancelled = true;
  try { control.abort.abort(); } catch { /* 已结束 */ }
  return { ok: true, cancelled: true };
});
ipcMain.handle('gen:pause', (_e, paused) => {
  if (genControl) genControl.paused = Boolean(paused);
  return { ok: true, paused: Boolean(genControl?.paused), running: Boolean(genControl) };
});
ipcMain.handle('gen:quote', (_e, payload = {}) => genExtras.estimateAnlas(payload));
ipcMain.handle('gen:export-zip', async (_e, ids: string[]) => {
  const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
  const records = readGenHistory().filter((rec: any) => !wanted || wanted.has(String(rec.id)));
  if (!records.length) throw new Error('没有可导出的历史记录');
  const entries: Array<{ name: string; data: Buffer }> = [];
  const seen = new Set<string>();
  for (const rec of records) {
    for (const rel of rec.files || []) {
      const abs = path.resolve(rootDir, rel);
      if (!abs.startsWith(`${genRoot()}${path.sep}`) || !fs.existsSync(abs)) continue;
      let name = `${safeFilePart(rec.group || '未分组')}/${path.basename(abs)}`;
      if (seen.has(name)) name = `${safeFilePart(rec.id)}/${path.basename(abs)}`;
      seen.add(name);
      entries.push({ name, data: fs.readFileSync(abs) });
    }
  }
  if (!entries.length) throw new Error('历史图片文件都已不存在');
  const result = await dialog.showSaveDialog(win!, {
    defaultPath: `novelai-history-${new Date().toISOString().slice(0, 10)}.zip`,
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
  });
  if (result.canceled || !result.filePath) return false;
  fs.writeFileSync(result.filePath, zipWriter.makeZip(entries));
  return true;
});
// 备份导出：按勾选顺序把选中的历史图片导出为 001.png / 002.png…；只读原图，导出副本去掉内嵌元数据（PNG 文本/EXIF 等）。
// zip = 保存为一个压缩包；folder = 选择目录后逐个写出（同名序号文件已存在时先确认覆盖）。
ipcMain.handle('gen:backup-export', async (_e, items = [], mode = 'zip') => {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) throw new Error('没有选中的图片');
  const byId = new Map(readGenHistory().map((rec: any) => [String(rec.id), rec]));
  const entries: Array<{ name: string; data: Buffer }> = [];
  const seen = new Set<string>();
  for (const item of list) {
    const rec: any = byId.get(String(item?.id ?? ''));
    const file = String(item?.file ?? '');
    const files = Array.isArray(rec?.files) ? rec.files.map(String) : [];
    if (!rec || !file || !files.includes(file)) continue;
    const abs = path.resolve(rootDir, file);
    if (!abs.startsWith(`${genRoot()}${path.sep}`) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    if (seen.has(abs)) continue;
    seen.add(abs);
    const name = `${String(entries.length + 1).padStart(3, '0')}${path.extname(abs).toLowerCase() || '.png'}`;
    entries.push({ name, data: imageSanitize.stripImageMetadata(fs.readFileSync(abs)) });
  }
  if (!entries.length) throw new Error('选中的图片文件都已不存在');
  if (mode === 'folder') {
    const picked = await dialog.showOpenDialog(win!, { title: '选择备份导出文件夹', properties: ['openDirectory', 'createDirectory'] });
    const dir = picked.filePaths?.[0];
    if (picked.canceled || !dir) return false;
    const clashes = entries.filter(entry => fs.existsSync(path.join(dir, entry.name)));
    if (clashes.length) {
      const confirm = await dialog.showMessageBox(win!, {
        type: 'warning', buttons: ['取消', '覆盖'], defaultId: 0, cancelId: 0,
        title: '目标文件夹已有同名文件',
        message: `目标文件夹已有 ${clashes.length} 个同名序号文件（如 ${clashes[0].name}）`,
        detail: '继续会覆盖这些旧文件；原始历史图片不会被改动。'
      });
      if (confirm.response !== 1) return false;
    }
    for (const entry of entries) fs.writeFileSync(path.join(dir, entry.name), entry.data);
    return true;
  }
  const result = await dialog.showSaveDialog(win!, {
    defaultPath: `novelai-backup-${new Date().toISOString().slice(0, 10)}.zip`,
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
  });
  if (result.canceled || !result.filePath) return false;
  fs.writeFileSync(result.filePath, zipWriter.makeZip(entries));
  return true;
});
// 扫描转换/反推命名的图片：gen:convert-index 只返回清单，gen:convert-commit 一次性写入索引记录。
function findConvertCandidates() {
  const pattern = /^(converted|reverse|转换|反推)/i;
  const candidates: string[] = [];
  const scan = (dir: string, depth: number) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || candidates.length >= 200) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(full, depth + 1);
      else if (IMAGE_EXTS.has(path.extname(entry.name).toLowerCase()) && pattern.test(entry.name)) {
        candidates.push(path.relative(rootDir, full).replaceAll('\\', '/'));
      }
    }
  };
  scan(rootDir, 0);
  return candidates;
}
ipcMain.handle('gen:convert-index', async () => findConvertCandidates());
// 把转换图片补成历史记录：由主进程读改写，渲染层不再拿摘要整表回写。
ipcMain.handle('gen:convert-commit', () => {
  const files = findConvertCandidates();
  if (!files.length) return { added: 0 };
  const list = readGenHistory();
  const existing = new Set<string>();
  for (const rec of list) for (const rel of Array.isArray(rec?.files) ? rec.files : []) existing.add(String(rel));
  const added: any[] = [];
  for (const rel of files) {
    if (existing.has(rel)) continue;
    added.push({
      id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), model: '转换图片',
      prompt: rel, files: [rel], group: ''
    });
  }
  if (!added.length) return { added: 0 };
  const next = lineage.trimHistory(lineage.normalizeHistory([...added, ...list]).list);
  writeGenHistory(next);
  return { added: added.length };
});
// 历史图片复制到系统剪贴板（位图，可直接粘贴到聊天/绘图软件）。
ipcMain.handle('gen:copy-image', (_e, rel) => {
  const input = String(rel || '').trim();
  if (!input) return false;
  const abs = path.resolve(rootDir, input);
  if (!abs.startsWith(`${genRoot()}${path.sep}`) || !fs.existsSync(abs)) return false;
  const img = nativeImage.createFromPath(abs);
  if (img.isEmpty()) return false;
  clipboard.writeImage(img);
  return true;
});
// 历史网格缩略图：原图普遍 1024² 以上，一页几十张直接解码会把界面拖卡。
// 首次请求时用 nativeImage 缩到长边 420 存成 JPEG 缓存，命中缓存直接返回路径。
const THUMB_MAX = 420;
const genThumbDir = () => path.join(rootDir, '.cache', 'gen-thumbs');
ipcMain.handle('gen:thumb', (_e, rel) => {
  const input = String(rel || '').trim();
  if (!input) return null;
  const abs = path.resolve(rootDir, input);
  if (!abs.startsWith(`${genRoot()}${path.sep}`) || !fs.existsSync(abs)) return null;
  const stat = fs.statSync(abs);
  const name = `${path.basename(abs, path.extname(abs))}-${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}.jpg`;
  const out = path.join(genThumbDir(), name);
  if (!fs.existsSync(out)) {
    const img = nativeImage.createFromPath(abs);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const scale = Math.min(1, THUMB_MAX / Math.max(width || 1, height || 1));
    const small = scale < 1
      ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' })
      : img;
    fs.mkdirSync(genThumbDir(), { recursive: true });
    fs.writeFileSync(out, small.toJPEG(80));
  }
  return pathToFileURL(out).href;
});
// 读取图片为 base64（参考图用）：接受 data/ 相对路径或用户选择的绝对路径。
ipcMain.handle('image:base64', (_e, input) => {
  if (typeof input !== 'string' || !input.trim()) return null;
  const resolved = path.resolve(rootDir, input);
  const allowed = resolved.startsWith(`${imageRoot()}${path.sep}`)
    || resolved.startsWith(`${genImages()}${path.sep}`)
    || path.isAbsolute(input);
  if (!allowed || !fs.existsSync(resolved)) return null;
  return fs.readFileSync(resolved).toString('base64');
});
// 整表回写（老通道，仅保留给外部脚本/兼容；渲染层已改走下面的单条/批量 patch，避免把摘要写回覆盖全文）。
ipcMain.handle('gen:save-history', (_e, list) => {
  if (!Array.isArray(list)) return false;
  const { list: normalized } = lineage.normalizeHistory(list);
  writeGenHistory(lineage.trimHistory(normalized));
  return true;
});
// 白名单 patch（trashed / group / archive）：只改命中的记录、只写一次盘，返回受影响记录的摘要供渲染层校准。
function applyHistoryPatch(ids: any[], patch: any) {
  const wanted = new Set((Array.isArray(ids) ? ids : [ids]).map((id: any) => String(id)));
  const clean: any = {};
  if (patch && typeof patch === 'object') {
    if (typeof patch.trashed === 'boolean') clean.trashed = patch.trashed;
    if (typeof patch.group === 'string') clean.group = patch.group.trim().slice(0, 60);
    if (Object.prototype.hasOwnProperty.call(patch, 'archive')) clean.archive = patch.archive && typeof patch.archive === 'object' ? patch.archive : null;
  }
  if (!wanted.size || !Object.keys(clean).length) return [];
  const list = readGenHistory().slice();
  const changed: any[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const rec = list[i];
    if (!rec || !wanted.has(String(rec.id))) continue;
    const next = { ...rec, ...clean };
    list[i] = next;
    changed.push(next);
  }
  if (!changed.length) return [];
  writeGenHistory(list);
  return changed.map(genHistorySummary);
}
ipcMain.handle('gen:history-patch', (_e, payload = {}) => {
  const records = applyHistoryPatch([payload?.id], payload?.patch);
  return { ok: records.length > 0, record: records[0] || null };
});
ipcMain.handle('gen:history-patch-many', (_e, payload = {}) => {
  const records = applyHistoryPatch(payload?.ids, payload?.patch);
  return { ok: true, records };
});
// 删除记录里的指定图片：整条全部选中 → 整条移入回收站（文件保留）；只选部分 → 文件移进回收站目录，
// 记录保留其余图片并与 params.seeds 同步摘掉同下标；一次写盘并返回受影响记录的摘要。
ipcMain.handle('gen:history-remove-images', (_e, targets = []) => {
  const picks = new Map<string, Set<string>>();
  for (const target of Array.isArray(targets) ? targets : []) {
    const id = String(target?.id ?? '');
    const file = String(target?.file ?? '');
    if (!id || !file) continue;
    const set = picks.get(id) ?? new Set<string>();
    set.add(file);
    picks.set(id, set);
  }
  if (!picks.size) return { ok: false, records: [] };
  const list = readGenHistory().slice();
  const changed: any[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const rec = list[i];
    const pick = picks.get(String(rec?.id ?? ''));
    if (!pick) continue;
    const files = Array.isArray(rec.files) ? rec.files : [];
    const hit = files.filter((file: any) => pick.has(String(file)));
    if (!hit.length) continue;
    let next: any;
    if (hit.length >= files.length) {
      next = { ...rec, trashed: true };
    } else {
      const nextFiles = [...files];
      const nextSeeds = Array.isArray(rec.params?.seeds) ? [...rec.params.seeds] : [];
      for (let j = files.length - 1; j >= 0; j -= 1) {
        if (!pick.has(String(files[j]))) continue;
        nextFiles.splice(j, 1);
        if (j < nextSeeds.length) nextSeeds.splice(j, 1);
        trashPath(String(files[j]));
      }
      const { images: _oldImages, ...rest } = rec;
      next = { ...rest, files: nextFiles, params: rec.params ? { ...rec.params, seeds: nextSeeds } : rec.params };
    }
    list[i] = next;
    changed.push(next);
  }
  if (!changed.length) return { ok: false, records: [] };
  writeGenHistory(list);
  return { ok: true, records: changed.map(genHistorySummary) };
});
// 永久删除记录的图片文件：只动生成目录里的，避免历史 JSON 里混进外部路径时误删。
function removeGenFiles(files: string[]) {
  for (const rel of files) {
    const abs = path.resolve(rootDir, rel);
    if (abs.startsWith(`${genRoot()}${path.sep}`)) { try { fs.unlinkSync(abs); } catch {} }
  }
}
// 删除一版：有子版就把子版接到上一版；删的是根则把每个子版提升为独立作品。
ipcMain.handle('gen:delete', (_e, id) => {
  const { list, removed } = lineage.deleteVersion(readGenHistory(), String(id));
  if (!removed) return false;
  removeGenFiles(removed.files || []);
  writeGenHistory(list);
  return true;
});
// 批量永久删除（回收站多选）：与单条同一套重挂 / 提升规则，只写一次盘、只刷新一次历史。
ipcMain.handle('gen:delete-many', (_e, ids) => {
  const wanted = Array.isArray(ids) ? ids.map((id: any) => String(id)) : [];
  if (!wanted.length) return 0;
  let list = readGenHistory();
  const files: string[] = [];
  let removed = 0;
  for (const id of wanted) {
    const result = lineage.deleteVersion(list, id);
    if (!result.removed) continue;
    list = result.list;
    removed += 1;
    files.push(...(result.removed.files || []));
  }
  if (!removed) return 0;
  removeGenFiles(files);
  writeGenHistory(list);
  return removed;
});

const importsPath = () => path.join(rootDir, 'prompt_imports.json');
function readImports() { return readJsonArray(importsPath()); }
function cleanWeight(value: any) { const n = Number(value); return Number.isFinite(n) ? Math.round(Math.min(10, Math.max(-10, n)) * 100) / 100 : 1; }

// 从图片元数据读提示词与生成参数：NovelAI Comment JSON / WebUI parameters / ComfyUI prompt。
// 支持 PNG（含透明通道隐写）、JPG/JPEG、WebP；离线本地解析，不发网络请求。
ipcMain.handle('png:read', async (_e, chosenPath) => {
  let file = typeof chosenPath === 'string' ? chosenPath : '';
  if (!file) {
    const result = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: '图片（PNG / JPG / WebP）', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    });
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
// 原来的脚本 UA 能正常通过 Danbooru/Cloudflare；浏览器 UA 反而会被 Challenge 拦成 403。
const DANBOORU_UA = 'artist-string-manager';
const danbooruJsonHeaders = { 'User-Agent': DANBOORU_UA, Accept: 'application/json' };
const danbooruImageHeaders = { 'User-Agent': DANBOORU_UA, Referer: 'https://danbooru.donmai.us/', Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' };
function danbooruImagePath(url: any) {
  const parsed = new URL(String(url));
  if (!/(^|\.)donmai\.us$/i.test(parsed.hostname)) throw new Error('不支持的图片域名');
  const hash = crypto.createHash('md5').update(parsed.href).digest('hex');
  const ext = (parsed.pathname.match(/\.(jpe?g|png|webp|gif)$/i) || [null, 'jpg'])[1].toLowerCase();
  return path.join(danbooruCache(), `${hash}.${ext}`);
}
// 只走 Chromium 网络栈（继承系统代理）。Node fetch 在部分网络下连不上，不再作为兜底。
async function fetchOnce(url: string, headers: any, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await net.fetch(url, { headers, signal: controller.signal });
  } catch (error: any) {
    const cause = error?.cause?.code || error?.cause?.message || '';
    throw new Error(`网络请求失败（${error?.name || 'Error'}${cause ? `:${cause}` : ''}）`);
  } finally {
    clearTimeout(timer);
  }
}
async function fetchDanbooru(url: string, headers: any, timeoutMs = 20000) {
  return fetchOnce(url, headers, timeoutMs);
}
// 搜索词清洗：search 与 count 必须走同一份，否则总数与列表对不上。
function danbooruQuery(raw: any): string {
  return String(raw || '').trim().replace(/^artist\s*[:：]\s*/i, '').trim();
}
ipcMain.handle('danbooru:search', async (_e, query, limit = 24, page = 1) => {
  const q = danbooruQuery(query);
  if (!q) return [];
  const size = Math.min(48, Number(limit) || 24);
  const targetPage = Math.max(1, Math.floor(Number(page) || 1));
  const url = `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(q)}&limit=${size}&page=${targetPage}`;
  const response = await fetchDanbooru(url, danbooruJsonHeaders, 12000);
  if (!response.ok) throw new Error(`Danbooru 返回 ${response.status}`);
  const posts: any = await response.json();
  return posts.filter((post: any) => post.preview_file_url || post.large_file_url || post.file_url).map((post: any) => ({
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
// 计数单独一个 IPC：搜索与计数错开成两次请求，避免 Danbooru 匿名限流；失败返回 0，由界面降级成「第 X 页」。
ipcMain.handle('danbooru:count', async (_e, query) => {
  const q = danbooruQuery(query);
  if (!q) return 0;
  try {
    const url = `https://danbooru.donmai.us/counts/posts.json?tags=${encodeURIComponent(q)}`;
    const response = await fetchDanbooru(url, danbooruJsonHeaders, 12000);
    if (!response.ok) return 0;
    const data: any = await response.json();
    const count = Number(data?.counts?.posts);
    return Number.isFinite(count) && count > 0 ? count : 0;
  } catch {
    return 0;
  }
});
async function ensureDanbooruImage(imageUrl: any) {
  const target = danbooruImagePath(imageUrl);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(danbooruCache(), { recursive: true });
    const response = await fetchDanbooru(String(imageUrl), danbooruImageHeaders, 30000);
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
  const item = (groups[groupName].tags || []).find((tag: any) => parser.normalizeTextKey(tag.text) === parser.normalizeTextKey(tagText));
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
// 面板翻页专用：offset 起取 limit 条并回传命中总数；与 dict:search 共用底层 rankAll。
ipcMain.handle('dict:search-page', (_e, query, limit, offset) => dict.searchPage(query, limit, offset));
// 词典下载：GitHub raw 在国内经常连不上，按「CDN → 镜像 → 原站」多地址回退，net/Node 两种网络栈都试。
const DICT_DOWNLOAD_URLS = [
  'https://cdn.jsdelivr.net/gh/LBEILC/NovelAIPromptStudio@main/electron/data/dso-dictionary.json',
  'https://ghproxy.net/https://raw.githubusercontent.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json',
  'https://raw.gitmirror.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json',
  'https://raw.githubusercontent.com/LBEILC/NovelAIPromptStudio/main/electron/data/dso-dictionary.json'
];
async function downloadDictionaryFile() {
  const failures: string[] = [];
  for (const url of DICT_DOWNLOAD_URLS) {
    const host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
    try {
      // fetchOnce 内部已经并发竞速两条网络通道，这里每个地址只跑一轮。
      const response = await fetchOnce(url, { 'User-Agent': 'artist-string-manager', Accept: 'application/json' }, 15000);
      if (!response.ok) { failures.push(`${host} HTTP ${response.status}`); continue; }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < 1024) { failures.push(`${host} 内容过短（${buffer.length}B）`); continue; }
      return { buffer, url, host };
    } catch (error: any) {
      failures.push(`${host}：${error?.cause?.code || error?.cause?.message || error?.message || '失败'}`);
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

// 内置艺术字体包：字体文件落在 data/fonts/，只由主进程下载与读取；渲染层拿字节注册 FontFace。
// 与词典下载同一策略：CDN → 镜像 → raw 逐个回退，单地址只跑一轮（fetchOnce 内部已竞速两条网络栈）。
const artFontDir = () => path.join(rootDir, 'fonts');
const artFontPath = (id: string) => path.join(artFontDir(), artFontOf(id as any).file);
const artFontList = () => ART_FONTS.map(font => ({
  id: font.id, label: font.label, family: font.family,
  downloaded: fs.existsSync(artFontPath(font.id))
}));
ipcMain.handle('font:list', () => artFontList());
ipcMain.handle('font:buffer', (_e, id: string) => {
  if (!isArtFontId(id)) return null;
  const file = artFontPath(id);
  return fs.existsSync(file) ? new Uint8Array(fs.readFileSync(file)) : null;
});
ipcMain.handle('font:download', async (_e, id: string) => {
  if (!isArtFontId(id)) throw new Error('未知字体');
  const font = artFontOf(id);
  const failures: string[] = [];
  let buffer: Buffer | null = null;
  for (const url of font.urls) {
    try {
      const response = await fetchOnce(url, { 'User-Agent': 'artist-string-manager' }, 30000);
      if (!response.ok) { failures.push(`HTTP ${response.status}`); continue; }
      const data = Buffer.from(await response.arrayBuffer());
      // TTF 头部必须是 00 01 00 00（或 OTTO）；下载到 HTML 错误页时就拒绝落盘。
      if (data.length < 1024 || !(['\x00\x01\x00\x00', 'OTTO'].includes(data.subarray(0, 4).toString('latin1')))) {
        failures.push(`内容不是字体文件（${data.length}B）`); continue;
      }
      buffer = data;
      break;
    } catch (error: any) {
      failures.push(error?.message || '失败');
    }
  }
  if (!buffer) throw new Error(`字体下载失败：${failures.slice(0, 3).join('；')}`);
  fs.mkdirSync(artFontDir(), { recursive: true });
  fs.writeFileSync(artFontPath(id), buffer);
  return artFontList();
});
ipcMain.handle('dict:import', async (_e, chosenPath) => {
  let file = typeof chosenPath === 'string' ? chosenPath : '';
  if (!file) {
    const result = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: '词典文件', extensions: ['json', 'csv', 'txt'] }] });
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
ipcMain.handle('translation:google', async (_e, texts, target) => {
  const fetchImpl: any = net?.fetch ? net.fetch.bind(net) : fetch;
  return translationService.translateGoogle(texts, translationKey, fetchImpl, target);
});
// 按分组批量修正译名：词典优先、Google 补漏、强制覆盖旧 note（不再因"已有说明"跳过）。
// 覆盖前整库备份，返回旧 note 快照供一键撤回。画师分组与整串不动。
ipcMain.handle('notes:retranslate', async (_e, groupName) => {
  const g = groups[groupName];
  if (!g || !Array.isArray(g.tags) || groupName.startsWith('画师') || groupName === parser.MERGE_STRING) throw new Error('该分组不支持批量修正译名');
  const tags = g.tags.filter((t: any) => t && typeof t === 'object' && String(t.text || '').trim());
  if (!tags.length) return { changed: 0, byDictionary: 0, byGoogle: 0, backup: '', notes: {} };
  // 覆盖前备份整库（沿用现有 .bak 约定，pruneTrash 不管它，永久保留）。
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  let backup = '';
  try { backup = backupFile(dataPath(), `notes-${stamp}`); } catch (e: any) { throw new Error(`备份失败，已中止：${e.message}`); }
  if (!backup) throw new Error('备份失败，已中止：词库文件不存在');
  const oldNotes = Object.fromEntries(tags.map((t: any) => [t.text, String(t.note ?? '')]));
  const hasZh = (value: any) => /[\u4e00-\u9fff]/.test(String(value || ''));
  const results = new Array(tags.length).fill('');
  const pending: number[] = [];
  tags.forEach((t: any, i: number) => {
    const zh = String(dict?.zh?.(t.text) || '').trim();
    if (zh && zh !== t.text && hasZh(zh)) results[i] = zh;
    else pending.push(i);
  });
  let byDictionary = tags.length - pending.length;
  let byGoogle = 0;
  if (pending.length) {
    if (!translationKey) throw new Error('词典未覆盖的词需要 Google 翻译，但尚未配置密钥；请在「在线翻译设置」里配置后重试');
    const fetchImpl: any = net?.fetch ? net.fetch.bind(net) : fetch;
    let translated: any[] = [];
    for (let i = 0; i < pending.length; i += 128) translated.push(...await translationService.translateGoogle(pending.slice(i, i + 128).map(j => tags[j].text), translationKey, fetchImpl));
    pending.forEach((tagIndex, n) => { const zh = String(translated[n] || '').trim(); if (zh && zh !== tags[tagIndex].text && hasZh(zh)) { results[tagIndex] = zh; byGoogle++; } });
  }
  let changed = 0;
  tags.forEach((t: any, i: number) => { if (results[i] && results[i] !== String(t.note ?? '')) { t.note = results[i]; changed++; } });
  if (changed) save();
  return { changed, byDictionary, byGoogle, backup, notes: oldNotes };
});
// 撤回批量修正：只把备份里该分组各词条的 note 还原，不动备份之后的其它改动。
ipcMain.handle('notes:undo', (_e, { backup, group, notes }) => {
  if (!backup || typeof backup !== 'string' || !/^artist_group_tags\.json\.notes-\d+\.bak$/.test(path.basename(backup))) throw new Error('无效的备份文件');
  // 备份已迁到 data/.backups/；早期版本留在数据根目录，两个位置都认，旧记录仍可撤回。
  const name = path.basename(backup);
  const abs = [path.join(backupRoot(), name), path.join(path.dirname(dataPath()), name)].find(candidate => fs.existsSync(candidate));
  if (!abs) throw new Error('备份文件不存在');
  const saved = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const g = groups[group];
  if (!g || !Array.isArray(g.tags) || !saved?.[group] || !notes || typeof notes !== 'object') throw new Error('撤回数据无效');
  // 以调用方传来的旧 note 为准还原（back up 里的同名字段也核对，防止备份被换）。
  let restored = 0;
  for (const t of g.tags) {
    if (!t || !Object.prototype.hasOwnProperty.call(notes, t.text)) continue;
    const old = notes[t.text];
    const inBackup = (saved[group].tags || []).find((x: any) => x && x.text === t.text);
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
  // 'report'：同组重名交回渲染层统一弹窗，由用户决定保留哪条或编辑词库那条。
  const reportConflicts = data.conflictMode === 'report';
  const conflicts: any[] = [];
  // 跨分组去重：粘贴到新分组时，库中别的分组已有的同名词条默认按重复跳过；
  // 只有调用方显式标了 move 才把原词条（连图片）搬进目标分组。
  const dedupeAcross = Boolean(data.dedupeAcross);
  const importEntries = data.importEntries !== false;
  const saveRaw = data.saveRaw !== false;
  // 整串存到哪里：调用方指定分组；不指定才退回「整合串」（兼容旧调用）。
  const rawTarget = String(data.rawTarget || '').trim();
  const mode = ['merge', 'artist', 'tag'].includes(data.mode) ? data.mode : 'merge';
  const list = Array.isArray(data.entries) ? data.entries : [];
  const created = new Date().toLocaleString('zh-CN', { hour12: false });
  const affected = new Map<any, any>();
  let added = 0, skipped = 0, moved = 0;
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
    const existing = (g.tags || []).find((t: any) => parser.normalizeTextKey(t.text) === normKey);
    if (skipDuplicates && existing) {
      if (reportConflicts) {
        conflicts.push({
          key: `${target}\u0000${normKey}`,
          group: target,
          existingIndex: g.tags.indexOf(existing),
          existing,
          incoming: {
            group: target,
            text,
            weight: item.weight != null && Number.isFinite(Number(item.weight)) ? w : (Number(existing.weight) || 1),
            display_name: String(item.name || data.name || '').trim(),
            note: String(item.zh || '').trim()
          }
        });
        continue;
      }
      if (!existing.note && item.zh && !target.startsWith('画师')) existing.note = String(item.zh).trim();
      skipped++;
      continue;
    }
    const zhNote = String(item.zh || '').trim() || (!target.startsWith('画师') ? parser.translateTag(text, target, dict) : '');
    if (dedupeAcross) {
      const others: Array<{ group: string; tag: any }> = [];
      for (const otherName of Object.keys(groups)) {
        if (otherName === target || otherName === parser.MERGE_STRING) continue;
        const otherTags: any[] = groups[otherName]?.tags || [];
        const hit = otherTags.find((t: any) => parser.normalizeTextKey(t.text) === normKey);
        if (hit) others.push({ group: otherName, tag: hit });
      }
      if (others.length) {
        // 不移动 = 库中已有同名词条，就是重复，直接跳过，不写第二份。
        if (!item.move) { skipped++; continue; }
        const [first] = others;
        // 移动时把其余分组里的同名副本一并清掉，真正收敛成一条。
        for (const hit of others) {
          const list = groups[hit.group]?.tags || [];
          const at = list.indexOf(hit.tag);
          if (at >= 0) list.splice(at, 1);
        }
        const carried: any = { ...first.tag, text };
        carried.weight = item.weight != null && Number.isFinite(Number(item.weight)) ? w : (Number(first.tag.weight) || 1);
        if (!carried.note && zhNote) carried.note = zhNote;
        if (carried.folder) carried.folder = moveFolderToGroup(carried.folder, target);
        g.tags.push(carried);
        affected.set(target, (affected.get(target) || 0) + 1);
        added++;
        moved++;
        continue;
      }
    }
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
  let rawSavedTo = '';
  if (saveRaw && raw.trim()) {
    // 父分组只作目录，不能挂词条；指定了不可写分组时退回「词条」大组，避免整串丢失。
    const isParent = (name: string) => Object.keys(groups).some(key => groups[key]?.parent === name);
    const dest = groups[rawTarget] && !isParent(rawTarget) ? rawTarget : TAG_GROUP;
    ensureCategory(dest);
    const breakdownSummary = [...affected.entries()].map(([k, v]) => `${String(k).replace('画师/', '')} ${v}`).join(' · ');
    groups[dest].tags.unshift({
      text: raw,
      weight: 1,
      link: '',
      folder: '',
      display_name: name || raw.replace(/\s+/g, ' ').slice(0, 28),
      labels: ['整串', list.length ? `${list.length}词` : '仅留档'],
      note: `${created}${breakdownSummary ? ` · ${breakdownSummary}` : list.length ? ` · 入库 ${added} 条` : ' · 仅留档，未解析'}`
    });
    mergeSaved = true;
    rawSavedTo = dest;
  }
  save();
  const record = { id: Date.now(), created, name, raw, mode, count: added, skipped, moved, importEntries, saveRaw, mergeSaved, rawTarget: rawSavedTo, breakdown: Object.fromEntries(affected) };
  // 只有真正的「粘贴/导入」才写导入历史；Danbooru 整组入库（raw 为空）不污染时间线。
  if (raw.trim()) {
    const imports = readImports();
    imports.unshift(record);
    writeJsonFile(importsPath(), imports.slice(0, 200));
  }
  return { added, skipped, moved, created, mergeSaved, rawTarget: rawSavedTo, breakdown: record.breakdown, ...(reportConflicts ? { conflicts } : {}) };
});
ipcMain.handle('prompt:imports', () => readImports());

// AI 创作（阶段 1）：通道与逻辑都在 ipc/ai.ts，这里只把「当前数据目录」交出去。
// rootDir 在 app.whenReady 内才赋值，所以传函数而不是值。
//
// P3：提案写回的生图桥接。只暴露「快照」与「窄补丁写回」两件事，复用同一个 genSettings 对象与
// writeGenSettings()，不让 AI 模块自己读写 settings.json，也不新建第二套设置存储。
function aiGenSnapshot() {
  return {
    promptSegments: Array.isArray(genSettings.promptSegments) ? genSettings.promptSegments : [],
    negativeSegments: Array.isArray(genSettings.negativeSegments) ? genSettings.negativeSegments : [],
    steps: Number(genSettings.steps) || 14,
    model: String(genSettings.model || ''),
    modelKeys: nai.MODELS.map((item: any) => String(item.key))
  };
}
function aiGenApply(patch: any) {
  if (!patch || typeof patch !== 'object') return { ok: false as const, message: '写回内容无效' };
  // 先校验再改内存，避免校验失败时留下半截改动。
  const nextPrompt = Array.isArray(patch.promptSegments) ? normalizeSegmentList(patch.promptSegments) : null;
  const nextNegative = Array.isArray(patch.negativeSegments) ? normalizeSegmentList(patch.negativeSegments) : null;
  let nextSteps: number | null = null;
  if (patch.steps != null) {
    const steps = Math.round(Number(patch.steps));
    if (!Number.isFinite(steps)) return { ok: false as const, message: '步数不是有效数字' };
    nextSteps = Math.min(50, Math.max(1, steps));
  }
  let nextModel: string | null = null;
  if (typeof patch.model === 'string' && patch.model.trim()) {
    const model = patch.model.trim();
    if (!nai.MODELS.some((item: any) => item.key === model)) {
      return { ok: false as const, message: `模型 ${model} 不在 NAI 模型清单内` };
    }
    nextModel = model;
  }
  if (nextPrompt) genSettings.promptSegments = nextPrompt;
  if (nextNegative) genSettings.negativeSegments = nextNegative;
  if (nextSteps != null) genSettings.steps = nextSteps;
  if (nextModel) genSettings.model = nextModel;
  fs.mkdirSync(genRoot(), { recursive: true });
  writeGenSettings();
  // 通知所有窗口重新读取设置与历史：生成页据此刷新分段/参数，避免旧状态回写覆盖 AI 写回。
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try { win.webContents.send('gen:changed', { source: 'ai' }); } catch { /* 窗口关掉不影响写回结果 */ }
  }
  return { ok: true as const, snapshot: aiGenSnapshot() };
}
registerAiIpc({
  getRootDir: () => rootDir,
  gen: { snapshot: aiGenSnapshot, apply: aiGenApply }
});
// 所长 NovelAI 个人法典（nai4.top）：不内置数据，首次进入联网拉取三套页面并缓存到 rootDir/.cache；
// 走 Electron 网络栈（继承系统代理 / VPN）；无 net.fetch 时（冒烟桩）退回全局 fetch。
registerCodexIpc({
  getRootDir: () => rootDir,
  fetch: (url, init) => (net && typeof net.fetch === 'function' ? net.fetch(url, init) : fetch(url, init))
});
