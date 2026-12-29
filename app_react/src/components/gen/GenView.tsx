import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, X, Zap } from 'lucide-react';
import { getApi, type GenProgressEvent } from '../../lib/api';
import {
  applyRunSummary, deleteHistoryRecord, deleteHistoryRecords, getHistoryRecords, loadGenRecord,
  refreshHistory, refreshHistoryIfStale, removeHistoryImages, setHistoryGroup,
  setHistoryTrashed, useGenHistory
} from '../../lib/gen-history-store';
import { replaceArtistSpan } from '../../lib/artist-draw';
import {
  inheritLineage, isBusyGenerationError, isFatalGenerationError, isStoppedMessage, makeGenQueueJob, queueProgress,
  type GenQueueJob
} from '../../lib/gen-queue';
import { confirmAction } from '../ui/Confirm';
import { useLibrary } from '../../store/library';
import { ComicPromptPreset } from './ComicPromptPreset';
import {
  DEFAULT_SEGMENTS, SEGMENT_TEMPLATES, appendTags, backfillSegments, buildPrompt, cleanField, cloneSegments, countSegmentsTags,
  fillPresetSegments, groupPromptTags, mergeSegment,
  newPresetId, newSegment, normalizeNegativeSegments, normalizeNamePresets, normalizePromptPunctuation,
  normalizeSegmentPresets, normalizeSegments, splitPromptTags, uniqueSegmentIds,
  parseTagWeight, tagKey,
  sizeKeysFromPixels, numericBackfill,
  type OutputMode, type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { groupFullPath, groupTargets, isArtistGroup, normKey } from '../../lib/domain';
import { LibraryPicker } from '../library/LibraryPicker';
import { FormDialog, Modal } from '../ui/Modal';
import { registerSelectionArtistDraw, registerSelectionLibrary } from '../ui/InputContextMenu';
import type { NamePicker, NameSuggestion } from '../ui/NameSuggest';
import { GenParams, type GenCanvasModule, type GenTab } from './GenParams';
import { CharacterPromptList, characterPromptInfo, characterPromptTools, newCharId, type CharPrompt } from './CharacterPrompts';
import { CharPresetBar, type CharPromptPreset } from './CharPresetBar';
import { GenResult } from './GenResult';
import { ImagePreview, type PreviewPick, type GenStage } from './ImagePreview';
import { ArtistDraw } from './ArtistDraw';
import { AccountPanel } from './AccountPanel';
import { ParamDropdown } from './ParamDropdown';
import { HistoryImagePicker } from '../ui/HistoryImagePicker';
import { CanvasWorkbench } from '../canvas/CanvasWorkbench';
import { ArchiveDialog } from '../archive/ArchiveDialog';
import {
  addModule, buildPreset, clampWorldRect, closeTab, CANVAS_WORLD_LIMIT, findWindowByModule, focusModule, getModuleMin, normalizeCanvas,
  type CanvasLayout, type CanvasModuleId
} from '../../lib/canvas-layout';
import { MAX_REFERENCE_IMAGES, createReference, probeReferenceSize, type ReferenceKind } from '../../lib/reference';
import { metaParamPatch, metaSourceLabel, metaSummaryRows, type ImageMetaReport } from '../../lib/image-meta';

const EMPTY_SEGMENTS = (): PromptSegment[] => DEFAULT_SEGMENTS.map(item => ({ ...item }));
/** 画布提示词窗口按内容自动适配的宽度：左右双栏要两列卡片都舒展（≥600）；开中文对照时
 *  「分段列 + 译文栏」并排要 ≥740（prompt-workspace.css 的容器断点是 560，窗口两侧内边距各 8 再加边框）。 */
const PROMPTS_FIT_W = { columns: 600, zh: 740 } as const;
/** 工具条按真实像素面积显示 MP，避免尺寸手改后档位仍停在旧值。 */
function resolutionLabel(width: any, height: any): string {
  const mp = Number(width) * Number(height) / 1048576;
  return Number.isFinite(mp) && mp > 0 ? `${Number(mp.toFixed(2))} MP` : '1 MP';
}

/**
 * 哪些生成必须先弹确认：多张、带参考图（有附加费）、尺寸超出 1MP（V5 不再免费）、或预估 ≥ 50 Anlas。
 * 单张小额付费不打扰；免费的直接放行。确认框用真实请求参数重算的报价，不看界面旧值。
 */
function needsChargeConfirm(payload: any, quote: any): boolean {
  const amount = Number(quote?.amount) || 0;
  if (amount <= 0) return false;
  if ((Number(payload?.batchCount) || 1) > 1) return true;
  const refs = (Array.isArray(payload?.preciseReferences) ? payload.preciseReferences.length : 0)
    + (Array.isArray(payload?.vibeImages) ? payload.vibeImages.length : 0);
  if (refs > 0) return true;
  const pixels = Number(payload?.width) * Number(payload?.height);
  if (Number.isFinite(pixels) && pixels > 1048576) return true;
  return amount >= 50;
}

/**
 * 把「一串画师 Tag 文本」落回分段：先找含原串的那一段原位替换，其次画师段，最后才新建一段。
 * 右键「应用」与抽卡生成共用这一份定位——落盘的分段快照必须和真正发出的提示词一致，
 * 否则回填差异会把抽卡后的图判成「全部不变」，加载参数也会拿回抽卡前那串。
 */
function withArtistSpan(list: PromptSegment[], source: string, text: string): PromptSegment[] {
  const clean = cleanField(text);
  if (!clean) return list;
  const src = cleanField(source);
  const at = list.findIndex(item => src && cleanField(item.text || '').includes(src));
  if (at >= 0) {
    return list.map((item, index) => index === at
      ? { ...item, text: replaceArtistSpan(item.text || '', source, text) }
      : item);
  }
  const art = list.findIndex(item => item.group === '画师串' || /画师/i.test(item.name));
  if (art >= 0) {
    return list.map((item, index) => index === art
      ? { ...item, text: replaceArtistSpan(item.text || '', source, text) }
      : item);
  }
  return [...list, { ...newSegment('画师串', '画师/2D'), text: clean }];
}

/** 工作台模式暂时停用：文生图只走自由画布，三栏工作台与视图切换都先收起。
 *  恢复时把这里改回 true（工具栏的「工作台 / 画布」切换会一起回来），不要另写一套三栏。 */
const BENCH_ENABLED = false;

/**
 * 工具条上的生成进度文案，全页只此一份。
 * 只走普通出图请求，没有逐帧步号：这里只有「生成中」与批量时的当前张。
 * - 张数：done 是「已落盘张数」，所以当前张是 done + 1，但不得超过 total（原来 done 打满后
 *   会显示 第 2/2 张，单张也成了两张）。单张时不显示张数。
 */
function progressLabel(p: { done: number; total: number }): string {
  const total = Math.max(1, Math.round(Number(p.total) || 1));
  const done = Math.max(0, Math.round(Number(p.done) || 0));
  const head = total > 1 ? `第 ${Math.min(done, total - 1) + 1}/${total} 张` : '';
  return ['生成中', head].filter(Boolean).join(' ');
}

// 生图页：自由画布 + 常驻操作条（模式切换 / 生成）。
// prefill / droppedImage 是一次性投递：按 at 时间戳只消费一次，消费完回调父级清空，
// 否则任何重新挂载都会把旧提示词再填一遍（历史回填用的 prefill 会把整组分段替换掉）。
export function GenView({ prefill, droppedImage, onPrefillDone, onDropDone }: {
  prefill: { text: string; at: number; hint?: 'artist' | 'replace'; negative?: string; params?: Record<string, any>; meta?: ImageMetaReport } | null;
  droppedImage?: { path: string; at: number } | null;
  onPrefillDone?: () => void;
  onDropDone?: () => void;
}) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, sections, toast } = lib;

  const [segments, setSegments] = useState<PromptSegment[]>(EMPTY_SEGMENTS);
  // 负面提示词单独一套分段：段数、顺序、增删都与正面无关。
  const [negSegments, setNegSegments] = useState<PromptSegment[]>(() => normalizeNegativeSegments(null));
  const [presets, setPresets] = useState<PromptSegmentPreset[]>([]);
  // 分段名预设：用户在下拉里显式存下的常用段名（如「画风」），随设置落盘；当前段名另外汇总进选项。
  const [segNamePresets, setSegNamePresets] = useState<string[]>([]);
  const [mode, setMode] = useState<OutputMode>('lines');
  const [tab, setTab] = useState<GenTab>('text');
  // 文生图视图：工作台模式暂停用，固定走自由画布；恢复时这里按设置读回即可。
  const [textView, setTextView] = useState<'bench' | 'canvas'>('canvas');
  // 角色提示词抽屉：右侧抽拉，挡住的是参数 / 看图侧，左侧提示词栏始终完整可见。
  const [charOpen, setCharOpen] = useState(false);
  // 角色预设：单个角色的快照；与分段预设 / 风格预设一样进设置 JSON，不进生成参数。
  const [charPresets, setCharPresets] = useState<CharPromptPreset[]>([]);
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
  // 参考图的来源线索（文件名）与像素尺寸：固定工作台据此明确「挂的是哪张照片」。
  const [refMeta, setRefMeta] = useState<{ name: string; width: number; height: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 归档弹层：生成页与历史页共用同一个组件；记录 + 图作为一次性目标传进去。
  const [archiveTarget, setArchiveTarget] = useState<{ record: any; image: { file: string; url: string; abs: string } | null } | null>(null);
  const [metaRead, setMetaRead] = useState<any>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [picker, setPicker] = useState<{ open: boolean; segmentId: string | null; negative?: boolean }>({ open: false, segmentId: null });
  // 把某一段整段存进词库：先记下是哪一段，弹层里再选目标分组。
  const [saveSeg, setSaveSeg] = useState<{ id: string; negative?: boolean } | null>(null);
  // 提示词框里选中一段文字右键入库：带上「这一段属于正面还是负面」，存整串时才分得清两段。
  const [saveSelection, setSaveSelection] = useState<{ text: string; field: 'text' | 'negative' } | null>(null);
  // 下一次生成接在哪一版后面；null = 新开一条作品线。
  const [lineageParent, setLineageParent] = useState<{ id: string; number: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // 生图队列：点击生成先入队、串行执行；队列活跃时主按钮变成「加入排队」，把当前提示词与参数快照排到队尾。
  // 队列状态用 ref 做调度真源（异步循环里读），React state 只负责把同一份内容画出来。
  const [queueJobs, setQueueJobs] = useState<GenQueueJob[]>([]);
  const [currentJob, setCurrentJob] = useState<GenQueueJob | null>(null);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [queueStats, setQueueStats] = useState({ done: 0, failed: 0 });
  const queueJobsRef = useRef<GenQueueJob[]>([]);
  const currentJobRef = useRef<GenQueueJob | null>(null);
  const queuePausedRef = useRef(false);
  const queueRunningRef = useRef(false);
  const queueStoppingRef = useRef(false);
  const queueStatsRef = useRef({ done: 0, failed: 0 });
  // 每张落盘的进度与已到的图；runId 用来丢弃上一次生成的残留事件。
  const [genProgress, setGenProgress] = useState<{
    runId: string; done: number; total: number; images: Array<{ file: string; url: string; seed: number }>;
  } | null>(null);
  const progressRunId = useRef('');
  const streamRevealed = useRef('');
  const [result, setResult] = useState<any>(null);
  // 生成历史走共享 store（摘要列表）：生图页、历史页、图片创作是同一份数据，写入乐观更新。
  const historyState = useGenHistory();
  const history = historyState.records;
  const [genGroups, setGenGroups] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [quote, setQuote] = useState<any>(null);
  // 生成前扣费确认：多张 / 参考附加费 / 超 1MP / 较大额时先让人看清真实参数与预估再发出。
  const [chargeConfirm, setChargeConfirm] = useState<{ job: GenQueueJob; payload: any; quote: any } | null>(null);
  const chargeBusyRef = useRef(false);
  // 点图投递：历史页/版本线点图时发到看图窗，非对照切左图、对照切右图；按 at 去重。
  const [previewPick, setPreviewPick] = useState<PreviewPick | null>(null);
  // 「加载参数」把看图窗的「当前」指到加载的那张图上：一次性投递，按 at 去重。
  const [previewFocus, setPreviewFocus] = useState<{ id: string; index: number; at: number } | null>(null);
  // 提示词框选中文字右键抽卡：记下这次选中的画师串，重复触发时重开模块并刷新输入。
  const [artistDrawSeed, setArtistDrawSeed] = useState<{ text: string; at: number } | null>(null);
  const [canvasLayout, setCanvasLayout] = useState<CanvasLayout>(() => normalizeCanvas(null, { w: 1100, h: 700 }));
  // 自动加宽记录：{ 加宽前宽, 加宽后宽 }；关掉中文对照时只在用户没再手动改过宽度的情况下还原。
  const promptsFit = useRef<{ winId: string; before: number; after: number } | null>(null);
  const promptsFitted = useRef(false);
  // 画布里的词库模块要用到导入弹窗和「去词典查」，与页签版同一个实现。
  const segmentsLoaded = useRef(false);
  // 已经消费过的一次性投递时间戳：同一个 prefill / 拖入图片只处理一次，重新挂载也不会重放。
  const appliedPrefill = useRef(0);
  const appliedDrop = useRef(0);
  // 上一次落盘的分段快照：内容没变就不再写文件，避免「读回来 → 立刻写回去」把磁盘当草稿纸。
  const savedSegments = useRef('');
  const segmentSavePending = useRef(0);
  const segmentSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const liveSegments = useRef('');
  liveSegments.current = JSON.stringify({
    promptSegments: segments, negativeSegments: negSegments, promptSegmentPresets: presets
  });
  // 分段落盘的防抖计时器：AI 写回后要能立刻取消它，避免旧状态回写覆盖（P3）。
  const segSaveTimer = useRef(0);
  // 设置读回后才算启动完成：prefill 必须等它，否则刚填进去的段会被读回的旧段覆盖。
  const [booted, setBooted] = useState(false);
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
    void refreshHistoryIfStale();
    (async () => {
      try {
        const [opts, st] = await Promise.all([api.genOptions(), api.genSettings()]);
        if (!alive) return;
        setOptions(opts || { models: [], samplers: [], sizes: [] });
        setSettings(st || { hasKey: false, model: '', groups: [] });
        setParams((prev: any) => ({ ...prev, charCaptions: Array.isArray(st?.charCaptions) ? st.charCaptions : [] }));
        setCharPresets(Array.isArray(st?.charPromptPresets)
          ? st.charPromptPresets.filter((item: any) => item && typeof item === 'object') : []);
        setGenGroups(Array.isArray(st?.groups) ? st.groups : []);
        if (!favoritesTouched.current) setFavorites(Array.isArray(st?.favorites) ? st.favorites : []);
        setSegments(normalizeSegments(st?.promptSegments));
        setNegSegments(normalizeNegativeSegments(st?.negativeSegments, normalizeSegments(st?.promptSegments)));
        setPresets(normalizeSegmentPresets(st?.promptSegmentPresets));
        setSegNamePresets(normalizeNamePresets((st as any)?.segmentNamePresets));
        segmentsLoaded.current = true;
        // 刚读回来的内容就是磁盘上的内容：记成已保存，防止挂载后立刻触发一次无意义的回写。
        savedSegments.current = JSON.stringify({
          promptSegments: normalizeSegments(st?.promptSegments),
          negativeSegments: normalizeNegativeSegments(st?.negativeSegments, normalizeSegments(st?.promptSegments)),
          promptSegmentPresets: normalizeSegmentPresets(st?.promptSegmentPresets)
        });
        setBooted(true);
        setBooted(true);
        const bounds = { w: window.innerWidth - 200, h: window.innerHeight - 190 };
        const restored = normalizeCanvas(st?.canvasLayout || { windows: buildPreset('classic', bounds) }, bounds);
        setCanvasLayout(restored);
        // 工作台模式暂停用：无论设置里存的是什么，都落在画布。
        setTextView(BENCH_ENABLED && st?.textView !== 'canvas' ? 'bench' : 'canvas');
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
    const payload = { promptSegments: segments, negativeSegments: negSegments, promptSegmentPresets: presets };
    const snapshot = JSON.stringify(payload);
    // 与磁盘内容一致就不写：读回、切预设这类「没有实际改动」不该产生一次写盘。
    if (snapshot === savedSegments.current && !segmentSavePending.current) return;
    segSaveTimer.current = window.setTimeout(() => {
      segSaveTimer.current = 0;
      segmentSavePending.current += 1;
      segmentSaveQueue.current = segmentSaveQueue.current.then(async () => {
        try {
          await api.genSave(payload);
          savedSegments.current = snapshot;
        } catch (error: any) {
          toast(`提示词保存失败：${error?.message || error}`);
        } finally {
          segmentSavePending.current -= 1;
        }
      });
    }, 800);
    return () => {
      if (segSaveTimer.current) { window.clearTimeout(segSaveTimer.current); segSaveTimer.current = 0; }
    };
  }, [api, segments, negSegments, presets, toast]);
  useEffect(() => {
    if (!api || !segmentsLoaded.current) return;
    const timer = window.setTimeout(() => { void api.genSave({ charCaptions: params.charCaptions || [] }); }, 800);
    return () => window.clearTimeout(timer);
  }, [api, params.charCaptions]);

  // P3：主进程（AI 提案写回）改了分段/参数，或 AI 授权生图新增了历史：立刻取消未落盘的分段防抖并重读磁盘，
  // 避免生图页手里的旧状态在下一次 800ms 回写时把 AI 的改动盖掉。
  useEffect(() => {
    if (!api || typeof api.onGenChanged !== 'function') return;
    const off = api.onGenChanged(() => {
      void (async () => {
        try {
          void refreshHistoryIfStale(0);
          const st = await api.genSettings();
          if (!st) return;
          const nextSegments = normalizeSegments((st as any).promptSegments);
          const nextNeg = normalizeNegativeSegments((st as any).negativeSegments, nextSegments);
          const nextPresets = normalizeSegmentPresets((st as any).promptSegmentPresets);
          // 先记快照再 setState：effect 比对到同一份内容就不会触发一次无意义的回写。
          // 读取期间仍可编辑。尚未保存的本地输入优先保留，防止旧设置覆盖删除和键入。
          if (!segmentSavePending.current && liveSegments.current === savedSegments.current && !segSaveTimer.current) {
            savedSegments.current = JSON.stringify({ promptSegments: nextSegments, negativeSegments: nextNeg, promptSegmentPresets: nextPresets });
            setSegments(nextSegments);
            setNegSegments(nextNeg);
            setPresets(nextPresets);
          }
          setSettings(st as any);
          setParams((prev: any) => ({
            ...prev,
            ...(Number((st as any).steps) > 0 ? { steps: Number((st as any).steps) } : {}),
            ...((st as any).model ? { model: (st as any).model } : {}),
            ...(Array.isArray((st as any).charCaptions) ? { charCaptions: (st as any).charCaptions } : {})
          }));
        } catch { /* 重读失败不打断当前页面；下一次进入页面仍会从磁盘读回 */ }
      })();
    });
    return off;
  }, [api]);

  // 余额/免费额度在测试连接、生成完成、切换账户后由主进程广播：与顶栏共用同一份订阅缓存。
  useEffect(() => {
    if (!api || typeof api.onGenSubscription !== 'function') return;
    return api.onGenSubscription((sub: any) => {
      setSettings((prev: any) => (prev ? { ...prev, subscription: sub || null } : prev));
    });
  }, [api]);

  useEffect(() => {
    if (!prefill?.text || !booted) return;
    // 同一个 prefill 只消费一次：不复用旧投递，也不依赖挂载时机（父级消费后会清空）。
    if (prefill.at === appliedPrefill.current) return;
    appliedPrefill.current = prefill.at;
    // 历史图元数据「应用到生图」：整段替换，并把采样参数一起回填（只覆盖解析到的字段）。
    if (prefill.hint === 'replace') {
      // 原数据报告走统一回填实现：保留提示词原文标点/换行，连同尺寸、模型、角色坐标与原采样标记一起还原。
      if (prefill.meta) {
        applyImageMeta(prefill.meta, prefill.at);
        onPrefillDone?.();
        return;
      }
      setSegments([{ id: `seg-hist-${prefill.at}`, name: '历史提示词', text: normalizePromptPunctuation(prefill.text), group: '' }]);
      if (typeof prefill.negative === 'string') {
        setNegSegments([{ id: `neg-hist-${prefill.at}`, name: '负面提示词', text: normalizePromptPunctuation(prefill.negative), group: '' }]);
      }
      if (prefill.params) {
        const patch = Object.fromEntries(Object.entries(prefill.params).filter(([, value]) => value !== undefined && value !== null && value !== ''));
        if (Object.keys(patch).length) setParams((prev: any) => ({ ...prev, ...patch }));
      }
      onPrefillDone?.();
      return;
    }
    setSegments(prev => {
      const list = prev.length ? prev : EMPTY_SEGMENTS();
      // hint='artist'：优先填进画师段（预设里分组标了「画师串」，名字里带画师的也认），没有才落到最后一段。
      const artistAt = prefill.hint === 'artist'
        ? list.findIndex(item => item.group === '画师串' || /画师/i.test(item.name))
        : -1;
      const at = artistAt >= 0 ? artistAt : Math.max(0, list.length - 1);
      return list.map((item, index) => index === at ? { ...item, text: appendTags(item.text, [normalizePromptPunctuation(prefill.text)]) } : item);
    });
    // 整串卡带负面时一并落到负向分段：与正面同一条规则——追加到最后一个启用中的段，不覆盖用户已写的负面。
    if (prefill.hint === 'artist' && String(prefill.negative || '').trim()) {
      const append = normalizePromptPunctuation(String(prefill.negative || '').trim());
      setNegSegments(prev => {
        const list = prev.length ? prev : EMPTY_SEGMENTS();
        const enabled = list.map((item, index) => (item.enabled === false ? -1 : index)).filter(index => index >= 0);
        const at = enabled.length ? enabled[enabled.length - 1] : Math.max(0, list.length - 1);
        return list.map((item, index) => (index === at ? { ...item, text: appendTags(item.text, [append]) } : item));
      });
    }
    onPrefillDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.at, booted]);

  // 回收站用记录上的 trashed 标记：图片还在磁盘上，恢复时整包回写即可。
  const visibleHistory = useMemo(() => history.filter(rec => !rec.trashed), [history]);
  const trashHistory = useMemo(() => history.filter(rec => Boolean(rec.trashed)), [history]);
  const prompt = useMemo(() => buildPrompt(segments, mode), [segments, mode]);
  const negativePrompt = useMemo(() => buildPrompt(negSegments, mode), [negSegments, mode]);
  // 生成中预览：已落盘的张拼成临时记录顶到看图窗最前；genRun 正式返回后整条记录换成历史记录。
  const pendingRecord = useMemo(() => {
    const runId = genProgress?.runId;
    if (!runId) return null;
    const images = genProgress.images || [];
    if (!images.length) return null;
    return {
      id: `stream-${runId}`,
      createdAt: '生成中',
      model: params.model,
      prompt,
      images,
      files: images.map(img => img.file),
      params: { seeds: images.map(img => img.seed) }
    };
  }, [genProgress, params.model, prompt]);
  const previewHistory = useMemo(() => pendingRecord
    ? [pendingRecord, ...visibleHistory.filter(rec => String(rec.id) !== String(pendingRecord.id))]
    : visibleHistory, [pendingRecord, visibleHistory]);
  // 看图窗进度：提交后=准备卡片（还没收到 start），一轮开始后=底部等待横条；出图结束自动消失。
  const genStage: GenStage = genProgress
    ? { phase: 'sampling', done: genProgress.done, total: genProgress.total }
    : busy || currentJob
      ? { phase: 'preparing', done: 0, total: 1 }
      : null;
  const promptTags = useMemo(() => countSegmentsTags(segments), [segments]);
  // 停用中的分段也算在段数里，但要让人一眼看出实际发出去几段。
  const enabledSegCount = segments.filter(item => item.enabled !== false).length;
  const updateParams = (patch: any) => {
    setParams((prev: any) => {
      const next = { ...prev, ...patch };
      // 手动改宽/高时同步派生分辨率档与比例，避免档位停在旧值（显示 1 MP 实际却是更大尺寸）。
      // 选档 / 换比例会显式带上 sizeKey，不走这里。
      if (patch && (Object.prototype.hasOwnProperty.call(patch, 'width') || Object.prototype.hasOwnProperty.call(patch, 'height'))
        && !Object.prototype.hasOwnProperty.call(patch, 'sizeKey')) {
        Object.assign(next, sizeKeysFromPixels(next.width, next.height));
      }
      return next;
    });
    // 步数默认 14；用户改过就记住，下次启动读回上次填的值，不再每次重置。
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'steps') && Number(patch.steps) > 0) {
      window.clearTimeout(stepsSaveTimer.current);
      stepsSaveTimer.current = window.setTimeout(() => { void saveSettings({ steps: Number(patch.steps) }); }, 600);
    }
  };
  const copyPrompt = () => lib.copyText(cleanField(prompt), '正面提示词已复制');
  const copyNegative = () => lib.copyText(cleanField(negativePrompt), '负面提示词已复制');

  // 角色提示词抽屉：数据仍是 params.charCaptions，增删改都回写同一份，抽屉与入口按钮共用判定。
  const charItems: any[] = Array.isArray(params.charCaptions) ? params.charCaptions : [];
  const charInfo = characterPromptInfo(params.model, charItems);
  const charTools = characterPromptTools(charItems, next => updateParams({ charCaptions: next }));
  // 抽屉开着时 Esc 收起；弹窗开着时不抢 Esc（与组合抽屉同一套判断）。
  useEffect(() => {
    if (!charOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.modal-mask')) return;
      setCharOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [charOpen]);

  // 正面与负面各一套分段列表，操作逻辑完全相同，只是各改各的。
  type SegmentSetter = (updater: (prev: PromptSegment[]) => PromptSegment[]) => void;
  const makeSegmentOps = (setter: SegmentSetter, label: string, field: 'text' | 'negative', current: PromptSegment[]) => ({
    change: (id: string, patch: Partial<PromptSegment>) =>
      setter(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item)),
    add: (name?: string, group?: string) =>
      setter(prev => uniqueSegmentIds([...prev, newSegment(name || `${label} ${prev.length + 1}`, group || '')])),
    // 删除整块会同时移除该块正文。
    remove: (id: string) => {
      setter(prev => prev.filter(item => item.id !== id));
      toast('已删除分段');
    },
    // 合并：把本段正文并入相邻段，目标段保留自己的 id / 段名，内容顺序不变。
    merge: (id: string, direction: 'up' | 'down') => {
      const at = current.findIndex(item => item.id === id);
      const target = at < 0 ? undefined : current[direction === 'up' ? at - 1 : at + 1];
      const source = at < 0 ? undefined : current[at];
      if (!source || !target) return;
      setter(prev => mergeSegment(prev, id, direction, field));
      const disabled = target.enabled !== false && source.enabled === false;
      toast(`已并入${direction === 'up' ? '上一段' : '下一段'}${disabled ? '，该段保持停用' : ''}`);
    },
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
      const value = source[field] || '';
      const cut = Math.min(Math.max(caret, 0), value.length);
      const created = newSegment(`${label} ${prev.length + 1}`, source.group);
      created[field] = value.slice(cut).trimStart();
      // 从停用的段里拆出来的新段也停用，避免拆完突然多出一段被发出去。
      created.enabled = source.enabled;
      // 拆出来的新段留在原来的栏位（左/右栏），不因为拆分换列。
      if (source.col) created.col = source.col;
      const next = [...prev];
      next[at] = { ...source, [field]: value.slice(0, cut).trimEnd() };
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
  const textOps = makeSegmentOps(setSegments, '提示词', 'text', segments);
  const negOps = makeSegmentOps(setNegSegments, '负面', 'negative', negSegments);

  // 分段名下拉：显式存下的名称预设排最前（可删），其后是当前正/负面段名、分段预设里的段名和常用模板名。
  // 全部汇总去重，所以应用过既有分段预设后，那套段名（主体 / 场景 / 【③ 画风】…）直接就能点选。
  const segmentNameOptions = useMemo<NameSuggestion[]>(() => {
    const options: NameSuggestion[] = [];
    const seen = new Set<string>();
    const push = (raw: unknown, preset = false) => {
      const label = String(raw ?? '').trim().slice(0, 40);
      if (!label || seen.has(label)) return;
      seen.add(label);
      options.push(preset
        ? { key: label, label, hint: '名称预设', removable: true }
        : { key: label, label });
    };
    segNamePresets.forEach(name => push(name, true));
    segments.forEach(item => push(item.name));
    negSegments.forEach(item => push(item.name));
    presets.forEach(preset => preset.segments.forEach(item => push(item.name)));
    SEGMENT_TEMPLATES.forEach(item => push(item.label));
    return options;
  }, [segNamePresets, segments, negSegments, presets]);

  const savePreset = (name: string) => {
    setPresets(prev => [...prev, {
      id: newPresetId(), name,
      segments: cloneSegments(segments),
      negativeSegments: cloneSegments(negSegments)
    }]);
    toast(`已保存分段预设「${name}」`);
  };
  /** 应用分段预设：只换「段数与每段名字」，现有文字按顺序灌进这些格子（多出的并进最后一格），
   *  不覆盖任何内容，所以也不需要确认框。返回是否真的应用（false = 预设已被删掉）。 */
  const applyPreset = async (id: string): Promise<boolean> => {
    const preset = presets.find(item => item.id === id);
    if (!preset) return false;
    const names = preset.segments.map((item, index) => String(item.name || '').trim() || `分段 ${index + 1}`);
    setSegments(fillPresetSegments(preset.segments, segments));
    // 老预设没存负面分段，就保持当前负面不动；存了就用同一套规则灌进去。
    if (preset.negativeSegments) setNegSegments(fillPresetSegments(preset.negativeSegments, negSegments));
    toast(`已应用分段预设「${preset.name}」：${names.length} 段（${names.join('、')}），内容按顺序放入`);
    return true;
  };
  const deletePreset = (id: string) => {
    const preset = presets.find(item => item.id === id);
    setPresets(prev => prev.filter(item => item.id !== id));
    if (preset) toast(`已删除分段预设「${preset.name}」`);
  };

  const saveSettings = async (patch: any) => {
    try { setSettings(await api?.genSave(patch)); } catch (e: any) { toast(`保存失败：${e?.message || e}`); }
  };

  // 分段名预设：跟着设置文件走；删除只删「显式存下的预设」，当前段名或分段预设里的名字还会继续作为候选项。
  const saveSegmentNamePreset = (raw: string) => {
    const name = String(raw ?? '').trim().slice(0, 40);
    if (!name) return;
    if (segNamePresets.includes(name)) { toast(`名称预设「${name}」已存在`); return; }
    const next = normalizeNamePresets([...segNamePresets, name]);
    setSegNamePresets(next);
    void saveSettings({ segmentNamePresets: next });
    toast(`已把「${name}」存为分段名预设，下次可直接点选`);
  };
  const deleteSegmentNamePreset = (raw: string) => {
    const next = segNamePresets.filter(item => item !== raw);
    if (next.length === segNamePresets.length) return;
    setSegNamePresets(next);
    void saveSettings({ segmentNamePresets: next });
    toast(`已删除分段名预设「${raw}」`);
  };
  const segmentNamePicker: NamePicker = {
    options: segmentNameOptions,
    onSave: saveSegmentNamePreset,
    onDelete: deleteSegmentNamePreset
  };

  // 角色预设：同名再存视为更新；插入时另生成 id，改文字不会回写预设。
  const saveCharPreset = (item: CharPrompt) => {
    const name = String(item.name || '').trim() || '未命名角色';
    const next = [
      ...charPresets.filter(preset => preset.name !== name),
      { ...item, id: `charpreset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name }
    ].slice(0, 100);
    setCharPresets(next);
    void saveSettings({ charPromptPresets: next });
    toast(`已保存角色预设「${name}」`);
  };
  const insertCharPreset = (preset: CharPromptPreset) => {
    updateParams({ charCaptions: [...charItems, { ...preset, id: newCharId() }] });
    toast(`已插入角色「${preset.name || '未命名角色'}」`);
  };
  const deleteCharPreset = (id: string) => {
    const hit = charPresets.find(preset => preset.id === id);
    const next = charPresets.filter(preset => preset.id !== id);
    setCharPresets(next);
    void saveSettings({ charPromptPresets: next });
    if (hit) toast(`已删除角色预设「${hit.name || '未命名角色'}」`);
  };
  const changeCanvas = (next: CanvasLayout) => {
    setCanvasLayout(next);
    void saveSettings({ canvasLayout: next });
  };
  /** 提示词窗按内容自动调宽（只改宽度不挪位置）：width 给数字就加到至少那么宽；
   *  width = null 还原上次自动加宽前的宽度（仅当用户没再手动拖过）。 */
  const fitPromptsWidth = (width: number | null) => {
    const target = findWindowByModule(canvasLayout, 'prompts');
    if (!target) return;
    if (width == null) {
      const saved = promptsFit.current;
      if (!saved || saved.winId !== target.id) return;
      promptsFit.current = null;
      if (target.w !== saved.after) return;
      changeCanvas({ ...canvasLayout, windows: canvasLayout.windows.map(win => win.id === target.id ? { ...win, w: saved.before } : win) });
      return;
    }
    if (target.w >= width) return;
    const rect = clampWorldRect({ x: target.x, y: target.y, w: width, h: target.h },
      { w: CANVAS_WORLD_LIMIT, h: CANVAS_WORLD_LIMIT }, 'prompts');
    promptsFit.current = { winId: target.id, before: target.w, after: rect.w };
    changeCanvas({ ...canvasLayout, windows: canvasLayout.windows.map(win => win.id === target.id ? { ...win, ...rect } : win) });
  };
  // 旧布局里提示词窗可能还是窄的：设置读回后首次出现提示词窗就自动加宽到双栏并排；之后尊重用户手动拖动。
  useEffect(() => {
    if (!booted || textView !== 'canvas' || promptsFitted.current) return;
    if (!findWindowByModule(canvasLayout, 'prompts')) return;
    promptsFitted.current = true;
    fitPromptsWidth(PROMPTS_FIT_W.columns);
  }, [booted, canvasLayout, textView]);
  // 文生图视图切换：固定工作台是默认，自由画布作为「画布模式」保留，偏好写进设置。
  const switchTextView = (next: 'bench' | 'canvas') => {
    if (textView === next) return;
    setTextView(next);
    void saveSettings({ textView: next });
  };

  // 左半栏的 ×：从画布里移除看图模块；模块坞里还能再点开，和标题栏关闭一致。
  const closePreview = () => {
    const target = findWindowByModule(canvasLayout, 'preview');
    if (target) changeCanvas(closeTab(canvasLayout, target.id, 'preview'));
  };

  // 出图与点历史图都把画布里的看图窗叫到最前；最小化/折叠时先展开，但不在这里挪位置。
  const revealPreview = () => {
    const target = findWindowByModule(canvasLayout, 'preview');
    if (!target) return;
    // 看图模块可能只是某组窗口里的后台标签：先切到它并置顶，再还原最小化 / 折叠。
    const base = focusModule(canvasLayout, 'preview');
    changeCanvas({
      ...base,
      windows: base.windows.map(win => win.id === target.id
        ? { ...win, min: false, fold: false, h: win.fold && win.expandedH ? win.expandedH : win.h }
        : win)
    });
  };

  // 右键打开模块：没有窗口就按当前视口新建，有就还原折叠/最小化并置顶。
  const revealModule = (module: CanvasModuleId) => {
    const canvasEl = document.querySelector('.cw-canvas') as HTMLElement | null;
    const bounds = { w: canvasEl?.clientWidth || 900, h: canvasEl?.clientHeight || 600 };
    const zoom = canvasLayout.zoom || 1;
    const origin = { x: -canvasLayout.panX / zoom, y: -canvasLayout.panY / zoom };
    let next = canvasLayout;
    if (!findWindowByModule(next, module)) next = addModule(next, module, bounds, origin);
    const target = findWindowByModule(next, module);
    if (!target) return;
    // 已有窗口时切到该模块的标签并置顶（可能藏在其他标签后面）。
    const focused = focusModule(next, module);
    changeCanvas({
      ...focused,
      windows: focused.windows.map(win => win.id === target.id
        ? { ...win, min: false, fold: false, h: win.fold && win.expandedH ? win.expandedH : win.h }
        : win)
    });
  };

  // 看图窗只在「适应图片」这类显式动作里重排（按原图比例 + 居中到当前视口）。
  // 换图 / 翻页 / 挂关联图都不再动窗口：用户把窗口摆在哪儿就留在哪儿，否则每点一张历史图
  // 都会把整窗往视口中央拽一大截。折叠中的窗口仍按新图更新展开高度，展开后刚好显示完整画面。
  const fitPreview = (width: number, height: number, apply = false) => {
    const target = findWindowByModule(canvasLayout, 'preview');
    if (!target || !width || !height) return;
    if (!apply && !target.fold) return;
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
  /** 报价只送张数与算价字段，参考图 base64 不跨 IPC：界面实时估算与生成前确认共用这一份。 */
  const requestQuote = (body: any) => {
    if (!api) throw new Error('接口未就绪');
    const { vibeImages, preciseReferences, image, action, ...quoteParams } = body || {};
    return api.genQuote({
      ...quoteParams,
      vibeImages: new Array(Array.isArray(vibeImages) ? vibeImages.length : 0).fill(1),
      preciseReferences: new Array(Array.isArray(preciseReferences) ? preciseReferences.length : 0).fill(1),
      count: Number(quoteParams.batchCount ?? quoteParams.count) || 1,
      action: action || (image ? 'img2img' : 'generate'),
      subscription: settings?.subscription
    });
  };
  const doQuote = async () => {
    if (!api) return;
    try {
      const next = await requestQuote({ ...params, action: tab === 'image' && refImage ? 'img2img' : 'generate' });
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
  // 参数连续变化时合并成一次报价：滑杆拖动不再每次都打一轮 IPC。
  useEffect(() => {
    if (!api) return;
    const timer = window.setTimeout(() => { void doQuote(); }, 180);
    return () => window.clearTimeout(timer);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [api, params, tab, refImage, settings?.subscription]);

  // 逐张进度：每张落盘就更新，先出的图立刻进画布；旧 runId 的事件直接丢掉。
  useEffect(() => {
    if (!api) return;
    return api.onGenProgress((evt: GenProgressEvent) => {
      if (!evt?.runId) return;
      if (progressRunId.current && progressRunId.current !== evt.runId) return;
      progressRunId.current = evt.runId;
      const image = evt.stage === 'image' ? evt.image : undefined;
      setGenProgress(prev => {
        const images = prev?.runId === evt.runId ? [...prev.images] : [];
        if (image && !images.some(item => item.url === image.url)) images.push(image);
        return { runId: evt.runId, done: evt.done, total: evt.total, images };
      });
    });
  }, [api]);
  // 第一张到达时把看图窗叫到最前；同一轮只做一次，免得每张图都把窗口 z 往上顶。
  useEffect(() => {
    if (!genProgress?.images?.length) { streamRevealed.current = ''; return; }
    if (streamRevealed.current === genProgress.runId) return;
    streamRevealed.current = genProgress.runId;
    revealPreview();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [genProgress?.runId, genProgress?.images.length]);

  const buildGenerationPayload = (overrides: Record<string, any> = {}) => ({
    prompt: '', negative: buildPrompt(negSegments, mode), model: params.model,
    width: params.width, height: params.height, steps: params.steps, scale: params.scale,
    sampler: params.sampler, seed: params.seed, count: 1, effort: params.effort,
    // 以下字段只在「原数据回填」后才有值；普通生图不传，请求体保持原默认值。
    noiseSchedule: params.noiseSchedule, cfgRescale: params.cfgRescale,
    sm: params.sm, smDyn: params.smDyn, ucPreset: params.ucPreset,
    qualityToggle: params.qualityToggle, metaReplay: params.metaReplay,
    image: refImage || undefined, strength: params.strength, noise: params.noise,
    fields: segments,
    batchCount: params.batchCount || 1, batchInterval: params.batchInterval || 0,
    seedMode: params.seedMode, fileNamePrefix: params.fileNamePrefix, group: params.group,
    // 参考图只把请求需要的字段送进主进程：预览 data URL 留在这边，不占 IPC 体积。
    vibeImages: (Array.isArray(params.vibeImages) ? params.vibeImages : []).map((ref: any) => ({
      id: ref.id, name: ref.name, base64: ref.base64, infoExtracted: ref.infoExtracted,
      strength: ref.strength, encodings: ref.encodings
    })),
    preciseReferences: (Array.isArray(params.preciseReferences) ? params.preciseReferences : []).map((ref: any) => ({
      id: ref.id, name: ref.name, base64: ref.base64, type: ref.type,
      strength: ref.strength, fidelity: ref.fidelity, informationExtracted: ref.informationExtracted ?? 1
    })),
    charCaptions: params.charCaptions, variety: params.variety,
    stylePrompt: params.stylePrompt,
    parentId: lineageParent?.id || undefined,
    ...overrides
  });

  // 队列异步流程里要用到「最新一次渲染」的参数与界面回调：都从 ref 取，避免闭包停在点击那一刻。
  const latestRef = useRef<any>({});
  latestRef.current = { params, settings, doQuote, revealPreview, toast };

  const syncQueueState = () => {
    setQueueJobs([...queueJobsRef.current]);
    setCurrentJob(currentJobRef.current);
    setQueueStats({ ...queueStatsRef.current });
  };

  /** 一个队列任务成功后的收尾：与原来单次生成完全同一套（结果、种子、版本线、历史摘要、看图窗、偏好落盘）。 */
  const applyGenerationResult = (res: any) => {
    const cur = latestRef.current;
    if (res?.subscription) setSettings((prev: any) => ({ ...prev, subscription: res.subscription }));
    const first = res?.record || res?.records?.[0] || null;
    setResult(first);
    if (cur.params.seedMode === 'random') {
      const usedSeed = first?.params?.seeds?.[0] ?? first?.params?.seed;
      if (usedSeed != null && Number.isFinite(Number(usedSeed))) setParams((prev: any) => ({ ...prev, seed: Number(usedSeed) }));
    }
    // 一次点击是一个版本，批量 N 张同属这条记录。
    const count = first?.images?.length || first?.files?.length || 1;
    if (res?.cancelled) toast(`已停止生成，已保留 ${count} 张`);
    else toast(`已生成 ${count} 张（第 ${Number(first?.number) || 1} 版，共 ${res?.total ?? 0} 版）`);
    // 生成完把「接续点」挪到新版本，下一次改动才会继续长在同一条线上。
    if (first?.id) {
      setLineageParent({ id: String(first.id), number: Number(first.number) || 1 });
      // 后面还排着的任务接到刚生成的这一版：排队（连点生成），整条队列保持同一条作品线，不岔开。
      const nextJobs = inheritLineage(queueJobsRef.current, String(first.id));
      if (nextJobs !== queueJobsRef.current) {
        queueJobsRef.current = nextJobs;
        setQueueJobs(nextJobs);
      }
    }
    if (res?.summary) applyRunSummary(res.summary);
    else void refreshHistoryIfStale(0);
    // 出图后把结果交回画布里的看图窗（左图），不再另弹大图；窗口自适应由图片 onLoad 接手。
    if (first?.images?.[0]?.url) cur.revealPreview();
    // 并把左图切到这张新图：新记录插到历史头部时，看图窗的稳定标识仍指向旧图，不主动投递就会停在旧图上。
    // 复用「加载参数」的同一套 focus 投递（按 at 去重、只动左图），对照模式的右图不受影响。
    if (first?.id) setPreviewFocus({ id: String(first.id), index: 0, at: Date.now() });
    void cur.doQuote();
    // 生成时把与这次出图相关的偏好一起落盘：步数即使没等到防抖计时器也不会丢。
    void saveSettings({ fileNamePrefix: cur.params.fileNamePrefix, generationGroup: cur.params.group,
      batchCount: cur.params.batchCount, batchInterval: cur.params.batchInterval, steps: cur.params.steps });
  };

  /** 调主生成接口；若被 AI 授权生图 / 抽卡短暂占用（「上一张还在生成」），等锁释放再重试，不算失败。 */
  const callGenRun = async (job: GenQueueJob): Promise<any> => {
    if (!api) throw new Error('接口未就绪');
    let waits = 0;
    while (true) {
      if (queueStoppingRef.current) return null;
      try {
        return await api.genRun(job.payload);
      } catch (err: any) {
        const message = String(err?.message || err);
        // 停止途中被中止：调用方按「已停止」处理，不当作失败。
        if (queueStoppingRef.current) return null;
        if (isBusyGenerationError(message) && waits < 120) {
          waits += 1;
          await new Promise<void>(resolve => { window.setTimeout(resolve, 500); });
          continue;
        }
        throw err;
      }
    }
  };

  /** 队列泵：一次只跑一个 gen:run；暂停在任务之间生效，停止会清空等待并取消当前任务。 */
  const pumpQueue = async () => {
    if (queueRunningRef.current) return;
    queueRunningRef.current = true;
    try {
      while (!queueStoppingRef.current) {
        if (!queueJobsRef.current.length) break;
        // 暂停：当前任务不改，后续任务等「继续」再出队；暂停中也可以直接停止 / 清空排队。
        while (queuePausedRef.current && !queueStoppingRef.current && queueJobsRef.current.length > 0) {
          await new Promise<void>(resolve => { window.setTimeout(resolve, 120); });
        }
        if (queueStoppingRef.current) break;
        const next = queueJobsRef.current[0];
        if (!next) break;
        queueJobsRef.current = queueJobsRef.current.slice(1);
        currentJobRef.current = next;
        syncQueueState();
        progressRunId.current = ''; streamRevealed.current = '';
        setGenProgress(null);
        latestRef.current.revealPreview(); // 准备阶段就把看图窗叫到最前，让「正在准备生成」卡片可见
        let ok = false;
        let fatal = false;
        try {
          const res = await callGenRun(next);
          if (res) {
            applyGenerationResult(res);
            ok = true;
          } else if (queueStoppingRef.current) {
            // 停止时主进程没有产出任何图（请求被中止）：给一个明确的收尾提示。
            toast('已停止生成');
          }
        } catch (err: any) {
          const message = String(err?.message || err);
          if (queueStoppingRef.current || isStoppedMessage(message)) {
            toast('已停止生成');
          } else {
            fatal = isFatalGenerationError(message);
            const cleared = fatal ? queueJobsRef.current.length : 0;
            toast(fatal && cleared > 0
              ? `生成失败：${message}。已清空剩余 ${cleared} 个排队任务`
              : `生成失败：${message}`);
          }
        } finally {
          currentJobRef.current = null;
          setGenProgress(null); progressRunId.current = ''; streamRevealed.current = '';
          if (ok) queueStatsRef.current = { ...queueStatsRef.current, done: queueStatsRef.current.done + 1 };
          else if (!queueStoppingRef.current) queueStatsRef.current = { ...queueStatsRef.current, failed: queueStatsRef.current.failed + 1 };
          syncQueueState();
        }
        if (fatal) {
          // 鉴权 / Key / 空提示词这类确定性错误：后续任务同样会失败，清空排队并结束本轮队列。
          if (queueJobsRef.current.length > 0) {
            queueJobsRef.current = [];
            syncQueueState();
          }
          break;
        }
      }
    } finally {
      queueRunningRef.current = false;
      currentJobRef.current = null;
      queueStoppingRef.current = false;
      if (queuePausedRef.current) {
        queuePausedRef.current = false;
        setQueuePaused(false);
        void api?.genPause(false);
      }
      if (queueJobsRef.current.length === 0) queueStatsRef.current = { done: 0, failed: 0 };
      syncQueueState();
      // 停止的一瞬间如果又点了生成，重新拉起循环，避免任务停在等待列表里没人跑。
      if (queueJobsRef.current.length > 0) queueMicrotask(() => { void pumpQueue(); });
    }
  };

  const enqueueJob = (job: GenQueueJob) => {
    queueJobsRef.current = [...queueJobsRef.current, job];
    syncQueueState();
    toast(queueRunningRef.current ? `已加入排队（等待 ${queueJobsRef.current.length} 个）` : '生成中…');
    void pumpQueue();
  };

  /** 点击「生成 / 加入排队」：按真实请求参数先算一次价，多张 / 参考附加 / 超 1MP / 较大额先弹确认。 */
  const generate = async () => {
    if (!api) return;
    const text = cleanField(prompt);
    if (!text) return toast('提示词还是空的，先在分段里填内容');
    if (!settings?.hasKey) return toast('请先填写并保存 NovelAI API Key');
    if (chargeBusyRef.current) return;
    const payload = buildGenerationPayload({ prompt: text });
    const modelKey = String(payload.model || '');
    const modelLabel = options.models.find((item: any) => item.key === modelKey)?.label || modelKey;
    const job = makeGenQueueJob(payload, { modelLabel });
    chargeBusyRef.current = true;
    try {
      // 用真正要发出去的 payload 现算一次：不拿界面可能滞后的报价替实际扣费背锅。
      const fresh = await requestQuote(payload).catch(() => null);
      if (fresh) setQuote(fresh);
      if (fresh && needsChargeConfirm(payload, fresh)) {
        setChargeConfirm({ job, payload, quote: fresh });
        return;
      }
      enqueueJob(job);
    } finally { chargeBusyRef.current = false; }
  };

  /** 暂停 / 继续：当前这一张（或多张批量的当前张）不打断，后续等「继续」再出队。 */
  const toggleQueuePause = async () => {
    if (!queueRunningRef.current) return;
    const next = !queuePausedRef.current;
    queuePausedRef.current = next;
    setQueuePaused(next);
    try { await api?.genPause(next); } catch { /* 主进程已结束/未在跑：渲染层暂停仍然生效 */ }
  };

  /** 清空排队：只移除等待中的任务，正在跑的那张继续。 */
  const clearQueueWaiting = () => {
    if (!queueJobsRef.current.length) return;
    queueJobsRef.current = [];
    syncQueueState();
    toast(currentJobRef.current ? '已清空排队，当前这张继续' : '已清空排队');
  };

  /** 移出等待中的某一个任务。 */
  const removeQueueJob = (id: string) => {
    const before = queueJobsRef.current.length;
    queueJobsRef.current = queueJobsRef.current.filter(job => job.id !== id);
    if (queueJobsRef.current.length === before) return;
    syncQueueState();
    toast('已移出排队');
  };

  /** 停止：清空等待并取消当前任务；已经落盘的张由主进程保留成一条记录（带 cancelled 标记）。 */
  const stopQueue = async () => {
    if (!queueRunningRef.current && !queueJobsRef.current.length) return;
    queueStoppingRef.current = true;
    queuePausedRef.current = false;
    setQueuePaused(false);
    if (queueJobsRef.current.length) {
      queueJobsRef.current = [];
      syncQueueState();
    }
    if (currentJobRef.current) toast('正在停止生成…');
    try { await api?.genCancel(); } catch { /* 主进程已结束就无需再取消 */ }
  };

  // 抽卡候选逐张走主生成接口：参数来自模块内的独立设置，提示词是固定正文 + 这版画师串。
  // artist / source 只为落盘分段：记录里的 fields 必须和真正发出的提示词对齐（同一份 withArtistSpan），
  // 不然回填差异会把抽卡后的图判成「全部不变」，加载参数也会拿回抽卡前那串。
  const runArtistDrawGeneration = async (args: { prompt: string; artist: string; source: string; seed: number; params: any }) => {
    if (!api) throw new Error('接口未就绪');
    progressRunId.current = '';
    const res = await api.genRun(buildGenerationPayload({
      prompt: args.prompt, seed: args.seed, seedMode: 'fixed', count: 1,
      fields: withArtistSpan(segments, args.source, args.artist),
      batchCount: 1, batchInterval: 0,
      model: args.params.model, width: args.params.width, height: args.params.height,
      steps: args.params.steps, scale: args.params.scale, sampler: args.params.sampler
    }));
    setGenProgress(null); progressRunId.current = '';
    const record = res?.record || res?.records?.[0] || null;
    if (!record) throw new Error((res as any)?.message || '没有返回生成结果');
    if (res?.summary) applyRunSummary(res.summary);
    else void refreshHistoryIfStale(0);
    return record;
  };

  const applyArtistDraw = (text: string, source: string) => {
    if (!cleanField(text)) return;
    // 定位规则只有 withArtistSpan 一份：右键「应用」与抽卡落盘分段走同一条。
    setSegments(prev => withArtistSpan(prev, source, text));
    toast('已放回原画师串位置');
  };

  // 删除类操作都先乐观更新界面（记录立刻从列表消失、预览/接续点同步让位），失败由 store 回滚并在此恢复本地状态。
  const deleteRecord = async (id: any) => {
    if (!api) return;
    const key = String(id);
    const prevResult = result;
    const prevParent = lineageParent;
    const clearedResult = result?.id === id;
    const clearedParent = lineageParent?.id === key;
    if (clearedResult) setResult(null);
    // 接续点被删掉了就回到新开一条线，避免下一次生成挂到不存在的父版上。
    if (clearedParent) setLineageParent(null);
    try {
      await deleteHistoryRecord(key);
      toast('记录及其生成图片已永久删除');
    } catch (e: any) {
      if (clearedResult) setResult(prevResult);
      if (clearedParent) setLineageParent(prevParent);
      toast(`删除失败：${e?.message || e}`);
    }
  };

  const trashRecord = async (id: any) => {
    if (!api) return;
    const key = String(id);
    const prevResult = result;
    const prevParent = lineageParent;
    const clearedResult = result?.id === id;
    const clearedParent = lineageParent?.id === key;
    if (clearedResult) setResult(null);
    if (clearedParent) setLineageParent(null);
    try {
      await setHistoryTrashed([key], true);
      toast('已移入回收站，可在历史栏恢复');
    } catch (e: any) {
      if (clearedResult) setResult(prevResult);
      if (clearedParent) setLineageParent(prevParent);
      toast(`移入回收站失败：${e?.message || e}`);
    }
  };
  /** 删除记录里的一张图：多图时只摘这一张（文件移入回收站目录），只剩一张时等价于「移入回收站」。 */
  const deleteImage = async (record: any, index: number) => {
    if (!api) return;
    const file = record?.images?.[index]?.file || '';
    const total = Array.isArray(record?.images) ? record.images.length : 0;
    if (!file || total <= 1) return;
    if (!await confirmAction({
      title: '删除这张图片',
      message: `删除第 ${index + 1} / ${total} 张？这条记录保留其余 ${total - 1} 张，这张的文件移入回收站目录。`,
      confirmText: '删除图片',
      danger: true
    })) return;
    const wasViewing = Boolean(result && String(result.id) === String(record.id));
    const prevResult = result;
    try {
      await removeHistoryImages([{ id: String(record.id), file }]);
      const updated = getHistoryRecords().find((rec: any) => String(rec.id) === String(record.id)) || null;
      // 预览窗正看着这条记录：跟着换成删完剩下的图片；整条被清空就一并关掉预览。
      if (wasViewing && prevResult) {
        if (!updated || updated.trashed) setResult(null);
        else {
          // 先用本地全文摘掉同一张图让预览立刻更新，再按需重取最新全文对齐种子/文件。
          setResult({
            ...prevResult,
            files: (prevResult.files || []).filter((rel: string) => rel !== file),
            images: (prevResult.images || []).filter((img: any) => img.file !== file)
          });
          void loadGenRecord(record.id).then(full => {
            if (full) setResult((cur: any) => (cur && String(cur.id) === String(record.id) ? full : cur));
          });
        }
      }
      // 看图窗两栏按图标识记位，删掉的图标识失效会自行让该栏回退到首图，无需在这里改游标。
      if ((!updated || updated.trashed) && lineageParent?.id === String(record.id)) setLineageParent(null);
      toast(`已删除第 ${index + 1} 张图片，其余 ${total - 1} 张保留`);
    } catch (e: any) { toast(`删除图片失败：${e?.message || e}`); }
  };
  const restoreRecord = async (id: any) => {
    if (!api) return;
    try {
      await setHistoryTrashed([String(id)], false);
      toast('已从回收站恢复');
    } catch (e: any) { toast(`恢复失败：${e?.message || e}`); }
  };
  /** 回收站批量恢复：与单条恢复同一份 `trashed` 标记，整批一次写盘。 */
  const restoreRecords = async (ids: any[]) => {
    if (!api || !ids.length) return;
    try {
      await setHistoryTrashed(ids, false);
      toast(`已恢复 ${ids.length} 条记录`);
    } catch (e: any) { toast(`恢复失败：${e?.message || e}`); }
  };
  /** 回收站批量永久删除：主进程一次写盘并删文件，界面乐观移除。 */
  const deleteRecords = async (ids: any[]) => {
    if (!api || !ids.length) return;
    const set = new Set(ids.map(id => String(id)));
    const prevResult = result;
    const prevParent = lineageParent;
    const clearedResult = Boolean(result?.id && set.has(String(result.id)));
    const clearedParent = Boolean(lineageParent?.id && set.has(String(lineageParent.id)));
    if (clearedResult) setResult(null);
    if (clearedParent) setLineageParent(null);
    try {
      const removed = await deleteHistoryRecords(ids);
      toast(`已永久删除 ${Number(removed) || 0} 条记录及其图片`);
    } catch (e: any) {
      if (clearedResult) setResult(prevResult);
      if (clearedParent) setLineageParent(prevParent);
      toast(`删除失败：${e?.message || e}`);
    }
  };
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
    const ids = history.filter((rec: any) => rec.group === from).map((rec: any) => String(rec.id));
    if (ids.length) void setHistoryGroup(ids, clean).catch((e: any) => toast(`重命名分组失败：${e?.message || e}`));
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
    const ids = history.filter((rec: any) => rec.group === name).map((rec: any) => String(rec.id));
    if (ids.length) void setHistoryGroup(ids, '').catch((e: any) => toast(`删除分组失败：${e?.message || e}`));
  };
  const moveRecord = (id: string, group: string) => {
    void setHistoryGroup([id], group).catch((e: any) => toast(`移动分组失败：${e?.message || e}`));
  };
  const toggleFavorite = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next); void api?.genSave({ favorites: next });
  };
  /** 只回填提示词：正面分段（含锁定规则）、负面词、角色提示词快照；不碰种子和其它参数。 */
  const backfillPromptsOnly = (rec: any) => {
    // 新记录存分段数组；旧记录存 {artist,quality,scene}，normalizeSegments 会转成分段。
    const restored = normalizeSegments(rec.fields);
    // 只存了整条 prompt 的老记录：把它落到最后一段，其余段保持回填来的结构。
    const incoming = restored.some(item => cleanField(item.text)) || !rec.prompt
      ? restored
      : restored.map((item, index) =>
        index === restored.length - 1 ? { ...item, text: String(rec.prompt) } : item);
    // 锁定的分段不动：回填只覆盖没锁的槽位。
    const lockedCount = segments.filter(item => item.locked).length;
    setSegments(prev => backfillSegments(prev, incoming));
    // 负面词：新记录的每段 negative 已由 backfillSegments 带回正面分段，不再用整串覆盖，
    // 否则会把刚按段回填好的负向词压成一段。只有老记录（分段里没有负向信息）才回退到整串：
    // 与正面同一套还原口径——新记录一定的 negative（包括空串）还原成单条负面分段，
    // 当前多出来的未锁定负面段收掉，避免残留的旧词仍被发出去。
    const hasPerSegmentNegative = Array.isArray(rec.fields)
      && rec.fields.some((item: any) => item && cleanField(item.negative));
    if (typeof rec.negative === 'string' && !hasPerSegmentNegative) {
      setNegSegments(prev => {
        const list = prev.length ? prev : normalizeNegativeSegments(null);
        const slot = list.find(item => !item.locked);
        if (!slot) return list;
        return backfillSegments(list, [{
          id: slot.id, name: slot.name || '负面提示词', group: slot.group || '',
          text: rec.negative, enabled: true
        }]);
      });
    }
    // 角色提示词是生成输入的一部分，跟随「只加载提示词」一起回来。
    if (Array.isArray(rec.charCaptions)) setParams((prev: any) => ({ ...prev, charCaptions: rec.charCaptions }));
    return lockedCount;
  };

  /** 这张图真正用到的种子：新记录按图存 seeds 数组，老记录只有一个 seed。 */
  const seedOf = (rec: any, imageIndex = 0): number | null => {
    const p = rec?.params || {};
    const seed = Array.isArray(p.seeds) ? p.seeds[imageIndex] : p.seed;
    return seed != null && Number.isFinite(Number(seed)) ? Number(seed) : null;
  };

  const backfill = (rec: any, imageIndex = 0) => {
    const lockedCount = backfillPromptsOnly(rec);
    const p = rec.params || {};
    const seed = seedOf(rec, imageIndex);
    const width = numericBackfill(p.width, NaN) > 0 ? numericBackfill(p.width, NaN) : 0;
    const height = numericBackfill(p.height, NaN) > 0 ? numericBackfill(p.height, NaN) : 0;
    setParams((prev: any) => {
      const w = width || prev.width, h = height || prev.height;
      return {
        ...prev, model: rec.model || prev.model,
        // 角色提示词是生成输入的一部分：记录自带快照就读回，老记录没有就保持当前值不动。
        ...(Array.isArray(rec.charCaptions) ? { charCaptions: rec.charCaptions } : {}),
        width: w, height: h,
        // 分辨率下拉与比例下拉必须跟着像素走，否则界面显示「1MP」实际却是别的尺寸。
        ...sizeKeysFromPixels(w, h),
        steps: numericBackfill(p.steps, prev.steps),
        scale: numericBackfill(p.scale, prev.scale), sampler: p.sampler || prev.sampler,
        seed: seed != null && Number.isFinite(Number(seed)) ? Number(seed) : prev.seed, seedMode: 'fixed',
        strength: numericBackfill(p.strength, prev.strength), noise: numericBackfill(p.noise, prev.noise),
        effort: rec.effort === 'medium' ? 'medium' : 'high', group: rec.group || '',
        // 回填原数据时记录的高级字段：无值也显式覆盖，避免上一条回填的标记残留到这一版。
        variety: p.variety === true, ucPreset: p.ucPreset, qualityToggle: p.qualityToggle,
        noiseSchedule: p.noiseSchedule, cfgRescale: p.cfgRescale,
        sm: p.sm, smDyn: p.smDyn, metaReplay: p.metaReplay
      };
    });
    toast(`已回填第 ${imageIndex + 1} 张图片的提示词、尺寸与种子${lockedCount ? `；${lockedCount} 段已锁定，内容保持不变` : ''}`);
  };

  // 加载某一版参数（含这张图的种子），并把下一次生成接到它后面。
  // 只有一个入口：历史卡右键 / 版本线按钮都走这里，不再区分「对照回填」与「继续」。
  const continueFrom = async (rec: any, imageIndex = 0) => {
    // 列表里是摘要（不含 fields / negative / charCaptions 整段快照）：回填前按需拉取全文。
    const full = rec?.summarized ? await loadGenRecord(rec.id) : rec;
    if (!full) { toast('读取这版参数失败：记录可能已被删除'); return; }
    backfill(full, imageIndex);
    const number = Number(full?.number) || 1;
    setLineageParent({ id: String(full.id), number });
    // 参数和种子都来自这一张图，看图窗的「当前」也跟着换成它：不然左边写着「当前」的
    // 还是最近生成的那张，回填完看不出自己刚加载的是哪一版。
    setPreviewFocus({ id: String(full.id), index: imageIndex, at: Date.now() });
    toast(`已加载第 ${number} 版参数；生成后会接在这条线上`);
  };

  /** 右键「只加载种子」：只把这张图实际用到的种子写回并锁成固定，提示词与其它参数不动。 */
  const loadSeedOnly = (rec: any, imageIndex = 0) => {
    const seed = seedOf(rec, imageIndex);
    if (seed == null) { toast('这张图没有可用的种子'); return; }
    setParams((prev: any) => ({ ...prev, seed, seedMode: 'fixed' }));
    toast(`已只加载种子：${seed}`);
  };

  /** 右键「只加载提示词」：只回填分段提示词/负面词/角色提示词，种子、尺寸与接续线保持原样。 */
  const loadPromptOnly = async (rec: any, _imageIndex = 0) => {
    const full = rec?.summarized ? await loadGenRecord(rec.id) : rec;
    if (!full) { toast('读取这版提示词失败：记录可能已被删除'); return; }
    const lockedCount = backfillPromptsOnly(full);
    toast(`已只加载提示词${lockedCount ? `；${lockedCount} 段已锁定，内容保持不变` : ''}`);
  };

  // 差异条里点单个词条：只把这一条追加进目标段，不动别的段、也不覆盖已有内容。
  // 全量回填仍然是图片右键的「加载参数」（continueFrom）；两件事不在同一个落点上。
  const addDiffTag = (raw: string, target: { segment?: string; negative?: boolean }) => {
    const tag = cleanField(raw);
    if (!tag) return;
    const key = tagKey(parseTagWeight(tag).text);
    const source = target.negative
      ? (negSegments.length ? negSegments : normalizeNegativeSegments(null))
      : (segments.length ? segments : EMPTY_SEGMENTS());
    // 段名命中同名的启用段就用它；整串「提示词 / 负面词」行没有段名，落到最后一个可写段。
    const named = target.segment
      ? source.findIndex(item => item.name === target.segment && item.enabled !== false && !item.locked)
      : -1;
    const usable = source.map((item, index) => (item.enabled === false || item.locked ? -1 : index)).filter(index => index >= 0);
    const at = named >= 0 ? named : (usable.length ? usable[usable.length - 1] : Math.max(0, source.length - 1));
    const chosen = source[at];
    if (!chosen) return;
    const has = (item: PromptSegment) => groupPromptTags(item.text || '').some(group => group.key === key);
    // 整串行没有落点段：已经写在别的段里就不重复加，避免把同一个词发两遍。
    const exists = named >= 0 ? has(chosen) : usable.some(index => has(source[index]));
    if (exists) {
      toast(named >= 0 ? `「${chosen.name}」里已经有「${parseTagWeight(tag).text}」` : `提示词里已经有「${parseTagWeight(tag).text}」`);
      return;
    }
    const next = source.map((item, index) => index === at ? { ...item, text: appendTags(item.text, [tag]) } : item);
    if (target.negative) setNegSegments(next); else setSegments(next);
    toast(`已把「${parseTagWeight(tag).text}」加入「${chosen.name}」`);
  };

  const useRefImage = async (input: string) => {
    if (!api || !input) return;
    const base64 = await api.imageBase64(input).catch(() => null);
    if (!base64) { toast('读不出这张图片'); return; }
    setRefImage(base64);
    setRefMeta({ name: input.split(/[\\/]/).pop() || '参考图', width: 0, height: 0 });
    // 参考图只有在图生图模式下才会参与生成：设图时同步切模式，并明确告诉用户。
    setTab('image');
    toast('已设置参考图，已切换到图生图');
  };
  /** 历史卡右键「设为氛围迁移参考 / 设为精准参考」：读原图 base64 后追加进对应参考模块。
   *  与左侧参考模块的「添加图片 / 从历史选」共用同一份 createReference，参数取默认值。 */
  const useRefAsKind = async (kind: ReferenceKind, input: string) => {
    if (!api || !input) return;
    const base64 = await api.imageBase64(input).catch(() => null);
    if (!base64) { toast('读不出这张图片'); return; }
    const name = kind === 'vibe' ? '氛围迁移' : '精准参考';
    const count = kind === 'vibe' ? (params.vibeImages?.length || 0) : (params.preciseReferences?.length || 0);
    if (count >= MAX_REFERENCE_IMAGES) { toast(`最多 ${MAX_REFERENCE_IMAGES} 张${name}参考图`); return; }
    const size = await probeReferenceSize(base64);
    const fileLabel = input.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '');
    const ref = createReference(kind, base64, fileLabel || undefined, size);
    setParams((prev: any) => kind === 'vibe'
      ? { ...prev, vibeImages: [...(prev.vibeImages || []), ref] }
      : { ...prev, preciseReferences: [...(prev.preciseReferences || []), ref] });
    toast(`已设为${name}参考（${count + 1}/${MAX_REFERENCE_IMAGES}）：${fileLabel || name}`);
  };
  const pickRef = async () => {
    if (!api) return;
    const files = await api.pickImages(false);
    if (files?.[0]) void useRefImage(files[0]);
  };
  const clearRef = () => { setRefImage(''); setRefMeta(null); toast('已移除参考图'); };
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
    if (!droppedImage?.path || droppedImage.at === appliedDrop.current) return;
    appliedDrop.current = droppedImage.at;
    void readMeta(droppedImage.path);
    // 路径已交给 readMeta，父级那份投递可以撤掉了；同一张图不会再被消费第二次。
    onDropDone?.();
  }, [droppedImage?.at]);
  /** 原数据回填唯一实现：拖入图片、历史页/原数据页的「应用到生图」都走这里。
   *  完整提示词作为单一分段原样写入（不归一化标点、不拆行），并同步全部可回填参数；
   *  原图没有参考图本体，清空当前氛围迁移/精准参考/图生图底图，避免旧参考污染还原结果。 */
  function applyImageMeta(report: ImageMetaReport, seed: string | number) {
    const text = String(report?.prompt || '');
    if (!text.trim()) { toast('这张图片没有可回填的提示词'); return false; }
    const patch = metaParamPatch(report);
    setSegments([{ id: `seg-meta-${seed}`, name: '原图提示词', text, group: '' }]);
    setNegSegments([{ id: `neg-meta-${seed}`, name: '原图负面词', text: String(report.negative || ''), group: '' }]);
    setParams((prev: any) => ({ ...prev, ...patch, vibeImages: [], preciseReferences: [] }));
    setRefImage('');
    setRefMeta(null);
    return true;
  }
  const applyMeta = () => {
    if (!metaRead) return;
    if (!applyImageMeta(metaRead, 'panel')) return;
    setMetaRead(null); toast('原图数据已回填：提示词、尺寸、模型与采样参数已还原');
  };
  const confirmTags = (texts: string[]) => {
    const id = picker.segmentId;
    if (!id || !texts.length) return;
    const apply = (setter: (updater: (prev: PromptSegment[]) => PromptSegment[]) => void) =>
      setter(prev => prev.map(item => item.id === id ? { ...item, text: appendTags(item.text, texts) } : item));
    apply(picker.negative ? setNegSegments : setSegments);
    toast(`已带入 ${texts.length} 个词条`);
  };

  // 整段存词库：来源是触发时点的那一段（正面或负面），弹层里只负责挑目标分组和显示名。
  const saveSource = saveSeg ? (saveSeg.negative ? negSegments : segments).find(item => item.id === saveSeg.id) || null : null;
  // 目标分组只有一种选法：可写分组清单（GroupSelect）。目录只做路径前缀，
  // 不再拆「目标目录 + 目标文件夹」两段下拉——那两段既不是真正的多级路径，也选不到没有下级的分组。
  const saveTargets = groupTargets(groups, sections);
  // 不预选目标分组：合并后分组已精简，由用户明确选择存到「词条 / 画师 / 组件」，避免误存。
  const saveGroupField = {
    name: 'group', label: '目标分组', type: 'group' as const, required: true,
    placeholder: '搜索或选择分组…'
  };
  const addEntriesToLibrary = async (group: string, entries: Array<{ text: string; weight: number }>, name: string) => {
    if (!group) return;
    const incoming = entries.filter(entry => entry.text).map(entry => ({ group, text: entry.text, weight: entry.weight, display_name: name }));
    const { added, conflicts } = await lib.commitTagEntries(incoming);
    // 提示里用完整路径（目录 / 分组 / 子分组），三级目录也看得出去的是哪一层。
    const where = groupFullPath(groups, sections, group);
    if (conflicts.length) return;
    if (added) toast(`已存入「${where}」${added} 条`);
    else toast(`「${where}」已有同名内容，没有重复添加`);
  };
  const saveSegmentToLibrary = async (values: Record<string, string>) => {
    const group = String(values.group || '');
    if (!saveSource || !group || !groups[group]) return;
    const text = cleanField(saveSource.text || '');
    if (!text) { toast('这一段还是空的，没有可保存的词条'); return; }
    const name = String(values.name || '').trim();
    // 存入方式显式可选；默认仍按分组自动判断——画师分组会补 artist: 前缀，所以拆条；其他分组整段一条，便于一次带回整串。
    const way = String(values.way || 'auto');
    const byTag = way === 'auto' ? isArtistGroup(groups, group) : way === 'split';
    const entries = byTag
      ? splitPromptTags(text)
      : [{ text: text.replace(/\s*\n+\s*/g, ', '), weight: 1 }];
    if (!entries.length) { toast('这一段里没有可入库的词条'); return; }
    await addEntriesToLibrary(group, entries, name);
    setSaveSeg(null);
  };
  const openSaveSegment = (id: string, negative = false) => {
    if (!saveTargets.length) { toast('词库里还没有可写入的分组，先在词库页建一个'); return; }
    setSaveSeg({ id, negative });
  };

  // 提示词框右键选中文字：不改原提示词；弹层里再决定存成单条还是整串（正面 + 负面 + 画师串）。
  const openSaveSelection = useCallback((text: string, field: 'text' | 'negative') => {
    const clean = String(text || '').trim();
    if (!clean) { toast('选中的内容是空的'); return; }
    if (!groupTargets(groups, lib.sections).length) { toast('词库里还没有可写入的分组，先在词库页建一个'); return; }
    setSaveSelection({ text: clean, field });
  }, [groups, lib.sections, toast]);
  useEffect(() => {
    registerSelectionLibrary(openSaveSelection);
    return () => registerSelectionLibrary(null);
  }, [openSaveSelection]);

  const openArtistDraw = (text: string) => {
    const clean = cleanField(text);
    if (!clean) { toast('选中的内容里没有画师串'); return; }
    setArtistDrawSeed({ text: clean, at: Date.now() });
    revealModule('artistDraw');
    toast('已打开画师串抽卡');
  };
  useEffect(() => {
    registerSelectionArtistDraw(openArtistDraw);
    return () => registerSelectionArtistDraw(null);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [canvasLayout]);

  const saveSelectionToLibrary = async (values: Record<string, string>) => {
    const group = String(values.group || '');
    if (!saveSelection || !group || !groups[group]) return;
    const name = String(values.name || '').trim();
    const where = groupFullPath(groups, sections, group);

    // 整串：一条卡 = 正面 + 负面。画师串的绑定只由「归档」与变体面板负责，这里不再写 variants，
    // 免得出现第二条建关联的路径。
    if (values.type === 'card') {
      const positive = cleanField(String(values.positive ?? saveSelection.text));
      if (!positive) { toast('正面提示词是空的，存不了整串'); return; }
      const negative = cleanField(String(values.negative || ''));
      const { added, conflicts } = await lib.commitTagEntries([{
        group, text: positive, weight: 1, ...(negative ? { negative } : {}),
        display_name: name, labels: ['整串']
      }]);
      setSaveSelection(null);
      if (!conflicts.length) toast(added ? `已存为整串到「${where}」` : `「${where}」已有同内容的整串`);
      return;
    }

    // 单条模式按原样保留选中文字（含 1.3::tag:: 权重写法）；拆分模式走正常入库拆分并保留权重。
    const entries = values.type === 'split'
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
  // 备份导出：按勾选顺序逐个编号，只读原图；副本由主进程去掉内嵌元数据。
  const exportBackup = async (items: Array<{ id: string; file: string }>, mode: 'zip' | 'folder') => {
    if (!api) return;
    try {
      const done = await api.genBackupExport(items, mode);
      if (done) toast(mode === 'zip' ? `已导出备份 ZIP（${items.length} 张）` : `已导出 ${items.length} 张到文件夹`);
    } catch (e: any) { toast(`导出失败：${e?.message || e}`); }
  };
  const copyImage = async (file: string) => {
    if (!api) return;
    try { toast(await api.genCopyImage(file) ? '图片已复制到剪贴板' : '复制失败：图片不存在'); }
    catch (e: any) { toast(`复制失败：${e?.message || e}`); }
  };
  // 转换图片索引由主进程一次性补录（不再拿摘要整表回写，避免覆盖全文）；补录后重读一次摘要。
  const convertIndex = async () => {
    if (!api) return;
    try {
      const res = await api.genConvertCommit();
      const added = Number(res?.added) || 0;
      if (!added) return toast('没有找到新的转换图片');
      await refreshHistory(true);
      toast(`已恢复 ${added} 张转换图片索引`);
    } catch (e: any) { toast(`恢复失败：${e?.message || e}`); }
  };
  // 所有点图入口都投递到看图窗并把它叫到最前：非对照切左图、对照切右图，由看图窗按模式决定。
  const showRecord = (rec: any, index = 0) => {
    setPreviewPick({ id: String(rec.id), index, at: Date.now() });
    revealModule('preview');
  };

  // 每个画布窗口复用同一套业务组件，避免另写一套表单。
  // 分辨率 / 种子 / 模型与档位 / 账户与连接都搬到了工具条下拉，不再作为画布窗口出现。
  const PARAM_MODULES = new Set<CanvasModuleId>(['style', 'prompts',
    'vibe', 'precise', 'batch', 'img2img']);
  /** 画布窗口与工具条下拉共用同一份表单：按模块只渲染该模块的控件，不维护两套实现。 */
  const paramModule = (id: GenCanvasModule) => (
    <>
    {id === 'prompts' && <ComicPromptPreset onInsert={next => setSegments(old => uniqueSegmentIds([
      ...old.filter(segment => segment.text.trim() || segment.negative?.trim()), ...next
    ]))}/>}
    <GenParams options={options} value={params} onChange={updateParams}
      segments={segments} presets={presets}
      onSegmentChange={textOps.change} onSegmentAdd={textOps.add}
      onSegmentRemove={textOps.remove} onSegmentMerge={textOps.merge}
      onSegmentMove={textOps.move} onSegmentSplit={textOps.split}
      onSegmentPick={segmentId => setPicker({ open: true, segmentId })} onSegmentClear={textOps.clear}
      negativeSegments={negSegments}
      onNegativeChange={negOps.change} onNegativeAdd={negOps.add}
      onNegativeRemove={negOps.remove} onNegativeMerge={negOps.merge}
      onNegativeMove={negOps.move} onNegativeSplit={negOps.split}
      onNegativePick={segmentId => setPicker({ open: true, segmentId, negative: true })}
      onNegativeClear={negOps.clear}
      onSavePreset={savePreset} onApplyPreset={applyPreset} onDeletePreset={deletePreset}
      segmentNamePicker={segmentNamePicker}
      dictSuggest={settings?.dictSuggest !== false}
      onToggleDictSuggest={next => { void saveSettings({ dictSuggest: next }); }}
      settings={settings} onTest={testKey} busy={busy}
      onOpenAccounts={() => { setQuickOpen(null); setAccountOpen(true); }} onAccountChange={accountId => { void switchAccount(accountId); }}
      lastSeed={history[0]?.params?.seed ?? null}
      refImage={refImage} onPickRef={() => { void pickRef(); }} onPickHistory={() => setHistoryOpen(true)} onClearRef={clearRef} onRefFiles={refFiles}
      tab={tab} onQuote={() => { void doQuote(); }} onDownloadTags={() => { void downloadTags(); }} quote={quote}
      onSaveStylePresets={list => { void saveSettings({ stylePresets: list }); }}
      onCopyPrompt={copyPrompt}
      onCopyNegative={copyNegative}
      onToast={toast}
      onZhOpenChange={open => fitPromptsWidth(open ? PROMPTS_FIT_W.zh : null)}
      onlyModule={id} />
    </>
  );
  const renderCanvasModule = (id: CanvasModuleId) => {
    if (PARAM_MODULES.has(id)) return paramModule(id as GenCanvasModule);
    if (id === 'preview') {
      return (
        <ImagePreview result={pendingRecord || result} history={previewHistory} favorites={favorites}
          onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }}
          onUseAsVibeRef={file => { void useRefAsKind('vibe', file); }}
          onUseAsPreciseRef={file => { void useRefAsKind('precise', file); }}
          prompt={prompt} onNaturalSize={fitPreview}
          pick={previewPick} focus={previewFocus}
          onLoadParams={continueFrom} onLoadSeed={loadSeedOnly} onLoadPrompt={loadPromptOnly}
          onClosePreview={closePreview}
          onAddTag={addDiffTag}
          genStage={genStage}
          lockedCount={segments.filter(item => item.locked).length}
          lockedNames={segments.filter(item => item.locked).map(item => item.name)} />
      );
    }
    if (id === 'artistDraw') {
      return (
        <ArtistDraw key={artistDrawSeed?.at || 'idle'}
          initialText={artistDrawSeed?.text || ''} basePrompt={prompt}
          params={params} options={options} favorites={favorites}
          onGenerate={runArtistDrawGeneration} onApply={applyArtistDraw}
          onToggleFavorite={toggleFavorite} onToast={toast} />
      );
    }
    if (id === 'history') {
      return <GenResult result={result} history={visibleHistory} loading={!historyState.loaded} genGroups={genGroups} favorites={favorites}
        onDelete={deleteRecord} onTrash={trashRecord} trash={trashHistory} onRestore={restoreRecord}
        onRestoreMany={ids => { void restoreRecords(ids); }} onDeleteMany={ids => { void deleteRecords(ids); }}
        onOpenFolder={() => { void api?.genOpenFolder(); }}
        onShowInFolder={file => { void api?.genShowInFolder(file); }}
        onLoadParams={continueFrom} onLoadSeed={loadSeedOnly} onLoadPrompt={loadPromptOnly}
        lineageParentId={lineageParent?.id || ''}
        onArchive={(rec, image) => setArchiveTarget({ record: rec, image })}
        onMove={moveRecord} onCreateGroup={createGroup} onRenameGroup={renameGroup} onDeleteGroup={deleteGroup}
        onUseAsReference={file => { void useRefImage(file); }} onToggleFavorite={toggleFavorite}
        onUseAsVibeRef={file => { void useRefAsKind('vibe', file); }}
        onUseAsPreciseRef={file => { void useRefAsKind('precise', file); }}
        onExportZip={ids => { void exportZip(ids); }} onExportBackup={(items, mode) => { void exportBackup(items, mode); }} onConvertIndex={() => { void convertIndex(); }}
        onShowRecord={showRecord} onCopyImage={file => { void copyImage(file); }}
        onDeleteImage={(rec, index) => { void deleteImage(rec, index); }} />;
    }
    return null;
  };

  /** 图生图固定工作台：三栏定死，不进画布。左栏把参考图放大并明确标出「已挂载」，
   *  中栏提示词、右栏看图窗都复用同一套表单与状态。后续可把这三块拆成画布模块。 */
  const renderImg2imgBench = () => (
    <div className="gen-stage">
      <div className="img2img-bench">
      <section className="bench-ref">
        <header className="bench-head">
          <b>参考图</b>
          <span className={`bench-ref-state${refImage ? ' is-on' : ''}`}>
            <span className="bench-ref-dot" aria-hidden="true" />
            {refImage ? '已挂载' : '未挂载'}
          </span>
        </header>
        <div className={`bench-ref-stage${refImage ? ' has-image' : ''}`}
          onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('is-drag'); }}
          onDragLeave={e => e.currentTarget.classList.remove('is-drag')}
          onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('is-drag'); refFiles([...e.dataTransfer.files]); }}>
          {refImage ? (
            <>
              <img className="bench-ref-image" src={`data:image/png;base64,${refImage}`} alt="当前参考图"
                onLoad={e => {
                  const el = e.currentTarget;
                  if (!el.naturalWidth || !el.naturalHeight) return;
                  setRefMeta(prev => prev ? { ...prev, width: el.naturalWidth, height: el.naturalHeight }
                    : { name: '参考图', width: el.naturalWidth, height: el.naturalHeight });
                }} />
              <span className="bench-ref-corner">当前底图</span>
            </>
          ) : (
            <div className="bench-ref-empty">
              <span className="bench-ref-empty-mark" aria-hidden="true">＋</span>
              <strong>还没有参考图</strong>
              <p>拖入图片，或点下方按钮选择。挂上后这里会直接显示这张照片。</p>
            </div>
          )}
        </div>
        <div className="bench-ref-meta">
          {refImage && refMeta ? (
            <>
              <span className="bench-ref-name" title={refMeta.name}>{refMeta.name}</span>
              <span className="bench-ref-size">{refMeta.width && refMeta.height ? `${refMeta.width} × ${refMeta.height}` : '读取尺寸中…'}</span>
            </>
          ) : <span className="muted">图生图会以这张图为底图重绘</span>}
        </div>
        <div className="bench-ref-actions">
          <button type="button" className="ghost small" onClick={() => { void pickRef(); }}>{refImage ? '换一张' : '选择图片'}</button>
          <button type="button" className="ghost small" onClick={() => setHistoryOpen(true)}>从历史选</button>
          {refImage && <button type="button" className="ghost small danger" onClick={clearRef}>移除</button>}
        </div>
        <div className="bench-ref-params">{paramModule('img2img')}</div>
      </section>

      <section className="bench-prompts">
        <header className="bench-head"><b>提示词</b><span className="grow" />{charToggle}</header>
        <div className="bench-prompts-body">{paramModule('prompts')}</div>
      </section>

      <section className="bench-preview">
        <header className="bench-head"><b>生成预览</b></header>
        <div className="bench-preview-body">
          <ImagePreview result={pendingRecord || result} history={previewHistory} favorites={favorites}
            onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }}
          onUseAsVibeRef={file => { void useRefAsKind('vibe', file); }}
          onUseAsPreciseRef={file => { void useRefAsKind('precise', file); }}
            prompt={prompt} onNaturalSize={fitPreview}
            pick={previewPick} focus={previewFocus}
            onLoadParams={continueFrom} onLoadSeed={loadSeedOnly} onLoadPrompt={loadPromptOnly}
            onClosePreview={closePreview}
            genStage={genStage}
            lockedCount={segments.filter(item => item.locked).length}
            lockedNames={segments.filter(item => item.locked).map(item => item.name)} />
        </div>
      </section>
        {charPanel}
      </div>
    </div>
  );

  /** 文生图固定工作台：三栏定死——提示词 / 生成参数 / 看图窗。自由画布保留为「画布模式」，
   *  两处共用同一套表单与状态，后续要用画布时切过去即可，不丢任何编辑内容。 */
  const renderTextBench = () => (
    <div className="gen-stage">
    <div className="text-bench">
      <section className="bench-prompts">
        <header className="bench-head"><b>提示词</b><span className="grow" />{charToggle}</header>
        <div className="bench-prompts-body">{paramModule('prompts')}</div>
      </section>

      <section className="bench-params">
        <header className="bench-head"><b>生成参数</b></header>
        <div className="bench-params-body">
          <div className="bench-param-group">
            <h4>模型与采样</h4>
            {paramModule('model')}
            {paramModule('advanced')}
          </div>
          <div className="bench-param-group">
            <h4>分辨率与种子</h4>
            {paramModule('resolution')}
            {paramModule('seed')}
          </div>
          <div className="bench-param-group">
            <h4>批量与风格</h4>
            {paramModule('batch')}
            {paramModule('style')}
          </div>
        </div>
      </section>

      <section className="bench-preview">
        <header className="bench-head"><b>生成预览</b></header>
        <div className="bench-preview-body">
          <ImagePreview result={pendingRecord || result} history={previewHistory} favorites={favorites}
            onToggleFavorite={toggleFavorite} onUseAsReference={file => { void useRefImage(file); }}
          onUseAsVibeRef={file => { void useRefAsKind('vibe', file); }}
          onUseAsPreciseRef={file => { void useRefAsKind('precise', file); }}
            prompt={prompt} onNaturalSize={fitPreview}
            pick={previewPick} focus={previewFocus}
            onLoadParams={continueFrom} onLoadSeed={loadSeedOnly} onLoadPrompt={loadPromptOnly}
            onClosePreview={closePreview}
            genStage={genStage}
            lockedCount={segments.filter(item => item.locked).length}
            lockedNames={segments.filter(item => item.locked).map(item => item.name)} />
        </div>
      </section>
      {charPanel}
    </div>
    </div>
  );

  // 工具条下拉的当前值：模型去掉括号里的版本备注，后面跟这次采样的步数。
  // 原来跟的是档位「中 / 高」——档位在下拉面板里选，工具条上更该看到真正决定等待时长的步数。
  // Medium 档位由服务端固定 14 步（`nai-api#applyEffort`），触发器显示生效值，不能显示没被用上的数字。
  const modelLabel = (() => {
    const found = (options.models || []).find((m: any) => m.key === params.model);
    const short = String(found?.label || params.model || '未选择').replace(/（[^）]*）|\([^)]*\)/g, '').trim();
    const medium = params.effort === 'medium' && /^nai-diffusion-5-full/.test(String(params.model || ''));
    const steps = medium ? 14 : (Math.round(Number(params.steps) || 0) || 14);
    return `${short || '未选择'} · ${steps} 步`;
  })();
  const activeAccount = (settings?.accounts || []).find((item: any) => item.id === settings?.activeId);
  const accountLabel = activeAccount
    ? `${String(activeAccount.name || activeAccount.tail || '账户')}${activeAccount.kind === 'relay' ? ' · 中转' : ''}`
    : (settings?.hasKey ? '选择账户' : '未配置');

  // 角色提示词入口：一个小三角放进提示词窗口的标题栏（图生图工作台放进栏头），
  // 提示词滚动到任何位置都能叫出右侧抽屉，不必先滚回最上面。
  const charToggle = (
    <button type="button" className={`char-trigger${charOpen ? ' is-open' : ''}`}
      aria-expanded={charOpen} aria-label="角色提示词抽屉"
      title={charInfo.supported
        ? `NAI 角色提示词：已启用 ${charInfo.enabled}/${charInfo.limit}（右侧抽屉）`
        : 'NAI 角色提示词（仅 V4 / V4.5 / V5）'}
      onClick={() => setCharOpen(open => !open)}>
      <ChevronDown size={14} aria-hidden="true" />
      {charInfo.over && <span className="char-trigger-dot" aria-hidden="true" />}
    </button>
  );

  // 角色提示词抽屉：从右侧抽出来，不蒙层、不锁滚动。放在画布外壳内缘——
  // 与画布区同高，抽屉自己滚（一行一个角色），画布里的提示词窗口也自己滚，互不影响。
  const charPanel = (
    <aside className={`char-drawer${charOpen ? ' is-open' : ''}`} aria-hidden={!charOpen}
      aria-label="NAI 角色提示词">
      <header className="drawer-head">
        <strong>NAI 角色提示词</strong>
        <span className="drawer-count">{charInfo.enabled}</span>
        <span className="grow" />
        <button type="button" className="icon-button" title="收起（Esc）" aria-label="收起角色提示词抽屉"
          onClick={() => setCharOpen(false)}><X size={14} /></button>
      </header>
      <p className={`char-drawer-hint${!charInfo.supported || charInfo.over ? ' is-warning' : ''}`}>
        {!charInfo.supported
          ? '角色提示词仅支持 V4、V4.5 和 V5 模型。'
          : `当前模型最多支持 ${charInfo.limit} 个启用角色；已填写 ${charInfo.enabled} 个${charInfo.over ? '，超出的不会生效' : ''}。`}
      </p>
      <div className="drawer-tools">
        <span className="muted small-text">{charItems.length} 个角色</span>
        <span className="grow" />
        <button type="button" className="mini" onClick={charTools.add}><Plus size={13} aria-hidden="true" />创建角色</button>
      </div>
      <CharPresetBar presets={charPresets} onInsert={insertCharPreset} onDelete={deleteCharPreset} />
      <div className="char-drawer-body">
        <CharacterPromptList items={charItems} onPatch={charTools.patch} onRemove={charTools.remove}
          onSavePreset={saveCharPreset}
          presets={charPresets}
          onApplyPreset={(id, preset) => {
            charTools.patch(id, {
              name: preset.name || `角色 ${charItems.findIndex((item: any) => item.id === id) + 1}`,
              prompt: preset.prompt || '', negativePrompt: preset.negativePrompt || ''
            });
          }}
          dictSuggest={settings?.dictSuggest !== false} />
      </div>
    </aside>
  );

  const queueActive = Boolean(currentJob) || queueJobs.length > 0;
  const queueCounts = queueProgress(queueStats, queueJobs.length, Boolean(currentJob));

  return (
    <div className="gen-view">
      <div className="gen-bar">
        <div className="gen-mode-tabs" role="group" aria-label="生图模式">
          <button type="button" className={tab === 'text' ? 'is-active' : ''} onClick={() => setTab('text')}>文生图</button>
          <button type="button" className={tab === 'image' ? 'is-active' : ''} onClick={() => setTab('image')}>图生图</button>
          <button type="button" className={tab === 'enhance' ? 'is-active' : ''} onClick={() => setTab('enhance')}>增强</button>
        </div>
        {tab === 'text' && BENCH_ENABLED && (
          <>
            <span className="gen-bar-sep" />
            <div className="mode-toggle view-toggle" role="group" aria-label="文生图视图">
              <button type="button" className={textView === 'bench' ? 'is-active' : ''}
                title="固定三栏：提示词 / 生成参数 / 看图窗" onClick={() => switchTextView('bench')}>工作台</button>
              <button type="button" className={textView === 'canvas' ? 'is-active' : ''}
                title="自由画布：窗口可拖动摆放" onClick={() => switchTextView('canvas')}>画布</button>
            </div>
          </>
        )}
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
        <ParamDropdown label="分辨率" title="分辨率与画面比例" keepLabel
          value={resolutionLabel(params.width, params.height)}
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
        {quote && (quote.freeQuota && (quote.amount === 0 || quote.free)
          ? <span className="gen-cost-indicator gen-quota-badge" title={`V5 免费额度约 ${quote.freeQuota.remainingCount != null ? quote.freeQuota.remainingCount.toLocaleString('zh-CN') : '—'} 张（剩余 ${Math.round(quote.freeQuota.percent)}%，1MP·23 步 ≈17 张/% 基准，按当前参数换算；超过 1MP 或 28 步不再适用免费额度）\nAnlas 余额 ${quote.balance != null ? Number(quote.balance).toLocaleString('zh-CN') : '—'} · 本次预估 ${quote.amount} Anlas${quote.free ? '（订阅条件内免费）' : ''}${quote.amount > 0 ? '（参考图附加费照常计）' : ''}\n中转站余额/免费额度由平台接口返回，可能滞后或跳变；实际扣费以 NovelAI / 平台账单为准`}>
            <span className="quota-main">
              <Zap size={13} aria-hidden="true" />
              <span className="quota-count">{quote.freeQuota.remainingCount != null ? `约 ${quote.freeQuota.remainingCount.toLocaleString('zh-CN')} 张` : 'V5 免费额度'}</span>
              {quote.amount > 0 && <span className="quota-cost">本次 {quote.amount} Anlas</span>}
            </span>
            <span className="quota-track" aria-hidden="true">
              <span className="quota-fill" style={{ width: `${Math.min(100, Math.max(0, quote.freeQuota.percent))}%` }} />
            </span>
          </span>
          : <span className="gen-cost-indicator" title="本次预估扣费与订阅余额；中转站余额由平台接口返回，可能滞后或跳动；实际扣费以 NovelAI / 平台账单为准">
            约 {quote.amount} Anlas{quote.balance != null ? ` · 余额 ${Number(quote.balance).toLocaleString('zh-CN')}` : ''}
            {quote.free
              ? <span className="cost-remaining"> · 订阅条件内免费</span>
              : quote.remainingCount != null && <span className="cost-remaining"> · 还够约 {quote.remainingCount} 张</span>}
          </span>)}
        {currentJob && (
          <span className="gen-progress" role="status" aria-live="polite">
            {queueCounts.total > 1 ? `队列 ${queueCounts.done + queueCounts.failed + 1}/${queueCounts.total} · ` : ''}
            {queuePaused ? '已暂停 · ' : ''}
            {genProgress ? progressLabel(genProgress) : '准备中…'}
          </span>
        )}
        <button type="button" className="primary" onClick={generate} disabled={busy}>
          {busy ? '处理中…' : queueActive ? '加入排队' : '生成'}
        </button>
      </div>
      {queueActive && (
        <div className="gen-queue-panel" role="region" aria-label="生图队列">
          <div className="gen-queue-head">
            <strong className="gen-queue-title">生图队列</strong>
            <span className="gen-queue-stat">
              {queueCounts.finished}/{queueCounts.total}
              {queueCounts.failed > 0 ? ` · 失败 ${queueCounts.failed}` : ''}
              {queueCounts.waiting > 0 ? ` · 等待 ${queueCounts.waiting}` : ''}
              {queuePaused ? ' · 已暂停' : ''}
            </span>
            <span className="grow" />
            <button type="button" className="quiet xs" onClick={() => void toggleQueuePause()}
              title="暂停：当前这张继续，后续任务等「继续」再开始；多张批量在两张之间暂停">
              {queuePaused ? '继续' : '暂停'}
            </button>
            {queueJobs.length > 0 && (
              <button type="button" className="quiet xs" onClick={clearQueueWaiting}>清空排队</button>
            )}
            <button type="button" className="quiet xs" onClick={() => setQueueCollapsed(value => !value)}>
              {queueCollapsed ? '展开' : '收起'}
            </button>
            <button type="button" className="danger xs" onClick={() => void stopQueue()} title="停止当前任务并清空排队">停止</button>
          </div>
          <div className="gen-queue-progress" role="progressbar" aria-label="队列进度"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={queueCounts.pct}>
            <div className="gen-queue-progress-fill" style={{ width: `${queueCounts.pct}%` }} />
          </div>
          {!queueCollapsed && (
            <ul className="gen-queue-list">
              {currentJob && (
                <li className="gen-queue-item is-running">
                  <span className="gen-queue-spinner" aria-hidden="true" />
                  <span className="gen-queue-label" title={currentJob.prompt}>{currentJob.label}</span>
                  <span className="gen-queue-meta">{currentJob.meta}</span>
                  <span className="gen-queue-state" role="status" aria-live="polite">
                    {queuePaused ? '已暂停 · 当前张完成后停' : genProgress ? progressLabel(genProgress) : '准备中…'}
                  </span>
                </li>
              )}
              {queueJobs.map(job => (
                <li key={job.id} className="gen-queue-item">
                  <span className="gen-queue-label" title={job.prompt}>{job.label}</span>
                  <span className="gen-queue-meta">{job.meta}</span>
                  <button type="button" className="gen-queue-remove" onClick={() => removeQueueJob(job.id)}
                    title="移出队列" aria-label="移出队列">×</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === 'image' ? renderImg2imgBench()
        : tab === 'text' && BENCH_ENABLED && textView === 'bench' ? renderTextBench()
        : <CanvasWorkbench layout={canvasLayout} onLayoutChange={changeCanvas} renderModule={renderCanvasModule}
            titleActions={id => (id === 'prompts' ? charToggle : null)} rightPanel={charPanel}
            onOpenQuickLibrary={() => { void api?.openQuickPalette(); }} />}

      {metaRead && (
        <div className="strip-mask" onClick={() => setMetaRead(null)}>
          <div className="strip-panel meta-panel" onClick={e => e.stopPropagation()}>
            <header className="strip-head"><span>图片元数据 · {metaRead.fileName || ''}</span>
              <button type="button" className="icon-button" onClick={() => setMetaRead(null)}>×</button></header>
            <div className="meta-body">
              <p className="meta-line"><strong>来源：</strong>{metaSourceLabel(metaRead)}</p>
              <p className="meta-line"><strong>提示词：</strong></p><pre className="meta-prompt">{metaRead.prompt || '—'}</pre>
              {metaRead.negative && <><p className="meta-line"><strong>负向词：</strong></p><pre className="meta-prompt">{metaRead.negative}</pre></>}
              {metaSummaryRows(metaRead).length > 0 && (
                <p className="meta-line"><strong>将还原：</strong>{metaSummaryRows(metaRead).map(row => `${row.label} ${row.value}`).join(' · ')}</p>
              )}
              {Array.isArray(metaRead.warnings) && metaRead.warnings.length > 0 && (
                <p className="meta-line meta-warn"><strong>提示：</strong>{metaRead.warnings.join('；')}</p>
              )}
            </div>
            <footer className="pane-foot"><span className="muted small-text">将按原图数据整段替换提示词并还原参数；更多字段可到「原数据」页查看。</span>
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
        onClose={() => setPicker({ open: false, segmentId: null })} onConfirm={confirmTags}
        onSaveSegment={() => {
          const { segmentId, negative } = picker;
          setPicker({ open: false, segmentId: null });
          if (segmentId) openSaveSegment(segmentId, Boolean(negative));
        }} />

      <HistoryImagePicker open={historyOpen} onClose={() => setHistoryOpen(false)}
        title="从历史生成选择参考图"
        onPick={img => useRefImage(img.abs || img.file)} />

      <Modal open={Boolean(chargeConfirm)} title="确认本次扣费" size="sm"
        subtitle="按即将发出的真实参数重新估算；确认后才会开始生成"
        onClose={() => setChargeConfirm(null)}
        footer={<>
          <button type="button" className="ghost" onClick={() => setChargeConfirm(null)}>取消</button>
          <button type="button" className="primary" onClick={() => {
            const pending = chargeConfirm;
            setChargeConfirm(null);
            if (pending) enqueueJob(pending.job);
          }}>确认生成</button>
        </>}>
        {chargeConfirm && (() => {
          const p = chargeConfirm.payload || {};
          const q = chargeConfirm.quote || {};
          const width = Number(p.width) || 0;
          const height = Number(p.height) || 0;
          const mp = width * height / 1048576;
          const batch = Number(p.batchCount) || 1;
          const preciseCount = Array.isArray(p.preciseReferences) ? p.preciseReferences.length : 0;
          const vibeCount = Array.isArray(p.vibeImages) ? p.vibeImages.length : 0;
          return (
            <div className="charge-confirm">
              <div className="charge-confirm-params">
                <span>{width} × {height} px · {Number.isFinite(mp) ? Number(mp.toFixed(2)) : 0} MP</span>
                <span>{Number(p.steps) || 14} 步</span>
                <span>{batch} 张</span>
                {(preciseCount > 0 || vibeCount > 0) && <span>参考：{preciseCount > 0 ? `精准 ${preciseCount} 张` : ''}{preciseCount > 0 && vibeCount > 0 ? ' · ' : ''}{vibeCount > 0 ? `氛围 ${vibeCount} 张` : ''}</span>}
              </div>
              <p className="charge-confirm-total">预计约 <strong>{Number(q.amount) || 0} Anlas</strong>{q.balance != null ? ` · 当前余额 ${Number(q.balance).toLocaleString('zh-CN')} Anlas` : ''}</p>
              {Array.isArray(q.details) && q.details.length > 0 && (
                <ul className="charge-confirm-details">
                  {q.details.map((line: string, index: number) => <li key={index}>{line}</li>)}
                </ul>
              )}
              {Number.isFinite(mp) && mp > 1 && (
                <p className="charge-confirm-warn">当前尺寸 {Number(mp.toFixed(2))} MP 超过 1 MP：V5 免费额度不适用，本次会实际扣 Anlas。</p>
              )}
              <p className="muted small-text">本地公式估算，实际以 NovelAI / 中转平台账单为准；生成中可随时暂停或停止。</p>
            </div>
          );
        })()}
      </Modal>

      <FormDialog open={Boolean(saveSeg)} title="存入词库" submitLabel="存入"
        hint="默认按目标分组决定：画师分组按词条拆开保存（分组自己补 artist: 前缀），其他分组整段存成一条，之后可一次带回整串。也可以在「存入方式」里改。同名重复自动跳过。"
        fields={[saveGroupField,
          { name: 'way', label: '存入方式', type: 'select', required: true, options: [
            { key: 'auto', label: '按分组自动' },
            { key: 'one', label: '整段存成一条' },
            { key: 'split', label: '按词条拆开' }
          ] },
          { name: 'name', label: '名称（可留空）', placeholder: '只作显示名，方便以后检索' }
        ]}
        initial={{ group: '', way: 'auto', name: saveSource?.name || '' }}
        onCancel={() => setSaveSeg(null)}
        onSubmit={values => { void saveSegmentToLibrary(values); }} />

      <FormDialog open={Boolean(saveSelection)} title="将选中内容添加到词库" submitLabel="添加" size="md"
        hint="原提示词不变。单条会完整保留选中的文字（含权重写法）；整串把正面、负面各存一段。画师串关联与生成图归档走「结果 → 归档」一次完成。"
        fields={[saveGroupField,
          { name: 'type', label: '保存为', type: 'select', required: true, options: [
            { key: 'one', label: '单条（只存选中内容）' },
            { key: 'split', label: '按逗号拆成多条' },
            { key: 'card', label: '整串（正面 + 负面）' }
          ] },
          // 整串的两段正文：选中哪一段就预填哪一段，另一段带当前提示词里拼好的内容，都可改。
          { name: 'positive', label: '正面提示词', type: 'textarea', rows: 6, when: (values: Record<string, string>) => values.type === 'card' },
          { name: 'negative', label: '负面提示词（留空表示没有）', type: 'textarea', rows: 4, when: (values: Record<string, string>) => values.type === 'card' },
          { name: 'name', label: '名称（可留空）', placeholder: '只作显示名，方便以后检索' }
        ]}
        initial={{
          group: '',
          type: 'one',
          positive: saveSelection ? (saveSelection.field === 'text' ? saveSelection.text : prompt) : '',
          negative: saveSelection ? (saveSelection.field === 'negative' ? saveSelection.text : negativePrompt) : '',
          artist: '',
          name: ''
        }}
        onCancel={() => setSaveSelection(null)}
        onSubmit={values => { void saveSelectionToLibrary(values); }} />

      <ArchiveDialog
        open={Boolean(archiveTarget)} record={archiveTarget?.record || null} image={archiveTarget?.image || null}
        onClose={() => setArchiveTarget(null)}
      />
    </div>
  );
}
