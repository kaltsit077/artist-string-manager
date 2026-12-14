import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Languages, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { retranslateLine, rowsToPrompt, translatePrompt, type TranslatedTag, type TranslateSide } from '../../lib/translate';

/**
 * 翻译对照浮层：贴在右键位置，一行一个词条，每个词条中英两行、颜色区分（像拼音）。
 * 两行都可直接改，失焦只重翻另一侧；可把英文行（一行一个 + 去重）应用回原文。
 * 中文不进 NAI 正文，所以应用写的是英文行。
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
}) {
  const { open, text, at, onClose, onToast, onApply } = props;
  const api = getApi();
  const box = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<TranslatedTag[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // 正在重翻的行：key 用「词条 + 侧」，避免改一行时另一行跟着转圈。
  const [busy, setBusy] = useState<Set<string>>(new Set());

  // 每次打开重新翻：翻译结果不进任何缓存，原文改了也立刻反映。
  useEffect(() => {
    if (!open || !api) return;
    let alive = true;
    setLoading(true);
    setRows([]);
    setError('');
    setBusy(new Set());
    translatePrompt(api, text)
      .then(result => {
        if (!alive) return;
        setRows(result.rows);
        setError(result.error);
      })
      .catch((e: any) => { if (alive) setError(String(e?.message || e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, text, api]);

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
  const rowKey = (row: TranslatedTag) => `${row.text}\u0000${row.weight}`;

  // 编辑某一行只是本地改字；失焦才重翻另一侧，且只在内容真的变了时才发请求。
  const editCell = (index: number, side: TranslateSide, value: string) => {
    setRows(prev => prev.map((row, i) => i === index ? { ...row, [side]: value } : row));
  };
  const blurCell = (index: number, side: TranslateSide) => {
    if (!api) return;
    const row = rows[index];
    if (!row) return;
    const source = row[side].trim();
    if (!source) return;
    const target = side === 'zh' ? 'en' : 'zh';
    const key = `${rowKey(row)}\u0000${side}`;
    setBusy(prev => new Set(prev).add(key));
    void retranslateLine(api, source, side)
      .then(result => {
        if (!result) return;
        setRows(prev => prev.map((item, i) => i === index ? { ...item, [target]: result, from: 'google' } : item));
      })
      .catch((e: any) => onToast(`重翻失败：${String(e?.message || e)}`))
      .finally(() => setBusy(prev => { const next = new Set(prev); next.delete(key); return next; }));
  };

  if (!open || typeof document === 'undefined') return null;

  const copyLines = (side: 'zh' | 'en') => {
    const list = rows.map(row => row[side]).filter(Boolean);
    if (!list.length) return onToast(`还没有可复制的${side === 'zh' ? '中文' : '英文'}`);
    api?.copy(list.join('\n'));
    onToast(`已复制 ${list.length} 条${side === 'zh' ? '中文' : '英文'}`);
  };
  const apply = () => {
    if (!onApply) return;
    const next = rowsToPrompt(rows);
    if (!next.trim()) return onToast('还没有可应用的英文词条');
    onApply(next);
    onToast(`已应用 ${rows.length} 条到原文（一行一个 · 已去重）`);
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
          const zhKey = `${rowKey(row)}\u0000zh`;
          const enKey = `${rowKey(row)}\u0000en`;
          return (
            <div key={rowKey(row)} className="xlate-row">
              <div className="xlate-lines">
                <input className="xline xline-zh" aria-label="中文" title="改这行后失焦，会自动重翻英文"
                  value={row.zh} placeholder="中文"
                  onChange={event => editCell(index, 'zh', event.target.value)}
                  onBlur={() => blurCell(index, 'zh')} />
                <input className="xline xline-en" aria-label="英文" title="改这行后失焦，会自动重翻中文"
                  value={row.en} placeholder="英文"
                  onChange={event => editCell(index, 'en', event.target.value)}
                  onBlur={() => blurCell(index, 'en')} />
              </div>
              <div className="xlate-rowside">
                {Math.abs(row.weight - 1) > 0.001 && <span className="xlate-weight">{row.weight}</span>}
                {busy.has(zhKey) || busy.has(enKey) ? <span className="xlate-busy">翻译中…</span>
                  : row.from ? <span className="xlate-from">{row.from === 'dict' ? '词典' : 'Google'}</span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <footer className="xlate-foot">
        <span className="muted small-text">改字失焦自动重翻另一侧 · 应用写英文行</span>
        <span className="grow" />
        <button type="button" className="ghost small" onClick={() => copyLines('zh')} disabled={!translated}>复制中文</button>
        <button type="button" className="ghost small" onClick={() => copyLines('en')} disabled={!translated}>复制英文</button>
        {onApply && <button type="button" className="primary small" onClick={apply} disabled={!rows.length}>
          <Check size={13} aria-hidden="true" /> 应用
        </button>}
      </footer>
    </div>,
    document.body
  );
}
