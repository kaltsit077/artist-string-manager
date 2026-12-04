// 一次性清理：删掉历次 GUI 冒烟在真实数据里留下的测试词条/分组/布局污染。
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DATA = path.resolve(__dirname, '..', '..', 'data');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const GROUPS = path.join(DATA, 'artist_group_tags.json');
const SETTINGS = path.join(DATA, 'generate', 'settings.json');

const writeAtomic = (file, value) => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
};

fs.copyFileSync(GROUPS, `${GROUPS}.before-smoke-${stamp}.bak`);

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

let layoutReset = false;
if (fs.existsSync(SETTINGS)) {
  fs.copyFileSync(SETTINGS, `${SETTINGS}.before-smoke-${stamp}.bak`);
  const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  if (settings.workbenchLayout) { delete settings.workbenchLayout; layoutReset = true; }
  if (Array.isArray(settings.groups)) settings.groups = settings.groups.filter(name => !/^冒烟/.test(String(name)));
  writeAtomic(SETTINGS, settings);
}

console.log(JSON.stringify({ removedTags, removedGroups, layoutReset }));
