import { useEffect, useMemo, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { confirmAction } from '../ui/Confirm';
import { useLibrary } from '../../store/library';
import {
  DEFAULT_SEGMENTS, appendTags, buildPrompt, cleanField, cloneSegments, countSegmentsTags,
  newPresetId, newSegment, normalizeSegmentPresets, normalizeSegments,
  type OutputMode, type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { LibraryPicker } from '../LibraryPicker';
import { GenParams, type GenCanvasModule, type GenTab } from '../GenParams';
import { GenResult } from '../GenResult';
import { GenStage } from './GenStage';
import { ImagePreview } from './ImagePreview';
import { AccountPanel } from './AccountPanel';
import { CanvasWorkbench } from '../canvas/CanvasWorkbench';
import {
  buildPreset, clampRect, getModuleMin, normalizeCanvas, type CanvasLayout, type CanvasModuleId
} from '../../lib/canvas-layout';

const EMPTY_SEGMENTS = (): PromptSegment[] => DEFAULT_SEGMENTS.map(item => ({ ...item }));

// 生图页：自由画布 + 常驻操作条（模式切换 / 生成）。
export function GenView({ prefill }: { prefill: { text: string; at: number } | null }) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, toast } = lib;

  const [segments, setSegments] = useState<PromptSegment[]>(EMPTY_SEGMENTS);
  const [presets, setPresets] = useState<PromptSegmentPreset[]>([]);
  const [mode, setMode] = useState<OutputMode>('lines');
  const [tab, setTab] = useState<GenTab>('text');
  const [options, setOptions] = useState<any>({ models: [], samplers: [], sizes: [] });
  const [settings, setSettings] = useState<any>({ hasKey: false, model: '', groups: [] });
  const [params, setParams] = useState<any>({
    model: '', sizeKey: '1MP', aspect: '1:1', width: 1024, height: 1024,
    steps: 28, scale: 5, seed: 0, seedMode: 'fixed', count: 1, sampler: 'k_euler',
    negative: '', effort: 'high', strength: 0.6, noise: 0.2,
    stylePrompt: '', stylePresetId: '', vibeImages: [], preciseReferences: [], charCaptions: [],
    batchCount: 1, batchInterval: 0, fileNamePrefix: '', group: ''
  });
  const [refImage, setRefImage] = useState('');
  const [metaRead, setMetaRead] = useState<any>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [picker, setPicker] = useState<{ open: boolean; segmentId: string | null }>({ open: false, segmentId: null });
  // 下一次生成接在哪一版后面；null = 新开一条作品线。
  const [lineageParent, setLineageParent] = useState<{ id: string; number: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [genGroups, setGenGroups] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [quote, setQuote] = useState<any>(null);
  const [canvasLayout, setCanvasLayout] = useState<CanvasLayout>(() => normalizeCanvas(null, { w: 1100, h: 700 }));
  const segmentsLoaded = useRef(false);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    (async () => {
      try {
        const [opts, st, hist] = await Promise.all([api.genOptions(), api.genSettings(), api.genHistory()]);
        if (!alive) return;
        setOptions(opts || { models: [], samplers: [], sizes: [] });
        setSettings(st || { hasKey: false, model: '', groups: [] });
        setHistory(Array.isArray(hist) ? hist : []);
        setGenGroups(Array.isArray(st?.groups) ? st.groups : []);
        setFavorites(Array.isArray(st?.favorites) ? st.favorites : []);
        setSegments(normalizeSegments(st?.promptSegments));
        setPresets(normalizeSegmentPresets(st?.promptSegmentPresets));
        segmentsLoaded.current = true;
        setCanvasLayout(prev => normalizeCanvas(st?.canvasLayout || { ...prev, windows: buildPreset('classic', { w: window.innerWidth - 200, h: window.innerHeight - 190 }) },
          { w: window.innerWidth - 200, h: window.innerHeight - 190 }));
        setParams((prev: any) => ({
          ...prev, model: st?.model || opts?.models?.[0]?.key || prev.model,
          batchCount: st?.batchCount || prev.batchCount, batchInterval: st?.batchInterval ?? prev.batchInterval,
          fileNamePrefix: st?.fileNamePrefix || '', group: st?.generationGroup || ''
        }));
      } catch (e: any) {
        if (alive) toast(`初始化生图参数失败：${e?.message || e}`);
      }
    })();
    return () => { alive = false; };
  }, [api, toast]);

  // 分段正文与预设随时可能改动：停手 800ms 再落盘，避免每次按键都写设置文件。
  useEffect(() => {
    if (!api || !segmentsLoaded.current) return;
    const timer = window.setTimeout(() => {
      void api.genSave({ promptSegments: segments, promptSegmentPresets: presets });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [api, segments, presets]);

  useEffect(() => {
    if (!prefill?.text) return;
    setSegments(prev => {
      const list = prev.length ? prev : EMPTY_SEGMENTS();
      const at = Math.max(0, list.length - 1);
      return list.map((item, index) => index === at ? { ...item, text: appendTags(item.text, [prefill.text]) } : item);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.at]);

  // 回收站用记录上的 trashed 标记：图片还在磁盘上，恢复时整包回写即可。
  const visibleHistory = useMemo(() => history.filter(rec => !rec.trashed), [history]);
  const trashHistory = useMemo(() => history.filter(rec => Boolean(rec.trashed)), [history]);
  const prompt = useMemo(() => buildPrompt(segments, mode), [segments, mode]);
  const promptTags = useMemo(() => countSegmentsTags(segments), [segments]);
  const updateParams = (patch: any) => setParams((prev: any) => ({ ...prev, ...patch }));
  const copyPrompt = () => lib.copyText(cleanField(prompt), '提示词已复制');

  const changeSegment = (id: string, patch: Partial<PromptSegment>) =>
    setSegments(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item));
  const addSegment = (name?: string, group?: string) =>
    setSegments(prev => [...prev, newSegment(name || '新分段', group || '')]);
  const removeSegment = (id: string) => setSegments(prev => {
    const next = prev.filter(item => item.id !== id);
    return next.length ? next : [];
  });
  const moveSegment = (id: string, delta: -1 | 1) => setSegments(prev => {
    const at = prev.findIndex(item => item.id === id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= prev.length) return prev;
    const next = [...prev];
    [next[at], next[to]] = [next[to], next[at]];
    return next;
  });
  const clearSegments = async () => {
    if (!await confirmAction({
      title: '清空提示词',
      message: '清空所有分段里的词条？分段名与段数会保留。',
      confirmText: '清空',
      danger: true
    })) return;
    setSegments(prev => prev.map(item => ({ ...item, text: '' })));
  };

  // 从光标处拆成两块：原文前半留在本段，后半成为紧随其后的新段。
  const splitSegment = (id: string, caret: number) => setSegments(prev => {
    const at = prev.findIndex(item => item.id === id);
    if (at < 0) return prev;
    const source = prev[at];
    const cut = Math.min(Math.max(caret, 0), source.text.length);
    const head = source.text.slice(0, cut).trimEnd();
    const tail = source.text.slice(cut).trimStart();
    const created = newSegment(`分段 ${prev.length + 1}`, source.group);
    created.text = tail;
    const next = [...prev];
    next[at] = { ...source, text: head };
    next.splice(at + 1, 0, created);
    return next;
  });

  const savePreset = (name: string) => {
    setPresets(prev => [...prev, { id: newPresetId(), name, segments: cloneSegments(segments) }]);
    toast(`已保存分段预设「${name}」`);
  };
  const applyPreset = async (id: string) => {
    const preset = presets.find(item => item.id === id);
    if (!preset) return;
    const current = buildPrompt(segments, mode);
    if (current && current !== buildPrompt(preset.segments, mode) && !await confirmAction({
      title: '应用分段预设',
      message: `「${preset.name}」会替换当前所有分块与文字，确定继续？`,
      confirmText: '应用',
      danger: true
    })) return;
    setSegments(cloneSegments(preset.segments));
    toast(`已应用分段预设「${preset.name}」`);
  };
  const deletePreset = (id: string) => {
    const preset = presets.find(item => item.id === id);
    setPresets(prev => prev.filter(item => item.id !== id));
    if (preset) toast(`已删除分段预设「${preset.name}」`);
  };

  const saveSettings = async (patch: any) => {
    try { setSettings(await api?.genSave(patch)); } catch (e: any) { toast(`保存失败：${e?.message || e}`); }
  };
  const changeCanvas = (next: CanvasLayout) => {
    setCanvasLayout(next);
    void saveSettings({ canvasLayout: next });
  };

  // 图片预览窗口按原图宽高比缩放并居中，保证生成图完整可见，不留裁切。
  const fitPreview = (width: number, height: number) => {
    const target = canvasLayout.windows.find(win => win.module === 'preview');
    if (!target || !width || !height) return;
    const bounds = { w: Math.max(600, window.innerWidth - 200), h: Math.max(420, window.innerHeight - 190) };
    const aspect = width / height;
    // 预留标题栏、底部按钮和内边距，避免图片把页脚挤出窗口。
    const chromeH = 92;
    const maxImgW = bounds.w - 32, maxImgH = bounds.h - 16 - chromeH;
    const imgW = Math.min(maxImgW, maxImgH * aspect);
    const imgH = imgW / aspect;
    let w = imgW + 16;
    let h = imgH + chromeH;
    const min = getModuleMin('preview');
    if (w < min.w || h < min.h) {
      const scale = Math.max(min.w / w, min.h / h);
      w *= scale; h *= scale;
    }
    const rect = clampRect({
      x: Math.round((bounds.w - w) / 2), y: Math.round((bounds.h - h) / 2),
      w: Math.round(w), h: Math.round(h)
    }, bounds, 'preview');
    changeCanvas({
      ...canvasLayout,
      windows: canvasLayout.windows.map(win => win.id === target.id ? { ...win, ...rect, min: false } : win)
    });
  };

  const testKey = async () => {
    if (!api) return;
    setBusy(true);
    try {
      const res: any = await api.genTest();
      if (res?.subscription) setSettings((prev: any) => ({ ...prev, subscription: res.subscription }));
      toast('连接成功');
    } catch (e: any) { toast(`连接失败：${e?.message || e}`); }
    finally { setBusy(false); }
  };
  const saveAccount = async (patch: any) => { if (api) setSettings(await api.genSave(patch)); };
  const switchAccount = async (id: string) => {
    if (!api) return;
    try { setSettings(await api.genSave({ activeId: id })); }
    catch (e: any) { toast(`切换失败：${e?.message || e}`); }
  };
  const doQuote = async () => {
    if (!api) return;
    try {
      const next = await api.genQuote({ ...params, count: params.batchCount || 1,
        action: tab === 'image' && refImage ? 'img2img' : 'generate' });
      setQuote(next);
    } catch (e: any) { toast(`估算失败：${e?.message || e}`); }
  };
  useEffect(() => { if (tab === 'enhance' && api) void doQuote(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  const generate = async () => {
    if (!api) return;
    const text = cleanField(prompt);
    if (!text) return toast('提示词还是空的，先在分段里填内容');
    if (!settings?.hasKey) return toast('请先填写并保存 NovelAI API Key');
    setBusy(true); toast('生成中…');
    try {
      const payload = {
        prompt: text, negative: params.negative, model: params.model,
        width: params.width, height: params.height, steps: params.steps, scale: params.scale,
        sampler: params.sampler, seed: params.seed, count: 1, effort: params.effort,
        image: refImage || undefined, strength: params.strength, noise: params.noise,
        fields: segments,
        batchCount: params.batchCount || 1, batchInterval: params.batchInterval || 0,
        seedMode: params.seedMode, fileNamePrefix: params.fileNamePrefix, group: params.group,
        vibeImages: params.vibeImages, preciseReferences: params.preciseReferences,
        charCaptions: params.charCaptions, variety: params.variety,
        stylePrompt: params.stylePrompt,
        parentId: lineageParent?.id || undefined
      };
      const res = await api.genRun(payload);
      const first = res?.record || res?.records?.[0] || null;
      setResult(first);
      // 一次点击是一个版本，批量 N 张同属这条记录。
      const count = first?.images?.length || first?.files?.length || 1;
      toast(`已生成 ${count} 张（第 ${Number(first?.number) || 1} 版，共 ${res?.total ?? 0} 版）`);
      // 生成完把「接续点」挪到新版本，下一次改动才会继续长在同一条线上。
      if (first?.id) setLineageParent({ id: String(first.id), number: Number(first.number) || 1 });
      const hist = await api.genHistory();
      setHistory(Array.isArray(hist) ? hist : []);
      if (params.fileNamePrefix || params.group || params.batchCount !== 1) {
        void saveSettings({ fileNamePrefix: params.fileNamePrefix, generationGroup: params.group,
          batchCount: params.batchCount, batchInterval: params.batchInterval });
      }
    } catch (e: any) {
      toast(`生成失败：${e?.message || e}`);
    } finally { setBusy(false); }
  };

  const deleteRecord = async (id: any) => {
    if (!api) return;
    try {
      await api.genDelete(id);
      if (result?.id === id) setResult(null);
      // 接续点被删掉了就回到新开一条线，避免下一次生成挂到不存在的父版上。
      if (lineageParent?.id === String(id)) setLineageParent(null);
      const hist = await api.genHistory();
      setHistory(Array.isArray(hist) ? hist : []);
      toast('已删除');
    } catch (e: any) { toast(`删除失败：${e?.message || e}`); }
  };

  const trashRecord = async (id: any) => {
    if (!api) return;
    const next = history.map(rec => String(rec.id) === String(id) ? { ...rec, trashed: true } : rec);
    try {
      await api.genSaveHistory(next);
      setHistory(next);
      if (result?.id === String(id)) setResult(null);
      if (lineageParent?.id === String(id)) setLineageParent(null);
      toast('已移入回收站，可在历史栏恢复');
    } catch (e: any) { toast(`移入回收站失败：${e?.message || e}`); }
  };
  const restoreRecord = async (id: any) => {
    if (!api) return;
    const next = history.map(rec => String(rec.id) === String(id) ? { ...rec, trashed: false } : rec);
    try {
      await api.genSaveHistory(next);
      setHistory(next);
      toast('已从回收站恢复');
    } catch (e: any) { toast(`恢复失败：${e?.message || e}`); }
  };

  const saveHistory = async (next: any[]) => { setHistory(next); if (api) await api.genSaveHistory(next); };
  const createGroup = (name: string) => {
    const clean = name.trim();
    if (!clean) return toast('先输入分组名');
    if (genGroups.includes(clean)) return toast('分组已存在');
    const next = [...genGroups, clean];
    setGenGroups(next); void api?.genSave({ groups: next }); toast(`已创建分组「${clean}」`);
  };
  const renameGroup = (from: string, to: string) => {
    const clean = to.trim();
    if (!clean) return toast('分组名不能为空');
    if (clean !== from && genGroups.includes(clean)) return toast('目标分组名已存在');
    const next = genGroups.map(name => (name === from ? clean : name));
    setGenGroups(next); void api?.genSave({ groups: next });
    void saveHistory(history.map(rec => (rec.group === from ? { ...rec, group: clean } : rec)));
  };
  const deleteGroup = async (name: string) => {
    if (!await confirmAction({
      title: '删除分组',
      message: `删除分组「${name}」？\n\n组内记录会移到「未分组」，图片不删除。`,
      confirmText: '删除分组',
      danger: true
    })) return;
    const next = genGroups.filter(n => n !== name);
    setGenGroups(next); void api?.genSave({ groups: next });
    void saveHistory(history.map(rec => (rec.group === name ? { ...rec, group: '' } : rec)));
  };
  const moveRecord = (id: string, group: string) => {
    void saveHistory(history.map(rec => (rec.id === id ? { ...rec, group } : rec)));
  };
  const toggleFavorite = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next); void api?.genSave({ favorites: next });
  };
  const backfill = (rec: any) => {
    // 新记录存分段数组；旧记录存 {artist,quality,scene}，normalizeSegments 会转成分段。
    const restored = normalizeSegments(rec.fields);
    if (restored.some(item => cleanField(item.text))) setSegments(restored);
    else if (rec.prompt) {
      setSegments(restored.map((item, index) =>
        index === restored.length - 1 ? { ...item, text: String(rec.prompt) } : item));
    }
    const p = rec.params || {};
    setParams((prev: any) => ({
      ...prev, model: rec.model || prev.model, width: Number(p.width) || prev.width,
      height: Number(p.height) || prev.height, steps: Number(p.steps) || prev.steps,
      scale: Number(p.scale) || prev.scale, sampler: p.sampler || prev.sampler,
      seed: Number(p.seed) || prev.seed, negative: String(rec.negative ?? prev.negative),
      strength: Number(p.strength) || prev.strength, noise: Number(p.noise) || prev.noise,
      effort: rec.effort === 'medium' ? 'medium' : 'high', group: rec.group || ''
    }));
    toast('已回填该记录的输入框与参数');
  };

  // 以某一版为父继续：回填它的输入，并把下一次生成接到它后面。
  const continueFrom = (rec: any) => {
    backfill(rec);
    const number = Number(rec?.number) || 1;
    setLineageParent({ id: String(rec.id), number });
    toast(`接着第 ${number} 版继续；生成后会接在这条线上`);
  };

  const useRefImage = async (input: string) => {
    if (!api || !input) return;
    const base64 = await api.imageBase64(input).catch(() => null);
    if (!base64) { toast('读不出这张图片'); return; }
    setRefImage(base64); toast('已设置参考图');
  };
  const pickRef = async () => {
    if (!api) return;
    const files = await api.pickImages(false);
    if (files?.[0]) void useRefImage(files[0]);
  };
  const clearRef = () => { setRefImage(''); toast('已移除参考图'); };
  const refFiles = (files: File[]) => {
    if (!api || !files.length) return;
    const path = api.filePath(files[0]);
    if (path) void useRefImage(path);
  };
  const readMeta = async (file?: string) => {
    if (!api) return;
    try {
      const meta = await api.pngRead(file);
      if (!meta) return;
      setMetaRead(meta); toast(`已读取 ${meta.fileName || '图片'} 的元数据`);
    } catch (e: any) { toast(`读取失败：${e?.message || e}`); }
  };
  const applyMeta = () => {
    if (!metaRead) return;
    const text = String(metaRead.prompt || '');
    setSegments(prev => {
      const list = prev.length ? prev : EMPTY_SEGMENTS();
      const at = Math.max(0, list.length - 1);
      return list.map((item, index) => index === at ? { ...item, text } : item);
    });
    setParams((prev: any) => ({
      ...prev, negative: String(metaRead.negative || prev.negative),
      steps: Number(metaRead.meta?.steps) || prev.steps, scale: Number(metaRead.meta?.scale) || prev.scale,
      sampler: metaRead.meta?.sampler || prev.sampler, seed: Number(metaRead.meta?.seed) || prev.seed,
      model: metaRead.meta?.model || prev.model
    }));
    setMetaRead(null); toast('元数据已回填');
  };
  const confirmTags = (texts: string[]) => {
    const id = picker.segmentId;
    if (!id || !texts.length) return;
    setSegments(prev => prev.map(item => item.id === id ? { ...item, text: appendTags(item.text, texts) } : item));
    toast(`已带入 ${texts.length} 个词条`);
  };
  const exportZip = async (ids: string[]) => {
    if (!api) return;
    try { toast(await api.genExportZip(ids) ? '已导出 ZIP' : '已取消'); }
    catch (e: any) { toast(`导出失败：${e?.message || e}`); }
  };
  const copyImage = async (file: string) => {
    if (!api) return;
    try { toast(await api.genCopyImage(file) ? '图片已复制到剪贴板' : '复制失败：图片不存在'); }
    catch (e: any) { toast(`复制失败：${e?.message || e}`); }
  };
  const convertIndex = async () => {
    if (!api) return;
    try {
      const files = await api.genConvertIndex();
      if (!files.length) return toast('没有找到已转换的图片');
      setHistory(prev => {
        const next = [...prev];
        for (const rel of files) {
          if (next.some(rec => (rec.files || []).includes(rel))) continue;
          next.unshift({ id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            createdAt: new Date().toLocaleString('zh-CN', { hour12: false }), model: '转换图片',
            prompt: rel, files: [rel], group: '' });
        }
        void api.genSaveHistory(next);
        return next.slice(0, 200);
      });
      toast(`已恢复 ${files.length} 张转换图片索引`);
    } catch (e: any) { toast(`恢复失败：${e?.message || e}`); }
  };
  const showRecord = (rec: any, index: number) => {
    setResult(rec);
    const img = rec?.images?.[index];
    if (img?.url) {
      setHistory(prev => prev.map(item => item.id === rec.id ? { ...item, images: [{ ...img, url: `${img.url}#${Date.now()}` }, ...(item.images || []).filter((x: any) => x.file !== img.file)] } : item));
    }
  };

  // 每个画布窗口复用同一套业务组件，避免另写一套表单。
  const PARAM_MODULES = new Set<CanvasModuleId>(['account', 'model', 'style', 'prompts',
    'reference', 'resolution', 'seed', 'advanced', 'batch', 'img2img']);
  const renderCanvasModule = (id: CanvasModuleId) => {
    if (PARAM_MODULES.has(id)) {
      return (
        <GenParams options={options} value={params} onChange={updateParams}
          segments={segments} presets={presets}
          onSegmentChange={changeSegment} onSegmentAdd={addSegment}
          onSegmentRemove={removeSegment} onSegmentMove={moveSegment} onSegmentSplit={splitSegment}
          onSegmentPick={segmentId => setPicker({ open: true, segmentId })} onSegmentClear={clearSegments}
          onSavePreset={savePreset} onApplyPreset={applyPreset} onDeletePreset={deletePreset}
          settings={settings} onTest={testKey} busy={busy}
          onOpenAccounts={() => setAccountOpen(true)} onAccountChange={accountId => { void switchAccount(accountId); }}
          lastSeed={history[0]?.params?.seed ?? null}
          refImage={refImage} onPickRef={() => { void pickRef(); }} onClearRef={clearRef} onRefFiles={refFiles}
          tab={tab} onQuote={() => { void doQuote(); }} quote={quote}
          onSaveStylePresets={list => { void saveSettings({ stylePresets: list }); }}
          onlyModule={id as GenCanvasModule} />
      );
    }
    if (id === 'gallery') {
      return <GenStage result={result} history={visibleHistory} favorites={favorites}
        onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }} prompt={prompt} />;
    }
    if (id === 'preview') {
      return (
        <ImagePreview result={result} history={visibleHistory} favorites={favorites}
          onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }}
          prompt={prompt} onNaturalSize={fitPreview} />
      );
    }
    if (id === 'history') {
      return <GenResult result={result} history={visibleHistory} genGroups={genGroups} favorites={favorites}
        onDelete={deleteRecord} onTrash={trashRecord} trash={trashHistory} onRestore={restoreRecord} onOpenFolder={() => { void api?.genOpenFolder(); }} onBackfill={backfill}
        onContinue={continueFrom} lineageParentId={lineageParent?.id || ''}
        onMove={moveRecord} onCreateGroup={createGroup} onRenameGroup={renameGroup} onDeleteGroup={deleteGroup}
        onUseAsReference={file => { void useRefImage(file); }} onToggleFavorite={toggleFavorite}
        onExportZip={ids => { void exportZip(ids); }} onConvertIndex={() => { void convertIndex(); }}
        onShowRecord={showRecord} onCopyImage={file => { void copyImage(file); }} />;
    }
    if (id === 'library') {
      return <div className="canvas-placeholder"><p>切到「词库」页签管理词条。</p>
        <button type="button" className="mini"
          onClick={() => setPicker({ open: true, segmentId: segments[0]?.id || null })}>从词库选画师串</button></div>;
    }
    return <div className="canvas-placeholder"><p>切到「词典」页签查询标签释义。</p></div>;
  };

  return (
    <div className="gen-view">
      <div className="gen-bar">
        <div className="gen-mode-tabs" role="group" aria-label="生图模式">
          <button type="button" className={tab === 'text' ? 'is-active' : ''} onClick={() => setTab('text')}>文生图</button>
          <button type="button" className={tab === 'image' ? 'is-active' : ''} onClick={() => setTab('image')}>图生图</button>
          <button type="button" className={tab === 'enhance' ? 'is-active' : ''} onClick={() => setTab('enhance')}>增强</button>
        </div>
        <span className="gen-bar-sep" />
        <button type="button" className="ghost small" onClick={() => void readMeta()}>恢复图片参数</button>
        <button type="button" className="ghost small" onClick={copyPrompt}>复制提示词</button>
        <div className="mode-toggle prompt-mode" role="group" aria-label="输出模式">
          <button type="button" className={mode === 'lines' ? 'is-active' : ''} onClick={() => setMode('lines')}>分段</button>
          <button type="button" className={mode === 'merged' ? 'is-active' : ''} onClick={() => setMode('merged')}>合并</button>
        </div>
        <span className="grow" />
        {lineageParent && (
          <span className="gen-parent" title="下一次生成会接在这一版后面">
            接着第 {lineageParent.number} 版
            <button type="button" onClick={() => setLineageParent(null)} title="新开一条作品线" aria-label="新开一条作品线">×</button>
          </span>
        )}
        <span className="muted small-text">{segments.length} 段 · {promptTags} 词条</span>
        <button type="button" className="primary" onClick={generate} disabled={busy}>{busy ? '处理中…' : '生成'}</button>
      </div>

      <CanvasWorkbench layout={canvasLayout} onLayoutChange={changeCanvas} renderModule={renderCanvasModule} />

      {metaRead && (
        <div className="strip-mask" onClick={() => setMetaRead(null)}>
          <div className="strip-panel meta-panel" onClick={e => e.stopPropagation()}>
            <header className="strip-head"><span>图片元数据 · {metaRead.fileName || ''}</span>
              <button type="button" className="icon-button" onClick={() => setMetaRead(null)}>×</button></header>
            <div className="meta-body">
              <p className="meta-line"><strong>来源：</strong>{metaRead.source === 'nai' ? 'NovelAI' : metaRead.source === 'a1111' ? 'Stable Diffusion WebUI' : metaRead.source || '未知'}</p>
              <p className="meta-line"><strong>提示词：</strong></p><pre className="meta-prompt">{metaRead.prompt || '—'}</pre>
              {metaRead.negative && <><p className="meta-line"><strong>负向词：</strong></p><pre className="meta-prompt">{metaRead.negative}</pre></>}
              <p className="meta-line"><strong>参数：</strong>{metaRead.meta?.steps ? `${metaRead.meta.steps} 步 · ` : ''}{metaRead.meta?.sampler || ''}{metaRead.meta?.scale ? ` · CFG ${metaRead.meta.scale}` : ''}{metaRead.meta?.seed ? ` · seed ${metaRead.meta.seed}` : ''}{metaRead.meta?.model ? ` · ${metaRead.meta.model}` : ''}</p>
            </div>
            <footer className="pane-foot"><span className="muted small-text">提示词会放进最后一段。</span>
              <button type="button" className="primary" onClick={applyMeta}>回填到画布</button></footer>
          </div>
        </div>
      )}

      {accountOpen && (
        <AccountPanel settings={settings} onClose={() => setAccountOpen(false)}
          onSave={saveAccount} onTest={async () => { if (!api) throw new Error('接口未就绪'); return api.genTest(); }} />
      )}

      <LibraryPicker open={picker.open} groups={groups} sections={lib.sections}
        defaultGroup={segments.find(item => item.id === picker.segmentId)?.group || ''}
        onClose={() => setPicker({ open: false, segmentId: null })} onConfirm={confirmTags} />
    </div>
  );
}
