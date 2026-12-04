// 生图历史的关系结构：一条作品线 = 一棵以版本为节点的树。
//
// 表结构（JSON 文件里没有真正的表，这里用字段约束表达同样的关系）：
//   version  { id(主键), workId(所属作品), parentId(父版本, null=根),
//              number(作品内第几版), branchId(分支首版 id), branchNumber(0=主线),
//              operation(这一版怎么来的) }
// 作品的元信息（名字、封面、分支重命名）暂不单独建表：名字取根版本的提示词摘要，
// 封面取根的首图，分支名由 branchNumber 派生。少一张表就少一处同步。
//
// 纯函数，不依赖 Electron / 文件系统，供 main.ts 与单测共用。
// 规则与 NovelAI Prompt Studio 的 append() 对齐：
//   - 父版没有子版 → 继承父版的 branchId / branchNumber，线继续长；
//   - 父版已有子版 → 新版本自己当 branchId，branchNumber 取作品内下一个；
//   - number 始终作品内 last+1，不分分支（允许空洞，不重排）。
// 与它不同的是：不建 work_sequences（记录量小，直接扫），不做软删除，
// 作品不单独建表，删根时把子树提升为独立作品。

export const OPERATION_KINDS = [
  'generate', 'img2img', 'inpaint', 'outpaint', 'upscale', 'enhance', 'variations'
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export interface ImageOperation {
  kind: OperationKind;
  /** 重绘框 / 蒙版 / 强度这些按需挂在这里，结构不固定。 */
  [key: string]: unknown;
}

export interface LineageFields {
  workId: string;
  parentId: string | null;
  number: number;
  branchId: string;
  branchNumber: number;
  operation: ImageOperation;
}

type Rec = Record<string, any>;

export const MAIN_BRANCH = 0;

const isKind = (value: any): value is OperationKind =>
  OPERATION_KINDS.includes(value as OperationKind);

const positive = (value: any): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const nonNegative = (value: any): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

function rootOf(map: Map<string, Rec>, id: string): string {
  // 沿 parent 链走到顶，顺手处理环（环在规范化阶段会被打断，这里兜底）。
  const seen = new Set<string>();
  let cursor = id;
  for (;;) {
    const rec = map.get(cursor);
    if (!rec || !rec.parentId || seen.has(cursor)) return cursor;
    seen.add(cursor);
    cursor = rec.parentId;
  }
}

export function childrenOf(history: Rec[], parentId: string): Rec[] {
  return history.filter(rec => rec.parentId === parentId);
}

export function workOf(history: Rec[], workId: string): Rec[] {
  return history
    .filter(rec => rec.workId === workId)
    .sort((a, b) => positive(a.number) - positive(b.number));
}

/** 含自己与所有后代，按 number 升序。 */
export function descendantsOf(history: Rec[], id: string): Rec[] {
  const out: Rec[] = [];
  const queue = [id];
  const seen = new Set<string>();
  while (queue.length) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const rec = history.find(item => item.id === current);
    if (rec) out.push(rec);
    for (const child of childrenOf(history, current)) queue.push(String(child.id));
  }
  return out.sort((a, b) => positive(a.number) - positive(b.number));
}

/**
 * 规范化整份历史：补齐关系字段、修复悬空 parent、打断环、消除重号。
 * 幂等：第二次调用不会再改任何东西（migrated 为 false）。
 */
