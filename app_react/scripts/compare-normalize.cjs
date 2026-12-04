#!/usr/bin/env node
// 阶段 4：数据内核对照。比较「旧 main.cjs 原源码」与「新 dist-electron/main.js」的
// migrateSchema / normalize / migrateGroupSections 输出。
// 方法：Module._compile 在内存加载并注入测试钩子，electron 用 stub（whenReady 永不 resolve），
// 全程不触发 app ready、不读写真实 data；rootDir 指向临时目录。
// 输入：合成用例覆盖每条迁移规则 + data/.audit-baseline 黄金样本（只读）。
// 用法：node scripts/compare-normalize.cjs（需先 npm run build）
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const OLD_MAIN = path.join(PROJECT_ROOT, 'app_electron', 'main.cjs');
const NEW_MAIN = path.resolve(__dirname, '..', 'dist-electron', 'main.js');
const BASELINE_SAMPLE = path.join(PROJECT_ROOT, 'data', '.audit-baseline', 'artist_group_tags.json');
const LIVE_SAMPLE = path.join(PROJECT_ROOT, 'data', 'artist_group_tags.json');

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'artist-normalize-'));

const electronStub = {
  app: {
    isPackaged: false,
    getPath: () => TMP_ROOT,
    setPath: () => {},
    whenReady: () => new Promise(() => {}),
    on: () => {},
    quit: () => {},
    requestSingleInstanceLock: () => true,
    getVersion: () => '0.0.0'
  },
  BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
  ipcMain: { handle: () => {} },
  dialog: { showErrorBox: () => {}, showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  clipboard: { writeText: () => {}, readText: () => '' },
  shell: { openPath: async () => '', openExternal: () => {} },
  net: { fetch: undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) }
};

const HOOK = `
;module.exports.__test = {
  migrateSchema, normalize, mergeGroups, ensureCategory, migrateGroupSections, safeName, normalizeSections,
  setState(next, sec) { groups = next; migrated = false; sections = sec || []; },
  getState() { return { groups, migrated, sections }; },
  setRoot(p) { rootDir = p; },
  setDict(api) { dict = api; }
};
`;

function loadWithHook(file, label) {
  if (!fs.existsSync(file)) { console.error(`[缺失] ${file}`); process.exit(2); }
  const src = fs.readFileSync(file, 'utf8') + HOOK;
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  try { m._compile(src, file); }
  finally { Module._load = origLoad; }
  if (!m.exports.__test) { console.error(`[${label}] 未注入测试钩子`); process.exit(2); }
  return m.exports.__test;
}

const OLD = loadWithHook(OLD_MAIN, 'old');
const NEW = loadWithHook(NEW_MAIN, 'new');
OLD.setRoot(TMP_ROOT);
NEW.setRoot(TMP_ROOT);

