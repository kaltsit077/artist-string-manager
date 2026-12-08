// 一次性清理：删掉历次 GUI 冒烟在真实数据里留下的测试词条/分组/布局污染。
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.resolve(__dirname, '..', '..', 'data');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const GROUPS = path.join(DATA, 'artist_group_tags.json');
const SETTINGS = path.join(DATA, 'generate', 'settings.json');
// 备份统一进 data/.backups/，和主进程的 backupFile() 保持同一条约定。
const BACKUPS = path.join(DATA, '.backups');

const writeAtomic = (file, value) => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
};

fs.mkdirSync(BACKUPS, { recursive: true });
fs.copyFileSync(GROUPS, path.join(BACKUPS, `artist_group_tags.json.before-smoke-${stamp}.bak`));

const groups = JSON.parse(fs.readFileSync(GROUPS, 'utf8'));
let removedTags = 0;
for (const [name, group] of Object.entries(groups)) {
  if (!Array.isArray(group.tags)) continue;
  const before = group.tags.length;
  group.tags = group.tags.filter(tag => !/^smoke_?/i.test(String(tag && tag.text || '')));
  removedTags += before - group.tags.length;
}
let removedGroups = 0;
for (const [name, group] of Object.entries(groups)) {
  if (/^冒烟/.test(name) && (group.tags || []).length === 0) { delete groups[name]; removedGroups++; }
}
writeAtomic(GROUPS, groups);

// workbenchLayout 是用户自己拖出来的模块显隐/折叠状态，不是冒烟残留：
// 现在 gui-smoke 跑前会备份、跑后还原设置文件，这里不再删它，避免削掉真实偏好。
let layoutReset = false;
if (fs.existsSync(SETTINGS)) {
  fs.copyFileSync(SETTINGS, path.join(BACKUPS, `settings.json.before-smoke-${stamp}.bak`));
  const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  if (Array.isArray(settings.groups)) settings.groups = settings.groups.filter(name => !/^冒烟/.test(String(name)));
  writeAtomic(SETTINGS, settings);
}

console.log(JSON.stringify({ removedTags, removedGroups, layoutReset }));
