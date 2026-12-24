import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../src/shaders/denoise_atrous.wgsl', import.meta.url), 'utf8');
assert.ok(src.includes('@compute') && src.includes('fn b3Weight('));
assert.ok(src.toLowerCase().includes('demod'));
console.log('atrous-denoiser smoke OK');
