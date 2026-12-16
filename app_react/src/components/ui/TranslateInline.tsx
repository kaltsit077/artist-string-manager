import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Languages, Loader2, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import {
  fillTranslations, parseTranslateRows, retranslateLine, rowsToPrompt,
  type TranslateRow, type TranslateSide
} from '../../lib/translate';

/**
 * 提示词输入框内的原地双语翻译（取代原 TranslateCard 弹窗）。
 *
 * 进入（右键「翻译这一段 / 选中内容」）后，输入框原地换成一行一个词条的双语行：
 * 上中文、下英文，两行都可改。英文行就是提示词正文——
 * - 译文到手自动写回提示词（中文行只是注释，不进 NAI 正文）；
 * - 改英文行立即写回；删行立即从提示词里删掉对应词条；
 * - 改中文行失焦重翻英文（英文手改过则不覆盖），改英文行失焦重翻中文（中文手改过则不覆盖）；
 * - 点「完成」/ Esc 先让聚焦格子失焦并等所有在飞重翻落地，再退出回到普通输入框。
 *
 * 选区触发时只翻与选区相交的行，其它行保持原文（写回时也不碰它们的正文）。
 * 切分与写回只走 `lib/translate.ts`（内部用 `mapPromptTags` / `formatTagWeight` / 标点规范化）。
 */
