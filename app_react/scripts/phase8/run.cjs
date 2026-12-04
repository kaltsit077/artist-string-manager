#!/usr/bin/env node
/**
 * 阶段 8：新旧版本对照。
 *
 * 同一份 data 副本分别交给旧版（app_electron）与新版（app_react）加载，各自产出行为报告，逐字段比对：
 *   1. 载入后的完整 groups（normalize / migrateSchema 结果）
 *   2. 目录树结构（folderRows，含独立顶级）
 *   3. 每个词条的格式化输出（旧 renderer.format vs 新 domain.formatTag）
 *   4. 组合输出（带 <分类> 段标记 / 纯提示词两种）
 *   5. 一次真实 promptCommit 的结果与写盘后的 groups
 *
 * 隔离：旧版靠「复制 app_electron + 同级 data」改变 projectRoot；新版靠 ARTIST_DATA_DIR。
 * 真实 data/ 全程只读。
 *
 * 用法：node scripts/phase8/run.cjs
 */
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const PROJ = path.resolve(ROOT, '..');
const WORK = path.join(ROOT, '_migration-tmp', 'phase8');
const OLD = path.join(WORK, 'old');
const NEW = path.join(WORK, 'new');
const GEN = path.join(WORK, 'gen');
const ELECTRON = path.join(PROJ, 'app_electron', 'node_modules', 'electron', 'dist', 'electron.exe');

const OLD_FILES = [
  'main.cjs', 'preload.cjs', 'quick-preload.cjs', 'index.html', 'renderer.js',
  'quick-palette.html', 'quick-palette.js', 'prompt-parser.cjs', 'tag-dictionary.cjs',
  'png-metadata.cjs', 'nai-api.cjs', 'translation-service.cjs', 'prune-locales.cjs', 'package.json'
];
const DATA_FILES = ['artist_group_tags.json', 'sections.json', 'prompt_imports.json', 'dictionary.json', '.initialized'];

const PARSE_FIXTURES = [
  'masterpiece, best quality, 1girl, long_hair',
  '<画师>\nartist:foo, 1.2::artist:bar::, 0.8::artist:baz::',
  '0.5::blue_eyes::, -1.5::bad_anatomy::, solo',
  'artist:test_artist_phase8, 中文测试, long hair',
  'best quality, <画质>, 1.3::very_long_tag::, [camera angle]'
];

const COMMIT_PAYLOAD = {
  name: '阶段8对照',
  raw: 'masterpiece, best quality, 1.2::artist:test_artist_phase8::, long_hair, 0.8::blue_eyes::',
  mode: 'artist',
  saveRaw: true,
  importEntries: true,
  skipDuplicates: true,
  entries: [
    { text: 'test_artist_phase8', weight: 1.2, target: '画师/2D', isArtistPrefix: false },
    { text: 'phase8_quality_token', weight: 0.8, target: '画质', isArtistPrefix: false }
  ]
};

const SNAPSHOT_JS = `(function () {
  const S = state;
  const sections = S.sections || [];
  const formats = {};
  for (const name of Object.keys(S.groups)) {
    const g = S.groups[name];
    const bucket = {};
    for (const t of (g.tags || [])) bucket[t.text] = format(name, t);
    formats[name] = bucket;
  }
  const tree = sections.map(s => ({ key: s.key, rows: folderRows(s.key) }));
  tree.push({ key: '__unsectioned__', rows: folderRows('__unsectioned__') });

  const sample = [];
  for (const name of ['画师/2D', '画质', '人物与角色']) {
    const t = (S.groups[name] && S.groups[name].tags || [])[0];
    if (t) sample.push({ group: name, tag: t });
  }
  S.items = sample;
  const grouped = comboGroups();
  const sep = ', ';
  const combo = grouped.map(function (entry) {
    return '<' + comboGroupName(entry.group) + '>\\n' + entry.items.map(function (x) { return format(x.group, x.tag); }).join(sep);
  }).join('\\n');
  const promptOnly = grouped.map(function (entry) {
    return entry.items.map(function (x) { return format(x.group, x.tag); }).join(sep);
  }).join(sep);

  return {
    groups: S.groups,
    sections: sections.map(s => s.key + '\\u0000' + s.label),
    tree: tree,
    formats: formats,
    sample: sample.map(x => x.group + '\\u0000' + x.tag.text),
    combo: combo,
    promptOnly: promptOnly,
    stats: { groups: Object.keys(S.groups).length, tags: Object.keys(formats).reduce(function (n, k) { return n + Object.keys(formats[k]).length; }, 0) }
  };
})()`;

