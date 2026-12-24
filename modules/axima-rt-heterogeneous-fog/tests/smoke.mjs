import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const bvh = readFileSync(new URL('../src/shaders/bvh.wgsl', import.meta.url), 'utf8');
const pt = readFileSync(new URL('../src/shaders/pathtrace.wgsl', import.meta.url), 'utf8');
assert.ok(bvh.includes('fn fogLocalDensity(') && bvh.includes('fn fogNoiseAmount('));
assert.ok(bvh.includes('for (var i = 0; i < 12; i = i + 1)'));
assert.ok(pt.includes('targetTau = -log(1.0 - uS)') && pt.includes('fogLocalDensity(ro + rd * tMid)'));
console.log('heterogeneous-fog smoke OK');
