import { useEffect, useMemo, useState } from 'react';
import { getApi } from '../../lib/api';
import {
  catClass, findLibraryMatches, formatTag, groupLabel, isSectionMarkerText, type LibraryMatch
} from '../../lib/domain';
import { useThumb } from '../../lib/thumbs';
import { useLibrary } from '../../store/library';
import type { ParsedEntry } from '../../types';
import { Modal } from '../ui/Modal';

type Mode = 'merge' | 'artist' | 'tag';

function PmThumb({ folder, file, letter }: { folder?: string; file?: string; letter: string }) {
  const src = useThumb(folder, file || '');
  if (src) return <img className="pm-thumb" src={src} alt="" />;
  return <span className="pm-thumb pm-thumb-empty">{letter}</span>;
}

// 粘贴匹配：一步完成「读剪贴板 → 解析 → 按分类分块 → 命中库内条目」。
// 旧版最省事的入口，粘完就能选几条直接加进组合，不必走完整的入库确认流程。
export function PasteMatchPanel({ open, raw, mode, onClose, onOpenCombo, onGoImport }: {
  open: boolean;
  raw: string;
  mode: Mode;
  onClose: () => void;
  onOpenCombo: () => void;
  onGoImport: (entries: ParsedEntry[]) => void;
}) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, toast } = lib;

  const [entries, setEntries] = useState<ParsedEntry[]>([]);
  const [matches, setMatches] = useState<LibraryMatch[]>([]);
  const [unmatched, setUnmatched] = useState<ParsedEntry[]>([]);
  const [negative, setNegative] = useState(0);
  const [picked, setPicked] = useState<Set<number>>(() => new Set<number>());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const text = raw.trim();
    if (!text) { setEntries([]); setMatches([]); setUnmatched([]); setPicked(new Set()); return; }
    let alive = true;
    setBusy(true);
    (async () => {
      try {
        const parsed = await api?.promptParse(text);
        const all = (parsed?.entries || [])
          .filter(entry => entry.text && !isSectionMarkerText(entry.text))
          .slice(0, 300);
        const positive = all
          .filter(entry => !entry.negative)
          .map(entry => (mode === 'artist'
            ? { ...entry, text: String(entry.text).replace(/^artist\s*[:：]\s*/i, '').trim() }
            : entry));
        const result = findLibraryMatches(groups, positive);
        if (!alive) return;
        setEntries(positive);
        setNegative(all.length - positive.length);
        setMatches(result.matches);
        setUnmatched(result.unmatched);
        setPicked(new Set(result.matches.map((_, index) => index)));
        if (!positive.length) toast(all.length ? '只解析到负面提示词，已忽略' : '没有解析到词条');
      } catch (e: any) {
        if (alive) toast(`解析失败：${e?.message || e}`);
      } finally {
        if (alive) setBusy(false);
      }
    })();
    return () => { alive = false; };
    // groups 故意不进依赖：库刷新不该把用户已经点掉的选中重置掉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, raw, mode]);

  const blocks = useMemo(() => {
    const map = new Map<string, ParsedEntry[]>();
    for (const entry of entries) {
      const cat = entry.suggested || '未分类';
      if (!map.has(cat)) map.set(cat, []);
      map.get(cat)!.push(entry);
    }
    return [...map.entries()];
  }, [entries]);

  const matchGroups = useMemo(() => {
    const map = new Map<string, Array<{ match: LibraryMatch; index: number }>>();
    matches.forEach((match, index) => {
      if (!map.has(match.group)) map.set(match.group, []);
      map.get(match.group)!.push({ match, index });
    });
    return [...map.entries()];
  }, [matches]);

  const toggle = (index: number) => {
    setPicked(prev => {
      const next = new Set(prev);
      next.has(index) ? next.delete(index) : next.add(index);
      return next;
    });
  };

  const formatMatch = (match: LibraryMatch) => {
    const weight = Number(match.entry.weight ?? 1);
    // 走统一的 formatTag：画师组会自动补 artist:、带上前后缀，避免复制出去缺前缀。
    return formatTag(groups, match.group, { ...match.tag, weight });
  };

  const copyPicked = () => {
    const list = matches.filter((_, index) => picked.has(index));
    if (!list.length) return toast('没有选中的匹配项');
    void lib.copyText(list.map(formatMatch).join(', '), `已复制 ${list.length} 条匹配`);
  };

  const addPickedToCombo = () => {
    const list = matches.filter((_, index) => picked.has(index));
    if (!list.length) return toast('没有选中的匹配项');
    for (const match of list) {
      const pasted = Number(match.entry.weight ?? 1);
      const own = Number(match.tag.weight ?? 1);
      // 粘贴串里的权重优先：生成副本进组合，别把 0.7 变成 1
      lib.addCombo(Math.abs(pasted - own) > 0.001
        ? { group: match.group, tag: { ...match.tag, weight: pasted } }
        : { group: match.group, tag: match.tag });
    }
    onOpenCombo();
    toast(`已把 ${list.length} 条匹配加入组合`);
  };

  const pickedCount = picked.size;

  return (
    <Modal
      open={open}
      size="wide"
      title="粘贴匹配"
      subtitle={busy
        ? '正在解析…'
        : `${entries.length} 条 · 库内匹配 ${matches.length} 条 · 未匹配 ${unmatched.length} 条${negative ? ` · 已忽略负面 ${negative} 条` : ''}`}
      onClose={onClose}
      footer={(
        <>
          <span className="pm-state">已选 {pickedCount}/{matches.length} 条匹配</span>
          <span className="grow" />
          <button type="button" className="ghost" onClick={onClose}>关闭</button>
          <button type="button" className="ghost" disabled={!pickedCount} onClick={copyPicked}>复制匹配</button>
          <button type="button" className="ghost" disabled={!entries.length} onClick={() => onGoImport(entries)}>去入库确认</button>
          <button type="button" className="primary" disabled={!pickedCount} onClick={addPickedToCombo}>加入组合</button>
        </>
      )}
    >
      <section className="pm-pane">
        <header className="pm-pane-head">
          <span>解析结果</span>
          <span className="pm-count">{entries.length} 条 · {blocks.length} 类</span>
        </header>
        <div className="pm-blocks">
          {blocks.length === 0 && !busy && <p className="empty-hint">没有解析到词条。</p>}
          {blocks.map(([cat, list]) => (
            <section key={cat} className={`pm-block ${catClass(cat)}`}>
              <header>
                <span className="pm-block-title">{cat === '未分类' ? '未分类' : groupLabel(groups, cat)}</span>
                <span className="pm-block-count">{list.length}</span>
              </header>
              <div className="pm-chip-wrap">
                {list.map((entry, index) => {
                  const weight = Number(entry.weight ?? 1);
                  return (
                    <span key={`${entry.text}-${index}`} className={`pm-chip ${catClass(cat)}`} title={entry.zh || entry.text}>
                      <span className={`chip-weight${weight === 1 ? ' dim' : ''}`}>{weight}</span>
                      <span className="pm-name">{entry.text}</span>
                      {entry.zh && <span className="pm-zh">{entry.zh}</span>}
                    </span>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </section>

      {matches.length > 0 ? (
        <section className="pm-pane">
          <header className="pm-pane-head">
            <span>库内匹配</span>
            <span className="pm-count">{matches.length} 条 · {matchGroups.length} 组</span>
            <span className="grow" />
            <button type="button" className="mini" onClick={() => setPicked(new Set(matches.map((_, index) => index)))}>全选</button>
            <button type="button" className="mini" onClick={() => setPicked(new Set())}>全不选</button>
          </header>
          <div className="pm-match-blocks">
            {matchGroups.map(([group, list]) => (
              <section key={group} className={`pm-match-group ${catClass(group)}`}>
                <header>
                  <span>{groupLabel(groups, group)}</span>
                  <span className="pm-block-count">{list.length}</span>
                </header>
                <div className="pm-grid">
                  {list.map(({ match, index }) => {
                    const own = Number(match.tag.weight ?? 1);
                    const pasted = Number(match.entry.weight ?? 1);
                    return (
                      <article
                        key={`${match.group}-${match.tag.text}-${index}`}
                        className={`pm-card${picked.has(index) ? ' is-picked' : ''} ${catClass(group)}`}
                        title={match.tag.text + (match.tag.note ? `\n${match.tag.note}` : '')}
                        onClick={() => toggle(index)}
                      >
                        <PmThumb
                          folder={match.tag.folder}
                          file={match.tag.preview_file}
                          letter={String(match.tag.display_name || match.tag.text || '?').slice(0, 1).toUpperCase()}
                        />
                        <div className="pm-body">
                          <div className="pm-title">{match.tag.display_name || match.tag.text}</div>
                          {match.tag.note && <div className="pm-zh">{match.tag.note}</div>}
                          <div className="pm-group">
                            {groupLabel(groups, group)}
                            {own !== 1 ? ` · 库权重 ${own}` : ''}
                            {Math.abs(pasted - own) > 0.001 ? ` · 粘贴权重 ${pasted}` : ''}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </section>
      ) : (
        <p className="empty-hint">{busy ? '' : '无匹配项'}</p>
      )}

      {unmatched.length > 0 && (
        <details className="pm-missing">
          <summary>库内没有（{unmatched.length}）</summary>
          <div className="pm-chip-wrap">
            {unmatched.map((entry, index) => (
              <span key={`${entry.text}-${index}`} className="pm-chip is-ghost" title={`库内没有：${entry.text}`}>
                <span className="pm-name">{entry.text}</span>
              </span>
            ))}
          </div>
        </details>
      )}
    </Modal>
  );
}
