// 回填前对比：只读两份生成快照，给出逐词提示词差异与参数变化。
// 纯函数，不依赖 React / Electron；verify-quick.cjs 直接转译执行。

export type TokenDiff = { text: string; kind: 'same' | 'added' | 'removed' };
export type FieldDiff = { label: string; before: string; after: string; seed?: boolean };
/** 单段对照：tokens 是「应用后」的样子，删掉的词留在原位并标红。 */
export type SegmentDiff = {
  name: string;
  beforeName: string;
  tokens: TokenDiff[];
  added: number;
  removed: number;
  kind: 'same' | 'changed' | 'added' | 'removed';
};
export type BackfillDiff = {
  prompt: TokenDiff[];
  negative: TokenDiff[];
  fields: FieldDiff[];
  segments: SegmentDiff[];
  /** 整串提示词有变化，但分段快照一段都没体现出来（老记录、抽卡只换了画师串权重）。 */
  promptOnly: boolean;
  changed: boolean;
};

const text = (value: any) => String(value ?? '').trim();
const tokens = (value: any): string[] => text(value).split(/[\s,，]+/).filter(Boolean);

/** 最长公共子序列：保留原词序，删除旧词、新增新词，不做语义合并。 */
export function diffTokens(before: string[], after: string[]): TokenDiff[] {
  const n = before.length, m = after.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = before[i] === after[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: TokenDiff[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) { out.push({ text: before[i], kind: 'same' }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ text: before[i], kind: 'removed' }); i++; }
    else { out.push({ text: after[j], kind: 'added' }); j++; }
  }
  while (i < n) out.push({ text: before[i++], kind: 'removed' });
  while (j < m) out.push({ text: after[j++], kind: 'added' });
  return out;
}

/** 老记录可能只存 fields 分段、没有拼好的 prompt，按段顺序拼回去参与对比。 */
export function promptOf(rec: any): string {
  const direct = text(rec?.prompt);
  if (direct) return direct;
  const fields = Array.isArray(rec?.fields) ? rec.fields : [];
  return fields.map((item: any) => text(item?.text)).filter(Boolean).join(', ');
}

const fieldsOf = (rec: any): any[] =>
  Array.isArray(rec?.fields) ? rec.fields.filter((item: any) => item && typeof item === 'object') : [];

/**
 * 逐段对照：先按段名对齐，剩下的按顺序补位。
 * 段数不一致时，多出来的一段整体算新增 / 移除，不会把后面每段都标成变化。
 */
export function segmentDiffs(current: any, candidate: any): SegmentDiff[] {
  const a = fieldsOf(current);
  const b = fieldsOf(candidate);
  if (!a.length && !b.length) return [];
  const taken = b.map(() => false);
  const match: number[] = a.map(() => -1);
  a.forEach((left, index) => {
    const name = text(left?.name);
    if (!name) return;
    const at = b.findIndex((right, i) => !taken[i] && text(right?.name) === name);
    if (at < 0) return;
    taken[at] = true;
    match[index] = at;
  });
  let cursor = 0;
  a.forEach((_left, index) => {
    if (match[index] >= 0) return;
    while (cursor < b.length && taken[cursor]) cursor++;
    if (cursor < b.length) { taken[cursor] = true; match[index] = cursor; }
  });
  const out: SegmentDiff[] = a.map((left, index) => {
    const at = match[index];
    const right = at >= 0 ? b[at] : null;
    const beforeName = text(left?.name);
    const name = right ? text(right?.name) : beforeName;
    const tokenDiff: TokenDiff[] = right
      ? diffTokens(tokens(left?.text), tokens(right?.text))
      : tokens(left?.text).map(item => ({ text: item, kind: 'removed' as const }));
    const added = tokenDiff.filter(item => item.kind === 'added').length;
    const removed = tokenDiff.filter(item => item.kind === 'removed').length;
    const kind: SegmentDiff['kind'] = !right ? 'removed'
      : added || removed || name !== beforeName ? 'changed' : 'same';
    return { name: name || '未命名', beforeName, tokens: tokenDiff, added, removed, kind };
  });
  b.forEach((right, at) => {
    if (taken[at]) return;
    const tokenDiff: TokenDiff[] = tokens(right?.text).map(item => ({ text: item, kind: 'added' as const }));
    out.push({ name: text(right?.name) || '未命名', beforeName: '', tokens: tokenDiff, added: tokenDiff.length, removed: 0, kind: 'added' });
  });
  return out;
}

const PARAM_FIELDS: Array<[string, string, (rec: any) => string]> = [
  ['model', '模型', rec => text(rec?.model)],
  ['size', '尺寸', rec => {
    const p = rec?.params || {};
    const w = text(p.width), h = text(p.height);
    return w && h ? `${w}×${h}` : '';
  }],
  ['steps', '步数', rec => text(rec?.params?.steps)],
  ['scale', 'CFG', rec => text(rec?.params?.scale)],
  ['sampler', '采样器', rec => text(rec?.params?.sampler)],
  ['seed', '种子', rec => text(rec?.params?.seed)],
  ['strength', '强度', rec => text(rec?.params?.strength)],
  ['noise', '噪声', rec => text(rec?.params?.noise)],
  ['count', '张数', rec => {
    const p = rec?.params || {};
    return text(p.count || p.batchCount);
  }]
];

/** 当前图与候选图的差异；只保留真正变化的字段，种子单独标记。 */
export function backfillDiff(current: any, candidate: any): BackfillDiff {
  const prompt = diffTokens(tokens(promptOf(current)), tokens(promptOf(candidate)));
  const negative = diffTokens(tokens(current?.negative), tokens(candidate?.negative));
  const segments = segmentDiffs(current, candidate);
  const fields: FieldDiff[] = [];
  for (const [key, label, read] of PARAM_FIELDS) {
    const before = read(current), after = read(candidate);
    if (before === after) continue;
    fields.push({ label, before: before || '—', after: after || '—', seed: key === 'seed' });
  }
  const changed = [...prompt, ...negative].some(item => item.kind !== 'same')
    || segments.some(item => item.kind !== 'same')
    || fields.length > 0;
  // 分段是按记录里的 fields 快照比的；实际发出的提示词改过、快照没跟上时（抽卡只换了画师串权重，
  // 保存的 fields 还是抽卡前那串），分段会全「不变」，差异必须由整串提示词这一行兜住。
  const promptOnly = prompt.some(item => item.kind !== 'same')
    && !segments.some(item => item.kind !== 'same');
  return { prompt, negative, segments, fields, promptOnly, changed };
}
