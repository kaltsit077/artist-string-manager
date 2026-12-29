import { useState } from 'react';
import {
  ArrowDown, ArrowUp, ArrowUpToLine, ChevronDown, ChevronUp, Crop, Eye, EyeOff,
  Link as LinkIcon, Plus, RotateCcw, Trash2, Unlink, X
} from 'lucide-react';
import { useRowDrag } from '../ui/useRowDrag';
import { NumberInput } from '../ui/NumberInput';
import { isCropped } from './usePictureEditor';
import type { PictureTransform } from './picture-transform';

export type StripPicture = {
  uid: string;
  src: string;
  transform?: PictureTransform;
  offsetX?: number;
  hidden?: boolean;
  crop?: unknown;
};

const STRIP_FOLD_KEY = 'image-tool-strip-collapsed';
const RATIO_LOCK_KEY = 'image-tool-strip-ratio-lock';
/** 折叠偏好读本机存储：损坏或不可用时按展开处理。 */
function loadStripCollapsed() {
  try { return localStorage.getItem(STRIP_FOLD_KEY) === '1'; } catch { return false; }
}
function loadRatioLocked() {
  try { return localStorage.getItem(RATIO_LOCK_KEY) === '1'; } catch { return false; }
}

/**
 * 画布下方的横向图层条：原左栏「已选图片」的紧凑变体。
 * 逻辑（拖动排序、裁剪、上下移、删除、变换数值、拼接偏移）与左栏旧版完全共用同一份回调，
 * 只按横向排布重排控件，不额外占左右栏空间。
 *
 * 头行右侧是该选中层的操作组：上移 / 下移 / 置顶 / 裁剪 / 显示隐藏（仅图片工具）/ 删除；
 * 自由布局（图片工具）的参数行是 X / Y / W / H / 旋转 + 宽高比锁 + 重置位置。
 */
