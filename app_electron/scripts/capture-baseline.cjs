// 阶段 1 基础设施：采集四类纯模块行为基准。
// 输入全部固定、无外部文件依赖，保证 TS 迁移后可用同一脚本重跑并逐字段对照。
// 用法：node scripts/capture-baseline.cjs [输出路径]
// 默认输出：../docs/baselines/module-baseline.json
const path = require('path');
const fs = require('fs');

const parser = require('../prompt-parser.cjs');
const nai = require('../nai-api.cjs');
const dict = require('../tag-dictionary.cjs');
const png = require('../png-metadata.cjs');

const outPath = process.argv[2] || path.join(__dirname, '..', '..', 'docs', 'baselines', 'module-baseline.json');

// 1) parser：覆盖段落标记、权重、下划线、中文段名、artist: 前缀
const parserInputs = [
  'masterpiece, best quality, 1girl, blue eyes',
  '<画师>\nartist:tau_(tauart), artist:ask\n<画质>\nbest quality, absurdres\n<场景>\n1girl, outdoors, blue sky',
  '1.5::semi-realistic anime::, 0.5::artist:harin_05::, year 2026',
  '蓝眼睛, 长发, smile, :d, cat ears'
];

// 2) nai-api：v5 与 v4 两条分支
const payloadInputs = [
  { model: 'nai-diffusion-5-full', prompt: 'masterpiece, 1girl', negative: 'lowres', width: 832, height: 1216, seed: 123456, steps: 28, scale: 5, sampler: 'k_euler', count: 1 },
  { model: 'nai-diffusion-4-5-curated', prompt: 'a scene', width: 1024, height: 1024, seed: 0, steps: 30, scale: 6, sampler: 'k_euler_ancestral', count: 2 },
  { model: 'invalid-model', prompt: '  trimmed  ' }
];

// 3) dict：固定 mini 词库，覆盖 完全相等/中文相等/前缀/子串/短词优先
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

// 4) png-metadata：内存构造带 tEXt chunk 的最小 PNG（无外部样本）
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

const baseline = {
  schemaVersion: 1,
  capturedAt: new Date().toISOString(),
  note: '固定输入、无外部文件依赖；TS 迁移后用同一脚本重跑，逐字段比对本文件除 capturedAt 外的所有内容。',
  parser: {
    parsePrompt: parserInputs.map(input => ({ input, output: parser.parsePrompt(input) })),
    keywordCategory: ['masterpiece', 'absurdres', '1girl', 'blue sky', 'outdoors', 'artist:foo', 'smile'].map(text => ({ text, output: parser.keywordCategory(text) })),
    normalizeTextKey: ['Blue_Eyes', '  blue   eyes ', 'BLUE EYES'].map(text => ({ input: text, output: parser.normalizeTextKey(text) }))
  },
  naiApi: {
    buildPayload: payloadInputs.map(options => ({ options, output: nai.buildPayload(options) })),
    constants: { models: nai.MODELS, samplers: nai.SAMPLERS, sizes: nai.SIZES, endpointOf: ['nai-diffusion-5-full', 'nai-diffusion-4-5-curated'].map(m => ({ model: m, output: nai.endpointOf(m) })) }
  },
  dictionary: {
    search: dictQueries.map(q => ({ query: q, output: dict.createApi(dictSource).search(q, 10) })),
    toEn: ['蓝眼睛', '微笑', '长发', '不存在'].map(zh => ({ input: zh, output: dict.createApi(dictSource).toEn(zh) })),
    normalizeKey: ['Blue_Eyes', '  blue   eyes '].map(text => ({ input: text, output: dict.normalizeKey(text) }))
  },
  pngMetadata: {
    novelaiComment: (() => {
      const comment = JSON.stringify({ prompt: 'masterpiece, 1girl', negative_prompt: 'lowres', seed: 42 });
      return { key: 'Comment', value: comment, output: png.extract(makePngWithText('Comment', comment)) };
    })(),
    webuiParameters: (() => {
      const params = 'masterpiece, 1girl\nNegative prompt: lowres\nSteps: 28, Size: 512x512, Seed: 7';
      return { key: 'parameters', value: params, output: png.extract(makePngWithText('parameters', params)) };
    })(),
    noText: (() => {
      // extract() 在无提示词时抛错——这是必须保持的行为，迁移后不得改成静默返回
      try { return { output: png.extract(makePngWithText('Foo', 'bar')) }; }
      catch (e) { return { throws: String(e.message) }; }
    })()
  }
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
console.log('BASELINE_WRITTEN', outPath);
console.log('SECTIONS', Object.keys(baseline).join(','));