export function normalizeHistory(input: any[]): { list: Rec[]; migrated: boolean } {
  const list: Rec[] = (Array.isArray(input) ? input : [])
    .filter(item => item && typeof item === 'object')
    .map(item => ({ ...item }));
  let migrated = false;
  const touch = () => { migrated = true; };

  // 第一遍：主键与父指针
  list.forEach((rec, index) => {
    if (!rec.id) { rec.id = `rec-${index + 1}`; touch(); }
    rec.id = String(rec.id);
    if (rec.parentId != null) rec.parentId = String(rec.parentId);
    else if (rec.parentId !== null) { rec.parentId = null; touch(); }
  });
  const byId = new Map(list.map(rec => [String(rec.id), rec]));

  // 第二遍：父指针必须指向存在的记录，且不能成环
  for (const rec of list) {
    if (!rec.parentId) continue;
    if (!byId.has(rec.parentId) || rec.parentId === rec.id) {
      rec.parentId = null;
      touch();
      continue;
    }
    const seen = new Set<string>([rec.id]);
    let cursor: string | null = rec.parentId;
    while (cursor) {
      if (seen.has(cursor)) { rec.parentId = null; touch(); break; }
      seen.add(cursor);
      const parent = byId.get(cursor);
      cursor = parent?.parentId || null;
    }
  }

  // 第三遍：workId 归到真正的根（老数据没有这个字段，一律以自己为根）
  const rootMemo = new Map<string, string>();
  for (const rec of list) {
    if (!rootMemo.has(rec.id)) rootMemo.set(rec.id, rootOf(byId, rec.id));
    const root = rootMemo.get(rec.id)!;
    if (rec.workId !== root) { rec.workId = root; touch(); }
  }

  // 第四遍：分支归属。缺省时沿父链取第一个祖先当分支首版。
  for (const rec of list) {
    if (!rec.parentId) {
      if (rec.branchId !== rec.id) { rec.branchId = rec.id; touch(); }
      if (rec.branchNumber !== MAIN_BRANCH) { rec.branchNumber = MAIN_BRANCH; touch(); }
      continue;
    }
    const parent = byId.get(rec.parentId)!;
    if (!rec.branchId || !byId.has(String(rec.branchId))) {
      rec.branchId = parent.branchId || parent.id;
      touch();
    } else rec.branchId = String(rec.branchId);
    const branchNumber = nonNegative(rec.branchNumber);
    if (branchNumber !== rec.branchNumber) { rec.branchNumber = branchNumber; touch(); }
  }

  // 第五遍：编号。同一条作品里必须唯一且大于 0，重号按出现顺序补到末尾。
  const numbers = new Map<string, Set<number>>();
  const maxNumber = new Map<string, number>();
  for (const rec of list) {
    const work = String(rec.workId);
    if (!numbers.has(work)) { numbers.set(work, new Set()); maxNumber.set(work, 0); }
    const used = numbers.get(work)!;
    let number = positive(rec.number);
    if (!number || used.has(number)) {
      number = (maxNumber.get(work) || 0) + 1;
      while (used.has(number)) number += 1;
      touch();
    }
    rec.number = number;
    used.add(number);
    maxNumber.set(work, Math.max(maxNumber.get(work) || 0, number));
  }

  // 第六遍：操作类型。老记录按当时的参数推断，别一律写成 generate。
  for (const rec of list) {
    const kind = rec.operation && typeof rec.operation === 'object' ? rec.operation.kind : '';
    if (isKind(kind)) {
      if (rec.operation.kind === kind) continue;
    }
    const guessed: OperationKind = rec.reference ? 'img2img' : 'generate';
    rec.operation = { ...(rec.operation && typeof rec.operation === 'object' ? rec.operation : {}), kind: guessed };
    touch();
  }

  return { list, migrated };
}

/** 给新版本算关系字段。history 需已规范化；parentId 无效时退化成新作品根。 */
export function appendLineage(
  history: Rec[],
  input: { id: string; parentId?: string | null }
): LineageFields {
  const id = String(input.id);
  const parent = input.parentId ? history.find(rec => rec.id === input.parentId) : undefined;
  const workId = parent ? String(parent.workId) : id;
  const siblings = history.filter(rec => rec.workId === workId);
  const number = siblings.reduce((max, rec) => Math.max(max, positive(rec.number)), 0) + 1;

  if (!parent) {
    return { workId, parentId: null, number, branchId: id, branchNumber: MAIN_BRANCH, operation: { kind: 'generate' } };
  }
  const siblingsOfParent = childrenOf(history, String(parent.id));
  const branchNumber = siblingsOfParent.length
    ? siblings.reduce((max, rec) => Math.max(max, nonNegative(rec.branchNumber)), 0) + 1
    : nonNegative(parent.branchNumber);
  return {
    workId,
    parentId: String(parent.id),
    number,
    branchId: siblingsOfParent.length ? id : String(parent.branchId || parent.id),
    branchNumber,
    operation: { kind: 'generate' }
  };
}

