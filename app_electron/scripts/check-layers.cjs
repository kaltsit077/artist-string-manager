'use strict';
// 静态检查两类跨层问题：
// 1. renderer 引用的 DOM id 既不在 index.html、也不是它自己模板里创建的 → 会拿到 null 并中断 init。
// 2. 渲染层/主进程/纯逻辑模块越界引用（fs、electron、document 等）。
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const problems = [];

const renderer = read('renderer.js');
const html = read('index.html');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));

const referenced = new Set();
for (const match of renderer.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)) referenced.add(match[1]);
for (const match of renderer.matchAll(/querySelector\('#([A-Za-z0-9_-]+)'\)/g)) referenced.add(match[1]);
for (const id of referenced) {
  const dynamic = renderer.includes(`id="${id}"`) || renderer.includes(`id = '${id}'`);
  if (!htmlIds.has(id) && !dynamic) problems.push(`renderer 引用了不存在的 #${id}（index.html 和模板里都没有）`);
}

const layerRules = [
  { file: 'renderer.js', forbid: [[/require\s*\(/, 'renderer 不能 require'], [/document\.createElement\('img'\)[\s\S]{0,0}/, '']] },
  { file: 'main.cjs', forbid: [[/document\.(querySelector|createElement)/, 'main 不能碰 DOM']] },
  { file: 'preload.cjs', forbid: [[/node:fs|node:path/, 'preload 只做能力桥']] },
  { file: 'prompt-parser.cjs', forbid: [[/require\('electron'\)/, 'parser 不能依赖 electron'], [/require\('node:fs'\)/, 'parser 不能读写文件']] },
  { file: 'tag-dictionary.cjs', forbid: [[/require\('electron'\)/, 'dictionary 不能依赖 electron'], [/require\('node:fs'\)/, 'dictionary 不能读写文件']] },
  { file: 'nai-api.cjs', forbid: [[/require\('electron'\)/, 'nai-api 不能依赖 electron']] },
  { file: 'translation-service.cjs', forbid: [[/require\('electron'\)/, 'translation-service 不能依赖 electron'], [/require\('node:fs'\)/, 'translation-service 不能读写文件']] }
];
for (const rule of layerRules) {
  const source = read(rule.file);
  for (const [pattern, message] of rule.forbid) {
    if (message && pattern.test(source)) problems.push(`${rule.file}: ${message}`);
  }
}
if (/\.style\.(?!setProperty)/.test(renderer)) problems.push('renderer 里出现了内联样式赋值（只允许 style.setProperty 写 CSS 变量）');

if (problems.length) {
  console.error('分层检查失败：');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`分层检查通过：${referenced.size} 个 DOM id 均有来源，renderer/main/preload/纯模块无越界引用。`);

