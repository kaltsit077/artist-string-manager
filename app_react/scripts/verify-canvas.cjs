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

check('模块清单十五个（含分辨率/种子/高级/批量/图片预览）', L.CANVAS_MODULES.length === 15
  && ['reference', 'resolution', 'seed', 'advanced', 'batch', 'img2img', 'preview'].every(id => L.CANVAS_MODULES.some(m => m.id === id))
  && !L.CANVAS_MODULES.some(m => m.id === 'output'));
const p = L.buildPreset('classic', B);
check('默认工作台六个窗口（左栏三个核心参数模块）', p.length === 6 && !p.some(w => w.module === 'style'));
check('左栏三个核心参数组件（风格提示词改由模块坞打开）', ['account', 'model', 'prompts'].every(id => p.some(w => w.module === id)));
const pairsOverlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
check('默认预设窗口互不重叠', p.every((w, i) => p.slice(i + 1).every(v => pairsOverlap(w, v) === 0)));

check('窗口 id 唯一', new Set(p.map(w => w.id)).size === p.length);
check('窗口都在画布内', p.every(w => w.x >= 0 && w.y >= 0 && w.x + w.w <= B.w && w.y + w.h <= B.h + 1));
check('提示词窗口高度最大', Math.max(...p.filter(w => ['account', 'model', 'style', 'prompts'].includes(w.module)).map(w => w.h)) === p.find(w => w.module === 'prompts').h);
check('专注看图六窗口', L.buildPreset('focus', B).length === 6);
check('提示词工作台六窗口', L.buildPreset('prompt', B).length === 6);
check('空白画布无窗口', L.buildPreset('blank', B).length === 0);

const small = L.buildPreset('classic', { w: 800, h: 500 });
check('小画布仍约束在范围内', small.every(w => w.w >= L.CANVAS_MIN_W && w.h >= L.CANVAS_MIN_H));

const normalized = L.normalizeCanvas({ preset: 'focus', windows: [
  { id: 'a', module: 'gallery', x: -50, y: 10, w: 400, h: 300 },
  { id: 'b', module: 'gallery', x: 100, y: 20, w: 400, h: 300 },
  { id: 'c', module: 'unknown', x: 0, y: 0, w: 100, h: 100 }
], zoom: 9, panX: 20 }, B);
check('规范化丢弃未知与重复模块', normalized.windows.length === 1);
check('规范化夹紧坐标', normalized.windows[0].x === 0);
check('规范化夹紧缩放', normalized.zoom === 1.6);
check('规范化保留 panX', normalized.panX === 20);
const legacyOutput = L.normalizeCanvas({ windows: [{ id: 'old', module: 'output', x: 10, y: 10, w: 430, h: 230 }] }, B);
check('旧输出预览布局迁移为图片预览', legacyOutput.windows.length === 1 && legacyOutput.windows[0].module === 'preview');

const withOne = L.normalizeCanvas({ windows: [{ id: 'a', module: 'model', x: 0, y: 0, w: 280, h: 220 }] }, B);
const added = L.addModule(withOne, 'model', B);
check('重复模块不重复添加', added === withOne);
const added2 = L.addModule(withOne, 'style', B);
check('新模块成功添加', added2.windows.length === 2 && added2.windows[1].module === 'style');
const fresh = L.addModule(L.addModule(L.normalizeCanvas({ windows: [] }, B), 'account', B), 'prompts', B);
const [wa, wb] = fresh.windows;
const overlap = Math.max(0, Math.min(wa.x + wa.w, wb.x + wb.w) - Math.max(wa.x, wb.x))
  * Math.max(0, Math.min(wa.y + wa.h, wb.y + wb.h) - Math.max(wa.y, wb.y));
check('模块坞新增窗口不叠在左上角互相遮挡', overlap === 0);

check('关闭窗口', L.removeWindow(added2, 'a').windows.length === 1);
const front = L.bringToFront(added2, 'a');
check('置顶提升层级', front.windows.find(w => w.id === 'a').z > Math.max(...withOne.windows.map(w => w.z)));

console.log(`\nverify-canvas: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
