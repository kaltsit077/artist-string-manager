// 文本归一化 key：大小写、下划线、前后与重复空格都不算差异。
// 阶段 7 去重 C1：原 prompt-parser 的 normalizeTextKey 与 tag-dictionary 的 normalizeKey
// 逐字相同，这里收敛为唯一实现；两个模块各自保留原导出名，行为不变。

export function normalizeTextKey(text: unknown): string {
  return String(text || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

// 语义别名：词典侧历史上叫 normalizeKey，保留以便调用点不改名。
export const normalizeKey = normalizeTextKey;
