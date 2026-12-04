#!/usr/bin/env node
// 阶段 3 行为对照：旧 app_electron/*.cjs  vs  新 dist-electron/lib/*.js
// 用法：npm run build 后执行 node scripts/verify-baseline.cjs
// 两类校验：
//   A. 实时逐项对照：对全部导出函数/常量用固定输入调用新旧两份实现，assert.deepStrictEqual
//   B. 基准复现：用同一固定输入重建 docs/baselines/module-baseline.json 的结构，逐字段比对
// 任一不一致即 exit 1。
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const OLD_DIR = path.join(PROJECT_ROOT, 'app_electron');
const NEW_DIR = path.resolve(__dirname, '..', 'dist-electron', 'lib');
const BASELINE_FILE = path.join(PROJECT_ROOT, 'docs', 'baselines', 'module-baseline.json');
const BASELINE_OUT = path.join(PROJECT_ROOT, 'docs', 'baselines', 'react-module-baseline.json');

function load(dir, file) {
  const full = path.join(dir, file);
  if (!fs.existsSync(full)) {
    console.error(`[缺失] ${full}`);
    if (dir === NEW_DIR) console.error('请先运行 npm run build（tsc -p tsconfig.electron.json 产出 dist-electron/lib）');
    process.exit(2);
  }
  return require(full);
}

const OLD = {
  parser: load(OLD_DIR, 'prompt-parser.cjs'),
  nai: load(OLD_DIR, 'nai-api.cjs'),
  dict: load(OLD_DIR, 'tag-dictionary.cjs'),
  png: load(OLD_DIR, 'png-metadata.cjs'),
  translation: load(OLD_DIR, 'translation-service.cjs')
};
const NEW = {
  parser: load(NEW_DIR, 'prompt-parser.js'),
  nai: load(NEW_DIR, 'nai-api.js'),
  dict: load(NEW_DIR, 'tag-dictionary.js'),
  png: load(NEW_DIR, 'png-metadata.js'),
  translation: load(NEW_DIR, 'translation-service.js')
};

// ==================== 固定输入（与 capture-baseline.cjs 完全一致） ====================
const parserInputs = [
  'masterpiece, best quality, 1girl, blue eyes',
  '<画师>\nartist:tau_(tauart), artist:ask\n<画质>\nbest quality, absurdres\n<场景>\n1girl, outdoors, blue sky',
  '1.5::semi-realistic anime::, 0.5::artist:harin_05::, year 2026',
  '蓝眼睛, 长发, smile, :d, cat ears'
];
const payloadInputs = [
  { model: 'nai-diffusion-5-full', prompt: 'masterpiece, 1girl', negative: 'lowres', width: 832, height: 1216, seed: 123456, steps: 28, scale: 5, sampler: 'k_euler', count: 1 },
  { model: 'nai-diffusion-4-5-curated', prompt: 'a scene', width: 1024, height: 1024, seed: 0, steps: 30, scale: 6, sampler: 'k_euler_ancestral', count: 2 },
  { model: 'invalid-model', prompt: '  trimmed  ' }
];
const dictSource = {
  'blue eyes': { zh: '蓝眼睛', cat: 'general' },
  'blue_archive': { zh: '蔚蓝档案', cat: 'copyright' },
  'blue sky': { zh: '蓝天', cat: 'general' },
  '1girl': { zh: '一个女孩', cat: 'general' },
  'smile': { zh: '微笑', cat: 'general' },
  ';d': { zh: '微笑', cat: 'general' },
  'long hair': { zh: '长发', cat: 'general' }
};
const dictQueries = ['blue', '蓝眼睛', '微笑', 'eyes', '1girl', '不存在的词'];

function makePngWithText(key, value) {
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6;
  const kv = Buffer.concat([Buffer.from(key, 'latin1'), Buffer.from([0]), Buffer.from(value, 'latin1')]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('tEXt', kv), chunk('IEND', Buffer.alloc(0))]);
}

