// 列表增量渲染：先铺一屏，滚到底部的哨兵再加载下一批；没有 IntersectionObserver 时退回「加载更多」按钮。
// 用于词库网格、生图历史网格、图片创作历史长列、历史选择器——避免一次挂上千个节点与图片请求。

import { useCallback, useEffect, useRef, useState } from 'react';

export function useIncremental(total: number, options: { step?: number; resetKey?: string | number; rootMargin?: string } = {}) {
  const step = options.step ?? 48;
  const resetKey = options.resetKey ?? '';
  const rootMargin = options.rootMargin ?? '480px 0px';
  const [count, setCount] = useState(step);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // 切换分组 / 筛选条件后回到首屏，避免把上一批的可见条数带过来。
  useEffect(() => { setCount(step); }, [resetKey, step]);

  const loadMore = useCallback(() => {
    setCount(value => Math.min(Math.max(total, 0), value + step));
  }, [step, total]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || count >= total || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setCount(value => Math.min(total, value + step));
      }
    }, { rootMargin });
    observer.observe(el);
    return () => observer.disconnect();
  }, [count, total, step, rootMargin]);

  const shown = Math.min(Math.max(total, 0), count);
  return { count: shown, hasMore: total > shown, sentinelRef, loadMore };
}