export function PictureStrip({ pictures, selected, onSelect, onCrop, onMove, onTop, onRemove, onReorder,
  onTransform, onOffset, onToggleHidden, onResetTransform, onAddOverlay,
  showTransform = false, showOffset = false, onTopEdge }: {
  pictures: StripPicture[];
  selected: number;
  onSelect: (index: number) => void;
  onCrop: (index: number) => void;
  /** 按列表位置移动：delta = 目标相对当前的下标偏移（图片工具上移 +1，漫画卡拼接上移 -1）。 */
  onMove: (index: number, delta: -1 | 1) => void;
  /** 置顶：图片工具移到最上层（列表末尾），漫画卡移到第 1 张（列表开头）。 */
  onTop?: (index: number) => void;
  onRemove: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onTransform?: (index: number, transform: PictureTransform) => void;
  onOffset?: (index: number, value: number) => void;
  /** 图片工具图层的显示 / 隐藏切换（隐藏层不画、不导出，界面仍保留）。 */
  onToggleHidden?: (index: number) => void;
  /** 重置该层位置、大小与旋转（图片工具）。 */
  onResetTransform?: (index: number) => void;
  /** 「+ 叠加」：导入图片并追加为叠加层（图片工具）。 */
  onAddOverlay?: () => void;
  showTransform?: boolean;
  showOffset?: boolean;
  /** 漫画卡拼接：置顶是移到列表开头（第 1 张）。 */
  onTopEdge?: 'first' | 'last';
}) {
  const drag = useRowDrag<HTMLDivElement>(onReorder, undefined, { threshold: 4, axis: 'x' });
  const current = pictures[selected];
  const last = pictures.length - 1;
  // 图层条折叠：只影响本机视图偏好，存 localStorage 跨会话保留；不因换图/切模板自动弹开。
  const [collapsed, setCollapsed] = useState(loadStripCollapsed);
  const [ratioLocked, setRatioLocked] = useState(loadRatioLocked);
  const toggleCollapsed = () => setCollapsed(prev => {
    const next = !prev;
    try { localStorage.setItem(STRIP_FOLD_KEY, next ? '1' : '0'); } catch { /* 存不下不影响折叠 */ }
    return next;
  });
  const toggleRatio = () => setRatioLocked(prev => {
    const next = !prev;
    try { localStorage.setItem(RATIO_LOCK_KEY, next ? '1' : '0'); } catch { /* 存不下不影响本次锁定 */ }
    return next;
  });

  // 图片工具的上移 = 盖到更上一层（列表中往右，数组下标 +1）；拼接的上移 = 顺序前移（下标 -1）。
  const upDelta: -1 | 1 = showTransform ? 1 : -1;
  const downDelta: -1 | 1 = upDelta === 1 ? -1 : 1;
  const canUp = showTransform ? selected < last : selected > 0;
  const canDown = showTransform ? selected > 0 : selected < last;
  const canTop = onTopEdge === 'first' ? selected > 0 : selected < last;

  const patchTransform = (patch: Partial<PictureTransform>) => {
    if (!current?.transform) return;
    onTransform?.(selected, { ...current.transform, ...patch });
  };
  /** 改 W / H：宽高比锁开启时按当前比例联动另一边（中心点不变）。 */
  const patchSize = (key: 'w' | 'h', value: number) => {
    const transform = current?.transform;
    if (!transform) return;
    const next: Partial<PictureTransform> = { [key]: value };
    if (ratioLocked && value > 0) {
      if (key === 'w' && transform.w > 0) next.h = Math.round(transform.h * value / transform.w * 10) / 10;
      if (key === 'h' && transform.h > 0) next.w = Math.round(transform.w * value / transform.h * 10) / 10;
    }
    onTransform?.(selected, { ...transform, ...next });
  };

  return <div className={`picture-strip${collapsed ? ' is-collapsed' : ''}`}>
    <div className={`picture-strip-head${collapsed ? ' is-folded' : ''}`}
      onClick={collapsed ? toggleCollapsed : undefined}>
      <div className="picture-strip-head-main">
        <span>已选图片</span>
        <small className="picture-strip-tag">{pictures.length} 层 · 拖拽调整顺序</small>
      </div>
      <div className="picture-strip-head-actions">
        {!collapsed && <>
          <div className="picture-strip-tools" role="group" aria-label="选中图层操作">
            <button type="button" className="ghost small" disabled={!canUp}
              title={showTransform ? '上移一层（盖到更上面）' : '前移一位（排在前面）'}
              onClick={() => onMove(selected, upDelta)}><ArrowUp size={13}/> 上移</button>
            <button type="button" className="ghost small" disabled={!canDown}
              title={showTransform ? '下移一层（压到下面）' : '后移一位（排在后面）'}
              onClick={() => onMove(selected, downDelta)}><ArrowDown size={13}/> 下移</button>
            {onTop && <button type="button" className="ghost small" disabled={!canTop}
              title={onTopEdge === 'first' ? '移到第 1 张' : '移到最上层'}
              onClick={() => onTop(selected)}><ArrowUpToLine size={13}/> 置顶</button>}
            <button type="button" className="ghost small picture-strip-tool-icon"
              aria-label="裁剪选中图层" title="裁剪这一层" onClick={() => onCrop(selected)}><Crop size={13}/></button>
            {onToggleHidden && <button type="button"
              className={`ghost small picture-strip-tool-toggle${current?.hidden ? ' is-on' : ''}`}
              aria-pressed={!!current?.hidden}
              title={current?.hidden ? '这一层已隐藏：点此显示（隐藏层不导出）' : '隐藏这一层（画布与导出都不显示，位置保留）'}
              onClick={() => onToggleHidden(selected)}>
              {current?.hidden ? <EyeOff size={13}/> : <Eye size={13}/>} 显示/隐藏
            </button>}
            <button type="button" className="ghost small" title="删除选中图层"
              onClick={() => onRemove(selected)}><Trash2 size={13}/> 删除</button>
          </div>
        </>}
        <button type="button" className="ghost small picture-strip-fold"
          aria-expanded={!collapsed}
          aria-label={collapsed ? '展开已选图片' : '折叠已选图片'}
          title={collapsed ? '展开图层条' : '折叠图层条（给画布多留出高度）'}
          onClick={event => { event.stopPropagation(); toggleCollapsed(); }}>
          {collapsed ? <ChevronUp size={13}/> : <ChevronDown size={13}/>}
          {collapsed ? '展开' : '收起'}
        </button>
      </div>
    </div>
    {!collapsed && <>
      <div className="picture-strip-list" ref={drag.listRef}>
        {pictures.map((picture, i) => {
          const isSelected = selected === i;
          return <div className={`picture-strip-item${isSelected ? ' is-selected' : ''}${picture.hidden ? ' is-hidden' : ''}`}
            {...drag.rowProps(i)} key={picture.uid}>
            <button type="button" className="picture-strip-thumb" title={`选中第 ${i + 1} 层`} onClick={() => onSelect(i)}>
              <img src={picture.src} alt={`第 ${i + 1} 层`} draggable={false} />
              <span className="picture-strip-layer">L{i + 1}</span>
              {picture.hidden && <span className="picture-strip-off" title="已隐藏"><EyeOff size={14}/></span>}
              {isCropped(picture as any) && <span className="picture-strip-crop" title="已裁剪">裁</span>}
            </button>
            <button type="button" className="picture-strip-remove" aria-label={`移除第 ${i + 1} 层`}
              title="移除这一层" onClick={() => onRemove(i)}><X size={12}/></button>
          </div>;
        })}
        {onAddOverlay && <button type="button" className="picture-strip-add" title="导入图片并叠加为新图层"
          onClick={onAddOverlay}><Plus size={16}/><span>叠加</span></button>}
      </div>
      {showTransform && current?.transform && <div className="picture-strip-params">
        <div className="picture-strip-transform">
          {(['x', 'y'] as const).map(key => <label className="picture-strip-field" key={key}><span>{key.toUpperCase()}</span>
            <NumberInput step="0.1" value={Math.round(current.transform![key] * 10) / 10}
              onChange={value => patchTransform({ [key]: value })}/></label>)}
          <label className="picture-strip-field"><span>W</span>
            <NumberInput step="0.1" min={0.5} value={Math.round(current.transform.w * 10) / 10}
              onChange={value => patchSize('w', value)}/></label>
          <button type="button" className={`picture-strip-ratio${ratioLocked ? ' is-on' : ''}`}
            aria-pressed={ratioLocked} title={ratioLocked ? '解锁宽高比' : '锁定宽高比（改宽 / 高时另一边跟着变）'}
            onClick={toggleRatio}>{ratioLocked ? <LinkIcon size={13}/> : <Unlink size={13}/>}</button>
          <label className="picture-strip-field"><span>H</span>
            <NumberInput step="0.1" min={0.5} value={Math.round(current.transform.h * 10) / 10}
              onChange={value => patchSize('h', value)}/></label>
          <label className="picture-strip-field"><span>旋转</span>
            <NumberInput step="1" value={Math.round(current.transform.rotate * 10) / 10}
              onChange={value => patchTransform({ rotate: value })}/><i>°</i></label>
        </div>
        {onResetTransform && <button type="button" className="ghost small picture-strip-reset"
          title="重置这一层的位置、大小与旋转" onClick={() => onResetTransform(selected)}>
          <RotateCcw size={13}/> 重置位置</button>}
      </div>}
      {showOffset && current && <div className="picture-strip-params">
        <label className="picture-strip-offset">第 {selected + 1} 张左右 {Math.round(current.offsetX ?? 50)}%
          <input type="range" min="0" max="100" step="1" value={current.offsetX ?? 50}
            onChange={e => onOffset?.(selected, Number(e.target.value))} />
        </label>
      </div>}
    </>}
  </div>;
}
