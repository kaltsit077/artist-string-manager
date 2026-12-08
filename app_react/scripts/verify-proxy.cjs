#!/usr/bin/env node
// 代理注入单元验证（新增行为，不进旧等价基准）。
// 验证 nai-api 的 callApi 在 settings.fetcher 存在时走注入函数（主进程用它继承系统代理），
// 且在连接失败时给出带排查建议的中文错误；无 fetcher 时仍兼容旧调用。
// 用法：先 npm run build，再 node scripts/verify-proxy.cjs
'use strict';
const assert = require('node:assert/strict');
const nai = require('../dist-electron/lib/nai-api.js');

let pass = 0, fail = 0;
const okResponse = { ok: true, status: 200, arrayBuffer: async () => Buffer.from('{}') };

(async () => {
  let called = null;
  const fetcher = async (url, init) => {
    called = { url, init };
    return okResponse;
  };
  try {
    await nai.testConnection({ apiKey: 'token-123', endpoint: 'https://example.test', fetcher });
    assert.ok(called, 'fetcher 未被调用');
    assert.equal(called.url, 'https://example.test/user/subscription');
    assert.equal(called.init.headers.Authorization, 'Bearer token-123');
    pass++; console.log('  PASS 注入 fetcher 被 testConnection 调用，且带 Bearer 认证头');
  } catch (e) { fail++; console.log(`  FAIL 注入 fetcher 被 testConnection 调用，且带 Bearer 认证头\n    ${e.message}`); }

  try {
    await nai.testConnection({ apiKey: 'token-123', endpoint: 'https://example.test', fetcher: async () => { throw new Error('connect ECONNREFUSED'); } });
    fail++; console.log('  FAIL 连接失败错误含代理排查建议');
  } catch (e) {
    try {
      assert.match(e.message, /NovelAI/);
      assert.match(e.message, /代理/);
      pass++; console.log('  PASS 连接失败错误含代理排查建议');
    } catch (ae) { fail++; console.log(`  FAIL 连接失败错误含代理排查建议\n    ${ae.message}`); }
  }

  try {
    await nai.testConnection({ endpoint: 'https://example.test' });
    fail++; console.log('  FAIL 无 Key 时仍报「还没有设置 API Key」');
  } catch (e) {
    try {
      assert.match(e.message, /还没有设置 API Key/);
      pass++; console.log('  PASS 无 Key 时仍报「还没有设置 API Key」');
    } catch (ae) { fail++; console.log(`  FAIL 无 Key 时仍报「还没有设置 API Key」\n    ${ae.message}`); }
  }

  // 中转账户：生图走独立图片地址，余额/订阅仍走 API 地址；没填图片地址时回落到 API 地址。
  try {
    assert.equal(nai.imageEndpointOf({ endpoint: 'https://relay.test/' }), 'https://relay.test');
    let genUrl = '';
    try {
      await nai.generateBuilt({}, {
        apiKey: 'k', endpoint: 'https://relay.test', imageEndpoint: 'https://img.relay.test/',
        fetcher: async url => { genUrl = url; return { ok: true, status: 200, arrayBuffer: async () => Buffer.alloc(0) }; }
      });
    } catch { /* 空 ZIP 会抛错，这里只看请求地址 */ }
    assert.equal(genUrl, 'https://img.relay.test/ai/generate-image');
    pass++; console.log('  PASS 生图走独立图片接口地址（留空回落到 API 地址）');
  } catch (e) { fail++; console.log(`  FAIL 生图走独立图片接口地址（留空回落到 API 地址）\n    ${e.message}`); }

  console.log(`VERIFY_PROXY: ${fail === 0 ? 'PASS' : 'FAIL'} (${pass}/${pass + fail})`);
  process.exit(fail === 0 ? 0 : 1);
})();
