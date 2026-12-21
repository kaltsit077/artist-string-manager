import type { MouseEvent } from 'react';
import { useIncremental } from '../../lib/incremental';
import { GenThumb } from '../ui/GenThumb';
import { COMIC_HISTORY_MIME } from './useComicShared';
import type { ComicHistoryImage } from './history';

/**
 * 生成历史缩略图长列：三个工具左栏共用这一份。
 * 单列竖向排列、整列由左栏自己滚动（不折成网格、也不分页截断），
 * 每项是「缩略图 + 名称」，名称不再压在图面上；漫画卡额外允许拖到头像上选图。
 *
 * 性能约束（2026-12-16）：
 * - 只在可见工具里渲染（active=false 时列表留空，三个常驻工具不再各挂一份 1375 项 DOM）；
 * - 先铺 60 项，滚到底部哨兵再追加下一批；
 * - 缩略图走 GenThumb（主进程 420px 缓存），不再把 2.4GB 原图直接交给 <img>。
 */
export function HistoryList({ items, onPick, onMenu, picked, draggable = false, title, active = true, emptyText = '暂无生成历史图片', resetKey = '' }: {
  items: ComicHistoryImage[];
  onPick: (file: string) => void;
  onMenu?: (event: MouseEvent, file: string) => void;
  /** 需要「点选切换、统一添加」的入口（图片创作）：传入已选文件（按点选先后），缩略图标出序号与选中态。 */
  picked?: string[];
  /** 漫画卡要把缩略图拖到头像上选图；其余两处不需要。 */
  draggable?: boolean;
  title?: (item: ComicHistoryImage) => string;
  /** 所属工具当前是否可见：不可见时不渲染任何项，也不触发缩略图请求。 */
  active?: boolean;
  /** 列表为空时的提示（按日期筛选无结果时由调用方换成对应的说法）。 */
  emptyText?: string;
  /** 日期等外部筛选条件：变化后回到首批 60 项，不继承上一批滚出来的可见条数。 */
  resetKey?: string;
}) {
  const paged = useIncremental(active ? items.length : 0, { step: 60, resetKey: `${resetKey}|${active ? 'shown' : 'hidden'}` });
  return <div className="comic-history-list">
    {active && items.slice(0, paged.count).map(item => {
      const pickIndex = picked ? picked.indexOf(item.file) : -1;
      return <button type="button" key={item.key}
        className={`comic-history-tile${pickIndex >= 0 ? ' is-picked' : ''}`}
        title={title ? title(item) : item.label}
        aria-pressed={picked ? pickIndex >= 0 : undefined}
        onClick={() => onPick(item.file)}
        draggable={draggable}
        onDragStart={draggable ? event => {
          event.dataTransfer.setData(COMIC_HISTORY_MIME, item.file);
          event.dataTransfer.effectAllowed = 'copy';
        } : undefined}
        onContextMenu={onMenu ? event => onMenu(event, item.file) : undefined}>
        <GenThumb rel={item.file} alt={item.label} waitClassName="comic-history-wait" />
        {pickIndex >= 0 && <span className="comic-history-pick" aria-hidden="true">{pickIndex + 1}</span>}
        <span>{item.label}</span>
      </button>;
    })}
    {active && paged.hasMore && (
      <div className="gen-list-more" ref={paged.sentinelRef}>
        <button type="button" className="mini" onClick={paged.loadMore}>加载更多（还有 {items.length - paged.count} 张）</button>
      </div>
    )}
    {active && !items.length && <p className="comic-hint">{emptyText}</p>}
  </div>;
}
