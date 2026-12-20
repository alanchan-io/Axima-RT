#!/usr/bin/env node
// PrismRT CPU 基準：BVH 構建、幾何生成、圖集打包、導入解析；零 npm 依賴、Node 可跑

import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BVH } from '../src/core/bvh.js';
import { createSphere, createBeveledBox, createLathe } from '../src/core/geometry.js';
import { TextureAtlas } from '../src/core/texture_atlas.js';
import { parseOBJ } from '../src/importers/obj_loader.js';

const SCRIPT = fileURLToPath(import.meta.url);

/** 確定性的 OBJ 文字（24x24 網格，含 v/vt/vn/f），避免依賴外部資源 */
function _makeOBJ(cols = 24, rows = 24) {
  const lines = ['# prismrt benchmark', 'o benchmark_grid'];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const x = (i / cols) * 2 - 1;
      const y = (j / rows) * 2 - 1;
      lines.push(`v ${x.toFixed(6)} ${y.toFixed(6)} 0`);
      lines.push(`vt ${(i / cols).toFixed(6)} ${(j / rows).toFixed(6)}`);
      lines.push('vn 0 0 1');
    }
  }
  const id = (i, j) => j * (cols + 1) + i + 1;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
      lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
      lines.push(`f ${a}/${a}/${a} ${c}/${c}/${c} ${d}/${d}/${d}`);
    }
  }
  return lines.join('\n');
}

/** 24 張 64x64 RGBA8 貼圖資料（確定性） */
function _makeTiles(count = 24, size = 64) {
  const tiles = [];
  for (let i = 0; i < count; i++) {
    const data = new Uint8Array(size * size * 4);
    for (let p = 0; p < data.length; p += 4) {
      data[p] = (i * 17) & 255;
      data[p + 1] = (p * 7) & 255;
      data[p + 2] = (i * 31 + p) & 255;
      data[p + 3] = 255;
    }
    tiles.push([`tile_${i}`, { width: size, height: size, data }]);
  }
  return tiles;
}

const OBJ_TEXT = _makeOBJ();
const TILES = _makeTiles();

function _bench(name, fn, iterations, detail) {
  let last;
  fn(); // warmup（不計時）
  const t0 = performance.now();
  const m0 = process.memoryUsage().heapUsed;
  for (let i = 0; i < iterations; i++) last = fn();
  const t1 = performance.now();
  const m1 = process.memoryUsage().heapUsed;
  let extra = '';
  if (detail) {
    try { extra = detail(last); } catch (err) { extra = `detail error: ${err.message}`; }
  }
  return {
    name,
    iterations,
    totalMs: t1 - t0,
    perMs: (t1 - t0) / iterations,
    heapDeltaMB: (m1 - m0) / (1024 * 1024),
    detail: extra,
  };
}

/** 執行全部基準並回傳結構化結果；可供測試直接用較少 iterations 呼叫 */
export function runBenchmark(options = {}) {
  const iterations = Number.isInteger(options.iterations) && options.iterations > 0 ? options.iterations : 8;
  const sphere = createSphere({ radius: 1, widthSegments: 48, heightSegments: 24 });
  const results = [];
  results.push(_bench('BVH 構建', () => {
    const bvh = new BVH();
    bvh.build(sphere.positions, sphere.indices);
    return bvh;
  }, iterations, (b) => `${b.nodeCount} nodes / ${b.triOrder.length / 3} tris`));

  results.push(_bench('幾何生成', () => createBeveledBox({
    width: 2, height: 2, depth: 2, bevelSegments: 3, segments: 4,
  }), iterations, (g) => `${g.vertexCount} verts / ${g.triangleCount} tris`));

  results.push(_bench('程序化車削', () => createLathe({
    profile: [[0.2, -1], [0.6, -0.6], [0.8, 0.2], [0.3, 1]], segments: 48,
  }), iterations, (g) => `${g.vertexCount} verts / ${g.triangleCount} tris`));

  results.push(_bench('圖集打包', () => {
    const atlas = new TextureAtlas({ maxSize: 1024, padding: 2 });
    for (const [key, image] of TILES) atlas.add(key, image);
    atlas.build();
    return atlas;
  }, iterations, (a) => `${a.tileCount} tiles / ${a.pixels.width}x${a.pixels.height}`));

  results.push(_bench('導入解析 (OBJ)', () => parseOBJ(OBJ_TEXT, { name: 'bench_grid' }),
    iterations, (r) => `${r.root.children.length} groups / ${OBJ_TEXT.length} chars`));
  return results;
}

function _dispWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += ch.charCodeAt(0) > 255 ? 2 : 1;
  return w;
}

function _pad(s, width) {
  return String(s) + ' '.repeat(Math.max(0, width - _dispWidth(s)));
}

function _signedMB(v) {
  return `${v >= 0 ? '+' : ''}${v.toFixed(3)}`;
}

/** 輸出對齊表格（供 CLI 與測試檢查） */
export function formatTable(results) {
  const headers = ['項目', '次數', '總耗時(ms)', '單次(ms)', '堆增量(MB)', '結果 / 細節'];
  const rows = results.map((r) => [
    r.name,
    String(r.iterations),
    r.totalMs.toFixed(2),
    r.perMs.toFixed(3),
    _signedMB(r.heapDeltaMB),
    `OK  ${r.detail}`,
  ]);
  const widths = headers.map((h, i) => Math.max(_dispWidth(h), ...rows.map((r) => _dispWidth(r[i]))));
  const line = (cells) => '| ' + cells.map((c, i) => _pad(c, widths[i])).join(' | ') + ' |';
  const sep = '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|';
  return [line(headers), sep, ...rows.map(line)].join('\n');
}

function _isMain() {
  if (!process.argv[1]) return false;
  try { return resolve(process.argv[1]) === resolve(SCRIPT); } catch { return false; }
}

if (_isMain()) {
  console.log(`\n=== PrismRT CPU Benchmark (Node ${process.version}) ===\n`);
  const results = runBenchmark();
  console.log(formatTable(results));
  console.log(`\n完成 ${results.length} 項基準；零 npm 依賴，僅供 CPU 側回歸參考。\n`);
}
