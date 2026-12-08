#!/usr/bin/env node
// app_react 启动器。
//
// 解决的问题（都是在迁移过程中真实踩到的）：
//   1. app_react/node_modules 里可能没有下载 Electron 二进制（只装了 npm 包），
//      则提示在 app_react 安装依赖后重试。
//   2. 某些环境（含本项目的沙箱、部分 CI）会设置 ELECTRON_RUN_AS_NODE=1，
//      它会让 Electron 退化成纯 Node 进程并以 exit 7 结束，启动时必须清掉。
//   3. 改完源码忘记重新 build 会跑旧产物（阶段 6 因此出过假 FAIL），
//      所以默认按 mtime 判断构建产物是否过期，过期才重建。
//
// 用法：
//   node scripts/start.cjs                # 需要时构建，然后启动
//   node scripts/start.cjs --no-build     # 直接启动（明确知道产物是新的）
//   node scripts/start.cjs --rebuild      # 强制重建后启动
//   node scripts/start.cjs --dry-run      # 只打印解析结果，不构建不启动
//   node scripts/start.cjs --check        # 校验二进制与环境（electron --version）
//   node scripts/start.cjs --data <dir>   # 指定数据目录（等价 ARTIST_DATA_DIR）
//   node scripts/start.cjs -- --inspect   # `--` 之后的参数原样传给 Electron
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');
const PROJECT_DIR = path.resolve(APP_DIR, '..');
const DEFAULT_DATA_DIR = path.join(PROJECT_DIR, 'data');

const argv = process.argv.slice(2);
const hasFlag = name => argv.includes(name);
const flagValue = name => {
  const index = argv.indexOf(name);
  return index > -1 && argv[index + 1] && !argv[index + 1].startsWith('-') ? argv[index + 1] : '';
};
const passthroughIndex = argv.indexOf('--');
const passthrough = passthroughIndex > -1 ? argv.slice(passthroughIndex + 1) : [];

const options = {
  noBuild: hasFlag('--no-build'),
  rebuild: hasFlag('--rebuild'),
  dryRun: hasFlag('--dry-run'),
  check: hasFlag('--check'),
  dataDir: flagValue('--data') || process.env.ARTIST_DATA_DIR || ''
};

const log = message => console.log(message);

// ---------- 1. Electron 二进制 ----------

function electronRelative(platform) {
  if (platform === 'win32') return path.join('dist', 'electron.exe');
  if (platform === 'darwin') return path.join('dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join('dist', 'electron');
}

function findElectron() {
  const rel = electronRelative(process.platform);
  const roots = [
    path.join(APP_DIR, 'node_modules', 'electron'),        // 本项目安装
    path.join(PROJECT_DIR, 'node_modules', 'electron'),    // 提升到根目录
  ];
  const found = [];
  for (const root of roots) {
    const candidate = path.join(root, rel);
    if (fs.existsSync(candidate)) found.push(candidate);
  }
  return found;
}

// ---------- 2. 构建产物是否过期 ----------

const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-electron', '.scratch', '.dev-data', '.git']);

function walkNewestMtime(target, newest = 0) {
  let stat;
  try { stat = fs.statSync(target); } catch { return newest; }
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      newest = walkNewestMtime(path.join(target, entry.name), newest);
    }
    return newest;
  }
  return Math.max(newest, stat.mtimeMs);
}

function buildState() {
  const outputs = [
    path.join(APP_DIR, 'dist', 'index.html'),
    path.join(APP_DIR, 'dist-electron', 'main.js')
  ];
  const missing = outputs.filter(file => !fs.existsSync(file));
  if (missing.length) {
    return { needed: true, reason: `missing ${missing.map(f => path.relative(APP_DIR, f)).join(', ')}` };
  }

  const sources = [
    path.join(APP_DIR, 'src'),
    path.join(APP_DIR, 'electron'),
    path.join(APP_DIR, 'quick'),
    path.join(APP_DIR, 'index.html'),
    path.join(APP_DIR, 'vite.config.ts'),
    path.join(APP_DIR, 'tsconfig.json'),
    path.join(APP_DIR, 'tsconfig.electron.json'),
    path.join(APP_DIR, 'package.json')
  ];
  let sourceTime = 0;
  for (const source of sources) sourceTime = Math.max(sourceTime, walkNewestMtime(source));
  const outputTime = Math.min(...outputs.map(file => fs.statSync(file).mtimeMs));

  if (sourceTime > outputTime) return { needed: true, reason: 'sources are newer than build output' };
  return { needed: false, reason: 'up to date' };
}