export function TranslateInline(props: {
  text: string;
  /** 触发时的选区（整框触发 = 0..长度）：只翻与选区相交的行。 */
  range: { from: number; to: number };
  disabled?: boolean;
  onCommit: (next: string) => void;
  onExit: () => void;
  onToast: (message: string) => void;
}) {
  const { text, range, disabled, onCommit, onExit, onToast } = props;
  const api = getApi();
  const boxRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<TranslateRow[]>(() => parseTranslateRows(text));
  // rows 的同步镜像：重翻是异步的，写回时必须拿最新行（含刚重翻出的译文）。
  const rowsRef = useRef(rows);
  // 最近一次写回的正文：只有对照表写出的正文确实变了才回调，纯补中文注释不重排原文。
  const textRef = useRef(text);
  // 被用户手改过的格子（`${rowId}:${side}`）：另一侧失焦重翻时不覆盖它。
  const touchedRef = useRef<Set<string>>(new Set());
  // 每个格子的重翻序号：同格后发起的覆盖先发起的，晚到的旧结果丢弃。
  const seqRef = useRef<Record<string, number>>({});
  // 在飞的重翻任务：「完成」前先等它们落地，避免写回退出瞬间的旧英文。
  const pendingRef = useRef<Set<Promise<void>>>(new Set());
  const startedRef = useRef(false);
  const mountedRef = useRef(true);
  const exitingRef = useRef(false);
  const onCommitRef = useRef(onCommit);
  const onExitRef = useRef(onExit);
  const onToastRef = useRef(onToast);
  onCommitRef.current = onCommit;
  onExitRef.current = onExit;
  onToastRef.current = onToast;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [exiting, setExiting] = useState(false);

  const commitRows = useCallback((updater: (prev: TranslateRow[]) => TranslateRow[]) => {
    const next = updater(rowsRef.current);
    rowsRef.current = next;
    setRows(next);
  }, []);

  const syncPrompt = useCallback(() => {
    const next = rowsToPrompt(rowsRef.current);
    if (next === textRef.current) return;
    textRef.current = next;
    onCommitRef.current(next);
  }, []);

  // 挂载状态：StrictMode 会 effect→cleanup→effect，这里保证第二次 effect 后仍是 true。
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // 进入即翻译一次（startedRef 挡住 StrictMode 双调用）；text / range 是进入时的快照。
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!api) { setLoading(false); setError('主进程接口不可用'); return; }
    const all = rowsRef.current;
    const targets = all.filter(row => row.start < range.to && row.end > range.from);
    const list = targets.length ? targets : all;
    if (!list.length) { setLoading(false); return; }
    const before = new Map(list.map(row => [row.id, row.en]));
    setLoading(true);
    setError('');
    void fillTranslations(api, list)
      .then(result => {
        if (!mountedRef.current) return;
        setError(result.error);
        // fillTranslations 原地改了这些行对象；复制一份触发重渲染。
        commitRows(prev => prev.map(row => ({ ...row })));
        // 中文行译出了英文（或英文被改写）才写回正文；纯补中文注释不动提示词。
        if (list.some(row => String(before.get(row.id) || '') !== row.en)) syncPrompt();
      })
      .catch((e: any) => { if (mountedRef.current) setError(String(e?.message || e)); })
      .finally(() => { if (mountedRef.current) setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc 退出（等同点「完成」）：先等重翻落地再从内联回到输入框。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      void finish();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function finish() {
    if (exitingRef.current) return;
    exitingRef.current = true;
    setExiting(true);
    // 先让聚焦的格子失焦（可能触发一次重翻），再等所有在飞的重翻落地再退出。
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement && boxRef.current?.contains(focused)) focused.blur();
    while (pendingRef.current.size) await Promise.allSettled([...pendingRef.current]);
    onExitRef.current();
  }

  const editCell = (id: string, side: TranslateSide, value: string) => {
    touchedRef.current.add(`${id}:${side}`);
    commitRows(prev => prev.map(row => row.id === id ? { ...row, [side]: value } : row));
    // 英文行就是提示词正文：每改一个字都立即同步原文。
    if (side === 'en') syncPrompt();
  };

  // 编辑某一行只是本地改字并标记「手改」；失焦才重翻另一侧，且只在内容非空、
  // 另一侧没被手改过时才发请求——手改过的字永远不被自动译文覆盖。
  const blurCell = (id: string, side: TranslateSide) => {
    if (!api) return;
    const row = rowsRef.current.find(item => item.id === id);
    if (!row) return;
    const target: TranslateSide = side === 'zh' ? 'en' : 'zh';
    if (touchedRef.current.has(`${id}:${target}`)) return;
    const source = row[side].trim();
    if (!source) return;
    const slot = `${id}:${side}`;
    const seq = (seqRef.current[slot] || 0) + 1;
    seqRef.current[slot] = seq;
    setBusy(prev => new Set(prev).add(id));
    const task = retranslateLine(api, source, side)
      .then(result => {
        if (!mountedRef.current || seqRef.current[slot] !== seq) return;
        commitRows(prev => prev.map(item => item.id === id
          ? { ...item, [target]: result, from: result ? 'google' : item.from }
          : item));
        // 重翻出的是英文行时，立即把新英文写回提示词；重翻中文行只是补注释。
        if (target === 'en') syncPrompt();
      })
      .catch((e: any) => onToastRef.current(`重翻失败：${String(e?.message || e)}`))
      .finally(() => {
        pendingRef.current.delete(task);
        if (seqRef.current[slot] !== seq) return;
        setBusy(prev => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      });
    pendingRef.current.add(task);
  };

  // 删行 = 直接从提示词里删掉这个词条（立刻写回原文），同时作废该行在飞的重翻。
  const removeRow = (id: string) => {
    if (disabled) return;
    if (!rowsRef.current.some(item => item.id === id)) return;
    for (const side of ['zh', 'en']) {
      const key = `${id}:${side}`;
      seqRef.current[key] = (seqRef.current[key] || 0) + 1;
    }
    commitRows(prev => prev.filter(item => item.id !== id));
    setBusy(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    syncPrompt();
  };

  const translated = rows.filter(row => row.zh && row.en).length;

  return (
    <div ref={boxRef} className={`xlate-inline${disabled ? ' is-off' : ''}`}
      role="group" aria-label="提示词翻译对照（输入框内双语行）">
      <div className="xlate-in-bar">
        <Languages size={13} aria-hidden="true" />
        <b className="xlate-in-title">翻译对照</b>
        <span className="xlate-in-meta">{loading ? '查询中…' : `${translated}/${rows.length} 条`}</span>
        <span className="xlate-in-tip">上中文、下英文；英文行即提示词，改英文或删行会直接改原文</span>
        <span className="grow" />
        <button type="button" className="ghost small" disabled={exiting}
          onClick={() => { void finish(); }}>
          {exiting ? <Loader2 size={13} className="xlate-spin" /> : <Check size={13} />} 完成
        </button>
      </div>
      {error && <p className="xlate-error">{error}</p>}
      <div className="xlate-in-list">
        {rows.map(row => {
          const rowBusy = loading || busy.has(row.id);
          return (
            <div key={row.id} className="xlate-in-row">
              <div className="xlate-in-lines">
                <input className="xline xline-zh" aria-label={`${row.text} 中文`} value={row.zh}
                  placeholder="中文" disabled={disabled}
                  onChange={event => editCell(row.id, 'zh', event.target.value)}
                  onBlur={() => blurCell(row.id, 'zh')} />
                <input className="xline xline-en" aria-label={`${row.text} 英文`} value={row.en}
                  placeholder={loading ? '翻译中…' : '英文（写回提示词）'} disabled={disabled}
                  onChange={event => editCell(row.id, 'en', event.target.value)}
                  onBlur={() => blurCell(row.id, 'en')} />
              </div>
              <div className="xlate-in-side">
                {Math.abs(row.weight - 1) > 0.001 && <span className="xlate-weight">{row.weight}</span>}
                {rowBusy ? <span className="xlate-busy">翻译中…</span>
                  : row.from ? <span className="xlate-from">{row.from === 'dict' ? '词典' : 'Google'}</span> : null}
                <button type="button" className="xlate-in-del" disabled={disabled}
                  title="从提示词里删除这一条" aria-label={`删除 ${row.text}`}
                  onClick={() => removeRow(row.id)}>
                  <X size={12} />
                </button>
              </div>
            </div>
          );
        })}
        {!rows.length && <p className="xlate-empty">没有可翻译的词条；点「完成」回到输入框。</p>}
      </div>
    </div>
  );
}
