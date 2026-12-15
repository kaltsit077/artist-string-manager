import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import {
  SCALE_DEFAULT, SCALE_MAX, SCALE_MIN, SCALE_SLIDER_STEP, SCALE_STEP, clampPosition, clampScale, formatScale, nudgeScale
} from '../../lib/image-edit';

/**
 * 画面变换的共享控件（缩放 / 水平位置 / 垂直位置）。
 * 三处图片工具都用这组控件与同一套纯函数边界：逻辑共用、版式仍由宿主按自己的栏宽摆放。
 */

/** 自由缩放滑杆：0.2×–8× 连续取值（滑杆步长 0.01），不再锁 1~2.5 / 0.1 档。 */
export function ScaleSlider({ value, onChange, disabled }: {
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  return <label>缩放 {formatScale(value)}
    <input type="range" min={SCALE_MIN} max={SCALE_MAX} step={SCALE_SLIDER_STEP} value={clampScale(value)}
      disabled={disabled} aria-label="画面缩放倍率"
      onChange={event => onChange(clampScale(Number(event.target.value)))}/>
  </label>;
}

/** 水平 / 垂直位置滑杆：0~100（50 = 居中），连续 0.1 步进。 */
export function PositionSliders({ x, y, onChangeX, onChangeY, disabled }: {
  x: number;
  y: number;
  onChangeX: (value: number) => void;
  onChangeY: (value: number) => void;
  disabled?: boolean;
}) {
  return <>
    <label>水平位置<input type="range" min="0" max="100" step="0.1" value={x} disabled={disabled}
      onChange={event => onChangeX(clampPosition(Number(event.target.value)))}/></label>
    <label>垂直位置<input type="range" min="0" max="100" step="0.1" value={y} disabled={disabled}
      onChange={event => onChangeY(clampPosition(Number(event.target.value)))}/></label>
  </>;
}

/** 工具条里的紧凑缩放组：− 倍率 + 重置；按钮轻推 0.1，滑杆 / 滚轮 / 拖动继续连续调。 */
export function ScaleStepper({ value, onChange, onReset, disabled, resetLabel = '重置' }: {
  value: number;
  onChange: (next: number) => void;
  onReset?: () => void;
  disabled?: boolean;
  resetLabel?: string;
}) {
  const current = clampScale(value);
  return <div className="comic-image-tools picture-scale-tools" role="group" aria-label="画面缩放">
    <button type="button" className="ghost small" aria-label="缩小画面" title="缩小画面（0.1×）"
      disabled={disabled || current <= SCALE_MIN} onClick={() => onChange(nudgeScale(current, -SCALE_STEP))}><ZoomOut size={15}/></button>
    <span title="画面缩放倍率（不影响画布视图缩放）">{formatScale(current)}</span>
    <button type="button" className="ghost small" aria-label="放大画面" title="放大画面（0.1×）"
      disabled={disabled || current >= SCALE_MAX} onClick={() => onChange(nudgeScale(current, SCALE_STEP))}><ZoomIn size={15}/></button>
    {onReset && <button type="button" className="ghost small" aria-label="重置图片位置和缩放" title={`重置图片位置和缩放（${formatScale(SCALE_DEFAULT)}、居中）`}
      disabled={disabled} onClick={onReset}><RotateCcw size={14}/> {resetLabel}</button>}
  </div>;
}
