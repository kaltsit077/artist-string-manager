#!/usr/bin/env node
// GUI 冒烟启动器：本机 App 内的 node_modules/electron 可能没有 dist，
// 且当前 shell 常带 ELECTRON_RUN_AS_NODE=1（会让 Electron 退化成 Node，require('electron') 变成去下载二进制）。
// 这里统一解决：找可用二进制 + 清理环境变量。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const APP_DIR = path.join(__dirname, '..');
const PROJECT_DIR = path.join(APP_DIR, '..');

function electronBinary() {
  const rel = process.platform === 'win32'
    ? path.join('dist', 'electron.exe')
    : path.join('dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron');
  const roots = [
    path.join(APP_DIR, 'node_modules', 'electron'),
    path.join(PROJECT_DIR, 'node_modules', 'electron'),
  ];
  for (const root of roots) {
    const bin = path.join(root, rel);
    if (fs.existsSync(bin)) return { bin, source: root };
  }
  return null;
}

const found = electronBinary();
if (!found) {
  console.error('找不到可用的 Electron 二进制：请先在 app_react 里安装依赖（npm install）。');
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_ENABLE_LOGGING;
delete env.NODE_OPTIONS;

// 独立 userData：应用正在使用时也能跑冒烟，不会因为单实例锁直接退出。
const smokeUserData = path.join(PROJECT_DIR, '.scratch', `smoke-userdata-${Date.now()}`);
fs.mkdirSync(smokeUserData, { recursive: true });
env.ARTIST_USER_DATA_DIR = smokeUserData;

const args = [path.join(__dirname, 'gui-smoke.cjs'), ...process.argv.slice(2)];

// GUI 冒烟会改真实 data（导入词条、存账户/代理、折叠工作台）。跑之前备份、跑完还原，
// 避免测试数据留进用户的词库和生图设置。
const MUTABLE = [
  path.join(PROJECT_DIR, 'data', 'artist_group_tags.json'),
  path.join(PROJECT_DIR, 'data', 'sections.json'),
  path.join(PROJECT_DIR, 'data', 'prompt_imports.json'),
  path.join(PROJECT_DIR, 'data', 'generate', 'settings.json')
];
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
// 还原备份必须放在不会被随手清理的位置（.scratch/ 会被 rm -rf 扫掉，曾因此丢掉真实布局），
// 统一收进 data/.backups/ 与主进程 backupFile() 的备份同级。
const backupDir = path.join(PROJECT_DIR, 'data', '.backups', `smoke-restore-${stamp}`);
const saved = [];
for (const file of MUTABLE) {
  if (!fs.existsSync(file)) continue;
  fs.mkdirSync(backupDir, { recursive: true });
  const copy = path.join(backupDir, file.slice(PROJECT_DIR.length + 1).replace(/[\\/]/g, '__'));
  fs.copyFileSync(file, copy);
  saved.push([file, copy]);
}

let status = 1;
try {
  const child = spawnSync(found.bin, args, { stdio: 'inherit', cwd: APP_DIR, env });
  status = child.status ?? 1;
} finally {
  const failed = [];
  for (const [file, copy] of saved) {
    try { fs.copyFileSync(copy, file); } catch (e) { failed.push([file, e && e.message]); }
  }
  if (failed.length) {
    // 还原失败必须喊出来，并且保留备份目录——否则用户数据就静默变成测试数据了。
    console.error('\n[冒烟] 数据还原失败，真实数据可能已被测试改动：');
    for (const [file, msg] of failed) console.error(`  - ${file}\n    ${msg}`);
    console.error(`[冒烟] 备份保留在：${backupDir}\n`);
  } else {
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch { /* 备份清理失败可忽略 */ }
  }
  try { fs.rmSync(smokeUserData, { recursive: true, force: true }); } catch { /* 临时 userData 清理失败可忽略 */ }
  if (failed.length) status = status || 2;
}
process.exit(status);
