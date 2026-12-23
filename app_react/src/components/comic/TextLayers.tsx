import { useCallback, useState } from 'react';
import { useArtFonts } from '../../lib/art-font-store';
import { Copy, Plus, Trash2 } from 'lucide-react';
import type { ComicTextLayer } from './render';
import { BUBBLE_STYLES, duplicateTextLayer, newTextLayer } from './scene';
import { FreeTextarea } from '../ui/FreeTextarea';
import { NumberInput } from '../ui/NumberInput';

/**
 * 图上文字图层的共享编辑件（三处图片工具共用同一份）：
 * 漫画动态卡片、图片工具、文字卡片都用 `useTextLayers` + `TextLayerPanel`，
 * 字段、上限、拖动 / 缩放 / 旋转、原位编辑与打码都走同一条 `paintScene` 链路。
 */

/** 文字图层状态与动作的唯一实现：新增、复制、改写、删除、选中、原位编辑。 */
export function useTextLayers() {
  const [layers, setLayers] = useState<ComicTextLayer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    // 选到别的图层 / 点空白：收起原位编辑框，避免两个输入框同时改不同图层。
    setEditingId(current => (current && current !== id ? null : current));
  }, []);
  const patch = useCallback((id: string, next: Partial<ComicTextLayer>) => {
    setLayers(old => old.map(layer => layer.id === id ? { ...layer, ...next } : layer));
  }, []);
  const add = useCallback((canvasWidth: number) => {
    const layer = newTextLayer(canvasWidth);
    setLayers(old => [...old, layer]);
    setSelectedId(layer.id);
    setEditingId(null);
    return layer;
  }, []);
  const duplicate = useCallback((id: string) => {
    setLayers(old => {
      const source = old.find(layer => layer.id === id);
      if (!source) return old;
      const copy = duplicateTextLayer(source);
      setSelectedId(copy.id);
      setEditingId(null);
      return [...old, copy];
    });
  }, []);
  const remove = useCallback((id: string) => {
    setLayers(old => old.filter(layer => layer.id !== id));
    setSelectedId(current => (current === id ? null : current));
    setEditingId(current => (current === id ? null : current));
  }, []);
  return {
    layers, setLayers, selectedId, setSelectedId, select,
    editingId, setEditingId, patch, add, duplicate, remove
  };
}

export function TextLayerPanel(props: {
  layers: ComicTextLayer[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onPatch: (id: string, patch: Partial<ComicTextLayer>) => void;
  onRemove: (id: string) => void;
  /** 复制这个图层为新的一份（新 id，可独立编辑）；不传则不显示按钮。 */
  onDuplicate?: (id: string) => void;
  onAdd?: () => void;
  title?: string;
  addLabel?: string;
  addDisabled?: boolean;
  emptyHint?: string;
  /** 选项行尾的补充说明（提示可直接在画面上拖动 / 缩放 / 旋转）。 */
  optionsHint?: string;
}) {
  const {
    layers, selectedId, onSelect, onPatch, onRemove, onDuplicate, onAdd,
    title = '文字图层', addLabel = '添加文字', addDisabled, emptyHint, optionsHint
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
        <b>文字 {index + 1}</b>
        <span className="comic-text-actions">
          {onDuplicate && <button type="button" className="ghost small" aria-label="复制文字图层" title="复制这个文字图层" onClick={() => onDuplicate(layer.id)}><Copy size={14}/></button>}
          <button type="button" className="ghost small" aria-label="删除文字图层" onClick={() => onRemove(layer.id)}><Trash2 size={14}/></button>
        </span>
      </div>
      <FreeTextarea className="comic-text-input" rows={4} value={layer.text} aria-label="图片文字"
        storageKey={`comic-text-layer-${layer.id}`} minHeight={80}
        onFocus={() => onSelect(layer.id)} onChange={value => onPatch(layer.id, { text: value })}/>
      <div className="comic-inline">
        <label>字号<NumberInput min={8} max={600} step={1} value={Math.round(layer.fontSize * 10) / 10}
          onChange={fontSize => onPatch(layer.id, { fontSize })}/></label>
        <label>文字色<input type="color" value={layer.color}
          onChange={event => onPatch(layer.id, { color: event.target.value })}/></label>
        <label>描边色<input type="color" value={layer.outline}
          onChange={event => onPatch(layer.id, { outline: event.target.value })}/></label>
      </div>
      <label>描边粗细 {layer.outlineWidth}
        <input type="range" min="0" max="16" value={layer.outlineWidth}
          onChange={event => onPatch(layer.id, { outlineWidth: Number(event.target.value) })}/></label>
      <label>旋转 {Math.round(layer.rotate ?? 0)}°
        <input type="range" min="-180" max="180" step="1" value={Math.round(layer.rotate ?? 0)} aria-label="文字旋转角度"
          onChange={event => onPatch(layer.id, { rotate: Number(event.target.value) })}/></label>
      <label className="comic-bubble-field">气泡<select value={layer.bubble ?? 'none'}
        onChange={event => onPatch(layer.id, { bubble: event.target.value as ComicTextLayer['bubble'] })}>
        {BUBBLE_STYLES.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <ArtFontRow value={layer.fontFamily} onChange={family => onPatch(layer.id, { fontFamily: family })} />
      <div className="comic-text-options">
        <label><input type="checkbox" checked={layer.bold} onChange={event => onPatch(layer.id, { bold: event.target.checked })}/> 粗体</label>
        <label><input type="checkbox" checked={layer.vertical} onChange={event => onPatch(layer.id, { vertical: event.target.checked })}/> 竖排</label>
        {optionsHint && <small>{optionsHint}</small>}
      </div>
    </div>)}
  </section>;
}

/** 字体行：已下载的字体可选，未下载的就地拉取；三处图片工具共用这一个实现。 */
function ArtFontRow(props: { value: string | undefined; onChange: (family: string | undefined) => void }) {
  const { fonts, loading, error, download } = useArtFonts();
  const downloaded = fonts.filter(font => font.downloaded);
  return <div className="comic-art-font">
    <label className="comic-bubble-field">字体<select value={props.value || ''}
      onChange={event => props.onChange(event.target.value || undefined)}>
      <option value="">系统默认</option>
      {downloaded.map(font => <option key={font.id} value={font.family}>{font.label}</option>)}
    </select></label>
    {fonts.filter(font => !font.downloaded).map(font => <button type="button" key={font.id}
      className="ghost small" disabled={loading} title={error || `下载 ${font.label}（约 14MB）`}
      onClick={() => { void download(font.id); }}>↓ {font.label}</button>)}
    {!fonts.length && <small className="comic-hint">字体清单加载失败：{error || '请稍后重试'}</small>}
  </div>;
}
