import { useState } from 'react';
import { Brush, Eraser, Undo2 } from 'lucide-react';
import type { SceneMark, SceneMarkKind } from './scene';

/**
 * 涂抹打码的共享面板：漫画卡片与图片工具共用一份，两边只差「画布多大」。
 *
 * 打码不再是文字图层上的一个勾（那样只能整块盖住一段文字），改成在画面上用画笔扫过：
 * 笔迹存在场景里（`Scene.marks`），预览与导出都走 `paintStrokes`，只盖住扫过的区域。
 */
export const BRUSH_PERCENT_MIN = 1;
export const BRUSH_PERCENT_MAX = 24;
export const BRUSH_DEFAULT_PERCENT = 6;

/** 打码方式：画笔 = 就地马赛克；白横杠 / 黑横杠 = 拖动划出的实心横条（粗细同笔刷）。 */
export const MARK_KINDS: Array<{ key: SceneMarkKind; label: string }> = [
  { key: 'mosaic', label: '画笔' },
  { key: 'bar-white', label: '白横杠' },
  { key: 'bar-black', label: '黑横杠' }
];

/** 笔刷粗细按画布宽度的百分比存：三处工具的 568 / 556 / 原图像素画布共用同一档手感。 */
export function brushWidthOf(canvasWidth: number, percent: number): number {
  const value = Number.isFinite(percent) ? percent : BRUSH_DEFAULT_PERCENT;
  return Math.max(2, canvasWidth * Math.max(BRUSH_PERCENT_MIN, Math.min(BRUSH_PERCENT_MAX, value)) / 100);
}

/** 涂抹打码状态与动作的唯一实现：三处图片工具共用，笔迹全部落在 Scene.marks 里。 */
export function useBrushMarks() {
  const [marks, setMarks] = useState<SceneMark[]>([]);
  const [brush, setBrush] = useState(BRUSH_DEFAULT_PERCENT);
  const [kind, setKind] = useState<SceneMarkKind>('mosaic');
  const [brushing, setBrushing] = useState(false);
  return {
    marks, setMarks, brush, setBrush, kind, setKind, brushing, setBrushing,
    add: (mark: SceneMark) => setMarks(old => [...old, mark]),
    undo: () => setMarks(old => old.slice(0, -1)),
    clear: () => setMarks([]),
    toggle: () => setBrushing(value => !value),
    /** 退出打码（右键画面 / 按钮）：只关状态，已画的笔迹保留。 */
    end: () => setBrushing(false)
  };
}

export function BrushMarksPanel(props: {
  marks: SceneMark[];
  /** 笔刷粗细（画布宽度百分比）。 */
  brush: number;
  /** 当前打码方式：画笔 / 白横杠 / 黑横杠。 */
  kind: SceneMarkKind;
  /** 当前画布宽度：只用来把百分比换算成 px 显示。 */
  canvasWidth: number;
  painting: boolean;
  disabled?: boolean;
  onBrush: (percent: number) => void;
  onKind: (kind: SceneMarkKind) => void;
  onToggle: () => void;
  onUndo: () => void;
  onClear: () => void;
}) {
  const { marks, brush, kind, canvasWidth, painting, disabled, onBrush, onKind, onToggle, onUndo, onClear } = props;
  const bar = kind !== 'mosaic';
  return <section className="comic-fields">
    <div className="comic-section-title">
      <h2>涂抹打码</h2>
      <button type="button" className={`ghost small${painting ? ' is-on' : ''}`} aria-pressed={painting}
        disabled={disabled} onClick={onToggle}>
        <Brush size={14}/> {painting ? '结束涂抹' : '开始涂抹'}
      </button>
    </div>
    <div className="comic-mark-kinds" role="group" aria-label="打码方式">
      {MARK_KINDS.map(item => <button key={item.key} type="button" aria-pressed={kind === item.key}
        className={`ghost small${kind === item.key ? ' is-on' : ''}`}
        onClick={() => onKind(item.key)}>{item.label}</button>)}
    </div>
    <label>{bar ? '横杠粗细' : '笔刷粗细'} {Math.round(brushWidthOf(canvasWidth, brush))} px
      <input type="range" min={BRUSH_PERCENT_MIN} max={BRUSH_PERCENT_MAX} step="0.5" value={brush}
        onChange={event => onBrush(Number(event.target.value))}/>
    </label>
    <div className="comic-inline">
      <button type="button" className="ghost small" disabled={!marks.length} onClick={onUndo}><Undo2 size={13}/> 撤销一笔</button>
      <button type="button" className="ghost small" disabled={!marks.length} onClick={onClear}><Eraser size={13}/> 清除涂抹</button>
      <small className="comic-brush-count">{marks.length ? `${marks.length} 笔` : '还没有涂抹'}</small>
    </div>
    <p className="comic-hint">{painting
      ? bar
        ? `在左侧画面上按住左右拖动，划出一条${kind === 'bar-white' ? '白色' : '黑色'}横杠（粗细由上方滑杆决定）；右键画面可直接退出打码。`
        : '在左侧画面上按住拖动即可涂改：笔迹扫过的画面变成马赛克，扫不到的地方不动；右键画面可直接退出打码。'
      : bar
        ? `开始涂抹后在画面上左右拖动划${kind === 'bar-white' ? '白' : '黑'}横杠，盖住不想露出的内容；每一笔都能撤销，预览与导出同一套。`
        : '开始涂抹后可直接在画面上涂改（文字上也盖得住）；每一笔都能撤销，预览与导出同一套。'}</p>
  </section>;
}
