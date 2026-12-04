import { useEffect, useMemo, useState } from 'react';

/** 图片预览：按原图宽高比完整显示当前生成结果，并让窗口尺寸贴合图片。 */
export function ImagePreview(props: {
  result: any;
  history: any[];
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  onUseAsReference: (file: string) => void;
  prompt: string;
  onNaturalSize: (width: number, height: number) => void;
}) {
  const { result, history, favorites, onToggleFavorite, onUseAsReference, prompt, onNaturalSize } = props;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(false);

  const shown = useMemo(() => {
    const fromResult = Array.isArray(result?.images) && result.images[0] ? result.images[0] : null;
    if (fromResult) return { url: fromResult.url || '', file: fromResult.file || '', id: String(result.id || '') };
    for (const rec of history) {
      const img = Array.isArray(rec.images) ? rec.images[0] : null;
      if (img?.url) return { url: img.url, file: img.file || '', id: String(rec.id || '') };
    }
    return null;
  }, [result, history]);

  useEffect(() => { setSize(null); }, [shown?.url]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setZoom(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom]);

  return (
    <section className="image-preview">
      <div className="image-preview-body">
        {shown?.url ? (
          <img
            className="image-preview-canvas"
            src={shown.url}
            alt="生成图片预览"
            onClick={() => setZoom(true)}
            onLoad={event => {
              const img = event.currentTarget;
              if (!img.naturalWidth || !img.naturalHeight) return;
              setSize({ w: img.naturalWidth, h: img.naturalHeight });
              onNaturalSize(img.naturalWidth, img.naturalHeight);
            }}
          />
        ) : (
          <div className="image-preview-empty">
            <span>图片预览</span>
            <p>{prompt ? '点击生成，图片会按原始比例显示在这里' : '先在提示词里输入内容'}</p>
          </div>
        )}
      </div>
      <footer className="image-preview-foot">
        <span className="muted small-text">{size ? `${size.w} × ${size.h} px` : '等待图片'}</span>
        <span className="grow" />
        {shown && <button type="button" className="mini" onClick={() => onUseAsReference(shown.file)}>设为参考图</button>}
        {shown && <button type="button" className={`mini${favorites.includes(shown.id) ? ' is-active' : ''}`}
          onClick={() => onToggleFavorite(shown.id)}>收藏</button>}
        <button type="button" className="mini" disabled={!size} onClick={() => size && onNaturalSize(size.w, size.h)}>适应图片</button>
        <button type="button" className="mini" disabled={!shown} onClick={() => setZoom(true)}>放大</button>
      </footer>
      {zoom && shown?.url && (
        <div className="viewer-mask" onClick={() => setZoom(false)}>
          <div className="viewer-panel" onClick={event => event.stopPropagation()}>
            <header className="viewer-head">
              <span className="muted small-text">{size ? `${size.w} × ${size.h} px` : '原图预览'}</span>
              <button type="button" className="icon-button" onClick={() => setZoom(false)}>×</button>
            </header>
            <div className="viewer-image"><img src={shown.url} alt="" /></div>
          </div>
        </div>
      )}
    </section>
  );
}
