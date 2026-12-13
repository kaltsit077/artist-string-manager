/** 画师串抽卡：纯逻辑，不依赖 React 或 Electron。 */
import { parseTagWeight, tagKey } from './format';

export type ArtistDrawTag = { text: string; weight: number; fixed: boolean };
export type ArtistDrawRecipe = { id: string; prompt: string; tags: Array<{ text: string; weight: number }>; seed: number };

/** 把一整串画师 Tag 拆成「文字 + 权重 + 是否手写权重」。支持 NAI 数值权重与花括号写法。 */
export function parseArtistDrawTags(input: string): ArtistDrawTag[] {
  const out: ArtistDrawTag[] = [];
  const seen = new Set<string>();
  for (const raw of String(input || '').split(/[\n,，]+/)) {
    let item = raw.trim().replaceAll('：', ':');
    if (!item) continue;
    let weight = 1;
    let fixed = false;

    const brace = item.match(/^[{\[](.+?)[}\]]$/);
    if (brace) {
      item = brace[1].trim();
      const tail = item.match(/^(.+?):(-?\d+(?:\.\d+)?)$/);
      if (tail) { item = tail[1].trim(); weight = Number(tail[2]); fixed = true; }
    } else {
      const weighted = item.match(/^(-?\d+(?:\.\d+)?)::(.+?)(?:::)?$/);
      if (weighted) { weight = Number(weighted[1]); item = weighted[2].trim(); fixed = true; }
      else {
        const colon = item.match(/^(artist:[^:]+):(-?\d+(?:\.\d+)?)$/i);
        if (colon) { item = colon[1].trim(); weight = Number(colon[2]); fixed = true; }
      }
    }
    if (!item) continue;
    if (!Number.isFinite(weight)) weight = 1;
    weight = Math.max(-10, Math.min(10, Math.round(weight * 100) / 100));
    const key = item.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: item, weight, fixed });
  }
  return out;
}

export function formatArtistDrawTags(tags: Array<{ text: string; weight: number }>): string {
  return tags.map(tag => `${roundWeight(tag.weight)}::${tag.text}::`).join(', ');
}

function roundWeight(value: number): number {
  return Math.max(-10, Math.min(10, Math.round(value * 100) / 100));
}

export type DrawArtistOptions = {
  input: string;
  count: number;
  min: number;
  max: number;
  seedMode: 'fixed' | 'random';
  seed: number;
  keepFixed: boolean;
  /** 每张候选的画师串顺序也随机打乱；关掉则保持输入顺序（可用于只对比权重）。 */
  shuffleOrder?: boolean;
  random?: () => number;
  idPrefix?: string;
};

/** Fisher-Yates：用传入的 random，便于固定序列做单测。 */
function shuffleList<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * 把抽出的候选串放回「原串里画师串所在的位置」：以选中的原串（source）在整串里定位，
 * 命中就原地替换，前后其它词条一个不动；找不到锚点才退化为追加到末尾。
 * 定位按归一键（tagKey）做连续区间匹配，大小写 / 下划线 / 空白差异不影响。
 */
export function replaceArtistSpan(base: string, source: string, replacement: string): string {
  const origin = String(base || '');
  const from = String(source || '').trim();
  const into = String(replacement || '').trim();
  if (!from || !into) return origin;

  // 整段原文直接命中（含权重写法原样）：最快也最准。
  const exact = origin.indexOf(from);
  if (exact >= 0) return `${origin.slice(0, exact)}${into}${origin.slice(exact + from.length)}`;

  const parts = origin.split(/([,\n，]+)/);
  const bodyAt: number[] = [];
  for (let i = 0; i < parts.length; i += 2) if ((parts[i] ?? '').trim()) bodyAt.push(i);
  const keyOf = (body: string) => tagKey(parseTagWeight(body).text);
  const sourceKeys = String(source || '').split(/[,\n，]+/).map(item => item.trim()).filter(Boolean).map(keyOf);
  if (!sourceKeys.length) return `${origin.trim()}, ${into}`;

  // 找连续一段归一键与 source 完全一致的正文切片。
  for (let s = 0; s + sourceKeys.length <= bodyAt.length; s++) {
    let match = true;
    for (let k = 0; k < sourceKeys.length; k++) {
      if (keyOf(parts[bodyAt[s + k]] ?? '') !== sourceKeys[k]) { match = false; break; }
    }
    if (!match) continue;
    const first = bodyAt[s];
    const last = bodyAt[s + sourceKeys.length - 1];
    const before = parts.slice(0, first).join('').replace(/[,\n，\s]+$/, '');
    const after = parts.slice(last + 1).join('').replace(/^[,\n，\s]+/, '');
    return [before, into, after].filter(Boolean).join(', ');
  }
  return `${origin.trim()}, ${into}`;
}

/** 每个有效 Tag 独立抽权重；手写权重可选保留。候选数、权重范围都在这里钳制。 */
export function drawArtistRecipes(options: DrawArtistOptions): ArtistDrawRecipe[] {
  const { input, seedMode, seed, keepFixed, shuffleOrder, idPrefix = 'draw' } = options;
  const tags = parseArtistDrawTags(input);
  if (!tags.length) return [];
  const count = Math.max(1, Math.min(100, Math.round(Number(options.count) || 10)));
  const lo = Math.max(0.05, Math.min(10, Number(options.min) || 0.5));
  const hi = Math.max(lo, Math.min(10, Number(options.max) || 1.5));
  const random = options.random || Math.random;
  const baseSeed = Number.isFinite(seed) && seed > 0 ? Math.floor(seed) : 246813579;
  const out: ArtistDrawRecipe[] = [];
  for (let i = 0; i < count; i++) {
    let drawn = tags.map(tag => {
      const useFixed = keepFixed && tag.fixed;
      const weight = useFixed ? tag.weight : roundWeight(lo + random() * (hi - lo));
      return { text: tag.text, weight };
    });
    if (shuffleOrder) drawn = shuffleList(drawn, random);
    out.push({
      id: `${idPrefix}-${i + 1}`,
      prompt: formatArtistDrawTags(drawn),
      tags: drawn,
      seed: seedMode === 'fixed' ? baseSeed : Math.max(1, Math.floor(random() * 2147483647))
    });
  }
  return out;
}
