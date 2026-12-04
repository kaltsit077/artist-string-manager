import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import {
  breakdownText, categoryOptions, defaultTargetFor, findLibraryMatches, groupPathHint, isParentGroup,
  isSectionMarkerText, groupLabel, pasteModeFor, targetOptionsFor, MERGE_GROUP
} from '../../lib/domain';
import { useLibrary } from '../../store/library';
import type { ParsedEntry } from '../../types';
import { Modal } from '../ui/Modal';
import { SearchSelect } from '../ui/SearchSelect';
import { PasteMatchPanel } from './PasteMatchPanel';

type Mode = 'merge' | 'artist' | 'tag';

// 处理方式由当前分组自动决定（与工具栏粘贴一致），不再让用户在弹窗里再选一遍。
const MODE_LABEL: Record<Mode, string> = {
  merge: '按整串自动分类',
  artist: '全部按画师处理',
  tag: '全部进目标分组'
};

type Form = 'string' | 'tags' | 'both';

type ReviewEntry = ParsedEntry & {
  target: string;
  checked: boolean;
  negative: boolean;
  matched?: { group: string; tag: any };
  // 库中其他分组已有的同名词条：默认只去重跳过，勾 move 才把它搬进目标分组。
  origin?: string;
  move: boolean;
};

// 导入提示词：一个弹窗两屏（填写 → 确认），默认落到「当前分组」，不再单独占一个页签。
export function ImportDialog({ open, onClose, onOpenCombo }: {
  open: boolean;
  onClose: () => void;
  onOpenCombo: () => void;
}) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, sections, current, toast } = lib;

  const [mode, setMode] = useState<Mode>('merge');
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const [raw, setRaw] = useState('');
  // 记录形式：整串 / 词条 / 两者。位置各选各的。
  const [form, setForm] = useState<Form>('tags');
  const [stringTarget, setStringTarget] = useState('');
  const [doCombo, setDoCombo] = useState(false);
  const [step, setStep] = useState<'input' | 'review'>('input');
  const [review, setReview] = useState<ReviewEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pngHint, setPngHint] = useState('');
  const [autoFilled, setAutoFilled] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [matchRaw, setMatchRaw] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const options = useMemo(() => categoryOptions(groups), [groups]);
  // 目标分组按模式收敛：画师只列画师分组，质量词只列非画师分组（与旧版一致）。
  const modeOptions = useMemo(() => targetOptionsFor(groups, mode), [groups, mode]);
  // 整串可以放任意可写分组（父文件夹只作目录，不能挂词条）；「整合串」仍可选，只是不再被强制。
  const stringOptions = useMemo(() => {
    if (groups[MERGE_GROUP] && !isParentGroup(groups, MERGE_GROUP) && !options.some(option => option.key === MERGE_GROUP)) {
      return [...options, { key: MERGE_GROUP, label: groupLabel(groups, MERGE_GROUP) }];
    }
    return options;
  }, [groups, options]);
  const usesTags = form !== 'string';
  const usesString = form !== 'tags';
  const stringLabel = stringTarget && groups[stringTarget] ? groupLabel(groups, stringTarget) : '';

  // 每次打开都从零开始：模式跟当前分组，目标分组优先当前分组，剪贴板有内容就填好。
  useEffect(() => {
    if (!open) return;
    const nextMode = pasteModeFor(groups, current || '');
    setMode(nextMode);
    setTarget(defaultTargetFor(groups, nextMode, current || ''));
    setStep('input');
    setReview([]);
    setName('');
    setPngHint('');
    setForm(nextMode === 'merge' ? 'both' : 'tags');
    setStringTarget(stringOptions.some(option => option.key === current) ? String(current || '') : (stringOptions[0]?.key || ''));
    setDoCombo(false);
    setAutoFilled(false);
    setDragging(false);
    setMatchOpen(false);
    setRaw('');
    let alive = true;
    (async () => {
      try {
        const text = String(await api?.readClipboard() || '').trim();
        if (!alive || !text) return;
        setRaw(text);
        setAutoFilled(true);
      } catch { /* 读不到就当没有，不打扰 */ }
    })();
    return () => { alive = false; };
    // 只在打开时初始化：打开期间的库刷新不该把已填内容重置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 存为组合：组合记录是独立的可复用文本，不占词库分组，也不解析成词条。
  const saveComboRecord = useCallback(async () => {
    const text = raw.trim();
    if (!text) return false;
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    await lib.addHistory({
      id: Date.now(),
      title: name.trim() || `${text.replace(/\s+/g, ' ').slice(0, 24)} · ${stamp}`,
      text,
      created: stamp
    });
    return true;
  }, [raw, name, lib]);

  const readPng = async (path?: string) => {
    try {
      const result = await api?.pngRead(path);
      if (!result) return;
      setRaw(result.prompt || '');
      if (!name.trim() && result.fileName) setName(String(result.fileName).replace(/\.png$/i, '').slice(0, 40));
      setPngHint(`已读取${result.source === 'nai' ? ' NovelAI ' : result.source === 'a1111' ? ' WebUI ' : ''}参数${result.negative ? '（负面提示词未导入）' : ''}`);
      toast('已从图片读取提示词');
    } catch (e: any) { toast(`读取图片失败：${e?.message || e}`); }
  };

  const readFile = async (file: File) => {
    const path = api?.filePath(file) || '';
    try {
      if (/\.png$/i.test(file.name)) { await readPng(path); return; }
      const result = await api?.promptReadFile(path);
      if (result) {
        setRaw(result.text || '');
        setPngHint(`已读取 ${result.fileName}`);
        if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, '').slice(0, 40));
      }
    } catch (e: any) { toast(`读取失败：${e?.message || e}`); }
  };

  // 粘贴并匹配：读剪贴板 → 解析 + 库内命中，可选几条直接加入组合。
  const pasteAndMatch = useCallback(async () => {
    try {
      const text = String(await api?.readClipboard() || '').trim();
      if (!text) return toast('剪贴板里没有文本');
      setRaw(text);
      setAutoFilled(false);
      setMatchRaw(text);
      setMatchOpen(true);
    } catch (e: any) { toast(`读取剪贴板失败：${e?.message || e}`); }
  }, [api, toast]);

  // 从粘贴匹配面板转来：直接进「确认入库」，不再解析第二遍
  const goImport = (list: ParsedEntry[]) => {
    const { matches } = findLibraryMatches(groups, list);
    const matchMap = new Map(matches.map(match => [match.entry.text, match]));
    setReview(list.map(entry => {
      const matched = matchMap.get(entry.text);
      const suggested = entry.suggested || '';
      const fallback = groups[suggested] && !isParentGroup(groups, suggested) ? suggested : '';
      const dest = mode === 'merge' ? (fallback || target || '') : (target || fallback);
      return {
        ...entry,
        text: mode === 'artist' ? String(entry.text).replace(/^artist\s*[:：]\s*/i, '').trim() : entry.text,
        target: dest,
        checked: true,
        negative: false,
        matched: matched ? { group: matched.group, tag: matched.tag } : undefined,
        origin: matched && matched.group !== dest ? matched.group : undefined,
        move: false
      };
    }));
    setMatchOpen(false);
    setStep('review');
  };

  const next = async () => {
    if (!raw.trim()) return toast('先粘贴提示词');
    if (usesTags && mode !== 'merge' && !target) return toast('先选择词组要归到的分组');
    if (usesString && !(stringTarget && groups[stringTarget])) return toast('先选择整串要存放的分组');
    setBusy(true);
    try {
      // 只记整串：不解析，直接写一条整串记录。
      if (!usesTags) {
        const result = await api?.promptCommit({ name, raw, entries: [], saveRaw: true, mode, rawTarget: stringTarget });
        const combo = doCombo ? await saveComboRecord() : false;
        await lib.reload();
        const notes: string[] = [];
        if (result?.mergeSaved) notes.push(`已记为串 → 「${groupLabel(groups, result.rawTarget || stringTarget)}」`);
        if (combo) notes.push('已存入组合记录');
        toast(notes.length ? notes.join('，') : '没有可保存的内容');
        close();
        return;
      }
      const parsed = await api?.promptParse(raw);
      const entries: ParsedEntry[] = (parsed?.entries || []).filter(entry => entry.text && !isSectionMarkerText(entry.text));
      if (!entries.length) {
        if (usesString) {
          const result = await api?.promptCommit({ name, raw, entries: [], saveRaw: true, mode, rawTarget: stringTarget });
          if (doCombo) await saveComboRecord();
          await lib.reload();
          toast(`没解析到词条，已只记为串 → 「${groupLabel(groups, result?.rawTarget || stringTarget)}」`);
          close();
          return;
        }
        return toast('没有解析到词条');
      }
      const positive = entries.filter(entry => !entry.negative);
      if (!positive.length) {
        if (usesString && stringTarget) {
          const result = await api?.promptCommit({ name, raw, entries: [], saveRaw: true, mode, rawTarget: stringTarget });
          if (doCombo) await saveComboRecord();
          await lib.reload();
          toast(`只解析到负面提示词，已只记为串 → 「${groupLabel(groups, result?.rawTarget || stringTarget)}」`);
          close();
          return;
        }
        return toast('只解析到负面提示词，已忽略');
      }
      const { matches } = findLibraryMatches(groups, positive);
      const matchMap = new Map(matches.map(match => [match.entry.text, match]));
      setReview(positive.map(entry => {
        const suggested = mode === 'merge' ? (entry.suggested || '') : target;
        const matched = matchMap.get(entry.text);
        const dest = groups[suggested] && !isParentGroup(groups, suggested) ? suggested : (target || '');
        return {
          ...entry,
          text: mode === 'artist' ? String(entry.text).replace(/^artist\s*[:：]\s*/i, '').trim() : entry.text,
          target: dest,
          checked: true,
          negative: false,
          matched: matched ? { group: matched.group, tag: matched.tag } : undefined,
          origin: matched && matched.group !== dest ? matched.group : undefined,
          move: false
        };
      }));
      setStep('review');
    } catch (e: any) {
      toast(`解析失败：${e?.message || e}`);
    } finally { setBusy(false); }
  };

  const commit = async () => {
    const picked = review.filter(entry => entry.checked && entry.text.trim() && entry.target && groups[entry.target]);
    if (!picked.length) return toast('至少保留一条有目标分组的词条');
    setBusy(true);
    try {
      const result = await api?.promptCommit({
        name, raw, mode, saveRaw: usesString, rawTarget: stringTarget,
        importEntries: true, skipDuplicates: true, dedupeAcross: true,
        entries: picked.map(entry => ({
          text: entry.text,
          weight: Number(entry.weight ?? 1),
          zh: entry.zh || '',
          section: '',
          target: entry.target,
          from: entry.origin || '',
          move: Boolean(entry.move && entry.origin),
          isArtistPrefix: Boolean(entry.isArtistPrefix)
        }))
      });
      const combo = doCombo ? await saveComboRecord() : false;
      await lib.reload();
      const saved = result?.mergeSaved ? `，已记为串 → 「${groupLabel(groups, result.rawTarget || stringTarget)}」` : '';
      toast(`已入库 ${result?.added || 0} 条${result?.moved ? `（其中 ${result.moved} 条移入本组）` : ''}${result?.skipped ? `（跳过重复 ${result.skipped} 条）` : ''}${saved}${combo ? '，已存入组合记录' : ''}${result?.breakdown ? `：${breakdownText(groups, result.breakdown)}` : ''}`);
      close();
    } catch (e: any) {
      toast(`入库失败：${e?.message || e}`);
    } finally { setBusy(false); }
  };

  const addMatchedToCombo = () => {
    const matched = review.filter(entry => entry.checked && entry.matched);
    if (!matched.length) return toast('没有可加入组合的库内匹配');
    for (const entry of matched) {
      if (!entry.matched) continue;
      const weight = Number(entry.weight ?? 1);
      const own = Number(entry.matched.tag.weight ?? 1);
      const tag = Math.abs(weight - own) > 0.001 ? { ...entry.matched.tag, weight } : entry.matched.tag;
      lib.addCombo({ group: entry.matched.group, tag });
    }
    onOpenCombo();
    toast(`已把 ${matched.length} 条匹配加入组合`);
  };

  const close = () => {
    setMatchOpen(false);
    setStep('input');
    setReview([]);
    onClose();
  };

  const checkedCount = review.filter(entry => entry.checked).length;
  const matchedCount = review.filter(entry => entry.matched).length;
  const modeLabel = MODE_LABEL[mode];

  return (
    <>
      <Modal
        open={open}
        size={step === 'review' ? 'wide' : 'lg'}
        title={step === 'input' ? '导入提示词' : '确认入库'}
        subtitle={step === 'input'
          ? (form === 'string' ? '只记整串：原文存成一条，不解析词条' : '选记录形式与存放位置；词组会解析成词条')
          : `${review.length} 条 · 库内匹配 ${matchedCount} 条 · ${modeLabel}${usesString ? ` · 会记为串 → 「${stringLabel}」` : ''}`}
        onClose={close}
        footer={step === 'input' ? (
          <>
            <span className="import-foot-hint">粘贴 ≠ 保存：整串 / 词组可任选或都记，整串放进你选的分组</span>
            <span className="grow" />
            <button type="button" className="ghost" onClick={close}>取消</button>
            <button type="button" className="ghost" onClick={() => { void pasteAndMatch(); }} title="读剪贴板并解析库内命中（Ctrl+Shift+V）">粘贴并匹配</button>
            <button type="button" className="primary" onClick={() => { void next(); }} disabled={busy}>{busy ? '解析中…' : '下一步'}</button>
          </>
        ) : (
          <>
            <button type="button" className="ghost" onClick={() => { setStep('input'); setReview([]); }}>返回修改</button>
            <span className="grow" />
            <button type="button" className="ghost" disabled={!matchedCount} onClick={addMatchedToCombo}>匹配项加入组合</button>
            <button type="button" className="primary" onClick={() => { void commit(); }} disabled={busy || !checkedCount}>
              {busy ? '入库中…' : `确认入库 ${checkedCount} 条`}
            </button>
          </>
        )}
      >
        {step === 'input' ? (
          <div className="import-body">
            <p className="import-mode-note">
              当前分组{current ? `「${groupLabel(groups, current)}」` : ''} · {modeLabel}。切换左侧分组即可换处理方式。
            </p>

            <label className="form-row">
              <span className="form-label">这次导入的名称（可选）</span>
              <input value={name} onChange={event => setName(event.target.value)} placeholder="例如 3d油腻 1112" />
            </label>

            <div className="import-form-row">
              <span className="form-label">记录形式</span>
              <div className="mode-toggle" role="group" aria-label="记录形式">
                <button type="button" className={form === 'string' ? 'is-active' : ''} onClick={() => setForm('string')}>记为串</button>
                <button type="button" className={form === 'tags' ? 'is-active' : ''} onClick={() => setForm('tags')}>记为词组</button>
                <button type="button" className={form === 'both' ? 'is-active' : ''} onClick={() => setForm('both')}>两者都记</button>
              </div>
              <span className="grow" />
              <label className="import-combo">
                <input type="checkbox" checked={doCombo} onChange={event => setDoCombo(event.target.checked)} />
                另存为组合记录
              </label>
            </div>

            <div className="import-locations">
              {usesString && (
                <div className="form-row">
                  <span className="form-label">整串存放在</span>
                  <SearchSelect
                    value={stringTarget}
                    onChange={setStringTarget}
                    options={stringOptions.map(option => ({
                      key: option.key,
                      label: groupLabel(groups, option.key),
                      hint: groupPathHint(groups, sections, option.key) || undefined
                    }))}
                    placeholder="选择分组…"
                    searchPlaceholder="搜索分组名…"
                    emptyText="没有匹配的分组"
                    ariaLabel="整串存放分组"
                  />
                </div>
              )}
              {usesTags && mode !== 'merge' && (
                <div className="form-row">
                  <span className="form-label">词组归到</span>
                  <SearchSelect
                    value={target}
                    onChange={setTarget}
                    options={modeOptions.map(option => ({
                      key: option.key,
                      label: groupLabel(groups, option.key),
                      hint: groupPathHint(groups, sections, option.key) || undefined
                    }))}
                    placeholder="选择分组…"
                    searchPlaceholder="搜索分组名…"
                    emptyText="没有匹配的分组"
                    ariaLabel="入库目标分组"
                  />
                </div>
              )}
              {usesTags && mode === 'merge' && (
                <p className="import-mode-note">词组会按解析结果逐条归类，不需要选目标分组。</p>
              )}
            </div>

            <div className="import-tools">
              <button type="button" className="ghost small" onClick={() => { void readPng(); }}>从图片读取…</button>
              <button type="button" className="ghost small" onClick={() => fileInput.current?.click()}>选择 TXT / JSON / PNG</button>
              <input
                ref={fileInput}
                type="file"
                hidden
                accept=".png,.txt,.json,.csv"
                onChange={event => { const file = event.target.files?.[0]; if (file) void readFile(file); event.target.value = ''; }}
              />
              {pngHint && <span className="muted">{pngHint}</span>}
              {autoFilled && <span className="import-hint">已从剪贴板填入</span>}
            </div>

            <div
              className={`dropzone${dragging ? ' is-drag' : ''}`}
              onDragOver={event => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files?.[0];
                if (file) { void readFile(file); return; }
                const text = event.dataTransfer.getData('text/plain');
                if (text) setRaw(text);
              }}
            >
              <textarea
                className="import-raw"
                value={raw}
                spellCheck={false}
                onChange={event => setRaw(event.target.value)}
                placeholder="粘贴提示词，或把 PNG / TXT / JSON 文件拖到这里：masterpiece, best quality, 1.3::artist:xxx::"
              />
            </div>

          </div>
        ) : (
          <div className="import-body">
            <div className="review-tools">
              <button type="button" className="ghost small" onClick={() => setReview(prev => prev.map(entry => ({ ...entry, checked: true })))}>全选</button>
              <button type="button" className="ghost small" onClick={() => setReview(prev => prev.map(entry => ({ ...entry, checked: false })))}>全不选</button>
              <button type="button" className="ghost small" onClick={() => setReview(prev => prev.map(entry => ({ ...entry, checked: Boolean(entry.matched) })))}>只选库内匹配</button>
              <button type="button" className="ghost small" onClick={() => setReview(prev => prev.map(entry => (entry.origin ? { ...entry, move: true } : entry)))}>重复项全移入本组</button>
              <button type="button" className="ghost small" onClick={() => setReview(prev => prev.map(entry => (entry.origin ? { ...entry, move: false } : entry)))}>重复项保持原处</button>
              <span className="grow" />
              <span className="muted small">其他分组已有的词条默认去重跳过，要搬过来的点「移入本组」</span>
            </div>

            <div className="review-list">
              <div className="review-row review-head-row">
                <span />
                <span>词条</span>
                <span>权重</span>
                <span>中文说明</span>
                <span>目标分组</span>
                <span>库内</span>
              </div>
              {review.map((entry, index) => (
                <div key={`${entry.text}-${index}`} className={`review-row${entry.checked ? '' : ' is-off'}`}>
                  <input
                    type="checkbox"
                    checked={entry.checked}
                    onChange={event => setReview(prev => prev.map((item, i) => (i === index ? { ...item, checked: event.target.checked } : item)))}
                  />
                  <input
                    className="review-text"
                    value={entry.text}
                    spellCheck={false}
                    onChange={event => setReview(prev => prev.map((item, i) => (i === index ? { ...item, text: event.target.value } : item)))}
                  />
                  <input
                    className="review-weight"
                    type="number"
                    step="0.1"
                    min="-10"
                    max="10"
                    value={String(entry.weight ?? 1)}
                    onChange={event => setReview(prev => prev.map((item, i) => (i === index ? { ...item, weight: Number(event.target.value) } : item)))}
                  />
                  <input
                    className="review-zh"
                    value={entry.zh || ''}
                    onChange={event => setReview(prev => prev.map((item, i) => (i === index ? { ...item, zh: event.target.value } : item)))}
                  />
                  <select
                    value={entry.target}
                    onChange={event => setReview(prev => prev.map((item, i) => {
                      if (i !== index) return item;
                      const nextTarget = event.target.value;
                      const origin = item.matched && item.matched.group !== nextTarget ? item.matched.group : undefined;
                      return { ...item, target: nextTarget, origin, move: origin ? item.move : false };
                    }))}
                  >
                    {!entry.target && <option value="">待选择…</option>}
                    {entry.target && !groups[entry.target] && <option value={entry.target}>{entry.target}</option>}
                    {options.map(option => <option key={option.key} value={option.key}>{groupLabel(groups, option.key)}</option>)}
                  </select>
                  <span className="review-match">
                    {entry.matched ? `已在「${groupLabel(groups, entry.matched.group)}」` : '新词条'}
                    {entry.origin && (
                      <button
                        type="button"
                        className={`mini${entry.move ? ' is-active' : ''}`}
                        title={entry.move ? '已勾选：会把原分组的这条搬过来，图片一起移动' : '默认不移动：原分组保留，本组按重复跳过'}
                        onClick={() => setReview(prev => prev.map((item, i) => (i === index ? { ...item, move: !item.move } : item)))}
                      >{entry.move ? '✓ 移入本组' : '移入本组'}</button>
                    )}
                  </span>
                </div>
              ))}
              {review.length === 0 && <p className="empty-hint">没有可入库的词条。</p>}
            </div>
          </div>
        )}
      </Modal>

      <PasteMatchPanel
        open={matchOpen}
        raw={matchRaw}
        mode={mode}
        onClose={() => setMatchOpen(false)}
        onOpenCombo={onOpenCombo}
        onGoImport={goImport}
      />
    </>
  );
}
