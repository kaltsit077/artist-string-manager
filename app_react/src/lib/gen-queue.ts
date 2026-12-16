// 生图队列的纯逻辑：任务快照、列表文案、错误判定、版本线接续与进度统计。
// 不碰 DOM / React / IPC：调度与暂停由 GenView 负责，这里只放可单测的规则。

export type GenQueueJob = {
  id: string;
  /** 队列里的标题：提示词前若干字。 */
  label: string;
  /** 副标题：张数 · 模型 · 时间（必要时带「负面 / 参考图」）。 */
  meta: string;
  /** 快照时的提示词正文（只用于展示与定位任务）。 */
  prompt: string;
  count: number;
  model: string;
  createdAt: number;
  /** 点击时定格的 gen:run 载荷：提示词、负面、参数、分段、参考图、接续点都按当时的状态。 */
  payload: Record<string, any>;
};

export const PROMPT_LABEL_MAX = 56;

/** 把提示词压成一行做队列标题：折叠空白，超长截断。 */
export function promptPreview(text: any, max = PROMPT_LABEL_MAX): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '（空提示词）';
  const limit = Math.max(8, Math.round(Number(max) || PROMPT_LABEL_MAX));
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}

/** 队列行里的时间（HH:MM，24 小时制）。 */
export function clockText(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 把「点击那一刻」的 gen:run 载荷定格成一个队列任务。
 * payload 原样保存（调用方已经带了 prompt / negative / 参数 / 分段 / 参考图 / 接续点），
 * 之后界面上的滑杆、提示词怎么改都不影响已经排队的任务。
 */
export function makeGenQueueJob(
  payload: Record<string, any>,
  extra: { modelLabel?: string; now?: number; random?: () => number } = {}
): GenQueueJob {
  const now = Number.isFinite(Number(extra.now)) ? Number(extra.now) : Date.now();
  const count = Math.max(1, Math.round(Number(payload?.batchCount) || 1));
  const model = String(payload?.model || '');
  const prompt = String(payload?.prompt || '');
  const rand = typeof extra.random === 'function' ? extra.random : Math.random;
  const id = `job-${now}-${Math.floor(rand() * 1e9).toString(36)}`;
  const metaParts = [count > 1 ? `${count} 张` : '1 张', String(extra.modelLabel || model || '默认模型')];
  if (String(payload?.negative || '').trim()) metaParts.push('负面');
  if (payload?.image) metaParts.push('参考图');
  const clock = clockText(now);
  if (clock) metaParts.push(clock);
  return {
    id,
    label: promptPreview(prompt),
    meta: metaParts.join(' · '),
    prompt,
    count,
    model,
    createdAt: now,
    payload
  };
}

/** 主进程的互斥提示：AI 授权生图 / 抽卡正在跑时，队列任务要等锁释放再重试，不算失败。 */
export function isBusyGenerationError(message: any): boolean {
  return /上一张还在生成/.test(String(message || ''));
}

/** 确定性错误：同一把 Key / 同一个空提示词，下一个队列任务同样会失败，直接清空排队。 */
export function isFatalGenerationError(message: any): boolean {
  const text = String(message || '');
  return /还没有设置 API Key|先在「账户管理」里添加|提示词不能为空|返回 401|返回 403|Unauthorized|Forbidden/i.test(text);
}

/** 主进程取消当前生成时抛出的哨兵文案。 */
export function isStoppedMessage(message: any): boolean {
  return /已停止生成/.test(String(message || ''));
}

/**
 * 队列里后续任务统一改接到刚生成的这一版：排队 = 连点「生成」，
 * 前一版出完后下一版自然接在它后面（新开线也是一样：第一版出完，接续点就落到它身上）。
 */
export function inheritLineage(jobs: GenQueueJob[], newRecordId: string): GenQueueJob[] {
  const id = String(newRecordId || '');
  if (!id) return jobs;
  let changed = false;
  const next = jobs.map(job => {
    if (job.payload?.parentId === id) return job;
    changed = true;
    return { ...job, payload: { ...job.payload, parentId: id } };
  });
  return changed ? next : jobs;
}

/** 队列面板的进度口径：完成 + 失败算已结束；正在跑的与等待中的算未完成。 */
export function queueProgress(stats: { done: number; failed: number }, waiting: number, hasCurrent: boolean) {
  const done = Math.max(0, Math.round(Number(stats?.done) || 0));
  const failed = Math.max(0, Math.round(Number(stats?.failed) || 0));
  const wait = Math.max(0, Math.round(Number(waiting) || 0));
  const running = hasCurrent ? 1 : 0;
  const total = done + failed + wait + running;
  const finished = done + failed;
  const pct = total > 0 ? Math.min(100, Math.round((finished / total) * 100)) : 0;
  return { done, failed, waiting: wait, running, total, finished, pct };
}