const tag = (text, extra = {}) => ({ text, ...extra });
const fixtures = [
  { name: 'empty + seedCategories', groups: {}, seed: true },
  {
    name: 'legacy 别名分组（质量标签/动作姿势/镜头/构图/外貌和身体）',
    groups: {
      '质量标签': { tags: [tag('masterpiece')] },
      '动作姿势': { tags: [tag('standing')] },
      '镜头': { tags: [tag('close-up')] },
      '构图': { tags: [tag('depth of field')] },
      '外貌和身体': { tags: [tag('long hair')] }
    }
  },
  { name: '重复段 2D/2D/油画', groups: { '2D/2D/油画': { tags: [tag('oil painting')] } } },
  { name: '顶级分组带 parent', groups: { '画质': { parent: '画面', tags: [tag('best quality')] } } },
  { name: '自己当父级', groups: { '画师': { parent: '画师', tags: [] } } },
  { name: 'X（导入 2）并回 X', groups: { '画质': { tags: [tag('best quality')] }, '画质（导入 2）': { tags: [tag('best quality'), tag('highres')] } } },
  { name: '画师/画师 并回画师', groups: { '画师': { tags: [] }, '画师/画师': { tags: [tag('artist:foo')] } } },
  { name: '顶级 2D/油画 → 画师子分类', groups: { '画师': { tags: [] }, '2D': { tags: [tag('artist:a')] }, '油画': { tags: [tag('artist:b')] } } },
  {
    name: '旧两层画师分组（2D/foo、油画/bar）',
    groups: {
      '画师': { tags: [] }, '画师/2D': { parent: '画师', tags: [] }, '画师/油画': { parent: '画师', tags: [] },
      '2D/foo': { tags: [tag('artist:c')] }, '油画/bar': { tags: [tag('artist:d')] }
    }
  },
  { name: '父分类挂词条 → 并入首个子分类', groups: { '画师': { tags: [tag('artist:root')] }, '画师/2D': { parent: '画师', tags: [tag('artist:a')] } } },
  { name: '段落标记伪词条被清理', groups: { '画质': { tags: [tag('<画风>'), tag('masterpiece')] } } },
  { name: '半中半英 note 重译', groups: { '画质': { tags: [tag('masterpiece', { note: '杰作masterpiece' })] } } },
  { name: 'sort_mode 别名归一', groups: { '画质': { sort_mode: 'weight_desc', tags: [] } } },
  { name: '重复 dir 去重', groups: { '画质': { dir: 'x' }, '画风': { dir: 'x' } } },
  { name: '权重/uses/favorite 规范化', groups: { '画质': { tags: [tag('a', { weight: 99, uses: -3, favorite: 1 }), tag('b', { weight: 'NaN' })] } } },
  { name: 'section 补全与断链清理', groups: { '画质': {}, '未知组': {} }, sections: [{ key: '画面与风格', label: '画面与风格' }] }
];

const samplePath = fs.existsSync(BASELINE_SAMPLE) ? BASELINE_SAMPLE : LIVE_SAMPLE;
let sampleLoaded = null;
if (fs.existsSync(samplePath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fixtures.push({ name: `真实样本（${path.relative(PROJECT_ROOT, samplePath)}，${Object.keys(parsed).length} 分组）`, groups: parsed, seed: false });
      sampleLoaded = samplePath;
    }
  } catch (e) { console.warn('[warn] 真实样本读取失败：' + e.message); }
}

console.log('=== migrateSchema / normalize 新旧源码对照 ===');
console.log(`  旧: ${path.relative(PROJECT_ROOT, OLD_MAIN)}`);
console.log(`  新: ${path.relative(PROJECT_ROOT, NEW_MAIN)}`);
console.log(`  临时 rootDir: ${TMP_ROOT}`);
if (sampleLoaded) console.log(`  真实样本: ${path.relative(PROJECT_ROOT, sampleLoaded)}（只读）`);
console.log('');

let pass = 0;
const failures = [];
for (const fx of fixtures) {
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const sec = fx.sections ? clone(fx.sections) : [];
  OLD.setState(clone(fx.groups), clone(sec));
  NEW.setState(clone(fx.groups), clone(sec));
  OLD.normalize(Boolean(fx.seed));
  NEW.normalize(Boolean(fx.seed));
  OLD.migrateGroupSections();
  NEW.migrateGroupSections();
  const a = OLD.getState();
  const b = NEW.getState();
  try {
    assert.deepStrictEqual(b, a);
    pass++;
    console.log(`  PASS ${fx.name}`);
  } catch (e) {
    failures.push({ name: fx.name, message: e.message });
    console.log(`  FAIL ${fx.name}`);
  }
}

if (failures.length) {
  console.log('\n=== 差异（前 3 条） ===');
  for (const f of failures.slice(0, 3)) {
    console.log(`\n[${f.name}]\n${f.message.split('\n').slice(0, 40).join('\n')}`);
  }
}

const ok = failures.length === 0;
console.log(`\nCOMPARE_NORMALIZE: ${ok ? 'PASS' : 'FAIL'} (${pass}/${fixtures.length})`);
process.exit(ok ? 0 : 1);
