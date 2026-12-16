import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { refreshHistoryIfStale, useGenHistory } from '../../lib/gen-history-store';
import { useIncremental } from '../../lib/incremental';
import { GenThumb } from './GenThumb';
import { Overlay } from './Overlay';

/** 从历史生成里挑一张图：词库预览图与生图参考图共用，只负责选，不负责导入。 */
export type HistoryImage = {
  file: string;
  url: string;
  abs: string;
  seed?: number;
  createdAt: string;
  model: string;
  prompt: string;
};

export function HistoryImagePicker(props: {
  open: boolean;
  onClose: () => void;
  onPick: (image: HistoryImage) => void | Promise<void>;
  title?: string;
}) {
  const { open, onClose, onPick, title } = props;
  const history = useGenHistory();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // 打开时只做一次版本戳校验：历史没变就不重读（共享 store 里已有摘要）；生成页刚出的图会通过 store 直接插入。
  useEffect(() => {
    if (!open) return;
    void refreshHistoryIfStale();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const images = useMemo<HistoryImage[]>(() => {
    if (!open) return [];
    const seen = new Set<string>();
    const all: HistoryImage[] = [];
    for (const rec of history.records || []) {
      for (const img of rec.images || []) {
        if (!img?.url || seen.has(img.url)) continue;
        seen.add(img.url);
        all.push({
          file: img.file || '', url: img.url, abs: img.abs || '',
          seed: img.seed, createdAt: rec.createdAt || '',
          model: rec.model || '', prompt: rec.prompt || ''
        });
      }
    }
    return all;
  }, [open, history.records]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return images;
    return images.filter(img => `${img.prompt} ${img.model} ${img.createdAt}`.toLowerCase().includes(q));
  }, [images, query]);
  // 选择器一次只铺一屏缩略图，滚到底再加载；1375 张时不再一开弹层就挂满 DOM 与图片请求。
  const paged = useIncremental(filtered.length, { step: 48, resetKey: open ? `open|${query}` : 'closed' });
  const loading = open && !history.loaded && !history.error;

  if (!open) return null;

  const pick = async (image: HistoryImage) => {
    if (busy || !image.abs && !image.file) return;
    setBusy(true);
    setError('');
    try {
      await onPick(image);
      onClose();
    } catch (e: any) {
      setError(e?.message || '导入失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Overlay>
    <div className="strip-mask" onClick={onClose}>
      <div className="strip-panel history-picker" onClick={event => event.stopPropagation()}>
        <header className="strip-head">
          <span>{title || '从历史生成选择'}</span>
          <div className="inline-actions">
            <input className="history-picker-search" value={query} onChange={event => setQuery(event.target.value)}
              placeholder="搜索提示词 / 模型" aria-label="搜索历史生成" />
            <button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={14} /></button>
          </div>
        </header>
        <div className="strip-list history-picker-list">
          {loading && <span className="strip-empty">正在读取历史生成…</span>}
          {!loading && !filtered.length && <span className="strip-empty">
            {images.length ? '没有匹配的历史生成。' : '还没有历史生成图片，先去生图页出一张。'}
          </span>}
          {filtered.slice(0, paged.count).map(img => (
            <button key={img.url} type="button" className="strip-item history-picker-item"
              title={`${img.createdAt} · ${img.model}\n${img.prompt}`} disabled={busy}
              onClick={() => void pick(img)}>
              <GenThumb rel={img.file} alt="" waitClassName="history-picker-wait" />
              <span className="history-picker-meta">{img.createdAt || '历史生成'} · {img.model || '模型未知'}</span>
            </button>
          ))}
          {paged.hasMore && (
            <div className="gen-list-more" ref={paged.sentinelRef}>
              <button type="button" className="mini" onClick={paged.loadMore}>加载更多（还有 {filtered.length - paged.count} 张）</button>
            </div>
          )}
        </div>
        {error && <footer className="history-picker-error">{error}</footer>}
      </div>
    </div>
    </Overlay>
  );
}
