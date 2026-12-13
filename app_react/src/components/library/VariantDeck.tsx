import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, CornerUpRight, ImageOff, Link2 } from 'lucide-react';
import { cardParts, resolveVariants } from '../../lib/domain';
import { getApi } from '../../lib/api';
import { useThumb } from '../../lib/thumbs';
import type { Entry, Groups, Tag, VariantRef } from '../../types';
import { Modal } from '../ui/Modal';

// 变体面板：一条「画面质量」卡下挂多版画师串，左右翻页看各自的预览图。
// 数据只存引用（group + name），画师串卡改权重这里跟着变；引用失效时显示「已失效」而不是消失。
//
// 整串卡在这里就是「正面 + 负面 + 当前画师串」三段：正面/负面直接改（停手 600ms 落库），
// 与历史详情页的「提示词 / 负向词」同一套版面，只是这两段在这里可编辑。

function Thumb(props: { folder?: string; file?: string; className?: string; empty?: React.ReactNode }) {
  const { folder, file, className, empty } = props;
  const src = useThumb(folder, file || '');
  if (!src) return <span className={`${className || ''} vd-empty`}>{empty ?? <ImageOff size={16} />}</span>;
  return <img className={className} src={src} alt="" loading="lazy" draggable={false} />;
}

/** 词条数：按逗号/换行切，用于候选列表显示「N 词」，不解析权重。 */
function tagCount(text: string): number {
  return String(text || '').split(/[,\n]/).filter(item => item.trim()).length;
}

/** 权重摘要：把 `1.2::artist:a::, artist:b` 拆成可读的几行，方便一眼看出这版微调了什么。 */
function weightLines(text: string): Array<{ tag: string; weight: number }> {
  return String(text || '')
    .split(/[,\n]/)
    .map(raw => raw.trim())
    .filter(Boolean)
    .map(raw => {
      const hit = raw.match(/^(-?\d+(?:\.\d+)?)::(.+)::$/);
      if (!hit) return { tag: raw, weight: 1 };
      return { tag: hit[2].trim(), weight: Number(hit[1]) };
    });
}

