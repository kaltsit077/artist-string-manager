// 生图画布布局：窗口清单、默认预设、规范化与几何约束。
// 纯函数，不依赖 React / Electron；verify-canvas.cjs 直接对其做确定性单测。
// 分辨率 / 种子 / 模型与档位（含高级采样）/ 账户与连接已收进顶部工具条的下拉面板，不再占用画布窗口。

export type CanvasModuleId =
  | 'style' | 'prompts' | 'vibe' | 'precise'
  | 'batch' | 'img2img'
  | 'preview' | 'history' | 'artistDraw';

export type CanvasRect = { x: number; y: number; w: number; h: number };

export type CanvasWindow = CanvasRect & {
  id: string;
  /** 当前激活标签的模块（窗口正文显示它）。 */
  module: CanvasModuleId;
  /** 标签条里的模块顺序（含激活的 module）；单标签窗口只有一项，旧存档缺省时由 normalizeCanvas 补成 [module]。 */
  tabs: CanvasModuleId[];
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
  { id: 'style', title: '风格提示词', hint: 'Style Prompt · 预设', w: 286, h: 190 },
  { id: 'prompts', title: '提示词输入', hint: '自定义分段 · 双栏 1-5 顺序拼接', w: 600, h: 460 },
  { id: 'vibe', title: '氛围迁移', hint: 'Vibe Transfer · 多图 · 强度与提取量', w: 300, h: 380 },
  { id: 'precise', title: '精准参考', hint: 'Precise Reference · 类型 · 强度与保真度', w: 300, h: 400 },
  { id: 'batch', title: '批量与费用', hint: '张数 · 命名 · 分组 · 费用', w: 300, h: 280 },
  { id: 'img2img', title: '参考图', hint: '图生图参考图 · 强度 · 噪声', w: 300, h: 260 },
  { id: 'preview', title: '图片预览', hint: '原图比例 · 翻页 · 收藏 · 参考图', w: 560, h: 500 },
  { id: 'history', title: '历史与素材', hint: '分组 · 收藏 · 导出 ZIP', w: 272, h: 470 },
  { id: 'artistDraw', title: '画师串抽卡', hint: '选权重 · 排队出卡', w: 420, h: 560 }
  // 词库已不在画布上开窗口：坞里的「词库」项直接打开置顶浮窗（词库小窗 = 词库本体）。
];

export const CANVAS_MIN_W = 220;
export const CANVAS_MIN_H = 120;
/** 折叠后只留标题栏的高度；读回布局时按它还原，避免折叠窗口被模块下限撑高。 */
export const CANVAS_FOLD_H = 37;

/** 每个模块能完整展示核心控件的最小尺寸；比全局下限更严，防止窗口缩小后按钮被裁掉。 */
export const CANVAS_MODULE_MIN: Record<CanvasModuleId, { w: number; h: number }> = {
  style: { w: 240, h: 140 },
  prompts: { w: 300, h: 220 },
  vibe: { w: 260, h: 200 }, precise: { w: 260, h: 220 },
  batch: { w: 260, h: 170 },
  img2img: { w: 260, h: 170 }, preview: { w: 280, h: 220 },
  history: { w: 260, h: 200 }, artistDraw: { w: 300, h: 320 }
};

export function getModuleMin(module?: CanvasModuleId): { w: number; h: number } {
  return module ? CANVAS_MODULE_MIN[module] : { w: CANVAS_MIN_W, h: CANVAS_MIN_H };
}

export const PRESET_LABEL: Record<CanvasPreset, string> = {
  classic: '常用工作台', focus: '专注看图', prompt: '提示词工作台', blank: '空白画布'
};

const ID_SET = new Set<string>(CANVAS_MODULES.map(m => m.id));
const PRESET_SET = new Set<string>(['classic', 'focus', 'prompt', 'blank']);

/** 旧布局模块别名：输出预览 / 收藏图片并入图片预览，参考与高级归到氛围迁移。 */
const MODULE_ALIAS: Record<string, CanvasModuleId> = { output: 'preview', gallery: 'preview', reference: 'vibe' };

function moduleOf(raw: any): CanvasModuleId | null {
  const id = MODULE_ALIAS[String(raw || '')] || String(raw || '');
  return ID_SET.has(id) ? id as CanvasModuleId : null;
}

