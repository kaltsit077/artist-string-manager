#!/usr/bin/env node
// 分段合并（并入上一段 / 下一段）与回填的确定性子测：直接转译 src/lib/format.ts 后在内存里跑。
// 用法：node scripts/verify-segments.cjs（不依赖 build，不改 data）
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'format.ts'), 'utf8');
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const mod = { exports: {} };
new Function('exports', 'module', js)(mod.exports, mod);
const { mergeSegmentText, mergeSegment, backfillSegments, buildPrompt,
  parseTagWeight, reweightSelection, splitPromptTags, groupPromptTags, tagKey, countTags, normalizePromptPunctuation,
  reweightTag, removeTag, dedupeTag } = mod.exports;

// 词库纯逻辑（domain.ts）只 import 类型，可以单独转译：这里验「整串卡」的拼装规则。
const domainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'domain.ts'), 'utf8');
const domainJs = ts.transpileModule(domainSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const domainMod = { exports: {} };
new Function('exports', 'module', domainJs)(domainMod.exports, domainMod);
const { cardParts, cardHasNegative, resolveVariants } = domainMod.exports;

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${e.message.split('\n')[0]}`); }
};

const seg = (id, text, extra = {}) => ({ id, name: id, text, group: '', ...extra });
const texts = list => list.map(item => item.text);

check('向上合并：本段内容接在上一段后面，保序且保留上一段名', () => {
  const list = [seg('a', 'one', { name: '质量词' }), seg('b', 'two'), seg('c', 'three')];
  const out = mergeSegment(list, 'b', 'up');
  assert.equal(out.length, 2);
  assert.deepEqual(out.map(item => item.id), ['a', 'c']);
  assert.equal(out[0].name, '质量词');
  assert.equal(out[0].text, 'one, two');
  assert.equal(out[1].text, 'three');
});

check('向下合并：本段内容排在下一段前面，保序且保留下一段名', () => {
  const list = [seg('a', 'one'), seg('b', 'two', { name: '角色' }), seg('c', 'three')];
  const out = mergeSegment(list, 'b', 'down');
  assert.deepEqual(out.map(item => item.id), ['a', 'b']);
  assert.equal(out[1].name, '角色');
  assert.equal(out[1].text, 'two, three');
});

check('边界：首段不能向上并，末段不能向下并，单段两边都不可并', () => {
  const list = [seg('a', 'one'), seg('b', 'two')];
  assert.equal(mergeSegment(list, 'a', 'up'), list);
  assert.equal(mergeSegment(list, 'b', 'down'), list);
  const single = [seg('only', 'one')];
  assert.equal(mergeSegment(single, 'only', 'up'), single);
  assert.equal(mergeSegment(single, 'only', 'down'), single);
});

check('两段都空时只是去掉空壳', () => {
  const out = mergeSegment([seg('a', ''), seg('b', '')], 'b', 'up');
  assert.equal(out.length, 1);
  assert.equal(out[0].text, '');
});

check('上一段已以逗号结尾时不重复补逗号', () => {
  assert.equal(mergeSegmentText('one,', 'two'), 'one, two');
  assert.equal(mergeSegmentText('one，', 'two'), 'one， two');
});

check('多行分段用换行合并，不挤成一行', () => {
  assert.equal(mergeSegmentText('a\nb', 'c'), 'a\nb\nc');
  assert.equal(mergeSegmentText('a', 'b\nc'), 'a\nb\nc');
});

check('合并后提示词里的词条与顺序不变', () => {
  const list = [seg('a', 'one'), seg('b', 'two'), seg('c', 'three')];
  const tags = value => value.split(/[\n,，]/).map(s => s.trim()).filter(Boolean);
  // 两段合成一段后，行分隔符会变成段内逗号；词条本身和先后顺序必须一致。
  for (const [id, direction] of [['a', 'down'], ['b', 'up'], ['b', 'down'], ['c', 'up']]) {
    const out = mergeSegment(list, id, direction);
    assert.deepEqual(tags(buildPrompt(out, 'lines')), tags(buildPrompt(list, 'lines')));
    assert.equal(buildPrompt(out, 'merged'), buildPrompt(list, 'merged'));
  }
});

check('向下合并首段时保持内容先后顺序', () => {
  const list = [seg('a', 'x1, x2'), seg('b', 'y1')];
  const out = mergeSegment(list, 'a', 'down');
  assert.equal(out[0].text, 'x1, x2, y1');
});

check('停用段并入启用段后保持停用，不把排除内容带回提示词', () => {
  const out = mergeSegment([seg('a', 'one'), seg('b', 'two', { enabled: false })], 'b', 'up');
  assert.equal(out[0].enabled, false);
  assert.equal(buildPrompt(out, 'lines'), '');
});

check('启用段并入停用段也保持停用', () => {
  const out = mergeSegment([seg('a', 'one', { enabled: false }), seg('b', 'two')], 'b', 'up');
  assert.equal(out[0].enabled, false);
});

check('两段都启用时合并后仍启用', () => {
  const out = mergeSegment([seg('a', 'one'), seg('b', 'two')], 'b', 'up');
  assert.notEqual(out[0].enabled, false);
  assert.equal(buildPrompt(out, 'lines'), 'one, two');
});

check('任一侧原本锁定，合并结果保持锁定', () => {
  const up = mergeSegment([seg('a', 'one'), seg('b', 'two', { locked: true })], 'b', 'up');
  assert.equal(up[0].locked, true);
  const down = mergeSegment([seg('a', 'one', { locked: true }), seg('b', 'two')], 'a', 'down');
  assert.equal(down[0].locked, true);
  const free = mergeSegment([seg('a', 'one'), seg('b', 'two')], 'b', 'up');
  assert.ok(free[0].locked !== true);
});

check('负面字段并进负面，不动正文', () => {
  const list = [
    { id: 'a', name: 'a', text: 'pos-a', negative: 'lowres', group: '' },
    { id: 'b', name: 'b', text: 'pos-b', negative: 'bad hands', group: '' }
  ];
  const out = mergeSegment(list, 'b', 'up', 'negative');
  assert.equal(out.length, 1);
  assert.equal(out[0].negative, 'lowres, bad hands');
  assert.equal(out[0].text, 'pos-a');
});

check('未知 id 原样返回同一个引用', () => {
  const list = [seg('a', 'one'), seg('b', 'two')];
  assert.equal(mergeSegment(list, 'zzz', 'up'), list);
});

// 回填：按位置套进当前槽位；段数以「能放下待回填段」为准——多于当前段时追加，少于时收掉未锁定尾部。
const incoming = (prefix, count) => Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}${i}`, text: `${prefix}-${i}` }));

