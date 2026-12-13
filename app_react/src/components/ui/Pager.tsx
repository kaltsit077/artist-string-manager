import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PAGE_SIZE, pageLabel } from '../../lib/pagination';

/**
 * 共用分页条：词典、Danbooru 在线图库、历史页共用这一份。
 * pageCount 为 0 表示总数未知（计数失败），此时页码只显示「第 X 页」，由外部用 canNext 决定是否还能续页。
 */
export function Pager({ page, pageCount, canNext, label = '翻页', onPage, disabled = false }: {
  page: number;
  pageCount: number;
  canNext: boolean;
  label?: string;
  onPage: (next: number) => void;
  disabled?: boolean;
}) {
  return (
    <nav className="hv-pager" aria-label={label}>
      <button
        type="button" className="ghost small"
        disabled={disabled || page <= 1}
        onClick={() => onPage(page - 1)}
      ><ChevronLeft size={14} /> 上一页</button>
      <span className="hv-page">第 <b>{pageLabel(page, pageCount)}</b> 页 · 每页 {PAGE_SIZE} 张</span>
      <button
        type="button" className="ghost small"
        disabled={disabled || !canNext}
        onClick={() => onPage(page + 1)}
      >下一页 <ChevronRight size={14} /></button>
    </nav>
  );
}
