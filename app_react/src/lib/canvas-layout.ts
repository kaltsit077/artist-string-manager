// 生图画布布局：窗口清单、默认预设、规范化与几何约束。
// 纯函数，不依赖 React / Electron；verify-canvas.cjs 直接对其做确定性单测。

export type CanvasModuleId =
  | 'account' | 'model' | 'style' | 'prompts'
  | 'reference' | 'resolution' | 'seed' | 'advanced' | 'batch' | 'img2img'
  | 'gallery' | 'preview' | 'history'
  | 'library' | 'dict';

export type CanvasRect = { x: number; y: number; w: number; h: number };

export type CanvasWindow = CanvasRect & {
  id: string;
  module: CanvasModuleId;
  z: number;
  min: boolean;
  max: boolean;
  fold: boolean;
  expandedH: number;
  prev: CanvasRect | null;
};

export type CanvasPreset = 'classic' | 'focus' | 'prompt' | 'blank';
export type CanvasLayout = {
  v: 1;
  preset: CanvasPreset;
  windows: CanvasWindow[];
  snap: boolean;
  grid: boolean;
  zoom: number;
  panX: number;
  panY: number;
};

export type CanvasModuleMeta = { id: CanvasModuleId; title: string; hint: string; w: number; h: number };

export const CANVAS_MODULES: CanvasModuleMeta[] = [
  { id: 'account', title: '账户与连接', hint: '账户切换 · 测试连接', w: 286, h: 190 },
  { id: 'model', title: '模型与档位', hint: '模型 · Medium / High', w: 286, h: 220 },
  { id: 'style', title: '风格提示词', hint: 'Style Prompt · 预设', w: 286, h: 190 },
  { id: 'prompts', title: '提示词输入', hint: '自定义分段 · 词库带入', w: 300, h: 340 },
  { id: 'reference', title: '参考与高级', hint: '氛围迁移 · 精准参考 · 高级参数', w: 300, h: 260 },
  { id: 'resolution', title: '分辨率', hint: '总分辨率 · 比例 · 宽高', w: 260, h: 200 },
  { id: 'seed', title: '种子', hint: '固定 / 随机种子', w: 260, h: 180 },
  { id: 'advanced', title: '高级采样', hint: '采样器 · 步数 · CFG', w: 280, h: 260 },
  { id: 'batch', title: '批量与费用', hint: '张数 · 命名 · 分组 · 费用', w: 300, h: 280 },
  { id: 'img2img', title: '参考图', hint: '图生图参考图 · 强度 · 噪声', w: 300, h: 260 },
  { id: 'gallery', title: '收藏图片', hint: '预览 · 翻页 · 参考图', w: 430, h: 500 },
  { id: 'preview', title: '图片预览', hint: '按原图比例 · 完整显示', w: 430, h: 360 },
  { id: 'history', title: '历史与素材', hint: '分组 · 收藏 · 导出 ZIP', w: 272, h: 470 },
  { id: 'library', title: '词库', hint: '词条检索与导入', w: 300, h: 430 },
  { id: 'dict', title: '词典', hint: 'Danbooru 标签查询', w: 300, h: 380 }
];

export const CANVAS_MIN_W = 220;
export const CANVAS_MIN_H = 120;

/** 每个模块能完整展示核心控件的最小尺寸；比全局下限更严，防止窗口缩小后按钮被裁掉。 */
export const CANVAS_MODULE_MIN: Record<CanvasModuleId, { w: number; h: number }> = {
  account: { w: 240, h: 150 }, model: { w: 240, h: 150 }, style: { w: 240, h: 140 },
  prompts: { w: 260, h: 180 }, reference: { w: 260, h: 160 }, resolution: { w: 240, h: 150 },
  seed: { w: 240, h: 130 }, advanced: { w: 240, h: 170 }, batch: { w: 260, h: 170 },
  img2img: { w: 260, h: 170 }, gallery: { w: 280, h: 200 }, preview: { w: 280, h: 220 },
  history: { w: 260, h: 200 }, library: { w: 260, h: 180 }, dict: { w: 260, h: 180 }
};

export function getModuleMin(module?: CanvasModuleId): { w: number; h: number } {
  return module ? CANVAS_MODULE_MIN[module] : { w: CANVAS_MIN_W, h: CANVAS_MIN_H };
}

export const PRESET_LABEL: Record<CanvasPreset, string> = {
  classic: '常用工作台', focus: '专注看图', prompt: '提示词工作台', blank: '空白画布'
};

const ID_SET = new Set<string>(CANVAS_MODULES.map(m => m.id));
const PRESET_SET = new Set<string>(['classic', 'focus', 'prompt', 'blank']);

