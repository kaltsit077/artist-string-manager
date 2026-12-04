// 阶段 1 基础设施：导出 IPC 契约（preload 方法 → channel → 参数个数），并核对 main 注册情况。
// 用法：node scripts/capture-ipc-contract.cjs [输出路径]
// 默认输出：../docs/baselines/ipc-contract.json
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const outPath = process.argv[2] || path.join(root, '..', 'docs', 'baselines', 'ipc-contract.json');
const preload = fs.readFileSync(path.join(root, 'preload.cjs'), 'utf8');
const quick = fs.readFileSync(path.join(root, 'quick-preload.cjs'), 'utf8');
const main = fs.readFileSync(path.join(root, 'main.cjs'), 'utf8');

const registered = new Set([...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map(m => m[1]));

function parseExposed(src, worldName) {
  const out = [];
  // 支持两种写法：name: (a,b) => invoke('ch', a,b) 与  name: x => invoke('ch', x)
  const re = /([\w$]+)\s*:\s*(?:\(([^)]*)\)|([\w$]+))\s*=>\s*ipcRenderer\.invoke\('([^']+)'(?:,([^)]*))?\)/g;
  for (const m of src.matchAll(re)) {
    const [, method, parenParams, singleParam, channel, argsRaw] = m;
    const paramsRaw = parenParams !== undefined ? parenParams : singleParam;
    const params = paramsRaw.split(',').map(s => s.trim()).filter(Boolean);
    const args = (argsRaw || '').split(',').map(s => s.trim()).filter(Boolean);
    out.push({ method, channel, params, forwardedArgs: args, registered: registered.has(channel) });
  }
  // webUtils 等非 invoke 的暴露项
  for (const m of src.matchAll(/([\w$]+)\s*:\s*\w+\s*=>\s*webUtils\.([\w.]+)\(/g)) {
    out.push({ method: m[1], channel: null, special: `webUtils.${m[2]}`, registered: null });
  }
  return { world: worldName, entries: out };
}

const contract = {
  schemaVersion: 1,
  capturedAt: new Date().toISOString(),
  note: 'TS 重写必须保持 window.artistApp / window.artistQuickApp 的方法名、channel、参数顺序不变。',
  main: parseExposed(preload, 'artistApp'),
  quick: parseExposed(quick, 'artistQuickApp'),
  registeredChannels: [...registered].sort(),
  summary: {
    mainMethods: 0, quickMethods: 0, channelsUsed: 0, channelsRegistered: registered.size,
    missingInMain: [], unusedChannels: []
  }
};
contract.summary.mainMethods = contract.main.entries.filter(e => e.channel).length;
contract.summary.quickMethods = contract.quick.entries.filter(e => e.channel).length;
const used = new Set([...contract.main.entries, ...contract.quick.entries].filter(e => e.channel).map(e => e.channel));
contract.summary.channelsUsed = used.size;
contract.summary.missingInMain = [...used].filter(c => !registered.has(c)).sort();
contract.summary.unusedChannels = [...registered].filter(c => !used.has(c)).sort();

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(contract, null, 2) + '\n', 'utf8');
console.log('CONTRACT_WRITTEN', outPath);
console.log('SUMMARY', JSON.stringify(contract.summary));
