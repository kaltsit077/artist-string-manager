/** 生成历史变了就通知各页面重新拉取：生图页写盘后广播，图片创作与历史页订阅。
    页面各自持有独立副本，通过这一条总线保持同一份数据。 */
type Listener = () => void;

const listeners = new Set<Listener>();

export function onHistoryChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyHistoryChanged(): void {
  for (const listener of Array.from(listeners)) {
    try { listener(); } catch { /* 单个页面刷新失败不影响其它订阅者 */ }
  }
}
