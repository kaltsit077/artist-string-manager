import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Check, CheckSquare, CornerUpRight, FolderOpen, ImageOff, Loader2, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { deleteHistoryImage, deleteHistoryImages, imageCountOf } from '../../lib/gen-history';
import { onHistoryChanged } from '../../lib/history-bus';
import { PAGE_SIZE, pageCountOf } from '../../lib/pagination';
import { ArchiveDialog } from '../archive/ArchiveDialog';
import { confirmAction } from '../ui/Confirm';
import { Modal } from '../ui/Modal';
import { Pager } from '../ui/Pager';

// 历史模块：全部生成图分页铺开，点开才解析 PNG 元数据。
// 三条约束写在实现里：
//   1) 网格只用主进程生成的长边 420 缩略图（原图 1024² 起步，一页几十张会把界面拖卡）；
//   2) 解析是懒的——不进弹层不发 png:read，一次只挂当前页的缩略图；
//   3) 不留悬挂回调——每次开关弹层换一个 reqId，晚到的结果直接丢弃。

type Item = { rec: any; img: any };
type MetaState =
  | { status: 'loading' }
  | { status: 'done'; data: any }
  | { status: 'error'; message: string };

const dayOf = (rec: any) => String(rec?.createdAt || '').slice(0, 10) || '未知日期';
const seedOf = (item: Item) => item.img?.seed ?? item.rec?.params?.seed ?? null;
/** 一张图的唯一标识：同一张图不会同时出现在两条记录里，但记录号 + 文件名才是稳定键。 */
const keyOf = (item: Item) => `${item.rec?.id}::${item.img?.file ?? ''}`;

// 缩略图按相对路径缓存：翻页回来不重复请求，也不重复占内存（只存地址）。
const thumbDone = new Map<string, string | null>();
const thumbPending = new Map<string, Promise<string | null>>();
function loadThumb(rel: string): Promise<string | null> {
  if (thumbDone.has(rel)) return Promise.resolve(thumbDone.get(rel) ?? null);
  const running = thumbPending.get(rel);
  if (running) return running;
  const api = getApi();
  const task = (api ? api.genThumb(rel) : Promise.resolve(null))
    .then(url => { thumbDone.set(rel, url); thumbPending.delete(rel); return url; })
    .catch(() => { thumbDone.set(rel, null); thumbPending.delete(rel); return null; });
  thumbPending.set(rel, task);
  return task;
}

