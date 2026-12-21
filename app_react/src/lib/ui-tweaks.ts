// 界面微调：把字号 / 间距 / 控件高 / 顶栏 / 圆角这些设计令牌做成可保存的滑杆。
// 只写 localStorage（与主题同一套做法），只在本机生效，不进 settings.json，不触碰生图数据。
// 改的是 :root 上同名 CSS 变量，组件与样式不需要认识这里；值等于默认值时清掉内联变量，回到 tokens.css。

export type UiTweakKey =
  | 'fs-xs' | 'fs-sm' | 'fs-base' | 'fs-lg'
  | 'gap-3' | 'gap-4' | 'gap-5'
  | 'h-sm' | 'h-md'
  | 'topbar-h'
  | 'r-sm' | 'r-lg';

export type UiTweakDef = {
  key: UiTweakKey;
  cssVar: string;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  def: number;
  unit: string;
};

export type UiTweaks = Partial<Record<UiTweakKey, number>>;

/** 清单顺序就是设置面板里的展示顺序；默认值必须与 tokens.css 保持一致。 */
export const UI_TWEAKS: UiTweakDef[] = [
  { key: 'fs-base', cssVar: '--fs-base', label: '正文字号', hint: '正文、按钮文字', min: 13, max: 17, step: 0.5, def: 14.5, unit: 'px' },
  { key: 'fs-sm', cssVar: '--fs-sm', label: '次要字号', hint: '说明、表格、标签', min: 11, max: 14, step: 0.5, def: 12.5, unit: 'px' },
  { key: 'fs-xs', cssVar: '--fs-xs', label: '细字字号', hint: '角标、卡片脚注', min: 10.5, max: 13, step: 0.5, def: 11.5, unit: 'px' },
  { key: 'fs-lg', cssVar: '--fs-lg', label: '标题字号', hint: '页标题、弹窗标题', min: 14, max: 19, step: 0.5, def: 16, unit: 'px' },
  { key: 'gap-3', cssVar: '--gap-3', label: '小间距', hint: '卡片内部、标签之间', min: 4, max: 12, step: 1, def: 8, unit: 'px' },
  { key: 'gap-4', cssVar: '--gap-4', label: '中间距', hint: '区块内部间隔', min: 8, max: 18, step: 1, def: 12, unit: 'px' },
  { key: 'gap-5', cssVar: '--gap-5', label: '大间距', hint: '区块之间、页边留白', min: 10, max: 24, step: 1, def: 16, unit: 'px' },
  { key: 'h-sm', cssVar: '--h-sm', label: '工具条控件高', hint: '工具条按钮、下拉', min: 26, max: 34, step: 1, def: 30, unit: 'px' },
  { key: 'h-md', cssVar: '--h-md', label: '主控件高度', hint: '主按钮、输入框', min: 30, max: 40, step: 1, def: 36, unit: 'px' },
  { key: 'topbar-h', cssVar: '--topbar-h', label: '顶栏高度', hint: '顶部导航条', min: 48, max: 72, step: 1, def: 60, unit: 'px' },
  { key: 'r-sm', cssVar: '--r-sm', label: '控件圆角', hint: '按钮、输入框', min: 2, max: 10, step: 1, def: 6, unit: 'px' },
  { key: 'r-lg', cssVar: '--r-lg', label: '面板圆角', hint: '卡片、窗口、浮层', min: 4, max: 14, step: 1, def: 10, unit: 'px' }
];

const KEY = 'artist-ui-tweaks';
const DEF_BY_KEY = new Map(UI_TWEAKS.map(item => [item.key, item]));

function clampTweak(def: UiTweakDef, raw: unknown): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const clamped = Math.max(def.min, Math.min(def.max, n));
  // 对齐步长，避免滑杆外写进来的小数让显示与值不一致。
  const stepped = Math.round((clamped - def.min) / def.step) * def.step + def.min;
  return Math.round(stepped * 100) / 100;
}

/** 读回时逐项校验范围，坏值丢弃，缺省键不补。 */
export function normalizeUiTweaks(input: unknown): UiTweaks {
  if (!input || typeof input !== 'object') return {};
  const out: UiTweaks = {};
  for (const def of UI_TWEAKS) {
    const value = clampTweak(def, (input as Record<string, unknown>)[def.key]);
    if (value != null && value !== def.def) out[def.key] = value;
  }
  return out;
}

export function getUiTweaks(): UiTweaks {
  try {
    return normalizeUiTweaks(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch { return {}; }
}

export function applyUiTweaks(tweaks: UiTweaks): void {
  const root = document.documentElement;
  for (const def of UI_TWEAKS) {
    const value = tweaks[def.key];
    if (value == null || value === def.def) root.style.removeProperty(def.cssVar);
    else root.style.setProperty(def.cssVar, `${value}${def.unit}`);
  }
}

/** 改一项（落盘并立即生效），传 undefined 还原该项；返回落盘后的完整快照。 */
export function setUiTweak(key: UiTweakKey, value: number | undefined): UiTweaks {
  const next = { ...getUiTweaks() };
  const def = DEF_BY_KEY.get(key);
  const value2 = def ? clampTweak(def, value) : undefined;
  if (value2 == null || (def && value2 === def.def)) delete next[key];
  else next[key] = value2;
  const final = normalizeUiTweaks(next);
  try { localStorage.setItem(KEY, JSON.stringify(final)); } catch { /* 隐私模式下忽略 */ }
  applyUiTweaks(final);
  return final;
}

export function resetUiTweaks(): UiTweaks {
  try { localStorage.removeItem(KEY); } catch { /* 忽略 */ }
  applyUiTweaks({});
  return {};
}

/** 另一个窗口（词库小窗）改了偏好时同步刷新生效；返回解绑函数。 */
export function watchUiTweaks(): () => void {
  if (typeof window === 'undefined') return () => {};
  const onChange = (event: StorageEvent) => {
    if (!event.key || event.key === KEY) applyUiTweaks(getUiTweaks());
  };
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}