export function VariantDeck(props: {
  open: boolean;
  base: Entry | null;
  groups: Groups;
  onClose: () => void;
  onBind: (refs: VariantRef[]) => void;
  /** 改这条整串卡的正文：正面 text / 负面 negative。实现方负责落库。 */
  onEdit: (patch: Partial<Tag>) => void;
  onCopy: (text: string, message?: string) => void;
  /** 把「正面 + 当前画师串 + 负面」一起送进生图。 */
  onApply?: (payload: { text: string; negative: string }) => void;
  /** 拖入图片设为当前预览：入参是当前卡片条目（有变体时是被翻到的那张）。 */
  onImportPreview?: (entry: Entry, source: string) => Promise<void>;
}) {
  const { open, base, groups, onClose, onBind, onEdit, onCopy, onApply, onImportPreview } = props;
  const [index, setIndex] = useState(0);
  const [bindOpen, setBindOpen] = useState(false);
  const [bindQuery, setBindQuery] = useState('');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState({ positive: '', negative: '' });
  const [dragOver, setDragOver] = useState(false);

  const variants = useMemo(() => resolveVariants(groups, base?.tag.variants), [groups, base]);
  const usable = variants.length;
  const current = usable ? variants[Math.min(index, usable - 1)] : null;

  // 换一条底座卡就回到第一页，避免沿用上一条的页码。
  useEffect(() => { setIndex(0); setBindOpen(false); }, [base?.tag]);

  // 草稿只在「打开 / 换卡」时从卡上读一次：编辑过程中落库会刷新 base.tag，
  // 若跟着 base.tag 重置，光标会被打断。所以用「组 + 下标」这种编辑时不变的身份。
  const baseKey = base ? `${base.group}\u0000${base.index ?? ''}` : '';
  useEffect(() => {
    if (!open) return;
    setDraft({ positive: base?.tag.text || '', negative: base?.tag.negative || '' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, baseKey]);

  // 停手 600ms 落库（与提示词分段同一节奏）；关面板时立刻把未落的改动写掉。
  const pending = useRef<{ positive: string; negative: string } | null>(null);
  const timer = useRef(0);
  const flush = () => {
    if (timer.current) { window.clearTimeout(timer.current); timer.current = 0; }
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    const positive = next.positive.trim();
    const negative = next.negative.trim();
    if (!positive) return; // 正面清空不是有效状态，丢弃这次输入
    const patch: Partial<Tag> = { text: positive };
    if (negative) patch.negative = negative; else patch.negative = '';
    onEdit(patch);
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (field: 'positive' | 'negative', value: string) => {
    const next = { ...draft, [field]: value };
    setDraft(next);
    pending.current = next;
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  };

  useEffect(() => {
    if (!open || bindOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') setIndex(prev => (usable ? (prev - 1 + usable) % usable : 0));
      if (event.key === 'ArrowRight') setIndex(prev => (usable ? (prev + 1) % usable : 0));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, bindOpen, usable]);

  if (!base) return null;

  const close = () => { flush(); onClose(); };

  // 展示页的图片位接外部拖入：有变体时落到当前那张卡，没有变体时落到底座卡自身。
  const previewEntry: Entry | null = current?.entry || base;
  const onStageDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    if (!previewEntry || !onImportPreview) return;
    const file = Array.from(event.dataTransfer.files).find(item => item.type.startsWith('image/'));
    if (!file) return;
    const api = getApi();
    const path = api?.filePath(file);
    if (path) void onImportPreview(previewEntry, path);
  };

  const step = (delta: number) => {
    if (!usable) return;
    setIndex(prev => (prev + delta + usable) % usable);
  };

  const openBind = () => {
    const key = (ref: VariantRef) => `${ref.group}\u0000${ref.name}`;
    setChecked(new Set((base.tag.variants || []).map(key)));
    setBindQuery('');
    setBindOpen(true);
  };

  // 只列卡片式分组（画师串、画面质量这类整串卡），compact 分组的单 tag 不适合当变体。
  const candidates = Object.keys(groups)
    .filter(name => groups[name]?.layout !== 'compact' && (groups[name]?.tags || []).length > 0)
    .sort((a, b) => (a === '画师串' ? -1 : b === '画师串' ? 1 : 0));
  const bindSearch = bindQuery.trim().toLocaleLowerCase();

  const negativeText = draft.negative.trim();

  return (
    <>
      <Modal
        open={open && !bindOpen}
        size="wide"
        title={base.tag.display_name?.trim() || '画面质量'}
        subtitle={`${usable} 版画师串${usable ? ` · 第 ${Math.min(index, usable - 1) + 1} 版` : ''} · 正面与负面都可直接改`}
        onClose={close}
        footer={(
          <>
            <button type="button" className="ghost" onClick={openBind}><Link2 size={13} /> 绑定画师串…</button>
            <span className="grow" />
            {onApply && (
              <button type="button" className="ghost"
                onClick={() => {
                  const text = cardParts({ ...base.tag, text: draft.positive, negative: negativeText }, current?.entry?.tag.text || '').positive;
                  onApply({ text, negative: negativeText });
                  close();
                }}>
                <CornerUpRight size={13} /> 应用到生图
              </button>
            )}
            <button type="button" className="ghost" disabled={!current?.entry}
              onClick={() => current?.entry && onCopy(current.entry.tag.text, '画师串已复制')}>
              <Copy size={13} /> 复制画师串
            </button>
            <button type="button" className="ghost" disabled={!negativeText}
              onClick={() => onCopy(negativeText, '负面提示词已复制')}>
              <Copy size={13} /> 复制负面
            </button>
            <button type="button" className="primary"
              onClick={() => onCopy(cardParts({ ...base.tag, text: draft.positive, negative: negativeText }, current?.entry?.tag.text || '').positive, '正面（含当前画师串）已复制')}>
              <Copy size={13} /> 复制正面
            </button>
          </>
        )}
      >
        <div className="vd">
          <div className={`vd-stage${dragOver ? ' is-drop' : ''}`}
            onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragOver(true); } }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onStageDrop}>
            {current?.entry ? (
              <Thumb
                className="vd-image"
                folder={current.entry.tag.folder}
                file={current.entry.tag.preview_file}
                empty={(
                  <div className="vd-placeholder">
                    <ImageOff size={22} />
                    <p>这一版还没有预览图</p>
                    <p className="muted small-text">把图片拖到这里即可导入</p>
                  </div>
                )}
              />
            ) : base?.tag ? (
              // 0 关联也要有展示页：显示底座卡自身正文与预览，可拖入图片。
              <Thumb
                className="vd-image"
                folder={base.tag.folder}
                file={base.tag.preview_file}
                empty={(
                  <div className="vd-placeholder">
                    <ImageOff size={22} />
                    <p>这张卡还没有预览图</p>
                    <p className="muted small-text">把图片拖到这里，或点下方「绑定画师串…」</p>
                  </div>
                )}
              />
            ) : (
              <div className="vd-placeholder">
                <ImageOff size={22} />
                <p>{usable ? '这一版还没有预览图' : '还没有绑定画师串'}</p>
                <p className="muted small-text">
                  {usable ? '把图片拖到这里即可导入' : '把图片拖到这里，或点下方「绑定画师串…」挑几版画师串'}
                </p>
              </div>
            )}
            {usable > 1 && (
              <>
                <button type="button" className="vd-nav is-prev" title="上一版（←）" onClick={() => step(-1)}>
                  <ChevronLeft size={20} />
                </button>
                <button type="button" className="vd-nav is-next" title="下一版（→）" onClick={() => step(1)}>
                  <ChevronRight size={20} />
                </button>
              </>
            )}
          </div>

          <aside className="vd-side">
            <p className="vd-label">正面提示词</p>
            <textarea
              className="vd-text"
              aria-label="正面提示词"
              spellCheck={false}
              rows={6}
              value={draft.positive}
              placeholder="这条质量串的正面正文"
              onChange={event => edit('positive', event.target.value)}
            />
            <p className="vd-label">负面提示词</p>
            <textarea
              className="vd-text"
              aria-label="负面提示词"
              spellCheck={false}
              rows={4}
              value={draft.negative}
              placeholder="留空表示这条卡没有负面"
              onChange={event => edit('negative', event.target.value)}
            />

            <p className="vd-label">当前画师串{current ? `（${weightLines(current.entry?.tag.text || '').length} 词）` : ''}</p>
            {current ? (
              <>
                <div className="vd-title">
                  <strong>{current.label}</strong>
                  {!current.entry && <span className="vd-stale">已失效</span>}
                </div>
                <ul className="vd-weights">
                  {weightLines(current.entry?.tag.text || '').map((line, i) => (
                    <li key={`${line.tag}-${i}`}>
                      <span className={`vd-weight${line.weight === 1 ? ' is-plain' : ''}`}>{line.weight}</span>
                      <span className="vd-tag">{line.tag.replace(/^artist\s*[:：]\s*/i, '')}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted small-text">点下方「绑定画师串…」挑几版挂到这条质量词上。</p>
            )}
          </aside>
        </div>

        {usable > 1 && (
          <div className="vd-strip">
            {variants.map((item, i) => (
              <button
                key={`${item.ref.group}-${item.ref.name}-${i}`}
                type="button"
                className={`vd-thumb${i === Math.min(index, usable - 1) ? ' is-current' : ''}`}
                title={item.label}
                onClick={() => setIndex(i)}
              >
                {item.entry
                  ? <Thumb folder={item.entry.tag.folder} file={item.entry.tag.preview_file} />
                  : <span className="vd-empty"><ImageOff size={14} /></span>}
                <span className="vd-thumb-name">{item.label}</span>
              </button>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={bindOpen}
        size="md"
        title="绑定画师串"
        subtitle={`勾选要挂到「${base.tag.display_name?.trim() || '这条卡'}」下的画师串，顺序按勾选先后`}
        onClose={() => setBindOpen(false)}
        footer={(
          <>
            <button type="button" className="ghost" onClick={() => setBindOpen(false)}>取消</button>
            <button type="button" className="primary" onClick={() => {
              const refs: VariantRef[] = [];
              for (const name of Object.keys(groups)) {
                for (const tag of groups[name]?.tags || []) {
                  const key = `${name}\u0000${String(tag.display_name || tag.text).trim()}`;
                  if (checked.has(key)) refs.push({ group: name, name: String(tag.display_name || tag.text).trim() });
                }
              }
              onBind(refs);
              setBindOpen(false);
            }}>保存绑定</button>
          </>
        )}
      >
        <div className="vd-bind">
          <input
            className="search-input"
            type="search"
            value={bindQuery}
            placeholder="搜索卡片名…"
            onChange={event => setBindQuery(event.target.value)}
          />
          {candidates.map(name => {
            const rows = (groups[name]?.tags || []).filter(tag => !bindSearch
              || String(tag.display_name || tag.text).toLocaleLowerCase().includes(bindSearch));
            if (!rows.length) return null;
            return (
              <section key={name} className="vd-bind-group">
                <h3>{name}</h3>
                {rows.map(tag => {
                  const label = String(tag.display_name || tag.text).trim();
                  const key = `${name}\u0000${label}`;
                  return (
                    <label key={key} className="vd-bind-row">
                      <input
                        type="checkbox"
                        checked={checked.has(key)}
                        onChange={event => setChecked(prev => {
                          const next = new Set(prev);
                          if (event.target.checked) next.add(key); else next.delete(key);
                          return next;
                        })}
                      />
                      <span className="vd-bind-name">{label}</span>
                      <span className="muted small-text">{tagCount(tag.text)} 词</span>
                    </label>
                  );
                })}
              </section>
            );
          })}
          {!candidates.some(name => (groups[name]?.tags || []).some(tag => !bindSearch
            || String(tag.display_name || tag.text).toLocaleLowerCase().includes(bindSearch))) && (
            <p className="muted small-text">没有匹配的卡片。变体只从卡片式分组里挑（画师串、画面质量这类）。</p>
          )}
        </div>
      </Modal>
    </>
  );
}
