import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Languages, Search, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import type { PromptSegment } from '../../lib/format';
import { cachedZh, fillTranslations, parseTranslateRows, type TranslateRow } from '../../lib/translate';

/**
 * 中文对照栏：按分段顺序把整篇提示词翻成中文，点词条跳回左侧英文对应位置。
 * - 只读视图，不改提示词；译文复用 lib/translate 的共享缓存（与词条清单同一份）；
 * - 词典查不到时自动走联网翻译，失败时保留英文原文并提供「重试」；
 * - 顶部搜索框按中文 / 英文过滤词条，点一下仍跳左侧对应英文。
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
}) {
  const { segments, field, onLocate, onClose } = props;
  const api = getApi();
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 联网翻译失败过的词条：改字时不再自动重试同一批，点「重试」才清空。
  const failedRef = useRef<Set<string>>(new Set());

  const groups = useMemo(() => segments.map((segment, index) => ({
    segment,
    index,
    rows: parseTranslateRows(segment[field] || '')
  })), [segments, field]);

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
            <p className="pzh-flow">
              {rows.map((row, i) => {
                const zh = zhOf(row);
                const missing = !zh;
                const weight = Math.abs(row.weight - 1) > 0.001 ? row.weight : 0;
                return (
                  <span className="pzh-item" key={row.id}>
                    {i > 0 && <span className="pzh-sep" aria-hidden="true">，</span>}
                    <button type="button" className={`pzh-tag${missing ? ' is-missing' : ''}`}
                      title={`${row.en}${weight ? ` · 权重 ${weight}` : ''}${missing ? ' · 暂无中文译文' : ''}`}
                      onClick={() => onLocate(segment.id, row.start, row.end)}>
                      {highlight(missing ? row.en : zh, q)}
                      {weight ? <span className="pzh-weight">{weight}</span> : null}
                    </button>
                  </span>
                );
              })}
            </p>
          </section>
        ))}
        {!visible.length && <p className="pzh-empty">{q ? `没有匹配「${query.trim()}」的词条` : '还没有提示词可对照'}</p>}
      </div>
    </aside>
  );
}
