import { removeHistoryImages } from './gen-history-store';

/** 一条「删哪张图」的意图：记录号 + 这张图的相对路径。 */
export type HistoryImageTarget = { recordId: any; file: string };

/**
 * 历史里「删除图片」只有这一份实现：生图「历史与素材」右键、历史页卡片按钮（单张）
 * 与历史页的多选批量删除（多张）都走它，`deleteHistoryImage` 只是单元素调用。
 *
 * 记录的图片列表是 `files: string[]`（读取时由主进程展开成 `images`），`params.seeds` 与它按下标对齐：
 * 删图必须两边同时摘掉同一位置，否则后面每张图的种子都会错位。
 * 两种落法按「这一条记录是不是整条被选中」区分：
 * - 整条的所有图片都在这次删除里 → 整条置 `trashed`，文件保持不动，回收站里还能完整恢复；
 * - 只删其中一部分 → 这些文件移进回收站目录，记录保留其余图片。
 *
 * 实际读写由共享历史 store 乐观完成，主进程一次写盘（gen:history-remove-images）；
 * 本模块只保留调用方共用的参数整形与数量判定。
 */
export async function deleteHistoryImages(targets: HistoryImageTarget[]): Promise<void> {
  const list = (Array.isArray(targets) ? targets : [])
    .map(target => ({ id: String(target?.recordId ?? ''), file: String(target?.file ?? '') }))
    .filter(item => item.id && item.file);
  if (!list.length) return;
  await removeHistoryImages(list);
}

/** 删除一张图：单元素调用 `deleteHistoryImages`，规则只有那一份。 */
export async function deleteHistoryImage(recordId: any, file: string): Promise<void> {
  return deleteHistoryImages([{ recordId, file }]);
}

/** 这张图删掉后记录还剩几张（用于文案与「是否整条进回收站」判定）。 */
export function imageCountOf(record: any): number {
  return Array.isArray(record?.files) ? record.files.length : 0;
}
