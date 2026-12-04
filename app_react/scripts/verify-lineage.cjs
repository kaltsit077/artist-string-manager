// 版本关系（workId / parentId / number / branchId / branchNumber）的确定性单测。
// 纯函数模块在 electron/lib/lineage.ts，这里用 esbuild 现场打包后直接调，不依赖 Electron。
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const out = path.join(os.tmpdir(), `lineage-${process.pid}-${Date.now()}.cjs`);
require('esbuild').buildSync({
  entryPoints: [path.join(__dirname, '..', 'electron', 'lib', 'lineage.ts')],
  bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'silent'
});
const L = require(out);
fs.unlinkSync(out);

let pass = 0;
const fails = [];
function check(name, fn) {
  try { fn(); pass += 1; console.log(`PASS ${name}`); }
  catch (error) { fails.push([name, error]); console.log(`FAIL ${name} — ${error.message}`); }
}
const rec = (id, extra = {}) => ({ id, createdAt: '2026/12/4 00:00:00', ...extra });
const byId = (list, id) => list.find(item => item.id === id);
// 删除类用例会就地改关系字段，每个用例拿独立副本，避免互相污染。
const clone = list => JSON.parse(JSON.stringify(list));

// ---------- 迁移 ----------
check('旧记录补齐关系字段：各自成线，operation 按 reference 推断', () => {
  const { list, migrated } = L.normalizeHistory([
    rec('a', { prompt: 'x' }),
    rec('b', { prompt: 'y', reference: true })
  ]);
  assert.equal(migrated, true);
  assert.deepEqual(
    { workId: list[0].workId, parentId: list[0].parentId, number: list[0].number, branchId: list[0].branchId, branchNumber: list[0].branchNumber },
    { workId: 'a', parentId: null, number: 1, branchId: 'a', branchNumber: 0 }
  );
  assert.equal(list[0].operation.kind, 'generate');
  assert.equal(list[1].operation.kind, 'img2img');
  assert.equal(list[1].workId, 'b');
});

check('迁移幂等：第二次不再改动', () => {
  const first = L.normalizeHistory([rec('a'), rec('b', { reference: true })]);
  const second = L.normalizeHistory(first.list);
  assert.equal(second.migrated, false);
  assert.deepEqual(second.list, first.list);
});

check('悬空 parentId 退化为根，不丢记录', () => {
  const { list } = L.normalizeHistory([rec('a', { parentId: 'missing' })]);
  assert.equal(list[0].parentId, null);
  assert.equal(list[0].workId, 'a');
});

check('环状 parent 被打断（a→b→a 不产生死循环）', () => {
  const { list } = L.normalizeHistory([
    rec('a', { parentId: 'b' }),
    rec('b', { parentId: 'a' })
  ]);
  assert.equal(list.filter(item => item.parentId === null).length >= 1, true);
  assert.equal(list.every(item => item.workId), true);
});

check('workId 归到真正的根，历史脏值被纠正', () => {
  const { list } = L.normalizeHistory([
    rec('a', { workId: 'wrong' }),
    rec('b', { parentId: 'a', workId: 'wrong' })
  ]);
  assert.equal(byId(list, 'b').workId, 'a');
});

check('重号与缺号被补成作品内唯一编号', () => {
  const { list } = L.normalizeHistory([
    rec('a', { workId: 'a', parentId: null, number: 1 }),
    rec('b', { workId: 'a', parentId: 'a', number: 1 }),
    rec('c', { workId: 'a', parentId: 'b' })
  ]);
  const numbers = L.workOf(list, 'a').map(item => item.number);
  assert.deepEqual(numbers, [1, 2, 3]);
});

// ---------- 发号与分支 ----------
const base = L.normalizeHistory([rec('v1')]).list;

check('根版本：number 1 / 主线 / 自己是分支首版', () => {
  const f = L.appendLineage([], { id: 'v1' });
  assert.deepEqual(
    { workId: f.workId, parentId: f.parentId, number: f.number, branchId: f.branchId, branchNumber: f.branchNumber },
    { workId: 'v1', parentId: null, number: 1, branchId: 'v1', branchNumber: 0 }
  );
});

const v2 = { ...base[0], id: 'v2', ...L.appendLineage(base, { id: 'v2', parentId: 'v1' }) };
const line2 = [v2, ...base];

check('顺着末端长：编号 +1，继承 branchId / branchNumber', () => {
  assert.equal(v2.number, 2);
  assert.equal(v2.workId, 'v1');
  assert.equal(v2.branchId, 'v1');
  assert.equal(v2.branchNumber, 0);
});

const v3 = { ...v2, id: 'v3', ...L.appendLineage(line2, { id: 'v3', parentId: 'v2' }) };
const line3 = [v3, ...line2];

