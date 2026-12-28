import { ArrowDown, ArrowUp, Crop, Trash2 } from 'lucide-react';
import { RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { NumberInput } from '../ui/NumberInput';
import { isCropped } from './usePictureEditor';
import type { PictureTransform } from './picture-transform';

export type StripPicture = {
  uid: string;
  src: string;
  transform?: PictureTransform;
  offsetX?: number;
  crop?: unknown;
};

/**
 * 画布下方的横向图层条：原左栏「已选图片」的紧凑变体。
 * 逻辑（拖动排序、裁剪、上下移、删除、变换数值、拼接偏移）与左栏旧版完全共用同一份回调，
 * 只按横向排布重排控件，不额外占左右栏空间。
 */
export function PictureStrip({ pictures, selected, onSelect, onCrop, onMove, onRemove, onReorder,
  onTransform, onOffset, showTransform = false, showOffset = false }: {
  pictures: StripPicture[];
  selected: number;
  onSelect: (index: number) => void;
  onCrop: (index: number) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onTransform?: (index: number, transform: PictureTransform) => void;
  onOffset?: (index: number, value: number) => void;
  showTransform?: boolean;
  showOffset?: boolean;
}) {
  const drag = useRowDrag<HTMLDivElement>(onReorder, undefined, { threshold: 4, axis: 'x' });
  const current = pictures[selected];
  const showParams = Boolean(current && ((showTransform && current.transform) || showOffset));

  return <div className="picture-strip">
    <div className="picture-strip-head">
      <span>已选图片</span>
      <small>{pictures.length} 张 · 点选图层，拖动调整顺序</small>
    </div>
    <div className="picture-strip-list" ref={drag.listRef}>
      {pictures.map((picture, i) => {
        const isSelected = selected === i;
        return <div className={`picture-strip-item${isSelected ? ' is-selected' : ''}`}
          {...drag.rowProps(i)} key={picture.uid}>
          <button type="button" className="picture-strip-thumb" title={`选中第 ${i + 1} 层`} onClick={() => onSelect(i)}>
            <img src={picture.src} alt={`第 ${i + 1} 层`} draggable={false} />
            {isCropped(picture as any) && <span className="picture-strip-crop" title="已裁剪">裁</span>}
          </button>
          <div className="picture-strip-meta">
            <span>{showTransform ? `第 ${i + 1} 层` : `第 ${i + 1} 张`}</span>
            <div className="picture-strip-actions">
              <RowDragHandle drag={drag} index={i} label={`拖动第 ${i + 1} 层调整顺序`} />
              <button type="button" className="ghost small" aria-label={`裁剪第 ${i + 1} 层`} title="裁剪这一层"
                onClick={() => onCrop(i)}><Crop size={13}/></button>
              <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 层`} title="上移" disabled={i === 0}
                onClick={() => onMove(i, -1)}><ArrowUp size={13}/></button>
              <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 层`} title="下移" disabled={i === pictures.length - 1}
                onClick={() => onMove(i, 1)}><ArrowDown size={13}/></button>
              <button type="button" className="ghost small" aria-label={`移除第 ${i + 1} 层`} title="移除"
                onClick={() => onRemove(i)}><Trash2 size={13}/></button>
            </div>
          </div>
        </div>;
      })}
    </div>
    {showParams && current && <div className="picture-strip-params">
      {showTransform && current.transform && (
        <div className="picture-strip-transform">
          {([['x', '中心 X'], ['y', '中心 Y'], ['w', '宽度'], ['h', '高度'], ['rotate', '旋转 °']] as const).map(([key, label]) =>
            <label key={key}>{label}<NumberInput step="0.1" min={key === 'w' || key === 'h' ? 0.5 : undefined}
              value={Math.round(current.transform![key] * 10) / 10}
              onChange={value => onTransform?.(selected, { ...current.transform!, [key]: value })}/></label>)}
        </div>
      )}
      {showOffset && <label className="picture-strip-offset">第 {selected + 1} 张左右 {Math.round(current.offsetX ?? 50)}%
        <input type="range" min="0" max="100" step="1" value={current.offsetX ?? 50}
          onChange={e => onOffset?.(selected, Number(e.target.value))} />
      </label>}
    </div>}
  </div>;
}
