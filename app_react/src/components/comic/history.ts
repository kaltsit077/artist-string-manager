/** 生成历史 → 缩略图列表：漫画卡片与图片文字编辑共用同一份整理逻辑，标签与 key 保持一致。 */
export type ComicHistoryImage = { file: string; url: string; key: string; label: string };

export function collectHistoryImages(history: any[]): ComicHistoryImage[] {
  return (Array.isArray(history) ? history : []).flatMap(record =>
    (record.images || []).map((item: any, index: number) => ({
      ...item,
      key: `${record.id}-${index}`,
      label: `第 ${record.number || 1} 版 · ${index + 1}`
    }))
  );
}
