import { useEffect, useMemo, useState } from 'react';

// 中间预览台：大图、收藏图片、翻页、放大预览。
export function GenStage(props: {
  result: any;
  history: any[];
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  onUseAsReference: (file: string) => void;
  prompt: string;
}) {
  const { result, history, favorites, onToggleFavorite, onUseAsReference, prompt } = props;
  const images = useMemo(() => {
    const list: Array<{ url: string; file: string; id: string; label: string }> = [];
    for (const rec of history) {
      (rec.images || []).forEach((img: any) => list.push({ url: img.url, file: img.file, id: String(rec.id), label: `${rec.createdAt || ''} · ${rec.model || ''}` }));
    }
    return list;
  }, [history]);
  const [pos, setPos] = useState(0);
  const [zoom, setZoom] = useState(false);

  useEffect(() => { if (images.length && pos >= images.length) setPos(0); }, [images.length, pos]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoom(false);
      if (event.key === 'ArrowLeft') setPos(prev => Math.max(0, prev - 1));
      if (event.key === 'ArrowRight') setPos(prev => Math.min(images.length - 1, prev + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom, images.length]);

  const active = images[pos] || null;
  const resultUrls = Array.isArray(result?.images) ? result.images.map((img: any) => img.url) : [];
  const shown = active?.url || resultUrls[0] || '';

  return (
    <section className="stage">
      <header className="stage-head">
        <button type="button" className={`mini${active && favorites.includes(active.id) ? ' is-active' : ''}`}
          disabled={!active} onClick={() => active && onToggleFavorite(active.id)}>收藏图片</button>
        <span className="grow" />
        <button type="button" className="mini" disabled={!images.length} onClick={() => setPos(prev => Math.max(0, prev - 1))}>‹</button>
        <span className="stage-count">{images.length ? pos + 1 : 0} / {images.length}</span>
        <button type="button" className="mini" disabled={!images.length} onClick={() => setPos(prev => Math.min(images.length - 1, prev + 1))}>›</button>
        <button type="button" className="mini" disabled={!shown} onClick={() => setZoom(true)}>放大预览</button>
      </header>
      <div className="stage-body">
        {shown ? (
          <img className="stage-image" src={shown} alt="生成预览" onClick={() => setZoom(true)} />
        ) : (
          <div className="stage-empty">
            <span>预览</span>
            <p>{prompt ? '点击生成，结果会显示在这里' : '先在左侧输入提示词'}</p>
          </div>
        )}
      </div>
      {active && <footer className="stage-foot"><span className="muted small-text">{active.label}</span>
        <button type="button" className="mini" onClick={() => onUseAsReference(active.file)}>设为参考图</button></footer>}

      {zoom && shown && (
        <div className="viewer-mask" onClick={() => setZoom(false)}>
          <div className="viewer-panel" onClick={event => event.stopPropagation()}>
            <header className="viewer-head">
              <span className="muted small-text">{pos + 1} / {images.length} · {active?.label || ''}</span>
              <button type="button" className="icon-button" onClick={() => setZoom(false)}>×</button>
            </header>
            <div className="viewer-image">
              <img src={shown} alt="" />
              <button type="button" className="viewer-nav" disabled={pos <= 0} onClick={() => setPos(prev => prev - 1)}>‹</button>
              <button type="button" className="viewer-nav right" disabled={pos >= images.length - 1} onClick={() => setPos(prev => prev + 1)}>›</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
