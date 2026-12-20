import type { Groups, Tag } from '../types';

export type ComicPoint = { x: number; y: number };
export type ComicPanel = ComicPoint[];
export type ComicPreset = { name: string; prompt: string; panels: ComicPanel[] };

const rect = (x: number, y: number, w: number, h: number): ComicPanel =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

export const COMIC_GROUP = '漫画预设';
export const COMIC_PRESETS: ComicPreset[] = [
  { name: '双格·上下', prompt: 'comic, manga, two panels, horizontal panel border', panels: [rect(3, 3, 94, 45), rect(3, 52, 94, 45)] },
  { name: '双格·左右', prompt: 'comic, manga, two panels, vertical panel border', panels: [rect(3, 3, 45, 94), rect(52, 3, 45, 94)] },
  { name: '三格·主格强调', prompt: 'comic, manga, three panels, large middle panel', panels: [rect(3, 3, 94, 23), rect(3, 29, 94, 42), rect(3, 74, 94, 23)] },
  { name: '四格·纵向', prompt: 'comic, manga, 4koma, four panels, vertical strip', panels: [3, 27, 51, 75].map(y => rect(3, y, 94, 22)) },
  { name: '四格·田字', prompt: 'comic, manga, four panels, 2x2 grid layout', panels: [rect(3, 3, 45, 45), rect(52, 3, 45, 45), rect(3, 52, 45, 45), rect(52, 52, 45, 45)] },
  { name: '双格·斜切', prompt: 'comic, manga, two panels, diagonal panel border', panels: [
    [{ x: 3, y: 3 }, { x: 97, y: 3 }, { x: 97, y: 42 }, { x: 3, y: 60 }],
    [{ x: 3, y: 64 }, { x: 97, y: 46 }, { x: 97, y: 97 }, { x: 3, y: 97 }]
  ] }
];

export function comicPresetFromTag(tag: Tag): ComicPreset | undefined {
  const name = tag.display_name || tag.text;
  const builtIn = COMIC_PRESETS.find(p => p.name === name);
  if (tag.note?.startsWith('{')) {
    try {
      const { panels } = JSON.parse(tag.note);
      if (Array.isArray(panels) && panels.length && panels.every(p => Array.isArray(p) && p.length >= 3 &&
        p.every(v => Number.isFinite(v?.x) && Number.isFinite(v?.y)))) return { name, prompt: tag.text, panels };
    } catch { /* 普通备注 */ }
  }
  return builtIn ? { ...builtIn, prompt: tag.text } : undefined;
}
export function comicPresetsFromGroups(groups: Groups): ComicPreset[] {
  const group = groups[COMIC_GROUP];
  return group ? (group.tags || []).flatMap(tag => {
    const preset = comicPresetFromTag(tag);
    return preset ? [preset] : [];
  }) : COMIC_PRESETS;
}
