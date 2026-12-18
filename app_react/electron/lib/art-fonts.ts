// 内置艺术字体包：字体清单 + 下载地址 + 文件名。纯模块，不依赖 electron / node:fs。
// 网络与落盘都在主进程做；这里只提供「下载什么、存成什么、CSS 里叫什么」。

export type ArtFontId = 'wenkai-light' | 'wenkai-regular' | 'wenkai-medium';

export type ArtFontMeta = {
  id: ArtFontId;
  label: string;
  /** CSS font-family 名，FontFace 注册与 ctx.font 都用它。 */
  family: string;
  /** 字体文件在 data/fonts/ 下的名字。 */
  file: string;
  /** 多地址回退：CDN → 镜像 → GitHub raw（与词典下载同一策略）。 */
  urls: string[];
};

const WENKAI_BASE = 'https://cdn.jsdelivr.net/gh/lxgw/LxgwWenKai-Lite@master/fonts/TTF';
const WENKAI_MIRROR = 'https://raw.gitmirror.com/lxgw/LxgwWenKai-Lite/master/fonts/TTF';
const WENKAI_RAW = 'https://raw.githubusercontent.com/lxgw/LxgwWenKai-Lite/master/fonts/TTF';

function wenkaiUrls(file: string): string[] {
  return [`${WENKAI_BASE}/${file}`, `${WENKAI_MIRROR}/${file}`, `${WENKAI_RAW}/${file}`];
}

/** 内置包：霞鹜文楷 Lite 三字重（SIL OFL 1.1，可商用）。 */
export const ART_FONTS: ArtFontMeta[] = [
  { id: 'wenkai-light', label: '霞鹜文楷 · 细', family: 'LXGWWenKaiLite Light', file: 'LXGWWenKaiLite-Light.ttf', urls: wenkaiUrls('LXGWWenKaiLite-Light.ttf') },
  { id: 'wenkai-regular', label: '霞鹜文楷 · 常规', family: 'LXGWWenKaiLite Regular', file: 'LXGWWenKaiLite-Regular.ttf', urls: wenkaiUrls('LXGWWenKaiLite-Regular.ttf') },
  { id: 'wenkai-medium', label: '霞鹜文楷 · 中黑', family: 'LXGWWenKaiLite Medium', file: 'LXGWWenKaiLite-Medium.ttf', urls: wenkaiUrls('LXGWWenKaiLite-Medium.ttf') }
];

export function isArtFontId(value: unknown): value is ArtFontId {
  return ART_FONTS.some(font => font.id === value);
}

export function artFontOf(id: ArtFontId): ArtFontMeta {
  return ART_FONTS.find(font => font.id === id) || ART_FONTS[1];
}

/** 走 IPC 传的字体数据形状：buffer 为字体文件字节，family 供 FontFace 注册。 */
export type ArtFontData = { family: string; buffer: Uint8Array };
