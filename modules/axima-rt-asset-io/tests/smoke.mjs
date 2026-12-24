import assert from 'node:assert/strict';
import { parseOBJ } from '../src/importers/obj_loader.js';
import { exportGLB } from '../src/exporters/glb_exporter.js';
const res = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
assert.ok(res.root && res.root.children.length === 1);
const glb = exportGLB(res.root);
assert.ok(glb instanceof ArrayBuffer && glb.byteLength > 20);
assert.equal(new Uint32Array(glb, 0, 1)[0], 0x46546c67);
console.log('asset-io smoke OK');
