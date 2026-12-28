import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { getApi } from '../../lib/api';
import { refreshHistoryIfStale, useGenHistory } from '../../lib/gen-history-store';
import { collectHistoryImages } from './history';
import type { ComicPerson } from './PersonField';

/**
 * 漫画动态卡片 / 文字卡片共用的一套行为逻辑。
 * 两个工具都常驻挂载、只切换可见性，所以人物库用模块级事件同步：
 * 在任一工具里新建或改名人物，另一个工具切回来时看到的是同一份列表。
 */
const PEOPLE_KEY = 'comic-characters';
const PEOPLE_EVENT = 'comic-people-changed';
let instanceSeq = 0;

export function loadComicPeople(): ComicPerson[] {
  try {
    const saved = JSON.parse(localStorage.getItem(PEOPLE_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((item: any) => item && typeof item.name === 'string') : [];
  } catch { return []; }
}

// 人物库里可能塞了几十张头像 data URL：同步 JSON.stringify + setItem 会卡住主线程。
// 合并连续改动，关窗前再兜底写一次；内存里的 ref 已经是最新值，界面不会等落盘。
let peopleSaveTimer: number | undefined;
let pendingPeople: ComicPerson[] | null = null;
function flushComicPeople() {
  if (!pendingPeople) return;
  const list = pendingPeople;
  pendingPeople = null;
  if (peopleSaveTimer !== undefined) { window.clearTimeout(peopleSaveTimer); peopleSaveTimer = undefined; }
  try { localStorage.setItem(PEOPLE_KEY, JSON.stringify(list)); } catch { /* 隐私模式下写不进去，不影响本次编辑 */ }
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushComicPeople);
function saveComicPeople(list: ComicPerson[]) {
  pendingPeople = list;
  if (peopleSaveTimer !== undefined) window.clearTimeout(peopleSaveTimer);
  peopleSaveTimer = window.setTimeout(flushComicPeople, 400);
}

/** 人物预设：命名一律去首尾空白，同名覆盖而不是重复添加。 */
export function useComicPeople() {
  const [characters, setCharacters] = useState<ComicPerson[]>(loadComicPeople);
  const ref = useRef(characters);
  const instanceId = useRef(++instanceSeq).current;
  useEffect(() => { ref.current = characters; }, [characters]);

  const commit = useCallback((update: (list: ComicPerson[]) => ComicPerson[]) => {
    const next = update(ref.current);
    ref.current = next;
    saveComicPeople(next);
    setCharacters(next);
    // 带来源与快照广播：其他实例直接用这次的值，自己跳过回读（见下方 sync）。
    window.dispatchEvent(new CustomEvent(PEOPLE_EVENT, { detail: { source: instanceId, list: next } }));
  }, [instanceId]);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : null;
      // 自己刚提交过就别回读：头像 data URL 可能撑爆本机存储而写不进去，
      // 回读到的旧列表会把刚换的头像盖回去（右侧评论头像在 card 里，不受影响）。
      if (detail?.source === instanceId) return;
      const latest: ComicPerson[] = detail?.list ?? loadComicPeople();
      ref.current = latest;
      setCharacters(latest);
    };
    window.addEventListener(PEOPLE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(PEOPLE_EVENT, sync); window.removeEventListener('storage', sync); };
  }, [instanceId]);

  /** 新建或更新人物。头像为空表示「这次没给头像」，不是「清除头像」——
      改名、只填名字这类调用不能把已有头像冲掉（否则点赞者里同一个人会变成空圈）。
      文字样式（text）同理：没传就保留人物已有的样式，不因改头像/名字被清掉。 */
  const upsertPerson = useCallback((person: ComicPerson) => {
    const name = (person.name || '').trim();
    if (!name) return;
    commit(list => {
      const at = list.findIndex(item => item.name === name);
      if (at < 0) {
        return [...list, { name, avatar: person.avatar || '', ...(person.text ? { text: person.text } : {}) }];
      }
      return list.map((item, i) => {
        if (i !== at) return item;
        const avatar = person.avatar || item.avatar || '';
        const text = person.text ?? item.text;
        if (avatar === item.avatar && name === item.name && text === item.text) return item;
        return { name, avatar, ...(text ? { text } : {}) };
      });
    });
  }, [commit]);

  const renamePerson = useCallback((from: string, to: string) => {
    const oldName = (from || '').trim();
    const nextName = (to || '').trim();
    if (!oldName || !nextName || oldName === nextName) return;
    commit(list => list.map(item => item.name === oldName ? { ...item, name: nextName } : item));
  }, [commit]);

  const removePerson = useCallback((name: string) => {
    const target = (name || '').trim();
    if (!target) return;
    commit(list => list.filter(item => item.name !== target));
  }, [commit]);

  return { characters, upsertPerson, renamePerson, removePerson };
}

