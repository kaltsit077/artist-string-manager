import type { MouseEvent } from 'react';
import { COMIC_HISTORY_MIME } from './useComicShared';
import type { ComicHistoryImage } from './history';

/**
 * 生成历史缩略图长列：三个工具左栏共用这一份。
 * 单列竖向排列、整列由左栏自己滚动（不折成网格、也不分页截断），
 * 每项是「缩略图 + 名称」，名称不再压在图面上；漫画卡额外允许拖到头像上选图。
 */
export function HistoryList({ items, onPick, onMenu, draggable = false, title }: {
  items: ComicHistoryImage[];
  onPick: (file: string) => void;
  onMenu?: (event: MouseEvent, file: string) => void;
  /** 漫画卡要把缩略图拖到头像上选图；其余两处不需要。 */
  draggable?: boolean;
  title?: (item: ComicHistoryImage) => string;
}) {
  return <div className="comic-history-list">
    {items.map(item => <button type="button" key={item.key}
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
      <span>{item.label}</span>
    </button>)}
    {!items.length && <p className="comic-hint">暂无生成历史图片</p>}
  </div>;
}