// 构造最小 ZIP，覆盖 extractZip 的 store(0) / deflate(8) 两条分支
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(files, method) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const crc = crc32(f.data);
    const compressed = method === 8 ? zlib.deflateRawSync(f.data) : f.data;
    const nameBuf = Buffer.from(f.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localRec = Buffer.concat([local, nameBuf, compressed]);
    locals.push(localRec);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));

    offset += localRec.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([Buffer.concat(locals), cd, eocd]);
}

// ==================== A. 实时逐项对照 ====================
const cases = [];
function add(group, name, run) { cases.push({ group, name, run }); }

// --- parser ---
parserInputs.forEach((input, i) => add('parser', `parsePrompt#${i}`, m => m.parser.parsePrompt(input)));
['masterpiece', 'absurdres', '1girl', 'blue sky', 'outdoors', 'artist:foo', 'smile']
  .forEach((t, i) => add('parser', `keywordCategory#${i}`, m => m.parser.keywordCategory(t)));
['Blue_Eyes', '  blue   eyes ', 'BLUE EYES']
  .forEach((t, i) => add('parser', `normalizeTextKey#${i}`, m => m.parser.normalizeTextKey(t)));
parserInputs.forEach((input, i) => add('parser', `splitTopLevel#${i}`, m => m.parser.splitTopLevel(input)));
['artist:tau_(tauart)', '1.5::semi-realistic anime::', '<画师> tau', '质量词: masterpiece', '-2::artist:foo::', '']
  .forEach((raw, i) => add('parser', `parseToken#${i}`, m => m.parser.parseToken(raw)));
[
  { text: 'masterpiece', rawText: 'masterpiece', section: '' },
  { text: 'tau_(tauart)', rawText: 'artist:tau_(tauart)', isArtistPrefix: true, section: '' },
  { text: 'smile', rawText: 'smile', section: '表情' },
  { text: 'blue sky', rawText: 'blue sky', section: '' }
].forEach((e, i) => add('parser', `classify#${i}`, m => m.parser.classify(e)));
['画师', '画质', '质量词', '未知段', '画师/2D', '']
  .forEach((s, i) => add('parser', `normalizeSection#${i}`, m => m.parser.normalizeSection(s)));
[
  ['masterpiece', '', null],
  ['artist:tau_(tauart)', '画师/2D', null],
  ['shu (arknights)', '', null],
  ['saria sitting on floor holding screwdriver', '', null],
  ['长发', '', null],
  ['dress_ruff', '', null]
].forEach((args, i) => add('parser', `translateTag#${i}`, m => m.parser.translateTag(...args)));
['微笑', '长发', '不存在', '']
  .forEach((t, i) => add('parser', `translateToEn#${i}`, m => m.parser.translateToEn(t)));
['<画师>', '＜光影＞', 'smile', '〈服装〉']
  .forEach((t, i) => add('parser', `isSectionMarker#${i}`, m => m.parser.isSectionMarker(t)));
add('parser', 'CATEGORY_TREE', m => m.parser.CATEGORY_TREE);
add('parser', 'CATEGORY_KEYS', m => m.parser.CATEGORY_KEYS);
add('parser', 'DEFAULT_SECTIONS', m => m.parser.DEFAULT_SECTIONS);
add('parser', 'MERGE_STRING', m => m.parser.MERGE_STRING);
add('parser', 'SECTION_MARKER_RE', m => m.parser.SECTION_MARKER_RE);
const groupsStub = { '画师/2D': { tags: [{ text: 'artist:tau_(tauart)' }] }, '画质': { tags: [{ text: 'masterpiece' }] } };
const dictStubMap = new Map([['blue eyes', { zh: '蓝眼睛', cat: 'general' }]]);
const dictStub = { get: k => dictStubMap.get(String(k).toLowerCase()) || null, toEn: () => '' };
add('parser', 'parsePrompt[groups,dict]', m => m.parser.parsePrompt('artist:tau_(tauart), blue eyes, smile', groupsStub, dictStub));

