// 历史记录「实测扣费」显示口径（唯一实现）：GenResult 卡片角标与 ImagePreview 底栏共用。
// 规则：只有「同账户生成前后的余额差」且不超过本次理论扣费上限时才算实测扣费；
// 中转站上游账号池切换、其它消费或接口瞬时异常会让余额跳变（例如单张 1MP 被记 7103），
// 这类数值不能当成本次扣费展示，单独标成「余额异动」。
// 边界见 docs/ARCHITECTURE.md「生图页 · 计费与扣费口径」。

export type HistoryCost = {
  kind: 'measured' | 'anomaly';
  /** 可信的实测扣费（订阅免费/抵扣时可为 0） */
  measured: number | null;
  /** 前后余额差，但不可能是本次扣费（余额跳变） */
  anomaly: number | null;
  before: number | null;
  after: number | null;
  estimate: number | null;
  title: string;
};

const num = (value: any): number | null => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const imageCount = (rec: any): number => {
  const raw = Number(rec?.images?.length ?? rec?.params?.count ?? rec?.params?.batchCount ?? 1);
  return Number.isFinite(raw) && raw > 0 ? Math.min(100, Math.round(raw)) : 1;
};

/** 单次生成的理论扣费上限：单张公式硬顶 140 Anlas，再给出余量。超过它一定不是本次扣费。 */
export function costCeiling(rec: any): number {
  return Math.max(200, 160 * imageCount(rec));
}

export function historyCost(rec: any): HistoryCost | null {
  const cost = rec?.cost;
  if (!cost || typeof cost !== 'object') return null;
  const before = num(cost.before);
  const after = num(cost.after);
  const estimate = num(cost.estimate);
  const measuredRaw = num(cost.anlas);
  const anomalyRaw = num(cost.anomaly);
  const ceiling = costCeiling(rec);
  // 新记录：主进程已按上限判过，anlas 为空且 anomaly 有值即跳变。
  // 旧记录：没有 anomaly 字段，历史数据里混进过 7103 / 8826 这类明显超过上限的「实测」，这里兜底识别。
  let anomaly = anomalyRaw;
  let measured = measuredRaw;
  if (measured != null && measured > ceiling) { anomaly = measured; measured = null; }
  if (measured == null && anomaly == null) return null;
  if (measured != null) {
    const range = before != null && after != null ? `：${before} → ${after}` : '';
    return {
      kind: 'measured', measured, anomaly: null, before, after, estimate,
      title: `本次实测扣费 ${measured} Anlas（同账户生成前后余额差${range}）${estimate != null ? `；本地预估约 ${estimate} Anlas` : ''}`,
    };
  }
  const jump = anomaly as number;
  const range = before != null && after != null ? `${before} → ${after}` : `−${jump}`;
  return {
    kind: 'anomaly', measured: null, anomaly: jump, before, after, estimate,
    title: `生成前后余额读数相差 ${jump} Anlas（${range}），但这次只出了 ${imageCount(rec)} 张图，超过单次理论上限 ${ceiling} Anlas：`
      + '这是余额读数跳变（常见于中转站上游账号池切换或接口瞬时异常），不是本次扣费；真实扣费以 NovelAI / 中转平台账单为准。',
  };
}
