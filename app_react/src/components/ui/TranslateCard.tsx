import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Languages, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import {
  PROMPT_TAG_SEPARATOR, fillTranslations, parseTranslateRows, retranslateLine, rowsToPrompt,
  type TranslateRow, type TranslateSide
} from '../../lib/translate';

/**
 * 翻译对照浮层：贴在右键位置，一行一个词条，每个词条中英两行、颜色区分（像拼音）。
 * 两行都可直接改，失焦只重翻「没被手改过」的另一侧；点「应用」时先等正在重翻的行落地，
 * 再把英文行（含手改）用逗号连成正文覆盖回原文。中文不进 NAI 正文，所以应用写英文行。
 */
export function TranslateCard(props: {
  open: boolean;
  text: string;
  /** 触发时的光标位置：浮层贴着右键点出现，再夹回视口内。 */
  at: { x: number; y: number } | null;
  onClose: () => void;
  onToast: (message: string) => void;
  /** 把规范化后的正文覆盖回原文（选中范围或整段）。不传则不显示「应用」。 */
  onApply?: (text: string) => void;
  onUpdate?: (text: string) => void;
}) {
  const { open, text, at, onClose, onToast, onApply, onUpdate } = props;
  const api = getApi();
  const box = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<TranslateRow[]>([]);
  // rows 的同步镜像：重翻是异步的，点「应用」时必须在同一拍里拿到最新行（含刚重翻完的译文）。
  const rowsRef = useRef<TranslateRow[]>([]);
  // 被用户手改过的格子（`${index}:${side}`）：另一侧失焦重翻时不覆盖它。
  const touchedRef = useRef<Set<string>>(new Set());
  // 每个格子的重翻序号：后发起的请求先到，旧结果晚到时丢弃。
  const seqRef = useRef<Record<string, number>>({});
  // 在飞的重翻任务：「应用」前先等它们落地，避免写回点击瞬间的旧文本。
  const pendingRef = useRef<Set<Promise<void>>>(new Set());
  const timers = useRef<Record<string, number>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // 正在重翻的格子：key 用「行下标 + 侧」，避免改一行时另一行跟着转圈。
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const commitRows = useCallback((updater: (prev: TranslateRow[]) => TranslateRow[]) => {
    const next = updater(rowsRef.current);
    rowsRef.current = next;
    setRows(next);
  }, []);

  // 每次打开重新翻：翻译结果不进任何缓存，原文改了也立刻反映。
  useEffect(() => {
    if (!open || !api) return;
    let alive = true;
    const initial = parseTranslateRows(text);
    rowsRef.current = initial;
    setRows(initial);
    touchedRef.current = new Set();
    seqRef.current = {};
    pendingRef.current = new Set();
    setError('');
    setBusy(new Set());
    setApplying(false);
    if (!initial.length) { setLoading(false); return; }
    setLoading(true);
    fillTranslations(api, initial)
      .then(result => {
        if (!alive) return;
        // fillTranslations 原地改了这些行对象；复制一份触发重渲染。
        commitRows(current => current.map((row, i) => ({
          ...row,
          zh: touchedRef.current.has(`${i}:zh`) ? row.zh : initial[i].zh,
          en: touchedRef.current.has(`${i}:en`) ? row.en : initial[i].en,
          from: initial[i].from
        })));
        setError(result.error);
      })
      .catch((e: any) => { if (alive) setError(String(e?.message || e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => {
      alive = false;
      Object.values(timers.current).forEach(window.clearTimeout);
      timers.current = {};
      seqRef.current = {};
    };
  }, [open, text, api, commitRows]);

  // 位置按浮层实测宽高夹回视口；先落在光标下方，下面放不下就翻到上方。
  useEffect(() => {
    if (!open || !at) return;
    const place = () => {
      const el = box.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const pad = 8;
      const left = Math.max(pad, Math.min(at.x, window.innerWidth - rect.width - pad));
      const below = at.y + 6;
      const top = below + rect.height > window.innerHeight - pad
        ? Math.max(pad, at.y - rect.height - 6)
        : below;
      setPos({ left, top });
    };
    place();
    const observer = new ResizeObserver(place);
    if (box.current) observer.observe(box.current);
    return () => observer.disconnect();
  }, [open, at, rows.length, loading, error]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    const onDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown, true);
    };
  }, [open, onClose]);

  const translated = useMemo(() => rows.filter(row => row.zh && row.en).length, [rows]);

  // 编辑某一行只是本地改字并标记「手改」；失焦才重翻另一侧，且只在内容非空、
  // 另一侧没被手改过时才发请求——手改过的字永远不被自动译文覆盖。
  const editCell = (index: number, side: TranslateSide, value: string) => {
    touchedRef.current.add(`${index}:${side}`);
    touchedRef.current.delete(`${index}:${side === 'zh' ? 'en' : 'zh'}`);
    seqRef.current[`${index}:${side}`] = (seqRef.current[`${index}:${side}`] || 0) + 1;
    const opposite = `${index}:${side === 'zh' ? 'en' : 'zh'}`;
    seqRef.current[opposite] = (seqRef.current[opposite] || 0) + 1;
    commitRows(prev => prev.map((row, i) => i === index ? { ...row, [side]: value } : row));
    const slot = `${index}:${side}`;
    window.clearTimeout(timers.current[slot]);
    timers.current[slot] = window.setTimeout(() => blurCell(index, side), 600);
  };
  const blurCell = (index: number, side: TranslateSide) => {
    const timer = `${index}:${side}`;
    window.clearTimeout(timers.current[timer]);
    delete timers.current[timer];
    if (!api) return;
    const row = rowsRef.current[index];
    if (!row) return;
    const target: TranslateSide = side === 'zh' ? 'en' : 'zh';
    if (touchedRef.current.has(`${index}:${target}`)) return;
    const source = row[side].trim();
    if (!source) return;
    const slot = `${index}:${side}`;
    const seq = (seqRef.current[slot] || 0) + 1;
    seqRef.current[slot] = seq;
    setBusy(prev => new Set(prev).add(slot));
    const task = retranslateLine(api, source, side)
      .then(result => {
        if (!result || seqRef.current[slot] !== seq) return;
        const next = rowsRef.current.map((item, i) => i === index ? { ...item, [target]: result, from: 'google' as const } : item);
        commitRows(() => next);
        if (onUpdate && next.every(item => item.en.trim())) onUpdate(rowsToPrompt(next));
      })
      .catch((e: any) => {
        setError(`翻译失败：${String(e?.message || e)}`);
        onToast(`翻译失败：${String(e?.message || e)}`);
      })
      .finally(() => {
        pendingRef.current.delete(task);
        if (seqRef.current[slot] !== seq) return;
        setBusy(prev => { const next = new Set(prev); next.delete(slot); return next; });
      });
    pendingRef.current.add(task);
  };

  if (!open || typeof document === 'undefined') return null;

  const copyLines = (side: 'zh' | 'en') => {
    const list = rowsRef.current.map(row => row[side]).filter(Boolean);
    if (!list.length) return onToast(`还没有可复制的${side === 'zh' ? '中文' : '英文'}`);
    // 英文复制与「应用」同一种写法：逗号分隔，粘进提示词即用。
    api?.copy(list.join(side === 'en' ? PROMPT_TAG_SEPARATOR : '\n'));
    onToast(`已复制 ${list.length} 条${side === 'zh' ? '中文' : '英文'}`);
  };
  const apply = async () => {
    if (!onApply || applying) return;
    setApplying(true);
    try {
      // 点「应用」时若还有格子处于焦点，先让它失焦触发重翻；再等所有在飞的重翻落地，
      // 最后按最新对照表写回，保证刚改完的中文能被翻成英文一起应用。
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && box.current?.contains(focused)) focused.blur();
      while (pendingRef.current.size) await Promise.allSettled([...pendingRef.current]);
      const current = rowsRef.current;
      const next = rowsToPrompt(current);
      if (!next.trim()) return onToast('还没有可应用的英文词条');
      const count = current.filter(row => (row.en.trim() || row.text).trim()).length;
      onApply(next);
      onToast(`已应用 ${count} 条到原文（逗号分隔）`);
    } finally {
      setApplying(false);
    }
  };

  return createPortal(
    <div ref={box} className="xlate-card" role="dialog" aria-label="提示词翻译对照"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
      <header className="xlate-head">
        <Languages size={13} aria-hidden="true" />
        <span>翻译对照</span>
        <span className="xlate-meta">{loading ? '查询中…' : `${translated}/${rows.length} 条`}</span>
        <span className="grow" />
        <button type="button" className="icon-button" title="关闭（Esc）" aria-label="关闭翻译" onClick={onClose}>
          <X size={13} />
        </button>
      </header>
      {error && <p className="xlate-error">{error}</p>}
      <div className="xlate-list">
        {loading && <p className="xlate-empty">正在逐条翻译…</p>}
        {!loading && !rows.length && !error && <p className="xlate-empty">这段里没有可翻译的词条。</p>}
        {rows.map((row, index) => {
          const zhBusy = busy.has(`${index}:zh`);
          const enBusy = busy.has(`${index}:en`);
          return (
            <div key={row.id} className="xlate-row">
              <div className="xlate-lines">
                <input className="xline xline-zh" aria-label="中文" title="改这行后失焦，会自动重翻英文（英文手改过则不覆盖）"
                  value={row.zh} placeholder="中文"
                  onChange={event => editCell(index, 'zh', event.target.value)}
                  onBlur={() => blurCell(index, 'zh')} />
                <input className="xline xline-en" aria-label="英文" title="改这行后失焦，会自动重翻中文（中文手改过则不覆盖）"
                  value={row.en} placeholder="英文"
                  onChange={event => editCell(index, 'en', event.target.value)}
                  onBlur={() => blurCell(index, 'en')} />
              </div>
              <div className="xlate-rowside">
                {Math.abs(row.weight - 1) > 0.001 && <span className="xlate-weight">{row.weight}</span>}
                {zhBusy || enBusy ? <span className="xlate-busy">翻译中…</span>
                  : row.from ? <span className="xlate-from">{row.from === 'dict' ? '词典' : 'Google'}</span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <footer className="xlate-foot">
        <span className="muted small-text" title="改字后失焦会自动重翻另一侧；你手改过的那一侧不会被自动译文覆盖。应用写英文行，词条之间用逗号分隔。">
          每个逗号对应一条，修改后自动翻译并写回
        </span>
        <span className="grow" />
        <button type="button" className="ghost small" onClick={() => copyLines('zh')} disabled={!translated}>复制中文</button>
        <button type="button" className="ghost small" onClick={() => copyLines('en')} disabled={!translated}>复制英文</button>
        {onApply && <button type="button" className="primary small" onClick={() => void apply()} disabled={!rows.length || applying}>
          <Check size={13} aria-hidden="true" /> {applying ? '保存中…' : '完成'}
        </button>}
      </footer>
    </div>,
    document.body
  );
}