// --- nai-api ---
payloadInputs.forEach((opt, i) => add('nai', `buildPayload#${i}`, m => m.nai.buildPayload(opt)));
add('nai', 'buildPayload[empty]', m => m.nai.buildPayload());
add('nai', 'buildPayload[clamp]', m => m.nai.buildPayload({ model: 'nai-diffusion-5-full', width: 9999, height: NaN, seed: -1, steps: 999, scale: 99, count: 9, sampler: 'xx' }));
['nai-diffusion-5-full', 'nai-diffusion-4-5-curated', 'https://x']
  .forEach((s, i) => add('nai', `endpointOf#${i}`, m => m.nai.endpointOf({ endpoint: s })));
add('nai', 'MODELS', m => m.nai.MODELS);
add('nai', 'SAMPLERS', m => m.nai.SAMPLERS);
add('nai', 'SIZES', m => m.nai.SIZES);
add('nai', 'extractZip[invalid]', m => m.nai.extractZip(Buffer.from('not a zip')));
add('nai', 'extractZip[store]', m => m.nai.extractZip(makeZip([{ name: 'a.png', data: Buffer.from('hi') }], 0)));
add('nai', 'extractZip[deflate]', m => m.nai.extractZip(makeZip([{ name: 'b.png', data: Buffer.from('hello world'.repeat(10)) }], 8)));

// --- tag-dictionary ---
['Blue_Eyes', '  blue   eyes '].forEach((t, i) => add('dict', `normalizeKey#${i}`, m => m.dict.normalizeKey(t)));
[0, 3, 9, 99, '画家', '画师', 'unknown', '摄影', null, '']
  .forEach((v, i) => add('dict', `groupFrom#${i}`, m => m.dict.groupFrom(v)));
dictQueries.forEach((q, i) => add('dict', `search#${i}`, m => m.dict.createApi(dictSource).search(q, 10)));
['蓝眼睛', '微笑', '长发', '不存在']
  .forEach((t, i) => add('dict', `toEn#${i}`, m => m.dict.createApi(dictSource).toEn(t)));
['blue eyes', 'BLUE_EYES', '不存在']
  .forEach((t, i) => add('dict', `get#${i}`, m => m.dict.createApi(dictSource).get(t)));
add('dict', 'createApi.size', m => m.dict.createApi(dictSource).size);
add('dict', 'parse[json-map]', m => m.dict.parse(JSON.stringify({ 'Blue_Eyes': '蓝眼睛', 'long_hair': ['长发', '人物与角色'] }), { fileName: 'x.json' }));
add('dict', 'parse[dso-json]', m => m.dict.parse(JSON.stringify({ entries: { 'blue_eyes': ['蓝眼睛', 3] }, categories: ['', '画师/2D', '其他', '人物与角色', '人物与角色', '服装', '动作与姿势', '背景', '构图与镜头', '画质'] })));
add('dict', 'parse[csv]', m => m.dict.parse('tag,cn_name,category\nblue_eyes,蓝眼睛,人物与角色\nlong_hair,长发,人物与角色'));
add('dict', 'parse[empty]', m => m.dict.parse(''));
add('dict', 'parse[array]', m => m.dict.parse('[1,2]'));
add('dict', 'serialize', m => m.dict.serialize(m.dict.parse(JSON.stringify({ 'Blue_Eyes': '蓝眼睛' }), { fileName: 'x.json' })));
add('dict', 'decodeBuffer[utf8]', m => m.dict.decodeBuffer(Buffer.from('长发', 'utf8')));
add('dict', 'decodeBuffer[bom]', m => m.dict.decodeBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('长发', 'utf8')])));
add('dict', 'decodeBuffer[invalid]', m => m.dict.decodeBuffer(Buffer.from([0xff, 0xfe, 0x41])));
add('dict', 'empty.search', m => m.dict.empty().search('x'));
add('dict', 'SCHEMA', m => m.dict.SCHEMA);