/** 窗口的标签顺序：以 tabs 为准，补上激活项并过滤未知 / 重复模块。 */
export function windowTabs(win: Pick<CanvasWindow, 'module' | 'tabs'>): CanvasModuleId[] {
  const out: CanvasModuleId[] = [];
  const push = (raw: any) => {
    const id = moduleOf(raw);
    if (id && !out.includes(id)) out.push(id);
  };
  if (Array.isArray(win.tabs)) win.tabs.forEach(push);
  push(win.module);
  return out;
}

/** 该模块是否在这个窗口的某个标签里（不一定是激活标签）。 */
export function windowHasModule(win: Pick<CanvasWindow, 'module' | 'tabs'>, module: CanvasModuleId): boolean {
  return windowTabs(win).includes(module);
}

/** 找到含该模块标签的窗口（全局唯一：同一模块只出现在一个窗口的一个标签里）。 */
export function findWindowByModule(layout: CanvasLayout, module: CanvasModuleId): CanvasWindow | undefined {
  return layout.windows.find(win => windowHasModule(win, module));
}

function num(value: any, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 把任意窗口矩形约束到画布内，并保证该模块的最小尺寸。用于新建窗口、预设与最大化。 */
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

/** 无限画布可拖动的世界坐标范围，只做最后一层保护，避免窗口被丢到再也找不回来的位置。 */
export const CANVAS_WORLD_LIMIT = 20000;

/** 缩放范围：无限画布允许缩到更远，才能一眼看到拖到外面的窗口。 */
export const CANVAS_MIN_ZOOM = 0.25;
export const CANVAS_MAX_ZOOM = 1.6;

/** 只夹紧世界坐标，不把窗口拽回视口：无限画布允许窗口停在可见区之外。 */
export function clampWorldPos(rect: CanvasRect): CanvasRect {
  return {
    x: clamp(Math.round(num(rect.x, 0)), -CANVAS_WORLD_LIMIT, CANVAS_WORLD_LIMIT),
    y: clamp(Math.round(num(rect.y, 0)), -CANVAS_WORLD_LIMIT, CANVAS_WORLD_LIMIT),
    w: Math.max(1, Math.round(num(rect.w, CANVAS_MIN_W))),
    h: Math.max(1, Math.round(num(rect.h, CANVAS_MIN_H)))
  };
}

/** 无限画布上拖动 / 缩放窗口时的几何约束：保留模块最小尺寸，不再要求窗口落在视口内。 */
export function clampWorldRect(rect: CanvasRect, bounds: { w: number; h: number }, module?: CanvasModuleId): CanvasRect {
  const min = getModuleMin(module);
  const pos = clampWorldPos(rect);
  return {
    ...pos,
    w: clamp(pos.w, min.w, Math.max(min.w, Math.round(bounds.w) * 2)),
    h: clamp(pos.h, min.h, Math.max(min.h, Math.round(bounds.h) * 2))
  };
}

/** 把视口缩放到能看见全部窗口。view 是画布 CSS 尺寸，返回可直接写入布局的 zoom / pan。 */
export function fitViewToContent(windows: CanvasRect[], view: { w: number; h: number }, pad = 36): { zoom: number; panX: number; panY: number } {
  const items = windows.filter(w => w.w > 0 && w.h > 0);
  if (!items.length || view.w <= 0 || view.h <= 0) return { zoom: 1, panX: 0, panY: 0 };
  const minX = Math.min(...items.map(w => w.x));
  const minY = Math.min(...items.map(w => w.y));
  const maxX = Math.max(...items.map(w => w.x + w.w));
  const maxY = Math.max(...items.map(w => w.y + w.h));
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const zoom = clamp(Math.min((view.w - pad * 2) / bw, (view.h - pad * 2) / bh), CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
  return {
    zoom,
    panX: Math.round((view.w - bw * zoom) / 2 - minX * zoom),
    panY: Math.round((view.h - bh * zoom) / 2 - minY * zoom)
  };
}

function makeWindow(module: CanvasModuleId, rect: CanvasRect, z: number, seq: { n: number }): CanvasWindow {
  return {
    id: `w${++seq.n}`, module, tabs: [module], ...rect, z,
    min: false, max: false, fold: false, expandedH: rect.h, prev: null
  };
}

/** 左栏只放提示词输入：账户、模型档位、分辨率、种子都在顶部工具条的下拉面板里，
    左栏留给真正要长时间打字的那一窗，不用为参数挤占高度。 */
function leftModules(): CanvasModuleId[] {
  return ['prompts'];
}
function leftStack(moduleIds: CanvasModuleId[], lw: number, x0: number, top: number, bottom: number, gap: number, seq: { n: number }) {
  const avail = bottom - top - gap * (moduleIds.length - 1);
  // 提示词窗口给最大份额：分段卡片本身还要向下生长。
  const ratios = moduleIds.map(id => id === 'prompts' ? 0.56 : 0.12);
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
    // 左栏只有提示词窗（leftModules），给够双栏并排的宽度（≥600），窄画布仍保底 600。
    const lw = clamp(Math.round(bounds.w * 0.42), 600, 700);
    const rw = clamp(Math.round(bounds.w * 0.20), 240, 300);
    const mx = lw + gap, mw = Math.max(CANVAS_MIN_W, bounds.w - lw - rw - gap * 2 - 8);
    wins = leftStack(leftModules(), lw, 8, 8, bounds.h - 8, gap, seq);
    // 看图与收藏合在同一窗：中间整列都给它，历史仍在右栏。
    wins.push(makeWindow('preview', { x: mx + 8, y: 8, w: mw, h: bounds.h - 16 }, 20, seq));
    wins.push(makeWindow('history', { x: bounds.w - rw - 8, y: 8, w: rw, h: Math.min(bounds.h - 16, 480) }, 21, seq));
  } else if (preset === 'focus') {
    const lw = clamp(Math.round(bounds.w * 0.40), 600, 680);
    const rw = clamp(Math.round(bounds.w * 0.20), 240, 300);
    const mx = lw + gap, mw = Math.max(CANVAS_MIN_W, bounds.w - lw - rw - gap * 2 - 8);
    wins = leftStack(leftModules(), lw, 8, 8, bounds.h - 8, gap, seq);
    wins.push(makeWindow('preview', { x: mx + 8, y: 8, w: mw, h: bounds.h - 16 }, 20, seq));
    wins.push(makeWindow('history', { x: bounds.w - rw - 8, y: 8, w: rw, h: bounds.h - 16 }, 21, seq));
  } else if (preset === 'prompt') {
    // 提示词工作台：左栏给得更宽（双栏能并排），预览与历史均分剩余宽度。
    const lw = clamp(Math.round(bounds.w * 0.44), 600, 720);
    const rest = Math.max(CANVAS_MIN_W, Math.round((bounds.w - 16 - gap * 2 - lw) / 2));
    wins = leftStack(leftModules(), lw, 8, 8, bounds.h - 8, gap, seq);
    wins.push(makeWindow('preview', { x: lw + gap + 8, y: 8, w: rest, h: bounds.h - 16 }, 20, seq));
    wins.push(makeWindow('history', { x: lw + rest + gap * 2 + 8, y: 8, w: rest, h: bounds.h - 16 }, 21, seq));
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
    // 旧布局可能同时存着「收藏图片」和「图片预览」两个窗口；先处理 preview，
    // 两个都并成同一个模块时，保留本来 preview 的窗口框（通常已按图片比例适配过）。
    const rawWindows = [...input.windows].sort((a, b) =>
      (String(a?.module) === 'preview' ? 0 : 1) - (String(b?.module) === 'preview' ? 0 : 1));
    for (const raw of rawWindows) {
      if (!raw || typeof raw !== 'object') continue;
      // 标签条（tabs）是后加的：旧布局只有 module 一项，按单标签窗口读入。旧「输出预览」「收藏图片」
      // 都并入「图片预览」；旧「参考与高级」拆成氛围迁移 / 精准参考后归到氛围迁移；旧「词典」「词库」
      // 窗口不再保留（词库改走坞里的置顶浮窗），按未知模块丢弃。
      const active = moduleOf(raw.module);
      const tabs: CanvasModuleId[] = [];
      const add = (one: any) => {
        const id = moduleOf(one);
        if (id && !tabs.includes(id)) tabs.push(id);
      };
      if (Array.isArray(raw.tabs)) raw.tabs.forEach(add);
      add(raw.module);
      // 一个模块全局只出现一次（不管在哪个窗口、是不是激活标签）：先来的窗口保留，后来的去掉重复标签。
      const kept = tabs.filter(id => !seen.has(id));
      if (!kept.length) continue;
      kept.forEach(id => seen.add(id));
      const module = active && kept.includes(active) ? active : kept[0];
      const rect = clampWorldRect({ x: num(raw.x, 0), y: num(raw.y, 0), w: num(raw.w, 300), h: num(raw.h, 200) }, bounds, module);
      windows.push({
        id: String(raw.id || `w${windows.length + 1}`), module, tabs: kept, ...rect,
        z: num(raw.z, 10 + windows.length), min: Boolean(raw.min), max: Boolean(raw.max),
        fold: Boolean(raw.fold), expandedH: num(raw.expandedH, rect.h), prev: raw.prev || null,
        // 折叠状态只保留标题栏，别被模块最小高度重新撑开。
        ...(raw.fold ? { h: CANVAS_FOLD_H } : {})
      });
    }
  }
  const preset = PRESET_SET.has(String(input.preset)) ? String(input.preset) as CanvasPreset : 'classic';
  return {
    v: 1, preset, windows,
    snap: input.snap !== false, grid: Boolean(input.grid),
    zoom: clamp(num(input.zoom, 1), CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM),
    panX: num(input.panX, 0), panY: num(input.panY, 0)
  };
}

/** 新增一个模块窗口；若已存在则原样返回。origin 是当前视口的世界坐标原点，新窗口会落在可见区域内。 */
export function addModule(layout: CanvasLayout, module: CanvasModuleId, bounds: { w: number; h: number }, origin: { x: number; y: number } = { x: 0, y: 0 }): CanvasLayout {
  if (!ID_SET.has(module) || findWindowByModule(layout, module)) return layout;
  const meta = CANVAS_MODULES.find(m => m.id === module)!;
  const w = Math.min(meta.w, Math.max(CANVAS_MIN_W, Math.round(bounds.w) - 16));
  const h = Math.min(meta.h, Math.max(CANVAS_MIN_H, Math.round(bounds.h) - 16));
  // 在画布上找一个与现有窗口重叠最少的位置，避免新窗口全叠在左上角互相遮挡。
  let spot = { x: origin.x + 8, y: origin.y + 8, overlap: Infinity };
  const maxX = origin.x + Math.max(8, Math.round(bounds.w) - w - 8);
  const maxY = origin.y + Math.max(8, Math.round(bounds.h) - h - 8);
  for (let y = origin.y + 8; y <= maxY; y += 20) {
    for (let x = origin.x + 8; x <= maxX; x += 20) {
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
  const rect = clampWorldRect({ x: spot.x, y: spot.y, w, h }, bounds, module);
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  const id = nextWindowId(layout);
  return { ...layout, windows: [...layout.windows, {
    id, module, tabs: [module], ...rect, z: maxZ + 1, min: false, max: false, fold: false, expandedH: rect.h, prev: null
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

function nextWindowId(layout: CanvasLayout): string {
  return `w${layout.windows.reduce((a, w) => Math.max(a, Number(String(w.id).replace(/^w/, '')) || 0), 0) + 1}`;
}

/** 合并后让目标窗装得下所有标签的最小尺寸；折叠的窗合并后展开，别把新标签藏在折叠条里。 */
function fitTabsWindow(win: CanvasWindow, tabs: CanvasModuleId[], active: CanvasModuleId): CanvasWindow {
  const need = tabs.reduce((a, id) => {
    const m = getModuleMin(id);
    return { w: Math.max(a.w, m.w), h: Math.max(a.h, m.h) };
  }, { w: 0, h: 0 });
  const next: CanvasWindow = {
    ...win, tabs,
    module: tabs.includes(active) ? active : tabs[0],
    w: Math.max(win.w, need.w),
    h: win.fold ? Math.max(win.expandedH || 0, need.h) : Math.max(win.h, need.h)
  };
  if (win.fold) { next.fold = false; next.expandedH = next.h; }
  return next;
}

/** 只切窗口的激活标签，不动层级。 */
export function activateTab(layout: CanvasLayout, windowId: string, module: CanvasModuleId): CanvasLayout {
  const win = layout.windows.find(w => w.id === windowId);
  if (!win || win.module === module || !windowTabs(win).includes(module)) return layout;
  return { ...layout, windows: layout.windows.map(w => w.id === windowId ? { ...w, module } : w) };
}

/** 激活指定模块所在的标签并把这个窗口提到最前（模块坞点击、右键打开、出图叫出看图窗都用它）。 */
export function focusModule(layout: CanvasLayout, module: CanvasModuleId): CanvasLayout {
  const target = findWindowByModule(layout, module);
  if (!target) return layout;
  return bringToFront(activateTab(layout, target.id, module), target.id);
}

/** 把一个标签并进另一个窗口（拖标签到别的窗口上松开）。源窗没有别的标签了就连窗一起移除。 */
export function mergeTab(layout: CanvasLayout, fromId: string, module: CanvasModuleId, toId: string): CanvasLayout {
  if (fromId === toId) return layout;
  const from = layout.windows.find(w => w.id === fromId);
  const to = layout.windows.find(w => w.id === toId);
  if (!from || !to) return layout;
  const fromTabs = windowTabs(from);
  if (!fromTabs.includes(module)) return layout;
  const toTabs = windowTabs(to);
  if (toTabs.includes(module)) return layout;
  const rest = fromTabs.filter(id => id !== module);
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  const windows: CanvasWindow[] = [];
  for (const w of layout.windows) {
    if (w.id === fromId) {
      if (rest.length) windows.push({ ...w, tabs: rest, module: rest.includes(w.module) ? w.module : rest[0] });
      continue;
    }
    if (w.id === toId) windows.push({ ...fitTabsWindow(w, [...toTabs, module], module), z: maxZ + 1 });
    else windows.push(w);
  }
  return { ...layout, windows };
}

/** 把一整个窗口的标签并进另一个窗口（拖标题栏到别的窗口上松开）。 */
export function mergeWindows(layout: CanvasLayout, fromId: string, toId: string): CanvasLayout {
  if (fromId === toId) return layout;
  const from = layout.windows.find(w => w.id === fromId);
  const to = layout.windows.find(w => w.id === toId);
  if (!from || !to) return layout;
  const fromTabs = windowTabs(from);
  const toTabs = windowTabs(to);
  const incoming = fromTabs.filter(id => !toTabs.includes(id));
  if (!incoming.length) return layout;
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  return {
    ...layout,
    windows: layout.windows
      .filter(w => w.id !== fromId)
      .map(w => w.id === toId
        ? { ...fitTabsWindow(w, [...toTabs, ...incoming], from.module), z: maxZ + 1 }
        : w)
  };
}

/** 把多标签窗口里的一个标签拖出来，落成独立的单标签窗口（只剩一个标签时不拆，按整窗拖动处理）。 */
export function detachTab(layout: CanvasLayout, fromId: string, module: CanvasModuleId, rect: CanvasRect, bounds?: { w: number; h: number }): CanvasLayout {
  const from = layout.windows.find(w => w.id === fromId);
  if (!from) return layout;
  const fromTabs = windowTabs(from);
  if (!fromTabs.includes(module)) return layout;
  const rest = fromTabs.filter(id => id !== module);
  if (!rest.length) return layout;
  const maxZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 10);
  const placed = bounds ? clampWorldRect(rect, bounds, module) : clampWorldPos(rect);
  const created: CanvasWindow = {
    id: nextWindowId(layout), module, tabs: [module], ...placed,
    z: maxZ + 1, min: false, max: false, fold: false, expandedH: placed.h, prev: null
  };
  return {
    ...layout,
    windows: [
      ...layout.windows.map(w => w.id === fromId ? { ...w, tabs: rest, module: rest.includes(w.module) ? w.module : rest[0] } : w),
      created
    ]
  };
}

/** 关掉窗口里的一个标签：还有别的标签就只摘掉它（激活相邻标签），最后一个才关整窗。 */
export function closeTab(layout: CanvasLayout, windowId: string, module: CanvasModuleId): CanvasLayout {
  const win = layout.windows.find(w => w.id === windowId);
  if (!win) return layout;
  const tabs = windowTabs(win);
  const at = tabs.indexOf(module);
  if (at < 0) return layout;
  const rest = tabs.filter(id => id !== module);
  if (!rest.length) return removeWindow(layout, windowId);
  const active = win.module === module ? rest[Math.min(at, rest.length - 1)] : win.module;
  return { ...layout, windows: layout.windows.map(w => w.id === windowId ? { ...w, tabs: rest, module: active } : w) };
}

/** 在同一个窗口里调整标签顺序（拖标签在本窗标签条内左右移动）。toIndex 是移动后的最终下标。 */
export function moveTab(layout: CanvasLayout, windowId: string, module: CanvasModuleId, toIndex: number): CanvasLayout {
  const win = layout.windows.find(w => w.id === windowId);
  if (!win) return layout;
  const tabs = windowTabs(win);
  const from = tabs.indexOf(module);
  if (from < 0) return layout;
  const to = Math.max(0, Math.min(tabs.length - 1, Math.round(toIndex)));
  if (to === from) return layout;
  const next = [...tabs];
  next.splice(from, 1);
  next.splice(to, 0, module);
  return { ...layout, windows: layout.windows.map(w => w.id === windowId ? { ...w, tabs: next } : w) };
}
