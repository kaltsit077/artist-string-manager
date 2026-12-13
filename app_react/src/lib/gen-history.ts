import { getApi } from './api';
import { notifyHistoryChanged } from './history-bus';

/** 一条「删哪张图」的意图：记录号 + 这张图的相对路径。 */
export type HistoryImageTarget = { recordId: any; file: string };

/**
 * 历史里「删除图片」只有这一份实现：生图「历史与素材」右键、历史页卡片按钮（单张）
 * 与历史页的多选批量删除（多张）都走它，`deleteHistoryImage` 只是单元素调用。
 *
 * 记录的图片列表是 `files: string[]`（读取时由主进程展开成 `images`），`params.seeds` 与它按下标对齐：
 * 删图必须两边同时摘掉同一位置（从后往前删，下标才不会漂），否则后面每张图的种子都会错位。
 *
 * 两种落法按「这一条记录是不是整条被选中」区分，而不是按张数逐张判断：
 * - 整条的所有图片都在这次删除里 → 整条置 `trashed`，文件保持不动，回收站里还能完整恢复；
 * - 只删其中一部分 → 这些文件移进回收站目录，记录保留其余图片。
 *
 * 为什么不是「逐张调用」：一条 3 张图的记录里删 2 张，串行会先删 1 张、再遇到「只剩 1 张」而整条进回收站，
 * 剩下那张没被选中的图仍留在磁盘上、界面里却整条消失。按整条命中判断，剩下的图照常保留。
 *
 * 返回新的历史列表（调用方 setState 即可）；没有任何图片被删中时原样返回、不写盘。
 */
export async function deleteHistoryImages(records: any[], targets: HistoryImageTarget[]): Promise<any[]> {
  const api = getApi();
  if (!api || !Array.isArray(targets) || !targets.length) return records;

  // 按记录分组合并（同一张选两次只算一次）；不在该记录里的文件由下面的 indexOf 判定后忽略，
  // 不凭空的「删除成功」。
  const picks = new Map<string, Set<string>>();
  targets.forEach(target => {
    const id = String(target?.recordId ?? '');
    const file = String(target?.file ?? '');
    if (!id || !file) return;
    const set = picks.get(id) ?? new Set<string>();
    set.add(file);
    picks.set(id, set);
  });
  if (!picks.size) return records;

  const trashing: string[] = [];
  let changed = false;
  const next = records.map(rec => {
    const pick = picks.get(String(rec?.id ?? ''));
    if (!pick) return rec;
    const files = Array.isArray(rec.files) ? (rec.files as string[]) : [];
    const hit = files.filter(file => pick.has(file));
    if (!hit.length) return rec;
    changed = true;
    // 整条都被选中：连记录一起移入回收站（文件不动），与单图记录的原有语义一致。
    if (hit.length >= files.length) return { ...rec, trashed: true };

    const nextFiles = [...files];
    const nextSeeds = Array.isArray(rec.params?.seeds) ? [...rec.params.seeds] : [];
    for (let i = files.length - 1; i >= 0; i -= 1) {
      if (!pick.has(files[i])) continue;
      nextFiles.splice(i, 1);
      if (i < nextSeeds.length) nextSeeds.splice(i, 1);
      trashing.push(files[i]);
    }
    return {
      ...rec,
      files: nextFiles,
      params: { ...rec.params, seeds: nextSeeds },
      // 界面上的卡片与预览读的是 `images`（读取时由主进程按 files 展开），这里同步摘掉同一批，
      // 否则文件已经移走、界面还挂着打不开的图。
      images: Array.isArray(rec.images) ? rec.images.filter((img: any) => !pick.has(String(img?.file ?? ''))) : rec.images
    };
  });
  if (!changed) return records;

  // 文件移动放在写盘之前：移失败时列表还保持原样，下次刷新能看到真实结果。
  if (trashing.length) {
    if (typeof api.trashImagesMany === 'function') await api.trashImagesMany(trashing);
    else for (const rel of trashing) await api.trashImages(rel);
  }
  await api.genSaveHistory(next);
  notifyHistoryChanged();
  return next;
}

/** 删除一张图：单元素调用 `deleteHistoryImages`，规则只有那一份。 */
export async function deleteHistoryImage(records: any[], recordId: any, file: string): Promise<any[]> {
  return deleteHistoryImages(records, [{ recordId, file }]);
}

/** 这张图删掉后记录还剩几张（用于文案与「是否整条进回收站」的判断）。 */
export function imageCountOf(record: any): number {
  return Array.isArray(record?.files) ? record.files.length : 0;
}
