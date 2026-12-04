import { useEffect, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { catClass, num } from '../../lib/domain';
import { useThumb } from '../../lib/thumbs';
import type { Entry } from '../../types';
import { DRAG_MIME, type DragPayload } from './GroupTree';

// 词条卡片：缩略图 + 名称（对齐旧版：卡片只显示名称，提示词与中文说明不铺在卡面上）。
// 权重仅在 ≠1 时以角标出现，收藏仅在已收藏时以小星出现，其余元数据留在右键菜单与编辑器里。
// 缩略图交互（对齐旧版并增强）：
//   悬停 300ms → 浮出大图；左键 → 缩略图条（点选设为首选 + 从磁盘导入）；
//   右键 → 资源管理器打开词条图片目录并选中首选文件；卡片其余区域行为不变。
export function TagCard(props: {
  entry: Entry;
  layout: 'cards' | 'compact';
  selecting: boolean;
  selected: boolean;
  onOpen: (entry: Entry) => void;
  onToggleSelect: (entry: Entry) => void;
  onCombo: (entry: Entry) => void;
  onContext: (entry: Entry, event: React.MouseEvent) => void;
  onSetPreview: (entry: Entry, file: string) => void;
  onImportPreview: (entry: Entry) => void;
}) {
  const { entry, layout, selecting, selected, onOpen, onToggleSelect, onCombo, onContext, onSetPreview, onImportPreview } = props;
  const { tag, group } = entry;
  const thumb = useThumb(tag.folder, tag.preview_file || '');
  const weight = Number(tag.weight ?? 1);
  const name = tag.display_name?.trim() || tag.text;

  // ---- 悬停大图：延迟 300ms 浮出，位置贴缩略图侧边 ----
  const hoverTimer = useRef<number | null>(null);
  const [hover, setHover] = useState<{ src: string; x: number; y: number } | null>(null);
  useEffect(() => () => { if (hoverTimer.current) window.clearTimeout(hoverTimer.current); }, []);

  const placePreview = (src: string, rect: DOMRect) => {
    const size = 380;
    const x = rect.right + 12 + size > window.innerWidth ? Math.max(8, rect.left - size - 12) : rect.right + 12;
    const y = Math.min(Math.max(8, rect.top - 20), Math.max(8, window.innerHeight - size - 24));
    setHover({ src, x, y });
  };
  const onThumbEnter = (event: React.MouseEvent) => {
    if (selecting || !thumb || layout !== 'cards') return;
    if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
    const src = thumb;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    hoverTimer.current = window.setTimeout(() => placePreview(src, rect), 300);
  };
  const onThumbLeave = () => {
    if (hoverTimer.current) { window.clearTimeout(hoverTimer.current); hoverTimer.current = null; }
    setHover(null);
  };

  // ---- 缩略图条 ----
  const [strip, setStrip] = useState<{ open: boolean; items: Array<{ file: string; url: string }> }>({ open: false, items: [] });

  const openStrip = async () => {
    onThumbLeave();
    if (!tag.folder) { onImportPreview(entry); return; }
    const api = getApi();
    const items = api ? await api.listImages(tag.folder).catch(() => []) : [];
    setStrip({ open: true, items });
  };

  const onThumbContext = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onThumbLeave();
    const api = getApi();
    if (!api || !tag.folder) return;
    void api.showInFolder(tag.folder, tag.preview_file || undefined);
  };

  const dragStart = (event: React.DragEvent) => {
    if (selecting) { event.preventDefault(); return; }
    const payload: DragPayload = { kind: 'tag', group, tag };
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
    event.dataTransfer.effectAllowed = 'move';
  };

  const thumbInner = thumb
    ? <img src={thumb} alt="" loading="lazy" draggable={false} />
    : <span className="tag-thumb-empty" aria-label="无预览图">＋</span>;

  if (layout === 'compact') {
    return (
      <div
        className={`tag-row ${catClass(group)}${selected ? ' is-selected' : ''}`}
        draggable={!selecting}
        onDragStart={dragStart}
        onClick={() => onOpen(entry)}
        onContextMenu={event => { event.preventDefault(); onContext(entry, event); }}
        title={tag.text}
      >
        {selecting && <input type="checkbox" checked={selected} readOnly />}
        {weight !== 1 && <span className="weight-badge">{num(weight)}</span>}
        <span className="tag-row-text">{name}</span>
        {tag.favorite && <span className="tag-star" title="已收藏">★</span>}
        <button
          type="button"
          className="card-act"
          title="加入组合"
          onClick={event => { event.stopPropagation(); onCombo(entry); }}
        >＋</button>
        <button
          type="button"
          className="card-act"
          title="更多操作（同右键菜单）"
          onClick={event => { event.stopPropagation(); onContext(entry, event); }}
        >⋯</button>
      </div>
    );
  }

  return (
    <>
      <article
        className={`tag-card ${catClass(group)}${selected ? ' is-selected' : ''}`}
        draggable={!selecting}
        onDragStart={dragStart}
        onClick={() => onOpen(entry)}
        onContextMenu={event => { event.preventDefault(); onContext(entry, event); }}
      >
        <div
          className={`tag-thumb${thumb ? '' : ' is-empty'}`}
          title={tag.folder ? '左键：更换预览图 · 右键：打开所在目录' : '左键：从磁盘导入图片'}
          onMouseEnter={onThumbEnter}
          onMouseLeave={onThumbLeave}
          onClick={event => { event.stopPropagation(); if (selecting) { onToggleSelect(entry); return; } void openStrip(); }}
          onContextMenu={onThumbContext}
        >
          {thumbInner}
        </div>

        <div className="tag-card-body">
          <div className="tag-card-name">
            {selecting && <input type="checkbox" checked={selected} readOnly />}
            <span className="tag-card-text" title={tag.text}>{name}</span>
            {weight !== 1 && <span className="weight-badge">{num(weight)}</span>}
            {tag.favorite && <span className="tag-star" title="已收藏">★</span>}
          </div>
          {/* 第二行只放「释义」：操作时间戳（如 2026/12/01 14:05:42 · 块视图编辑）不是标签信息，不占卡面 */}
          {tag.note?.trim() && !/^\d{4}[-/]/.test(tag.note.trim()) && (
            <div className="tag-card-note" title={tag.note}>{tag.note}</div>
          )}
        </div>

        <div className="tag-card-actions">
          <button
            type="button"
            className="card-act"
            title="加入组合"
            onClick={event => { event.stopPropagation(); onCombo(entry); }}
          >＋</button>
          <button
            type="button"
            className="card-act"
            title="更多操作（同右键菜单）"
            onClick={event => { event.stopPropagation(); onContext(entry, event); }}
          >⋯</button>
        </div>
      </article>

      {hover && (
        <div className="thumb-preview" style={{ left: hover.x, top: hover.y }}>
          <img src={hover.src} alt="" onError={onThumbLeave} draggable={false} />
        </div>
      )}

      {strip.open && (
        <div className="strip-mask" onClick={() => setStrip({ open: false, items: [] })}>
          <div className="strip-panel" onClick={event => event.stopPropagation()}>
            <header className="strip-head">
              <span>选择预览图 · {tag.display_name || tag.text}</span>
              <div className="inline-actions">
                <button type="button" className="mini" onClick={() => onImportPreview(entry)}>从磁盘导入…</button>
                <button type="button" className="icon-button" onClick={() => setStrip({ open: false, items: [] })}>×</button>
              </div>
            </header>
            <div className="strip-list">
              {strip.items.length === 0 && <span className="strip-empty">词条图片目录还没有图片，点「从磁盘导入…」添加。</span>}
              {strip.items.map(item => (
                <button
                  key={item.file}
                  type="button"
                  className={`strip-item${tag.preview_file === item.file ? ' is-current' : ''}`}
                  title={item.file}
                  onClick={() => { onSetPreview(entry, item.file); setStrip({ open: false, items: [] }); }}
                >
                  <img src={item.url} alt="" loading="lazy" draggable={false} />
                  {tag.preview_file === item.file && <span className="strip-badge">当前</span>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