const NEW_SNAPSHOT_JS = `(function () {
  const groups = snap.groups;
  const sections = snap.sections || [];
  const formats = {};
  for (const name of Object.keys(groups)) {
    const g = groups[name];
    const bucket = {};
    for (const t of (g.tags || [])) bucket[t.text] = domain.formatTag(groups, name, t);
    formats[name] = bucket;
  }
  const tree = sections.map(s => ({ key: s.key, rows: domain.folderRows(groups, sections, s.key) }));
  tree.push({ key: '__unsectioned__', rows: domain.folderRows(groups, sections, '__unsectioned__') });

  const sample = [];
  for (const name of ['画师/2D', '画质', '人物与角色']) {
    const t = (groups[name] && groups[name].tags || [])[0];
    if (t) sample.push({ group: name, tag: t });
  }
  const sep = ', ';
  return {
    groups: groups,
    sections: sections.map(s => s.key + '\\u0000' + s.label),
    tree: tree,
    formats: formats,
    sample: sample.map(x => x.group + '\\u0000' + x.tag.text),
    combo: domain.comboOutput(groups, sample, sep),
    promptOnly: domain.comboPromptText(groups, sample, sep),
    stats: { groups: Object.keys(groups).length, tags: Object.keys(formats).reduce(function (n, k) { return n + Object.keys(formats[k]).length; }, 0) }
  };
})()`;

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

// 不用 fs.cpSync：在部分 Windows/沙箱组合下会静默退出（exit 127），这里手动递归。
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function prepare() {
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const dir of [OLD, NEW, GEN]) fs.mkdirSync(dir, { recursive: true });

  for (const name of OLD_FILES) copyFile(path.join(PROJ, 'app_electron', name), path.join(OLD, 'app_electron', name));
  copyDir(path.join(PROJ, 'app_electron', 'styles'), path.join(OLD, 'app_electron', 'styles'));
  for (const name of DATA_FILES) copyFile(path.join(PROJ, 'data', name), path.join(OLD, 'data', name));
  for (const name of DATA_FILES) copyFile(path.join(PROJ, 'data', name), path.join(NEW, 'data', name));

  const tsc = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const compile = spawnSync(process.execPath, [
    tsc, '--target', 'ES2022', '--module', 'commonjs', '--moduleResolution', 'node',
    '--skipLibCheck', '--outDir', GEN, path.join(ROOT, 'src', 'lib', 'domain.ts')
  ], { encoding: 'utf8' });
  if (compile.status !== 0) {
    console.error(compile.stdout || '', compile.stderr || '');
    throw new Error('domain.ts 编译失败');
  }
  if (!fs.existsSync(path.join(GEN, 'lib', 'domain.js'))) throw new Error('未生成 lib/domain.js');
}

function harnessPreamble(extra = '') {
  return `'use strict';
${extra}
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const OUT = path.join(__dirname, 'report.json');
const payload = ${JSON.stringify(COMMIT_PAYLOAD, null, 2)};

const finish = (code, message) => { if (message) console.error(message); app.exit(code); };
setTimeout(() => finish(2, 'phase8 harness timeout'), 90000);

const parseAndRead = win => win.webContents.executeJavaScript(
  '(async () => { const out = []; for (const text of ' + JSON.stringify(${JSON.stringify(PARSE_FIXTURES)}) + ') out.push(await window.artistApp.promptParse(text)); return out; })()'
);
const commitAndRead = win => win.webContents.executeJavaScript(
  '(async () => { const result = await window.artistApp.promptCommit(' + JSON.stringify(payload) + '); const snap = await window.artistApp.snapshot(); return { result, groups: snap.groups }; })()'
);
`;
}

function writeHarnesses() {
  const oldHarness = harnessPreamble(`require('./app_electron/main.cjs');`) + `
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    const run = js => win.webContents.executeJavaScript(js);
    try {
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        if (await run("typeof state !== 'undefined' && state.groups && Object.keys(state.groups).length > 0")) break;
        await new Promise(r => setTimeout(r, 200));
      }
      const report = await run(${JSON.stringify(SNAPSHOT_JS)});
      const parsed = await parseAndRead(win);
      const commit = await commitAndRead(win);
      fs.writeFileSync(OUT, JSON.stringify({ report, parsed, commit }, null, 1));
      finish(0, 'old ok');
    } catch (e) { finish(3, 'old harness: ' + (e && e.stack || e)); }
  });
});
`;

  const newHarness = harnessPreamble(`
process.env.ARTIST_DATA_DIR = ${JSON.stringify(path.join(NEW, 'data'))};
const domain = require(${JSON.stringify(path.join(GEN, 'lib', 'domain.js'))});
require(${JSON.stringify(path.join(ROOT, 'dist-electron', 'main.js'))});`) + `
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      const deadline = Date.now() + 25000;
      let snap = null;
      while (Date.now() < deadline) {
        snap = await win.webContents.executeJavaScript('window.artistApp.snapshot()');
        if (snap && snap.groups && Object.keys(snap.groups).length) break;
        await new Promise(r => setTimeout(r, 200));
      }
      const report = ${NEW_SNAPSHOT_JS};
      const parsed = await parseAndRead(win);
      const commit = await commitAndRead(win);
      fs.writeFileSync(OUT, JSON.stringify({ report, parsed, commit }, null, 1));
      finish(0, 'new ok');
    } catch (e) { finish(3, 'new harness: ' + (e && e.stack || e)); }
  });
});
`;

  fs.writeFileSync(path.join(OLD, 'harness.cjs'), oldHarness);
  fs.writeFileSync(path.join(NEW, 'harness.cjs'), newHarness);
}

