import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Languages, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { translatePrompt, type TranslatedTag } from '../../lib/translate';

/**
 * 翻译结果浮层：贴在右键位置，一行一个词条。
 *
 * 只展示与复制，不写回提示词：中文不能进 NAI 正文。中文优先取离线词典，
 * 词典没有的才走 Google（密钥在「词典 → Google 翻译设置」里配）。
 */
export function TranslateCard(props: {
  open: boolean;
  text: string;
  /** 触发时的光标位置：浮层贴着右键点出现，再夹回视口内。 */
  at: { x: number; y: number } | null;
  onClose: () => void;
  onToast: (message: string) => void;
}) {
  const { open, text, at, onClose, onToast } = props;
  const api = getApi();
  const box = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<TranslatedTag[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // 每次打开重新翻：翻译结果不进任何缓存，原文改了也立刻反映。
  useEffect(() => {
    if (!open || !api) return;
    let alive = true;
    setLoading(true);
    setRows([]);
    setError('');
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

  const translated = useMemo(() => rows.filter(row => row.zh).length, [rows]);

  if (!open || typeof document === 'undefined') return null;

  const copyAll = () => {
    const list = rows.map(row => row.zh).filter(Boolean);
    if (!list.length) return onToast('还没有可复制的中文');
    api?.copy(list.join('\n'));
    onToast(`已复制 ${list.length} 条中文`);
  };

  return createPortal(
    <div ref={box} className="xlate-card" role="dialog" aria-label="提示词翻译"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
      <header className="xlate-head">
        <Languages size={13} aria-hidden="true" />
        <span>翻译</span>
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
        {rows.map(row => (
          <div key={`${row.text}\u0000${row.weight}`} className="xlate-row">
            <span className="xlate-tag" title={row.text}>{row.text}</span>
            {Math.abs(row.weight - 1) > 0.001 && <span className="xlate-weight">{row.weight}</span>}
            <span className="xlate-zh" title={row.zh || undefined}>
              {row.zh || <span className="xlate-miss">未找到中文</span>}
            </span>
            {row.from && <span className="xlate-from">{row.from === 'dict' ? '词典' : 'Google'}</span>}
          </div>
        ))}
      </div>
      <footer className="xlate-foot">
        <span className="muted small-text">只用于查看，不改提示词</span>
        <span className="grow" />
        <button type="button" className="ghost small" onClick={copyAll} disabled={!translated}>复制中文</button>
      </footer>
    </div>,
    document.body
  );
}
