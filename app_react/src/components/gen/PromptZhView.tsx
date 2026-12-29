import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Crosshair, Languages, Search, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { formatTagWeight, mapPromptTags, type PromptSegment } from '../../lib/format';
import { cachedZh, fillTranslations, parseTranslateRows, retranslateLine, setCachedZh, type TranslateRow } from '../../lib/translate';

/**
 * 唯一的提示词翻译视图（右键翻译浮层已并入这里）：
 * - 「全部」= 顶栏「中文对照」开关，展示整篇所有分段；
 * - 「选中」= 右键「翻译选中内容 / 翻译这一段」，只展示选中的词条或该段，可切回「全部」；
 * - 每条中英两行可直接改，改一侧失焦自动重翻另一侧，手改过的一侧不被自动译文覆盖；
 * - 点「应用」只把改过的词条英文写回对应分段正文（走 mapPromptTags 精准替换，其余原文一字不动）；
 * - 中文译文统一进 lib/translate 的共享缓存，词典优先、缺的走联网翻译。
 */

export type TranslateScope =
  | { kind: 'all' }
  | { kind: 'selection'; segmentId: string; field: 'text' | 'negative'; from: number; to: number; text: string };

const ALL_SCOPE: TranslateScope = { kind: 'all' };

export type ZhApplyEdit = {
  segmentId: string;
  /** 段内绝对起止位置，对应 mapPromptTags 的 chunk.start / chunk.end。 */
  start: number;
  end: number;
  en: string;
  zh: string;
  prefix: string;
  weight: number;
};

type ZhRow = TranslateRow & {
  segmentId: string;
  absStart: number;
  absEnd: number;
  draftKey: string;
};

type Draft = {
  originEn: string;
  zh: string;
  en: string;
  touchedZh: boolean;
  touchedEn: boolean;
};

const rowKey = (text: string) => String(text || '').trim().toLowerCase();

