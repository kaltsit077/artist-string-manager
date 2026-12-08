import { useEffect, useMemo, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { blockCount, blockText, entryBlocks, groupLabel, type Block } from '../../lib/domain';
import type { Groups } from '../../types';
import { DictPanel } from '../dict/DictPanel';
import { Modal } from '../ui/Modal';

// 整串块视图：按分类分块，词条可在块间拖动、整块缩放权重，并与文本模式互转。
export function BlockEditor(props: {
  open: boolean;
  title: string;
  text: string;
  separator: string;
  groups: Groups;
  onClose: () => void;
  onToast: (message: string) => void;
  onCopy: (text: string) => void;
  onSaveAs?: (text: string, count: number) => void;
  onOverwrite?: (text: string, count: number) => void;
  onReparse?: (text: string) => void;
}) {
  const { open, title, text, separator, groups, onClose, onToast, onCopy, onSaveAs, onOverwrite, onReparse } = props;
  const api = getApi();
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [mode, setMode] = useState<'blocks' | 'text'>('blocks');
  const [textValue, setTextValue] = useState('');
  const [sep, setSep] = useState(separator);
  const [dictBlock, setDictBlock] = useState<number | null>(null);
  const drag = useRef<{ kind: 'tag' | 'block'; bi: number; ti?: number } | null>(null);
  const [dropKey, setDropKey] = useState('');

  useEffect(() => {
    if (!open) return;
    setSep(separator);
    setMode('blocks');
    setDictBlock(null);
    let alive = true;
    (async () => {
      try {
        const parsed = await api?.promptParse(text) ?? { entries: [] };
        if (!alive) return;
        setBlocks(entryBlocks(parsed.entries || []));
        setTextValue(text);
      } catch (e: any) {
        if (alive) onToast(`解析失败：${e?.message || e}`);
      }
    })();
    return () => { alive = false; };
  }, [open, text, separator, api, onToast]);

  const output = useMemo(() => (mode === 'blocks' ? blockText(blocks, sep) : textValue), [mode, blocks, sep, textValue]);
  const count = blockCount(blocks);

  const moveTag = (fromBi: number, fromTi: number, toBi: number, toTi: number | null, after: boolean) => {
    setBlocks(prev => {
      const next = prev.map(block => ({ ...block, tags: [...block.tags] }));
      const source = next[fromBi], target = next[toBi];
      if (!source || !target) return prev;
      let index = toTi === null ? target.tags.length : toTi + (after ? 1 : 0);
      if (fromBi === toBi && fromTi < index) index--;
      if (source === target && fromTi === index) return prev;
      const [tag] = source.tags.splice(fromTi, 1);
      if (!tag) return prev;
      target.tags.splice(index, 0, tag);
      return next;
    });
  };

  const moveBlock = (fromBi: number, toBi: number, after: boolean) => {
    setBlocks(prev => {
      let index = toBi + (after ? 1 : 0);
      if (fromBi < index) index--;
      if (index === fromBi) return prev;
      const next = [...prev];
      const [block] = next.splice(fromBi, 1);
      if (!block) return prev;
      next.splice(index, 0, block);
      return next;
    });
  };

  const scale = (bi: number, factor: number) => {
    setBlocks(prev => prev.map((block, index) => index === bi
      ? { ...block, tags: block.tags.map(tag => ({ ...tag, weight: Math.max(-10, Math.min(10, Math.round(Number(tag.weight || 1) * factor * 100) / 100)) })) }
      : block));
    onToast(`「${blocks[bi]?.cat || ''}」权重 ×${factor}`);
  };

  const toggleText = async () => {
    if (mode === 'blocks') { setTextValue(blockText(blocks, sep)); setMode('text'); return; }
    try {
      const parsed = await api?.promptParse(textValue) ?? { entries: [] };
      setBlocks(entryBlocks(parsed.entries || []));
      setMode('blocks');
    } catch (e: any) { onToast(`解析失败：${e?.message || e}`); }
  };

  return (
    <Modal
      open={open}
      title={`整串块视图 · ${title || '未命名'}`}
      subtitle={`${blocks.length} 块 · ${count} 条 · ${output.length} 字符`}
      onClose={onClose}
      size="wide"
      footer={(
        <>
          <button type="button" className="ghost" onClick={() => onCopy(output)}>复制</button>
          {onReparse && <button type="button" className="ghost" onClick={() => onReparse(output)}>重新解析入库</button>}
          {onSaveAs && <button type="button" className="ghost" onClick={() => onSaveAs(output, count)}>另存新整串</button>}
          {onOverwrite && <button type="button" className="primary" onClick={() => onOverwrite(output, count)}>覆盖保存</button>}
          <button type="button" className="ghost" onClick={onClose}>关闭</button>
        </>
      )}
    >
      <div className="be-toolbar">
        <button type="button" className="ghost small" onClick={toggleText}>{mode === 'blocks' ? '文本模式' : '块模式'}</button>
        <label className="be-sep">
          分隔符
          <input value={sep} maxLength={6} onChange={event => setSep(event.target.value.replaceAll('\\n', '\n'))} />
        </label>
        <span className="muted">拖词条换分类，拖块标题换顺序</span>
      </div>

      <div className={`be-body${dictBlock !== null ? ' with-drawer' : ''}`}>
        <div className="be-main">
          {mode === 'text' ? (
            <textarea className="be-text" value={textValue} spellCheck={false} onChange={event => setTextValue(event.target.value)} />
          ) : (
            <div className="be-blocks">
              {blocks.map((block, bi) => (
                <section
                  key={`${block.cat}-${bi}`}
                  className={`be-block${dropKey === `b${bi}` ? ' is-drop' : ''}`}
                  onDragOver={event => { if (drag.current) { event.preventDefault(); setDropKey(`b${bi}`); } }}
                  onDragLeave={() => setDropKey(prev => (prev === `b${bi}` ? '' : prev))}
                  onDrop={event => {
                    event.preventDefault();
                    setDropKey('');
                    const from = drag.current;
                    drag.current = null;
                    if (!from) return;
                    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                    const after = event.clientY > rect.top + rect.height / 2;
                    if (from.kind === 'block') { moveBlock(from.bi, bi, after); return; }
                    const tagEl = (event.target as HTMLElement).closest('.be-tag') as HTMLElement | null;
                    moveTag(from.bi, from.ti ?? 0, bi, tagEl ? Number(tagEl.dataset.ti) : null, after);
                  }}
                >
                  <header
                    className="be-head"
                    draggable
                    onDragStart={() => { drag.current = { kind: 'block', bi }; }}
                    onDragEnd={() => { drag.current = null; setDropKey(''); }}
                  >
                    <span className="be-grip">⋮⋮</span>
                    <span className="be-title">{block.cat === '未分类' ? '未分类' : groupLabel(groups, block.cat)}</span>
                    <span className="be-n">{block.tags.length}</span>
                    <span className="be-tools">
                      <button type="button" className="mini" title="整块权重 ×0.9" onClick={() => scale(bi, 0.9)}>−10%</button>
                      <button type="button" className="mini" title="整块权重 ×1.1" onClick={() => scale(bi, 1.1)}>+10%</button>
                      <button type="button" className="mini" title="用词典加词" onClick={() => setDictBlock(bi)}>＋</button>
                      <button
                        type="button" className="mini danger" title="移除这个块"
                        onClick={() => setBlocks(prev => prev.filter((_, index) => index !== bi))}
                      >×</button>
                    </span>
                  </header>
                  <div className="be-tags">
                    {block.tags.length === 0 && <span className="be-empty">拖词条到这里，或点右上角 ＋ 用词典加</span>}
                    {block.tags.map((tag, ti) => (
                      <span
                        key={`${tag.text}-${ti}`}
                        className="be-tag"
                        data-ti={ti}
                        draggable
                        onDragStart={() => { drag.current = { kind: 'tag', bi, ti }; }}
                        onDragEnd={() => { drag.current = null; }}
                        title={tag.zh ? `${tag.text}\n中文：${tag.zh}` : tag.text}
                      >
                        <input
                          className="be-w"
                          type="number"
                          step="0.1"
                          min="-10"
                          max="10"
                          value={tag.weight}
                          onChange={event => {
                            const value = Number(event.target.value);
                            setBlocks(prev => prev.map((item, index) => index === bi
                              ? { ...item, tags: item.tags.map((t, i) => (i === ti ? { ...t, weight: Number.isFinite(value) ? value : 1 } : t)) }
                              : item));
                          }}
                        />
                        <span className="be-name">{tag.text}</span>
                        {tag.zh && <span className="be-zh">{tag.zh}</span>}
                        <button
                          type="button" className="be-del" title="移除"
                          onClick={() => setBlocks(prev => prev.map((item, index) => index === bi
                            ? { ...item, tags: item.tags.filter((_, i) => i !== ti) }
                            : item))}
                        >×</button>
                      </span>
                    ))}
                  </div>
                </section>
              ))}
              {blocks.length === 0 && <p className="empty-hint">没有解析到词条。</p>}
            </div>
          )}
        </div>

        {dictBlock !== null && (
          <aside className="be-drawer">
            <DictPanel
              title={`加入「${blocks[dictBlock]?.cat === '未分类' ? '未分类' : groupLabel(groups, blocks[dictBlock]?.cat || '')}」`}
              separator={sep}
              autoFocus
              onClose={() => setDictBlock(null)}
              onToast={onToast}
              onAdd={item => {
                setBlocks(prev => prev.map((block, index) => index === dictBlock
                  ? { ...block, tags: [...block.tags, { text: item.tag, weight: 1, zh: item.zh || '' }] }
                  : block));
                onToast(`已加入：${item.tag}`);
              }}
            />
          </aside>
        )}
      </div>
    </Modal>
  );
}
