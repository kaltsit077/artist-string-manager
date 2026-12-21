/** 生成历史 → 缩略图列表：漫画卡片与图片工具共用同一份整理逻辑，标签与 key 保持一致。 */
export type ComicHistoryImage = { file: string; url: string; key: string; label: string; day: string };

/** 记录日期（YYYY-MM-DD）：与生图历史、历史页同一口径，取 createdAt 前 10 位。 */
export function historyDayOf(record: any): string {
  return String(record?.createdAt || '').slice(0, 10) || '未知日期';
}

export function collectHistoryImages(history: any[]): ComicHistoryImage[] {
  return (Array.isArray(history) ? history : []).flatMap(record =>
    (record.images || []).map((item: any, index: number) => ({
      ...item,
      key: `${record.id}-${index}`,
      label: `第 ${record.number || 1} 版 · ${index + 1}`,
      day: historyDayOf(record)
    }))
  );
}