check('回填时锁定段原位保留，其余槽位按顺序覆盖，多出来的待回填段追加在末尾', () => {
  const prev = [seg('a', 'keep me', { locked: true }), seg('b', 'old-b'), seg('c', 'old-c')];
  const out = backfillSegments(prev, incoming('n', 3));
  assert.deepEqual(texts(out), ['keep me', 'n-0', 'n-1', 'n-2']);
  assert.equal(out[0].locked, true);
  assert.equal(out[0].name, 'a');
  // 覆盖时沿用原来的 id：React key 与折叠状态不会因为回填重置；追加段用自己的 id。
  assert.deepEqual(out.map(item => item.id), ['a', 'b', 'c', 'n2']);
  assert.ok(out.every(item => item.locked !== true || item.id === 'a'));
});

check('锁定段夹在中间时，前后的空槽各自按顺序取用', () => {
  const prev = [seg('a', 'old-a'), seg('b', 'locked', { locked: true }), seg('c', 'old-c')];
  const out = backfillSegments(prev, incoming('n', 2));
  assert.deepEqual(texts(out), ['n-0', 'locked', 'n-1']);
  assert.deepEqual(out.map(item => item.id), ['a', 'b', 'c']);
});

check('锁定的段按段名吃掉同名回填段，不会在末尾多出一段', () => {
  const prev = [
    seg('s1', 'old-1', { name: '提示词 1' }),
    seg('s2', 'old-2', { name: '提示词 2' }),
    seg('s3', '', { name: '角色', locked: true })
  ];
  const list = [
    { id: 'i1', name: '提示词 1', text: 'new-1' },
    { id: 'i2', name: '提示词 2', text: 'new-2' },
    { id: 'i3', name: '角色', text: 'red hair, blue eyes' }
  ];
  const out = backfillSegments(prev, list);
  assert.deepEqual(texts(out), ['new-1', 'new-2', '']);
  assert.equal(out[2].locked, true);
  assert.equal(out[2].name, '角色');
});

