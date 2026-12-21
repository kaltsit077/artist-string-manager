#!/usr/bin/env node
// 自由画布布局域模块的确定性单测：直接检查编译后的 TS 逻辑等价规则。
// 用 typescript 转译源码后在内存里执行，不依赖 React / Electron。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'canvas-layout.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const sandbox = { exports: {}, module: { exports: {} } };
sandbox.exports = sandbox.module.exports;
vm.createContext(sandbox);
vm.runInContext(js, sandbox);
const L = sandbox.module.exports;

let pass = 0, fail = 0;
function check(name, ok) {
  if (ok) { pass++; console.log('  PASS', name); }
  else { fail++; console.error('  FAIL', name); }
}
const B = { w: 1200, h: 760 };

check('模块清单九个（氛围迁移与精准参考拆成独立模块；词库移出画布）', L.CANVAS_MODULES.length === 9
  && ['vibe', 'precise', 'batch', 'img2img', 'preview', 'artistDraw'].every(id => L.CANVAS_MODULES.some(m => m.id === id))
  && !L.CANVAS_MODULES.some(m => ['library', 'dict', 'gallery', 'resolution', 'seed', 'output', 'account', 'model', 'advanced', 'reference'].includes(m.id)));
const p = L.buildPreset('classic', B);
check('默认工作台三个窗口（左栏只剩提示词）', p.length === 3 && !p.some(w => w.module === 'style'));
check('预设里只有一个看图窗口', p.filter(w => w.module === 'preview').length === 1);
check('左栏只剩提示词窗口（账户与模型改由工具条下拉）', p.filter(w => w.x === 8).length === 1 && p.some(w => w.module === 'prompts'));
const pairsOverlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
check('默认预设窗口互不重叠', p.every((w, i) => p.slice(i + 1).every(v => pairsOverlap(w, v) === 0)));

check('窗口 id 唯一', new Set(p.map(w => w.id)).size === p.length);
check('窗口都在画布内', p.every(w => w.x >= 0 && w.y >= 0 && w.x + w.w <= B.w && w.y + w.h <= B.h + 1));
check('提示词窗口高度最大', Math.max(...p.filter(w => ['account', 'model', 'style', 'prompts'].includes(w.module)).map(w => w.h)) === p.find(w => w.module === 'prompts').h);
check('专注看图三个窗口', L.buildPreset('focus', B).length === 3);
check('提示词工作台三个窗口', L.buildPreset('prompt', B).length === 3);
check('每个预设的看图窗口唯一', ['classic', 'focus', 'prompt'].every(name =>
  L.buildPreset(name, B).filter(w => w.module === 'preview').length === 1));
check('空白画布无窗口', L.buildPreset('blank', B).length === 0);

const small = L.buildPreset('classic', { w: 800, h: 500 });
check('小画布仍约束在范围内', small.every(w => w.w >= L.CANVAS_MIN_W && w.h >= L.CANVAS_MIN_H));

const normalized = L.normalizeCanvas({ preset: 'focus', windows: [
  { id: 'a', module: 'preview', x: -50, y: 10, w: 400, h: 300 },
  { id: 'b', module: 'preview', x: 100, y: 20, w: 400, h: 300 },
  { id: 'c', module: 'unknown', x: 0, y: 0, w: 100, h: 100 }
], zoom: 9, panX: 20 }, B);
check('规范化丢弃未知与重复模块', normalized.windows.length === 1);
check('规范化保留画布外坐标（无限画布）', normalized.windows[0].x === -50 && normalized.windows[0].y === 10);
check('规范化夹紧缩放', normalized.zoom === 1.6);
check('规范化保留 panX', normalized.panX === 20);

const freed = L.clampWorldPos({ x: -480, y: 900, w: 300, h: 200 });
check('窗口可以拖到视口外的负坐标与右侧远端', freed.x === -480 && freed.y === 900);
const farDrag = L.clampWorldPos({ x: -1e9, y: 1e9, w: 300, h: 200 });
check('世界坐标仍保留可找回的上限', farDrag.x === -L.CANVAS_WORLD_LIMIT && farDrag.y === L.CANVAS_WORLD_LIMIT);
const resizedFar = L.clampWorldRect({ x: -300, y: 1200, w: 100, h: 90 }, B, 'prompts');
check('缩放窗口不被拽回视口，且保住模块最小尺寸', resizedFar.x === -300 && resizedFar.y === 1200
  && resizedFar.w === 260 && resizedFar.h === 180);
const baseOne = L.normalizeCanvas({ windows: [{ id: 'a', module: 'prompts', x: 0, y: 0, w: 320, h: 340 }] }, B);
const addedFar = L.addModule(baseOne, 'style', B, { x: -600, y: -400 });
check('视口平移后新增窗口落在视口内', addedFar.windows.length === 2
  && addedFar.windows[1].x >= -600 && addedFar.windows[1].x < -600 + B.w
  && addedFar.windows[1].y >= -400 && addedFar.windows[1].y < -400 + B.h);