// --- png-metadata ---
const pngComment = JSON.stringify({ prompt: 'masterpiece, 1girl', negative_prompt: 'lowres', seed: 42 });
const pngParams = 'masterpiece, 1girl\nNegative prompt: lowres\nSteps: 28, Size: 512x512, Seed: 7';
add('png', 'extract[nai]', m => m.png.extract(makePngWithText('Comment', pngComment)));
add('png', 'extract[a1111]', m => m.png.extract(makePngWithText('parameters', pngParams)));
add('png', 'extract[noText]', m => m.png.extract(makePngWithText('Foo', 'bar')));
add('png', 'extract[plain]', m => m.png.extract(makePngWithText('prompt', 'a cat')));
add('png', 'extract[notPng]', m => m.png.extract(Buffer.from('not png')));
add('png', 'readTextChunks', m => m.png.readTextChunks(makePngWithText('prompt', 'x')));

// --- translation-service（async）---
const okFetch = async () => ({ ok: true, status: 200, json: async () => ({ data: { translations: [{ translatedText: '你好' }, { translatedText: '世界' }] } }) });
const errFetch = async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) });
const shortFetch = async () => ({ ok: true, status: 200, json: async () => ({ data: { translations: [{ translatedText: 'x' }] } }) });
add('translation', 'translateGoogle[ok]', async m => m.translation.translateGoogle(['hello', 'world'], 'KEY', okFetch));
add('translation', 'translateGoogle[noKey]', async m => m.translation.translateGoogle(['hello'], '', okFetch));
add('translation', 'translateGoogle[empty]', async m => m.translation.translateGoogle([], 'KEY', okFetch));
add('translation', 'translateGoogle[tooMany]', async m => m.translation.translateGoogle(Array.from({ length: 129 }, (_, i) => 'w' + i), 'KEY', okFetch));
add('translation', 'translateGoogle[httpError]', async m => m.translation.translateGoogle(['hello'], 'KEY', errFetch));
add('translation', 'translateGoogle[incomplete]', async m => m.translation.translateGoogle(['a', 'b'], 'KEY', shortFetch));

async function cap(fn) {
  try { return { value: await fn() }; }
  catch (e) { return { throws: String(e && e.message) }; }
}

// ==================== B. 基准复现 ====================
function buildBaseline(mods) {
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    note: 'BASELINE_REPRO',
    parser: {
      parsePrompt: parserInputs.map(input => ({ input, output: mods.parser.parsePrompt(input) })),
      keywordCategory: ['masterpiece', 'absurdres', '1girl', 'blue sky', 'outdoors', 'artist:foo', 'smile'].map(text => ({ text, output: mods.parser.keywordCategory(text) })),
      normalizeTextKey: ['Blue_Eyes', '  blue   eyes ', 'BLUE EYES'].map(text => ({ input: text, output: mods.parser.normalizeTextKey(text) }))
    },
    naiApi: {
      // 注意：旧基准脚本此处把字符串当 settings 传入（endpoint 缺失回退默认值），必须原样复现，禁止"修正"
      buildPayload: payloadInputs.map(options => ({ options, output: mods.nai.buildPayload(options) })),
      constants: { models: mods.nai.MODELS, samplers: mods.nai.SAMPLERS, sizes: mods.nai.SIZES, endpointOf: ['nai-diffusion-5-full', 'nai-diffusion-4-5-curated'].map(m => ({ model: m, output: mods.nai.endpointOf(m) })) }
    },
    dictionary: {
      search: dictQueries.map(q => ({ query: q, output: mods.dict.createApi(dictSource).search(q, 10) })),
      toEn: ['蓝眼睛', '微笑', '长发', '不存在'].map(zh => ({ input: zh, output: mods.dict.createApi(dictSource).toEn(zh) })),
      normalizeKey: ['Blue_Eyes', '  blue   eyes '].map(text => ({ input: text, output: mods.dict.normalizeKey(text) }))
    },
    pngMetadata: {
      novelaiComment: (() => {
        const comment = JSON.stringify({ prompt: 'masterpiece, 1girl', negative_prompt: 'lowres', seed: 42 });
        return { key: 'Comment', value: comment, output: mods.png.extract(makePngWithText('Comment', comment)) };
      })(),
      webuiParameters: (() => {
        const params = 'masterpiece, 1girl\nNegative prompt: lowres\nSteps: 28, Size: 512x512, Seed: 7';
        return { key: 'parameters', value: params, output: mods.png.extract(makePngWithText('parameters', params)) };
      })(),
      noText: (() => {
        try { return { output: mods.png.extract(makePngWithText('Foo', 'bar')) }; }
        catch (e) { return { throws: String(e.message) }; }
      })()
    }
  };
}
function strip(o) { delete o.capturedAt; delete o.note; return o; }

