import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { textLayerStyle, type ComicTextLayer } from './render';
import { BUBBLE_STYLES } from './scene';
import { FreeTextarea } from '../ui/FreeTextarea';

/**
 * 图上文字图层的共享编辑件。
 * 图片工具与漫画卡片用的是同一份 `ComicTextLayer`，所以面板字段、拖动手感、打码选项只在这里写一次；
 * 两边唯一的差别是「百分比相对谁」——由宿主通过 positionOf / onMove 换算，组件本身不认坐标系。
 */

export type TextLayerPoint = { left: number; top: number };

export function TextLayerPanel(props: {
  layers: ComicTextLayer[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPatch: (id: string, patch: Partial<ComicTextLayer>) => void;
  onRemove: (id: string) => void;
  /** 复制这个图层为新的一份（新 id，可独立编辑）；不传则不显示按钮。 */
  onDuplicate?: (id: string) => void;
  onAdd?: () => void;
  title?: string;
  addLabel?: string;
  addDisabled?: boolean;
  fontSizeMax?: number;
  outlineMax?: number;
  emptyHint?: string;
  /** 选项行尾的补充说明（漫画卡片用来提示可在预览里拖动）。 */
  optionsHint?: string;
  /** 额外标记：例如图片工具里锚点落在裁剪框外的图层。 */
  outside?: (layer: ComicTextLayer) => boolean;
}) {
  const {
    layers, selectedId, onSelect, onPatch, onRemove, onDuplicate, onAdd,
    title = '文字图层', addLabel = '添加文字', addDisabled, fontSizeMax = 600, outlineMax = 16,
    emptyHint, optionsHint, outside
  } = props;

  return <section className="comic-fields">
    <div className="comic-section-title">
      <h2>{title}</h2>
      {onAdd && <button type="button" className="ghost small" disabled={addDisabled} onClick={onAdd}><Plus size={14}/> {addLabel}</button>}
    </div>
    {!layers.length && emptyHint && <p className="comic-hint">{emptyHint}</p>}
    {layers.map((layer, index) => <div className={`comic-text-edit${selectedId === layer.id ? ' is-selected' : ''}`} key={layer.id}
      onFocusCapture={() => onSelect(layer.id)}>
      <div className="comic-section-title">
        <b>文字 {index + 1}{outside?.(layer) && <small className="image-layer-outside">框外</small>}</b>
        <span className="comic-text-actions">
          {onDuplicate && <button type="button" className="ghost small" aria-label="复制文字图层" title="复制这个文字图层" onClick={() => onDuplicate(layer.id)}><Copy size={14}/></button>}
          <button type="button" className="ghost small" aria-label="删除文字图层" onClick={() => onRemove(layer.id)}><Trash2 size={14}/></button>
        </span>
      </div>
      <FreeTextarea className="comic-text-input" rows={4} value={layer.text} aria-label="图片文字"
        storageKey={`comic-text-layer-${layer.id}`} minHeight={80}
        onFocus={() => onSelect(layer.id)} onChange={value => onPatch(layer.id, { text: value })}/>
      <div className="comic-inline">
        <label>字号<input type="number" min="12" max={fontSizeMax} value={layer.fontSize}
          onChange={event => onPatch(layer.id, { fontSize: Number(event.target.value) })}/></label>
        <label>文字色<input type="color" value={layer.color}
          onChange={event => onPatch(layer.id, { color: event.target.value })}/></label>
        <label>描边色<input type="color" value={layer.outline}
          onChange={event => onPatch(layer.id, { outline: event.target.value })}/></label>
      </div>
      <label>描边粗细 {layer.outlineWidth}
        <input type="range" min="0" max={outlineMax} value={layer.outlineWidth}
          onChange={event => onPatch(layer.id, { outlineWidth: Number(event.target.value) })}/></label>
      <label className="comic-bubble-field">气泡<select value={layer.bubble ?? 'none'}
        onChange={event => onPatch(layer.id, { bubble: event.target.value as ComicTextLayer['bubble'] })}>
        {BUBBLE_STYLES.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <div className="comic-text-options">
        <label><input type="checkbox" checked={layer.bold} onChange={event => onPatch(layer.id, { bold: event.target.checked })}/> 粗体</label>
        <label><input type="checkbox" checked={layer.vertical} onChange={event => onPatch(layer.id, { vertical: event.target.checked })}/> 竖排</label>
        {optionsHint && <small>{optionsHint}</small>}
      </div>
    </div>)}
  </section>;
}

/** 画布上的图层：负责选中与拖动，坐标由宿主换算；interactive=false 时只作参考、不抢指针。 */
export function TextLayerOverlay(props: {
  layers: ComicTextLayer[];
  positionOf: (layer: ComicTextLayer) => TextLayerPoint;
  scale: number;
  selectedId?: string | null;
  interactive?: boolean;
  onSelect?: (id: string) => void;
  /** 指针在舞台内的相对位置（0~1）；宿主自己换算成各自的坐标。 */
  onMove?: (id: string, relX: number, relY: number) => void;
}) {
  const { layers, positionOf, scale, selectedId, interactive = true, onSelect, onMove } = props;
  const drag = useRef<{ id: string; rect: DOMRect } | null>(null);

  return <>{layers.map(layer => {
    const at = positionOf(layer);
    return <div key={layer.id}
      className={`comic-text-layer${selectedId === layer.id ? ' is-selected' : ''}${interactive ? '' : ' is-locked'}`}
      style={{ left: `${at.left}%`, top: `${at.top}%`, ...textLayerStyle(layer, scale) }}
      onPointerDown={interactive ? (event: ReactPointerEvent<HTMLDivElement>) => {
        event.stopPropagation();
        onSelect?.(layer.id);
        // 父节点就是舞台：以它的实测矩形为准，页面缩放、窗口变化都不会算歪。
        drag.current = { id: layer.id, rect: event.currentTarget.parentElement!.getBoundingClientRect() };
        event.currentTarget.setPointerCapture(event.pointerId);
      } : undefined}
      onPointerMove={interactive ? (event: ReactPointerEvent<HTMLDivElement>) => {
        const current = drag.current;
        if (!current || current.id !== layer.id) return;
        const { rect } = current;
        const relX = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
        const relY = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
        onMove?.(layer.id, relX, relY);
      } : undefined}
      onPointerUp={interactive ? () => { drag.current = null; } : undefined}
      onPointerCancel={interactive ? () => { drag.current = null; } : undefined}>
      {layer.text}
    </div>;
  })}</>;
}
