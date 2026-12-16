#!/usr/bin/env node
// 生图队列纯逻辑（src/lib/gen-queue.ts）的确定性子测：直接转译后在内存里跑。
// 用法：node scripts/verify-queue.cjs（不依赖 build、不碰 data、不联网）
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'gen-queue.ts'), 'utf8');
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const mod = { exports: {} };
new Function('exports', 'module', js)(mod.exports, mod);
const {
  PROMPT_LABEL_MAX, promptPreview, clockText, makeGenQueueJob,
  isBusyGenerationError, isFatalGenerationError, isStoppedMessage,
  inheritLineage, queueProgress
} = mod.exports;

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${String(e.message).split('\n')[0]}`); }
};

check('提示词标题：折叠空白、超长截断、空提示词有兜底', () => {
  assert.equal(promptPreview('  1girl,\n  smile ,  '), '1girl, smile ,');
  const long = 'a'.repeat(PROMPT_LABEL_MAX + 10);
  assert.equal(promptPreview(long), `${'a'.repeat(PROMPT_LABEL_MAX)}…`);
  assert.equal(promptPreview(long).length, PROMPT_LABEL_MAX + 1);
  assert.equal(promptPreview(''), '（空提示词）');
  assert.equal(promptPreview('x'.repeat(20), 10), `${'x'.repeat(10)}…`);
});

check('队列行时间：HH:MM，非法时间给空串', () => {
  const stamp = new Date(2026, 11, 17, 9, 5, 0).getTime();
  assert.equal(clockText(stamp), '09:05');
  assert.equal(clockText(NaN), '');
});

check('任务快照：定格当时的载荷，改界面参数不影响已排队任务', () => {
  const payload = {
    prompt: '1girl, red hair', negative: 'lowres', model: 'nai-diffusion-5-full',
    batchCount: 3, image: 'data:image/png;base64,xxx', parentId: 'rec-1',
    steps: 20, seed: 123
  };
  const job = makeGenQueueJob(payload, {
    modelLabel: 'V5 Full（最新）', now: new Date(2026, 11, 17, 9, 5).getTime(), random: () => 0.5
  });
  assert.equal(job.payload, payload, 'payload 应原样保存引用（调用方负责不复用）');
  assert.equal(job.count, 3);
  assert.equal(job.model, 'nai-diffusion-5-full');
  assert.equal(job.label, '1girl, red hair');
  assert.equal(job.meta, '3 张 · V5 Full（最新） · 负面 · 参考图 · 09:05');
  assert.equal(job.id, `job-${new Date(2026, 11, 17, 9, 5).getTime()}-${Math.floor(0.5 * 1e9).toString(36)}`);
  // 之后改原数值也不影响任务里的张数
  payload.batchCount = 1;
  assert.equal(job.count, 3);
});

check('任务快照：单张/无模型/缺 batchCount 的兜底', () => {
  const job = makeGenQueueJob({ prompt: 'solo' }, { now: new Date(2026, 11, 17, 14, 0).getTime(), random: () => 0 });
  assert.equal(job.count, 1);
  assert.equal(job.model, '');
  assert.equal(job.meta, '1 张 · 默认模型 · 14:00');
  assert.equal(makeGenQueueJob({ prompt: 'a', batchCount: 0 }, { now: 1 }).count, 1);
  assert.equal(makeGenQueueJob({ prompt: 'a', batchCount: -4 }, { now: 1 }).count, 1);
  assert.equal(makeGenQueueJob({ prompt: 'a', batchCount: 2.6 }, { now: 1 }).count, 3);
});

check('错误判定：互斥忙等 / 确定性错误 / 停止哨兵', () => {
  assert.equal(isBusyGenerationError('上一张还在生成，稍等一下'), true);
  assert.equal(isBusyGenerationError('NovelAI 返回 401：bad key'), false);
  assert.equal(isFatalGenerationError('先在「账户管理」里添加 NovelAI API Key'), true);
  assert.equal(isFatalGenerationError('还没有设置 API Key'), true);
  assert.equal(isFatalGenerationError('提示词不能为空'), true);
  assert.equal(isFatalGenerationError('NovelAI 返回 401：Unauthorized'), true);
  assert.equal(isFatalGenerationError('NovelAI 返回 403：Forbidden'), true);
  assert.equal(isFatalGenerationError('连接 NovelAI 失败（ECONNRESET）'), false);
  assert.equal(isFatalGenerationError('NovelAI 返回 500'), false);
  assert.equal(isStoppedMessage('已停止生成'), true);
  assert.equal(isStoppedMessage('NovelAI 返回 500'), false);
});

check('版本线接续：排队 = 连点生成，后续任务都改接到刚生成的版本', () => {
  const jobs = [
    { ...makeGenQueueJob({ prompt: 'a', parentId: 'old' }, { now: 1 }) },
    { ...makeGenQueueJob({ prompt: 'b' }, { now: 2 }) },
    { ...makeGenQueueJob({ prompt: 'c', parentId: 'old' }, { now: 3 }) }
  ];
  const snapshot = JSON.stringify(jobs);
  const next = inheritLineage(jobs, 'new-id');
  assert.equal(next[0].payload.parentId, 'new-id');
  assert.equal(next[1].payload.parentId, 'new-id');
  assert.equal(next[2].payload.parentId, 'new-id');
  // 不改原数组与原载荷（每条任务独立载荷，避免共用引用）
  assert.equal(JSON.stringify(jobs), snapshot);
  assert.notEqual(next[0].payload, jobs[0].payload);
  // 已经是这个版本或空 id 时原样返回同一个数组（不触发多余重渲染）
  assert.equal(inheritLineage(next, 'new-id'), next);
  assert.equal(inheritLineage(jobs, ''), jobs);
});

check('进度口径：完成 + 失败计入已结束，当前任务与等待都算未完成', () => {
  assert.deepEqual(queueProgress({ done: 2, failed: 1 }, 1, true), {
    done: 2, failed: 1, waiting: 1, running: 1, total: 5, finished: 3, pct: 60
  });
  assert.deepEqual(queueProgress({ done: 0, failed: 0 }, 0, false), {
    done: 0, failed: 0, waiting: 0, running: 0, total: 0, finished: 0, pct: 0
  });
  assert.equal(queueProgress({ done: 1, failed: 0 }, 1, false).total, 2);
  assert.equal(queueProgress({ done: -3, failed: 'x' }, -1, true).pct, 0);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