(async () => {
  let pass = 0;
  const failures = [];
  const byGroup = {};
  for (const c of cases) {
    byGroup[c.group] = byGroup[c.group] || { pass: 0, fail: 0 };
    const a = await cap(() => c.run(OLD));
    const b = await cap(() => c.run(NEW));
    try {
      assert.deepStrictEqual(b, a);
      pass++; byGroup[c.group].pass++;
    } catch (e) {
      byGroup[c.group].fail++;
      failures.push({ group: c.group, name: c.name, expected: a, actual: b, message: e.message.split('\n').slice(0, 14).join('\n') });
    }
  }

  console.log('=== A. 实时逐项对照 ===');
  for (const [g, s] of Object.entries(byGroup)) console.log(`  ${g.padEnd(12)} PASS ${s.pass}  FAIL ${s.fail}`);
  console.log(`  合计 ${pass}/${cases.length} 通过`);

  // B. 基准复现
  let baseOk = true;
  let baseMsg = '';
  try {
    // JSON 往返模拟"写文件再读回"，消除内存对象里 undefined 属性与基准文件的差异
    const oldFile = strip(JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')));
    const replayOld = strip(JSON.parse(JSON.stringify(buildBaseline(OLD))));
    const replayNew = strip(JSON.parse(JSON.stringify(buildBaseline(NEW))));
    // 先证明脚本输入与既有基准一致（旧模块复现），再证明新模块与基准一致
    assert.deepStrictEqual(replayOld, oldFile);
    assert.deepStrictEqual(replayNew, oldFile);
  } catch (e) {
    baseOk = false;
    baseMsg = e.message.split('\n').slice(0, 20).join('\n');
  }
  console.log('=== B. 基准复现（module-baseline.json 逐字段） ===');
  console.log(baseOk ? '  PASS 新旧模块输出均与既有基准完全一致' : `  FAIL\n${baseMsg}`);

  // 留档：新模块生成的基准
  fs.mkdirSync(path.dirname(BASELINE_OUT), { recursive: true });
  fs.writeFileSync(BASELINE_OUT, JSON.stringify(buildBaseline(NEW), null, 2) + '\n', 'utf8');
  console.log(`  已写出 ${path.relative(PROJECT_ROOT, BASELINE_OUT)}`);

  if (failures.length) {
    console.log('\n=== 差异明细（前 8 条） ===');
    for (const f of failures.slice(0, 8)) {
      console.log(`\n[${f.group}] ${f.name}`);
      console.log('  expected(旧):', JSON.stringify(f.expected));
      console.log('  actual(新)  :', JSON.stringify(f.actual));
      console.log('  ' + f.message.replace(/\n/g, '\n  '));
    }
  }

  const ok = failures.length === 0 && baseOk;
  console.log(`\nVERIFY_BASELINE: ${ok ? 'PASS' : 'FAIL'} (${pass}/${cases.length} cases, baseline ${baseOk ? 'PASS' : 'FAIL'})`);
  process.exit(ok ? 0 : 1);
})();
