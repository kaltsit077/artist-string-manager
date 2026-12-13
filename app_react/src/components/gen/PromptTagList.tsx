import { useEffect, useMemo, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { getApi } from '../../lib/api';
import { groupPromptTags, WEIGHT_PRESETS, type PromptTagGroup } from '../../lib/format';
import { RowDragHandle, useRowDrag } from '../ui/useRowDrag';

/**
 * 词条清单：分段正文的一行一条视图，可读也可改。
 * - 同一个词条（忽略大小写 / 下划线 / 空格）合成一组，组序 = 首次出现的顺序，重复项不再散落；
 * - 重复组标出来并显示 ×N，权重不同的同项并列显示，提醒「同一个词发了两遍」；
 * - 中文说明来自离线词典（`dict:lookup` 批量查、模块级缓存），查不到就只显示原文；
 * - 点词条跳回正文对应位置并选中；改权重、去重、删除都只改写同一段 textarea 的正文，
 *   不走第二套数据：改写规则全在 `lib/format.ts` 的 `mapPromptTags` 系列。
 */

// 中文缓存：键是 tagKey，查不到的记成哨兵值，避免每次展开都重查。
const ZH_MISSING = '\u0000';
const zhCache = new Map<string, string>();
const lookupKey = (text: string) => text.trim().toLowerCase();

// 权重档位（0.1~2.0）与右键加权菜单共用 lib/format 的 WEIGHT_PRESETS；正文里若有别的数值，
// 额外补一项，不让下拉框显示空白。

/** 权重说明：同项权重不同时并列显示，方便一眼看出冲突。 */
function weightLabel(group: PromptTagGroup): string {
  const values = [...new Set(group.weights)].filter(weight => weight !== 1);
  if (!values.length) return '';
  return values.map(weight => String(Number(weight.toFixed(2)))).join(' · ');
}

export function PromptTagList(props: {
  text: string;
  /** 这一段已停用 / 输入框被强制禁用：清单跟着变淡且不给操作。 */
  disabled?: boolean;
  /** 全部启用分段的「词条 → 所属段」索引：用来标出跨段重复（同一词在别段也写过）。 */
  shared?: Map<string, Array<{ id: string; name: string }>>;
  /** 本段 id：跨段标记里要去掉自己。 */
  selfId?: string;
  /** 点行时把正文里这一处选中（重复项逐次循环）。 */
  onLocate?: (start: number, end: number) => void;
  /** 改这个词条（含全部重复项）的权重，走 formatTagWeight 语法。 */
  onWeight?: (key: string, weight: number) => void;
  /** 同项去重：保留首次出现，删掉后面的重复项。 */
  onDedupe?: (key: string) => void;
  /** 从正文删掉这个词条的全部出现。 */
  onRemove?: (key: string) => void;
  /** 拖动一行（=一个归一组）调整正文顺序；参数是被拖的组与目标组的归一键。 */
  onReorder?: (key: string, targetKey: string) => void;
}) {
  const { text, disabled, shared, selfId, onLocate, onWeight, onDedupe, onRemove, onReorder } = props;
  const api = getApi();
  const [onlyDup, setOnlyDup] = useState(false);
  const [jumpAt, setJumpAt] = useState<Record<string, number>>({});
  const [, bump] = useState(0);
  const listRef = useRef<HTMLOListElement>(null);

  const groups = useMemo(() => groupPromptTags(text), [text]);
  const total = useMemo(() => groups.reduce((sum, group) => sum + group.count, 0), [groups]);
  const othersOf = (group: PromptTagGroup) => (shared?.get(group.key) || []).filter(seg => seg.id !== selfId);
  const isDup = (group: PromptTagGroup) => group.count > 1 || othersOf(group).length > 0;
  const dupCount = groups.filter(isDup).length;

  // 词典查询：本清单挂载时才查（展开才挂载），停手 200ms 后批量查缺的，查过的进模块级缓存。
  useEffect(() => {
    if (!api || !groups.length) return;
    const missing: string[] = [];
    for (const group of groups) {
      const key = lookupKey(group.text);
      if (zhCache.has(key) || missing.some(item => lookupKey(item) === key)) continue;
      missing.push(group.text);
      if (missing.length >= 120) break;
    }
    if (!missing.length) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void api.dictLookup(missing)
        .then((list: any) => {
          if (!alive) return;
          missing.forEach((item, index) => zhCache.set(lookupKey(item), String(list?.[index] || '') || ZH_MISSING));
          bump(value => value + 1);
        })
        .catch(() => { /* 词典没装/查询失败就不显示中文，不影响清单本身 */ });
    }, 200);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [api, groups]);

  const jump = (group: PromptTagGroup) => {
    if (!onLocate || disabled || !group.occurrences.length) return;
    const cursor = jumpAt[group.key] ?? 0;
    const occurrence = group.occurrences[cursor % group.occurrences.length];
    setJumpAt(prev => ({ ...prev, [group.key]: (cursor + 1) % group.occurrences.length }));
    onLocate(occurrence.start, occurrence.end);
  };

  const rows = onlyDup ? groups.filter(isDup) : groups;
  // 清单行就是归一组；拖动时按可见行的 key 回写，别名（重复项）不会错位。
  const rowDrag = useRowDrag((from, to) => {
    const source = rows[from];
    const target = rows[to];
    if (source && target) onReorder?.(source.key, target.key);
  }, listRef);

  if (!groups.length) return <p className="ptags-empty muted small-text">这一段还没有词条。</p>;

  return (
    <div className={`ptags${disabled ? ' is-off' : ''}`}>
      <div className="ptags-head">
        <span className="ptags-stat">
          {groups.length} 组 · {total} 条
          {dupCount ? ` · 重复 ${dupCount} 组` : ''}
        </span>
        {dupCount > 0 && (
          <label className="ptags-filter" title="只列出重复项（同段重复或别的段也写过）">
            <input type="checkbox" checked={onlyDup} onChange={event => setOnlyDup(event.target.checked)} />
            <span>只看重复</span>
          </label>
        )}
      </div>
      <ol className="ptags-list" ref={rowDrag.listRef}>
        {!rows.length && <li className="ptags-none muted small-text">这一段没有重复项。</li>}
        {rows.map((group, index) => {
          const zh = zhCache.get(lookupKey(group.text));
          const others = othersOf(group);
          const conflict = weightLabel(group);
          const current = group.weights[0] ?? 1;
          const weights = WEIGHT_PRESETS.includes(current) ? WEIGHT_PRESETS : [current, ...WEIGHT_PRESETS];
          const cursor = jumpAt[group.key] ?? 0;
          const title = [
            `出现 ${group.count} 次`,
            conflict ? `权重 ${conflict}（改权重会统一全部出现）` : '点权重可改',
            group.count > 1 ? `点词条跳定位，再点跳下一处（当前第 ${cursor % group.count + 1}/${group.count} 处）` : '点词条跳到正文里的这一条',
            others.length ? `也出现在：${others.map(seg => seg.name).join('、')}` : '',
            zh && zh !== ZH_MISSING ? zh : ''
          ].filter(Boolean).join(' · ');
          return (
            <li key={group.key} {...rowDrag.rowProps(index)}
              className={`ptags-row${isDup(group) ? ' is-dup' : ''}`} title={title}>
              {!disabled && onReorder && <RowDragHandle drag={rowDrag} index={index} label={`拖动 ${group.text} 调整词条顺序`} />}
              <button type="button" className="ptags-jump" disabled={disabled || !onLocate}
                onClick={() => jump(group)}>
                <span className="ptags-text">{group.text}</span>
                {zh && zh !== ZH_MISSING && <span className="ptags-zh">{zh}</span>}
                {group.count > 1 && <span className="ptags-count">×{group.count}</span>}
              </button>
              <span className="ptags-flags">
                {others.length > 0 && <span className="ptags-else">另 {others.length} 段</span>}
                {onWeight && (
                  <span className={`ptags-weight-wrap${disabled ? ' is-static' : ''}`}
                    title={conflict ? `同项权重不同：${conflict}；改一次会统一全部出现` : '悬停可改权重（1 = 取消权重）'}>
                    <span className="ptags-weight-text">{current === 1 ? '' : current}</span>
                    {!disabled && <select className="ptags-weight-select" aria-label={`修改 ${group.text} 的权重`}
                      value={String(current)}
                      onChange={event => onWeight(group.key, Number(event.target.value))}>
                      {weights.map(weight => <option key={weight} value={weight}>{weight}</option>)}
                    </select>}
                  </span>
                )}
                <span className="ptags-acts">
                  {group.count > 1 && onDedupe && (
                    <button type="button" className="ptags-act" disabled={disabled}
                      title="保留首次出现（连同它的权重），删掉后面的重复项"
                      onClick={() => onDedupe(group.key)}>去重</button>
                  )}
                  {onRemove && (
                    <button type="button" className="ptags-act danger" disabled={disabled}
                      title="从正文删掉这个词条的全部出现"
                      aria-label={`删除 ${group.text}`}
                      onClick={() => onRemove(group.key)}><Trash2 size={12} /></button>
                  )}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
