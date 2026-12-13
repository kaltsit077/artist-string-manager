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
const diff = loadModule('src/lib/diff.ts');
const artistDraw = loadModule('src/lib/artist-draw.ts');
const comicRender = loadModule('src/components/comic/render.ts');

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

check('目录/文件夹分层：目录只列顶级，子文件夹单独列', () => {
  const groups = {
    A: mkGroup([tag('a')]),
    'A/B': { ...mkGroup([tag('b')], 'A'), label: 'B' },
    'A/B/C': { ...mkGroup([tag('c')], 'A/B'), label: 'C' },
    'A/D': { ...mkGroup([tag('d')], 'A'), label: 'D' },
    D: mkGroup([tag('d')])
  };
  assert.deepEqual(domain.dirOptions(groups).map(option => option.key), ['A', 'D']);
  assert.equal(domain.groupDir(groups, 'A/B/C'), 'A');
  assert.equal(domain.groupDir(groups, 'D'), 'D');
  assert.deepEqual(domain.childFolders(groups, 'A').map(option => option.key), ['A/B', 'A/D']);
  assert.deepEqual(domain.childFolders(groups, 'D'), []);
  // 三级目录也要能直接选到，标签带相对路径，避免同名文件夹分不清
  assert.deepEqual(domain.descendantFolders(groups, 'A').map(option => [option.key, option.label, option.depth]), [
    ['A/B', 'B', 1],
    ['A/B/C', 'B / C', 2],
    ['A/D', 'D', 1]
  ]);
  assert.deepEqual(domain.descendantFolders(groups, 'D'), []);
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

check('回填数值：0 是合法值，不能被 || 当作未填', () => {
  assert.equal(fmt.numericBackfill(0, 0.6), 0);
  assert.equal(fmt.numericBackfill('0', 0.2), 0);
  assert.equal(fmt.numericBackfill(0.45, 0.6), 0.45);
  assert.equal(fmt.numericBackfill(null, 0.6), 0.6);
  assert.equal(fmt.numericBackfill(undefined, 14), 14);
  assert.equal(fmt.numericBackfill('bad', 14), 14);
});

check('回填按像素推算分辨率档与比例键', () => {
  assert.deepEqual(fmt.sizeKeysFromPixels(1024, 1024), { sizeKey: '1MP', aspect: '1:1' });
  assert.deepEqual(fmt.sizeKeysFromPixels(768, 512), { sizeKey: '0.5MP', aspect: '3:2' });
  assert.deepEqual(fmt.sizeKeysFromPixels(1216, 832), { sizeKey: '1.5MP', aspect: '3:2' });
  const bad = fmt.sizeKeysFromPixels(0, -1);
  assert.equal(bad.sizeKey, '1MP');
  assert.equal(bad.aspect, '1:1');
});

check('默认单框提示词，顺序由分段列表决定', () => {
  assert.equal(fmt.DEFAULT_SEGMENTS.length, 1);
  assert.equal(fmt.DEFAULT_SEGMENTS[0].name, '提示词');
  const list = [seg('画师串', 'artist:a'), seg('质量词', 'best quality'), seg('场景内容', '1girl')];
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

check('空设置回落到默认单框，旧三框全空也回落到默认', () => {
  assert.equal(fmt.normalizeSegments(undefined).length, 1);
  assert.equal(fmt.normalizeSegments([]).length, 1);
  assert.equal(fmt.normalizeSegments({ artist: '', quality: '', scene: '' }).length, 1);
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

check('停用的分段不拼进提示词、不计入词条数，读回仍是停用', () => {
  const list = [{ ...seg('a', 'one'), enabled: true }, { ...seg('b', 'two'), enabled: false }, seg('c', 'three')];
  assert.equal(fmt.buildPrompt(list, 'merged'), 'one, three');
  assert.equal(fmt.buildPrompt(list, 'lines'), 'one\nthree');
  assert.equal(fmt.countSegmentsTags(list), 2);
  const restored = fmt.normalizeSegments(JSON.parse(JSON.stringify(list)));
  assert.deepEqual(restored.map(s => s.enabled), [true, false, true]);
  // 没写 enabled 的老数据按启用处理。
  assert.equal(fmt.normalizeSegments([{ id: 'x', name: 'A', text: '1' }])[0].enabled, true);
});

check('分段的锁定状态跟着数据读回，缺省视为未锁定', () => {
  assert.equal(fmt.normalizeSegments([{ id: 'a', name: 'A', text: 'x', locked: true }])[0].locked, true);
  assert.equal(fmt.normalizeSegments([{ id: 'b', name: 'B', text: 'y' }])[0].locked, false);
  assert.equal(fmt.normalizeSegments([{ id: 'c', name: 'C', text: 'z', locked: 'yes' }])[0].locked, false);
});

check('整段存词库：按逗号拆条、认权重、去掉画师前缀并去重', () => {
  const entries = fmt.splitPromptTags('1::artist:frenq::, 0.7::artist:wanke::,\nartist:john zhang,\nfrenq');
  assert.deepEqual(entries.map(item => [item.text, item.weight]), [['frenq', 1], ['wanke', 0.7], ['john zhang', 1]]);
  assert.deepEqual(fmt.splitPromptTags('  \n , '), []);
});

// 负面提示词与正面各存一套分段：段数、顺序互不影响。
check('负面分段独立成表，空白时给一个空段', () => {
  const list = fmt.normalizeNegativeSegments(null, []);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, '');
});

check('旧数据里挂在每段 negative 上的词迁到独立负面分段', () => {
  const legacy = [{ ...seg('a', 'one'), negative: 'bad hands' }, seg('b', 'two')];
  const list = fmt.normalizeNegativeSegments(undefined, legacy);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, 'bad hands');
  // 正面仍然只拼 text，负面不再参与。
  assert.equal(fmt.buildPrompt(legacy, 'merged'), 'one, two');
  assert.equal(fmt.buildPrompt(list, 'merged'), 'bad hands');
});

check('负面分段已有独立列表时优先用它，不再看旧字段', () => {
  const stored = [{ ...seg('n1', 'lowres'), negative: 'ignored' }, seg('n2', 'blurry')];
  const list = fmt.normalizeNegativeSegments(stored, [{ ...seg('a', 'x'), negative: 'old' }]);
  assert.equal(list.length, 2);
  assert.equal(fmt.buildPrompt(list, 'merged'), 'lowres, blurry');
});

check('逐词差异按原顺序标出新增与删除', () => {
  const out = diff.diffTokens(['1girl', 'solo', 'smile'], ['1girl', 'blush', 'smile']);
  assert.deepEqual(out.map(item => `${item.kind}:${item.text}`),
    ['same:1girl', 'removed:solo', 'added:blush', 'same:smile']);
});

check('老记录没有 prompt 时按分段顺序拼回参与对比', () => {
  assert.equal(diff.promptOf({ fields: [{ text: '1girl' }, { text: 'solo' }] }), '1girl, solo');
  assert.equal(diff.promptOf({ prompt: '', fields: [{ text: 'x' }] }), 'x');
});

check('回填差异只列变化字段，种子单独标记', () => {
  const current = { prompt: '1girl, solo', negative: 'lowres', model: 'A',
    params: { model: 'A', steps: 14, seed: 1 } };
  const candidate = { prompt: '1girl, blush', negative: '', model: 'A',
    params: { model: 'A', steps: 28, seed: 2 } };
  const out = diff.backfillDiff(current, candidate);
  assert.equal(out.changed, true);
  assert.ok(out.prompt.some(item => item.kind === 'added' && item.text === 'blush'));
  assert.ok(out.prompt.some(item => item.kind === 'removed' && item.text === 'solo'));
  assert.ok(out.negative.some(item => item.kind === 'removed' && item.text === 'lowres'));
  assert.deepEqual(out.fields.map(item => item.label), ['步数', '种子']);
  assert.equal(out.fields.find(item => item.label === '种子').seed, true);
});

check('分段快照没变、整串提示词变了：差异由 promptOnly 兜住', () => {
  const fields = [{ name: '画师串', text: '0.8::artist:peq::' }];
  const current = { prompt: '0.8::artist:peq::', fields, params: { seed: 1 } };
  const candidate = { prompt: '1.04::artist:peq::', fields, params: { seed: 1 } };
  const out = diff.backfillDiff(current, candidate);
  assert.equal(out.changed, true);
  assert.ok(out.segments.every(item => item.kind === 'same'));
  assert.equal(out.promptOnly, true);
});

check('配置一致时不报差异，也不提示回填', () => {
  const rec = { prompt: '1girl', negative: 'lowres', model: 'A', params: { model: 'A', steps: 14, seed: 7 } };
  const out = diff.backfillDiff(rec, JSON.parse(JSON.stringify(rec)));
  assert.equal(out.changed, false);
  assert.equal(out.fields.length, 0);
  assert.ok(out.prompt.every(item => item.kind === 'same'));
});

check('分段对照先按段名对齐，段数变少不连锁错位', () => {
  const current = { fields: [seg('画师', 'a, b'), seg('质量', 'm, n'), seg('场景', 'x, y')] };
  const candidate = { fields: [seg('质量', 'm, z'), seg('画师', 'a, b')] };
  const out = diff.segmentDiffs(current, candidate);
  assert.deepEqual(out.map(item => [item.name, item.kind]),
    [['画师', 'same'], ['质量', 'changed'], ['场景', 'removed']]);
  const quality = out.find(item => item.name === '质量');
  assert.deepEqual(quality.tokens.map(item => `${item.kind}:${item.text}`),
    ['same:m', 'removed:n', 'added:z']);
  assert.equal(quality.added, 1);
  assert.equal(quality.removed, 1);
});

check('分段对照：整段新增、整段移除与仅改名都能标出来', () => {
  const added = diff.segmentDiffs({ fields: [seg('A', 'a')] }, { fields: [seg('A', 'a'), seg('B', 'b c')] });
  assert.deepEqual(added.map(item => [item.name, item.kind, item.added]), [['A', 'same', 0], ['B', 'added', 2]]);
  const removed = diff.segmentDiffs({ fields: [seg('A', 'a'), seg('B', 'b')] }, { fields: [seg('A', 'a')] });
  assert.deepEqual(removed.map(item => [item.name, item.kind, item.removed]), [['A', 'same', 0], ['B', 'removed', 1]]);
  const renamed = diff.segmentDiffs({ fields: [seg('旧名', 'a')] }, { fields: [seg('新名', 'a')] });
  assert.equal(renamed[0].kind, 'changed');
  assert.equal(renamed[0].beforeName, '旧名');
  assert.equal(renamed[0].name, '新名');
});

check('没有分段快照时退回整条提示词对照', () => {
  assert.deepEqual(diff.segmentDiffs({ prompt: 'a' }, { prompt: 'b' }), []);
  const out = diff.backfillDiff({ prompt: 'a' }, { prompt: 'b' });
  assert.equal(out.segments.length, 0);
  assert.ok(out.prompt.some(item => item.kind === 'added' && item.text === 'b'));
});

check('分段差异参与 changed 判定', () => {
  const out = diff.backfillDiff({ fields: [seg('A', 'a')] }, { fields: [seg('A', 'a, b')] });
  assert.equal(out.segments.length, 1);
  assert.equal(out.segments[0].kind, 'changed');
  assert.equal(out.changed, true);
});

check('画师串抽卡：权重抽在设定区间内，手写权重可选保留', () => {
  const input = 'artist:foo, 1.8::artist:bar::, {artist:baz:1.4}';
  const recipes = artistDraw.drawArtistRecipes({ input, count: 12, min: 0.5, max: 1.5,
    seedMode: 'fixed', seed: 123, keepFixed: false,
    random: (() => { let n = 0; return () => ((n++ % 10) + 1) / 20; })() });
  assert.equal(recipes.length, 12);
  const tags = recipes.flatMap(recipe => recipe.tags);
  assert.ok(tags.every(tag => tag.weight >= 0.5 && tag.weight <= 1.5));
  assert.ok(recipes.every(recipe => recipe.seed === 123));
  assert.ok(recipes.every(recipe => recipe.prompt.includes('artist:foo')));
  const kept = artistDraw.drawArtistRecipes({ input, count: 1, min: 0.5, max: 1.5,
    seedMode: 'fixed', seed: 1, keepFixed: true, random: () => 0.9 });
  assert.equal(kept[0].tags[1].weight, 1.8);
  assert.equal(kept[0].tags[2].weight, 1.4);
  // 画师串卡整串都带权重：默认仍要重抽，十组不能原样复制。
  const allWeighted = artistDraw.drawArtistRecipes({ input: '0.5::artist:a::, 1.8::artist:b::',
    count: 10, min: 0.5, max: 1.5, seedMode: 'fixed', seed: 7, keepFixed: false });
  assert.equal(new Set(allWeighted.map(item => item.prompt)).size, 10);
});

check('漫画打码：||…|| 只盖夹住的部分，标记不进正文', () => {
  assert.deepEqual(comicRender.censorSegments('联系 ||Dr.漱夫|| 领取'), [
    { text: '联系 ', censor: false }, { text: 'Dr.漱夫', censor: true }, { text: ' 领取', censor: false }
  ]);
  // 标记去掉、文字原样留着：展示时是盖马赛克，不是换成方块。
  assert.equal(comicRender.plainText('联系 ||Dr.漱夫|| 领取'), '联系 Dr.漱夫 领取');
  assert.equal(comicRender.plainText('||a||和||b||'), 'a和b');
  assert.equal(comicRender.plainText('没有标记的正文'), '没有标记的正文');
  // 区间按码点计（换行也算一位），跨行时下标才和逐字折行对得上。
  assert.deepEqual(comicRender.censorRanges('第一行\n第二行||机密||'), [{ start: 7, end: 9 }]);
  assert.deepEqual(comicRender.censorRanges('没有标记'), []);
});

check('打码图样：预览与导出共用同一张不随机的马赛克', () => {
  const style = comicRender.mosaicStyle();
  assert.equal(style.backgroundImage, comicRender.mosaicStyle().backgroundImage);
  assert.ok(style.backgroundImage.startsWith('url("data:image/svg+xml,'));
  assert.equal(style.backgroundSize, '24px 24px');
  // 整图预览缩小时格子跟着缩小，和导出的比例一致。
  assert.equal(comicRender.mosaicStyle(0.5).backgroundSize, '12px 12px');
  // 不是把字换成实心方块的老做法。
  assert.ok(!comicRender.plainText('||x||').includes('█'));
});

check('文字图层打码：预览不画字，只留一块马赛克', () => {
  const layer = {
    id: 'l1', text: '机密', x: 0, y: 0, fontSize: 20,
    color: '#ff4038', outline: '#ffffff', outlineWidth: 2, bold: true, vertical: false
  };
  const plain = comicRender.textLayerStyle(layer);
  assert.equal(plain.color, '#ff4038');
  assert.equal(plain.backgroundImage, undefined);
  assert.equal(plain.fontSize, '20px');
  const censored = comicRender.textLayerStyle({ ...layer, censor: true });
  assert.equal(censored.color, 'transparent');
  assert.equal(censored.WebkitTextStroke, '0');
  assert.ok(String(censored.backgroundImage).startsWith('url("data:image/svg+xml,'));
  // 整图导出按预览缩放比放大字号，打码块跟着一起放大。
  assert.equal(comicRender.textLayerStyle(layer, 2).fontSize, '40px');
});

check('点赞者名单：去重、去空、兼容旧版的单个字符串', () => {
  assert.deepEqual(comicRender.likerNames(['甲', '乙', '甲']), ['甲', '乙']);
  assert.deepEqual(comicRender.likerNames(['', '  ', '丙 ']), ['丙']);
  // 旧数据把点赞者存成一个字符串（可能用逗号隔着写），一样要认。
  assert.deepEqual(comicRender.likerNames('甲，乙'), ['甲', '乙']);
  assert.deepEqual(comicRender.likerNames('甲, 乙、丙'), ['甲', '乙', '丙']);
  assert.deepEqual(comicRender.likerNames(undefined), []);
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
