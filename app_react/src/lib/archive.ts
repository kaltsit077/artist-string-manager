// 归档关联的单一写入点：生成记录是源头，卡片只留只读来路标记。
// 生成页与历史页都调这里，避免两处各写一遍 history 读改存。
// 写入走共享历史 store 的乐观 patch（单条、单次写盘），不再整表读完再整表回写。

import { patchHistoryArchive } from './gen-history-store';
import type { ArchiveRecord } from '../types';

/** 把归档关联挂到指定生成记录上；返回是否命中该记录。 */
export async function attachArchive(recordId: string, archive: ArchiveRecord): Promise<boolean> {
  return patchHistoryArchive(recordId, archive);
}

/** 取一条记录的归档关联（老记录没有就返回 null）。 */
export function archiveOf(record: any): ArchiveRecord | null {
  const value = record?.archive;
  if (!value || typeof value !== 'object') return null;
  return value as ArchiveRecord;
}
