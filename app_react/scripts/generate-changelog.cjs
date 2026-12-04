#!/usr/bin/env node
// 从提交记录生成更新说明：人读的 docs/CHANGELOG.md + 渲染层可直接导入的 changelog.generated.ts。
// 规则见根目录 CONTRIBUTING.md：feat→新增，fix→修复，其余→改进，chore/merge 跳过。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'app_react');
const version = process.argv[2] || JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;

function git(args) {
  try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
}

let range = [];
const lastTag = git(['describe', '--tags', '--abbrev=0']).trim();
if (lastTag) range = [`${lastTag}..HEAD`];
const raw = git(['log', '--no-merges', '--date=short', '--pretty=format:%ad%x1f%s%x1e', ...range]);
const groups = { added: [], fixed: [], improved: [] };
const seen = new Set();
for (const line of raw.split('\u001e')) {
  const text = line.trim();
  if (!text) continue;
  const sep = text.indexOf('\u001f');
  if (sep < 0) continue;
  const date = text.slice(0, sep).trim();
  let subject = text.slice(sep + 1).trim();
  const lower = subject.toLowerCase();
  if (/^chore(\(|:)/.test(lower) || /^merge\b/.test(lower)) continue;
  let bucket = 'improved';
  const match = subject.match(/^(feat|fix|refactor|perf|docs|style|test|build)(\([^)]*\))?:\s*(.*)$/i);
  if (match) {
    const kind = match[1].toLowerCase();
    subject = match[3].trim();
    bucket = kind === 'feat' ? 'added' : kind === 'fix' ? 'fixed' : 'improved';
  }
  if (!subject || seen.has(subject)) continue;
  seen.add(subject);
  groups[bucket].push({ date, subject });
}

const today = new Date().toLocaleDateString('sv-SE'); // 本机日期 YYYY-MM-DD，避免 UTC 跨日
const title = `## ${version} · ${today}`;
const sections = [
  ['新增', groups.added], ['改进', groups.improved], ['修复', groups.fixed]
].filter(([, items]) => items.length).map(([label, items]) =>
  `### ${label}\n\n${items.map(item => `- ${item.subject} (${item.date})`).join('\n')}`
).join('\n\n');
const markdown = `# 更新说明\n\n${title}\n\n${sections || '暂无提交记录。'}\n`;

const docsDir = path.join(ROOT, 'docs');
fs.mkdirSync(docsDir, { recursive: true });
fs.writeFileSync(path.join(docsDir, 'CHANGELOG.md'), markdown);

const ts = `// 由 scripts/generate-changelog.cjs 从 git log 自动生成，请勿手改。\nexport const CHANGELOG_MARKDOWN = ${JSON.stringify(markdown)};\n`;
fs.writeFileSync(path.join(APP, 'src', 'lib', 'changelog.generated.ts'), ts);
console.log(`changelog: ${version} · ${groups.added.length + groups.improved.length + groups.fixed.length} 条`);
