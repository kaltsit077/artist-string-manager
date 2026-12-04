#!/usr/bin/env node
// 轻量验证：类型检查 + 词条身份/去重逻辑的单测。
// 不启动 Electron、不写 data、不联网，几十秒内出结论；完整回归仍走 npm run verify:full。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');

const root = path.join(__dirname, '..');

function loadModule(relPath) {
  const source = fs.readFileSync(path.join(root, relPath), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const box = { exports: {} };
  new Function('exports', 'module', 'require', js)(box.exports, box, require);
  return box.exports;
}

const domain = loadModule('src/lib/domain.ts');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${String(e.message).split('\n')[0]}`); }
};

const tag = (text, extra = {}) => ({ text, weight: 1, ...extra });

check('删除按下标只删一条：同组同名的其他副本保留', () => {
  const tags = [tag('1girl', { folder: 'a' }), tag('1girl', { folder: 'b' }), tag('solo')];
  const out = domain.removeTagsByIdentity(tags, [{ tag: tags[0], index: 0 }]);
  assert.equal(out.tags.length, 2);
  assert.deepEqual(out.tags.map(t => t.text), ['1girl', 'solo']);
  assert.deepEqual(out.removed.map(t => t.folder), ['a']);
});

check('删第二条时不误伤第一条', () => {
  const tags = [tag('1girl', { folder: 'a' }), tag('1girl', { folder: 'b' })];
  const out = domain.removeTagsByIdentity(tags, [{ tag: tags[1], index: 1 }]);
  assert.equal(out.tags.length, 1);
  assert.equal(out.tags[0].folder, 'a');
});

check('下标失效时退回同名第一条，且只删一条', () => {
  const tags = [tag('x'), tag('y'), tag('x')];
  const out = domain.removeTagsByIdentity(tags, [{ tag: tag('x') }]);
  assert.deepEqual(out.tags.map(t => t.text), ['y', 'x']);
});

check('跨组批量删除各删各的', () => {
  const a = [tag('dup'), tag('dup')];
  const b = [tag('dup')];
  assert.equal(domain.removeTagsByIdentity(a, [{ tag: a[0], index: 0 }]).tags.length, 1);
  assert.equal(domain.removeTagsByIdentity(b, [{ tag: b[0], index: 0 }]).tags.length, 0);
});

check('duplicateGroups 只挑出真正重复的文本', () => {
  const groups = domain.duplicateGroups([tag('A'), tag('a '), tag('B'), tag('C'), tag('c')]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(g => g.indexes.length), [2, 2]);
});

check('去重保留有图片/有预览的那条，并合并元信息', () => {
  const tags = [
    tag('1girl', { uses: 3, note: '女孩', labels: ['人物'] }),
    tag(' 1girl ', { folder: 'f1', preview_file: 'p.png', favorite: true, uses: 7, labels: ['常用'] })
  ];
  const out = domain.dedupeTags(tags);
  assert.equal(out.tags.length, 1);
  assert.equal(out.removed.length, 1);
  const kept = out.tags[0];
  assert.equal(kept.folder, 'f1');
  assert.equal(kept.preview_file, 'p.png');
  assert.equal(kept.uses, 7);
  assert.equal(kept.favorite, true);
  assert.equal(kept.note, '女孩');
  assert.deepEqual(kept.labels, ['常用', '人物']);
  assert.deepEqual(out.orphanFolders, []);
});

check('被丢弃副本的图片目录不删，只报告', () => {
  const tags = [tag('x', { folder: 'keep' }), tag('x', { folder: 'orphan' })];
  const out = domain.dedupeTags(tags);
  assert.equal(out.tags.length, 1);
  assert.deepEqual(out.orphanFolders, ['orphan']);
});

check('没有重复时原样返回且不修改入参', () => {
  const tags = [tag('a'), tag('b', { folder: 'd' })];
  const before = JSON.stringify(tags);
  const out = domain.dedupeTags(tags);
  assert.equal(out.removed.length, 0);
  assert.deepEqual(out.tags.map(t => t.text), ['a', 'b']);
  assert.equal(JSON.stringify(tags), before);
});

// ---- 分组解散（策略 B：删除子文件夹时内容上浮到父级）----
const mkGroup = (tags = [], parent) => ({
  prefix: '', suffix: '', sort_mode: 'asc', dir: '', tags, ...(parent ? { parent } : {})
});

check('解散子文件夹：自身与孙级词条全部上浮到父级', () => {
  const groups = {
    A: mkGroup([tag('base')]),
    'A/B': mkGroup([tag('x', { folder: 'b1' }), tag('y')], 'A'),
    'A/B/C': mkGroup([tag('z')], 'A/B')
  };
  const plan = domain.dissolveGroup(groups, 'A/B');
  assert.equal(plan.parent, 'A');
  assert.equal(plan.incoming, 3);
  assert.deepEqual(plan.tags.map(t => t.text), ['base', 'x', 'y', 'z']);
  assert.deepEqual(plan.folders, ['b1']);
});

check('解散时同名合并：保留父级那条，补空字段、不覆盖已有值', () => {
  const groups = {
    A: mkGroup([tag('dup', { note: '父级说明' })]),
    'A/B': mkGroup([tag('DUP', { folder: 'f', favorite: true, uses: 5 })], 'A')
  };
  const plan = domain.dissolveGroup(groups, 'A/B');
  assert.equal(plan.tags.length, 1);
  assert.equal(plan.merged, 1);
  assert.equal(plan.tags[0].text, 'dup');
  assert.equal(plan.tags[0].note, '父级说明');
  assert.equal(plan.tags[0].folder, 'f');
  assert.equal(plan.tags[0].favorite, true);
  assert.equal(plan.tags[0].uses, 5);
});

check('顶级文件夹没有上级，dissolve 返回 null', () => {
  assert.equal(domain.dissolveGroup({ A: mkGroup([tag('a')]) }, 'A'), null);
  assert.equal(domain.dissolveGroup({ A: mkGroup() }, '不存在'), null);
});

check('解散只算数据：不修改入参分组', () => {
  const groups = { A: mkGroup([tag('a')]), 'A/B': mkGroup([tag('b')], 'A') };
  const before = JSON.stringify(groups);
  const plan = domain.dissolveGroup(groups, 'A/B');
  assert.equal(plan.tags.length, 2);
  assert.equal(JSON.stringify(groups), before);
});

check('父级计数区分本级与含子', () => {
  const groups = { A: mkGroup([tag('a')]), 'A/B': mkGroup([tag('b'), tag('c')], 'A') };
  const row = domain.groupRow(groups, 'A');
  assert.equal(row.own, 1);
  assert.equal(row.count, 3);
  assert.equal(row.children.length, 1);
  assert.equal(row.children[0].own, 2);
});

// ---- 导入弹窗：默认目标优先当前分组 ----
const importGroups = {
  '画师': mkGroup([]),
  '画师/2D': mkGroup([tag('a')], '画师'),
  '画师/厚涂': mkGroup([tag('b')], '画师'),
  '画质': mkGroup([tag('masterpiece')]),
  '服装': mkGroup([tag('dress')]),
  '整合串': mkGroup([])
};

check('导入目标优先当前分组（质量词）', () => {
  assert.equal(domain.defaultTargetFor(importGroups, 'tag', '服装'), '服装');
  assert.equal(domain.defaultTargetFor(importGroups, 'tag', '画质'), '画质');
});

check('当前分组不可写时退回同类第一个可写分组', () => {
  // 父文件夹 / 整合串 / 画师分组都不能作为「质量词」的目标
  assert.equal(domain.defaultTargetFor(importGroups, 'tag', '画师'), '画质');
  assert.equal(domain.defaultTargetFor(importGroups, 'tag', '整合串'), '画质');
  assert.equal(domain.defaultTargetFor(importGroups, 'tag', ''), '画质');
});

check('画师模式优先当前画师分组，其次第一个画师分组', () => {
  assert.equal(domain.defaultTargetFor(importGroups, 'artist', '画师/厚涂'), '画师/厚涂');
  assert.equal(domain.defaultTargetFor(importGroups, 'artist', '服装'), '画师/2D');
  assert.equal(domain.defaultTargetFor(importGroups, 'merge', '画师/2D'), '');
});

check('目标列表按模式收敛：画师只列画师，其余排除画师', () => {
  assert.deepEqual(domain.targetOptionsFor(importGroups, 'artist').map(o => o.key), ['画师/2D', '画师/厚涂']);
  assert.deepEqual(domain.targetOptionsFor(importGroups, 'tag').map(o => o.key), ['画质', '服装']);
  assert.deepEqual(domain.targetOptionsFor(importGroups, 'merge'), []);
});

check('父文件夹与整合串按整串处理', () => {
  assert.equal(domain.pasteModeFor(importGroups, '画师'), 'merge');
  assert.equal(domain.pasteModeFor(importGroups, '整合串'), 'merge');
  assert.equal(domain.pasteModeFor(importGroups, '画师/2D'), 'artist');
  assert.equal(domain.pasteModeFor(importGroups, '画质'), 'tag');
});

// ---- 提示词分段：任意段数、顺序拼接、兼容旧三框数据 ----
const fmt = loadModule('src/lib/format.ts');
const seg = (name, text) => ({ id: name, name, text });

check('默认三段按 画师串 → 质量词 → 场景内容 顺序拼接', () => {
  const list = fmt.DEFAULT_SEGMENTS.map((s, i) => ({ ...s, text: ['artist:a', 'best quality', '1girl'][i] }));
  assert.equal(fmt.buildPrompt(list, 'lines'), 'artist:a\nbest quality\n1girl');
  assert.equal(fmt.buildPrompt(list, 'merged'), 'artist:a, best quality, 1girl');
});

check('拆成任意段数都按界面顺序合并', () => {
  const list = [seg('开头', 'masterpiece'), seg('画师', 'artist:a'), seg('中段', '1girl, solo'), seg('结尾', 'night')];
  assert.equal(fmt.buildPrompt(list, 'merged'), 'masterpiece, artist:a, 1girl, solo, night');
  assert.equal(fmt.buildPrompt(list, 'lines'), 'masterpiece\nartist:a\n1girl, solo\nnight');
});

check('调整分段顺序会改变拼接结果', () => {
  const list = [seg('a', 'one'), seg('b', 'two')];
  const swapped = [list[1], list[0]];
  assert.equal(fmt.buildPrompt(list, 'merged'), 'one, two');
  assert.equal(fmt.buildPrompt(swapped, 'merged'), 'two, one');
});

check('空段与纯空白段被跳过，不产生多余逗号', () => {
  const list = [seg('a', 'one'), seg('b', '   '), seg('c', ''), seg('d', 'four')];
  assert.equal(fmt.buildPrompt(list, 'merged'), 'one, four');
  assert.equal(fmt.buildPrompt([seg('x', '  ')], 'lines'), '');
});

check('合并模式把段内换行折成逗号，分段模式保留换行', () => {
  const list = [seg('a', 'one\ntwo'), seg('b', 'three')];
  assert.equal(fmt.buildPrompt(list, 'merged'), 'one, two, three');
  assert.equal(fmt.buildPrompt(list, 'lines'), 'one\ntwo\nthree');
});

check('normalizeSegments 兼容旧的三框对象', () => {
  const list = fmt.normalizeSegments({ artist: 'artist:a', quality: 'best quality', scene: '1girl' });
  assert.deepEqual(list.map(s => s.text), ['artist:a', 'best quality', '1girl']);
  assert.deepEqual(list.map(s => s.name), ['画师串', '质量词', '场景内容']);
});

check('normalizeSegments 去重复 id、补默认名、丢弃非对象', () => {
  const list = fmt.normalizeSegments([{ id: 'x', name: 'A', text: '1' }, { id: 'x', text: '2' }, null, 'bad']);
  assert.equal(list.length, 2);
  assert.notEqual(list[0].id, list[1].id);
  assert.equal(list[1].name, '分段 2');
});

check('空设置回落到默认三段，旧数据为空也回落到默认', () => {
  assert.equal(fmt.normalizeSegments(undefined).length, 3);
  assert.equal(fmt.normalizeSegments([]).length, 3);
  assert.equal(fmt.normalizeSegments({ artist: '', quality: '', scene: '' }).length, 3);
  assert.equal(fmt.normalizeSegments([]).every(s => s.text === ''), true);
});

check('新增分段默认名与词库分组可带入', () => {
  const s = fmt.newSegment('画师串', '画师/2D');
  assert.equal(s.name, '画师串');
  assert.equal(s.group, '画师/2D');
  assert.equal(s.text, '');
  assert.ok(s.id);
  assert.equal(fmt.countSegmentsTags([seg('a', 'one, two'), seg('b', 'three')]), 3);
});

check('清空只清正文，保留分段结构', () => {
  const list = [seg('a', 'one'), seg('b', 'two')];
  const cleared = list.map(s => ({ ...s, text: '' }));
  assert.equal(fmt.buildPrompt(cleared, 'merged'), '');
  assert.deepEqual(cleared.map(s => s.name), ['a', 'b']);
});

console.log(`\nLOGIC: ${pass} passed, ${fail} failed`);

// 类型检查放在逻辑之后：逻辑挂了就不用等 tsc。
let tscFail = 0;
for (const project of ['tsconfig.json', 'tsconfig.electron.json']) {
  const run = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', project], {
    cwd: root, encoding: 'utf8'
  });
  if (run.status === 0) console.log(`  PASS typecheck ${project}`);
  else { tscFail++; console.log(`  FAIL typecheck ${project}\n${(run.stdout || run.stderr || '').split('\n').slice(0, 8).join('\n')}`); }
}

const ok = fail === 0 && tscFail === 0;
console.log(ok
  ? `\n验证通过：${pass} 项逻辑 + 2 项类型检查（完整回归用 npm run verify:full）`
  : `\n验证失败：逻辑 ${fail} 项、类型 ${tscFail} 项`);
process.exit(ok ? 0 : 1);
