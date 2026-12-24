import assert from 'node:assert/strict';
import { AABB, Vec3 } from '../src/core/math.js';
import { aabbOverlap } from '../src/core/collision.js';
import { LODGroup } from '../src/core/lod.js';
import { Raycaster } from '../src/core/raycaster.js';
import { Frustum } from '../src/core/frustum.js';
import { OrbitControls } from '../src/core/controls.js';
const hit = aabbOverlap(
  new AABB(new Vec3(-1, -1, -1), new Vec3(1, 1, 1)),
  new AABB(new Vec3(0, 0, 0), new Vec3(2, 2, 2)),
);
assert.equal(hit, true);
assert.equal(aabbOverlap(
  new AABB(new Vec3(-1, -1, -1), new Vec3(1, 1, 1)),
  new AABB(new Vec3(5, 5, 5), new Vec3(6, 6, 6)),
), false);
assert.ok(new LODGroup({ name: 'lod' }) instanceof LODGroup);
assert.ok(new Raycaster() && new Frustum() && typeof OrbitControls === 'function');
console.log('scene-tools smoke OK');