function Thumb({ rel, alt }: { rel: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(() => thumbDone.get(rel) ?? null);
  const [settled, setSettled] = useState(() => thumbDone.has(rel));
  useEffect(() => {
    let alive = true;
    setSettled(thumbDone.has(rel));
    setSrc(thumbDone.get(rel) ?? null);
    void loadThumb(rel).then(url => { if (alive) { setSrc(url); setSettled(true); } });
    return () => { alive = false; };
  }, [rel]);
  if (!settled) return <span className="hv-card-wait"><Loader2 size={15} className="hv-spin" /></span>;
  if (!src) return <span className="hv-card-wait"><ImageOff size={15} /></span>;
  return <img src={src} alt={alt} loading="lazy" decoding="async" draggable={false} />;
}

export function HistoryView({ onApply }: { onApply?: (payload: { prompt: string; negative: string; params: Record<string, any> }) => void }) {
  const api = getApi();
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [model, setModel] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Item | null>(null);
  // 归档弹层与生图页共用同一组件；这里只负责把历史记录那一张图递过去。
  const [archiveTarget, setArchiveTarget] = useState<Item | null>(null);
  const [meta, setMeta] = useState<MetaState | null>(null);
  // 只在弹层打开时自增；晚到的解析结果对不上号就丢掉。
  const reqId = useRef(0);
  // 多选批量删除：picked 跨页累积（翻页不清），退出多选或删完即清空。
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [removing, setRemoving] = useState(false);

  const load = async () => {
    if (!api) return;
    setLoading(true);
    setError('');
    try {
      const list = await api.genHistory();
      setRecords(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [api]);
  // 生图页写完历史会广播：历史页开着时也同步刷新，不用手动点刷新。
  useEffect(() => onHistoryChanged(() => { void load(); }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const items = useMemo<Item[]>(
    () => records
      .filter(rec => !rec.trashed)
      .flatMap(rec => (Array.isArray(rec.images) ? rec.images : []).map((img: any) => ({ rec, img })))
      .sort((a, b) => String(b.rec.id || '').localeCompare(String(a.rec.id || ''))),
    [records]
  );
  const models = useMemo(
    () => [...new Set(records.map(rec => String(rec.model || '').trim()).filter(Boolean))],
    [records]
  );
  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return items.filter(item =>
      (!model || String(item.rec.model || '') === model)
      && (!q || `${item.rec.prompt || ''} ${item.rec.negative || ''} ${item.rec.group || ''} ${item.rec.id || ''}`
        .toLocaleLowerCase().includes(q)));
  }, [items, model, query]);

  // 历史页是浏览视图：空列表也要显示第 1 页，故对 0 取 1。
  const pageCount = Math.max(1, pageCountOf(shown.length));
  const current = Math.min(page, pageCount);
  const paged = useMemo(
    () => shown.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE),
    [shown, current]
  );
  // 换筛选条件回到第一页，避免停在一个已经越界的页码上。
  useEffect(() => { setPage(1); }, [query, model]);

  // 弹层打开后才解析；关掉就作废进行中的请求，不把结果写回已卸载的界面。
  useEffect(() => {
    const abs = open?.img?.abs;
    if (!abs) { setMeta(null); return; }
    const id = ++reqId.current;
    setMeta({ status: 'loading' });
    if (!api) { setMeta({ status: 'error', message: '主进程接口不可用' }); return; }
    api.pngRead(abs)
      .then(data => { if (reqId.current === id) setMeta({ status: 'done', data }); })
      .catch((err: any) => { if (reqId.current === id) setMeta({ status: 'error', message: String(err?.message || err) }); });
    return () => { reqId.current += 1; };
  }, [open?.img?.abs, api]);

  const order = open ? shown.findIndex(item => item.img === open.img) : -1;
  const step = (delta: number) => {
    if (order < 0) return;
    const next = shown[order + delta];
    if (next) setOpen(next);
  };

  // 删除一张图：与生图「历史与素材」右键菜单是同一个实现（`lib/gen-history.ts`）。
  // 单图记录走「整条移入回收站」，文件保留，生图的回收站还能恢复。
  const remove = async (item: Item) => {
    if (!api) return;
    const total = imageCountOf(item.rec);
    if (!await confirmAction({
      title: '删除这张图片',
      message: total <= 1
        ? '这条记录只有这一张图，会整条移入回收站（图片文件保留，可在生图页的回收站恢复）。'
        : `删除这张图片？记录保留其余 ${total - 1} 张，这张的文件移入回收站目录。`,
      confirmText: total <= 1 ? '移入回收站' : '删除图片',
      danger: true
    })) return;
    const next = await deleteHistoryImage(records, item.rec.id, item.img.file);
    setRecords(next);
    // 弹层正开着这张图：删掉就关掉，别让弹层停在一张已经不存在的图上。
    if (open && String(open.rec.id) === String(item.rec.id) && open.img.file === item.img.file) setOpen(null);
  };

  // 多选：进入/退出都清空勾选——两种模式操作的对象不同，留着上一次的勾选容易误删。
  const togglePicking = () => {
    if (!picking) setOpen(null);
    setPicking(!picking);
    setPicked(new Set());
  };

  const togglePick = (item: Item) => setPicked(old => {
    const next = new Set(old);
    const key = keyOf(item);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const selectPage = () => setPicked(old => {
    const next = new Set(old);
    paged.forEach(item => next.add(keyOf(item)));
    return next;
  });

  // 批量删除一次写盘；「整条进回收站」还是「只移走这几张文件」由 `lib/gen-history.ts` 判定，
  // 这里只负责把后果说准：几条记录会整条消失、几张只是文件被移走。
  const removePicked = async () => {
    if (!api || !picked.size || removing) return;
    const chosen = items.filter(item => picked.has(keyOf(item)));
    if (!chosen.length) { setPicked(new Set()); return; }

    const byRecord = new Map<string, { count: number; total: number }>();
    chosen.forEach(item => {
      const id = String(item.rec.id);
      const entry = byRecord.get(id) ?? { count: 0, total: imageCountOf(item.rec) };
      entry.count += 1;
      byRecord.set(id, entry);
    });
    let wholeRecords = 0;
    let wholeImages = 0;
    byRecord.forEach(entry => {
      if (entry.count >= entry.total) { wholeRecords += 1; wholeImages += entry.total; }
    });
    const movedFiles = chosen.length - wholeImages;
    const message = movedFiles === 0
      ? `选中的 ${chosen.length} 张覆盖了 ${wholeRecords} 条记录的全部图片，这些记录会整条移入回收站（图片文件保留，可在生图页的回收站恢复）。`
      : wholeImages === 0
        ? `删除选中的 ${chosen.length} 张图片？文件移到回收站目录，记录保留其余图片。`
        : `删除选中的 ${chosen.length} 张图片？其中 ${wholeRecords} 条记录的全部图片都被选中，会整条移入回收站；其余 ${movedFiles} 张的文件移到回收站目录。`;
    if (!await confirmAction({
      title: `删除 ${chosen.length} 张图片`,
      message,
      confirmText: `删除 ${chosen.length} 张`,
      danger: true
    })) return;

    setRemoving(true);
    try {
      const openRemoved = open ? chosen.some(item => item.img === open.img) : false;
      const next = await deleteHistoryImages(records, chosen.map(item => ({ recordId: item.rec.id, file: item.img.file })));
      setRecords(next);
      setPicked(new Set());
      setPicking(false);
      if (openRemoved) setOpen(null);
    } finally {
      setRemoving(false);
    }
  };

  const parsed = meta?.status === 'done' ? meta.data : null;
  const prompt = String(parsed?.prompt || open?.rec?.prompt || '');
  const negative = String(parsed?.negative || open?.rec?.negative || '');
  const p = open?.rec?.params || {};
  const params = parsed?.meta?.steps
    ? [`${parsed.meta.steps} 步`, parsed.meta.sampler, parsed.meta.scale ? `CFG ${parsed.meta.scale}` : '', parsed.meta.model].filter(Boolean).join(' · ')
    : [p.steps ? `${p.steps} 步` : '', p.sampler, p.scale ? `CFG ${p.scale}` : '', p.width && p.height ? `${p.width}×${p.height}` : '', open?.rec?.model].filter(Boolean).join(' · ');

  return (
    <div className="hv-view">
      <header className="hv-head">
        <div className="hv-title">
          <h2>历史生图</h2>
          <span className="muted small-text">{shown.length} / {items.length} 张</span>
        </div>
        <div className="hv-filters">
          <label className="hv-search">
            <Search size={13} />
            <input
              type="search"
              className="search-input"
              value={query}
              placeholder="搜提示词、分组或记录号…"
              onChange={event => setQuery(event.target.value)}
            />
          </label>
          <select className="hv-select" value={model} onChange={event => setModel(event.target.value)} aria-label="按模型筛选">
            <option value="">全部模型</option>
            {models.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <button type="button" className="ghost small" onClick={() => { void load(); }} disabled={loading}>
            <RefreshCw size={13} /> 刷新
          </button>
          <button type="button" className="ghost small" onClick={() => { void api?.genOpenFolder(); }}>
            <FolderOpen size={13} /> 目录
          </button>
          <button type="button" className={`ghost small${picking ? ' is-active' : ''}`} aria-pressed={picking}
            title={picking ? '退出多选' : '多选删除'} disabled={!items.length && !picking}
            onClick={togglePicking}>
            {picking ? <X size={13} /> : <CheckSquare size={13} />} {picking ? '退出多选' : '选择'}
          </button>
        </div>
      </header>

      {picking && (
        <div className="hv-batch">
          <span className="hv-batch-count">已选 <b>{picked.size}</b> 张</span>
          <div className="hv-batch-actions">
            <button type="button" className="ghost small" onClick={selectPage} disabled={!paged.length}>全选本页</button>
            <button type="button" className="ghost small" onClick={() => setPicked(new Set())} disabled={!picked.size}>清空</button>
            <button type="button" className="danger small" onClick={() => { void removePicked(); }} disabled={!picked.size || removing}>
              {removing ? <Loader2 size={13} className="hv-spin" /> : <Trash2 size={13} />} 删除选中
            </button>
          </div>
        </div>
      )}

      {loading && <div className="hv-state"><Loader2 size={18} className="hv-spin" /><span>正在读取历史…</span></div>}
      {!loading && error && <div className="hv-state is-error"><span>读取失败：{error}</span></div>}
      {!loading && !error && shown.length === 0 && (
        <div className="hv-state"><ImageOff size={18} /><span>{items.length ? '没有匹配的图片' : '还没有生成过图片'}</span></div>
      )}

      {!loading && !error && shown.length > 0 && (
        <>
          <div className="hv-grid">
            {paged.map(item => {
              const checked = picked.has(keyOf(item));
              // 多选模式下点卡片是勾选，不再打开预览——否则「选中」和「看大图」抢同一次点击。
              const activate = () => { if (picking) togglePick(item); else setOpen(item); };
              return (
                <div
                  key={`${item.rec.id}-${item.img.file}`}
                  className={`hv-card${picking ? ' is-picking' : ''}${checked ? ' is-picked' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={picking ? checked : undefined}
                  title={picking ? `${checked ? '取消选择' : '选择'}这张图　${dayOf(item.rec)} · ${item.rec.model || ''}` : `${dayOf(item.rec)} · ${item.rec.model || ''}`}
                  onClick={activate}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } }}
                >
                  <Thumb rel={item.img.file} alt={item.img.file} />
                  {item.rec.archive && !picking && <span className="hv-archived" title="已归档到词库">已归档</span>}
                  {/* 两种模式各留一个删除入口：多选时用左上角勾选 + 批量条，单张时用右上角圆按钮。 */}
                  {picking
                    ? <span className="hv-card-check" aria-hidden="true">{checked && <Check size={13} />}</span>
                    : <button type="button" className="hv-card-del" title="删除这张图片" aria-label="删除这张图片"
                      onClick={event => { event.stopPropagation(); void remove(item); }}>
                      <Trash2 size={13} />
                    </button>}
                  <span className="hv-card-foot">
                    <span className="hv-card-day">{dayOf(item.rec)}</span>
                    {seedOf(item) != null && <span className="hv-card-seed">seed {seedOf(item)}</span>}
                  </span>
                </div>
              );
            })}
          </div>

          <Pager
            page={current}
            pageCount={pageCount}
            canNext={current < pageCount}
            label="翻页"
            onPage={setPage}
          />
        </>
      )}

      <Modal
        open={Boolean(open)}
        size="wide"
        title={`图片元数据 · ${open?.img?.file || ''}`}
        subtitle={open ? `${dayOf(open.rec)} · ${open.rec.model || '未知模型'} · ${open.rec.id}` : ''}
        onClose={() => setOpen(null)}
        footer={(
          <>
            <button type="button" className="ghost" disabled={order <= 0} onClick={() => step(-1)}>
              <ChevronLeft size={14} /> 上一张
            </button>
            <button type="button" className="ghost" disabled={order < 0 || order >= shown.length - 1} onClick={() => step(1)}>
              下一张 <ChevronRight size={14} />
            </button>
            <span className="grow" />
            {open && (
              <button type="button" className="primary" onClick={() => setArchiveTarget(open)} title="归档到词库">
                归档
              </button>
            )}
            <button type="button" className="ghost" disabled={!prompt} onClick={() => { if (prompt) void api?.copy(prompt); }}>
              复制正面
            </button>
            <button type="button" className="ghost" disabled={!negative} onClick={() => { if (negative) void api?.copy(negative); }}>
              复制负面
            </button>
            {onApply && (
              <button
                type="button"
                className="primary"
                disabled={!prompt}
                onClick={() => onApply({
                  prompt,
                  negative,
                  params: {
                    steps: parsed?.meta?.steps ?? p.steps,
                    scale: parsed?.meta?.scale ?? p.scale,
                    seed: open ? seedOf(open) ?? undefined : undefined,
                    sampler: parsed?.meta?.sampler ?? p.sampler,
                    model: parsed?.meta?.model || open?.rec?.model
                  }
                })}
              >
                <CornerUpRight size={13} /> 应用到生图
              </button>
            )}
            <button type="button" className="ghost" onClick={() => { if (open?.img?.file) void api?.genShowInFolder(open.img.file); }}>
              <FolderOpen size={13} /> 打开所在文件夹
            </button>
          </>
        )}
      >
        {open && (
          <div className="hv-detail">
            <div className="hv-figure">
              <img src={open.img.url} alt={open.img.file} />
            </div>
            <div className="hv-meta">
              <div className="hv-meta-line">
                {meta?.status === 'loading' && <span className="hv-parsing"><Loader2 size={13} className="hv-spin" /> 正在解析 PNG 元数据…</span>}
                {meta?.status === 'done' && <span className="muted small-text">来源：{parsed?.source === 'nai' ? 'NovelAI' : parsed?.source === 'a1111' ? 'Stable Diffusion WebUI' : parsed?.source || 'PNG 文本块'}</span>}
                {meta?.status === 'error' && <span className="hv-warn">这张 PNG 没有可读提示词，下面是生成记录里的数据</span>}
              </div>
              <p className="hv-meta-label">正面提示词</p>
              <pre className="hv-pre">{prompt || '—'}</pre>
              {negative && <><p className="hv-meta-label">负面提示词</p><pre className="hv-pre">{negative}</pre></>}
              <p className="hv-meta-label">参数</p>
              <p className="hv-meta-value">{params || '—'}</p>
              <p className="hv-meta-label">记录</p>
              <ul className="hv-facts">
                <li><span>时间</span><b>{open.rec.createdAt || '—'}</b></li>
                <li><span>模型</span><b>{open.rec.model || '—'}</b></li>
                <li><span>seed</span><b>{seedOf(open) ?? '—'}</b></li>
                <li><span>分组</span><b>{open.rec.group || '未分组'}</b></li>
                <li><span>文件</span><b title={open.img.file}>{open.img.file}</b></li>
              </ul>
            </div>
          </div>
        )}
      </Modal>

      <ArchiveDialog
        open={Boolean(archiveTarget)}
        record={archiveTarget?.rec || null}
        image={archiveTarget ? {
          file: archiveTarget.img.file || '', url: archiveTarget.img.url || '', abs: archiveTarget.img.abs || ''
        } : null}
        onClose={() => setArchiveTarget(null)}
        onArchived={() => { void load(); }}
      />
    </div>
  );
}
