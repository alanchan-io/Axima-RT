#!/usr/bin/env node
// PrismRT M13 契約測試：glTF sparse / 共享節點 / KHR_texture_transform / 碰撞系統（.node 直接執行）

import { Vec3, Mat4, AABB } from '../src/core/math.js';
import { Group, Mesh, InstancedMesh, Scene } from '../src/core/scene.js';
import { Geometry } from '../src/core/geometry.js';
import { Bone, SkinnedMesh } from '../src/core/skinning.js';
import { parseGLB } from '../src/importers/glb_loader.js';
import * as C from '../src/core/collision.js';

let passed = 0;
const failures = [];
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function assertClose(a, b, eps = 1e-5, msg = '') {
  if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg} expected ${b}, got ${a} (eps ${eps})`);
}
function assertThrows(fn, pattern, msg = '') {
  let threw = false;
  try { fn(); } catch (e) {
    threw = true;
    if (pattern && !pattern.test(String(e.message))) throw new Error(`${msg} threw wrong error: ${e.message}`);
  }
  if (!threw) throw new Error(`${msg} expected throw`);
}

// ---------- GLB 測試輔助（不依賴 verify_core.mjs） ----------

function makeGLB(json, binParts) {
  let total = 0;
  const offs = [];
  for (const part of binParts) { offs.push(total); total += part.byteLength; total = (total + 3) & ~3; }
  const bin = new Uint8Array(total);
  for (let i = 0; i < binParts.length; i++) {
    bin.set(new Uint8Array(binParts[i].buffer, binParts[i].byteOffset, binParts[i].byteLength), offs[i]);
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jpad = (4 - (jsonBytes.length % 4)) % 4;
  const jlen = jsonBytes.length + jpad;
  const totalLen = 12 + 8 + jlen + 8 + total;
  const buf = new ArrayBuffer(totalLen);
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jlen, true); dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonBytes, 20);
  for (let i = 0; i < jpad; i++) u8[20 + jsonBytes.length + i] = 0x20;
  dv.setUint32(20 + jlen, total, true); dv.setUint32(24 + jlen, 0x004e4942, true);
  u8.set(bin, 28 + jlen);
  return buf;
}

function createBuilder() {
  const parts = [];
  const accessors = [];
  const addPart = (bytes) => {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    parts.push(view);
    return parts.length - 1;
  };
  const addAccessor = (typed, componentType, type, count, extra = {}) => {
    const bufferView = addPart(typed);
    accessors.push({ bufferView, componentType, type, count, ...extra });
    return accessors.length - 1;
  };
  return { parts, accessors, addPart, addAccessor };
}

function makePartGLB(json, parts, tweakBufferViews = null) {
  let off = 0;
  const offs = [];
  for (const part of parts) { offs.push(off); off += part.byteLength; off = (off + 3) & ~3; }
  json.bufferViews = parts.map((part, i) => ({ buffer: 0, byteOffset: offs[i], byteLength: part.byteLength }));
  json.buffers = [{ byteLength: off }];
  if (tweakBufferViews) tweakBufferViews(json.bufferViews);
  return makeGLB(json, parts);
}

function makeKTX2({ width, height, vkFormat = 37, pixels = null, levelCount = 1 }) {
  const entries = Math.max(1, levelCount === 0 ? 1 : levelCount);
  const levelOffset = 80 + 24 * entries;
  const data = pixels ?? new Uint8Array(width * height * 4);
  const buf = new Uint8Array(levelOffset + data.length);
  const dv = new DataView(buf.buffer);
  buf.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  dv.setUint32(12, vkFormat, true);
  dv.setUint32(16, 1, true);
  dv.setUint32(20, width, true);
  dv.setUint32(24, height, true);
  dv.setUint32(40, levelCount, true);
  dv.setUint32(44, 0, true);
  dv.setUint32(80, levelOffset, true);
  dv.setUint32(88, data.length, true);
  dv.setUint32(96, data.length, true);
  buf.set(data, levelOffset);
  return buf;
}

function firstMeshGeometry(res) {
  let found = null;
  res.root.traverse((o) => { if (!found && o instanceof Mesh) found = o; });
  return found ? found.geometry : null;
}

// ============ 1. glTF sparse accessor ============

test('M13/sparse：base + sparse.indices/values 覆蓋 POSITION', async () => {
  const b = createBuilder();
  const base = b.addAccessor(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]), 5126, 'VEC3', 3);
  const idxPart = b.addPart(new Uint16Array([0, 2]));
  const valPart = b.addPart(new Float32Array([1, 0, 0, 0, 0, 2]));
  b.accessors[base].sparse = {
    count: 2,
    indices: { bufferView: idxPart, componentType: 5123 },
    values: { bufferView: valPart },
  };
  const idx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'SparseMesh', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: base }, indices: idx }] }],
    accessors: b.accessors,
  };
  const res = await parseGLB(makePartGLB(json, b.parts));
  const geo = firstMeshGeometry(res);
  assert(geo, 'sparse mesh geometry built');
  const p = geo.positions;
  assertClose(p[0], 1, 1e-6, 'vertex 0 x');
  assertClose(p[1], 0, 1e-6, 'vertex 0 y');
  assertClose(p[2], 0, 1e-6, 'vertex 0 z');
  assertClose(p[3], 0, 1e-6, 'vertex 1 untouched');
  assertClose(p[6], 0, 1e-6, 'vertex 2 x');
  assertClose(p[8], 2, 1e-6, 'vertex 2 z');
});

test('M13/sparse：無 bufferView 的 base（全 0）+ sparse', async () => {
  const b = createBuilder();
  b.accessors.push({ componentType: 5126, type: 'VEC3', count: 3 });
  const base = b.accessors.length - 1;
  const idxPart = b.addPart(new Uint8Array([1]));
  const valPart = b.addPart(new Float32Array([5, 6, 7]));
  b.accessors[base].sparse = {
    count: 1,
    indices: { bufferView: idxPart, componentType: 5121 },
    values: { bufferView: valPart },
  };
  const idx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: base }, indices: idx }] }],
    accessors: b.accessors,
  };
  const geo = firstMeshGeometry(await parseGLB(makePartGLB(json, b.parts)));
  assertClose(geo.positions[3], 5, 1e-6, 'vertex 1 x');
  assertClose(geo.positions[4], 6, 1e-6, 'vertex 1 y');
  assertClose(geo.positions[5], 7, 1e-6, 'vertex 1 z');
  assertClose(geo.positions[0], 0, 1e-6, 'vertex 0 stays zero');
});

test('M13/sparse：normalized + byteStride 的 values', async () => {
  const b = createBuilder();
  const pos = b.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5126, 'VEC3', 3);
  const uvBase = b.addAccessor(new Uint8Array([0, 0, 0, 0, 0, 0]), 5121, 'VEC2', 3, { normalized: true });
  const idxPart = b.addPart(new Uint16Array([0, 1]));
  // VEC2 UBYTE = 2 bytes；byteStride=8，每筆前 2 bytes 為值，後 6 bytes 為 padding
  const raw = new Uint8Array(16);
  raw[0] = 255; raw[1] = 128;
  raw[8] = 0; raw[9] = 64;
  const valPart = b.addPart(raw);
  b.accessors[uvBase].sparse = {
    count: 2,
    indices: { bufferView: idxPart, componentType: 5123 },
    values: { bufferView: valPart, byteOffset: 0 },
  };
  const idx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: pos, TEXCOORD_0: uvBase }, indices: idx }] }],
    accessors: b.accessors,
  };
  const glb = makePartGLB(json, b.parts, (bvs) => { bvs[valPart].byteStride = 8; });
  const res = await parseGLB(glb);
  const geo = firstMeshGeometry(res);
  assertClose(geo.uvs[0], 1, 1e-6, 'uv[0] = 255/255');
  assertClose(geo.uvs[1], 128 / 255, 1e-6, 'uv[1] = 128/255');
});

test('M13/sparse：非法輸入仍 throw', async () => {
  const mk = (indexComponentType, indexValue) => {
    const b = createBuilder();
    const base = b.addAccessor(new Float32Array(9), 5126, 'VEC3', 3);
    const idxPart = b.addPart(new Uint8Array([indexValue]));
    const valPart = b.addPart(new Float32Array([1, 2, 3]));
    b.accessors[base].sparse = {
      count: 1,
      indices: { bufferView: idxPart, componentType: indexComponentType },
      values: { bufferView: valPart },
    };
    const meshIdx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
    const json = {
      asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: base }, indices: meshIdx }] }], accessors: b.accessors,
    };
    return makePartGLB(json, b.parts);
  };
  await assertThrowsAsync(() => parseGLB(mk(5126, 0)), /PrismRT/, 'sparse index componentType FLOAT throws');
  await assertThrowsAsync(() => parseGLB(mk(5121, 9)), /PrismRT/, 'sparse index out of range throws');
});

async function assertThrowsAsync(fn, pattern, msg) {
  let threw = false;
  try { await fn(); } catch (e) {
    threw = true;
    if (pattern && !pattern.test(String(e.message))) throw new Error(`${msg} threw wrong error: ${e.message}`);
  }
  if (!threw) throw new Error(`${msg} expected throw`);
}

// ============ 2. 共享節點 ============

test('M13/共享節點：兩個父節點引用同一節點，各自保留 TRS', async () => {
  const b = createBuilder();
  const pos = b.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5126, 'VEC3', 3);
  const idx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [
      { name: 'A', children: [2] },
      { name: 'B', children: [2] },
      { name: 'Shared', translation: [1, 2, 3], children: [3] },
      { name: 'Leaf', mesh: 0 },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: pos }, indices: idx }] }],
    accessors: b.accessors,
  };
  const res = await parseGLB(makePartGLB(json, b.parts));
  assert(res.root.children.length === 2, 'two root parents');
  const a = res.root.children[0], bb = res.root.children[1];
  assert(a.name === 'A' && bb.name === 'B', 'root names');
  assert(a.children.length === 1 && bb.children.length === 1, 'each parent has one child');
  const sa = a.children[0], sb = bb.children[0];
  assert(sa.name === 'Shared' && sb.name === 'Shared', 'shared child names');
  assert(sa !== sb, 'shared node cloned per parent (scene graph single-parent rule)');
  assertClose(sa.position.x, 1, 1e-6, 'shared TRS x');
  assertClose(sa.position.y, 2, 1e-6, 'shared TRS y');
  assertClose(sa.position.z, 3, 1e-6, 'shared TRS z');
  assertClose(sb.position.x, 1, 1e-6, 'clone TRS x');
  assert(sa.children.length === 1 && sa.children[0].name === 'Leaf', 'subtree cloned');
  assert(!res.warnings.some((w) => /shared nodes are not supported/.test(w)), 'no shared-node warning');
});

test('M13/共享節點：cycle 仍 throw', async () => {
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'A', children: [1] }, { name: 'B', children: [0] }],
    accessors: [],
  };
  await assertThrowsAsync(() => parseGLB(makePartGLB(json, [])), /cycle/, 'cycle detection preserved');
});

// ============ 3. KHR_texture_transform ============

function buildTransformGLB(transform, extraTexInfo = {}) {
  const b = createBuilder();
  const pos = b.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5126, 'VEC3', 3);
  const uv = b.addAccessor(new Float32Array([0, 0, 1, 0, 0, 1]), 5126, 'VEC2', 3);
  const idx = b.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const ktx = b.addPart(makeKTX2({ width: 2, height: 2 }));
  const baseColorTexture = { index: 0, ...extraTexInfo };
  if (transform !== undefined) baseColorTexture.extensions = { KHR_texture_transform: transform };
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: pos, TEXCOORD_0: uv }, indices: idx, material: 0 }] }],
    materials: [{ name: 'TT', pbrMetallicRoughness: { baseColorTexture } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: ktx, mimeType: 'image/ktx2' }],
    extensionsUsed: ['KHR_texture_transform'],
    accessors: b.accessors,
  };
  return makePartGLB(json, b.parts);
}

test('M13/KHR_texture_transform：offset/scale/rotation 寫入 material', async () => {
  const rotation = Math.PI / 2;
  const res = await parseGLB(buildTransformGLB({ offset: [0.25, 0.5], scale: [2, 3], rotation }));
  assert(!res.warnings.some((w) => /KHR_texture_transform is not supported/.test(w)), 'no unsupported warning');
  const mat = res.materials[0];
  assertClose(mat.uvScale.x, 2, 1e-6, 'uvScale.x');
  assertClose(mat.uvScale.y, 3, 1e-6, 'uvScale.y');
  assertClose(mat.uvOffset.x, 0.25, 1e-6, 'uvOffset.x');
  assertClose(mat.uvOffset.y, 0.5, 1e-6, 'uvOffset.y');
  const map = mat.maps.albedo;
  assert(map && map.hasTextureTransform === true, 'albedo has transform');
  assertClose(map.uvRotation, rotation, 1e-6, 'uvRotation');
  assertClose(map.uvScale[0], 2, 1e-6, 'map uvScale');
  assertClose(map.uvMatrix[0], 0, 1e-6, 'uvMatrix[0] = cos*r*sx');
  assertClose(map.uvMatrix[1], -3, 1e-6, 'uvMatrix[1] = -sin*r*sy');
  assertClose(map.uvMatrix[2], 2, 1e-6, 'uvMatrix[2] = sin*r*sx');
  assertClose(map.uvMatrix[3], 0, 1e-6, 'uvMatrix[3] = cos*r*sy');
  // P0-A1 回歸：clone 必須保留逐貼圖 KHR_texture_transform 欄位
  const cloned = mat.clone();
  const cmap = cloned.maps.albedo;
  assert(cmap && cmap.hasTextureTransform === true, 'clone keeps hasTextureTransform');
  assertClose(cmap.uvRotation, rotation, 1e-6, 'clone uvRotation');
  assertClose(cmap.uvScale[0], 2, 1e-6, 'clone map uvScale[0]');
  assertClose(cmap.uvOffset[1], 0.5, 1e-6, 'clone map uvOffset[1]');
  assertClose(cmap.uvMatrix[1], -3, 1e-6, 'clone map uvMatrix[1]');
  assert(cloned.uvMatrix && Math.abs(cloned.uvMatrix[2] - 2) < 1e-6, 'clone keeps material.uvMatrix');
});

test('M13/KHR_texture_transform：texCoord 覆蓋（非 0 則略過貼圖）', async () => {
  const res = await parseGLB(buildTransformGLB({ offset: [0, 0], scale: [1, 1], texCoord: 1 }));
  assert(res.materials[0].maps.albedo === null, 'non-zero texCoord texture skipped');
  assert(res.warnings.some((w) => /texCoord 1 is not supported/.test(w)), 'texCoord warning');
});

test('M13/KHR_texture_transform：非法輸入 throw', async () => {
  await assertThrowsAsync(() => parseGLB(buildTransformGLB({ offset: [1] })), /PrismRT/, 'bad offset throws');
  await assertThrowsAsync(() => parseGLB(buildTransformGLB({ scale: [1, 2, 3] })), /PrismRT/, 'bad scale throws');
  await assertThrowsAsync(() => parseGLB(buildTransformGLB({ rotation: 'x' })), /PrismRT/, 'bad rotation throws');
});

// ============ 4. 碰撞系統 ============

function triGeometry() {
  return new Geometry({ positions: new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) });
}

function boxGeometry() {
  const positions = new Float32Array([
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
    -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7,
    0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ]);
  return new Geometry({ positions, indices });
}

test('M13/collision：AABB / 球體 / 膠囊重疊', () => {
  const boxA = { min: [0, 0, 0], max: [1, 1, 1] };
  const boxB = { min: [0.5, 0.5, 0.5], max: [2, 2, 2] };
  const boxC = { min: [3, 3, 3], max: [4, 4, 4] };
  assert(C.aabbOverlap(boxA, boxB) === true, 'aabb overlap');
  assert(C.aabbOverlap(boxA, boxC) === false, 'aabb disjoint');
  assert(C.sphereOverlap({ center: [0, 0, 0], radius: 1 }, { center: [1.5, 0, 0], radius: 1 }) === true, 'sphere overlap');
  assert(C.sphereOverlap({ center: [0, 0, 0], radius: 1 }, { center: [3, 0, 0], radius: 1 }) === false, 'sphere disjoint');
  assert(C.capsuleOverlap(
    { a: [0, 0, 0], b: [0, 2, 0], radius: 0.5 },
    { a: [0.8, 1, 0], b: [2, 1, 0], radius: 0.5 },
  ) === true, 'capsule overlap');
  assert(C.capsuleOverlap(
    { a: [0, 0, 0], b: [0, 2, 0], radius: 0.5 },
    { a: [5, 1, 0], b: [6, 1, 0], radius: 0.5 },
  ) === false, 'capsule disjoint');
  assert(C.sphereAabbOverlap({ center: [0.5, 0.5, 0.5], radius: 0.2 }, boxA) === true, 'sphere in aabb');
  assert(C.sphereAabbOverlap({ center: [5, 5, 5], radius: 0.2 }, boxA) === false, 'sphere outside aabb');
  assert(C.capsuleSphereOverlap({ a: [0, 0, 0], b: [0, 2, 0], radius: 0.5 }, { center: [0.4, 1, 0], radius: 0.5 }) === true, 'capsule-sphere overlap');
  assert(C.capsuleAabbOverlap({ a: [-1, 0.5, 0.5], b: [2, 0.5, 0.5], radius: 0.1 }, boxA) === true, 'capsule-aabb intersect');
  assert(C.overlap({ center: [0, 0, 0], radius: 1 }, { min: [0.5, 0.5, 0.5], max: [2, 2, 2] }) === true, 'overlap dispatch');
  assertThrows(() => C.overlap({ type: 'x' }, boxA), /PrismRT/, 'overlap unknown type throws');
  assertThrows(() => C.sphereOverlap({ center: [0, 0, 0], radius: -1 }, { center: [0, 0, 0], radius: 1 }), /PrismRT/, 'negative radius throws');
});

test('M13/collision：sweepSphere 以 Raycaster/BVH 求得接觸距離', () => {
  const mesh = new Mesh(triGeometry(), null);
  const hit = C.sweepSphere([0, 0, 5], [0, 0, -1], 0.5, mesh);
  assert(hit, 'sweep hit');
  assertClose(hit.distance, 4.5, 1e-4, 'contact distance = 5 - 0.5');
  assert(hit.object === mesh, 'hit object');
  const exact = C.sweepSphere([0, 0, 5], [0, 0, -1], 0, mesh);
  assertClose(exact.distance, 5, 1e-4, 'radius 0 exact raycast');
  const miss = C.sweepSphere([0, 0, 5], [0, 0, 1], 0.5, mesh);
  assert(miss === null, 'sweep miss');
  assertThrows(() => C.sweepSphere([0, 0, 5], [0, 0, 0], 0, mesh), /PrismRT/, 'zero direction throws');
});

test('M13/collision：CollisionWorld 接 Mesh / InstancedMesh / SkinnedMesh，version 失效', () => {
  const geo = triGeometry();
  const mesh = new Mesh(geo, null);
  const inst = new InstancedMesh(geo, null, 2);
  inst.setMatrixAt(0, new Mat4().makeTranslation(10, 0, 0));
  const bone = new Bone('b');
  const skinned = new SkinnedMesh(geo, null, {
    bones: [bone],
    inverseBindMatrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    skinIndices: new Uint16Array(12),
    skinWeights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  });
  const scene = new Scene();
  scene.add(mesh, inst, skinned);
  const world = new C.CollisionWorld(scene);
  assert(world.count === 4, `proxy count = ${world.count}`);
  const instProxies = world.proxies.filter((p) => p.instanceId !== null);
  assert(instProxies.length === 2, 'two instanced proxies');
  assert(instProxies.some((p) => p.box.min.x > 8), 'instance transform applied');

  const before = world.proxies[0].box.min.x;
  geo.positions = new Float32Array([10, -1, 0, 12, -1, 0, 11, 1, 0]);
  geo.version = (geo.version || 0) + 1;
  world.update();
  assert(world.proxies[0].box.min.x > before + 5, 'geometry.version invalidates local bounds');
  const queried = world.query(new AABB(new Vec3(9, -2, -1), new Vec3(13, 2, 1)));
  assert(queried.length >= 1, 'query finds updated proxy');
});

test('M13/collision：resolveSphere / resolveCapsule 推出穿透', () => {
  const mesh = new Mesh(boxGeometry(), null);
  mesh.position.set(2, 2, 2);
  mesh.updateMatrixWorld();
  // 球心在盒內 → 沿最淺軸推出
  const inside = C.resolveSphere(new Vec3(2, 2, 2), 0.5, mesh);
  assert(inside.contacts > 0, 'inside contacts');
  assert(!(inside.position.x > 1 && inside.position.x < 3), 'sphere pushed outside box');
  // 球心在盒外但與盒重疊 → 沿最近面推出至 x = 1 - 1 = 0
  const outside = C.resolveSphere(new Vec3(0.5, 2, 2), 1, mesh);
  assertClose(outside.position.x, 0, 1e-5, 'outside sphere pushed to x=0');
  const cap = C.resolveCapsule({ a: [0.5, 2, 1.5], b: [0.5, 2, 2.5], radius: 1 }, mesh);
  assertClose(cap.a.x, 0, 1e-5, 'capsule a pushed');
  assertClose(cap.b.x, 0, 1e-5, 'capsule b pushed');
  assertThrows(() => C.resolveSphere(new Vec3(), -1, mesh), /PrismRT/, 'negative radius throws');
});

// ---------- runner ----------
for (const t of tests) {
  try {
    await t.fn();
    passed++;
  } catch (err) {
    failures.push(`${t.name}: ${err && err.stack ? err.stack : err}`);
  }
}
for (const f of failures) process.stderr.write(`FAIL ${f}\n`);
process.stdout.write(`verify_m13: ${passed}/${tests.length} passed\n`);
if (failures.length > 0) process.exitCode = 1;