function runElectron(cwd) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return spawnSync(ELECTRON, [path.join(cwd, 'harness.cjs')], { cwd, env, encoding: 'utf8', timeout: 120000 });
}

// 入库会在「整合串」note 里写入本地时间，两次运行必然差几秒；比对前统一替换。
function canonTime(value) {
  if (typeof value === 'string') return value.replace(/\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}:\d{2}/g, '<time>');
  if (Array.isArray(value)) return value.map(canonTime);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = canonTime(v);
    return out;
  }
  return value;
}

// 入库会在「整合串」note 里写入本地时间，两次运行必然差几秒；比对前统一替换。
function canonTime(value) {
  if (typeof value === 'string') return value.replace(/\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}:\d{2}/g, '<time>');
  if (Array.isArray(value)) return value.map(canonTime);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = canonTime(v);
    return out;
  }
  return value;
}

function diff(a, b, at = '', out = [], limit = 10) {
  if (out.length >= limit) return out;
  if (a === b) return out;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    out.push(`${at || '(root)'}: 旧=${JSON.stringify(a)} 新=${JSON.stringify(b)}`);
    return out;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (out.length >= limit) break;
    diff(a[key], b[key], at ? `${at}.${key}` : key, out, limit);
  }
  return out;
}

function main() {
  if (!fs.existsSync(ELECTRON)) throw new Error(`找不到 Electron 二进制：${ELECTRON}`);
  console.log('准备隔离副本…');
  prepare();
  writeHarnesses();

  console.log('运行旧版（app_electron）…');
  const oldRun = runElectron(OLD);
  if (oldRun.status !== 0) {
    console.error(oldRun.stdout || '', oldRun.stderr || '');
    throw new Error(`旧版报告失败（exit ${oldRun.status}）`);
  }
  console.log('运行新版（app_react）…');
  const newRun = runElectron(NEW);
  if (newRun.status !== 0) {
    console.error(newRun.stdout || '', newRun.stderr || '');
    throw new Error(`新版报告失败（exit ${newRun.status}）`);
  }

  const oldData = JSON.parse(fs.readFileSync(path.join(OLD, 'report.json'), 'utf8'));
  const newData = JSON.parse(fs.readFileSync(path.join(NEW, 'report.json'), 'utf8'));
  const o = oldData.report;
  const n = newData.report;

  const stripCommit = c => ({
    result: { added: c.result.added, skipped: c.result.skipped, mergeSaved: c.result.mergeSaved, breakdown: c.result.breakdown },
    groups: c.groups
  });

  const checks = [
    ['目录 key/label', o.sections, n.sections],
    ['目录树结构', o.tree, n.tree],
    ['载入后的 groups 快照', o.groups, n.groups],
    ['全部词条格式化输出', o.formats, n.formats],
    ['组合样例选取', o.sample, n.sample],
    ['组合输出（带分类）', o.combo, n.combo],
    ['组合输出（纯提示词）', o.promptOnly, n.promptOnly],
    ['固定提示词解析（5 组）', oldData.parsed, newData.parsed],
    ['入库结果', stripCommit(oldData.commit).result, stripCommit(newData.commit).result],
    ['入库后 groups', canonTime(stripCommit(oldData.commit).groups), canonTime(stripCommit(newData.commit).groups)]
  ];

  let ok = true;
  console.log('');
  console.log(`统计：旧 ${o.stats.groups} 组 / ${o.stats.tags} 词条 · 新 ${n.stats.groups} 组 / ${n.stats.tags} 词条`);
  const results = [];
  for (const [name, left, right] of checks) {
    const diffs = diff(left, right);
    results.push({ name, pass: diffs.length === 0 });
    if (diffs.length) {
      ok = false;
      console.log(`  FAIL ${name}`);
      for (const line of diffs) console.log('    - ' + line);
    } else {
      console.log(`  PASS ${name}`);
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    old: o.stats,
    new: n.stats,
    checks: results,
    pass: ok
  };
  fs.mkdirSync(path.join(PROJ, 'docs', 'baselines'), { recursive: true });
  fs.writeFileSync(path.join(PROJ, 'docs', 'baselines', 'phase8-parity.json'), JSON.stringify(summary, null, 2));

  console.log('');
  console.log(ok ? 'PHASE8_PARITY: PASS' : 'PHASE8_PARITY: FAIL');
  if (!ok) process.exitCode = 1;
}

try {
  main();
} catch (e) {
  console.error(e && e.stack || e);
  process.exitCode = 1;
}