const fv = L.fitViewToContent([{ x: 0, y: 0, w: 400, h: 300 }, { x: 500, y: 300, w: 400, h: 300 }], { w: 1000, h: 700 });
const sx = x => x * fv.zoom + fv.panX, sy = y => y * fv.zoom + fv.panY;
check('适应内容把所有窗口装进视口', sx(0) >= 0 && sy(0) >= 0 && sx(900) <= 1000 && sy(600) <= 700);
check('适应空画布回到 100% 原点', JSON.stringify(L.fitViewToContent([], { w: 1000, h: 700 })) === JSON.stringify({ zoom: 1, panX: 0, panY: 0 }));
const far = L.fitViewToContent([{ x: -1200, y: -900, w: 300, h: 200 }, { x: 1200, y: 900, w: 300, h: 200 }], { w: 1000, h: 700 });
const fx = x => x * far.zoom + far.panX, fy = y => y * far.zoom + far.panY;
check('相距很远的窗口也能被「适应」找回', fx(-1200) >= 0 && fy(-900) >= 0 && fx(1500) <= 1000 && fy(1100) <= 700);
const zoomFloor = L.normalizeCanvas({ windows: [], zoom: 0.1 }, B);
check('缩放下限放宽到 25%，便于查看拖远的窗口', zoomFloor.zoom === 0.25);
const legacyOutput = L.normalizeCanvas({ windows: [{ id: 'old', module: 'output', x: 10, y: 10, w: 430, h: 230 }] }, B);
check('旧输出预览布局迁移为图片预览', legacyOutput.windows.length === 1 && legacyOutput.windows[0].module === 'preview');
const legacyGallery = L.normalizeCanvas({ windows: [{ id: 'g', module: 'gallery', x: 20, y: 30, w: 430, h: 500 }] }, B);
check('旧收藏图片布局迁移为图片预览', legacyGallery.windows.length === 1 && legacyGallery.windows[0].module === 'preview'
  && legacyGallery.windows[0].x === 20 && legacyGallery.windows[0].y === 30);
// 词库不再占画布窗口：旧布局里的 dict / library 窗口按未知模块丢弃（词库走坞里的置顶浮窗）。
const legacyDict = L.normalizeCanvas({ windows: [
  { id: 'd', module: 'dict', x: 40, y: 20, w: 360, h: 460 },
  { id: 'l', module: 'library', x: 420, y: 20, w: 360, h: 460 },
  { id: 'p', module: 'preview', x: 800, y: 20, w: 380, h: 460 }
] }, B);
check('旧词典 / 词库窗口不再进画布，只留有效窗口', legacyDict.windows.length === 1
  && legacyDict.windows[0].module === 'preview');
const mergedPair = L.normalizeCanvas({ windows: [
  { id: 'g', module: 'gallery', x: 20, y: 30, w: 430, h: 500 },
  { id: 'p', module: 'preview', x: 400, y: 32, w: 755, h: 704 }
] }, B);
check('旧布局两个看图窗口合并为一个，保留预览窗口框', mergedPair.windows.length === 1
  && mergedPair.windows[0].module === 'preview' && mergedPair.windows[0].id === 'p'
  && mergedPair.windows[0].x === 400);
const movedOut = L.normalizeCanvas({ windows: [
  { id: 'r', module: 'resolution', x: 10, y: 10, w: 260, h: 200 },
  { id: 's', module: 'seed', x: 300, y: 10, w: 260, h: 180 },
  { id: 'a', module: 'account', x: 10, y: 240, w: 260, h: 190 },
  { id: 'm', module: 'model', x: 300, y: 240, w: 260, h: 220 },
  { id: 'v', module: 'advanced', x: 300, y: 470, w: 260, h: 220 },
  { id: 'p', module: 'prompts', x: 0, y: 0, w: 320, h: 340 }
] }, B);
check('旧布局里的账户/模型/高级采样/分辨率/种子窗口读回时丢弃，其余窗口保留',
  movedOut.windows.length === 1 && movedOut.windows[0].module === 'prompts');
const folded = L.normalizeCanvas({ windows: [{ id: 'f', module: 'prompts', x: 0, y: 0, w: 320, h: 340, fold: true, expandedH: 340 }] }, B);
check('折叠窗口读回仍是标题栏高度，展开高度保留',
  folded.windows[0].h === L.CANVAS_FOLD_H && folded.windows[0].expandedH === 340);

const withOne = L.normalizeCanvas({ windows: [{ id: 'a', module: 'prompts', x: 0, y: 0, w: 320, h: 340 }] }, B);
const added = L.addModule(withOne, 'prompts', B);
check('重复模块不重复添加', added === withOne);
const added2 = L.addModule(withOne, 'style', B);
check('新模块成功添加', added2.windows.length === 2 && added2.windows[1].module === 'style');
const fresh = L.addModule(L.addModule(L.normalizeCanvas({ windows: [] }, B), 'batch', B), 'prompts', B);
const [wa, wb] = fresh.windows;
const overlap = Math.max(0, Math.min(wa.x + wa.w, wb.x + wb.w) - Math.max(wa.x, wb.x))
  * Math.max(0, Math.min(wa.y + wa.h, wb.y + wb.h) - Math.max(wa.y, wb.y));
check('模块坞新增窗口不叠在左上角互相遮挡', overlap === 0);

check('关闭窗口', L.removeWindow(added2, 'a').windows.length === 1);
const front = L.bringToFront(added2, 'a');
check('置顶提升层级', front.windows.find(w => w.id === 'a').z > Math.max(...withOne.windows.map(w => w.z)));

const migrated = L.normalizeCanvas({ windows: [{ id: 'old', module: 'reference', x: 0, y: 0, w: 320, h: 280 }] }, B);
check('旧参考窗口迁移为氛围迁移模块', migrated.windows.length === 1 && migrated.windows[0].module === 'vibe');
const both = L.normalizeCanvas({ windows: [
  { id: 'a', module: 'reference', x: 0, y: 0, w: 320, h: 280 },
  { id: 'b', module: 'vibe', x: 40, y: 40, w: 320, h: 280 }
] }, B);
check('迁移旧参考窗口时与已开的氛围迁移模块去重', both.windows.length === 1 && both.windows[0].id === 'b' && both.windows[0].module === 'vibe');

console.log(`\nverify-canvas: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