check('锁定段没有同名回填段时，回填内容照常填进空槽', () => {
  const prev = [
    seg('s1', 'old-1', { name: '提示词' }),
    seg('s2', '', { name: '角色', locked: true })
  ];
  const out = backfillSegments(prev, [{ id: 'i1', name: '提示词', text: 'new-1' }]);
  assert.deepEqual(texts(out), ['new-1', '']);
  assert.equal(out[1].locked, true);
});
check('全部锁定时回填不改任何内容，且返回新数组', () => {
  const prev = [seg('a', 'one', { locked: true }), seg('b', 'two', { locked: true })];
  const out = backfillSegments(prev, incoming('n', 2));
  assert.deepEqual(texts(out), ['one', 'two']);
  assert.notEqual(out, prev);
});

check('待回填分段少于当前段时，多出的尾部未锁定段被收掉，不残留当前旧内容', () => {
  const prev = [seg('a', 'old-a'), seg('b', 'old-b', { name: 'B 段' }), seg('c', 'old-c')];
  const out = backfillSegments(prev, incoming('n', 1));
  assert.deepEqual(texts(out), ['n-0']);
  assert.deepEqual(out.map(item => item.id), ['a']);
});

check('待回填段多于当前段时扩展槽位按顺序追加，加载几段就得到几段', () => {
  const prev = [seg('n0', 'old'), seg('n1', 'old-1')];
  const out = backfillSegments(prev, incoming('n', 5));
  assert.equal(out.length, 5);
  assert.deepEqual(out.map(item => item.id), ['n0', 'n1', 'n2', 'n3', 'n4']);
  assert.deepEqual(texts(out), ['n-0', 'n-1', 'n-2', 'n-3', 'n-4']);
});

check('回填后内容与待回填分段逐段一致（锁定段除外），不被当前尾部旧段混入', () => {
  const prev = [seg('a', 'old-a'), seg('b', 'old-b'), seg('c', 'old-c'), seg('d', 'old-d')];
  const list = [
    { id: 'i0', name: '提示词', text: 'hist-0' },
    { id: 'i1', name: '画师串', text: 'hist-1' }
  ];
  const out = backfillSegments(prev, list);
  assert.deepEqual(texts(out), ['hist-0', 'hist-1']);
  assert.equal(out.length, list.length);
});

check('回填沿用当前槽位 id，不引入待回填段的 id', () => {
  const prev = [seg('free', 'old')];
  const out = backfillSegments(prev, [{ id: 'dup', name: 'Q', text: 'fresh' }]);
  assert.deepEqual(out.map(item => item.id), ['free']);
  assert.equal(out[0].text, 'fresh');
  assert.equal(out[0].name, 'Q');
});

check('回填不修改传入的分段对象', () => {
  const prev = [seg('a', 'old-a')];
  const out = backfillSegments(prev, incoming('n', 1));
  assert.equal(prev[0].text, 'old-a');
  assert.equal(out[0].text, 'n-0');
  assert.notEqual(out[0], prev[0]);
});

// 右键加权：解析与改写必须共用一套语法，且只动词条、不动逗号换行与缩进。
check('单条加权写出 NAI 权重语法', () => {
  assert.equal(reweightSelection('black dress', 1.2), '1.2::black dress::');
});

check('已带权重的词条被替换而不是套娃', () => {
  assert.equal(reweightSelection('1.4::black dress::', 1.1), '1.1::black dress::');
  assert.equal(reweightSelection('(black dress:1.3)', 1.2), '1.2::black dress::');
});

check('多条词条各自动加权，分隔符与空格原样保留', () => {
  const text = '1.2::black dress::, long hair\n  wavy hair ,';
  assert.equal(reweightSelection(text, 1.1), '1.1::black dress::, 1.1::long hair::\n  1.1::wavy hair:: ,');
});

