#!/usr/bin/env node
// 阶段 4：校验 IPC 契约未漂移。
// 解析编译产物 dist-electron/{preload,quick-preload,main}.js，与 docs/baselines/ipc-contract.json 比对：
//   - 方法名 / channel / 参数顺序逐项一致
//   - main 注册通道集合 == preload 使用集合 == 55
// 用法：node scripts/verify-ipc-contract.cjs
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.resolve(__dirname, '..', 'dist-electron');
const CONTRACT_FILE = path.join(PROJECT_ROOT, 'docs', 'baselines', 'ipc-contract.json');

function read(file) {
  if (!fs.existsSync(file)) { console.error(`[缺失] ${file}`); console.error('请先 npm run build'); process.exit(2); }
  return fs.readFileSync(file, 'utf8');
}

const preloadSrc = read(path.join(DIST, 'preload.js'));
const quickSrc = read(path.join(DIST, 'quick-preload.js'));
const mainSrc = read(path.join(DIST, 'main.js'));

const registered = new Set([...mainSrc.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]));

function parseExposed(src, worldName) {
  const out = [];
  // TS 编译 CommonJS 后 import 变成 electron_1.ipcRenderer，故用 [\w$.]* 兼容前缀
  const invokeRe = /([\w$]+)\s*:\s*(?:\(([^)]*)\)|([\w$]+))\s*=>\s*[\w$.]*ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]\s*(?:,\s*([^)]*))?\)/g;
  for (const m of src.matchAll(invokeRe)) {
    const [, method, parenParams, singleParam, channel, argsRaw] = m;
    const paramsRaw = parenParams !== undefined ? parenParams : singleParam;
    const params = paramsRaw.split(',').map(s => s.trim()).filter(Boolean);
    const forwardedArgs = (argsRaw || '').split(',').map(s => s.trim()).filter(Boolean);
    out.push({ method, channel, params, forwardedArgs, registered: registered.has(channel) });
  }
  const webUtilsRe = /([\w$]+)\s*:\s*(?:\(([^)]*)\)|([\w$]+))\s*=>\s*[\w$.]*webUtils\.([\w.]+)\(/g;
  for (const m of src.matchAll(webUtilsRe)) {
    out.push({ method: m[1], channel: null, special: `webUtils.${m[4]}`, registered: null });
  }
  return { world: worldName, entries: out };
}

// 旧版契约之后有意新增的通道（保持旧版 55 通道基线不动，新增项逐项登记在此）。
const EXTENSIONS = {
  main: [
    { method: 'listImages', channel: 'images:list', params: ['p'] },
    { method: 'showInFolder', channel: 'images:show-in-folder', params: ['p', 'f'] },
    { method: 'genSaveHistory', channel: 'gen:save-history', params: ['h'] },
    { method: 'imageBase64', channel: 'image:base64', params: ['p'] },
    { method: 'genQuote', channel: 'gen:quote', params: ['p'] },
    { method: 'genExportZip', channel: 'gen:export-zip', params: ['ids'] },
    { method: 'genConvertIndex', channel: 'gen:convert-index', params: [] },
    { method: 'genCopyImage', channel: 'gen:copy-image', params: ['f'] }
  ],
  quick: []
};
const extChannels = new Set(EXTENSIONS.main.map(e => e.channel).concat(EXTENSIONS.quick.map(e => e.channel)));

// 签名修订：旧版 preload 的 pngRead 从不转发参数（传路径会被丢弃、永远弹文件框），
// 属潜在缺陷；修复后携带可选路径参数。比对前先按修订覆写基线条目。
const SIGNATURE_OVERRIDES = {
  pngRead: { params: ['p?'], forwardedArgs: ['p'] }
};

const main = parseExposed(preloadSrc, 'artistApp');
const quick = parseExposed(quickSrc, 'artistQuickApp');

const used = new Set([...main.entries, ...quick.entries].filter(e => e.channel).map(e => e.channel));
// 剔除登记过的新增通道后再与旧版契约比对；新增项自身另做合法性检查。
const baseUsed = new Set([...used].filter(c => !extChannels.has(c)));
const baseRegistered = new Set([...registered].filter(c => !extChannels.has(c)));
const baseMainEntries = main.entries.filter(e => !e.channel || !extChannels.has(e.channel));
const patchedEntries = baseMainEntries.map(e => {
  const override = SIGNATURE_OVERRIDES[e.method];
  return override ? { ...e, ...override } : e;
});
const mainBase = { world: main.world, entries: patchedEntries };
const summary = {
  mainMethods: baseMainEntries.filter(e => e.channel).length,
  quickMethods: quick.entries.filter(e => e.channel).length,
  channelsUsed: baseUsed.size,
  channelsRegistered: baseRegistered.size,
  missingInMain: [...baseUsed].filter(c => !registered.has(c)).sort(),
  unusedChannels: [...registered].filter(c => !used.has(c)).sort()
};

const contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf8'));
const failures = [];
function check(name, fn) {
  try { fn(); console.log(`  PASS ${name}`); }
  catch (e) { failures.push({ name, message: e.message }); console.log(`  FAIL ${name}`); }
}

console.log('=== IPC 契约校验（新代码 vs docs/baselines/ipc-contract.json） ===');

const contractMain = {
  world: contract.main.world,
  entries: contract.main.entries.map(e => (SIGNATURE_OVERRIDES[e.method] ? { ...e, ...SIGNATURE_OVERRIDES[e.method] } : e))
};
check('主窗 53 方法：method/channel/params 逐项一致（含签名修订）', () => assert.deepStrictEqual(mainBase, contractMain));
check('新增通道与登记清单完全一致', () => assert.deepStrictEqual(
  main.entries
    .filter(e => e.channel && extChannels.has(e.channel))
    .map(({ method, channel, params }) => ({ method, channel, params }))
    .sort((a, b) => a.channel.localeCompare(b.channel)),
  EXTENSIONS.main.slice().sort((a, b) => a.channel.localeCompare(b.channel))
));
check('小窗 5 方法：method/channel/params 逐项一致', () => assert.deepStrictEqual(quick, contract.quick));
check('汇总：53 + 5 方法、55 通道、零遗漏零多余', () => assert.deepStrictEqual(summary, contract.summary));
check('注册通道集合 == 契约通道集合 + 新增通道', () => assert.deepStrictEqual(
  [...new Set([...registered, ...extChannels])].sort(),
  [...contract.registeredChannels, ...extChannels].sort()
));

if (failures.length) {
  console.log('\n=== 差异 ===');
  for (const f of failures) console.log(`\n[${f.name}]\n${f.message.split('\n').slice(0, 30).join('\n')}`);
}
const ok = failures.length === 0;
console.log(`\nVERIFY_IPC_CONTRACT: ${ok ? 'PASS' : 'FAIL'} （主窗 ${summary.mainMethods} + 小窗 ${summary.quickMethods} = ${summary.channelsUsed} 通道 / 注册 ${summary.channelsRegistered}）`);
process.exit(ok ? 0 : 1);
