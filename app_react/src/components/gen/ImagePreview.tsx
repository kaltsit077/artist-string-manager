import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Star, X } from 'lucide-react';
import { backfillDiff, type TokenDiff } from '../../lib/diff';

type PreviewImage = { url: string; file: string; id: string; label: string; record: any; index: number };
export type LinkTarget = { rec: any; index: number };

/** 看图窗口：收藏、翻页、原图比例自适应、关联对照与回填确认都在同一处。 */
export function ImagePreview(props: {
  result: any;
  history: any[];
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  onUseAsReference: (file: string) => void;
  prompt: string;
  /** onceKey 传当前图片地址：同一张图只自动适配一次；force 用于「适应图片」这类用户显式动作。 */
  onNaturalSize: (width: number, height: number, onceKey?: string, force?: boolean) => void;
  /** 右侧关联图：点历史素材只挂图，不替换左图。 */
  link: LinkTarget | null;
  onClearLink: () => void;
  onConfirmBackfill: (rec: any, index: number) => void;
}) {
  const { result, history, favorites, onToggleFavorite, onUseAsReference, prompt, onNaturalSize,
    link, onClearLink, onConfirmBackfill } = props;

  const images = useMemo<PreviewImage[]>(() => {
    const list: PreviewImage[] = [];
    for (const rec of history) {
      (rec.images || []).forEach((img: any, index: number) => list.push({
        url: img.url, file: img.file || '', id: String(rec.id),
        label: `${rec.createdAt || ''} · ${rec.model || ''}`, record: rec, index
      }));
    }
    if (!list.length && Array.isArray(result?.images)) {
      result.images.forEach((img: any, index: number) => list.push({
        url: img.url, file: img.file || '', id: String(result.id || ''),
        label: `${result.createdAt || ''} · ${result.model || ''}`, record: result, index
      }));
    }
    return list;
  }, [history, result]);

  const linked = useMemo<PreviewImage | null>(() => {
    if (!link?.rec) return null;
    const list = Array.isArray(link.rec.images) ? link.rec.images : [];
    const index = Math.min(Math.max(link.index || 0, 0), Math.max(0, list.length - 1));
    const img = list[index];
    if (!img?.url) return null;
    return {
      url: img.url, file: img.file || '', id: String(link.rec.id),
      label: `${link.rec.createdAt || ''} · ${link.rec.model || ''}`, record: link.rec, index
    };
  }, [link]);

  const [pos, setPos] = useState(0);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(false);
  const [zoomPos, setZoomPos] = useState({ x: 0, y: 0 });
  const zoomPanelRef = useRef<HTMLDivElement>(null);
  const shown = images[pos] || null;
  const fav = Boolean(shown && favorites.includes(shown.id));
  const linkedFav = Boolean(linked && favorites.includes(linked.id));
  const resultId = String(result?.id || '');
  const diff = useMemo(() => shown && linked ? backfillDiff(shown.record, linked.record) : null,
    [shown?.record, linked?.record]);
  const wasLinked = useRef(false);

  useEffect(() => { setPos(0); }, [resultId]);
  useEffect(() => { if (images.length && pos >= images.length) setPos(0); }, [images.length, pos]);

  // 两图并排需要的窗口宽度约为单图两倍；挂上/解除关联时重排一次，翻页不改变窗口比例。
  useEffect(() => {
    const active = Boolean(linked);
    if (wasLinked.current === active || !size) return;
    wasLinked.current = active;
    onNaturalSize(active ? size.w * 2 : size.w, size.h, undefined, true);
  }, [linked, size, onNaturalSize]);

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

  const prev = () => setPos(value => Math.max(0, value - 1));
  const next = () => setPos(value => Math.min(images.length - 1, value + 1));
  const openZoom = () => { setZoomPos({ x: 0, y: 0 }); setZoom(true); };

  // 放大窗口的标题栏是把手：被其它窗口/画布挡住时可拖走，但始终留一角在屏幕内。
  const dragZoom = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    const panel = zoomPanelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, dx: zoomPos.x, dy: zoomPos.y };
    const baseLeft = rect.left - start.dx, baseTop = rect.top - start.dy;
    const clamp = (value: number, min: number, max: number) => min > max ? 0 : Math.min(Math.max(value, min), max);
    const move = (ev: PointerEvent) => {
      const x = clamp(start.dx + ev.clientX - start.x, 80 - panel.offsetWidth - baseLeft, window.innerWidth - 80 - baseLeft);
      const y = clamp(start.dy + ev.clientY - start.y, 36 - panel.offsetHeight - baseTop, window.innerHeight - 36 - baseTop);
      setZoomPos({ x, y });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };
  const renderTokens = (tokens: TokenDiff[]) => tokens.slice(0, 160).map((token, index) =>
    <span key={index} className={`diff-token is-${token.kind}`}>{token.text}</span>);

  return (
    <section className="stage image-preview">
      <header className="stage-head image-preview-head">
        <button type="button" className={`mini${fav ? ' is-active' : ''}`}
          disabled={!shown} aria-label={fav ? '取消收藏' : '收藏图片'} aria-pressed={fav}
          title={fav ? '取消收藏' : '收藏图片'} onClick={() => shown && onToggleFavorite(shown.id)}>
          <Star size={13} fill={fav ? 'currentColor' : 'none'} strokeWidth={1.9} />收藏
        </button>
        <span className="grow" />
        <button type="button" className="mini" aria-label="上一张" title="上一张"
          disabled={pos <= 0} onClick={prev}><ChevronLeft size={14} /></button>
        <span className="stage-count">{images.length ? pos + 1 : 0} / {images.length}</span>
        <button type="button" className="mini" aria-label="下一张" title="下一张"
          disabled={!images.length || pos >= images.length - 1} onClick={next}><ChevronRight size={14} /></button>
      </header>

      <div className={`image-preview-body${linked ? ' is-linked' : ''}`}>
        <div className="image-preview-pane">
          {shown?.url ? (
            <img
              className="image-preview-canvas"
              src={shown.url}
              alt="当前图片预览"
              onClick={openZoom}
              onLoad={event => {
                const img = event.currentTarget;
                if (!img.naturalWidth || !img.naturalHeight) return;
                setSize({ w: img.naturalWidth, h: img.naturalHeight });
                onNaturalSize(img.naturalWidth * (linked ? 2 : 1), img.naturalHeight, shown.url);
              }}
            />
          ) : (
            <div className="image-preview-empty">
              <span>图片预览</span>
              <p>{prompt ? '点击生成，图片会按原始比例显示在这里' : '先在提示词里输入内容'}</p>
            </div>
          )}
          <span className="image-preview-pane-tag">当前</span>
        </div>
        {linked && (
          <div className="image-preview-pane is-link-pane">
            <img className="image-preview-canvas" src={linked.url} alt="关联图片" onClick={openZoom} />
            <span className="image-preview-pane-tag">关联</span>
            <div className="image-preview-link-tools">
              <button type="button" className={`mini${linkedFav ? ' is-active' : ''}`}
                aria-label={linkedFav ? '取消关联图收藏' : '收藏关联图'}
                aria-pressed={linkedFav} onClick={() => onToggleFavorite(linked.id)}>
                <Star size={12} fill={linkedFav ? 'currentColor' : 'none'} strokeWidth={1.9} />收藏
              </button>
              <button type="button" className="mini" onClick={() => onUseAsReference(linked.file)}>设为参考图</button>
              <button type="button" className="mini" aria-label="解除关联" title="解除关联" onClick={onClearLink}>
                <X size={13} />解除
              </button>
            </div>
          </div>
        )}
      </div>

      {diff && (
        <div className="link-diff">
          <div className="link-diff-head">
            <strong>回填差异</strong>
            <span className="muted small-text">当前图 → 关联图</span>
            <span className="grow" />
            <button type="button" className="mini primary" disabled={!diff.changed}
              onClick={() => link && onConfirmBackfill(link.rec, link.index)}>确认回填</button>
          </div>
          {diff.changed ? (
            <div className="link-diff-body">
              {diff.prompt.some(item => item.kind !== 'same') && (
                <div className="link-diff-row"><span className="link-diff-label">提示词</span>
                  <span className="link-diff-tokens">{renderTokens(diff.prompt)}</span></div>
              )}
              {diff.negative.some(item => item.kind !== 'same') && (
                <div className="link-diff-row"><span className="link-diff-label">负面词</span>
                  <span className="link-diff-tokens">{renderTokens(diff.negative)}</span></div>
              )}
              {diff.fields.map(item => (
                <div className={`link-diff-row${item.seed ? ' is-seed' : ''}`} key={item.label}>
                  <span className="link-diff-label">{item.label}{item.seed ? '（通常不同）' : ''}</span>
                  <span className="link-diff-values">{item.before} <span aria-hidden="true">→</span> {item.after}</span>
                </div>
              ))}
            </div>
          ) : <p className="muted small-text link-diff-empty">配置一致，无需回填。</p>}
        </div>
      )}

      <footer className="image-preview-foot">
        <span className="muted small-text">{size ? `${size.w} × ${size.h} px` : '等待图片'}</span>
        <span className="grow" />
        {shown && <button type="button" className="mini" onClick={() => onUseAsReference(shown.file)}>设为参考图</button>}
        {shown && <button type="button" className="mini" disabled={!size}
          onClick={() => size && onNaturalSize(size.w * (linked ? 2 : 1), size.h, undefined, true)}>适应图片</button>}
        <button type="button" className="mini" disabled={!shown} onClick={openZoom}>放大</button>
      </footer>

      {zoom && shown?.url && (
        <div className="viewer-mask" onClick={() => setZoom(false)}>
          <div ref={zoomPanelRef} className={`viewer-panel${linked ? ' is-linked' : ''}`}
            style={{ transform: `translate(${zoomPos.x}px, ${zoomPos.y}px)` }}
            onClick={event => event.stopPropagation()}>
            <header className="viewer-head is-draggable" title="拖动标题栏可移动窗口" onPointerDown={dragZoom}>
              <span className="muted small-text">{images.length ? pos + 1 : 0} / {images.length} · {shown.label}</span>
              <button type="button" className="icon-button" aria-label="关闭预览" onClick={() => setZoom(false)}><X size={16} /></button>
            </header>
            <div className="viewer-image">
              <img src={shown.url} alt="" />
              {linked && <img src={linked.url} alt="关联图片" />}
              <button type="button" className="viewer-nav" aria-label="上一张" disabled={pos <= 0} onClick={prev}>
                <ChevronLeft size={18} />
              </button>
              <button type="button" className="viewer-nav right" aria-label="下一张"
                disabled={pos >= images.length - 1} onClick={next}><ChevronRight size={18} /></button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