/**
 * 生成历史：三个工具共享同一份摘要快照（lib/gen-history-store），不再各自持有一份全量副本。
 * 只有当前可见（active）的工具在切回来时校验版本戳；隐藏的工具不订阅、不重读，也不渲染历史列表。
 */
export function useComicHistory(active: boolean) {
  const state = useGenHistory();
  const refresh = useCallback(() => refreshHistoryIfStale(0), []);
  useEffect(() => { if (active) void refreshHistoryIfStale(); }, [active]);
  // 隐藏的工具不展开图片列表（1375 条时三份展开是白算）；切回可见时再算。
  const images = useMemo(() => (active ? collectHistoryImages(state.records) : []), [active, state.records]);
  return { history: state.records, images, refresh };
}

/** 历史缩略图右键：两工具的菜单项与行为完全一致（打开所在文件夹）。 */
export function useHistoryThumbMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; file: string } | null>(null);
  const open = useCallback((event: MouseEvent, file: string) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, file });
  }, []);
  const close = useCallback(() => setMenu(null), []);
  const pick = useCallback((key: string) => {
    const file = menu?.file;
    close();
    if (key === 'folder' && file) void getApi()?.genShowInFolder(file);
  }, [menu, close]);
  return { menu, open, close, pick };
}

/** 生成历史缩略图拖到「头像 / 图片框」时携带的文件名。
    页面内 img 的原生拖动只带 text/uri-list、不带 Files，所以历史栏自己标这个类型，
    落点仍走同一条 setAvatar / 追加图片的逻辑，不另开一份数据。 */
export const COMIC_HISTORY_MIME = 'application/x-comic-history-file';

/** 拖入高亮：两工具共用同一套拖拽进入/离开/落下的状态与目标判定。 */
export function useComicDrop() {
  const [target, setTarget] = useState('');
  const over = useCallback((event: DragEvent<HTMLElement>, id: string) => {
    const { types } = event.dataTransfer;
    if (!types.includes('Files') && !types.includes(COMIC_HISTORY_MIME)) return;
    event.preventDefault();
    setTarget(id);
  }, []);
  const leave = useCallback((event: DragEvent<HTMLElement>, id: string) => {
    event.preventDefault();
    setTarget(current => current === id ? '' : current);
  }, []);
  /** 只有真的带了图片来源才交付给调用方：空投放（拖文字、拖页面内的 img、拖非图片文件）
      以前会以「0 张图」落到 receive 里，调用方再 readImage(undefined) 得到空串，把已有头像清掉。
      `receiveHistory(file)` 是历史缩略图拖动的那一路，落点与点击历史图共用同一套写入。 */
  const drop = useCallback((event: DragEvent<HTMLElement>, id: string, receive: (files: File[]) => void, receiveHistory?: (file: string) => void) => {
    event.preventDefault();
    setTarget('');
    const historyFile = event.dataTransfer.getData(COMIC_HISTORY_MIME);
    if (historyFile) { receiveHistory?.(historyFile); return; }
    const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    receive(files);
  }, []);
  return { target, over, leave, drop };
}

/** 图片转 data URL：CSP 只允许 data:/file:，blob: 会被拦成破图。 */
export function readImage(file?: File): Promise<string> {
  return new Promise(resolve => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });
}

export function downloadUrl(url: string, fileName: string) {
  const link = document.createElement('a');
  link.href = url; link.download = fileName; link.click();
}

/** 从生成历史里取一张图，统一成 data URL；读不到就返回空串，调用方照常跳过。 */
export async function historyImageDataUrl(file: string): Promise<string> {
  const base64 = await getApi()?.imageBase64(file).catch(() => null);
  return base64 ? `data:image/png;base64,${base64}` : '';
}

export type ComicPreview = { src: string; blob: Blob; fileName: string; width: number; height: number };

/** 图片工具 → 卡片工具的一次性投递：at 用于去重，消费方用完回调清空。 */
export type ImageHandoff = {
  image: string;
  width: number;
  height: number;
  at: number;
  target: 'comic' | 'textcard';
};

/** 导出预览的统一收口：把渲染结果存成 data URL，两个工具共用。 */
export async function buildPreview<T>(render: () => Promise<{ blob: Blob; width: number; height: number }>, fileName: string): Promise<ComicPreview> {
  const { blob, width, height } = await render();
  return { src: await blobToDataUrl(blob), blob, fileName, width, height };
}
