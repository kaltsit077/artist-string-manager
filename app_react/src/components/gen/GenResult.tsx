import { useEffect, useMemo, useState } from 'react';
import { Check, Star } from 'lucide-react';
import { useIncremental } from '../../lib/incremental';
import { ContextMenu, Modal, type MenuItem } from '../ui/Modal';
import { confirmAction } from '../ui/Confirm';
import { GenThumb } from '../ui/GenThumb';
import { SearchSelect } from '../ui/SearchSelect';
import { VersionLine } from './VersionLine';
import { BranchMap } from './BranchMap';
import { VersionCompare } from './VersionCompare';
import { historyCost } from '../../lib/gen-cost';

const UNGROUPED = '未分组';
const groupOf = (record: any) => String(record?.group || '').trim() || UNGROUPED;
const dayOf = (record: any) => String(record?.createdAt || '').slice(0, 10) || '未知日期';

type CardItem = { rec: any; img: any; index: number };

// 历史与素材：日期/分组筛选 + 两列卡片网格。
// 一张图一张卡；分组、收藏、删除按「记录」联动。悬浮出分组下拉，右键出操作菜单。
// 列表只渲染前 60 张，滚到底部哨兵再追加；缩略图走主进程 420px 缓存（GenThumb），不再直接解码原图。
export function GenResult(props: {
  result: any;
  history: any[];
  loading?: boolean;
  genGroups: string[];
  favorites: string[];
  onDelete: (id: string) => void;
  onTrash: (id: string) => void;
  trash: any[];
  onRestore: (id: string) => void;
  /** 回收站多选：恢复 / 永久删除都一次处理一批，规则与单条相同（一次写盘）。 */
  onRestoreMany: (ids: string[]) => void | Promise<void>;
  onDeleteMany: (ids: string[]) => void | Promise<void>;
  onOpenFolder: () => void;
  /** 在资源管理器里选中某张生成图 */
  onShowInFolder: (file: string) => void;
  onMove: (id: string, group: string) => void;
  onCreateGroup: (name: string) => void;
  onRenameGroup: (from: string, to: string) => void;
  onDeleteGroup: (name: string) => void;
  onUseAsReference: (file: string) => void;
  /** 把这张历史图直接挂成氛围迁移 / 精准参考（与「设为参考图」同一落点：读取原图后进参考模块）。 */
  onUseAsVibeRef?: (file: string) => void;
  onUseAsPreciseRef?: (file: string) => void;
  onToggleFavorite: (id: string) => void;
  onExportZip: (ids: string[]) => void;
  /** 备份导出：items 按勾选先后顺序，主进程编号 001.png… 并去掉导出副本的元数据。 */
  onExportBackup: (items: Array<{ id: string; file: string }>, mode: 'zip' | 'folder') => void;
  onConvertIndex: () => void;
  onShowRecord: (record: any, index: number) => void;
  onCopyImage: (file: string) => void;
  /** 删除这一张图：记录保留其余图片；只剩一张时按「移入回收站」处理，所以单图记录不显示这一项。 */
  onDeleteImage: (record: any, index: number) => void;
  /** 加载这一版参数（含该图的种子），并把下一次生成接到它后面 */
  onLoadParams: (record: any, imageIndex?: number) => void;
  /** 右键菜单紧跟「加载参数」的两个局部回填：只改种子 / 只改提示词 */
  onLoadSeed?: (record: any, imageIndex?: number) => void;
  onLoadPrompt?: (record: any, imageIndex?: number) => void;
  /** 归档这一条生成记录（生成页与历史页共用同一个弹层） */
  onArchive: (record: any, image: { file: string; url: string; abs: string } | null) => void;
  /** 当前接续点，卡片上打标记 */
  lineageParentId?: string;
}) {
  const { result, history, loading, genGroups, favorites, onDelete, onTrash, trash, onRestore, onRestoreMany, onDeleteMany, onOpenFolder, onShowInFolder, onMove,
    onCreateGroup, onRenameGroup, onDeleteGroup, onUseAsReference, onUseAsVibeRef, onUseAsPreciseRef, onToggleFavorite, onExportZip, onExportBackup,
    onConvertIndex, onShowRecord, onCopyImage, onDeleteImage, onLoadParams, onLoadSeed, onLoadPrompt, onArchive, lineageParentId } = props;
  const images = Array.isArray(result?.images) ? result.images : [];

  const [dateFilter, setDateFilter] = useState('');
  const [filter, setFilter] = useState('');
  const [newGroup, setNewGroup] = useState('');
  const [renaming, setRenaming] = useState<{ from: string; value: string } | null>(null);
  const [onlyFav, setOnlyFav] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; rec: any; index: number } | null>(null);
  const [view, setView] = useState<'cards' | 'versions'>('cards');
  const [branchOpen, setBranchOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  // 回收站多选：与历史页同一套形态（勾选行 + 批量条），因为它是同一份记录的另一条出口。
  const [trashPicking, setTrashPicking] = useState(false);
  const [trashPicked, setTrashPicked] = useState<Set<string>>(new Set());
  const [trashBusy, setTrashBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [modelFilter, setModelFilter] = useState('');
  // 备份多选：picked 是卡片键的数组，数组顺序即导出编号顺序（勾选先后）。
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const cardKey = (rec: any, index: number) => `${String(rec.id)}::${index}`;
  const togglePick = (key: string, file?: string) => {
    if (!file) return;
    setPicked(old => old.includes(key) ? old.filter(item => item !== key) : [...old, key]);
  };
  const exitPicking = () => { setPicking(false); setPicked([]); };
  // 换筛选条件就退出多选：卡片换成另一批，留着上一批勾选再导出会张冠李戴。
  useEffect(() => { setPicking(false); setPicked([]); }, [dateFilter, filter, modelFilter, query, onlyFav]);

  const dates = useMemo(
    () => [...new Set(history.map(dayOf))].sort().reverse(),
    [history]
  );
  const models = useMemo(
    () => [...new Set(history.map(rec => String(rec.model || '').trim()).filter(Boolean))],
    [history]
  );
  const filtered = useMemo(
    () => history.filter(rec =>
      (!dateFilter || dayOf(rec) === dateFilter)
      && (!filter || groupOf(rec) === filter)
      && (!modelFilter || String(rec.model || '') === modelFilter)
      && (!query || String(rec.prompt || '').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
      && (!onlyFav || favorites.includes(String(rec.id)))),
    [history, dateFilter, filter, modelFilter, query, favorites, onlyFav]
  );
  // 按图拆卡；没有图片的记录保留一张占位卡，仍可右键/删除。
  const cards = useMemo<CardItem[]>(
    () => filtered.flatMap(rec => (rec.images?.length
      ? rec.images.map((img: any, index: number) => ({ rec, img, index }))
      : [{ rec, img: null, index: 0 }])),
    [filtered]
  );
  const pickedCards = useMemo(() => {
    const map = new Map(cards.map(card => [cardKey(card.rec, card.index), card]));
    return picked.map(key => map.get(key)).filter((card): card is CardItem => Boolean(card?.img?.file));
  }, [picked, cards]);
  const exportBackupPicked = (mode: 'zip' | 'folder') => {
    if (!pickedCards.length) return;
    onExportBackup(pickedCards.map(card => ({ id: String(card.rec.id), file: String(card.img.file) })), mode);
  };
  // 网格与回收站列表都按需增量渲染：历史 1300+ 条时 DOM 与缩略图请求只覆盖当前滚动到的部分。
  const cardsPaged = useIncremental(cards.length, {
    step: 60,
    resetKey: `${dateFilter}|${filter}|${modelFilter}|${query}|${onlyFav ? 1 : 0}|${view}`
  });
  const trashPaged = useIncremental(trash.length, { step: 40, resetKey: `trash|${trashOpen ? 1 : 0}` });
  const filteredIds = useMemo(() => [...new Set(filtered.map(rec => String(rec.id)))], [filtered]);
  const groupIsReal = Boolean(filter) && filter !== UNGROUPED;
  const comparePair = useMemo(() => {
    const list = [...history].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const after = list[0] || null;
    const before = after?.parentId
      ? list.find(rec => String(rec.id) === String(after.parentId)) || null
      : list.find(rec => String(rec.workId || rec.id) === String(after?.workId || after?.id) && String(rec.id) !== String(after?.id)) || null;
    return { before, after };
  }, [history]);

  // 右键菜单只留一个「加载参数」：原来「对照并回填」与「以此版继续」做的是同一件事，
  // 差别只有「先看差异预览」这一步——看差异仍可点图进预览，菜单里不再重复两个入口。
  const menuItems: MenuItem[] = menu ? [
    { key: 'copy', label: '复制图片' },
    { key: 'load', label: '加载参数' },
    ...(onLoadSeed ? [{ key: 'loadSeed', label: '只加载种子' } as MenuItem] : []),
    ...(onLoadPrompt ? [{ key: 'loadPrompt', label: '只加载提示词' } as MenuItem] : []),
    { key: 'archive', label: '归档到词库' },
    { key: 'sep', label: '', separator: true },
    { key: 'ref', label: '设为参考图' },
    ...(onUseAsVibeRef ? [{ key: 'vibeRef', label: '设为氛围迁移参考' } as MenuItem] : []),
    ...(onUseAsPreciseRef ? [{ key: 'preciseRef', label: '设为精准参考' } as MenuItem] : []),
    { key: 'folder', label: '打开所在文件夹', disabled: !menu.rec.images?.[menu.index]?.file },
    { key: 'sep2', label: '', separator: true },
    // 单图记录的「删这张图」和「移入回收站」是同一件事，只留后者，避免两个入口做同一动作。
    ...((menu.rec.images?.length || 0) > 1
      ? [{ key: 'deleteImage', label: '删除这张图片', danger: true } as MenuItem]
      : []),
    { key: 'delete', label: '移入回收站', danger: true }
  ] : [];

  const pickedTrash = useMemo(
    () => trash.filter(rec => trashPicked.has(String(rec.id))),
    [trash, trashPicked]
  );
  // 关闭弹层就退出多选：留着上一次的勾选，下次打开容易误删。
  const closeTrash = () => { setTrashOpen(false); setTrashPicking(false); setTrashPicked(new Set()); };
  const toggleTrashPick = (id: string) => setTrashPicked(old => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const restorePickedTrash = async () => {
    const ids = pickedTrash.map(rec => String(rec.id));
    if (!ids.length || trashBusy) return;
    setTrashBusy(true);
    try {
      await onRestoreMany(ids);
      setTrashPicking(false);
      setTrashPicked(new Set());
    } finally { setTrashBusy(false); }
  };
  // 永久删除会连图片文件一起删，必须逐条说清「几条、不可恢复」再执行。
  const deletePickedTrash = async () => {
    const ids = pickedTrash.map(rec => String(rec.id));
    if (!ids.length || trashBusy) return;
    if (!await confirmAction({
      title: `永久删除 ${ids.length} 条记录`,
      message: `选中的 ${ids.length} 条记录及其生成图片会被永久删除，无法恢复。`,
      confirmText: `永久删除 ${ids.length} 条`,
      danger: true
    })) return;
    setTrashBusy(true);
    try {
      await onDeleteMany(ids);
      setTrashPicking(false);
      setTrashPicked(new Set());
    } finally { setTrashBusy(false); }
  };

  const onMenuPick = (key: string) => {
    const ctx = menu;
    setMenu(null);
    if (!ctx) return;
    const { rec, index } = ctx;
    if (key === 'copy') { const rel = rec.images?.[index]?.file; if (rel) onCopyImage(rel); }
    else if (key === 'load') onLoadParams(rec, index);
    else if (key === 'loadSeed') onLoadSeed?.(rec, index);
    else if (key === 'loadPrompt') onLoadPrompt?.(rec, index);
    else if (key === 'archive') {
      const img = rec.images?.[index];
      onArchive(rec, img ? { file: img.file || '', url: img.url || '', abs: img.abs || '' } : null);
    }
    else if (key === 'ref') { const img = rec.images?.[index] || rec.images?.[0]; if (img?.file) onUseAsReference(img.file); }
    else if (key === 'vibeRef') { const img = rec.images?.[index] || rec.images?.[0]; if (img?.file) onUseAsVibeRef?.(img.file); }
    else if (key === 'preciseRef') { const img = rec.images?.[index] || rec.images?.[0]; if (img?.file) onUseAsPreciseRef?.(img.file); }
    else if (key === 'folder') { const rel = rec.images?.[index]?.file; if (rel) onShowInFolder(rel); }
    else if (key === 'deleteImage') onDeleteImage(rec, index);
    else if (key === 'delete') onTrash(rec.id);
  };

  return (
    <section className="result">
      <header className="result-head">
        <h2>历史与素材（{filtered.length} 条{loading ? ' · 读取中…' : ''}）</h2>
        <div className="inline-actions">
          <button type="button" className={`mini${view === 'cards' ? ' is-active' : ''}`} onClick={() => setView('cards')}>图片</button>
          <button type="button" className={`mini${view === 'versions' ? ' is-active' : ''}`} onClick={() => setView('versions')}>版本线</button>
          <button type="button" className="mini" onClick={() => setBranchOpen(true)}>分支总览</button>
          <button type="button" className="mini" disabled={!comparePair.before} onClick={() => setCompareOpen(true)}>对比</button>
          <button type="button" className="mini" onClick={onConvertIndex}>恢复转换图片索引</button>
          <button type="button" className="mini" onClick={onOpenFolder}>打开目录</button>
        </div>
      </header>

      {images.length > 0 && (
        <div className="result-strip">
          <span className="muted small-text">本次生成 {images.length} 张</span>
          <div className="result-grid">
            {images.map((img: any, index: number) => (
              <div key={img.file} className="shot-wrap">
                <button type="button" className="shot as-button" onClick={() => onShowRecord(result, index)} title="放大预览">
                  <img src={img.url} alt={img.file} loading="lazy" />
                </button>
                <button type="button" className="shot-archive" title="归档到词库"
                  onClick={() => onArchive(result, { file: img.file || '', url: img.url || '', abs: img.abs || '' })}>
                  归档
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="history-filter-row">
        {/* 原生 select 的弹层由系统绘制，既不认字体令牌也不随画布缩放；统一走 portal 到 body 的 SearchSelect。 */}
        <SearchSelect className="group-filter" searchable={false} ariaLabel="按日期筛选"
          value={dateFilter} onChange={setDateFilter} placeholder="全部日期"
          options={[{ key: '', label: '全部日期' }, ...dates.map(day => ({ key: day, label: day }))]} />
        <SearchSelect className="group-filter" searchable={false} ariaLabel="按分组筛选"
          value={filter} onChange={setFilter} placeholder="全部分组"
          options={[{ key: '', label: '全部分组' }, { key: UNGROUPED, label: UNGROUPED }, ...genGroups.map(name => ({ key: name, label: name }))]} />
        <SearchSelect className="group-filter" searchable={false} ariaLabel="按模型筛选"
          value={modelFilter} onChange={setModelFilter} placeholder="全部模型"
          options={[{ key: '', label: '全部模型' }, ...models.map(model => ({ key: model, label: model }))]} />
        <button type="button" className={`mini${onlyFav ? ' is-active' : ''}`} onClick={() => setOnlyFav(prev => !prev)}>收藏</button>
      </div>
      <div className="history-group-create">
        <input className="new-group-input" value={query} aria-label="按 Tag 或提示词搜索"
          placeholder="按 Tag / 提示词搜索" onChange={e => setQuery(e.target.value)} />
        <button type="button" className="mini" onClick={() => setTrashOpen(true)}>回收站 {trash.length || ''}</button>
      </div>

      <div className="history-group-create">
        <input className="new-group-input" value={newGroup} placeholder="新建分组名"
          onChange={e => setNewGroup(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { onCreateGroup(newGroup); setNewGroup(''); } }} />
        <button type="button" className="mini" onClick={() => { onCreateGroup(newGroup); setNewGroup(''); }}>创建</button>
      </div>

      <div className="history-toolbar">
        <button type="button" className="mini" disabled={!filteredIds.length} onClick={() => onExportZip(filteredIds)}>导出 ZIP</button>
        <button type="button" className={`mini${picking ? ' is-active' : ''}`} onClick={picking ? exitPicking : () => { setPicking(true); setPicked([]); }}>
          {picking ? '退出多选' : '选择'}
        </button>
        <button type="button" className="mini" disabled={!groupIsReal} onClick={() => setRenaming({ from: filter, value: filter })}>重命名</button>
        <button type="button" className="mini danger" disabled={!groupIsReal} onClick={() => onDeleteGroup(filter)}>删除</button>
        <span className="grow" />
        <span className="muted small-text">{dateFilter || '全部日期'} · {filter || '全部分组'} · {cards.length} 张</span>
      </div>

      {picking && view === 'cards' && (
        <div className="trash-batch">
          <span className="trash-batch-count">已选 <b>{picked.length}</b> 张</span>
          <div className="trash-batch-actions">
            <button type="button" className="mini" disabled={!cards.some(card => card.img?.file)}
              onClick={() => setPicked(old => {
                const exists = new Set(old);
                const rest = cards.filter(card => card.img?.file).map(card => cardKey(card.rec, card.index)).filter(key => !exists.has(key));
                return [...old, ...rest];
              })}>全选</button>
            <button type="button" className="mini" disabled={!picked.length} onClick={() => setPicked([])}>清空</button>
            <button type="button" className="mini" disabled={!pickedCards.length} onClick={() => exportBackupPicked('zip')}>导出备份 ZIP</button>
            <button type="button" className="mini" disabled={!pickedCards.length} onClick={() => exportBackupPicked('folder')}>导出到文件夹</button>
            <button type="button" className="mini" onClick={exitPicking}>退出多选</button>
          </div>
        </div>
      )}

      {renaming && (
        <div className="history-rename">
          <input value={renaming.value} autoFocus onChange={e => setRenaming({ from: renaming.from, value: e.target.value })}
            onKeyDown={e => {
              if (e.key === 'Enter') { onRenameGroup(renaming.from, renaming.value); setRenaming(null); }
              if (e.key === 'Escape') setRenaming(null);
            }} />
          <button type="button" className="mini" onClick={() => { onRenameGroup(renaming.from, renaming.value); setRenaming(null); }}>保存</button>
          <button type="button" className="mini" onClick={() => setRenaming(null)}>取消</button>
        </div>
      )}

      {view === 'versions' ? (
        <VersionLine history={history} currentId={lineageParentId}
          onSelect={rec => onShowRecord(rec, 0)} onLoadParams={onLoadParams} />
      ) : <>
        <div className="history-grid">
          {cards.slice(0, cardsPaged.count).map(({ rec, img, index }) => {
            const id = String(rec.id);
            const fav = favorites.includes(id);
            const group = groupOf(rec);
            const multi = (rec.images?.length || 0) > 1;
            const key = cardKey(rec, index);
            const pickOrder = picked.indexOf(key);
            const costView = historyCost(rec);
            return (
              <article
                key={`${id}-${index}`}
                className={`history-card${lineageParentId === id ? ' is-parent' : ''}${picking ? ' is-picking' : ''}${pickOrder >= 0 ? ' is-picked' : ''}`}
                title={rec.prompt || ''}
                onContextMenu={event => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, rec, index });
                }}
              >
                <button type="button" className="history-card-img"
                  onClick={() => { if (picking) togglePick(key, img?.file); else onShowRecord(rec, index); }}
                  title={picking ? (pickOrder >= 0 ? '取消选择' : '选择这张图') : '放大预览'}>
                  {img?.file
                    ? <GenThumb rel={img.file} alt={id} waitClassName="no-thumb" />
                    : <span className="no-thumb">无图</span>}
                  {multi && !picking && <span className="history-card-multi">{index + 1}/{(rec.images?.length || 0)}</span>}
                  {rec.archive && !picking && <span className="history-card-archived" title="已归档到词库">已归档</span>}
                  {costView && !picking && <span className={`history-card-cost is-${costView.kind}`} title={costView.title}>
                    {costView.kind === 'measured' ? `−${costView.measured}` : `异动 −${costView.anomaly}`}
                  </span>}
                  {picking && <span className="history-card-pick" aria-hidden="true">{pickOrder >= 0 ? pickOrder + 1 : ''}</span>}
                </button>
                {/* 星标直接收藏：点图进预览、点星收藏，两件事都在卡片上完成；多选时只做勾选。 */}
                {!picking && <button type="button" className={`history-card-fav${fav ? ' is-on' : ''}`}
                  aria-label={fav ? '取消收藏' : '收藏图片'}
                  aria-pressed={fav}
                  title={fav ? '取消收藏' : '收藏图片'}
                  onClick={event => { event.stopPropagation(); onToggleFavorite(id); }}>
                  <Star size={13} fill={fav ? 'currentColor' : 'none'} strokeWidth={1.9}/>
                </button>}
                <div className="history-card-foot">
                  <span className="history-card-model" title={rec.model || ''}>
                    {rec.number ? `第 ${rec.number} 版 · ` : ''}{rec.model || '—'}
                  </span>
                  {!picking && <div className="history-card-group-wrap" onClick={event => event.stopPropagation()}>
                    <SearchSelect className="history-card-group" searchable={false} ariaLabel="移动到分组"
                      value={group === UNGROUPED ? '' : group} key={id}
                      onChange={key => onMove(rec.id, key)} placeholder={UNGROUPED}
                      options={[{ key: '', label: UNGROUPED }, ...genGroups.map(name => ({ key: name, label: name }))]} />
                  </div>}
                </div>
              </article>
            );
          })}
          {!cards.length && <p className="empty">{loading ? '正在读取历史…' : '暂无历史记录'}</p>}
        </div>
        {cardsPaged.hasMore && (
          <div className="gen-list-more" ref={cardsPaged.sentinelRef}>
            <button type="button" className="mini" onClick={cardsPaged.loadMore}>
              加载更多（还有 {cards.length - cardsPaged.count} 张）
            </button>
          </div>
        )}
      </>}

      <Modal open={trashOpen} title="回收站" subtitle="移入回收站的记录仍保留图片，恢复后可继续生成" size="md"
        onClose={closeTrash} footer={<button type="button" className="primary" onClick={closeTrash}>完成</button>}>
        {trash.length ? (
          <>
            <div className="trash-batch">
              <span className="trash-batch-count">
                共 {trash.length} 条{trashPicking ? <> · 已选 <b>{pickedTrash.length}</b> 条</> : null}
              </span>
              <div className="trash-batch-actions">
                {trashPicking ? (
                  <>
                    <button type="button" className="mini" onClick={() => setTrashPicked(new Set(trash.map(rec => String(rec.id))))}>全选</button>
                    <button type="button" className="mini" disabled={!pickedTrash.length} onClick={() => setTrashPicked(new Set())}>清空</button>
                    <button type="button" className="mini" disabled={!pickedTrash.length || trashBusy} onClick={() => void restorePickedTrash()}>恢复选中</button>
                    <button type="button" className="mini danger" disabled={!pickedTrash.length || trashBusy} onClick={() => void deletePickedTrash()}>永久删除</button>
                    <button type="button" className="mini" onClick={() => { setTrashPicking(false); setTrashPicked(new Set()); }}>退出多选</button>
                  </>
                ) : <button type="button" className="mini" onClick={() => { setTrashPicking(true); setTrashPicked(new Set()); }}>选择</button>}
              </div>
            </div>
            <div className="trash-list">
              {trash.slice(0, trashPaged.count).map(rec => {
                const id = String(rec.id);
                const picked = trashPicked.has(id);
                return (
                  <div key={id} className={`trash-row${trashPicking ? ' is-picking' : ''}${picked ? ' is-picked' : ''}`}
                    onClick={trashPicking ? () => toggleTrashPick(id) : undefined}>
                    {trashPicking && <span className="trash-check" aria-hidden="true">{picked && <Check size={13} />}</span>}
                    <span className="trash-thumb">{rec.images?.[0]?.file
                      ? <GenThumb rel={rec.images[0].file} alt="" waitClassName="no-thumb" /> : <span>—</span>}</span>
                    <span className="trash-main"><strong>第 {Number(rec.number || 0)} 版</strong>
                      <small>{String(rec.createdAt || '')} · {String(rec.model || '')}</small></span>
                    {/* 多选时单行按钮退场：这一行的点击已经在做「勾选」，两个动作不挤在同一行。 */}
                    {!trashPicking && <>
                      <button type="button" className="mini" onClick={() => onRestore(rec.id)}>恢复</button>
                      <button type="button" className="mini danger" onClick={() => onDelete(rec.id)}>永久删除</button>
                    </>}
                  </div>
                );
              })}
              {trashPaged.hasMore && (
                <div className="gen-list-more" ref={trashPaged.sentinelRef}>
                  <button type="button" className="mini" onClick={trashPaged.loadMore}>
                    加载更多（还有 {trash.length - trashPaged.count} 条）
                  </button>
                </div>
              )}
            </div>
          </>
        ) : <p className="empty">回收站是空的。</p>}
      </Modal>

      <BranchMap open={branchOpen} history={history} currentId={lineageParentId}
        onClose={() => setBranchOpen(false)} onSelect={rec => onShowRecord(rec, 0)} />
      <VersionCompare open={compareOpen} before={comparePair.before} after={comparePair.after}
        onClose={() => setCompareOpen(false)} />

      <ContextMenu
        open={Boolean(menu)}
        x={menu?.x || 0}
        y={menu?.y || 0}
        items={menuItems}
        onPick={onMenuPick}
        onClose={() => setMenu(null)}
      />
    </section>
  );
}
