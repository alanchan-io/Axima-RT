import assert from 'node:assert/strict';
import { TextureAtlas } from '../src/core/texture_atlas.js';
const mk = (w, h, v) => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(v) });
const a = new TextureAtlas({ maxSize: 256, padding: 2, name: 't' });
a.add('a', mk(64, 64, 10)).add('b', mk(100, 40, 200));
a.build();
assert.equal(a.mipLevelCount >= 1, true);
const r = a.uvRect('a');
assert.ok(r[0] >= 0 && r[2] <= 1 && r[1] >= 0 && r[3] <= 1);
const px = a.pixels;
assert.ok(px.width <= 256 && px.height <= 256);
let threw = false;
try { new TextureAtlas({ maxSize: 32, padding: 2, name: 'small', autoDownsample: false }).add('big', mk(64, 64, 1)); } catch (e) { threw = true; }
assert.equal(threw, true);
console.log('texture-atlas smoke OK');
