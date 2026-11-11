'use strict';

// NAI5 提示词解析与自动分类。纯函数，不做任何文件读写，便于单独测试。
// 解析目标：把一整段提示词拆成独立词条，保留原始权重、括号与嵌套结构。

const CATEGORY_TREE = [
  { key: '画师', layout: 'cards' },
  { key: '画师/2D', parent: '画师', label: '2D', layout: 'cards' },
  { key: '画师/油画', parent: '画师', label: '油画', layout: 'cards' },
  { key: '画质', layout: 'compact' },
  { key: '画风', layout: 'compact' },
  { key: '肌肤与材质', layout: 'compact' },
  { key: '光影', layout: 'compact' },
  { key: '色彩', layout: 'compact' },
  { key: '背景', layout: 'compact' },
  { key: '人物与角色', layout: 'compact' },
  { key: '动作与姿势', layout: 'compact' },
  { key: '服装', layout: 'compact' },
  { key: '表情', layout: 'compact' },
  { key: '构图与镜头', layout: 'compact' },
  { key: '其他', layout: 'compact' },
  { key: '整合串', layout: 'cards' }
];

const CATEGORY_KEYS = CATEGORY_TREE.map(c => c.key);
const MERGE_STRING = '整合串';

// 段落标记 <画师> 之类，优先于关键词规则。
const SECTION_MAP = new Map([
  ['画师', '画师/2D'], ['artist', '画师/2D'], ['画师串', '画师/2D'], ['2d', '画师/2D'], ['画师/2d', '画师/2D'],
  ['油画', '画师/油画'],
  ['画质', '画质'], ['质量', '画质'], ['质量标签', '画质'],
  ['画风', '画风'], ['风格', '画风'],
  ['肌肤与材质', '肌肤与材质'], ['肌肤', '肌肤与材质'], ['材质', '肌肤与材质'],
  ['光影', '光影'], ['光影与材质', '光影'], ['光照', '光影'],
  ['色彩', '色彩'], ['颜色', '色彩'], ['色调', '色彩'],
  ['背景', '背景'], ['场景', '背景'], ['构图与场景', '背景'],
  ['人物与角色', '人物与角色'], ['人物', '人物与角色'], ['角色', '人物与角色'], ['外貌和身体', '人物与角色'],
  ['动作与姿势', '动作与姿势'], ['动作', '动作与姿势'], ['姿势', '动作与姿势'], ['动作姿势', '动作与姿势'],
  ['服装', '服装'], ['衣着', '服装'],
  ['表情', '表情'],
  ['构图与镜头', '构图与镜头'], ['构图', '构图与镜头'], ['镜头', '构图与镜头'],
  ['其他', '其他'], ['整合串', '整合串']
]);

// 关键词规则。命中得分按关键词长度累计，得分最高者胜出；全不命中则不分类，交给人工确认。
const RULES = [
  { cat: '画师', words: ['artist:', 'artist :', 'artist_name', 'by artist', '画师'] },
  { cat: '画质', words: ['masterpiece', 'best quality', 'high quality', 'very aesthetic', 'absurdres', 'highres', 'high resolution', 'ultra detailed', 'extremely detailed', 'year 20', 'official art', '8k', '4k', 'sharp details', 'quality'] },
  { cat: '画风', words: ['semi-realistic', 'photorealistic', 'realistic rendering', 'anime', 'cg', 'rendering', 'painterly', 'oil painting', 'watercolor', 'sketch', 'lineart', '3d', '2.5d', 'illustration', 'cel shading', 'shading', 'gradient', 'stylized', 'pixel art', 'style'] },
  { cat: '肌肤与材质', words: ['skin', 'pores', 'subsurface', 'microtexture', 'texture', 'material', 'fabric', 'leather', 'metal', 'translucent', 'shader', 'glossy', 'matte'] },
  { cat: '光影', words: ['subsurface scattering', 'lighting', 'light', 'shadow', 'illumination', 'ray tracing', 'ambient occlusion', 'global illumination', 'reflection', 'backlight', 'glow', 'bloom', 'chiaroscuro', 'specular', 'volumetric', 'contrast'] },
  { cat: '色彩', words: ['cool tones', 'warm tones', 'palette', 'saturation', 'monochrome', 'grayscale', 'vibrant', 'muted', 'pastel', 'color', 'colour', 'tone', 'hue', 'sepia'] },
  { cat: '背景', words: ['background', 'backdrop', 'scenery', 'sky', 'clouds', 'room', 'indoor', 'outdoor', 'landscape', 'city', 'street', 'forest', 'garden', 'beach', 'night', 'window', 'curtains', 'wall', 'bokeh'] },
  { cat: '服装', words: ['shirt', 'skirt', 'dress', 'uniform', 'jacket', 'coat', 'pants', 'shorts', 'shoes', 'boots', 'hat', 'gloves', 'socks', 'clothes', 'outfit', 'wear', 'costume', 'kimono', 'swimsuit', 'lingerie', 'ribbon', 'necklace'] },
  { cat: '表情', words: ['smile', 'expression', 'blush', 'tears', 'crying', 'angry', 'open mouth', 'closed eyes', 'eyebrows', 'smirk', 'frown', 'laughing'] },
  { cat: '动作与姿势', words: ['standing', 'sitting', 'lying', 'walking', 'running', 'pose', 'posing', 'action', 'kneeling', 'jumping', 'leaning', 'crossed legs', 'hand on hip', 'holding', 'arms up', 'spread arms'] },
  { cat: '构图与镜头', words: ['composition', 'camera', 'close-up', 'from above', 'from below', 'wide shot', 'depth of field', 'perspective', 'angle', 'lens', 'focus', 'framing', 'panorama', 'full body', 'portrait', 'cropped'] },
  { cat: '人物与角色', words: ['1girl', '2girls', '1boy', '2boys', 'girl', 'boy', 'woman', 'man', 'character', 'hair', 'eyes', 'face', 'body', 'breasts', 'thighs', 'arms', 'legs', 'hands', 'wrinkles', 'mole'] }
];

