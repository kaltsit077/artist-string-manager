// 版本线的只读视图模型：差异由两版快照现算，分支按 branchId 归行。
// 不改动 data/generate/history.json 的结构，只供界面展示。

import { countTags } from './format';

type Rec = any;

const PARAM_LABELS: Array<[string, string]> = [
  ['model', '模型'], ['steps', '步数'], ['scale', 'CFG'], ['sampler', '采样器'],
  ['seed', '种子'], ['width', '宽'], ['height', '高'], ['strength', '强度'], ['noise', '噪声']
];

const text = (value: any) => String(value ?? '').trim();

export function versionDiff(before: Rec | null, after: Rec): string[] {
  if (!before) return ['新建作品'];
  const out: string[] = [];
  const beforePrompt = text(before.prompt), afterPrompt = text(after.prompt);
  if (beforePrompt !== afterPrompt) {
    const delta = countTags(afterPrompt) - countTags(beforePrompt);
    out.push(`提示词 ${delta >= 0 ? '+' : ''}${delta} 词条`);
  }
  for (const [key, label] of PARAM_LABELS) {
    const a = text(before.params?.[key]), b = text(after.params?.[key]);
    if (a !== b) out.push(`${label} ${a || '—'} → ${b || '—'}`);
  }
  const aCount = (before.images || before.files || []).length;
  const bCount = (after.images || after.files || []).length;
  if (aCount !== bCount) out.push(`张数 ${aCount} → ${bCount}`);
  if (!out.length) out.push('仅延续，无参数变化');
  return out;
}

export type BranchRow = { id: string; label: string; versions: Rec[]; parentId: string | null };
export type WorkView = { workId: string; root: Rec; branches: BranchRow[] };

export function workOf(history: Rec[], workId: string): Rec[] {
  return history.filter(rec => String(rec.workId || rec.id) === workId)
    .sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
}

export function buildWork(history: Rec[], workId: string): WorkView | null {
  const versions = workOf(history, workId);
  if (!versions.length) return null;
  const root = versions.find(rec => !rec.parentId) || versions[0];
  const map = new Map<string, Rec[]>();
  for (const rec of versions) {
    const id = String(rec.branchId || rec.id);
    if (!map.has(id)) map.set(id, []);
    map.get(id)!.push(rec);
  }
  const branches: BranchRow[] = [...map].map(([id, list]) => {
    const first = list[0];
    const branchNumber = Number(first.branchNumber || 0);
    return {
      id,
      label: branchNumber === 0 ? '主线' : `分支 ${branchNumber}`,
      versions: list.sort((a, b) => Number(a.number || 0) - Number(b.number || 0)),
      parentId: first.parentId ? String(first.parentId) : null
    };
  });
  branches.sort((a, b) => Number(a.versions[0]?.number || 0) - Number(b.versions[0]?.number || 0));
  return { workId: String(root.id), root, branches };
}

export function worksOf(history: Rec[]): Array<{ workId: string; root: Rec; versions: number }> {
  const map = new Map<string, Rec[]>();
  for (const rec of history) {
    const key = String(rec.workId || rec.id);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(rec);
  }
  return [...map].map(([workId, list]) => ({
    workId,
    root: list.find(rec => !rec.parentId) || list[0],
    versions: list.length
  })).sort((a, b) => String(b.root.createdAt || '').localeCompare(String(a.root.createdAt || '')));
}
