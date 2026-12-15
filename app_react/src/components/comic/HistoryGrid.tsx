import { useState, type MouseEvent } from 'react';
import { COMIC_HISTORY_MIME } from './useComicShared';
import type { ComicHistoryImage } from './history';

/** 左栏一次先铺这么多张，其余点「显示更多」按批展开：一千多张全挂进 DOM 会拖慢整个工作台。 */
const HISTORY_PAGE = 24;

/**
 * 生成历史缩略图网格：三个工具左栏共用这一份。
 * 缩略图用正方形 + cover（生成图九成是 1:1，横竖图也只裁一点，不会被压成 3:4 细条），
 * 名称只放 title，不再用渐变标签压在图上挡住画面。
 */
export function HistoryGrid({ items, onPick, onMenu, draggable = false, title }: {
  items: ComicHistoryImage[];
  onPick: (file: string) => void;
  onMenu?: (event: MouseEvent, file: string) => void;
  /** 漫画卡要把缩略图拖到头像上选图；其余两处不需要。 */
  draggable?: boolean;
  title?: (item: ComicHistoryImage) => string;
}) {
  const [limit, setLimit] = useState(HISTORY_PAGE);
  const shown = items.slice(0, limit);
  const rest = items.length - shown.length;

  return <div className="comic-history-list">
    {shown.map(item => <button type="button" key={item.key}
      className="comic-history-tile"
      title={title ? title(item) : item.label}
      onClick={() => onPick(item.file)}
      draggable={draggable}
      onDragStart={draggable ? event => {
        event.dataTransfer.setData(COMIC_HISTORY_MIME, item.file);
        event.dataTransfer.effectAllowed = 'copy';
      } : undefined}
      onContextMenu={onMenu ? event => onMenu(event, item.file) : undefined}>
      <img src={item.url} alt={item.label} loading="lazy" draggable={false}/>
    </button>)}
    {!items.length && <p className="comic-hint">暂无生成历史图片</p>}
    {rest > 0 && <button type="button" className="comic-history-more" onClick={() => setLimit(n => n + HISTORY_PAGE)}>
      显示更多（还有 {rest} 张）
    </button>}
  </div>;
}
