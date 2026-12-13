#!/usr/bin/env node
// 定点验证：NovelAI 流式帧解析（长度前缀 + msgpack）。
// 用法：先 npm run build，再 node scripts/verify-nai-stream.cjs
'use strict';
const assert = require('node:assert/strict');
const { decodeMsgpack, toStreamFrame, FrameStreamParser } = require('../dist-electron/lib/nai-stream.js');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}\n    ${e.message.split('\n')[0]}`); }
};

// —— 最小 msgpack 编码器（仅测试用，覆盖事件会用到的类型）——
const enc = {
  uint(n) {
    if (n <= 0x7f) return Buffer.from([n]);
    if (n <= 0xff) return Buffer.from([0xcc, n]);
    if (n <= 0xffff) { const b = Buffer.alloc(3); b[0] = 0xcd; b.writeUInt16BE(n, 1); return b; }
    const b = Buffer.alloc(5); b[0] = 0xce; b.writeUInt32BE(n, 1); return b;
  },
  int(n) {
    if (n >= 0) return enc.uint(n);
    if (n >= -32) return Buffer.from([0x100 + n]);
    if (n >= -128) return Buffer.from([0xd0, 0x100 + n]);
    const b = Buffer.alloc(3); b[0] = 0xd1; b.writeInt16BE(n, 1); return b;
  },
  str(s) {
    const body = Buffer.from(s, 'utf8');
    if (body.length <= 31) return Buffer.concat([Buffer.from([0xa0 | body.length]), body]);
    if (body.length <= 255) return Buffer.concat([Buffer.from([0xd9, body.length]), body]);
    const head = Buffer.alloc(3); head[0] = 0xda; head.writeUInt16BE(body.length, 1);
    return Buffer.concat([head, body]);
  },
  bin(buf) {
    if (buf.length <= 255) return Buffer.concat([Buffer.from([0xc4, buf.length]), buf]);
    if (buf.length <= 0xffff) { const h = Buffer.alloc(3); h[0] = 0xc5; h.writeUInt16BE(buf.length, 1); return Buffer.concat([h, buf]); }
    const h = Buffer.alloc(5); h[0] = 0xc6; h.writeUInt32BE(buf.length, 1); return Buffer.concat([h, buf]);
  },
  map(obj) {
    const pairs = Object.entries(obj).map(([k, v]) => [enc.str(k), v]);
    const head = pairs.length <= 15 ? Buffer.from([0x80 | pairs.length])
      : (() => { const h = Buffer.alloc(3); h[0] = 0xde; h.writeUInt16BE(pairs.length, 1); return h; })();
    const parts = [head];
    for (const [k, v] of pairs) parts.push(k, v);
    return Buffer.concat(parts);
  }
};
const frame = (obj) => {
  const body = enc.map(obj);
  const head = Buffer.alloc(4); head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
};
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

check('解码 fixmap + fixstr + bin + int 的标准事件', () => {
  const obj = decodeMsgpack(enc.map({ event_type: enc.str('intermediate'), image: enc.bin(jpg), step_ix: enc.uint(7), samp_ix: enc.uint(0), sigma: enc.int(-3), gen_id: enc.str('abc123') }));
  assert.equal(obj.event_type, 'intermediate');
  assert.ok(Buffer.isBuffer(obj.image));
  assert.equal(obj.step_ix, 7);
  assert.equal(obj.sigma, -3);
  assert.equal(obj.gen_id, 'abc123');
});

check('大 map 用 map16、长字符串用 str16、长图片用 bin16 时仍能解出', () => {
  const longStr = 'a'.repeat(300);
  const bigImage = Buffer.alloc(70000, 1);
  const obj = decodeMsgpack(enc.map({
    event_type: enc.str('final'), image: enc.bin(bigImage), step_ix: enc.uint(28), samp_ix: enc.uint(1),
    gen_id: enc.str(longStr), sigma: enc.uint(0), extra1: enc.uint(1), extra2: enc.uint(2), extra3: enc.uint(3), extra4: enc.uint(4)
  }));
  assert.equal(obj.event_type, 'final');
  assert.equal(obj.image.length, 70000);
  assert.equal(obj.gen_id, longStr);
});

check('toStreamFrame 区分 final 与中间帧并规整字段', () => {
  const mid = toStreamFrame({ event_type: 'intermediate', image: jpg, step_ix: 3, samp_ix: 0, sigma: 0.5, gen_id: 'g' });
  assert.equal(mid.eventType, 'intermediate');
  assert.equal(mid.step, 3);
  assert.ok(mid.image.equals(jpg));
  const fin = toStreamFrame({ event_type: 'final', image: png, step_ix: 28, samp_ix: 0, sigma: 0, gen_id: 'g' });
  assert.equal(fin.eventType, 'final');
});

check('image 为 base64 字符串时按二进制还原', () => {
  const f = toStreamFrame({ event_type: 'final', image: png.toString('base64'), step_ix: 28 });
  assert.ok(f.image.equals(png));
});

check('缺字段或空图片的事件被丢弃', () => {
  assert.equal(toStreamFrame({ image: png }), null);
  assert.equal(toStreamFrame({ event_type: 'final', image: Buffer.alloc(0) }), null);
});

check('final 帧不带 step_ix 时步号是 -1（不是 0）', () => {
  // 兜成 0 会让界面把最后一步当成「第 1 步」，进度从 19/20 倒跳回 1/20。
  const fin = toStreamFrame({ event_type: 'final', image: png, samp_ix: 0 });
  assert.equal(fin.step, -1);
});

check('一帧被任意切成多块时逐块喂入只出一帧', () => {
  const f = frame({ event_type: enc.str('intermediate'), image: enc.bin(jpg), step_ix: enc.uint(5), samp_ix: enc.uint(0) });
  const parser = new FrameStreamParser();
  const got = [];
  for (let i = 0; i < f.length; i += 3) got.push(...parser.push(f.subarray(i, i + 3)));
  assert.equal(got.length, 1);
  assert.equal(got[0].eventType, 'intermediate');
  assert.equal(got[0].step, 5);
  assert.equal(parser.pending, 0);
});

check('一个 chunk 含多帧时按序全部解出，中间帧不改变 final 位置', () => {
  const chain = Buffer.concat([
    frame({ event_type: enc.str('intermediate'), image: enc.bin(jpg), step_ix: enc.uint(0) }),
    frame({ event_type: enc.str('intermediate'), image: enc.bin(jpg), step_ix: enc.uint(1) }),
    frame({ event_type: enc.str('final'), image: enc.bin(png), step_ix: enc.uint(2) })
  ]);
  const got = new FrameStreamParser().push(chain);
  assert.deepEqual(got.map(f => f.eventType), ['intermediate', 'intermediate', 'final']);
  assert.deepEqual(got.map(f => f.step), [0, 1, 2]);
});

check('坏帧跳过且不污染后续帧', () => {
  const bad = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x02]), Buffer.from([0xc1, 0x01])]);
  const good = frame({ event_type: enc.str('final'), image: enc.bin(png), step_ix: enc.uint(28) });
  const got = new FrameStreamParser().push(Buffer.concat([bad, good]));
  assert.equal(got.length, 1);
  assert.equal(got[0].eventType, 'final');
});

check('长度前缀异常时丢弃缓冲，不无限等待', () => {
  const parser = new FrameStreamParser();
  parser.push(Buffer.from([0x00, 0x00, 0x00, 0x00]));
  assert.equal(parser.pending, 0);
});

check('合成一条 28 步的完整流：逐帧到达顺序正确且只有一张 final 落盘', () => {
  const parts = [];
  for (let step = 0; step < 28; step++) {
    parts.push(frame({ event_type: enc.str('intermediate'), image: enc.bin(jpg), step_ix: enc.uint(step), samp_ix: enc.uint(0) }));
  }
  parts.push(frame({ event_type: enc.str('final'), image: enc.bin(png), step_ix: enc.uint(28), samp_ix: enc.uint(0) }));
  const chain = Buffer.concat(parts);
  const parser = new FrameStreamParser();
  const got = [];
  // 模拟网络分片：每 701 字节一个 chunk，跨帧边界
  for (let i = 0; i < chain.length; i += 701) got.push(...parser.push(chain.subarray(i, i + 701)));
  assert.equal(got.length, 29);
  assert.equal(got.filter(f => f.eventType === 'final').length, 1);
  assert.equal(got[0].step, 0);
  assert.equal(got[27].step, 27);
  assert.equal(got[28].eventType, 'final');
  assert.ok(got[28].image.equals(png));
  assert.equal(parser.pending, 0);
});

check('frame 事件在主进程→preload→渲染层三处闭环', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '../dist-electron/main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '../dist-electron/preload.js'), 'utf8');
  const view = fs.readFileSync(path.join(__dirname, '../src/components/gen/GenView.tsx'), 'utf8');
  const api = fs.readFileSync(path.join(__dirname, '../src/lib/api.ts'), 'utf8');
  assert.ok(main.includes("stage: 'frame'"), '主进程没有发送 frame 阶段');
  assert.ok(main.includes('generateBuiltStream'), '主进程没有调用流式接口');
  assert.ok(main.includes('generateBuilt('), '主进程缺少非流式回退');
  assert.ok(preload.includes("'gen:progress'"), 'preload 没有订阅 gen:progress');
  assert.ok(api.includes("'frame'"), 'GenProgressEvent 类型没有 frame 阶段');
  assert.ok(view.includes("evt.stage === 'frame'"), 'GenView 没有处理 frame 事件');
  assert.ok(view.includes('setLiveFrame'), 'GenView 没有逐帧更新预览');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
