#!/usr/bin/env node
// Effort 挡位单元验证（新增行为，不进旧等价基准）。
// 语义来源：参考实现 src/effort.test.ts 与 https://docs.novelai.net/en/image/effort/
//   - Medium 仅对 V5 Full（含 inpainting）生效：换专用模型 + 14 步 + k_euler_ancestral + 清空负向词
//   - High 原样透传；其余模型透传（只归一 effort 字段）
//   - buildPayload 本身不受 effort 影响（等价基准 117 项保持零漂移）
// 用法：先 npm run build，再 node scripts/verify-effort.cjs
'use strict';
const assert = require('node:assert/strict');
const nai = require('../dist-electron/lib/nai-api.js');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${e.message.split('\n')[0]}`); }
};

check('Medium：V5 Full → 专用模型 + 14 步 + k_euler_ancestral + 清空负向词', () => {
  const out = nai.applyEffort({
    model: 'nai-diffusion-5-full', effort: 'medium',
    steps: 37, sampler: 'k_euler', negative: 'keep my UC', cfg: 5, seed: 42, count: 2
  });
  assert.equal(out.model, 'nai-diffusion-5-full-medium');
  assert.equal(out.steps, 14);
  assert.equal(out.sampler, 'k_euler_ancestral');
  assert.equal(out.negative, '');
  assert.equal(out.effort, 'medium');
  // 不相关参数保持不动
  assert.equal(out.seed, 42);
  assert.equal(out.count, 2);
});

check('High：全部参数原样保留', () => {
  const input = { model: 'nai-diffusion-5-full', effort: 'high', steps: 37, sampler: 'k_euler', negative: 'keep my UC' };
  const out = nai.applyEffort(input);
  assert.equal(out.steps, 37);
  assert.equal(out.sampler, 'k_euler');
  assert.equal(out.negative, 'keep my UC');
  assert.equal(out.effort, 'high');
});

check('未传 effort → 归一为 high 且不改参数', () => {
  const out = nai.applyEffort({ model: 'nai-diffusion-5-full', steps: 28 });
  assert.equal(out.effort, 'high');
  assert.equal(out.steps, 28);
});

check('不支持的模型（V4.5）传 Medium → 参数透传', () => {
  const out = nai.applyEffort({ model: 'nai-diffusion-4-5-full', effort: 'medium', steps: 23 });
  assert.equal(out.model, 'nai-diffusion-4-5-full');
  assert.equal(out.steps, 23);
  assert.equal(out.effort, 'medium');
});

check('V5 inpainting：Medium → medium-inpainting 模型', () => {
  const out = nai.applyEffort({ model: 'nai-diffusion-5-full-inpainting', effort: 'medium' });
  assert.equal(out.model, 'nai-diffusion-5-full-medium-inpainting');
});

check('buildPayload 不感知 effort（等价基准零漂移守卫）', () => {
  const base = { model: 'nai-diffusion-5-full', width: 832, height: 1216, steps: 28, scale: 5, seed: 1, count: 1, sampler: 'k_euler', negative: 'lowres' };
  assert.deepEqual(nai.buildPayload(base), nai.buildPayload({ ...base, effort: 'medium' }));
});

check('normalizeEffort：非法值一律 high', () => {
  assert.equal(nai.normalizeEffort(undefined), 'high');
  assert.equal(nai.normalizeEffort('Medium'), 'high');
  assert.equal(nai.normalizeEffort('medium'), 'medium');
});

console.log(`\nVERIFY_EFFORT: ${fail ? 'FAIL' : 'PASS'} (${pass}/${pass + fail})`);
process.exit(fail ? 1 : 0);
