import { useCallback, useEffect, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { tempComboText } from '../../lib/domain';
import { canGoNext, PAGE_SIZE, pageCountOf } from '../../lib/pagination';
import type { DictItem, DictStatus } from '../../types';
import { Pager } from '../ui/Pager';
import { DictSourceBar } from './DictSourceBar';

function statusText(status: DictStatus | null): string {
  if (!status?.loaded) return '未载入词典';
  const count = Number(status.count || 0).toLocaleString('en-US');
  return `${count} 条${status.importedAt ? ` · ${String(status.importedAt).slice(0, 10)}` : ''}`;
}

function cleanError(message: unknown): string {
  const detail = String((message as any)?.message || message || '');
  const stripped = detail.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  return stripped.length > 220 ? `${stripped.slice(0, 220)}…` : stripped;
}

// 词典检索面板：只管检索、选词与临时组合。词典从哪来（下载/导入/翻译）交给 DictSourceBar，
// 进哪个分组、怎么建组交给页面（DictView 与画布模块各自决定）。
export function DictPanel(props: {
  title?: string;
  separator: string;
  onAdd: (item: DictItem) => void;
  onClose?: () => void;
  onBuildGroup?: (query: string, results: DictItem[]) => void;
  onToast: (message: string) => void;
  autoFocus?: boolean;
  // 外部带词进入（词库右键「在 Danbooru 标签词典中查找」）时预填并立即检索一次。
  focusQuery?: string;
}) {
  const { title = 'Danbooru 词典', separator, onAdd, onClose, onBuildGroup, onToast, autoFocus, focusQuery } = props;
  const api = getApi();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DictItem[]>([]);
  const [status, setStatus] = useState<DictStatus | null>(null);
  const [picked, setPicked] = useState<DictItem[]>([]);
  const [tempText, setTempText] = useState('');
  const [searching, setSearching] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageCount = pageCountOf(total);
  // 记住上次实搜词：翻页沿用它可以避免「改了输入框没搜索就翻页」用错词。
  const searched = useRef('');
  const token = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api?.dictStatus();
      if (next) setStatus(next);
      return next;
    } catch { return null; }
  }, [api]);

  const run = useCallback(async (value: string, targetPage = 1) => {
    const q = value.trim();
    const mine = ++token.current;
    if (!q) { setResults([]); setPage(1); setTotal(0); return; }
    searched.current = q;
    setSearching(true);
    try {
      // 总数与切片同一次请求返回，用同一份 rankAll，页数和列表必一致。
      const res = await api?.dictSearchPage(q, PAGE_SIZE, (targetPage - 1) * PAGE_SIZE);
      if (mine !== token.current) return;
      setResults(Array.isArray(res?.items) ? res.items : []);
      setTotal(Number(res?.total) || 0);
      setPage(targetPage);
    } catch (e) {
      if (mine === token.current) onToast(`检索失败：${cleanError(e)}`);
    } finally {
      if (mine === token.current) setSearching(false);
    }
  }, [api, onToast]);

  useEffect(() => {
    void refreshStatus();
    return () => window.clearTimeout(timer.current);
    // 只在挂载时探测一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoFocus) return;
    const id = window.setTimeout(() => document.querySelector<HTMLInputElement>('.dict-input')?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [autoFocus]);

  // 带词进入只消费一次：同一个词重复传入不再重跑，避免外部 re-render 触发检索风暴。
  const lastFocus = useRef('');
  useEffect(() => {
    const value = String(focusQuery || '').trim();
    if (!value || value === lastFocus.current) return;
    lastFocus.current = value;
    setQuery(value);
    void run(value);
    // 只在外部词条变化时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusQuery]);

  useEffect(() => { setTempText(tempComboText(picked, separator)); }, [picked, separator]);

  const togglePick = (item: DictItem, checked: boolean) => {
    setPicked(prev => {
      if (checked) return prev.some(x => x.tag === item.tag) ? prev : [...prev, item];
      return prev.filter(x => x.tag !== item.tag);
    });
  };

  return (
    <div className="dict-panel">
      <header className="dict-head">
        <span className="dict-title">{title}</span>
        {onClose && <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">×</button>}
      </header>

      <input
        className="dict-input"
        value={query}
        placeholder="输入中文或英文：长发 / long hair / 猫耳"
        autoComplete="off"
        onChange={event => {
          const value = event.target.value;
          setQuery(value);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => { void run(value); }, 120);
        }}
      />

      <div className="dict-status-line">
        <span className="muted">{searching ? '检索中…' : statusText(status)}</span>
        {onBuildGroup && (
          <button
            type="button"
            className="primary small"
            disabled={!query.trim() || !results.length}
            onClick={() => onBuildGroup(query.trim(), results.slice())}
          >用搜索结果建组</button>
        )}
      </div>

      <div className="dict-list">
        {results.length === 0 && <p className="empty-hint">{query.trim() ? '无匹配' : '输入关键词'}</p>}
        {results.map(item => {
          const checked = picked.some(x => x.tag === item.tag);
          return (
            <div key={item.tag} className="dict-row">
              <input
                type="checkbox"
                className="dict-pick"
                checked={checked}
                aria-label="加入临时组合"
                onChange={event => togglePick(item, event.target.checked)}
              />
              <span className="dict-tag" title={item.tag}>{item.tag}</span>
              <span className="dict-zh">{item.zh || ''}</span>
              <span className="dict-cat">{item.cat || ''}</span>
              <button type="button" className="mini" title="加入" onClick={() => onAdd(item)}>＋</button>
              <button type="button" className="mini" title="复制 tag" onClick={() => { api?.copy(item.tag); onToast(`已复制 ${item.tag}`); }}>⧉</button>
            </div>
          );
        })}
      </div>

      {results.length > 0 && (
        <Pager
          page={page}
          pageCount={pageCount}
          canNext={canGoNext(page, pageCount, results.length)}
          label="词典翻页"
          disabled={searching}
          onPage={next => { void run(searched.current, next); }}
        />
      )}

      {picked.length > 0 && (
        <div className="dict-temp">
          <div className="dict-temp-head">
            <span>临时组合（{picked.length}）</span>
            <button type="button" className="mini" onClick={() => setPicked([])}>清空</button>
          </div>
          <textarea
            className="dict-temp-text"
            rows={2}
            value={tempText}
            spellCheck={false}
            onChange={event => setTempText(event.target.value)}
          />
          <div className="dict-temp-foot">
            <span className="muted">可直接改顺序/权重，不入词库</span>
            <button
              type="button"
              className="primary small"
              onClick={() => {
                const text = tempText.trim();
                if (!text) return onToast('临时组合是空的');
                api?.copy(text);
                onToast(`已复制临时组合（${picked.length} 条），未写入词库`);
              }}
            >复制组合</button>
          </div>
        </div>
      )}

      <DictSourceBar status={status} onStatus={setStatus} onRefresh={() => { void run(searched.current || query); }} onToast={onToast} />
    </div>
  );
}
