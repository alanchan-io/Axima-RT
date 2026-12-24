import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../src/shaders/ibl_prefilter.wgsl', import.meta.url), 'utf8');
assert.ok(src.includes('fn equirectToDir(') && src.includes('fn importanceSampleGGX(') && src.includes('fn main('));
assert.ok(src.includes('textureStore(envSpecOut') && src.includes('textureStore(envIrrOut'));
console.log('ibl-prefilter smoke OK');
