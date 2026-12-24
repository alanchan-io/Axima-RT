import assert from 'node:assert/strict';
import * as G from '../src/core/geometry.js';
const base = G.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0.08, bevelSegments: 1, segments: 1 });
const tris = base.indices.length / 3;
const sub = G.subdivideCatmullClark(base, { level: 1 });
assert.equal(sub.indices.length / 3, tris * 6);
assert.ok(sub.normals && sub.tangents && sub.curvature);
assert.throws(() => G.subdivideCatmullClark(base, { level: 9 }), /level/);
console.log('catmull-clark smoke OK');