/**
 * 删一版后的关系修复：
 *   - 有父版：子版挂到祖父；若被删的是分支首版，子版接任 branchId；
 *   - 是根：每个子版提升为新作品的根，整棵子树改挂到自己名下（number 归 1 起）。
 * 返回新的列表与统计，文件删除由调用方负责。
 */
export function deleteVersion(
  history: Rec[],
  id: string
): { list: Rec[]; removed: Rec | null; reparented: number; promoted: number } {
  const target = history.find(rec => rec.id === id) || null;
  if (!target) return { list: history, removed: null, reparented: 0, promoted: 0 };
  const kids = childrenOf(history, id);
  const list = history.filter(rec => rec.id !== id);

  if (target.parentId) {
    for (const child of kids) {
      child.parentId = target.parentId;
      if (child.branchId === target.id) child.branchId = child.id;
    }
    return { list, removed: target, reparented: kids.length, promoted: 0 };
  }

  for (const child of kids) {
    const subtree = descendantsOf(list, String(child.id));
    for (const node of subtree) node.workId = String(child.id);
    child.parentId = null;
    child.number = 1;
    child.branchId = String(child.id);
    child.branchNumber = MAIN_BRANCH;
    for (const node of subtree) {
      if (!list.some(rec => rec.id === node.branchId)) node.branchId = String(child.id);
    }
  }
  return { list, removed: target, reparented: 0, promoted: kids.length };
}

/**
 * 保留策略：按作品整条保留，绝不从中间截断（截断会让子树失去祖先）。
 * list 已按新→旧排列时，先保留最新的 maxWorks 条作品，总量不超过 maxRecords；
 * 最新的那条作品无论多大都整条保留。
 */
export function trimHistory(
  history: Rec[],
  options: { maxWorks?: number; maxRecords?: number } = {}
): Rec[] {
  const maxWorks = Math.max(1, Math.floor(options.maxWorks ?? 60));
  const maxRecords = Math.max(1, Math.floor(options.maxRecords ?? 2000));
  const order: string[] = [];
  const groups = new Map<string, Rec[]>();
  for (const rec of history) {
    const work = String(rec.workId || rec.id);
    if (!groups.has(work)) { groups.set(work, []); order.push(work); }
    groups.get(work)!.push(rec);
  }
  const keep = new Set<string>();
  let count = 0;
  for (const work of order) {
    const items = groups.get(work)!;
    if (keep.size && (keep.size >= maxWorks || count + items.length > maxRecords)) break;
    keep.add(work);
    count += items.length;
  }
  return history.filter(rec => keep.has(String(rec.workId || rec.id)));
}

/** 作品列表（按最新版本时间倒序），给后续「作品 / 版本」视图用。 */
export function worksOf(history: Rec[]): Array<{
  workId: string;
  rootId: string;
  versions: number;
  branches: number;
  latestAt: string;
}> {
  const groups = new Map<string, Rec[]>();
  for (const rec of history) {
    const work = String(rec.workId || rec.id);
    if (!groups.has(work)) groups.set(work, []);
    groups.get(work)!.push(rec);
  }
  return [...groups.entries()].map(([workId, items]) => {
    const branches = new Set(items.map(rec => String(rec.branchId || rec.id)));
    const latestAt = items.reduce(
      (latest, rec) => (String(rec.createdAt || '') > latest ? String(rec.createdAt || '') : latest),
      ''
    );
    return { workId, rootId: workId, versions: items.length, branches: branches.size, latestAt };
  }).sort((a, b) => b.latestAt.localeCompare(a.latestAt));
}

/** 分支显示名：0 是主线，其余按分支号；将来有重命名就优先用名字。 */
export function branchLabel(
  branchNumber: number,
  names?: Record<string, string>,
  branchId?: string
): string {
  const named = branchId && names ? names[branchId] : '';
  if (named) return named;
  const n = nonNegative(branchNumber);
  return n === MAIN_BRANCH ? '主线' : `分支 ${n}`;
}