check('权重回到 1 等于取消，词条回到裸文本', () => {
  assert.equal(reweightSelection('1.3::black dress::, long hair', 1), 'black dress, long hair');
});

check('越界权重钳到 [-10, 10]，非法值不写进提示词', () => {
  assert.equal(parseTagWeight('12::tag::').weight, 10);
  assert.equal(reweightSelection('tag', Number.NaN), 'tag');
});

check('改写后的词条能被 splitPromptTags 原样读回', () => {
  const out = splitPromptTags(reweightSelection('tag a, tag b', 0.9));
  assert.deepEqual(out, [{ text: 'tag a', weight: 0.9 }, { text: 'tag b', weight: 0.9 }]);
});

check('中文标点一键转英文（1:1 替换，长度不变）', () => {
  const cn = '红发，蓝眼。长发；微笑（柔和）【测试】“引号”、全角　空格';
  const en = normalizePromptPunctuation(cn);
  assert.equal(en, '红发,蓝眼.长发;微笑(柔和)[测试]"引号",全角 空格');
  assert.equal(en.length, cn.length);
  assert.equal(normalizePromptPunctuation('1girl, smile (soft:1.2)'), '1girl, smile (soft:1.2)');
});

check('花括号写法不折算权重，原样保留', () => {
  assert.deepEqual(parseTagWeight('{masterpiece}'), { text: '{masterpiece}', weight: 1 });
});

// 词条清单：只读派生，分组顺序 = 首次出现顺序，重复项不丢权重。
check('同项归组按首次出现排序，重复项计数与权重都留下', () => {
  const groups = groupPromptTags('1.2::soft shading::, long hair, soft shading, soft_shading');
  assert.deepEqual(groups.map(item => item.text), ['soft shading', 'long hair']);
  assert.deepEqual(groups.map(item => item.count), [3, 1]);
  assert.deepEqual(groups[0].weights, [1.2, 1, 1]);
  assert.equal(groups[1].weights[0], 1);
});

check('比较键只看大小写 / 下划线 / 空格，不改变正文原文', () => {
  assert.equal(tagKey('  Soft_Shading  '), 'soft shading');
  assert.equal(groupPromptTags('Soft_Shading, soft shading')[0].text, 'Soft_Shading');
});

check('清单条数与原正文词条数一致：清单不吞词条', () => {
  const text = 'a, b\nc\n\n，d，e, 1.3::f::';
  const sum = groupPromptTags(text).reduce((n, item) => n + item.count, 0);
  assert.equal(sum, countTags(text));
});

check('两种权重写法都认得，分组用去权重后的正文', () => {
  const groups = groupPromptTags('(black dress:1.3), 1.1::black dress::');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].weights, [1.3, 1.1]);
  assert.equal(groups[0].text, 'black dress');
});

check('清单保留每处的字符位置，跳转能选中原文那一条', () => {
  const text = 'a, 1.2::b::, a';
  const groups = groupPromptTags(text);
  assert.deepEqual(groups[0].occurrences.map(o => text.slice(o.start, o.end)), ['a', 'a']);
  assert.deepEqual(groups[1].occurrences.map(o => text.slice(o.start, o.end)), ['1.2::b::']);
  assert.equal(groups[1].occurrences[0].weight, 1.2);
});

check('清单里删除同项：全部出现都删掉，其它词条与权重不动', () => {
  assert.equal(removeTag('a, 1.2::b::, a', 'a'), '1.2::b::');
  assert.equal(removeTag('a，b\na', 'a'), 'b');
  assert.equal(removeTag('a, b', 'zzz'), 'a, b');
});

check('清单里同项去重：保留首次出现及其权重', () => {
  assert.equal(dedupeTag('a, 1.2::a::, a', 'a'), 'a');
  assert.equal(dedupeTag('1.4::a::, a', 'a'), '1.4::a::');
  assert.equal(dedupeTag('a, b', 'a'), 'a, b');
});

check('清单里改权重：同项每次出现都改，分隔符保留', () => {
  assert.equal(reweightTag('a, b, b', 'b', 1.4), 'a, 1.4::b::, 1.4::b::');
  assert.equal(reweightTag('1.2::a::, b', 'a', 1), 'a, b');
  assert.equal(reweightTag('a, b', 'zzz', 1.5), 'a, b');
});

