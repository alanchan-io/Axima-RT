import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const blit = readFileSync(new URL('../src/shaders/blit.wgsl', import.meta.url), 'utf8');
assert.ok(blit.includes('fn vsMain(') && blit.includes('fn fsMain('));
const bloom = readFileSync(new URL('../src/shaders/bloom.wgsl', import.meta.url), 'utf8');
assert.ok(bloom.includes('fn bloomBlurTap(') && bloom.includes('fn main('));
const flare = readFileSync(new URL('../src/shaders/flare.wgsl', import.meta.url), 'utf8');
assert.ok(flare.includes('fn brightColor(') && flare.includes('fn main('));
console.log('postfx smoke OK');
