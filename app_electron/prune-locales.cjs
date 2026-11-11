const fs = require('node:fs');
const path = require('node:path');

const localeDir = path.resolve(__dirname, '..', 'release-js-dropdown', 'artist-string-manager-win32-x64', 'locales');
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

console.log(`Kept zh-CN and en-US; removed ${removed} locale packs (${(savedBytes / 1024 / 1024).toFixed(1)} MB).`);