// ---- 整串卡：正面 + 负面 + 可替换画师串 ----
check('整串只有正面时，拼装结果就是正面', () => {
  assert.deepEqual(cardParts({ text: 'masterpiece, best quality' }), {
    positive: 'masterpiece, best quality', negative: ''
  });
});

check('正面与画师串按「正面, 画师串」顺序拼，负面单独一段', () => {
  assert.deepEqual(
    cardParts({ text: 'quality: raw', negative: 'lowres, bad hands' }, 'artist:a, artist:b'),
    { positive: 'quality: raw, artist:a, artist:b', negative: 'lowres, bad hands' }
  );
});

check('空白画师串 / 空负面不留下多余逗号', () => {
  assert.deepEqual(cardParts({ text: ' quality ', negative: '  ' }, '   '), { positive: 'quality', negative: '' });
});

check('负向标识分两种：独立负面与串内负权重', () => {
  assert.deepEqual(cardHasNegative({ text: 'x', negative: 'lowres' }), { negative: true, negativeWeight: false });
  assert.deepEqual(cardHasNegative({ text: 'x', labels: ['含负向'] }), { negative: false, negativeWeight: true });
  assert.deepEqual(cardHasNegative({ text: 'x' }), { negative: false, negativeWeight: false });
});

check('变体引用按卡名解析，失效引用不消失', () => {
  const groups = { 画师串: { layout: 'cards', tags: [{ text: 'artist:a', display_name: '甲版' }] } };
  const out = resolveVariants(groups, [{ group: '画师串', name: '甲版' }, { group: '画师串', name: '已删' }]);
  assert.equal(out[0].entry && out[0].entry.tag.text, 'artist:a');
  assert.equal(out[1].entry, null);
  assert.equal(out[1].label, '已删');
});

// 图片区场景（scene.ts）与马赛克格子（mosaic.ts）都是纯函数，同样单独转译：
// 它们决定「预览与导出画的是不是同一张」，所以几何必须可断言。
const sceneSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'comic', 'scene.ts'), 'utf8');
const sceneJs = ts.transpileModule(sceneSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const sceneMod = { exports: {} };
new Function('exports', 'module', sceneJs)(sceneMod.exports, sceneMod);
const { createScene, pictureRects } = sceneMod.exports;

const mosaicSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'comic', 'mosaic.ts'), 'utf8');
const mosaicJs = ts.transpileModule(mosaicSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const mosaicMod = { exports: {} };
// mosaic 里有 Image/document，纯函数部分（paperCell / 常量）不触碰它们，先垫一层桩再执行。
new Function('exports', 'module', 'Image', 'document', mosaicJs)(mosaicMod.exports, mosaicMod, function () {}, { createElement: () => ({ getContext: () => null }) });
const { paperCell, MOSAIC_CELL } = mosaicMod.exports;

// render.ts#cardScene 是「卡片字段 → Scene」的唯一入口，也是「已裁好的画面」与「取景窗口」的分界：
// 混了就会让裁过图的卡片整块错位。给它一个最小装载器，只补它 import 的三个本地模块。
const loadComic = (file, deps) => {
  const js = ts.transpileModule(
    fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'comic', file), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
  ).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', 'Image', 'document', js)(
    mod.exports, mod,
    id => {
      if (!(id in deps)) throw new Error(`未装载的依赖：${id}`);
      return deps[id];
    },
    function () {},
    { createElement: () => ({ getContext: () => null }) }
  );
  return mod.exports;
};
const paintMod = loadComic('paint.ts', { './mosaic': mosaicMod.exports, './scene': sceneMod.exports });
const renderMod = loadComic('render.ts', {
  './mosaic': mosaicMod.exports, './scene': sceneMod.exports, './paint': paintMod
});

check('单图 cover 居中：短边贴合、长边溢出且上下各半', () => {
  const scene = createScene({ width: 568, height: 660, pictures: [{ src: 'a' }], fit: 'cover', scale: 1, x: 50, y: 50 });
  const [box] = pictureRects(scene, [{ w: 900, h: 1200 }]);
  // scale=1 就是「恰好 cover」：倍率由较紧的那条边决定（这里 568/900 > 660/1200，由宽决定）。
  const base = Math.max(568 / 900, 660 / 1200);
  assert.equal(Math.round(box.w), Math.round(900 * base));
  assert.equal(Math.round(box.h), Math.round(1200 * base));
  assert.equal(Math.round(box.x), 0);
  assert.equal(Math.round(box.y), Math.round((660 - 1200 * base) / 2));
});

