#!/usr/bin/env node
// PrismRT M14 驗證：LOD 選級／version 失效／benchmark 輸出／工具鏈存在性

import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Geometry } from '../src/core/geometry.js';
import { Frustum } from '../src/core/frustum.js';
import { Mat4 } from '../src/core/math.js';
import { LODGroup, LODLevel, registerLOD, createLOD, getLOD, listLODs } from '../src/core/lod.js';
import { runBenchmark, formatTable } from '../scripts/benchmark.mjs';
import { loadPlaywright, startServer } from '../scripts/visual_regression.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
const failures = [];
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function assertClose(a, b, eps = 1e-6, msg = '') {
  if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg} expected ${b}, got ${a} (eps ${eps})`);
}
function assertThrows(fn, pattern, msg = '') {
  let threw = false;
  try { fn(); } catch (e) {
    threw = true;
    if (pattern && !pattern.test(String(e.message))) throw new Error(`${msg} wrong error: ${e.message}`);
  }
  if (!threw) throw new Error(`${msg} expected throw`);
}

function _tri(name, maxX = 1) {
  return new Geometry({
    positions: new Float32Array([-1, 0, 0, maxX, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    name,
  });
}

// ============ 1. LOD 選級 ============

test('M14: LOD 依距離選級（升序、邊界、最遠降級）', () => {
  const group = new LODGroup({ levels: [
    { geometry: _tri('hi'), distance: 0 },
    { geometry: _tri('mid'), distance: 10 },
    { geometry: _tri('lo'), distance: 30 },
  ] });
  assert(group.levels.map((l) => l.distance).join(',') === '0,10,30', 'levels should be sorted ascending');
  assert(group.select([0, 0, 3]).geometry.name === 'hi', 'near -> hi');
  assert(group.select([0, 0, 10]).geometry.name === 'mid', 'distance == 10 -> mid');
  assert(group.select([0, 0, 29.99]).geometry.name === 'mid', 'mid range');
  assert(group.select([0, 0, 30]).geometry.name === 'lo', 'distance == 30 -> lo');
  assert(group.select([0, 0, 500]).geometry.name === 'lo', 'far -> lo');
});

test('M14: LODGroup 加入順序排序與空群組錯誤', () => {
  const group = new LODGroup();
  group.addLevel({ geometry: _tri('far'), distance: 50 });
  group.addLevel({ geometry: _tri('near'), distance: 5 });
  assert(group.levels[0].geometry.name === 'near', 'addLevel should re-sort');
  const empty = new LODGroup();
  assertThrows(() => empty.select([0, 0, 0]), /LODGroup\.select requires at least one level/);
});

// ============ 2. version 失效 ============

test('M14: Geometry.version 失效 LODLevel AABB 快取', () => {
  const g = _tri('tri');
  const level = new LODLevel({ geometry: g, distance: 0 });
  assertClose(level.getBounds().max.x, 1, 1e-6, 'initial max.x');
  const cached = level.getBounds();
  assert(level.getBounds() === cached, 'bounds should be cached until version changes');
  g.positions[3] = 6;
  g.version = (g.version || 0) + 1;
  assertClose(level.getBounds().max.x, 6, 1e-6, 'max.x after version bump');
  assert(level.getBounds() !== cached, 'cache should be replaced');
});

test('M14: version 失效 LODGroup 世界 AABB', () => {
  const g = _tri('tri');
  const group = new LODGroup({ position: [10, 0, 0], levels: [{ geometry: g }] });
  assertClose(group.getWorldBounds().max.x, 11, 1e-6, 'world max.x initial');
  g.positions[3] = 4;
  g.version++;
  assertClose(group.getWorldBounds().max.x, 14, 1e-6, 'world max.x after version bump');
});

// ============ 3. M10 視錐剔除 ============

test('M14: M10 Frustum 視錐剔除接合', () => {
  const frustum = new Frustum(new Mat4().perspective(Math.PI / 2, 1, 0.1, 100));
  const group = new LODGroup({ levels: [{ geometry: _tri('tri') }] });
  group.setPosition([0, 0, -5]);
  let r = group.update([0, 0, 0], frustum);
  assert(r.visible === true && r.culled === false, 'object in front should be visible');
  group.setPosition([1000, 0, -5]);
  r = group.update([0, 0, 0], frustum);
  assert(r.culled === true && r.visible === false, 'object far to the side should be culled');
  assert(group.update([0, 0, 0]).culled === false, 'no frustum -> no culling');
});

// ============ 4. registerLOD / applyTo ============

test('M14: registerLOD / createLOD / listLODs', () => {
  const name = `m14_${Date.now()}`;
  const factory = (opts) => new LODGroup({ levels: [{ geometry: _tri('x') }, ...(opts.levels || [])] });
  registerLOD(name, factory);
  assert(listLODs().includes(name), 'registered name listed');
  assert(getLOD(name) === factory, 'getLOD returns factory');
  const created = createLOD(name, {});
  assert(created instanceof LODGroup && created.levels.length === 1, 'createLOD returns group');
  assertThrows(() => registerLOD('', () => {}), /non-empty string name/);
  assertThrows(() => registerLOD('bad', 123), /requires a function/);
  assertThrows(() => getLOD('__prismrt_missing__'), /unknown LOD factory/);
});

test('M14: applyTo duck-typing 套用 geometry / visible', () => {
  const group = new LODGroup({ levels: [
    { geometry: _tri('hi'), distance: 0 },
    { geometry: _tri('lo'), distance: 10 },
  ] });
  const mesh = { visible: false };
  const r = group.applyTo(mesh, [0, 0, 20]);
  assert(mesh.geometry.name === 'lo' && mesh.visible === true, 'mesh should receive selected level');
  assert(r.level === group.levels[1] && r.index === 1, 'result should report selected level');
});

// ============ 5. 參數校驗 ============

test('M14: LOD 參數校驗', () => {
  assertThrows(() => new LODLevel({}), /requires a Geometry/);
  assertThrows(() => new LODLevel({ geometry: _tri('x'), distance: -1 }), /must be >= 0/);
  assertThrows(() => new LODGroup({ position: 'bad' }), /LODGroup position/);
  assertThrows(() => new LODGroup({ levels: {} }), /levels must be an array/);
  assertThrows(() => new LODGroup({ levels: [{ geometry: _tri('x') }] }).update([0, 0, 0], {}), /frustum must be a Frustum/);
});

// ============ 6. benchmark 基本輸出 ============

test('M14: benchmark 基本輸出', () => {
  const results = runBenchmark({ iterations: 1 });
  assert(results.length >= 5, `benchmark items ${results.length}`);
  for (const r of results) {
    assert(typeof r.name === 'string' && r.name.length > 0, 'benchmark name');
    assert(r.iterations === 1, 'benchmark iterations');
    assert(Number.isFinite(r.totalMs) && r.totalMs >= 0, 'benchmark totalMs');
    assert(Number.isFinite(r.perMs), 'benchmark perMs');
    assert(Number.isFinite(r.heapDeltaMB), 'benchmark heapDeltaMB');
    assert(r.detail.length > 0, 'benchmark detail');
  }
  const table = formatTable(results);
  assert(table.includes('|') && table.includes('項目'), 'table format');
  for (const key of ['BVH 構建', '幾何生成', '圖集打包', '導入解析']) {
    assert(table.includes(key), `table should contain ${key}`);
  }
});

// ============ 7. 工具鏈存在性 ============

test('M14: 工具鏈檔案與 CI 存在性', () => {
  const files = [
    'src/core/lod.js',
    'scripts/benchmark.mjs',
    'scripts/visual_regression.mjs',
    '.github/workflows/ci.yml',
    'tests/verify_m14.mjs',
    'tests/verify_gpu.html',
  ];
  for (const rel of files) assert(existsSync(join(ROOT, rel)), `missing ${rel}`);
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  for (const key of ['node-version: 22', 'verify_core.mjs', 'verify_m13.mjs', 'verify_m14.mjs', 'build.mjs', 'benchmark.mjs']) {
    assert(ci.includes(key), `ci.yml should contain ${key}`);
  }
});

test('M14: 視覺回歸框架與依賴提示', () => {
  assert(typeof loadPlaywright === 'function' && typeof startServer === 'function', 'visual_regression exports');
  let msg = '';
  try { loadPlaywright(); } catch (err) { msg = err.message; }
  if (msg) {
    assert(msg.includes('Playwright') && msg.includes('npm i -D playwright'), 'dependency hint should include install steps');
  }
});

test('M14: 本機靜態伺服器可提供 verify_gpu.html', async () => {
  const { server, url } = await startServer();
  try {
    assert(url.includes('/tests/verify_gpu.html'), 'server url');
    const res = await fetch(url);
    assert(res.status === 200, `status ${res.status}`);
    const html = await res.text();
    assert(html.includes('__gpuTestResult'), 'served html should contain gpu test hook');
  } finally {
    await new Promise((done) => server.close(done));
  }
});

// ============ 主執行器 ============

let current = '';
for (const t of tests) {
  current = t.name;
  try {
    await t.fn();
    passed++;
    console.log(`  PASS  ${t.name}`);
  } catch (err) {
    failures.push({ name: t.name, error: err });
    console.log(`  FAIL  ${t.name}\n        ${err.message}`);
  }
}
console.log(`\nPrismRT verify_m14: ${passed}/${tests.length} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.error(`\n[FAIL] ${f.name}\n${f.error.stack}`);
  process.exit(1);
}
