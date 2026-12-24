import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const hy = readFileSync(new URL('../src/shaders/hybrid.wgsl', import.meta.url), 'utf8');
assert.ok(hy.includes('fn vsMain(') && hy.includes('fn fsMain(') && hy.includes('fn fsSky('));
const ao = readFileSync(new URL('../src/shaders/hybrid_ao.wgsl', import.meta.url), 'utf8');
assert.ok(ao.includes('fn main('));
console.log('hybrid-renderer smoke OK');
