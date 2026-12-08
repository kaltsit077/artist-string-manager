import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { confirmAction } from '../ui/Confirm';
import { useLibrary } from '../../store/library';
import {
  DEFAULT_SEGMENTS, appendTags, buildPrompt, cleanField, cloneSegments, countSegmentsTags,
  newPresetId, newSegment, normalizeNegativeSegments, normalizeSegmentPresets, normalizeSegments, splitPromptTags,
  type OutputMode, type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { categoryOptions, groupLabel, isArtistGroup, normKey } from '../../lib/domain';
import { LibraryPicker } from '../library/LibraryPicker';
import { FormDialog } from '../ui/Modal';
import { registerSelectionLibrary } from '../ui/InputContextMenu';
import { GenParams, type GenCanvasModule, type GenTab } from './GenParams';
import { GenResult } from './GenResult';
import { ImagePreview, type LinkTarget } from './ImagePreview';
import { AccountPanel } from './AccountPanel';
import { ParamDropdown } from './ParamDropdown';
import { CanvasWorkbench } from '../canvas/CanvasWorkbench';
import {
  buildPreset, clampWorldRect, getModuleMin, normalizeCanvas, type CanvasLayout, type CanvasModuleId
} from '../../lib/canvas-layout';

const EMPTY_SEGMENTS = (): PromptSegment[] => DEFAULT_SEGMENTS.map(item => ({ ...item }));

// 生图页：自由画布 + 常驻操作条（模式切换 / 生成）。
export function GenView({ prefill, droppedImage }: { prefill: { text: string; at: number } | null; droppedImage?: { path: string; at: number } | null }) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, toast } = lib;

  const [segments, setSegments] = useState<PromptSegment[]>(EMPTY_SEGMENTS);
  // 负面提示词单独一套分段：段数、顺序、增删都与正面无关。
  const [negSegments, setNegSegments] = useState<PromptSegment[]>(() => normalizeNegativeSegments(null));
  const [presets, setPresets] = useState<PromptSegmentPreset[]>([]);
  const [mode, setMode] = useState<OutputMode>('lines');
  const [tab, setTab] = useState<GenTab>('text');
  const [options, setOptions] = useState<any>({ models: [], samplers: [], sizes: [] });
  const [settings, setSettings] = useState<any>({ hasKey: false, model: '', groups: [] });
  const [params, setParams] = useState<any>({
    model: '', sizeKey: '1MP', aspect: '1:1', width: 1024, height: 1024,
    steps: 14, scale: 5, seed: 0, seedMode: 'fixed', count: 1, sampler: 'k_euler',
    negative: '', effort: 'high', strength: 0.6, noise: 0.2,
    stylePrompt: '', stylePresetId: '', vibeImages: [], preciseReferences: [], charCaptions: [],
    batchCount: 1, batchInterval: 0, fileNamePrefix: '', group: ''
  });
  const [refImage, setRefImage] = useState('');
  const [metaRead, setMetaRead] = useState<any>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [picker, setPicker] = useState<{ open: boolean; segmentId: string | null; negative?: boolean }>({ open: false, segmentId: null });
  // 把某一段整段存进词库：先记下是哪一段，弹层里再选目标分组。
  const [saveSeg, setSaveSeg] = useState<{ id: string; negative?: boolean } | null>(null);
  // 提示词框里选中一段文字右键入库：只带走选中内容，不改原提示词。
  const [saveSelection, setSaveSelection] = useState<{ text: string } | null>(null);
  // 下一次生成接在哪一版后面；null = 新开一条作品线。
  const [lineageParent, setLineageParent] = useState<{ id: string; number: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [genGroups, setGenGroups] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [quote, setQuote] = useState<any>(null);
  // 右侧关联图：点历史素材只挂图，不替换当前预览；点确认回填才写回编辑区。
  const [linkTarget, setLinkTarget] = useState<LinkTarget | null>(null);
  const [canvasLayout, setCanvasLayout] = useState<CanvasLayout>(() => normalizeCanvas(null, { w: 1100, h: 700 }));
  const segmentsLoaded = useRef(false);
  // 已经自动适配过窗口的图片地址：折叠/展开重建 <img> 时不再重复适配。
  const fittedPreview = useRef('');
  // 用户在设置读回前就点过收藏：读回的旧列表不能再覆盖刚做的这一次操作。
  const favoritesTouched = useRef(false);
  // 工具条上的参数下拉：同一时刻只开一个。
  const [quickOpen, setQuickOpen] = useState<'account' | 'model' | 'resolution' | 'seed' | null>(null);
  // 步数是用户偏好：面板里改动后延迟落盘，避免数字输入逐位触发写文件。
  const stepsSaveTimer = useRef(0);
  // 值一变就给对应触发器盖一个时间戳，脉冲动画按 key 重播。
  const [paramFlash, setParamFlash] = useState<Record<string, number>>({ account: 0, model: 0, resolution: 0, seed: 0 });
  const prevParamSig = useRef<Record<string, string>>({});

  // 参数被改动时闪一下工具条上的入口：改的地方可能在画布、元数据回填或下拉面板里。
  useEffect(() => {
    const sig: Record<string, string> = {
      account: settings?.activeId || '',
      model: `${params.model || ''}|${params.effort || 'high'}`,
      resolution: `${params.sizeKey || '1MP'}|${params.aspect || '1:1'}|${params.width}×${params.height}`,
      seed: `${params.seedMode || 'fixed'}|${params.seed}`
    };
    const last = prevParamSig.current;
    prevParamSig.current = sig;
    // 首次挂载只记基线，不闪烁。
    const changed = Object.keys(sig).filter(key => last[key] && last[key] !== sig[key]);
    if (!changed.length) return;
    const now = Date.now();
    setParamFlash(prev => {
      const next = { ...prev };
      for (const key of changed) next[key] = now;
      return next;
    });
  }, [params.sizeKey, params.aspect, params.width, params.height, params.seedMode, params.seed,
    params.model, params.effort, settings?.activeId]);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    (async () => {
      try {
        const [opts, st, hist] = await Promise.all([api.genOptions(), api.genSettings(), api.genHistory()]);
        if (!alive) return;
        setOptions(opts || { models: [], samplers: [], sizes: [] });
        setSettings(st || { hasKey: false, model: '', groups: [] });
        setParams((prev: any) => ({ ...prev, charCaptions: Array.isArray(st?.charCaptions) ? st.charCaptions : [] }));
        setHistory(Array.isArray(hist) ? hist : []);
        setGenGroups(Array.isArray(st?.groups) ? st.groups : []);
        if (!favoritesTouched.current) setFavorites(Array.isArray(st?.favorites) ? st.favorites : []);
        setSegments(normalizeSegments(st?.promptSegments));
        setNegSegments(normalizeNegativeSegments(st?.negativeSegments, normalizeSegments(st?.promptSegments)));
        setPresets(normalizeSegmentPresets(st?.promptSegmentPresets));
        segmentsLoaded.current = true;
        const bounds = { w: window.innerWidth - 200, h: window.innerHeight - 190 };
        const restored = normalizeCanvas(st?.canvasLayout || { windows: buildPreset('classic', bounds) }, bounds);
        setCanvasLayout(restored);
        // 读回的布局里已经有图片预览窗口，说明那一次的窗口框已经适配过当前这张图：
        // 记成「已适配」，折叠 / 展开（含重启后再展开）都不会再把窗口拽回视口中央。
        if (restored.windows.some(w => w.module === 'preview')) {
          const shown = (Array.isArray(hist) ? hist : []).find((rec: any) => !rec.trashed && rec.images?.[0]?.url);
          fittedPreview.current = shown?.images?.[0]?.url || '';
        }
        setParams((prev: any) => ({
          ...prev, model: st?.model || opts?.models?.[0]?.key || prev.model,
          steps: Number(st?.steps) > 0 ? Number(st.steps) : prev.steps,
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
      void api.genSave({ promptSegments: segments, negativeSegments: negSegments, promptSegmentPresets: presets });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [api, segments, negSegments, presets]);
  useEffect(() => {
    if (!api || !segmentsLoaded.current) return;
    const timer = window.setTimeout(() => { void api.genSave({ charCaptions: params.charCaptions || [] }); }, 800);
    return () => window.clearTimeout(timer);
  }, [api, params.charCaptions]);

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
  // 停用中的分段也算在段数里，但要让人一眼看出实际发出去几段。
  const enabledSegCount = segments.filter(item => item.enabled !== false).length;
  const updateParams = (patch: any) => {
    setParams((prev: any) => ({ ...prev, ...patch }));
    // 步数默认 14；用户改过就记住，下次启动读回上次填的值，不再每次重置。
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'steps') && Number(patch.steps) > 0) {
      window.clearTimeout(stepsSaveTimer.current);
      stepsSaveTimer.current = window.setTimeout(() => { void saveSettings({ steps: Number(patch.steps) }); }, 600);
    }
  };
  const copyPrompt = () => lib.copyText(cleanField(prompt), '提示词已复制');

  // 正面与负面各一套分段列表，操作逻辑完全相同，只是各改各的。
  type SegmentSetter = (updater: (prev: PromptSegment[]) => PromptSegment[]) => void;
  const makeSegmentOps = (setter: SegmentSetter, label: string) => ({
    change: (id: string, patch: Partial<PromptSegment>) =>
      setter(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item)),
    add: (name?: string, group?: string) =>
      setter(prev => [...prev, newSegment(name || `${label} ${prev.length + 1}`, group || '')]),
    remove: (id: string) => setter(prev => prev.filter(item => item.id !== id)),
    move: (id: string, delta: -1 | 1) => setter(prev => {
      const at = prev.findIndex(item => item.id === id);
      const to = at + delta;
      if (at < 0 || to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[at], next[to]] = [next[to], next[at]];
      return next;
    }),
    // 从光标处拆成两块：原文前半留在本段，后半成为紧随其后的新段。
    split: (id: string, caret: number) => setter(prev => {
      const at = prev.findIndex(item => item.id === id);
      if (at < 0) return prev;
      const source = prev[at];
      const value = source.text || '';
      const cut = Math.min(Math.max(caret, 0), value.length);
      const created = newSegment(`${label} ${prev.length + 1}`, source.group);
      created.text = value.slice(cut).trimStart();
      // 从停用的段里拆出来的新段也停用，避免拆完突然多出一段被发出去。
      created.enabled = source.enabled;
      const next = [...prev];
      next[at] = { ...source, text: value.slice(0, cut).trimEnd() };
      next.splice(at + 1, 0, created);
      return next;
    }),
    clear: async () => {
      if (!await confirmAction({
        title: `清空${label}`,
        message: `清空${label}的所有分段词条？分段名与段数会保留。`,
        confirmText: '清空',
        danger: true
      })) return;
      setter(prev => prev.map(item => ({ ...item, text: '' })));
    }
  });
  const textOps = makeSegmentOps(setSegments, '提示词');
  const negOps = makeSegmentOps(setNegSegments, '负面');

  const savePreset = (name: string) => {
    setPresets(prev => [...prev, {
      id: newPresetId(), name,
      segments: cloneSegments(segments),
      negativeSegments: cloneSegments(negSegments)
    }]);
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
    // 老预设没存负面分段，就保持当前负面不动。
    if (preset.negativeSegments) setNegSegments(cloneSegments(preset.negativeSegments));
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

  // 出图与点历史图都把画布里的看图窗叫到最前；最小化/折叠时先展开，但不在这里挪位置。
  const revealPreview = () => {
    const target = canvasLayout.windows.find(win => win.module === 'preview');
    if (!target) return;
    const topZ = canvasLayout.windows.reduce((max, win) => Math.max(max, win.z), 0);
    changeCanvas({
      ...canvasLayout,
      windows: canvasLayout.windows.map(win => win.id === target.id
        ? { ...win, min: false, fold: false,
            h: win.fold && win.expandedH ? win.expandedH : win.h, z: topZ + 1 }
        : win)
    });
  };

  // 图片预览窗口按原图宽高比缩放并居中到当前视口，保证生成图完整可见，不留裁切。
  // onceKey（图片地址）用于自动适配去重：折叠/展开、切页签都会重建 <img>，重新 onLoad
  // 不能把已经放过位置的窗口再拽回视口中央；force 只给「适应图片」这类显式动作。
  const fitPreview = (width: number, height: number, onceKey?: string, force = false) => {
    const target = canvasLayout.windows.find(win => win.module === 'preview');
    if (!target || !width || !height) return;
    if (onceKey) {
      if (fittedPreview.current === onceKey && !force) return;
      fittedPreview.current = onceKey;
    }
    // 用画布的实际可见尺寸，而不是从窗口高度猜：顶栏、工具条和坞的高度会变，
    // 猜出来的高度会让窗口底部（收藏/翻页按钮）掉到视口外。
    const canvasEl = document.querySelector('.cw-canvas') as HTMLElement | null;
    const view = canvasEl && canvasEl.clientWidth > 0 && canvasEl.clientHeight > 0
      ? { w: canvasEl.clientWidth, h: canvasEl.clientHeight }
      : { w: Math.max(600, window.innerWidth - 200), h: Math.max(420, window.innerHeight - 190) };
    const zoom = canvasLayout.zoom || 1;
    // 视口换算到世界坐标：图片尺寸随缩放调整，屏幕上始终铺满可见区域。
    const world = { w: view.w / zoom, h: view.h / zoom, x: -canvasLayout.panX / zoom, y: -canvasLayout.panY / zoom };
    const aspect = width / height;
    // 预留窗口标题栏、看图页眉（收藏/翻页）、页脚按钮与上下留白；挂了关联图时还要给差异条留位置。
    const chromeH = document.querySelector('.link-diff') ? 190 : 112;
    const maxImgW = world.w - 32, maxImgH = world.h - 24 - chromeH;
    const imgW = Math.min(maxImgW, maxImgH * aspect);
    const imgH = imgW / aspect;
    let w = imgW + 16;
    let h = imgH + chromeH;
    const min = getModuleMin('preview');
    if (w < min.w || h < min.h) {
      const scale = Math.max(min.w / w, min.h / h);
      w *= scale; h *= scale;
    }
    const rect = clampWorldRect({
      x: Math.round(world.x + (world.w - w) / 2), y: Math.round(world.y + (world.h - h) / 2),
      w: Math.round(w), h: Math.round(h)
    }, world, 'preview');
    changeCanvas({
      ...canvasLayout,
      windows: canvasLayout.windows.map(win => {
        if (win.id !== target.id) return win;
        // 折叠中的窗口只更新展开高度：新图不该把折叠条拖到别处，展开后按这个高度显示完整图片。
        return win.fold ? { ...win, expandedH: rect.h, min: false } : { ...win, ...rect, min: false };
      })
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
        action: tab === 'image' && refImage ? 'img2img' : 'generate', subscription: settings?.subscription });
      setQuote(next);
    } catch (e: any) { toast(`估算失败：${e?.message || e}`); }
  };
  const downloadTags = async () => {
    if (!api) return;
    try {
      const result = await api.dictDownload();
      toast(`离线词库已更新：${Number(result.count || 0).toLocaleString('zh-CN')} 条`);
    } catch (e: any) { toast(`离线词库下载失败：${e?.message || e}`); }
  };
  useEffect(() => { if (api) void doQuote(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [api, params, tab, refImage, settings?.subscription]);

  const generate = async () => {
    if (!api) return;
    const text = cleanField(prompt);
    if (!text) return toast('提示词还是空的，先在分段里填内容');
    if (!settings?.hasKey) return toast('请先填写并保存 NovelAI API Key');
    setBusy(true); toast('生成中…');
    try {
      const payload = {
        prompt: text, negative: buildPrompt(negSegments, mode), model: params.model,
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
      if (res?.subscription) setSettings((prev: any) => ({ ...prev, subscription: res.subscription }));
      const first = res?.record || res?.records?.[0] || null;
      setResult(first);
      if (params.seedMode === 'random') {
        const usedSeed = first?.params?.seeds?.[0] ?? first?.params?.seed;
        if (usedSeed != null && Number.isFinite(Number(usedSeed))) setParams((prev: any) => ({ ...prev, seed: Number(usedSeed) }));
      }
      // 一次点击是一个版本，批量 N 张同属这条记录。
      const count = first?.images?.length || first?.files?.length || 1;
      toast(`已生成 ${count} 张（第 ${Number(first?.number) || 1} 版，共 ${res?.total ?? 0} 版）`);
      // 生成完把「接续点」挪到新版本，下一次改动才会继续长在同一条线上。
      if (first?.id) setLineageParent({ id: String(first.id), number: Number(first.number) || 1 });
      const hist = await api.genHistory();
      setHistory(Array.isArray(hist) ? hist : []);
      // 出图后把结果交回画布里的看图窗（左图），不再另弹大图；窗口自适应由图片 onLoad 接手。
      if (first?.images?.[0]?.url) revealPreview();
      void doQuote();
      // 生成时把与这次出图相关的偏好一起落盘：步数即使没等到防抖计时器也不会丢。
      void saveSettings({ fileNamePrefix: params.fileNamePrefix, generationGroup: params.group,
        batchCount: params.batchCount, batchInterval: params.batchInterval, steps: params.steps });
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
      toast('记录及其生成图片已永久删除');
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
  const backfill = (rec: any, imageIndex = 0) => {
    // 新记录存分段数组；旧记录存 {artist,quality,scene}，normalizeSegments 会转成分段。
    const restored = normalizeSegments(rec.fields);
    if (restored.some(item => cleanField(item.text))) setSegments(restored);
    else if (rec.prompt) {
      setSegments(restored.map((item, index) =>
        index === restored.length - 1 ? { ...item, text: String(rec.prompt) } : item));
    }
    // 负面词回填到它自己的分段列表，不再塞进正面的 negative 字段。
    if (rec.negative) {
      setNegSegments(prev => {
        const list = prev.length ? prev : normalizeNegativeSegments(null);
        const at = list.findIndex(item => !cleanField(item.text));
        const target = at >= 0 ? at : list.length - 1;
        return list.map((item, index) => index === target ? { ...item, text: String(rec.negative) } : item);
      });
    }
    const p = rec.params || {};
    const seed = Array.isArray(p.seeds) ? p.seeds[imageIndex] : p.seed;
    setParams((prev: any) => ({
      ...prev, model: rec.model || prev.model,
      width: Number.isFinite(Number(p.width)) && Number(p.width) > 0 ? Number(p.width) : prev.width,
      height: Number.isFinite(Number(p.height)) && Number(p.height) > 0 ? Number(p.height) : prev.height,
      steps: Number(p.steps) || prev.steps,
      scale: Number(p.scale) || prev.scale, sampler: p.sampler || prev.sampler,
      seed: seed != null && Number.isFinite(Number(seed)) ? Number(seed) : prev.seed, seedMode: 'fixed',
      strength: Number(p.strength) || prev.strength, noise: Number(p.noise) || prev.noise,
      effort: rec.effort === 'medium' ? 'medium' : 'high', group: rec.group || ''
    }));
    toast(`已回填第 ${imageIndex + 1} 张图片的提示词、尺寸与种子`);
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
    setRefImage(base64);
    // 参考图只有在图生图模式下才会参与生成：设图时同步切模式，并明确告诉用户。
    setTab('image');
    toast('已设置参考图，已切换到图生图');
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
  useEffect(() => {
    if (droppedImage?.path) void readMeta(droppedImage.path);
  }, [droppedImage?.at]);
  const applyMeta = () => {
    if (!metaRead) return;
    const text = String(metaRead.prompt || '');
    // 图片元数据是完整提示词，回填时作为单一分段写入，不能误塞进当前某一块。
    // 之后用户仍可应用自己的分段预设来组织提示词。负面词写进它自己的列表。
    setSegments([{ id: 'prompt', name: '提示词', text, group: '' }]);
    setNegSegments([{ id: 'negative', name: '负面提示词', text: String(metaRead.negative || ''), group: '' }]);
    setParams((prev: any) => ({
      steps: Number(metaRead.meta?.steps) || prev.steps, scale: Number(metaRead.meta?.scale) || prev.scale,
      sampler: metaRead.meta?.sampler || prev.sampler, seed: Number(metaRead.meta?.seed) || prev.seed,
      model: metaRead.meta?.model || prev.model
    }));
    setMetaRead(null); toast('元数据已回填');
  };
  const confirmTags = (texts: string[]) => {
    const id = picker.segmentId;
    if (!id || !texts.length) return;
    const apply = (setter: (updater: (prev: PromptSegment[]) => PromptSegment[]) => void) =>
      setter(prev => prev.map(item => item.id === id ? { ...item, text: appendTags(item.text, texts) } : item));
    apply(picker.negative ? setNegSegments : setSegments);
    toast(`已带入 ${texts.length} 个词条`);
  };

  // 整段存词库：来源是触发时点的那一段（正面或负面），弹层里只负责挑分组和显示名。
  const saveSource = saveSeg ? (saveSeg.negative ? negSegments : segments).find(item => item.id === saveSeg.id) || null : null;
  const saveGroupOptions = categoryOptions(groups);
  const saveGroupDefault = (() => {
    const own = saveSource?.group || '';
    if (own && saveGroupOptions.some(option => option.key === own)) return own;
    if (lib.current && saveGroupOptions.some(option => option.key === lib.current)) return lib.current;
    return saveGroupOptions[0]?.key || '';
  })();
  const addEntriesToLibrary = async (group: string, entries: Array<{ text: string; weight: number }>, name: string) => {
    if (!group) return;
    let added = 0, skipped = 0;
    await lib.mutate(draft => {
      const target = draft[group];
      if (!target) return;
      const tags = target.tags || (target.tags = []);
      for (const entry of entries) {
        if (!entry.text) continue;
        if (tags.some(tag => normKey(tag.text) === normKey(entry.text))) { skipped += 1; continue; }
        tags.push({ text: entry.text, weight: entry.weight, link: '', folder: '', display_name: name, labels: [], note: '', uses: 0, favorite: false });
        added += 1;
      }
    });
    const where = groupLabel(groups, group);
    if (added && skipped) toast(`已存入「${where}」${added} 条，${skipped} 条同名已跳过`);
    else if (added) toast(`已存入「${where}」${added} 条`);
    else toast(`「${where}」已有同名内容，没有重复添加`);
  };
  const saveSegmentToLibrary = async (values: Record<string, string>) => {
    const group = String(values.group || '');
    if (!saveSource || !group) return;
    const text = cleanField(saveSource.text || '');
    if (!text) { toast('这一段还是空的，没有可保存的词条'); return; }
    const name = String(values.name || '').trim();
    // 画师分组自己会补 artist: 前缀，所以按单条存；其他分组整段存一条，用于一次带回整串。
    const entries = isArtistGroup(groups, group)
      ? splitPromptTags(text)
      : [{ text: text.replace(/\s*\n+\s*/g, ', '), weight: 1 }];
    await addEntriesToLibrary(group, entries, name);
    setSaveSeg(null);
  };
  const openSaveSegment = (id: string, negative = false) => {
    if (!saveGroupOptions.length) { toast('词库里还没有可写入的分组，先在词库页建一个'); return; }
    setSaveSeg({ id, negative });
  };

  // 提示词框右键选中文字：只弹层问目标分组与入库方式，原提示词一个字都不动。
  const openSaveSelection = useCallback((text: string) => {
    const clean = String(text || '').trim();
    if (!clean) { toast('选中的内容是空的'); return; }
    if (!categoryOptions(groups).length) { toast('词库里还没有可写入的分组，先在词库页建一个'); return; }
    setSaveSelection({ text: clean });
  }, [groups, toast]);
  useEffect(() => {
    registerSelectionLibrary(openSaveSelection);
    return () => registerSelectionLibrary(null);
  }, [openSaveSelection]);

  const saveSelectionToLibrary = async (values: Record<string, string>) => {
    const group = String(values.group || '');
    if (!saveSelection || !group) return;
    const name = String(values.name || '').trim();
    // 单条模式按原样保留选中文字（含 1.3::tag:: 权重写法）；拆分模式走正常入库拆分并保留权重。
    const entries = values.mode === 'split'
      ? splitPromptTags(saveSelection.text)
      : [{ text: saveSelection.text, weight: 1 }];
    if (!entries.length) { toast('选中的内容里没有可入库的词条'); return; }
    await addEntriesToLibrary(group, entries, name);
    setSaveSelection(null);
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
  // 所有点图入口都只挂到看图窗右侧并把它叫到最前；回填仍由差异条确认后触发。
  const showRecord = (rec: any, index = 0) => {
    setLinkTarget({ rec, index });
    revealPreview();
  };

  // 每个画布窗口复用同一套业务组件，避免另写一套表单。
  // 分辨率 / 种子 / 模型与档位 / 账户与连接都搬到了工具条下拉，不再作为画布窗口出现。
  const PARAM_MODULES = new Set<CanvasModuleId>(['style', 'prompts',
    'reference', 'batch', 'img2img']);
  /** 画布窗口与工具条下拉共用同一份表单：按模块只渲染该模块的控件，不维护两套实现。 */
  const paramModule = (id: GenCanvasModule) => (
    <GenParams options={options} value={params} onChange={updateParams}
      segments={segments} presets={presets}
      onSegmentChange={textOps.change} onSegmentAdd={textOps.add}
      onSegmentRemove={textOps.remove} onSegmentMove={textOps.move} onSegmentSplit={textOps.split}
      onSegmentPick={segmentId => setPicker({ open: true, segmentId })} onSegmentClear={textOps.clear}
      onSegmentSave={segmentId => openSaveSegment(segmentId)}
      negativeSegments={negSegments}
      onNegativeChange={negOps.change} onNegativeAdd={negOps.add}
      onNegativeRemove={negOps.remove} onNegativeMove={negOps.move} onNegativeSplit={negOps.split}
      onNegativePick={segmentId => setPicker({ open: true, segmentId, negative: true })}
      onNegativeSave={segmentId => openSaveSegment(segmentId, true)}
      onNegativeClear={negOps.clear}
      onSavePreset={savePreset} onApplyPreset={applyPreset} onDeletePreset={deletePreset}
      settings={settings} onTest={testKey} busy={busy}
      onOpenAccounts={() => { setQuickOpen(null); setAccountOpen(true); }} onAccountChange={accountId => { void switchAccount(accountId); }}
      lastSeed={history[0]?.params?.seed ?? null}
      refImage={refImage} onPickRef={() => { void pickRef(); }} onClearRef={clearRef} onRefFiles={refFiles}
      tab={tab} onQuote={() => { void doQuote(); }} onDownloadTags={() => { void downloadTags(); }} quote={quote}
      onSaveStylePresets={list => { void saveSettings({ stylePresets: list }); }}
      onCopyPrompt={copyPrompt}
      onlyModule={id} />
  );
  const renderCanvasModule = (id: CanvasModuleId) => {
    if (PARAM_MODULES.has(id)) return paramModule(id as GenCanvasModule);
    if (id === 'preview') {
      return (
        <ImagePreview result={result} history={visibleHistory} favorites={favorites}
          onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }}
          prompt={prompt} onNaturalSize={fitPreview}
          link={linkTarget} onClearLink={() => setLinkTarget(null)}
          onConfirmBackfill={backfill} />
      );
    }
    if (id === 'history') {
      return <GenResult result={result} history={visibleHistory} genGroups={genGroups} favorites={favorites}
        onDelete={deleteRecord} onTrash={trashRecord} trash={trashHistory} onRestore={restoreRecord} onOpenFolder={() => { void api?.genOpenFolder(); }}
        onShowInFolder={file => { void api?.genShowInFolder(file); }} onBackfill={showRecord}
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

  // 工具条下拉的当前值：模型去掉括号里的版本备注，档位单独跟一个中/高，免得触发器被撑长。
  const modelLabel = (() => {
    const found = (options.models || []).find((m: any) => m.key === params.model);
    const short = String(found?.label || params.model || '未选择').replace(/（[^）]*）|\([^)]*\)/g, '').trim();
    return `${short || '未选择'} · ${params.effort === 'medium' ? '中' : '高'}`;
  })();
  const activeAccount = (settings?.accounts || []).find((item: any) => item.id === settings?.activeId);
  const accountLabel = activeAccount
    ? `${String(activeAccount.name || activeAccount.tail || '账户')}${activeAccount.kind === 'relay' ? ' · 中转' : ''}`
    : (settings?.hasKey ? '选择账户' : '未配置');

  return (
    <div className="gen-view">
      <div className="gen-bar">
        <div className="gen-mode-tabs" role="group" aria-label="生图模式">
          <button type="button" className={tab === 'text' ? 'is-active' : ''} onClick={() => setTab('text')}>文生图</button>
          <button type="button" className={tab === 'image' ? 'is-active' : ''} onClick={() => setTab('image')}>图生图</button>
          <button type="button" className={tab === 'enhance' ? 'is-active' : ''} onClick={() => setTab('enhance')}>增强</button>
        </div>
        <span className="gen-bar-sep" />
        <div className="mode-toggle prompt-mode" role="group" aria-label="输出模式">
          <button type="button" className={mode === 'lines' ? 'is-active' : ''} onClick={() => setMode('lines')}>分段</button>
          <button type="button" className={mode === 'merged' ? 'is-active' : ''} onClick={() => setMode('merged')}>合并</button>
        </div>
        <span className="grow" />
        <ParamDropdown label="账户" title="账户与连接" value={accountLabel}
          open={quickOpen === 'account'} flashKey={paramFlash.account}
          onToggle={() => setQuickOpen(quickOpen === 'account' ? null : 'account')}
          onClose={() => setQuickOpen(null)}>
          {paramModule('account')}
        </ParamDropdown>
        <ParamDropdown label="模型" title="模型 · 档位 · 采样" value={modelLabel}
          open={quickOpen === 'model'} flashKey={paramFlash.model}
          onToggle={() => setQuickOpen(quickOpen === 'model' ? null : 'model')}
          onClose={() => setQuickOpen(null)}>
          {paramModule('model')}
          <div className="param-popover-split" role="separator"><span>采样</span></div>
          {paramModule('advanced')}
        </ParamDropdown>
        <ParamDropdown label="分辨率" title="分辨率与画面比例" value={`${params.width}×${params.height}`}
          open={quickOpen === 'resolution'} flashKey={paramFlash.resolution}
          onToggle={() => setQuickOpen(quickOpen === 'resolution' ? null : 'resolution')}
          onClose={() => setQuickOpen(null)}>
          {paramModule('resolution')}
        </ParamDropdown>
        <ParamDropdown label="种子" title="种子" keepLabel value={params.seedMode === 'random' ? '随机' : String(params.seed)}
          open={quickOpen === 'seed'} flashKey={paramFlash.seed}
          onToggle={() => setQuickOpen(quickOpen === 'seed' ? null : 'seed')}
          onClose={() => setQuickOpen(null)}>
          {paramModule('seed')}
        </ParamDropdown>
        {lineageParent && (
          <span className="gen-parent" title="下一次生成会接在这一版后面">
            接着第 {lineageParent.number} 版
            <button type="button" onClick={() => setLineageParent(null)} title="新开一条作品线" aria-label="新开一条作品线">×</button>
          </span>
        )}
        <span className="muted small-text">{enabledSegCount === segments.length ? `${segments.length} 段` : `${enabledSegCount}/${segments.length} 段`} · {promptTags} 词条</span>
        {quote && <span className="gen-cost-indicator" title="本次预估扣费与订阅余额；实际扣费以 NovelAI 为准">
          约 {quote.amount} Anlas{quote.balance != null ? ` · 余额 ${Number(quote.balance).toLocaleString('zh-CN')}` : ''}
        </span>}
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
        defaultGroup={(picker.negative ? negSegments : segments).find(item => item.id === picker.segmentId)?.group || ''}
        onClose={() => setPicker({ open: false, segmentId: null })} onConfirm={confirmTags} />

      <FormDialog open={Boolean(saveSeg)} title="存入词库" submitLabel="存入"
        hint="画师分组会按词条拆开保存（分组自己补 artist: 前缀）；其他分组整段存成一条，之后可一次带回整串。同名重复自动跳过。"
        fields={[
          { name: 'group', label: '目标分组', type: 'select', required: true, options: saveGroupOptions },
          { name: 'name', label: '名称（可留空）', placeholder: '只作显示名，方便以后检索' }
        ]}
        initial={{ group: saveGroupDefault, name: saveSource?.name || '' }}
        onCancel={() => setSaveSeg(null)}
        onSubmit={values => { void saveSegmentToLibrary(values); }} />

      <FormDialog open={Boolean(saveSelection)} title="将选中内容添加到词库" submitLabel="添加"
        hint="原提示词不变。单条会完整保留选中的文字（含权重写法）；拆分则按逗号逐条入库，权重跟对应词条一起保留。"
        fields={[
          { name: 'group', label: '目标分组', type: 'select', required: true, options: saveGroupOptions },
          { name: 'mode', label: '入库方式', type: 'select', required: true, options: [
            { key: 'one', label: '作为一条词库内容' },
            { key: 'split', label: '按逗号拆成多条' }
          ] },
          { name: 'name', label: '名称（可留空）', placeholder: '只作显示名，方便以后检索' }
        ]}
        initial={{
          group: lib.current && saveGroupOptions.some(option => option.key === lib.current) ? lib.current : (saveGroupOptions[0]?.key || ''),
          mode: 'one',
          name: ''
        }}
        onCancel={() => setSaveSelection(null)}
        onSubmit={values => { void saveSelectionToLibrary(values); }} />
    </div>
  );
}
