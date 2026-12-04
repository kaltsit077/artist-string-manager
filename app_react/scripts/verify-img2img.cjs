#!/usr/bin/env node
// img2img（基础参考图）payload 验证：新增行为，不进旧等价基准。
//   - 无参考图：与旧行为逐字节一致（action generate，parameters 无 image/strength/noise）
//   - 带参考图：action img2img + parameters.image/strength/noise，默认 0.6 / 0.2，超限收敛
// 用法：先 npm run build，再 node scripts/verify-img2img.cjs
'use strict';
const assert = require('node:assert/strict');
const nai = require('../dist-electron/lib/nai-api.js');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${e.message.split('\n')[0]}`); }
};

const baseInput = { model: 'nai-diffusion-4-5-full', prompt: '1girl', steps: 28, seed: 7 };

check('无参考图：action=generate 且无参考字段（旧行为守卫）', () => {
  const payload = nai.buildPayload(baseInput);
  assert.equal(payload.action, 'generate');
  assert.equal('image' in payload.parameters, false);
  assert.equal('strength' in payload.parameters, false);
  assert.equal('noise' in payload.parameters, false);
});

check('带参考图：action=img2img，默认 strength 0.6 / noise 0.2', () => {
  const payload = nai.buildPayload({ ...baseInput, image: 'QUJDREVG' });
  assert.equal(payload.action, 'img2img');
  assert.equal(payload.parameters.image, 'QUJDREVG');
  assert.equal(payload.parameters.strength, 0.6);
  assert.equal(payload.parameters.noise, 0.2);
});

check('自定义强度/噪声收敛到合法区间', () => {
  const payload = nai.buildPayload({ ...baseInput, image: 'QQ', strength: 5, noise: -1 });
  assert.equal(payload.parameters.strength, 0.99);
  assert.equal(payload.parameters.noise, 0);
});

check('输入为空白字符串时不算参考图', () => {
  const payload = nai.buildPayload({ ...baseInput, image: '   ' });
  assert.equal(payload.action, 'generate');
});

check('V5 模型同样走 img2img 分支', () => {
  const payload = nai.buildPayload({ model: 'nai-diffusion-5-full', prompt: 'x', image: 'QQ' });
  assert.equal(payload.action, 'img2img');
});

check('generate() 选项对象不被原地修改', () => {
  const input = { ...baseInput, image: 'QQ' };
  nai.buildPayload(input);
  assert.deepEqual(input, { ...baseInput, image: 'QQ' });
});

console.log(`\nVERIFY_IMG2IMG: ${fail ? 'FAIL' : 'PASS'} (${pass}/${pass + fail})`);
process.exit(fail ? 1 : 0);
