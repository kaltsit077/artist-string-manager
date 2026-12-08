// 回填前对比：只读两份生成快照，给出逐词提示词差异与参数变化。
// 纯函数，不依赖 React / Electron；verify-quick.cjs 直接转译执行。

export type TokenDiff = { text: string; kind: 'same' | 'added' | 'removed' };
export type FieldDiff = { label: string; before: string; after: string; seed?: boolean };
export type BackfillDiff = {
  prompt: TokenDiff[];
  negative: TokenDiff[];
  fields: FieldDiff[];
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
  const fields: FieldDiff[] = [];
  for (const [key, label, read] of PARAM_FIELDS) {
    const before = read(current), after = read(candidate);
    if (before === after) continue;
    fields.push({ label, before: before || '—', after: after || '—', seed: key === 'seed' });
  }
  const changed = [...prompt, ...negative].some(item => item.kind !== 'same') || fields.length > 0;
  return { prompt, negative, fields, changed };
}