function num(value: any, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 把任意窗口矩形约束到画布内，并保证该模块的最小尺寸。 */
export function clampRect(rect: CanvasRect, bounds: { w: number; h: number }, module?: CanvasModuleId): CanvasRect {
  const min = getModuleMin(module);
  const w = clamp(Math.round(num(rect.w, min.w)), min.w, Math.max(min.w, Math.round(bounds.w) - 8));
  const h = clamp(Math.round(num(rect.h, min.h)), min.h, Math.max(min.h, Math.round(bounds.h) - 8));
  return {
    x: clamp(Math.round(num(rect.x, 0)), 0, Math.max(0, Math.round(bounds.w) - w)),
    y: clamp(Math.round(num(rect.y, 0)), 0, Math.max(0, Math.round(bounds.h) - h)),
    w, h
  };
}

function makeWindow(module: CanvasModuleId, rect: CanvasRect, z: number, seq: { n: number }): CanvasWindow {
  return {
    id: `w${++seq.n}`, module, ...rect, z,
    min: false, max: false, fold: false, expandedH: rect.h, prev: null
  };
}

/** 左栏只放账户 / 模型 / 提示词三个核心窗口：风格提示词塞进来会被压到只剩标题一条缝，
    需要从模块坞单独打开。参数窗口宁可少而可用，不要多而裁切。 */
function leftModules(): CanvasModuleId[] {
  return ['account', 'model', 'prompts'];
}
function leftStack(moduleIds: CanvasModuleId[], lw: number, x0: number, top: number, bottom: number, gap: number, seq: { n: number }) {
  const avail = bottom - top - gap * (moduleIds.length - 1);
  // 提示词窗口给最大份额：分段卡片本身还要向下生长。
  const ratios = moduleIds.map(id => id === 'prompts' ? 0.56 : id === 'model' ? 0.24 : id === 'account' ? 0.2 : 0.12);
  const total = ratios.reduce((a, b) => a + b, 0);
  const mins = moduleIds.map(id => getModuleMin(id).h);
  const heights = moduleIds.map((id, i) => Math.max(mins[i], Math.round(avail * ratios[i] / total)));
  // 先保证每个模块都能完整显示，再把多出来的空间还给最后一个（提示词）窗口。
  let sum = heights.reduce((a, b) => a + b, 0);
  while (sum > avail) {
    let idx = -1, slack = 0;
    heights.forEach((h, i) => { if (h - mins[i] > slack) { slack = h - mins[i]; idx = i; } });
    if (idx < 0) break;
    const cut = Math.min(slack, sum - avail);
    heights[idx] -= cut; sum -= cut;
  }
  if (sum < avail) heights[heights.length - 1] += avail - sum;
  let y = top;
  return moduleIds.map((id, i) => {
    const win = makeWindow(id, { x: x0, y, w: Math.max(lw, getModuleMin(id).w), h: heights[i] }, 10 + i, seq);
    y += heights[i] + gap;
    return win;
  });
}

/** 按画布尺寸生成预设窗口。bounds 是画布的世界坐标尺寸（缩放前的逻辑尺寸）。 */
export function buildPreset(preset: CanvasPreset, bounds: { w: number; h: number }): CanvasWindow[] {
  if (preset === 'blank') return [];
  const gap = 10, seq = { n: 0 };
  let wins: CanvasWindow[] = [];
  if (preset === 'classic') {
    const lw = clamp(Math.round(bounds.w * 0.26), 240, 300);
    const rw = clamp(Math.round(bounds.w * 0.24), 260, 320);
    const mx = lw + gap, mw = Math.max(CANVAS_MIN_W, bounds.w - lw - rw - gap * 2 - 8);
    const mh = Math.max(180, Math.round((bounds.h - 8 - gap) * 0.66));
    const yMid = mh + gap + 8;
    wins = leftStack(leftModules(), lw, 8, 8, bounds.h - 8, gap, seq);
    wins.push(makeWindow('gallery', { x: mx + 8, y: 8, w: mw, h: mh }, 20, seq));
    wins.push(makeWindow('preview', { x: mx + 8, y: yMid, w: mw, h: Math.max(180, bounds.h - mh - gap - 16) }, 21, seq));
    wins.push(makeWindow('history', { x: bounds.w - rw - 8, y: 8, w: rw, h: Math.min(bounds.h - 16, 480) }, 22, seq));
  } else if (preset === 'focus') {
    const lw = clamp(Math.round(bounds.w * 0.22), 220, 270);
    const rw = clamp(Math.round(bounds.w * 0.24), 260, 320);
    const mx = lw + gap, mw = Math.max(CANVAS_MIN_W, bounds.w - lw - rw - gap * 2 - 8);
    const top = Math.round((bounds.h - 16 - gap) * 0.55);
    wins = leftStack(leftModules(), lw, 8, 8, bounds.h - 8, gap, seq);
    wins.push(makeWindow('gallery', { x: mx + 8, y: 8, w: mw, h: bounds.h - 16 }, 20, seq));
    wins.push(makeWindow('preview', { x: bounds.w - rw - 8, y: 8, w: rw, h: top }, 21, seq));
    wins.push(makeWindow('history', { x: bounds.w - rw - 8, y: top + gap + 8, w: rw, h: Math.max(140, bounds.h - top - gap - 16) }, 22, seq));
  } else if (preset === 'prompt') {
    const cw = Math.max(CANVAS_MIN_W, Math.round((bounds.w - 16 - gap * 2) / 3));
    const top = Math.round((bounds.h - 16 - gap) * 0.58);
    wins = leftStack(leftModules(), cw, 8, 8, bounds.h - 8, gap, seq);
    wins.push(makeWindow('preview', { x: cw + gap + 8, y: 8, w: cw, h: top }, 20, seq));
    wins.push(makeWindow('gallery', { x: cw + gap + 8, y: top + gap + 8, w: cw, h: Math.max(140, bounds.h - top - gap - 16) }, 21, seq));
    wins.push(makeWindow('history', { x: cw * 2 + gap * 2 + 8, y: 8, w: cw, h: bounds.h - 16 }, 22, seq));
  }
  return wins.map(w => ({ ...w, ...clampRect(w, bounds, w.module) }));
}

/** 规范化任意输入：去重、丢弃未知模块、夹紧几何与缩放。 */
export function normalizeCanvas(input: any, bounds: { w: number; h: number }): CanvasLayout {
  const fallback: CanvasLayout = {
    v: 1, preset: 'classic', windows: [], snap: true, grid: false, zoom: 1, panX: 0, panY: 0
  };
  if (!input || typeof input !== 'object') return fallback;
  const seen = new Set<string>();
  const windows: CanvasWindow[] = [];
  if (Array.isArray(input.windows)) {
    for (const raw of input.windows) {
      if (!raw || typeof raw !== 'object') continue;
      // 旧「输出预览」升级为「图片预览」，已保存的布局不用重建。
      const module = String(raw.module || '') === 'output' ? 'preview' : String(raw.module || '');
      if (!ID_SET.has(module) || seen.has(module)) continue;
      seen.add(module);
      const rect = clampRect({ x: num(raw.x, 0), y: num(raw.y, 0), w: num(raw.w, 300), h: num(raw.h, 200) }, bounds, module as CanvasModuleId);
      windows.push({
        id: String(raw.id || `w${windows.length + 1}`), module: module as CanvasModuleId, ...rect,
        z: num(raw.z, 10 + windows.length), min: Boolean(raw.min), max: Boolean(raw.max),
        fold: Boolean(raw.fold), expandedH: num(raw.expandedH, rect.h), prev: raw.prev || null
      });
    }
  }
  const preset = PRESET_SET.has(String(input.preset)) ? String(input.preset) as CanvasPreset : 'classic';
  return {
    v: 1, preset, windows,
    snap: input.snap !== false, grid: Boolean(input.grid),
    zoom: clamp(num(input.zoom, 1), 0.5, 1.6),
    panX: num(input.panX, 0), panY: num(input.panY, 0)
  };
}

/** 新增一个模块窗口；若已存在则原样返回。 */
export function addModule(layout: CanvasLayout, module: CanvasModuleId, bounds: { w: number; h: number }): CanvasLayout {
  if (!ID_SET.has(module) || layout.windows.some(w => w.module === module)) return layout;
  const meta = CANVAS_MODULES.find(m => m.id === module)!;
  const w = Math.min(meta.w, Math.max(CANVAS_MIN_W, Math.round(bounds.w) - 16));
  const h = Math.min(meta.h, Math.max(CANVAS_MIN_H, Math.round(bounds.h) - 16));
  // 在画布上找一个与现有窗口重叠最少的位置，避免新窗口全叠在左上角互相遮挡。
  let spot = { x: 8, y: 8, overlap: Infinity };
  const maxX = Math.max(8, Math.round(bounds.w) - w - 8);
  const maxY = Math.max(8, Math.round(bounds.h) - h - 8);
  for (let y = 8; y <= maxY; y += 20) {
    for (let x = 8; x <= maxX; x += 20) {
      let overlap = 0;
      for (const win of layout.windows) {
        const dx = Math.max(0, Math.min(x + w, win.x + win.w) - Math.max(x, win.x));
        const dy = Math.max(0, Math.min(y + h, win.y + win.h) - Math.max(y, win.y));
        overlap += dx * dy;
      }
      if (overlap < spot.overlap || (overlap === spot.overlap && (y < spot.y || (y === spot.y && x < spot.x)))) {
        spot = { x, y, overlap };
      }
    }
  }
  const rect = clampRect({ x: spot.x, y: spot.y, w, h }, bounds, module);
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  const id = `w${layout.windows.reduce((a, w) => Math.max(a, Number(String(w.id).replace(/^w/, '')) || 0), 0) + 1}`;
  return { ...layout, windows: [...layout.windows, {
    id, module, ...rect, z: maxZ + 1, min: false, max: false, fold: false, expandedH: rect.h, prev: null
  }] };
}

/** 关闭窗口时同时把层级最大值留给剩余窗口。 */
export function removeWindow(layout: CanvasLayout, id: string): CanvasLayout {
  return { ...layout, windows: layout.windows.filter(w => w.id !== id) };
}

/** 把窗口提到最上层。 */
export function bringToFront(layout: CanvasLayout, id: string): CanvasLayout {
  const target = layout.windows.find(w => w.id === id);
  if (!target) return layout;
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  if (target.z === maxZ) return layout;
  return { ...layout, windows: layout.windows.map(w => w.id === id ? { ...w, z: maxZ + 1 } : w) };
}