export function PromptZhView(props: {
  segments: PromptSegment[];
  field: 'text' | 'negative';
  /** 空值 = 整篇；「选中」时只展示并翻译选中词条或该段。 */
  scope?: TranslateScope | null;
  /** 点定位按钮时把左侧正文里的对应英文词条选中并滚到视野内。 */
  onLocate: (segmentId: string, start: number, end: number) => void;
  /** 只把改过的词条英文写回对应分段正文。 */
  onApply: (edits: ZhApplyEdit[]) => void;
  onClose?: () => void;
  /** 作用域内回到整篇。 */
  onShowAll?: () => void;
}) {
  const { segments, field, scope = null, onLocate, onApply, onClose, onShowAll } = props;
  const effectiveScope = scope || ALL_SCOPE;
  const api = getApi();
  const box = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const [tick, setTick] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [applying, setApplying] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draftsRef = useRef<Record<string, Draft>>({});
  // 联网翻译失败过的词条：改字时不再自动重试同一批，点「重试」才清空。
  const failedRef = useRef<Set<string>>(new Set());
  // 防抖 / 序号 / 在飞任务规则：应用前先等所有重翻落地，避免写回点击瞬间的旧译文。
  const timers = useRef<Record<string, number>>({});
  const seqRef = useRef<Record<string, number>>({});
  const pendingRef = useRef<Set<Promise<void>>>(new Set());

  const groups = useMemo(() => {
    if (effectiveScope.kind === 'all') {
      return segments.map((segment, index) => ({
        segment,
        index,
        rows: parseTranslateRows(segment[field] || '').map(row => ({
          ...row,
          segmentId: segment.id,
          absStart: row.start,
          absEnd: row.end,
          draftKey: `${segment.id}:${row.start}`
        }))
      }));
    }
    const at = segments.findIndex(segment => segment.id === effectiveScope.segmentId);
    const segment = segments[at];
    if (!segment) return [];
    // 选区切到半个词时自动纳入整条词条：写回位置始终对齐段内真实词条边界，不会静默失效或误伤选区外。
    const rows = parseTranslateRows(segment[field] || '')
      .filter(row => row.end > effectiveScope.from && row.start < effectiveScope.to)
      .map(row => ({
        ...row,
        segmentId: segment.id,
        absStart: row.start,
        absEnd: row.end,
        draftKey: `${segment.id}:${row.start}`
      }));
    return [{ segment, index: at, rows }];
  }, [segments, field, effectiveScope]);
  const flatRows = useMemo(() => groups.flatMap(group => group.rows), [groups]);
  const scopeGroup = effectiveScope.kind === 'selection' ? groups[0] : null;

  // 分段正文变了（或范围切换）时，按「原英文一致」保留草稿；位置漂移或已应用的草稿自动丢弃。
  useEffect(() => {
    const valid = new Map(flatRows.map(row => [row.draftKey, row.en]));
    const next: Record<string, Draft> = {};
    for (const [key, draft] of Object.entries(draftsRef.current)) {
      if (valid.get(key) === draft.originEn) next[key] = draft;
    }
    draftsRef.current = next;
    setDrafts(next);
  }, [flatRows]);

  const commitDraft = (key: string, draft: Draft) => {
    draftsRef.current = { ...draftsRef.current, [key]: draft };
    setDrafts(draftsRef.current);
  };
  const clearDrafts = () => {
    draftsRef.current = {};
    setDrafts({});
  };

  useEffect(() => () => {
    Object.values(timers.current).forEach(window.clearTimeout);
    timers.current = {};
  }, []);

  // 没译出的英文词条：缓存命中直接用，缺的批量翻（离线词典优先、缺的走 Google），结果写回共享缓存。
  useEffect(() => {
    if (!api) return;
    const missing: TranslateRow[] = [];
    for (const row of flatRows) {
      if (row.zh || !row.en || cachedZh(row.text) || failedRef.current.has(rowKey(row.text))) continue;
      missing.push(row);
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
  }, [api, flatRows, retry]);

  // 有草稿就以草稿为准（包括空串）：不能用 || 兜底，否则删到空会被译文缓存顶回来，看起来像「删除后自动恢复全部」。
  const zhOf = (row: ZhRow) => {
    const draft = draftsRef.current[row.draftKey];
    if (draft) return draft.zh;
    return cachedZh(row.text)?.zh || row.zh || '';
  };
  const enOf = (row: ZhRow) => {
    const draft = draftsRef.current[row.draftKey];
    return draft ? draft.en : row.en;
  };
  const totalRows = flatRows.length;
  const doneRows = useMemo(
    () => flatRows.filter(row => Boolean(zhOf(row))).length,
    [flatRows, tick, drafts]
  );
  const changedCount = useMemo(
    () => Object.values(drafts).filter(draft => draft.touchedZh || draft.touchedEn).length,
    [drafts]
  );

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => groups.map(group => ({
    ...group,
    rows: q
      ? group.rows.filter(row => `${zhOf(row)} ${enOf(row)} ${row.text}`.toLowerCase().includes(q))
      : group.rows
  })).filter(group => group.rows.length), [groups, q, tick, drafts]);

  // 编辑一侧只改本地草稿并标记「手改」；600ms 或失焦后重翻另一侧，手改过的一侧不被覆盖。
  const editCell = (row: ZhRow, side: 'zh' | 'en', value: string) => {
    const prev: Draft = draftsRef.current[row.draftKey] || {
      originEn: row.en, zh: zhOf(row), en: row.en, touchedZh: false, touchedEn: false
    };
    commitDraft(row.draftKey, {
      ...prev,
      [side]: value,
      touchedZh: side === 'zh',
      touchedEn: side === 'en'
    });
    setNotice('');
    const slot = `${row.draftKey}:${side}`;
    seqRef.current[slot] = (seqRef.current[slot] || 0) + 1;
    window.clearTimeout(timers.current[slot]);
    timers.current[slot] = window.setTimeout(() => blurCell(row, side), 600);
  };
  const blurCell = (row: ZhRow, side: 'zh' | 'en') => {
    const slot = `${row.draftKey}:${side}`;
    window.clearTimeout(timers.current[slot]);
    delete timers.current[slot];
    if (!api) return;
    const draft = draftsRef.current[row.draftKey];
    if (!draft) return;
    const target: 'zh' | 'en' = side === 'zh' ? 'en' : 'zh';
    if (target === 'zh' ? draft.touchedZh : draft.touchedEn) return;
    const source = draft[side].trim();
    if (!source) return;
    const seq = (seqRef.current[slot] || 0) + 1;
    seqRef.current[slot] = seq;
    setBusy(prev => new Set(prev).add(slot));
    const task = retranslateLine(api, source, side)
      .then(result => {
        if (seqRef.current[slot] !== seq) return;
        const clean = String(result || '').trim();
        if (!clean) return;
        const cur = draftsRef.current[row.draftKey];
        if (!cur) return;
        const next: Draft = { ...cur, [target]: clean };
        setCachedZh(target === 'en' ? clean : cur.en, target === 'zh' ? clean : cur.zh, 'user');
        commitDraft(row.draftKey, next);
        setTick(value => value + 1);
      })
      .catch((e: any) => setError(`翻译失败：${String(e?.message || e)}`))
      .finally(() => {
        pendingRef.current.delete(task);
        if (seqRef.current[slot] !== seq) return;
        setBusy(prev => { const next = new Set(prev); next.delete(slot); return next; });
      });
    pendingRef.current.add(task);
  };

  const copyLines = (side: 'zh' | 'en') => {
    const list = flatRows.map(row => (side === 'zh' ? zhOf(row) : enOf(row))).filter(Boolean);
    if (!list.length) return;
    api?.copy(list.join(side === 'zh' ? '\n' : ', '));
    setNotice(`已复制 ${list.length} 条${side === 'zh' ? '中文' : '英文'}`);
  };

  const apply = async () => {
    if (!onApply || applying) return;
    setApplying(true);
    try {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && box.current?.contains(focused)) focused.blur();
      while (pendingRef.current.size) await Promise.allSettled([...pendingRef.current]);
      const edits: ZhApplyEdit[] = [];
      for (const row of flatRows) {
        const draft = draftsRef.current[row.draftKey];
        if (!draft || (!draft.touchedZh && !draft.touchedEn)) continue;
        const en = draft.en.trim();
        if (!en) continue;
        edits.push({
          segmentId: row.segmentId,
          start: row.absStart,
          end: row.absEnd,
          en,
          zh: draft.zh.trim(),
          prefix: row.prefix,
          weight: row.weight
        });
      }
      if (!edits.length) return;
      onApply(edits);
      clearDrafts();
      setNotice(`已应用 ${edits.length} 条到左侧提示词`);
    } finally {
      setApplying(false);
    }
  };

  const scopeLabel = scopeGroup
    ? (effectiveScope.kind === 'selection' && effectiveScope.from === 0 && effectiveScope.to === (scopeGroup.segment[effectiveScope.field] || '').length
      ? `仅第 ${scopeGroup.index + 1} 段`
      : `选中 ${scopeGroup.rows.length} 条`)
    : '';

  return (
    <aside className="pzh" ref={box} aria-label="中文对照">
      <header className="pzh-head">
        <Languages size={12} aria-hidden="true" />
        <span className="pzh-title">中文对照</span>
        {scopeLabel && (
          <>
            <span className="pzh-scope" title="只翻译并显示这一段或选中的词条">{scopeLabel}</span>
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
                const en = enOf(row);
                const draft = draftsRef.current[row.draftKey];
                const slotZh = `${row.draftKey}:zh`;
                const slotEn = `${row.draftKey}:en`;
                const isBusy = busy.has(slotZh) || busy.has(slotEn);
                const weight = Math.abs(row.weight - 1) > 0.001 ? row.weight : 0;
                return (
                  <div key={row.draftKey} className={`pzh-row${!zh ? ' is-missing' : ''}${q ? ' is-hit' : ''}${draft?.touchedZh || draft?.touchedEn ? ' is-edited' : ''}`}>
                    <span className="xlate-lines">
                      <input className="xline xline-zh" aria-label="中文" spellCheck={false}
                        value={zh} placeholder="中文"
                        title="改这行后失焦，会自动重翻英文（英文手改过则不覆盖）"
                        onChange={event => editCell(row, 'zh', event.target.value)}
                        onBlur={() => blurCell(row, 'zh')} />
                      <input className="xline xline-en" aria-label="英文" spellCheck={false}
                        value={en} placeholder="英文"
                        title="改这行后失焦，会自动重翻中文（中文手改过则不覆盖）"
                        onChange={event => editCell(row, 'en', event.target.value)}
                        onBlur={() => blurCell(row, 'en')} />
                    </span>
                    <span className="pzh-rowside">
                      {weight > 0 && <span className="xlate-weight">{weight}</span>}
                      {isBusy && <span className="pzh-busy">翻译中…</span>}
                      <button type="button" className="pzh-locate" title="定位到左侧英文"
                        aria-label="定位到左侧英文"
                        onClick={() => onLocate(row.segmentId, row.absStart, row.absEnd)}>
                        <Crosshair size={11} aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {!visible.length && <p className="pzh-empty">{q ? `没有匹配「${query.trim()}」的词条` : '还没有提示词可对照'}</p>}
      </div>
      <footer className="pzh-foot">
        <span className="muted small-text" title="改字后失焦自动重翻另一侧；点「应用」只把改过的词条写回左侧正文">
          {notice || '改字后失焦自动重翻；应用只写回改过的词条'}
        </span>
        <span className="grow" />
        <button type="button" className="pzh-copy" title="复制中文" aria-label="复制中文" onClick={() => copyLines('zh')}>
          <Copy size={11} aria-hidden="true" />
        </button>
        <button type="button" className="pzh-copy" title="复制英文" aria-label="复制英文" onClick={() => copyLines('en')}>
          <Copy size={11} aria-hidden="true" />
        </button>
        <button type="button" className="primary small" disabled={!changedCount || applying}
          onClick={() => void apply()}>
          <Check size={12} aria-hidden="true" /> {applying ? '应用中…' : '应用'}
        </button>
      </footer>
    </aside>
  );
}

/** 精准替换指定位置的词条，其余原文（分隔符、空格、未改词条）一字不动。 */
export function applyZhEdits(text: string, edits: ZhApplyEdit[]): string {
  if (!edits.length) return text;
  const byStart = new Map(edits.map(edit => [edit.start, edit]));
  return mapPromptTags(text, chunk => {
    const edit = byStart.get(chunk.start);
    if (!edit || chunk.end !== edit.end) return chunk.body;
    return formatTagWeight(`${edit.prefix}${edit.en}`, edit.weight);
  });
}