check('从中间分叉：新分支号 + 自己当 branchId，编号仍全局递增', () => {
  const fork = L.appendLineage(line3, { id: 'v4', parentId: 'v1' });
  assert.equal(fork.number, 4);
  assert.equal(fork.branchId, 'v4');
  assert.equal(fork.branchNumber, 1);
  assert.equal(fork.workId, 'v1');
});

const fork = { ...v3, id: 'v4', ...L.appendLineage(line3, { id: 'v4', parentId: 'v1' }) };
const line4 = [fork, ...line3];

check('分支上继续：继承分支归属，不再开新分支号', () => {
  const next = L.appendLineage(line4, { id: 'v5', parentId: 'v4' });
  assert.equal(next.number, 5);
  assert.equal(next.branchId, 'v4');
  assert.equal(next.branchNumber, 1);
});

check('parentId 不存在时按新作品根处理', () => {
  const next = L.appendLineage(line4, { id: 'v9', parentId: 'ghost' });
  assert.equal(next.workId, 'v9');
  assert.equal(next.parentId, null);
  assert.equal(next.number, 1);
  assert.equal(next.branchNumber, 0);
});

// 完整的一条线：主线 v1→v2→v3，分支 v4（从 v1 分出）→ v5
const v5rec = { ...fork, id: 'v5', ...L.appendLineage(line4, { id: 'v5', parentId: 'v4' }) };
const full = [v5rec, ...line4];

// ---------- 删除 ----------
check('删中间一版：子版挂到祖父，编号保留', () => {
  const { list, removed, reparented } = L.deleteVersion(clone(line3), 'v2');
  assert.equal(removed.id, 'v2');
  assert.equal(reparented, 1);
  assert.equal(byId(list, 'v3').parentId, 'v1');
  assert.equal(byId(list, 'v3').number, 3);
});

check('删分支首版：子版接任 branchId', () => {
  const { list } = L.deleteVersion(clone(full), 'v4');
  const child = byId(list, 'v5');
  assert.equal(child.parentId, 'v1');
  assert.equal(child.branchId, 'v5');
});

check('删根：每个子版提升为独立作品的根，整棵子树改 workId', () => {
  const { list, promoted } = L.deleteVersion(clone(line3), 'v1');
  assert.equal(promoted, 1);
  const v2 = byId(list, 'v2');
  const v3 = byId(list, 'v3');
  assert.equal(v2.parentId, null);
  assert.equal(v2.workId, 'v2');
  assert.equal(v2.number, 1);
  assert.equal(v3.workId, 'v2');
  assert.equal(L.workOf(list, 'v2').length, 2);
});

check('删除不存在的版本返回空结果，不改列表', () => {
  const { list, removed } = L.deleteVersion(clone(line3), 'nope');
  assert.equal(removed, null);
  assert.equal(list.length, line3.length);
});

// ---------- 保留策略 ----------
check('保留策略按作品整条保留，不从中间截断', () => {
  const list = [
    rec('a1', { workId: 'a', number: 1 }), rec('a2', { workId: 'a', parentId: 'a1', number: 2 }),
    rec('b1', { workId: 'b', number: 1 }), rec('b2', { workId: 'b', parentId: 'b1', number: 2 }),
    rec('c1', { workId: 'c', number: 1 })
  ];
  const kept = L.trimHistory(list, { maxWorks: 2, maxRecords: 100 });
  assert.deepEqual(kept.map(item => item.id), ['a1', 'a2', 'b1', 'b2']);
});

check('记录总量超限时丢掉整条旧作品，最新作品无论多大都保留', () => {
  const big = Array.from({ length: 6 }, (_, i) => rec(`a${i}`, { workId: 'a', number: i + 1 }));
  const list = [...big, rec('b1', { workId: 'b' }), rec('c1', { workId: 'c' })];
  const kept = L.trimHistory(list, { maxWorks: 10, maxRecords: 6 });
  assert.deepEqual([...new Set(kept.map(item => item.workId))], ['a']);
});

// ---------- 查询 ----------
check('childrenOf / descendantsOf 只返回本支', () => {
  const kids = L.childrenOf(full, 'v1').map(item => item.id).sort();
  assert.deepEqual(kids, ['v2', 'v4']);
  assert.deepEqual(L.descendantsOf(full, 'v1').map(item => item.id), ['v1', 'v2', 'v3', 'v4', 'v5']);
});

check('worksOf 统计版本数与分支数', () => {
  const [work] = L.worksOf(full);
  assert.equal(work.workId, 'v1');
  assert.equal(work.versions, 5);
  assert.equal(work.branches, 2);
});

check('branchLabel：主线 / 分支 N / 重命名优先', () => {
  assert.equal(L.branchLabel(0), '主线');
  assert.equal(L.branchLabel(2), '分支 2');
  assert.equal(L.branchLabel(2, { v4: '改画风' }, 'v4'), '改画风');
});

console.log(`\nLINEAGE: ${pass} passed, ${fails.length} failed`);
if (fails.length) process.exit(1);
