#!/usr/bin/env node
// 阶段 4：数据层冒烟。用 data 核心 JSON 的副本启动新主进程逻辑（electron stub），
// 验证：rootDir 指向副本、load() 完整执行、data:snapshot 结构、关键 IPC 往返、原子写入、
// 真实 data 哈希不变。全程不碰真实 data。
// 用法：npm run build 后 node scripts/smoke-data.cjs
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const NEW_MAIN = path.resolve(__dirname, '..', 'dist-electron', 'main.js');
const TMP_BASE = path.join(PROJECT_ROOT, '.scratch');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const COPY_DIR = path.join(TMP_BASE, `smoke-${stamp}`);

const fail = (msg) => { console.error('SMOKE_DATA: FAIL'); console.error(msg); process.exit(1); };
if (!fs.existsSync(NEW_MAIN)) fail(`缺少 ${NEW_MAIN}，请先 npm run build`);

// 1. 复制核心 JSON（跳过 images/cache/dictionary 等大目录，避免冒烟开销）
fs.mkdirSync(COPY_DIR, { recursive: true });
for (const name of ['artist_group_tags.json', 'sections.json', 'prompt_imports.json', 'artist_combo_history.json', '.initialized']) {
  const src = path.join(DATA_DIR, name);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(COPY_DIR, name));
}
// 不复制真实 generate/settings.json（含 API Key）；写入空配置，验证默认分支即可
fs.mkdirSync(path.join(COPY_DIR, 'generate'), { recursive: true });
fs.writeFileSync(path.join(COPY_DIR, 'generate', 'settings.json'), JSON.stringify({ apiKey: '', model: 'nai-diffusion-5-full', endpoint: '' }, null, 2), 'utf8');

// 2. 真实 data 守卫哈希
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const guards = ['artist_group_tags.json', 'sections.json', 'prompt_imports.json']
  .map(n => path.join(DATA_DIR, n)).filter(f => fs.existsSync(f));
const before = new Map(guards.map(f => [f, sha(f)]));

// 3. electron stub：收集 IPC handler，whenReady 立即 resolve
const handlers = new Map();
const winStub = {
  // send：groups:save / sections:save 之后主进程会向其它窗口推 library:changed（词库小窗共用一份数据）。
  webContents: { on: () => {}, send: () => {} }, loadFile: () => {}, loadURL: () => {},
  isMinimized: () => false, restore: () => {}, show: () => {}, focus: () => {},
  isDestroyed: () => false, setAlwaysOnTop: () => {}, on: () => {}
};
const electronStub = {
  app: {
    isPackaged: false,
    getPath: () => path.join(TMP_BASE, 'userdata'),
    setPath: () => {},
    whenReady: () => Promise.resolve(),
    on: () => {},
    quit: () => {},
    requestSingleInstanceLock: () => true,
    getVersion: () => '0.0.0'
  },
  BrowserWindow: class { constructor() { return winStub; } static getAllWindows() { return [winStub]; } static fromWebContents() { return winStub; } },
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  dialog: {
    showErrorBox: (title, message) => { throw new Error(`主进程弹错：${title} — ${message}`); },
    showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true })
  },
  clipboard: { writeText: () => {}, readText: () => '' },
  shell: { openPath: async () => '', openExternal: () => {} },
  net: { fetch: undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) }
};

// 4. 指向副本并加载新主进程
process.env.ARTIST_DATA_DIR = COPY_DIR;
const m = new Module(NEW_MAIN, module);
m.filename = NEW_MAIN;
m.paths = Module._nodeModulePaths(path.dirname(NEW_MAIN));
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.call(this, request, parent, isMain);
};
try { m._compile(fs.readFileSync(NEW_MAIN, 'utf8'), NEW_MAIN); }
finally { Module._load = origLoad; }