function normalizeSection(name) {
  const key = String(name || '').trim();
  if (!key) return null;
  return SECTION_MAP.get(key.toLowerCase()) || SECTION_MAP.get(key) || null;
}

// 兼容不同输入法/来源的标点：全角逗号、顿号、小逗号都当分隔符；各类加粗/全角括号参与嵌套计数。
const SEPARATORS = new Set([',', '\n', '\r', '\uFF0C', '\u3001', '\uFE50', '\uFE51', '\uFE10', '\uFE11']);
const OPENER = '({[<（｛［【〔';
const CLOSER = ')}]>）｝］】〕';
const BULLET_RE = /^(?:[-*•·]\s+|\d+[.)]\s+)/;
const NEGATIVE_RE = /^(?:negative prompt|negative ?prompts?|负面提示词|反向提示词|负面)\s*[:：]?\s*(.*)$/i;

// 按顶层逗号/换行拆分；各类括号内部以及成对的 :: 权重块内部的逗号不参与拆分，括号内的标点按原文保留。
// 只有能就近找到收尾 :: 的权重块才受保护，避免一个漏写的 :: 把整段提示词吞成一个词条。
function splitTopLevel(input) {
  const text = String(input == null ? '' : input).replace(/：：/g, '::');
  const out = [];
  let buf = '';
  let depth = 0;
  const push = () => { const t = buf.trim().replace(BULLET_RE, '').trim(); if (t) out.push(t); buf = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) { buf += c + text[i + 1]; i++; continue; }
    if (OPENER.includes(c)) { depth++; buf += c; continue; }
    if (CLOSER.includes(c)) { depth = Math.max(0, depth - 1); buf += c; continue; }
    if (depth === 0 && c === ':' && text[i + 1] === ':') {
      const close = text.indexOf('::', i + 2);
      if (close > i + 1) { buf += text.slice(i, close + 2); i = close + 1; continue; }
      buf += '::'; i++; continue;
    }
    if (depth === 0 && SEPARATORS.has(c)) { push(); continue; }
    buf += c;
  }
  push();
  return out;
}

const WEIGHT_RE = /^([0-9]+(?:\.[0-9]+)?)\s*::\s*([\s\S]*?)\s*::$/;

function parseToken(raw) {
  let section = '';
  let text = String(raw || '').trim();
  let guard = 0;
  let m;
  while (guard++ < 4 && (m = text.match(/^<([^<>]{1,24})>\s*/))) {
    const next = normalizeSection(m[1]);
    if (!section) section = m[1].trim();
    text = text.slice(m[0].length);
    if (next && m[1].trim() === text) break;
  }
  if (!text) return { raw, text: '', weight: 1, section, marker: true };
  let weight = 1;
  const wm = text.match(WEIGHT_RE);
  if (wm) { weight = Number(wm[1]); text = wm[2]; }
  else if (text.startsWith('::') && text.endsWith('::') && text.length > 4) text = text.slice(2, -2);
  const num = Number.isFinite(weight) ? weight : 1;
  return { raw, text: text.trim(), weight: Math.min(10, Math.max(0, num)), section, marker: false };
}

function keywordCategory(text) {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  let best = null;
  for (const rule of RULES) {
    let score = 0;
    for (const word of rule.words) if (t.includes(word)) score += word.length;
    if (score > 0 && (!best || score > best.score)) best = { cat: rule.cat, score };
  }
  return best ? best.cat : null;
}

function classify(entry) {
  return normalizeSection(entry.section) || keywordCategory(entry.text);
}

function parsePrompt(input) {
  const entries = [];
  let markers = 0;
  let currentSection = '';
  let negative = false;
  for (const raw of splitTopLevel(input)) {
    const negativeHeader = raw.match(NEGATIVE_RE);
    if (negativeHeader) {
      negative = true; markers++;
      const rest = negativeHeader[1].trim();
      if (rest) {
        const item = parseToken(rest);
        if (item.text) { item.section = ''; item.negative = true; item.suggested = null; entries.push(item); }
      }
      continue;
    }
    const entry = parseToken(raw);
    if (entry.marker) { markers++; if (entry.section) { currentSection = entry.section; negative = false; } continue; }
    if (!entry.text) continue;
    if (entry.section) { currentSection = entry.section; negative = false; }
    else entry.section = currentSection;
    entry.negative = negative;
    if (negative) {
      entry.suggested = null;
    } else {
      const sectionCat = normalizeSection(entry.section);
      const keywordCat = keywordCategory(entry.text);
      entry.suggested = sectionCat || keywordCat;
      // 段落标记与关键词给出不同分类时，把关键词的结论一并交出去，让用户在确认界面一眼看到冲突。
      if (sectionCat && keywordCat && keywordCat !== sectionCat) entry.alt = keywordCat;
    }
    entries.push(entry);
  }
  const counts = {};
  let unmatched = 0;
  for (const e of entries) {
    if (e.suggested) counts[e.suggested] = (counts[e.suggested] || 0) + 1;
    else unmatched++;
  }
  return { entries, stats: { total: entries.length, markers, unmatched, counts } };
}

module.exports = { CATEGORY_TREE, CATEGORY_KEYS, MERGE_STRING, parsePrompt, splitTopLevel, parseToken, classify, keywordCategory, normalizeSection };
