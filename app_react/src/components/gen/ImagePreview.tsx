import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Columns2, Lock, Star, Trash2, X } from 'lucide-react';
import { Overlay } from '../ui/Overlay';
import { ContextMenu, type MenuItem } from '../ui/Modal';
import { backfillDiff, type TokenDiff } from '../../lib/diff';
import { loadGenRecord } from '../../lib/gen-history-store';
import { historyCost } from '../../lib/gen-cost';

type PreviewImage = { url: string; file: string; id: string; label: string; record: any; index: number };
/** 点图投递：历史页/版本线点某张图时按 id + index 定位到 images；at 去重。 */
export type PreviewPick = { id: string; index: number; at: number };
/** 生成进度展示：preparing=已提交、主进程还没开始这一轮；sampling=普通出图请求进行中（没有逐帧步号）。 */
export type GenStage = { phase: 'preparing' | 'sampling'; done: number; total: number } | null;

/** 看图窗口：收藏、翻页、原图比例自适应、关联对照与回填确认都在同一处。 */
export function ImagePreview(props: {
  result: any;
  history: any[];
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  onUseAsReference: (file: string) => void;
  /** 右键把当前图 / 关联图直接挂成氛围迁移 / 精准参考（与历史卡同一套动作）。 */
  onUseAsVibeRef?: (file: string) => void;
  onUseAsPreciseRef?: (file: string) => void;
  prompt: string;
  /** 上报图片原始尺寸（折叠窗据此定展开高度）；apply 只给「适应图片」这类显式动作，
   *  它会按图片比例重排窗口并居中到视口——换图、翻页、挂关联图都不重排。 */
  onNaturalSize: (width: number, height: number, apply?: boolean) => void;
  /** 「加载参数」的一次性投递：把左图切到加载的那张，按 at 去重。 */
  focus?: PreviewPick | null;
  /** 点图投递：历史页/版本线点图时发来。非对照模式切左图，对照模式切右图；按 at 去重。 */
  pick?: PreviewPick | null;
  /** 编辑器里锁定的分段数：回填时这些段保持原样，面板里要写明白。 */
  lockedCount?: number;
  /** 被锁定分段的段名：差异块据此标出「锁定，不应用」。 */
  lockedNames?: string[];
  /** 左半栏的 ×：关掉看图窗；不传时不显示。 */
  onClosePreview?: () => void;
  /** 生成进度：准备阶段显示居中卡片，采样阶段显示横条；不传时不显示。 */
  genStage?: GenStage;
  /** 右键「加载参数」：回填这张图的提示词与参数，并把下一次生成接在这一版后面（与历史卡同一动作）。 */
  onLoadParams?: (rec: any, index: number) => void;
  /** 右键菜单紧跟「加载参数」的两个局部回填：只改种子 / 只改提示词 */
  onLoadSeed?: (rec: any, index: number) => void;
  onLoadPrompt?: (rec: any, index: number) => void;
  /** 单击差异条里的单个词条：只把这一条加进提示词（段名来自它所在的段，整串行不带段名）。 */
  onAddTag?: (text: string, target: { segment?: string; negative?: boolean }) => void;
}) {
  const { result, history, favorites, onToggleFavorite, onUseAsReference, onUseAsVibeRef, onUseAsPreciseRef, prompt, onNaturalSize,
    pick = null, lockedCount = 0, lockedNames = [], onClosePreview, genStage = null,
    focus = null, onLoadParams, onLoadSeed, onLoadPrompt, onAddTag } = props;
  const [ctx, setCtx] = useState<{ x: number; y: number; rec: any; index: number } | null>(null);
  // 对照差异（负向词 / 分段快照）需要全文：摘要记录按需拉取，拉到后按 id 合并。
  const [fullRecords, setFullRecords] = useState<Record<string, any>>({});
  const [removedOpen, setRemovedOpen] = useState(false);
  // 对照（PK）模式：左右各存一张图的稳定标识（id#index），而非数字下标——
  // 生成新图插到历史头部时，按下标记录会让两栏的图悄悄跳走；按标识重新定位则维持当前图不变。
  // 「固定」只是模式开关：进入时右栏留空等待选择，两栏随后各自独立翻遍全部历史。
  const [pkMode, setPkMode] = useState(false);
  const [rightKey, setRightKey] = useState<string | null>(null);
  // 用记录 id + 图片文件名做标识（文件名在批次内唯一）：历史头部插入新图、或某条记录内部删图
  // 导致 index 前移时，标识仍指向同一张图；只有这张图真被删掉才失效。
  const imageKey = (img: PreviewImage) => `${img.id}#${img.file}`;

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

  const [leftKey, setLeftKey] = useState<string | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(false);
  const [zoomPos, setZoomPos] = useState({ x: 0, y: 0 });
  const zoomPanelRef = useRef<HTMLDivElement>(null);
  // 当前下标由稳定标识反查：新图插到头部时，key 不变 → 索引自动 +1，指向的还是同一张图。
  const pos = Math.max(0, leftKey ? images.findIndex(img => imageKey(img) === leftKey) : 0);
  const rightPos = rightKey ? images.findIndex(img => imageKey(img) === rightKey) : -1;
  const shown = images[pos] || null;
  // 右图留空（未选）时不显示，差异面板也随之下线；进入 PK 只是开启对照，不等于已选好第二张。
  const linked = pkMode && rightPos >= 0 ? (images[rightPos] || null) : null;
  const fav = Boolean(shown && favorites.includes(shown.id));
  const linkedFav = Boolean(linked && favorites.includes(linked.id));
  const currentRecord = shown?.record ? (fullRecords[String(shown.record.id)] || shown.record) : null;
  const linkedRecord = linked?.record ? (fullRecords[String(linked.record.id)] || linked.record) : null;
  const diff = useMemo(() => currentRecord && linkedRecord ? backfillDiff(currentRecord, linkedRecord) : null,
    [currentRecord, linkedRecord]);

  // 进对照模式（或换图）时把涉及的摘要记录换成全文；store 里已缓存的直接命中。
  useEffect(() => {
    if (!pkMode) return;
    let alive = true;
    for (const rec of [currentRecord, linkedRecord]) {
      if (!rec || !rec.summarized || !rec.id || fullRecords[String(rec.id)]) continue;
      const id = String(rec.id);
      void loadGenRecord(id).then(full => {
        if (alive && full) setFullRecords(prev => (prev[id] ? prev : { ...prev, [id]: full }));
      });
    }
    return () => { alive = false; };
  }, [pkMode, currentRecord, linkedRecord, fullRecords]);

  // 标识失效（图被删）才清空对应栏；新图插到历史头部时两栏 key 仍有效，pos 自动 +1，图不跳走。
  // 换批生成不再强制回首图——那会在用户正对照时把右图抹掉。
  useEffect(() => {
    if (leftKey && !images.some(img => imageKey(img) === leftKey)) setLeftKey(null);
    if (rightKey && !images.some(img => imageKey(img) === rightKey)) setRightKey(null);
  }, [images, leftKey, rightKey]);

  // 「加载参数」后左图就是刚加载的那张：一次性投递按 at 去重，
  // 用户随后自己翻页/点历史不会被这层再拽回去。存 key 而非下标，抗历史头部插入。
  const appliedFocus = useRef(0);
  useEffect(() => {
    if (!focus || focus.at === appliedFocus.current) return;
    const img = images.find(item => item.id === String(focus.id) && item.index === focus.index);
    if (!img) return;
    appliedFocus.current = focus.at;
    setLeftKey(imageKey(img));
  }, [focus?.at, images]);

  // 点图投递：非对照切左图，对照切右图；两个出口各记各的 at，互不覆盖。
  const appliedPick = useRef(0);
  const appliedRightPick = useRef(0);
  useEffect(() => {
    if (!pick) return;
    const img = images.find(item => item.id === String(pick.id) && item.index === pick.index);
    if (!img) return;
    if (pkMode) {
      if (pick.at === appliedRightPick.current) return;
      appliedRightPick.current = pick.at;
      setRightKey(imageKey(img));
    } else {
      if (pick.at === appliedPick.current) return;
      appliedPick.current = pick.at;
      setLeftKey(imageKey(img));
    }
  }, [pick?.at, pkMode, images]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setZoom(false);
      if (event.key === 'ArrowLeft') setLeftStep(-1);
      if (event.key === 'ArrowRight') setLeftStep(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoom, images.length, pos]);

  // 翻页：由当前标识定位下标再 ±1，写回新标识；两栏共用同一份 images，范围完全一致。
  const setLeftStep = (step: number) => {
    const target = images[Math.min(images.length - 1, Math.max(0, pos + step))];
    if (target) setLeftKey(imageKey(target));
  };
  const setRightStep = (step: number) => {
    const from = rightPos >= 0 ? rightPos : pos;
    const target = images[Math.min(images.length - 1, Math.max(0, from + step))];
    if (target) setRightKey(imageKey(target));
  };
  const prev = () => setLeftStep(-1);
  const next = () => setLeftStep(1);
  const prevRight = () => setRightStep(-1);
  const nextRight = () => setRightStep(1);
  const openZoom = () => { setZoomPos({ x: 0, y: 0 }); setZoom(true); };
  // 「固定」仅切换对照模式：进入时右栏留空等待选择，不复制左图；退出时清空右栏。
  const togglePk = () => {
    if (pkMode) setRightKey(null);
    setPkMode(value => !value);
  };

  // 放大窗口的标题栏是把手：被其它窗口/画布挡住时可拖走，但整块面板始终留在视口内。
  // 只留一角在屏幕内是不够的——面板比视口高时，标题栏（含关闭按钮）会被推到屏幕外，人就关不掉了。
  const dragZoom = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    const panel = zoomPanelRef.current;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY, dx: zoomPos.x, dy: zoomPos.y };
    const baseLeft = rect.left - start.dx, baseTop = rect.top - start.dy;
    const pad = 8;
    const clamp = (value: number, min: number, max: number) => max < min ? min : Math.min(Math.max(value, min), max);
    const move = (ev: PointerEvent) => {
      const w = panel.offsetWidth, h = panel.offsetHeight;
      const x = clamp(start.dx + ev.clientX - start.x, pad - baseLeft, window.innerWidth - pad - w - baseLeft);
      const y = clamp(start.dy + ev.clientY - start.y, pad - baseTop, window.innerHeight - pad - h - baseTop);
      setZoomPos({ x, y });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };
  // 净结果展示：默认只呈现「应用后」的词（same + added），added 带 + 绿标；
  // removed 词抽出来归到统一的删减抽屉，不再混在正文里。改前/改后由净结果 + 抽屉两块表达。
  const splitTokens = (tokens: TokenDiff[]) => ({
    kept: tokens.filter(item => item.kind !== 'removed'),
    removed: tokens.filter(item => item.kind === 'removed').map(item => item.text)
  });
  // 词条 chip 是可点的：点它只把这**一条**加进提示词；点面板其它地方才是整段回填（全量覆盖）。
  // 段块里的词条带回它所在段的段名，整串「提示词 / 负面词」行没有段名，由 GenView 落到最后一个启用段。
  const renderNetChips = (tokens: TokenDiff[], target: { segment?: string; negative?: boolean } = {}) =>
    tokens.slice(0, 160).map((token, index) => (
      <button type="button" key={index} className={`net-chip${token.kind === 'added' ? ' is-added' : ''}`}
        disabled={!onAddTag}
        title={onAddTag ? `把「${token.text}」加入提示词` : undefined}
        onClick={event => {
          if (!onAddTag) return;
          // 别让单击冒泡到面板：那一层是回填整段参数。
          event.stopPropagation();
          onAddTag(token.text, target);
        }}>
        {token.kind === 'added' ? '+ ' : ''}{token.text}
      </button>
    ));

  // 当前图与关联图共用同一个右键「加载参数」入口，只有携带的记录不同。
  const openLoadCtx = (event: ReactMouseEvent, rec: any, index: number) => {
    if (!rec || !onLoadParams || String(rec.id || '').startsWith('stream-')) return;
    event.preventDefault();
    setCtx({ x: event.clientX, y: event.clientY, rec, index });
  };

  return (
    <section className="stage image-preview">
      <header className="stage-head image-preview-head">
        <button type="button" className={`mini${fav ? ' is-active' : ''}`}
          disabled={!shown} aria-label={fav ? '取消收藏' : '收藏图片'} aria-pressed={fav}
          title={fav ? '取消收藏' : '收藏图片'} onClick={() => shown && onToggleFavorite(shown.id)}>
          <Star size={13} fill={fav ? 'currentColor' : 'none'} strokeWidth={1.9} />收藏
        </button>
        <button type="button" className={`mini${pkMode ? ' is-active' : ''}`} aria-pressed={pkMode}
          title={pkMode ? '退出对照，恢复单图浏览' : '固定左图并进入双图对照：左右两栏可各自翻阅全部历史图'}
          onClick={togglePk}>
          <Columns2 size={13} />{pkMode ? '退出对照' : '固定对照'}
        </button>
        <span className="grow" />
        <button type="button" className="mini" aria-label="上一张" title="上一张"
          disabled={pos <= 0} onClick={prev}><ChevronLeft size={14} /></button>
        <span className="stage-count">{images.length ? pos + 1 : 0} / {images.length}</span>
        <button type="button" className="mini" aria-label="下一张" title="下一张"
          disabled={!images.length || pos >= images.length - 1} onClick={next}><ChevronRight size={14} /></button>
      </header>

      <div className={`image-preview-body${pkMode ? ' is-linked' : ''}`}>
        <div className="image-preview-pane">
          {shown?.url ? (
            <img
              className="image-preview-canvas"
              src={shown.url}
              alt="当前图片预览"
              onClick={openZoom}
              // 流帧是临时记录（id 以 stream- 开头），没有可回填的提示词/参数，不弹菜单。
              onContextMenu={event => openLoadCtx(event, shown.record, shown.index)}
              onLoad={event => {
                const img = event.currentTarget;
                if (!img.naturalWidth || !img.naturalHeight) return;
                setSize({ w: img.naturalWidth, h: img.naturalHeight });
                onNaturalSize(img.naturalWidth, img.naturalHeight);
              }}
            />
          ) : genStage?.phase === 'preparing' ? (
            <div className="gen-prepare-card" role="status" aria-live="polite">
              <span className="gen-prepare-spinner" aria-hidden="true" />
              <div className="gen-prepare-copy">
                <strong>正在准备生成</strong>
                <p>正在读取余额并核对本次报价，尚未开始采样。</p>
              </div>
              <span className="gen-prepare-track" aria-hidden="true"><i /></span>
            </div>
          ) : (
            <div className="image-preview-empty">
              <span>图片预览</span>
              <p>{prompt ? '点击生成，图片会按原始比例显示在这里' : '先在提示词里输入内容'}</p>
            </div>
          )}
          {genStage?.phase === 'sampling' && (
            <div className="gen-sampling-bar" role="status" aria-live="polite">
              <strong>正在生成</strong>
              <span className="gen-sampling-step">
                {genStage.total > 1 ? `第 ${Math.min(genStage.done, genStage.total - 1) + 1}/${genStage.total} 张` : '已提交，等待出图…'}
              </span>
              <span className="gen-sampling-track is-pending" aria-hidden="true"><i /></span>
            </div>
          )}
          <span className="image-preview-pane-tag">当前</span>
          {onClosePreview && (
            <button type="button" className="icon-button image-preview-pane-close"
              aria-label="关闭预览" title="关闭预览" onClick={onClosePreview}><X size={14} /></button>
          )}
        </div>
        {pkMode && (
          <div className="image-preview-pane is-link-pane">
            {linked ? (
              <img className="image-preview-canvas" src={linked.url} alt="对照图片" onClick={openZoom}
                onContextMenu={event => openLoadCtx(event, linked.record, linked.index)} />
            ) : (
              <div className="image-preview-pick-hint">
                <Columns2 size={20} strokeWidth={1.5} />
                <span>点一张历史图<br />加入右侧对照</span>
              </div>
            )}
            <span className="image-preview-pane-tag">对照</span>
            <button type="button" className="icon-button image-preview-pane-close"
              aria-label="退出对照" title="退出对照" onClick={togglePk}><X size={14} /></button>
            {linked && (
              <>
                <div className="image-preview-link-nav">
                  <button type="button" className="mini" aria-label="对照图上一张" title="上一张"
                    disabled={rightPos <= 0} onClick={prevRight}><ChevronLeft size={14} /></button>
                  <span className="stage-count">{images.length ? rightPos + 1 : 0} / {images.length}</span>
                  <button type="button" className="mini" aria-label="对照图下一张" title="下一张"
                    disabled={!images.length || rightPos >= images.length - 1} onClick={nextRight}><ChevronRight size={14} /></button>
                </div>
                <div className="image-preview-link-tools">
                  <button type="button" className={`mini${linkedFav ? ' is-active' : ''}`}
                    aria-label={linkedFav ? '取消对照图收藏' : '收藏对照图'}
                    aria-pressed={linkedFav} onClick={() => onToggleFavorite(linked.id)}>
                    <Star size={12} fill={linkedFav ? 'currentColor' : 'none'} strokeWidth={1.9} />收藏
                  </button>
                  <button type="button" className="mini" onClick={() => onUseAsReference(linked.file)}>设为参考图</button>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {diff && (
        // 这一块只读差异 + 逐词条加入：全量回填是图片右键的「加载参数」，
        // 不给面板再挂一份「单击应用」，免得点词条时顺手把整段覆盖掉。
        <div className="link-diff">
          <div className="link-diff-head">
            <strong>回填差异</strong>
            <span className="muted small-text">左图 → 右图</span>
            {lockedCount > 0 && (
              <span className="link-diff-locked" title="锁定的分段回填时保持原样，可在分段头解锁">
                <Lock size={11} />{lockedCount} 段锁定
              </span>
            )}
            <span className="grow" />
            {onAddTag && linked && <span className="link-diff-apply-hint">单击词条加入</span>}
          </div>
          {diff.changed ? (
            <div className="link-diff-body">
              {diff.segments.length > 0 && diff.segments.map((seg, index) => {
                // 同名段被锁定：这一段不会回填，块上直接标出来，避免以为它也会生效。
                const skipped = lockedNames.includes(seg.name);
                const { kept, removed } = splitTokens(seg.tokens);
                return (
                  <div className={`link-diff-seg is-${seg.kind}${skipped ? ' is-skipped' : ''}`} key={`${seg.name}-${index}`}>
                    <div className="link-diff-seg-head">
                      <span className="link-diff-seg-name" title={seg.name}>{seg.name}</span>
                      {seg.beforeName && seg.beforeName !== seg.name && (
                        <span className="link-diff-seg-rename">原名 {seg.beforeName}</span>
                      )}
                      {skipped && <span className="link-diff-seg-tag is-skipped">已锁定 · 不应用</span>}
                      {!skipped && seg.kind === 'added' && <span className="link-diff-seg-tag is-added">整段新增</span>}
                      {!skipped && seg.kind === 'removed' && <span className="link-diff-seg-tag is-removed">整段移除</span>}
                      {!skipped && seg.kind === 'same' && <span className="link-diff-seg-same">不变</span>}
                      <span className="grow" />
                      {!skipped && seg.removed > 0 && <span className="link-diff-stat is-removed">−{seg.removed}</span>}
                    </div>
                    {!skipped && seg.kind !== 'same' && kept.length > 0 && (
                      <div className="net-chips">{renderNetChips(kept, { segment: seg.name })}</div>
                    )}
                    {!skipped && removed.length > 0 && (
                      <div className="net-drawer">
                        <button type="button" className="net-drawer-toggle" aria-expanded={removedOpen}
                          onClick={() => setRemovedOpen(value => !value)}>
                          已删减 {removed.length} 项
                          <ChevronDown size={12} className={removedOpen ? 'is-open' : ''} />
                        </button>
                        {removedOpen && (
                          <div className="net-drawer-body">
                            <Trash2 size={12} aria-hidden="true" />
                            <span>移除：{removed.join(' · ')}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {(!diff.segments.length || diff.promptOnly) && diff.prompt.some(item => item.kind !== 'same') && (() => {
                const { kept, removed } = splitTokens(diff.prompt);
                return (
                  <div className="link-diff-row"><span className="link-diff-label">提示词</span>
                    <div className="net-row">
                      <div className="net-chips">{renderNetChips(kept)}</div>
                      {removed.length > 0 && (
                        <div className="net-drawer">
                          <button type="button" className="net-drawer-toggle" aria-expanded={removedOpen}
                            onClick={() => setRemovedOpen(value => !value)}>
                            已删减 {removed.length} 项
                            <ChevronDown size={12} className={removedOpen ? 'is-open' : ''} />
                          </button>
                          {removedOpen && (
                            <div className="net-drawer-body">
                              <Trash2 size={12} aria-hidden="true" />
                              <span>移除：{removed.join(' · ')}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
              {diff.negative.some(item => item.kind !== 'same') && (() => {
                const { kept, removed } = splitTokens(diff.negative);
                return (
                  <div className="link-diff-row"><span className="link-diff-label">负面词</span>
                    <div className="net-row">
                      <div className="net-chips">{renderNetChips(kept, { negative: true })}</div>
                      {removed.length > 0 && (
                        <div className="net-drawer">
                          <button type="button" className="net-drawer-toggle" aria-expanded={removedOpen}
                            onClick={() => setRemovedOpen(value => !value)}>
                          已删减 {removed.length} 项
                          <ChevronDown size={12} className={removedOpen ? 'is-open' : ''} />
                          </button>
                          {removedOpen && (
                            <div className="net-drawer-body">
                              <Trash2 size={12} aria-hidden="true" />
                              <span>移除：{removed.join(' · ')}</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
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
        {(() => {
          const costView = historyCost(shown?.record);
          if (!costView) return null;
          return costView.kind === 'measured'
            ? <span className="image-preview-cost" title={costView.title}>实测 −{costView.measured} Anlas</span>
            : <span className="image-preview-cost is-anomaly" title={costView.title}>余额异动 −{costView.anomaly} Anlas（非本次扣费）</span>;
        })()}
        <span className="grow" />
        {shown && <button type="button" className="mini" onClick={() => onUseAsReference(shown.file)}>设为参考图</button>}
        {shown && <button type="button" className="mini" disabled={!size}
          onClick={() => size && onNaturalSize(size.w * (pkMode ? 2 : 1), size.h, true)}>适应图片</button>}
        <button type="button" className="mini" disabled={!shown} onClick={openZoom}>放大</button>
      </footer>

      {/* 放大层必须挂到 body：画布 .cw-world 带 transform，fixed 会被它当成定位父级并跟着缩放，
          遮罩便只盖住画布、面板被放大后标题栏（关闭按钮）会被推到屏幕外。 */}
      {zoom && shown?.url && (
        <Overlay>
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
        </Overlay>
      )}

      {(onLoadParams || onLoadSeed || onLoadPrompt) && (
        <ContextMenu
          open={Boolean(ctx)}
          x={ctx?.x || 0}
          y={ctx?.y || 0}
          items={[
            ...(onLoadParams ? [{ key: 'load', label: '加载参数' } as MenuItem] : []),
            ...(onLoadSeed ? [{ key: 'loadSeed', label: '只加载种子' } as MenuItem] : []),
            ...(onLoadPrompt ? [{ key: 'loadPrompt', label: '只加载提示词' } as MenuItem] : []),
            ...(onUseAsVibeRef ? [{ key: 'vibeRef', label: '设为氛围迁移参考' } as MenuItem] : []),
            ...(onUseAsPreciseRef ? [{ key: 'preciseRef', label: '设为精准参考' } as MenuItem] : [])
          ]}
          onPick={key => {
            if (ctx) {
              const file = ctx.rec?.images?.[ctx.index]?.file || ctx.rec?.images?.[0]?.file;
              if (key === 'load') onLoadParams?.(ctx.rec, ctx.index);
              else if (key === 'loadSeed') onLoadSeed?.(ctx.rec, ctx.index);
              else if (key === 'loadPrompt') onLoadPrompt?.(ctx.rec, ctx.index);
              else if (key === 'vibeRef' && file) onUseAsVibeRef?.(file);
              else if (key === 'preciseRef' && file) onUseAsPreciseRef?.(file);
            }
            setCtx(null);
          }}
          onClose={() => setCtx(null)}
        />
      )}
    </section>
  );
}
