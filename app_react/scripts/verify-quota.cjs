#!/usr/bin/env node
// 定点验证：按订阅余额换算剩余可生成张数 + 逐张进度事件的通道契约。
// 用法：先 npm run build，再 node scripts/verify-quota.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const extras = require('../dist-electron/lib/gen-extras.js');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${e.message.split('\n')[0]}`); }
};
const base = {
  model: 'nai-diffusion-5-full', width: 1024, height: 1024,
  steps: 14, count: 1, action: 'generate', effort: 'high'
};

check('有余额时按当前单张成本换算还能生成几张', () => {
  const out = extras.estimateAnlas({ ...base, subscription: { anlas: 1000, tier: '', active: false } });
  assert.equal(out.free, false);
  assert.ok(out.amount > 0, '单张成本应大于 0');
  assert.equal(out.remainingCount, Math.floor(1000 / out.amount));
  assert.equal(out.remaining, 1000 - out.amount);
});

check('批量按平均单张成本换算，而不是拿整批费用除余额', () => {
  const out = extras.estimateAnlas({ ...base, count: 3, subscription: { anlas: 1000, tier: '', active: false } });
  assert.equal(out.remainingCount, Math.floor(1000 / Math.ceil(out.amount / 3)));
});

check('Opus 免费条件成立时不给出误导性的剩余张数', () => {
  const out = extras.estimateAnlas({ ...base, subscription: { anlas: 1000, tier: 'Opus', active: true } });
  assert.equal(out.free, true);
  assert.equal(out.amount, 0);
  assert.equal(out.remainingCount, null);
});

check('订阅信息里没有余额时不猜数值', () => {
  const out = extras.estimateAnlas({ ...base, subscription: { anlas: null, tier: '', active: false } });
  assert.equal(out.balance, null);
  assert.equal(out.remainingCount, null);
});

check('V5 免费额度与参考项目同式：1MP·14步 41% ≈ 1024 张', () => {
  assert.equal(extras.estimateOpusImages(base, 41), 1024);
  const sub = { anlas: 1000, tier: 3, active: true, usage: { percent: 41, isNegative: false, purchasedPercent: 0, timeUntilNextPercent: 60 } };
  const out = extras.estimateAnlas({ ...base, subscription: sub });
  assert.equal(out.free, true);
  assert.equal(out.freeQuota.remainingCount, 1024);
});

check('V5 免费额度超过 1MP 或 28 步归零；V4 模型不给 V5 额度', () => {
  assert.equal(extras.estimateOpusImages({ ...base, steps: 28 }, 41), Math.floor(17.3 * 41 * 26 / 30));
  assert.equal(extras.estimateOpusImages({ ...base, steps: 29 }, 41), 0);
  assert.equal(extras.estimateOpusImages({ ...base, width: 1216, height: 1216 }, 41), 0);
  const sub = { anlas: 1000, tier: 3, active: true, usage: { percent: 41, isNegative: false } };
  assert.equal(extras.estimateFreeQuota(sub, { ...base, model: 'nai-diffusion-4-5-full' }), null);
});

check('Opus 批量同样按基础免费计（不再限制单张）', () => {
  const sub = { anlas: 1000, tier: 3, active: true, usage: { percent: 41, isNegative: false } };
  const out = extras.estimateAnlas({ ...base, count: 3, subscription: sub });
  assert.equal(out.free, true);
  assert.equal(out.amount, 0);
});

check('额度用尽（percent=0 / isNegative）不判免费', () => {
  const empty = extras.estimateAnlas({ ...base, subscription: { anlas: 1000, tier: 3, active: true, usage: { percent: 0, isNegative: false } } });
  assert.equal(empty.free, false);
  assert.ok(empty.amount > 0);
  const neg = extras.estimateAnlas({ ...base, subscription: { anlas: 1000, tier: 3, active: true, usage: { percent: 12, isNegative: true } } });
  assert.equal(neg.free, false);
});

check('主进程与 preload 的进度事件通道一致', () => {
  const main = fs.readFileSync(path.join(__dirname, '../dist-electron/main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '../dist-electron/preload.js'), 'utf8');
  assert.ok(main.includes("gen:progress"), '主进程没有发送 gen:progress');
  assert.ok(preload.includes("gen:progress"), 'preload 没有订阅 gen:progress');
  assert.ok(preload.includes('onGenProgress'), 'preload 没有暴露 onGenProgress');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