(async () => {
  const results = [];
  const check = (name, fn) => { fn(); results.push(name); console.log(`  PASS ${name}`); };

  // 等 app.whenReady().then(...) 完成（load 为同步执行）
  await new Promise(r => setTimeout(r, 600));

  // 旧契约 55 通道 + 10 新增（images:list / images:show-in-folder / gen:save-history / image:base64 / gen:quote / gen:export-zip / gen:convert-index / gen:copy-image / gen:show-in-folder / gen:thumb）
  // + gen:delete-many（回收站批量）
  // + 4 个 AI 服务商通道（ai:providers / provider-save / provider-test / provider-delete，S1.1–S1.3）
  // + 3 个 AI 模型/路由通道（ai:model-save / model-delete / route-save，S1.4）
  // + 7 个 AI 会话/对话通道（ai:sessions / session / session-new / session-patch / session-delete / send / cancel，S2.3 起 session-model → session-patch）
  // + 8 个 AI 阶段 2 通道（ai:presets / preset-save / preset-delete / preset-clone / preset-restore / session-patch / ref-add / ref-remove）
  //   —— 其中 session-patch 顶替 session-model，所以净增 7：14 AI → 21 AI。
  // + 5 个 AI 阶段 3 通道（ai:proposal-apply / proposal-reject / action-issue / action-claim / action-result，P3 提案与授权票据）
  // + 8 个性能通道（data:stamp / images:first-many / gen:history-stamp / gen:record / gen:history-patch /
  //   gen:history-patch-many / gen:history-remove-images / gen:convert-commit，懒加载与乐观更新）
  // + 2 个法典通道（codex:load / codex:update，所长 NovelAI 个人法典：不内置数据，首次拉取并缓存）
  // + 2 个生图队列通道（gen:cancel / gen:pause：停止在飞生成、暂停张与张之间的推进）
  // 实测口径（隔离副本探测）：主进程 78 + AI 26 = 104；此前注释按 90 计漏了 2 个主进程通道，一并校正。
  // − 2 个小窗通道（quick:groups-save / window:quick-topmost）：小窗并入词库本体后，
  //   两个窗口共用 groups:save 与 window:topmost，不再有独立写盘与置顶通道。
  check('注册 IPC 通道 = 104（主进程 78 + AI 26；含法典 2 个 + 生图队列 2 个）', () => assert.equal(handlers.size, 104));
  check('store:root 指向副本目录', () => {
    const root = handlers.get('store:root')();
    assert.equal(path.resolve(root), path.resolve(COPY_DIR));
  });

  const snap = handlers.get('data:snapshot')({});
  check('data:snapshot 返回 {groups, rootDir, migrated, sections}', () => {
    assert.ok(snap && typeof snap === 'object');
    assert.equal(path.resolve(snap.rootDir), path.resolve(COPY_DIR));
    assert.ok(snap.groups && typeof snap.groups === 'object');
    assert.ok(Object.keys(snap.groups).length > 0);
    assert.ok(Array.isArray(snap.sections) && snap.sections.length > 0);
    assert.equal(typeof snap.migrated, 'boolean');
  });
  check('副本 artist_group_tags.json 为有效 JSON 且分组数一致', () => {
    const saved = JSON.parse(fs.readFileSync(path.join(COPY_DIR, 'artist_group_tags.json'), 'utf8'));
    assert.equal(Object.keys(saved).length, Object.keys(snap.groups).length);
  });
  check('无 .tmp 残留（原子写入清理）', () => {
    const left = fs.readdirSync(COPY_DIR).filter(n => n.endsWith('.tmp'));
    assert.equal(left.length, 0, `残留：${left.join(', ')}`);
  });
  check('prompt:parse 解析多词条', () => {
    const parsed = handlers.get('prompt:parse')({}, 'masterpiece, 1girl, smile');
    assert.ok(Array.isArray(parsed.entries) && parsed.entries.length >= 3);
  });
  check('prompt:translate 返回 {zh, en}', () => {
    const t = handlers.get('prompt:translate')({}, 'smile', '表情');
    assert.equal(typeof t.zh, 'string'); assert.equal(typeof t.en, 'string');
  });
  check('gen:options 返回 models/samplers/sizes', () => {
    const o = handlers.get('gen:options')({});
    assert.ok(o.models && o.samplers && o.sizes);
  });
  check('dict:status 返回 loaded 字段', () => {
    const s = handlers.get('dict:status')({});
    assert.equal(typeof s.loaded, 'boolean');
  });
  check('history:load 返回数组', () => assert.ok(Array.isArray(handlers.get('history:load')({}))));
  check('sections:save 往返', () => {
    const r = handlers.get('sections:save')({}, snap.sections.slice());
    assert.ok(Array.isArray(r.sections));
  });
  check('groups:save 往返（写副本）', () => {
    const r = handlers.get('groups:save')({}, JSON.parse(JSON.stringify(snap.groups)));
    assert.ok(r.groups && Object.keys(r.groups).length > 0);
  });
  check('sections.json 已写回且有效', () => {
    const value = JSON.parse(fs.readFileSync(path.join(COPY_DIR, 'sections.json'), 'utf8'));
    assert.ok(Array.isArray(value) && value.length > 0);
  });
  check('gen:save-history 保留版本关系（workId / parentId / number）', () => {
    handlers.get('gen:save-history')({}, [
      { id: 'lin-1', createdAt: '2026/12/4 00:00:01', prompt: '1girl, solo', negative: 'lowres',
        fields: [{ name: '画面', text: '1girl' }], charCaptions: [{ name: '角色A', prompt: 'x' }],
        params: { seed: 3, seeds: [3] }, files: ['generate/images/lin-1-a.png'],
        workId: 'lin-1', parentId: null, number: 1, branchId: 'lin-1', branchNumber: 0, operation: { kind: 'generate' } },
      { id: 'lin-2', createdAt: '2026/12/4 00:00:02', prompt: '1girl, solo, smile', negative: 'bad hands',
        params: { seed: 5, seeds: [5, 6] }, files: ['generate/images/lin-2-a.png', 'generate/images/lin-2-b.png'],
        workId: 'lin-1', parentId: 'lin-1', number: 2, branchId: 'lin-1', branchNumber: 0, operation: { kind: 'img2img' } }
    ]);
    const got = handlers.get('gen:history')({});
    assert.equal(got.length, 2);
    assert.equal(got[0].workId, 'lin-1');
    assert.equal(got[1].parentId, 'lin-1');
    assert.equal(got[1].branchId, 'lin-1');
    assert.equal(got[1].number, 2);
    // 列表是摘要：整段快照（fields / charCaptions / negative）不下发，prompt 与图片地址保留。
    assert.equal(got[0].summarized, true);
    assert.equal(got[0].fields, undefined);
    assert.equal(got[0].negative, undefined);
    assert.equal(got[0].charCaptions, undefined);
    assert.equal(got[0].prompt, '1girl, solo');
    assert.equal(got[0].images[0].file, 'generate/images/lin-1-a.png');
    // 全文按需走 gen:record。
    const full = handlers.get('gen:record')({}, 'lin-1');
    assert.equal(full.fields[0].text, '1girl');
    assert.equal(full.negative, 'lowres');
    assert.equal(full.charCaptions[0].name, '角色A');
    assert.equal(full.summarized, undefined);
  });
  check('gen:history-stamp / images:first-many / data:stamp 基础返回', () => {
    assert.equal(typeof handlers.get('gen:history-stamp')({}), 'string');
    assert.equal(typeof handlers.get('data:stamp')({}), 'string');
    assert.deepEqual(handlers.get('images:first-many')({}, []), []);
  });
  check('gen:delete 删根后子版提升为新作品的第 1 版', () => {
    handlers.get('gen:delete')({}, 'lin-1');
    const got = handlers.get('gen:history')({});
    assert.equal(got.length, 1);
    assert.equal(got[0].parentId, null);
    assert.equal(got[0].workId, 'lin-2');
    assert.equal(got[0].number, 1);
  });
  check('gen:history-patch / patch-many 单条写回并返回摘要', () => {
    const patched = handlers.get('gen:history-patch')({}, { id: 'lin-2', patch: { group: '测试组', trashed: true } });
    assert.equal(patched.ok, true);
    assert.equal(patched.record.group, '测试组');
    assert.equal(patched.record.trashed, true);
    assert.equal(patched.record.summarized, true);
    const many = handlers.get('gen:history-patch-many')({}, { ids: ['lin-2'], patch: { trashed: false, group: '' } });
    assert.equal(many.ok, true);
    assert.equal(many.records[0].trashed, false);
    assert.equal(many.records[0].group, '');
  });
  check('gen:history-remove-images 部分删除摘文件与同下标种子', () => {
    const removed = handlers.get('gen:history-remove-images')({}, [{ id: 'lin-2', file: 'generate/images/lin-2-a.png' }]);
    assert.equal(removed.ok, true);
    assert.deepEqual(removed.records[0].files, ['generate/images/lin-2-b.png']);
    assert.deepEqual(removed.records[0].params.seeds, [6]);
    const full = handlers.get('gen:record')({}, 'lin-2');
    assert.deepEqual(full.files, ['generate/images/lin-2-b.png']);
  });

  // 法典：用 fetch 桩喂三页夹具（每页 120 条），验证解析、写缓存、缓存命中、失败保留旧缓存；全程不联网。
  const codexPage = (prefix, count) => {
    let body = '<h2>' + prefix + '章节</h2>';
    for (let i = 1; i <= count; i++) body += '<h3>' + prefix + '条目 ' + i + '</h3><p>tag_' + prefix + '_' + i + ', detail line</p>';
    return '<html><body><div class="sl-markdown-content">' + body + '</div></body></html>';
  };
  const realFetch = globalThis.fetch;
  try {
    const pages = { regular: codexPage('a', 120), 'adult-upper': codexPage('b', 120), 'adult-lower': codexPage('c', 120) };
    globalThis.fetch = async (url) => {
      const text = String(url);
      const key = text.includes('%E4%B8%8A') ? 'adult-upper' : text.includes('%E4%B8%8B') ? 'adult-lower' : 'regular';
      return { ok: true, status: 200, text: async () => pages[key] };
    };
    const updated = await handlers.get('codex:update')({});
    check('codex:update 解析三套页面并写缓存（fetch 桩，不联网）', () => {
      assert.equal(updated.ok, true);
      assert.equal(updated.source, 'network');
      assert.equal(updated.snapshot.books.length, 3);
      assert.equal(updated.snapshot.entries.length, 360);
      const cacheFile = path.join(COPY_DIR, '.cache', 'prompt-codex-v1.json');
      assert.ok(fs.existsSync(cacheFile), '缺少法典缓存文件');
      const stored = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      assert.equal(stored.entries.length, 360);
      const left = fs.readdirSync(path.join(COPY_DIR, '.cache')).filter(n => n.endsWith('.tmp'));
      assert.equal(left.length, 0, `缓存目录残留临时文件：${left.join(', ')}`);
    });
    const cached = await handlers.get('codex:load')({});
    check('codex:load 有缓存直接命中（source=cache，不触网）', () => {
      assert.equal(cached.ok, true);
      assert.equal(cached.source, 'cache');
      assert.equal(cached.snapshot.generatedAt, updated.snapshot.generatedAt);
      assert.equal(cached.snapshot.entries.length, 360);
    });
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => '' });
    const failed = await handlers.get('codex:update')({});
    const again = await handlers.get('codex:load')({});
    check('codex:update 失败返回 ok:false 且保留旧缓存', () => {
      assert.equal(failed.ok, false);
      assert.match(failed.message, /法典拉取失败/);
      assert.equal(again.ok, true);
      assert.equal(again.source, 'cache');
      assert.equal(again.snapshot.generatedAt, updated.snapshot.generatedAt);
    });
  } finally {
    globalThis.fetch = realFetch;
  }

  // 生图队列控制：没有在跑的生成时，pause / cancel 都应安全返回（不抛异常、不改变状态）。
  {
    const paused = await handlers.get('gen:pause')({}, true);
    const cancelled = await handlers.get('gen:cancel')({});
    check('gen:pause / gen:cancel 无活动生成时安全返回', () => {
      assert.equal(paused.ok, true);
      assert.equal(paused.paused, false);
      assert.equal(paused.running, false);
      assert.equal(cancelled.ok, true);
      assert.equal(cancelled.cancelled, false);
    });
  }

  check('真实 data 三个核心 JSON 哈希不变', () => {
    for (const f of guards) assert.equal(sha(f), before.get(f), `${path.relative(PROJECT_ROOT, f)} 被改动`);
  });

  console.log(`\nSMOKE_DATA: PASS (${results.length} 项)`);
  console.log(`  副本目录: ${path.relative(PROJECT_ROOT, COPY_DIR)}`);
  process.exit(0);
})().catch(e => fail(e && e.stack || String(e)));
