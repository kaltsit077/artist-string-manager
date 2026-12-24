import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Languages, Search, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import type { PromptSegment } from '../../lib/format';
import { cachedZh, fillTranslations, parseTranslateRows, type TranslateRow } from '../../lib/translate';

/**
 * 中文对照栏（唯一的词条对照视图，词条清单已并入这里）：
 * - 每段一组，一个词条一块，沿用翻译对照浮层的两行样式（上中文、下英文，颜色区分）；
 * - 只读展示，不改提示词；译文复用 lib/translate 的共享缓存，缺的离线词典优先、再走联网翻译；
 * - 点词条跳回左侧英文对应位置；顶部搜索按中文 / 英文过滤；
 * - `scopeId` 指定某一段时只展示并只翻译这一段（分段上的翻译按钮走这里），不传则是整篇。
 */

const rowKey = (text: string) => String(text || '').trim().toLowerCase();

function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(q, from);
  let key = 0;
  while (at >= 0) {
    if (at > from) out.push(text.slice(from, at));
    out.push(<mark key={key++}>{text.slice(at, at + q.length)}</mark>);
    from = at + q.length;
    at = lower.indexOf(q, from);
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

export function PromptZhView(props: {
  segments: PromptSegment[];
  field: 'text' | 'negative';
  /** 点中文词条时把左侧正文里的对应英文词条选中并滚到视野内。 */
  onLocate: (segmentId: string, start: number, end: number) => void;
  onClose?: () => void;
  /** 只看这一段：点分段的翻译按钮时传入；空值表示整篇。 */
  scopeId?: string | null;
  /** 作用域内时回到整篇。 */
  onShowAll?: () => void;
}) {
  const { segments, field, onLocate, onClose, scopeId, onShowAll } = props;
  const api = getApi();
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 联网翻译失败过的词条：改字时不再自动重试同一批，点「重试」才清空。
  const failedRef = useRef<Set<string>>(new Set());

  const allGroups = useMemo(() => segments.map((segment, index) => ({
    segment,
    index,
    rows: parseTranslateRows(segment[field] || '')
  })), [segments, field]);
  const groups = useMemo(
    () => (scopeId ? allGroups.filter(group => group.segment.id === scopeId) : allGroups),
    [allGroups, scopeId]
  );
  const scopeGroup = scopeId ? groups[0] : null;

  // 没译出的英文词条：缓存命中直接用，缺的批量翻（离线词典优先、缺的走 Google），结果写回共享缓存。
  useEffect(() => {
    if (!api) return;
    const missing: TranslateRow[] = [];
    for (const group of groups) {
      for (const row of group.rows) {
        if (row.zh || !row.en || cachedZh(row.text) || failedRef.current.has(rowKey(row.text))) continue;
        missing.push(row);
      }
    }
    if (!missing.length) { setLoading(false); return; }
    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fillTranslations(api, missing.map(row => ({ ...row })))
        .then(result => {
          if (!alive) return;
          if (result.error) {
            for (const row of missing) if (!cachedZh(row.text)) failedRef.current.add(rowKey(row.text));
            setError(result.error);
          } else {
            setError('');
          }
          setTick(value => value + 1);
        })
        .catch((e: any) => {
          if (!alive) return;
          for (const row of missing) if (!cachedZh(row.text)) failedRef.current.add(rowKey(row.text));
          setError(String(e?.message || e));
        })
        .finally(() => { if (alive) setLoading(false); });
    }, 200);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [api, groups, retry]);

  const zhOf = (row: TranslateRow) => row.zh || cachedZh(row.text)?.zh || '';
  const totalRows = useMemo(() => groups.reduce((sum, group) => sum + group.rows.length, 0), [groups]);
  const doneRows = useMemo(
    () => groups.reduce((sum, group) => sum + group.rows.filter(row => row.zh || cachedZh(row.text)?.zh).length, 0),
    [groups, tick]
  );

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => groups.map(group => ({
    ...group,
    rows: q
      ? group.rows.filter(row => `${zhOf(row)} ${row.en} ${row.text}`.toLowerCase().includes(q))
      : group.rows
  })).filter(group => group.rows.length), [groups, q, tick]);

  return (
    <aside className="pzh" aria-label="中文对照">
      <header className="pzh-head">
        <Languages size={12} aria-hidden="true" />
        <span className="pzh-title">中文对照</span>
        {scopeGroup && (
          <>
            <span className="pzh-scope" title="只翻译并显示这一段">仅第 {scopeGroup.index + 1} 段</span>
            {onShowAll && (
              <button type="button" className="pzh-all" title="查看全部段落的中文对照" onClick={onShowAll}>全部</button>
            )}
          </>
        )}
        <span className="pzh-meta">{loading ? '翻译中…' : `${doneRows}/${totalRows} 条`}</span>
        {onClose && (
          <button type="button" className="pzh-close" title="关闭中文对照" aria-label="关闭中文对照" onClick={onClose}>
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="pzh-search-wrap">
        <Search size={12} aria-hidden="true" />
        <input className="pzh-search" value={query} spellCheck={false}
          placeholder="搜索中文，如：白发、夜景" aria-label="搜索中文提示词"
          onChange={event => setQuery(event.target.value)} />
        {query && (
          <button type="button" className="pzh-search-clear" title="清除搜索" aria-label="清除搜索"
            onClick={() => setQuery('')}><X size={11} aria-hidden="true" /></button>
        )}
      </div>
      {error && (
        <p className="pzh-error">
          <span>{error}</span>
          <button type="button" className="linklike" onClick={() => { failedRef.current.clear(); setError(''); setRetry(value => value + 1); }}>重试</button>
        </p>
      )}
      <div className="pzh-body">
        {visible.map(({ segment, index, rows }) => (
          <section key={segment.id} className={`pzh-seg${segment.enabled === false ? ' is-off' : ''}`}>
            <header className="pzh-seg-head">
              <span className="pzh-seg-index" aria-hidden="true">{index + 1}</span>
              <span className="pzh-seg-name">{segment.name || `分段 ${index + 1}`}</span>
              {segment.enabled === false && <span className="pzh-seg-off">已停用</span>}
            </header>
            <div className="pzh-rows">
              {rows.map(row => {
                const zh = zhOf(row);
                const missing = !zh;
                const top = zh || row.en || row.text;
                const bottom = zh ? row.en : '';
                const weight = Math.abs(row.weight - 1) > 0.001 ? row.weight : 0;
                return (
                  <div key={row.id} className={`pzh-row${missing ? ' is-missing' : ''}`}
                    role="button" tabIndex={0}
                    title={`${row.en || row.text}${weight ? ` · 权重 ${weight}` : ''}${missing ? ' · 暂无中文译文' : ''} · 点一下跳到左侧正文`}
                    onClick={() => onLocate(segment.id, row.start, row.end)}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' && event.key !== ' ') return;
                      event.preventDefault();
                      onLocate(segment.id, row.start, row.end);
                    }}>
                    <span className="xlate-lines">
                      <span className="xline xline-zh">{highlight(top, q)}</span>
                      {bottom && bottom !== top && <span className="xline xline-en">{highlight(bottom, q)}</span>}
                    </span>
                    {weight > 0 && <span className="xlate-rowside"><span className="xlate-weight">{weight}</span></span>}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {!visible.length && <p className="pzh-empty">{q ? `没有匹配「${query.trim()}」的词条` : '还没有提示词可对照'}</p>}
      </div>
    </aside>
  );
}
