const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const appOutDir = path.resolve(__dirname, '..', 'release-js-prompt', 'artist-string-manager-win32-x64');
const localeDir = path.join(appOutDir, 'locales');
const allowedLocales = new Set(['en-US.pak', 'zh-CN.pak']);

if (!fs.existsSync(localeDir) || !fs.statSync(localeDir).isDirectory()) {
  throw new Error(`Electron locale directory not found: ${localeDir}`);
}

let removed = 0;
let savedBytes = 0;
for (const entry of fs.readdirSync(localeDir, { withFileTypes: true })) {
  if (!entry.isFile() || !/^[a-z]{2,3}(?:-(?:[A-Z]{2,3}|[0-9]{3}))?\.pak$/.test(entry.name)) continue;
  if (allowedLocales.has(entry.name)) continue;
  const file = path.join(localeDir, entry.name);
  savedBytes += fs.statSync(file).size;
  fs.unlinkSync(file);
  removed++;
}

for (const locale of allowedLocales) {
  if (!fs.existsSync(path.join(localeDir, locale))) {
    throw new Error(`Required Electron locale is missing: ${locale}`);
  }
}

// 清除可能从沙箱工作区继承的 Low Mandatory Level 完整性标签与临时 ACL，确保双击 exe 以正常 Medium 权限运行并可写 %APPDATA%。
if (process.platform === 'win32') {
  try {
    execFileSync('icacls', [path.resolve(__dirname, '..', 'release-js-prompt'), '/reset', '/T', '/C', '/Q'], { stdio: 'ignore' });
    execFileSync('icacls', [path.resolve(__dirname, '..', 'release-js-prompt'), '/setintegritylevel', 'Medium:(OI)(CI)', '/T', '/C', '/Q'], { stdio: 'ignore' });
  } catch {}
}

console.log(`Kept zh-CN and en-US; removed ${removed} locale packs (${(savedBytes / 1024 / 1024).toFixed(1)} MB).`);
