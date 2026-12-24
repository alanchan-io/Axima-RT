import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const pt = readFileSync(new URL('../src/shaders/pathtrace.wgsl', import.meta.url), 'utf8');
const hy = readFileSync(new URL('../src/shaders/hybrid.wgsl', import.meta.url), 'utf8');
assert.ok(pt.includes('fn pickAnalyticLight(') && pt.includes('lights[mid].params.z > u'));
assert.ok(!pt.includes('min(params.info.z, 64u)') && !hy.includes('min(params.info.z, 64u)'));
console.log('light-cdf smoke OK');
