// 分页共用计算：本地切片（历史页）与远端分页（词典 / 在线图库）都走这一份判定。
// 三处统一每页 30 条（历史页原 48、图库原 24 均按用户确认改齐）；pageCount 为 0 表示总数未知。

/** 三处统一的分页大小。 */
export const PAGE_SIZE = 30;

/** 总数换算页数；总数 <= 0 返回 0（未知），而不是伪装成只有 1 页。 */
export function pageCountOf(total: number): number {
  return total > 0 ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : 0;
}

/** 页码文本：总数已知显示「X / N」，未知只显示「X」。 */
export function pageLabel(page: number, pageCount: number): string {
  return pageCount > 0 ? `${page} / ${pageCount}` : String(page);
}

/** 能否翻到下一页：总数已知比页数，未知时靠本页条数是否满页。 */
export function canGoNext(page: number, pageCount: number, currentCount: number): boolean {
  if (pageCount > 0) return page < pageCount;
  return currentCount >= PAGE_SIZE;
}
