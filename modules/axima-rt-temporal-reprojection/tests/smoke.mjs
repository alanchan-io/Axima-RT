import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const pt = readFileSync(new URL('../src/shaders/pathtrace.wgsl', import.meta.url), 'utf8');
assert.ok(pt.includes('struct HistoryUBO') && pt.includes('prevViewProj: mat4x4f'));
assert.ok(pt.includes('@binding(21) var<uniform> history'));
assert.ok(pt.includes('fn historyFetch(') && pt.includes('history.prevViewProj * vec4f(wpos, 1.0)'));
assert.ok(pt.includes('clamp(historyDepth, 0.0, 1e6)'));
console.log('temporal-reprojection smoke OK');