function runBuild() {
  log('[build] npm run build');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(npm, ['run', 'build'], {
    cwd: APP_DIR,
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32'   // npm.cmd 需要 shell 才能被 spawnSync 找到
  });
  if (result.error) {
    log(`[build] FAILED to start npm: ${result.error.message}`);
    return false;
  }
  if (result.status !== 0) {
    log(`[build] FAILED with exit code ${result.status}`);
    return false;
  }
  const state = buildState();
  if (state.needed) {
    log(`[build] finished but output still looks stale: ${state.reason}`);
    return false;
  }
  log('[build] done');
  return true;
}

// ---------- 3. 启动 ----------

function childEnv() {
  const env = { ...process.env };
  // 这两个变量会让 Electron 变成 Node，是本项目 exit 7 的根因。
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  if (options.dataDir) env.ARTIST_DATA_DIR = path.resolve(options.dataDir);
  return env;
}

function fail(message, hint) {
  log(`START: FAILED - ${message}`);
  if (hint) log(`  hint: ${hint}`);
  process.exit(1);
}

function main() {
  log(`app_react launcher  (${process.platform}/${process.arch}, node ${process.versions.node})`);

  const binaries = findElectron();
  if (!binaries.length) {
    fail(
      'Electron binary not found.',
      'run "npm install" in app_react to install Electron'
    );
  }
  const electron = binaries[0];
  log(`[1/3] electron: ${electron}${binaries.length > 1 ? '  (fallback available)' : ''}`);

  const state = buildState();
  const needBuild = options.rebuild || (!options.noBuild && state.needed);
  log(`[2/3] build: ${options.rebuild ? 'forced' : state.needed ? `needed (${state.reason})` : 'skip (up to date)'}`);

  const dataDir = options.dataDir ? path.resolve(options.dataDir) : DEFAULT_DATA_DIR;
  log(`[3/3] data: ${dataDir}${fs.existsSync(dataDir) ? '' : '  (not found, app will create it)'}`);

  if (options.dryRun) {
    log(`DRY_RUN: build=${needBuild ? 'yes' : 'no'} electron=${electron}`);
    return;
  }

  if (needBuild && !runBuild()) process.exit(1);

  if (options.check) {
    // --version 只走主进程初始化，不开窗口，用来验证二进制能跑 + 环境变量已清干净。
    const probe = spawnSync(electron, ['--version'], {
      cwd: APP_DIR,
      env: childEnv(),
      encoding: 'utf8',
      timeout: 30000
    });
    // electron --version 只打印版本号（如 "v42.11.18"），不包含 "electron" 字样。
    const out = `${probe.stdout || ''}${probe.stderr || ''}`.trim();
    if (probe.status !== 0 || !/v?\d+\.\d+\.\d+/.test(out)) {
      fail(`electron --version failed (status ${probe.status}): ${out.slice(0, 200)}`);
    }
    log(`START_CHECK_OK: ${out.split('\n')[0]}`);
    return;
  }

  log(`[run] ${electron} . ${passthrough.join(' ')}`.trim());
  const child = spawn(electron, ['.', ...passthrough], {
    cwd: APP_DIR,
    env: childEnv(),
    stdio: 'inherit'
  });

  child.on('error', error => fail(`failed to spawn electron: ${error.message}`));
  child.on('exit', (code, signal) => {
    if (signal) { log(`START: electron terminated by ${signal}`); process.exit(0); }
    if (code === 0) { log('START: electron exited normally'); process.exit(0); }
    if (code === 7) {
      fail(
        'electron exited with code 7',
        'ELECTRON_RUN_AS_NODE leaked into the environment; unset it and retry'
      );
    }
    log(`START: electron exited with code ${code}`);
    process.exit(code || 1);
  });
}

main();