check('单图 contain 居中：长边贴合、短边留白', () => {
  const scene = createScene({ width: 568, height: 660, pictures: [{ src: 'a' }], fit: 'contain', scale: 1, x: 50, y: 50 });
  const [box] = pictureRects(scene, [{ w: 900, h: 1200 }]);
  const base = Math.min(568 / 900, 660 / 1200);
  assert.equal(Math.round(box.w), Math.round(900 * base));
  assert.equal(Math.round(box.h), Math.round(1200 * base));
  assert.equal(Math.round(box.y), 0);
  assert.equal(Math.round(box.x), Math.round((568 - 900 * base) / 2));
});

check('单图 contain 在 x=0 时靠左，不为负', () => {
  const scene = createScene({ width: 568, height: 660, pictures: [{ src: 'a' }], fit: 'contain', scale: 1, x: 0, y: 0 });
  const [box] = pictureRects(scene, [{ w: 900, h: 1200 }]);
  assert.equal(Math.round(box.x), 0);
  assert.equal(Math.round(box.y), 0);
});

check('取景模式：crop 1:1 映射，位移归零', () => {
  const scene = createScene({ width: 300, height: 200, pictures: [{ src: 'a', crop: { x: 40, y: 60, w: 300, h: 200 } }] });
  const [box] = pictureRects(scene, [{ w: 900, h: 1200 }]);
  assert.equal(box.x, -40);
  assert.equal(box.y, -60);
  assert.equal(box.w, 900);
  assert.equal(box.h, 1200);
});

check('多图拼接：宽度 = 画布宽 × 缩放，按比例累加高度并留间距', () => {
  const scene = createScene({ width: 500, height: 400, pictures: [{ src: 'a' }, { src: 'b' }], scale: 1, gap: 10, y: 0, x: 0 });
  const boxes = pictureRects(scene, [{ w: 1000, h: 1000 }, { w: 1000, h: 500 }]);
  assert.equal(boxes.length, 2);
  assert.equal(Math.round(boxes[0].w), 500);
  assert.equal(Math.round(boxes[0].h), 500);
  assert.equal(Math.round(boxes[1].h), 250);
  assert.equal(Math.round(boxes[1].y - (boxes[0].y + boxes[0].h)), 10);
  // 归零：恰好铺满时算式会给出 -0，用 abs 抹掉符号再比。
  assert.equal(Math.abs(boxes[0].y), 0);
});

check('纸面打码格子随字号：15→5、18→6、12→4，且夹在 3~8', () => {
  assert.equal(paperCell(15), 5);
  assert.equal(paperCell(18), 6);
  assert.equal(paperCell(12), 4);
  assert.equal(paperCell(2), 3);
  assert.equal(paperCell(400), 8);
  assert.equal(MOSAIC_CELL, 10);
});

check('卡片画面已裁好：cardScene 不带 crop 进 Scene，裁过的图按 cover 铺满而不是被推偏', () => {
  const scene = renderMod.cardScene({
    images: [{ src: 'cropped', original: 'raw', crop: { x: 200, y: 100, w: 300, h: 200 } }],
    frameH: 660, fit: 'cover', scale: 1, x: 50, y: 50, textLayers: []
  });
  assert.equal(scene.pictures.length, 1);
  // 关键：crop 留在卡片数据里给「撤销裁剪 / 再开弹窗」用，不能进 Scene。
  assert.equal(scene.pictures[0].crop, undefined);
  const [box] = pictureRects(scene, [{ w: 300, h: 200 }]);
  // 若 crop 漏进 Scene，这里会变成 { x: -200, y: -100, w: 300, h: 200 }。
  const base = Math.max(568 / 300, 660 / 200);
  assert.equal(Math.round(box.w), Math.round(300 * base));
  assert.equal(Math.round(box.y), Math.round((660 - 200 * base) / 2));
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
