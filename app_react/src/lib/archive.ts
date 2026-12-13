// 归档关联的单一写入点：生成记录是源头，卡片只留只读来路标记。
// 生成页与历史页都调这里，避免两处各写一遍 history 读改存。

import { getApi } from './api';
import { notifyHistoryChanged } from './history-bus';
import type { ArchiveRecord } from '../types';

/** 把归档关联挂到指定生成记录上；返回是否命中该记录。 */
export async function attachArchive(recordId: string, archive: ArchiveRecord): Promise<boolean> {
  const api = getApi();
  if (!api) return false;
  const list = await api.genHistory();
  if (!Array.isArray(list)) return false;
  const at = list.findIndex(rec => String(rec?.id) === String(recordId));
  if (at < 0) return false;
  const next = list.map((rec, index) => (index === at ? { ...rec, archive } : rec));
  await api.genSaveHistory(next);
  notifyHistoryChanged();
  return true;
}

/** 取一条记录的归档关联（老记录没有就返回 null）。 */
export function archiveOf(record: any): ArchiveRecord | null {
  const value = record?.archive;
  if (!value || typeof value !== 'object') return null;
  return value as ArchiveRecord;
}
