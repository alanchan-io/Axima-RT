#!/usr/bin/env node
// PrismRT CPU 契約與精度測試（無瀏覽器）：layout、math、geometry、BVH、Atlas、noise、material、scene、controls、loaders、shader 組裝、打包

import { readFileSync, existsSync, readdirSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, extname } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import { escapeForScriptTag } from '../scripts/bundle.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

import * as M from '../src/core/math.js';
import * as GB from '../src/core/gpu_buffer.js';
import * as MAT from '../src/core/material.js';
import * as S from '../src/core/scene.js';
import * as GEO from '../src/core/geometry.js';
import { TextureAtlas } from '../src/core/texture_atlas.js';
import { BVH, TLAS } from '../src/core/bvh.js';
import { generateNoiseVolume } from '../src/core/procedural_noise.js';
import { OrbitControls } from '../src/core/controls.js';
import * as ARCH from '../src/builders/arch_builder.js';
import * as HS from '../src/builders/hard_surface_builder.js';
import * as BOT from '../src/builders/botany_builder.js';
import * as ENV from '../src/builders/env_builder.js';
import * as OBJ from '../src/importers/obj_loader.js';
import * as GLB from '../src/importers/glb_loader.js';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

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
  try { fn(); } catch (e) { threw = true; if (pattern && !pattern.test(String(e.message))) throw new Error(`${msg} threw wrong error: ${e.message}`); }
  if (!threw) throw new Error(`${msg} expected throw`);
}

// ============ 1. WGSL Struct Layout 契約 ============

function parseWgslStructs(src) {
  const structs = {};
  const re = /struct\s+(\w+)\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const body = m[2].replace(/\/\/[^\n]*/g, '');
    const fields = [];
    for (const part of body.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const mm = t.match(/^(\w+)\s*:\s*([\w]+)$/);
      if (!mm) throw new Error(`cannot parse field "${t}" in struct ${m[1]}`);
      fields.push({ name: mm[1], type: mm[2] });
    }
    structs[m[1]] = fields;
  }
  return structs;
}

function wgslLayout(fields) {
  const info = { f32: [4, 4], u32: [4, 4], i32: [4, 4], vec2f: [8, 8], vec3f: [12, 16], vec4f: [16, 16], vec4u: [16, 16], vec3u: [12, 16], vec2u: [8, 8], mat4x4f: [64, 16] };
  let offset = 0, align = 1;
  const map = {};
  for (const f of fields) {
    const spec = info[f.type];
    if (!spec) throw new Error(`unknown WGSL type ${f.type} for field ${f.name}`);
    const [size, al] = spec;
    offset = Math.ceil(offset / al) * al;
    map[f.name] = offset;
    offset += size;
    align = Math.max(align, al);
  }
  const size = Math.ceil(offset / align) * align;
  return { map, size };
}

test('WGSL struct byte layout matches gpu_buffer.js constants', () => {
  const src = readFileSync(join(ROOT, 'src/shaders/common.wgsl'), 'utf8');
  const structs = parseWgslStructs(src);
  const check = (name, expectedOffsets, expectedSize, subset = false) => {
    assert(structs[name], `struct ${name} missing in common.wgsl`);
    const layout = wgslLayout(structs[name]);
    assert(layout.size === expectedSize, `${name} size: WGSL ${layout.size} vs JS ${expectedSize}`);
    for (const [field, off] of Object.entries(expectedOffsets)) {
      assert(layout.map[field] === off, `${name}.${field} offset: WGSL ${layout.map[field]} vs JS ${off}`);
    }
    if (!subset) assert(Object.keys(layout.map).length === Object.keys(expectedOffsets).length, `${name} field count mismatch`);
  };
  check('Vertex', GB.VERTEX_OFFSETS, GB.VERTEX_STRIDE);
  check('BVHNode', GB.BVH_NODE_OFFSETS, GB.BVH_NODE_STRIDE);
  {
    const expected = { ...GB.INSTANCE_OFFSETS };
    delete expected.meta;
    expected.instMeta = GB.INSTANCE_OFFSETS.meta;
    check('Instance', expected, GB.INSTANCE_STRIDE);
  }
  check('Material', GB.MATERIAL_OFFSETS, GB.MATERIAL_STRIDE);
  check('Light', { position: 0, lightType: 12, direction: 16, range: 28, color: 32, params: 48 }, GB.LIGHT_STRIDE);
  check('EmissiveTri', { p0: 0, p1: 16, p2: 32, emission: 48 }, GB.EMISSIVE_TRI_STRIDE);
  check('CameraUBO', GB.CAMERA_OFFSETS, GB.CAMERA_UBO_SIZE);
  check('FrameParams', GB.FRAME_PARAM_OFFSETS, GB.FRAME_PARAMS_UBO_SIZE);
  check('ShadowUBO', { right: 0, halfExtent: 12, up: 16, dir: 32, near: 44, origin: 48, far: 60 }, GB.SHADOW_UBO_SIZE, true);
  check('DenoiseParams', GB.DENOISE_PARAM_OFFSETS, GB.DENOISE_PARAMS_UBO_SIZE);
  check('BlitParams', GB.BLIT_PARAM_OFFSETS, GB.BLIT_PARAMS_UBO_SIZE);
  // M7 / M8 新增結構與常數
  check('SpotShadowUBO', { m0: 0, m1: 64, m2: 128, m3: 192 }, GB.SPOT_SHADOW_UBO_SIZE);
  check('SpotLayerUBO', { layer: 0 }, GB.SPOT_LAYER_UBO_SIZE);
  check('SSAOParams', { res: 0, params: 16, reserved0: 32, reserved1: 48 }, GB.SSAO_PARAMS_UBO_SIZE);
  check('BloomParams', { res: 0, params: 16, reserved0: 32, reserved1: 48 }, 64);
  assert(GB.SPOT_SHADOW_COUNT === 4 && GB.MAX_SPOT_SHADOWS === 4, 'spot shadow layer count');
  assert(GB.SPOT_SHADOW_UBO_SIZE === 256 && GB.SPOT_LAYER_UBO_SIZE === 16 && GB.SSAO_PARAMS_UBO_SIZE === 64, 'M7 UBO sizes');
  assert(GB.SSAO_PARAM_OFFSETS && GB.SSAO_PARAM_OFFSETS.res === 0 && GB.SSAO_PARAM_OFFSETS.params === 16, 'SSAO_PARAM_OFFSETS');
  assert(GB.FRAME_FLAG.WIND === 1 && GB.FRAME_FLAG.SKY === 2 && GB.FRAME_FLAG.EMISSIVE_NEE === 4 && GB.FRAME_FLAG.WATER === 8 && GB.FRAME_FLAG.FOG === 16 && GB.FRAME_FLAG.SUN_SHADOW === 32, 'FRAME_FLAG bits');
});

// ============ 2. Math ============

test('math: Vec3 basics & color conversion', () => {
  const a = new M.Vec3(1, 2, 3), b = new M.Vec3(4, 5, 6);
  assertClose(a.dot(b), 32);
  const c = new M.Vec3().crossVectors(a, b);
  assert(c.equals(new M.Vec3(-3, 6, -3), 1e-5), 'cross product');
  assertClose(new M.Vec3(3, 4, 0).length(), 5);
  assertClose(M.srgbToLinear(0.5), 0.21404114, 1e-5);
  assertClose(M.linearToSrgb(M.srgbToLinear(0.37)), 0.37, 1e-6);
  const hex = M.colorFromHex(0xff8000);
  assertClose(hex[0], 1, 1e-6); assertClose(hex[2], 0, 1e-6);
});

test('math: Mat4 compose/decompose/invert/perspective/lookAt', () => {
  const pos = new M.Vec3(1, -2, 3.5), q = new M.Quat().setFromEuler(0.4, -0.9, 0.25, 'XYZ');
  const scale = new M.Vec3(1.5, 0.7, 2.2);
  const m = new M.Mat4().compose(pos, q, scale);
  const inv = m.clone().invert();
  const id = new M.Mat4().multiplyMatrices(m, inv);
  for (let i = 0; i < 16; i++) assertClose(id.elements[i], i % 5 === 0 ? 1 : 0, 1e-5, `inverse element ${i}`);
  const v = new M.Vec3(0.3, 1.2, -2.4);
  const round = v.clone().applyMat4(m).applyMat4(inv);
  assert(round.equals(v, 1e-4), 'transform roundtrip');
  const p2 = new M.Vec3(), q2 = new M.Quat(), s2 = new M.Vec3();
  m.decompose(p2, q2, s2);
  assert(p2.equals(pos, 1e-4), 'decompose position');
  assert(s2.equals(scale, 1e-4), 'decompose scale');
  const qdot = q.x * q2.x + q.y * q2.y + q.z * q2.z + q.w * q2.w;
  assert(Math.abs(qdot) > 0.9999, 'decompose rotation');
  // perspective: near → z=0, far → z=1
  const proj = new M.Mat4().perspective(Math.PI / 4, 16 / 9, 0.1, 100);
  const nearPt = new M.Vec3(0, 0, -0.1).applyMat4(proj);
  const farPt = new M.Vec3(0, 0, -100).applyMat4(proj);
  assertClose(nearPt.z, 0, 1e-5, 'perspective near'); assertClose(farPt.z, 1, 1e-5, 'perspective far');
  assertClose(new M.Vec3(1, 0, -1).applyMat4(new M.Mat4().perspective(Math.PI / 2, 1, 0.1, 100)).x, 1, 1e-5, 'perspective fov 90');
  // lookAt: view matrix maps eye→origin, target→-Z
  const view = new M.Mat4().lookAt(new M.Vec3(0, 0, 5), new M.Vec3(0, 0, 0), new M.Vec3(0, 1, 0));
  assert(new M.Vec3(0, 0, 0).applyMat4(view).equals(new M.Vec3(0, 0, -5), 1e-5), 'lookAt target');
});

test('math: Quat multiply / slerp / rotate', () => {
  const qa = new M.Quat().setFromAxisAngle(new M.Vec3(0, 1, 0), Math.PI / 2);
  const v = qa.rotateVec3(new M.Vec3(1, 0, 0));
  assert(v.equals(new M.Vec3(0, 0, -1), 1e-5), 'rotate Y 90° maps +X → -Z');
  const qb = new M.Quat().setFromAxisAngle(new M.Vec3(0, 0, 1), Math.PI / 2);
  const qab = qa.clone().multiply(qb);
  const v2 = new M.Vec3(1, 0, 0).transformQuat(qb).transformQuat(qa);
  assert(v2.equals(qab.rotateVec3(new M.Vec3(1, 0, 0)), 1e-5), 'multiply order');
  const half = new M.Quat().slerp(new M.Quat().setFromAxisAngle(new M.Vec3(0, 1, 0), Math.PI), 0.5);
  assertClose(Math.abs(half.y), Math.sin(Math.PI / 4), 1e-5, 'slerp halfway');
});

test('math: AABB intersect & transform', () => {
  const box = new M.AABB(new M.Vec3(-1, -1, -1), new M.Vec3(1, 1, 1));
  const ray = new M.Ray(new M.Vec3(-5, 0.2, 0.1), new M.Vec3(1, 0, 0));
  assertClose(box.intersectRay(ray), 4, 1e-6);
  assert(box.intersectRay(new M.Ray(new M.Vec3(-5, 2, 0), new M.Vec3(1, 0, 0))) === null, 'miss');
  const m = new M.Mat4().makeTranslation(3, 0, 0).multiply(new M.Mat4().makeScale(2, 2, 2));
  const t = box.clone().transform(m);
  assertClose(t.min.x, 1, 1e-5); assertClose(t.max.x, 5, 1e-5);
});

test('math: computeNormals/Tangents/Curvature', () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const idx = new Uint32Array([0, 1, 2, 2, 1, 3]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
  const n = M.computeNormals(pos, idx);
  for (let i = 0; i < 4; i++) assertClose(Math.abs(n[i * 3 + 2]), 1, 1e-5, 'normal z');
  const t = M.computeTangents(pos, n, uv, idx);
  for (let i = 0; i < 4; i++) {
    assertClose(Math.hypot(t[i * 4], t[i * 4 + 1], t[i * 4 + 2]), 1, 1e-5, 'tangent unit');
    assertClose(t[i * 4] * n[i * 3] + t[i * 4 + 1] * n[i * 3 + 1] + t[i * 4 + 2] * n[i * 3 + 2], 0, 1e-5, 'tangent ⟂ normal');
  }
  // 曲面上切線仍須垂直法線（Gram-Schmidt 回歸測試）
  {
    const sphP = [], sphN = [], sphU = [], sphI = [];
    const rings = 6, cols = 8;
    for (let r = 0; r <= rings; r++) for (let c = 0; c <= cols; c++) {
      const th = (r / rings) * Math.PI, ph = (c / cols) * Math.PI * 2;
      const x = Math.sin(th) * Math.cos(ph), y = Math.cos(th), z = Math.sin(th) * Math.sin(ph);
      sphP.push(x, y, z); sphN.push(x, y, z); sphU.push(c / cols, r / rings);
    }
    for (let r = 0; r < rings; r++) for (let c = 0; c < cols; c++) {
      const a0 = r * (cols + 1) + c, b0 = a0 + 1, c0 = a0 + cols + 1, d0 = c0 + 1;
      sphI.push(a0, c0, b0, b0, c0, d0);
    }
    const st = M.computeTangents(new Float32Array(sphP), new Float32Array(sphN), new Float32Array(sphU), new Uint32Array(sphI));
    for (let i = 0; i < sphP.length / 3; i++) {
      const tl = Math.hypot(st[i * 4], st[i * 4 + 1], st[i * 4 + 2]);
      const dot = st[i * 4] * sphN[i * 3] + st[i * 4 + 1] * sphN[i * 3 + 1] + st[i * 4 + 2] * sphN[i * 3 + 2];
      assertClose(tl, 1, 1e-4, 'curved tangent unit');
      assert(Math.abs(dot) < 1e-4, `curved tangent ⟂ normal, dot=${dot}`);
      assert(Math.abs(Math.abs(st[i * 4 + 3]) - 1) < 1e-6, 'curved tangent handedness');
    }
  }
  // 錐頂：頂點 0 在上方、底部環在下方 → 凸（> 0）；平面底面頂點為 0
  const K = 8, coneP = [0, 1, 0], coneN = [0, 1, 0], coneI = [];
  for (let k = 0; k < K; k++) { const a = (k / K) * Math.PI * 2; coneP.push(Math.cos(a), 0, Math.sin(a)); coneN.push(0, -1, 0); }
  for (let k = 0; k < K; k++) coneI.push(0, 1 + k, 1 + ((k + 1) % K));
  const coneV = new Float32Array(coneP), coneNn = new Float32Array(coneN), coneIx = new Uint32Array(coneI);
  const c = M.computeCurvature(coneV, coneNn, coneIx);
  assert(c[0] > 0.3, `cone apex curvature expected > 0.3, got ${c[0]}`);
});

// ============ 3. BufferWriter / gpu_buffer ============

test('gpu_buffer: BufferWriter mixed f32/u32 & alignment', () => {
  const w = new GB.BufferWriter(32);
  w.f32(1.5, 2.5, 3.5).u32(0xdeadbeef).align(16).f32(7);
  assert(w.byteLength === 20, `byteLength ${w.byteLength}`);
  const buf = w.finish();
  assert(buf.byteLength === 20, 'finish byteLength');
  const f = new Float32Array(buf), u = new Uint32Array(buf);
  assert(f[0] === 1.5 && f[2] === 3.5 && u[3] === 0xdeadbeef && f[4] === 7, 'mixed content');
  assert(GB.alignTo(33, 16) === 48);
  assertThrows(() => GB.assertAlignment(33, 16, 'x'), /not aligned/);
});

// ============ 4. Material / registry ============

test('material: presets, packing, strict params', () => {
  const names = MAT.listMaterialPresets();
  for (const need of ['default', 'concrete', 'wood', 'oak', 'brushedMetal', 'steel', 'aluminum', 'fabric', 'linen', 'stone', 'slate', 'asphalt', 'soil', 'moss', 'plaster', 'glass', 'water', 'leaf', 'jade', 'ceramic', 'rubber', 'brass', 'copper', 'carPaint', 'emissive']) {
    assert(names.includes(need), `missing preset ${need}`);
  }
  assertThrows(() => MAT.Material.fromPreset('nope'), /unknown material preset/);
  assertThrows(() => new MAT.Material({ bogus: 1 }), /unknown parameter/);
  const jade = MAT.Material.fromPreset('jade');
  assert(jade.subsurface > 0.5 && jade.procedural === 'jade' && jade.proceduralId === 13, 'jade preset');
  const glass = MAT.Material.fromPreset('glass');
  assert(glass.transmission === 1 && glass.doubleSided && glass.castShadow === false, 'glass preset');
  const water = MAT.Material.fromPreset('water');
  assert(water.waterSurface === true, 'water preset flag');
  // hex 別名 color → baseColor（sRGB → linear）
  const conc = MAT.Material.fromPreset('concrete');
  assertClose(conc.baseColor.x, M.srgbToLinear(0x9a / 255), 1e-3, 'concrete color alias');
  const em = new MAT.Material({ emissiveColor: 0xffffff, emissiveStrength: 2 });
  assertClose(em.emissive.x, 1, 1e-6, 'emissiveColor alias'); assertClose(em.emissiveStrength, 2, 1e-6);
  const oak = MAT.Material.fromPreset('oak', { roughness: 0.4 });
  assert(oak.name === 'oak' && oak.proceduralId === 2 && oak.roughness === 0.4, 'oak inheritance+override');
  // packing offsets
  const m = new MAT.Material({ metallic: 0.25, roughness: 0.6, ior: 1.7, normalScale: 0.8, maps: { albedo: { rect: [0.1, 0.2, 0.3, 0.4], tile: true } } });
  const buf = MAT.packMaterialBuffer([m]);
  assert(buf.byteLength === 320, 'material buffer size');
  const f = new Float32Array(buf), u = new Uint32Array(buf);
  assertClose(f[GB.MATERIAL_OFFSETS.pbr / 4], 0.25, 1e-6, 'metallic');
  assertClose(f[GB.MATERIAL_OFFSETS.pbr / 4 + 1], 0.6, 1e-6, 'roughness');
  assertClose(f[GB.MATERIAL_OFFSETS.pbr / 4 + 2], 1.7, 1e-6, 'ior');
  assertClose(f[GB.MATERIAL_OFFSETS.pbr / 4 + 3], 0.8, 1e-6, 'normalScale');
  assertClose(f[GB.MATERIAL_OFFSETS.albedoRect / 4], 0.1, 1e-6, 'albedo rect u0');
  assertClose(f[GB.MATERIAL_OFFSETS.albedoRect / 4 + 3], 0.4, 1e-6, 'albedo rect v1');
  assert((u[GB.MATERIAL_OFFSETS.flags / 4 + 1] & GB.TEX_FLAG.ALBEDO) !== 0 && (u[GB.MATERIAL_OFFSETS.flags / 4 + 1] & GB.TEX_FLAG.ALBEDO_TILE) !== 0, 'texFlags');
});

test('material: custom procedural & preset registration APIs', () => {
  const v0 = MAT.getProceduralVersion();
  const id = MAT.registerProceduralTexture('testPattern', { wgsl: 'fn prismProc_testPattern(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }' });
  assert(id >= 64, 'custom id >= 64');
  assert(MAT.getProceduralVersion() > v0, 'version bump');
  const m = new MAT.Material({ procedural: 'testPattern' });
  assert(m.proceduralId === id, 'material resolves custom procedural');
  assertThrows(() => MAT.registerProceduralTexture('bad name', { wgsl: '' }), /invalid name/);
  assertThrows(() => MAT.registerProceduralTexture('badSig', { wgsl: 'fn wrong() {}' }), /must define/);
  MAT.registerMaterialPreset('testGlossy', { roughness: 0.1, clearcoat: 1 });
  const g = MAT.Material.fromPreset('testGlossy', { color: 0x336699 });
  assertClose(g.roughness, 0.1); assertClose(g.clearcoat, 1);
  MAT.registerMaterialPreset('testFactory', (o) => ({ roughness: (o.roughness ?? 0.5) * 0.5 }));
  assertClose(MAT.Material.fromPreset('testFactory', { roughness: 0.8 }).roughness, 0.4);
});

// ============ 5. Scene ============

test('scene: hierarchy, sockets, attachToSocket', () => {
  const scene = new S.Scene();
  const g = new S.Group('g');
  g.position.set(1, 2, 3);
  g.quaternion.setFromAxisAngle(new M.Vec3(0, 1, 0), Math.PI / 2);
  scene.add(g);
  const child = new S.Group('child');
  child.position.set(0, 0, 1);
  g.add(child);
  scene.updateMatrixWorld();
  const wp = child.getWorldPosition();
  assert(wp.equals(new M.Vec3(2, 2, 3), 1e-5), `world pos got ${wp.x},${wp.y},${wp.z}`);
  const socket = g.addSocket('top', new M.Vec3(0, 1, 0));
  assert(g.getSocket('top') === socket, 'getSocket');
  assertThrows(() => g.addSocket('top'), /already exists/);
  const lamp = new S.Group('lamp');
  S.attachToSocket(g, 'top', lamp);
  scene.updateMatrixWorld();
  const lp = lamp.getWorldPosition();
  // g rotate Y 90°: (0,1,0) local → world (0,1,0) + (1,2,3) = (1,3,3)
  assert(lp.equals(new M.Vec3(1, 3, 3), 1e-5), `socket attach got ${lp.x},${lp.y},${lp.z}`);
  assert(lamp.parent === socket, 'attached under socket');
  assertThrows(() => S.attachToSocket(g, 'missing', new S.Group()), /not found/);
  // preserveWorld
  const free = new S.Group('free');
  free.position.set(10, 0, 0);
  S.attachToSocket(g, 'top', free, { preserveWorld: true });
  scene.updateMatrixWorld();
  assert(free.getWorldPosition().equals(new M.Vec3(10, 0, 0), 1e-4), 'preserveWorld');
});

test('scene: Camera & Light orientation, InstancedMesh', () => {
  const cam = new S.Camera({ fov: 40, position: [3, 2, 5] });
  cam.lookAt([0, 1, 0]);
  cam.updateMatrixWorld();
  const dir = cam.getWorldDirection();
  assert(dir.equals(new M.Vec3(-3, -1, -5).normalize(), 1e-5), 'camera looks at target');
  assertThrows(() => new S.Camera({ fov: 200 }), /fov/);
  const light = new S.Light('directional');
  light.setDirection(new M.Vec3(1, -1, 0));
  light.updateMatrixWorld();
  assert(light.getDirection().equals(new M.Vec3(1, -1, 0).normalize(), 1e-5), 'light direction');
  const spot = new S.Light('spot', { angle: 30, penumbra: 0.5 });
  assert(spot.angle === 30);
  assertThrows(() => new S.Light('spot', { angle: 95 }), /angle/);
  const geo = GEO.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0.05 });
  const im = new S.InstancedMesh(geo, new MAT.Material({}), 4);
  assert(im.count === 4);
  const m = new M.Mat4().makeTranslation(2, 0, 0);
  im.setMatrixAt(1, m);
  assert(im.getMatrixAt(1).equalsApprox(m, 1e-6), 'setMatrixAt/getMatrixAt');
  const b = im.computeBounds();
  assertClose(b.max.x, 2.5, 1e-4); assertClose(b.min.x, -0.5, 1e-4);
  assertThrows(() => im.setMatrixAt(9, m), /out of range/);
});

// ============ 6. Geometry ============

function checkGeometry(name, g, { closed = false } = {}) {
  assert(g instanceof GEO.Geometry, `${name}: not Geometry`);
  const V = g.positions.length / 3;
  assert(Number.isInteger(V) && V > 0, `${name}: vertex count`);
  assert(g.normals && g.normals.length === V * 3, `${name}: normals`);
  assert(g.uvs && g.uvs.length === V * 2, `${name}: uvs`);
  assert(g.tangents && g.tangents.length === V * 4, `${name}: tangents`);
  assert(g.curvature && g.curvature.length === V, `${name}: curvature`);
  assert(g.indices.length % 3 === 0 && g.indices.length > 0, `${name}: indices`);
  for (let i = 0; i < V * 3; i++) assert(Number.isFinite(g.positions[i]) && Number.isFinite(g.normals[i]), `${name}: non-finite position/normal at ${i}`);
  for (let i = 0; i < V; i++) {
    const nl = Math.hypot(g.normals[i * 3], g.normals[i * 3 + 1], g.normals[i * 3 + 2]);
    assertClose(nl, 1, 1e-3, `${name}: normal length v${i}`);
    const tl = Math.hypot(g.tangents[i * 4], g.tangents[i * 4 + 1], g.tangents[i * 4 + 2]);
    assertClose(tl, 1, 1e-3, `${name}: tangent length v${i}`);
    const d = g.tangents[i * 4] * g.normals[i * 3] + g.tangents[i * 4 + 1] * g.normals[i * 3 + 1] + g.tangents[i * 4 + 2] * g.normals[i * 3 + 2];
    assert(Math.abs(d) < 2e-2, `${name}: tangent not perpendicular v${i} dot=${d}`);
    assert(Math.abs(Math.abs(g.tangents[i * 4 + 3]) - 1) < 1e-6, `${name}: handedness`);
  }
  let badWinding = 0, degenerate = 0;
  for (let t = 0; t < g.indices.length; t += 3) {
    const a = g.indices[t], b = g.indices[t + 1], c = g.indices[t + 2];
    assert(a < V && b < V && c < V, `${name}: index out of range`);
    const ax = g.positions[a * 3], ay = g.positions[a * 3 + 1], az = g.positions[a * 3 + 2];
    const e1x = g.positions[b * 3] - ax, e1y = g.positions[b * 3 + 1] - ay, e1z = g.positions[b * 3 + 2] - az;
    const e2x = g.positions[c * 3] - ax, e2y = g.positions[c * 3 + 1] - ay, e2z = g.positions[c * 3 + 2] - az;
    const gx = e1y * e2z - e1z * e2y, gy = e1z * e2x - e1x * e2z, gz = e1x * e2y - e1y * e2x;
    const gl = Math.hypot(gx, gy, gz);
    if (gl < 1e-12) { degenerate++; continue; }
    const nx = g.normals[a * 3] + g.normals[b * 3] + g.normals[c * 3];
    const ny = g.normals[a * 3 + 1] + g.normals[b * 3 + 1] + g.normals[c * 3 + 1];
    const nz = g.normals[a * 3 + 2] + g.normals[b * 3 + 2] + g.normals[c * 3 + 2];
    if ((gx * nx + gy * ny + gz * nz) / gl < 0.2) badWinding++;
  }
  if (closed) {
    assert(badWinding === 0, `${name}: ${badWinding} triangles wound against vertex normals (outward expected)`);
    assert(degenerate === 0, `${name}: ${degenerate} degenerate triangles`);
  } else {
    assert(badWinding <= Math.max(2, g.indices.length / 3 * 0.05), `${name}: too many bad winding triangles (${badWinding})`);
  }
  const b = g.computeBounds();
  assert(!b.isEmpty(), `${name}: bounds empty`);
}

test('geometry: beveled box', () => {
  const g = GEO.createBeveledBox({ width: 2, height: 1, depth: 0.5, radius: 0.08, bevelSegments: 3, segments: 1 });
  checkGeometry('beveledBox', g, { closed: true });
  const b = g.computeBounds();
  assertClose(b.min.x, -1, 1e-5); assertClose(b.max.x, 1, 1e-5);
  assertClose(b.min.y, -0.5, 1e-5); assertClose(b.max.y, 0.5, 1e-5);
  assertClose(b.min.z, -0.25, 1e-5); assertClose(b.max.z, 0.25, 1e-5);
  // 角落被倒圓：不存在同時接近 (1, 0.5, 0.25) 的頂點
  let cornerDist = Infinity;
  for (let i = 0; i < g.positions.length / 3; i++) {
    const d = Math.hypot(g.positions[i * 3] - 1, g.positions[i * 3 + 1] - 0.5, g.positions[i * 3 + 2] - 0.25);
    if (d < cornerDist) cornerDist = d;
  }
  assert(cornerDist > 0.02, `corner should be rounded, min distance to sharp corner = ${cornerDist}`);
  let maxCurv = -1;
  for (const c of g.curvature) if (c > maxCurv) maxCurv = c;
  assert(maxCurv > 0.08, `convex bevel curvature expected, got ${maxCurv}`);
  const gb = GEO.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0.05, pivot: 'bottom' });
  assertClose(gb.computeBounds().min.y, 0, 1e-5, 'pivot bottom');
  const g0 = GEO.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0 });
  checkGeometry('beveledBox r=0', g0, { closed: true });
  assertThrows(() => GEO.createBeveledBox({ width: -1 }), /PrismRT/);
});

test('geometry: lathe, cylinder, sphere', () => {
  const lathe = GEO.createLathe({ profile: [[0, 0], [0.5, 0], [0.5, 0.5], [0.5, 1], [0, 1]], segments: 32 });
  checkGeometry('lathe', lathe, { closed: true });
  const lb = lathe.computeBounds();
  assertClose(lb.min.x, -0.5, 1e-3); assertClose(lb.max.x, 0.5, 1e-3);
  assertClose(lb.min.y, 0, 1e-5); assertClose(lb.max.y, 1, 1e-5);
  // 側面法線向外
  let foundOut = false;
  for (let i = 0; i < lathe.positions.length / 3; i++) {
    const x = lathe.positions[i * 3], y = lathe.positions[i * 3 + 1], z = lathe.positions[i * 3 + 2];
    if (Math.abs(y - 0.5) < 0.1 && Math.hypot(x, z) > 0.49) {
      assert(lathe.normals[i * 3] * x + lathe.normals[i * 3 + 2] * z > 0.4, 'lathe side normal outward');
      foundOut = true;
    }
  }
  assert(foundOut, 'lathe side vertices exist');
  const cyl = GEO.createCylinder({ radiusTop: 0.3, radiusBottom: 0.5, height: 1.2, radialSegments: 24 });
  checkGeometry('cylinder', cyl, { closed: true });
  const cb = cyl.computeBounds();
  assertClose(cb.max.y, 0.6, 1e-5); assertClose(cb.min.y, -0.6, 1e-5);
  const sph = GEO.createSphere({ radius: 0.7, widthSegments: 28, heightSegments: 14 });
  checkGeometry('sphere', sph, { closed: true });
  for (let i = 0; i < sph.positions.length / 3; i += 17) {
    const px = sph.positions[i * 3], py = sph.positions[i * 3 + 1], pz = sph.positions[i * 3 + 2];
    assertClose(Math.hypot(px, py, pz), 0.7, 1e-3, 'sphere radius');
    assertClose((sph.normals[i * 3] * px + sph.normals[i * 3 + 1] * py + sph.normals[i * 3 + 2] * pz) / 0.7, 1, 1e-2, 'sphere normal radial');
  }
});

test('geometry: sweep / tube / terrain / plane', () => {
  const path = [new M.Vec3(0, 0, 0), new M.Vec3(0, 0.5, 0), new M.Vec3(0, 1.0, 0), new M.Vec3(0.3, 1.4, 0)];
  const sweep = GEO.createSweep({ path, radius: [0.08, 0.07, 0.06, 0.04], radialSegments: 12 });
  checkGeometry('sweep', sweep, { closed: true });
  const sb = sweep.computeBounds();
  assert(sb.min.x <= -0.05 && sb.max.x >= 0.05, 'sweep radius extents');
  assertClose(sb.min.y, -0.0, 0.02, 'sweep bottom cap'); assert(sb.max.y > 1.38, 'sweep top');
  assertThrows(() => GEO.createSweep({ path: [new M.Vec3(0, 0, 0)] }), /PrismRT/);
  const arcPath = [];
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI * 0.6; arcPath.push(new M.Vec3(Math.sin(a) * 0.8, 0.8 - Math.cos(a) * 0.8, 0)); }
  const tube = GEO.createTube({ path: arcPath, radius: 0.05, radialSegments: 10 });
  checkGeometry('tube', tube, { closed: true });
  assert(tube.triangleCount === 6 * 10 * 2, `tube triangle count ${tube.triangleCount}`);
  const ring = GEO.createTube({ path: [new M.Vec3(0.5, 0, 0), new M.Vec3(0, 0, 0.5), new M.Vec3(-0.5, 0, 0), new M.Vec3(0, 0, -0.5)], radius: 0.05, closed: true });
  checkGeometry('tube closed', ring, { closed: true });

  const hf = (x, z) => 0.2 * Math.sin(x * 1.3) + 0.1 * Math.cos(z * 0.9);
  const terrain = GEO.createTerrain({ width: 4, depth: 3, widthSegments: 20, depthSegments: 15, heightFunction: hf });
  checkGeometry('terrain', terrain);
  for (let i = 0; i < terrain.positions.length / 3; i += 13) {
    const x = terrain.positions[i * 3], y = terrain.positions[i * 3 + 1], z = terrain.positions[i * 3 + 2];
    assertClose(y, hf(x, z), 1e-5, 'terrain height');
    assert(terrain.normals[i * 3 + 1] > 0.5, 'terrain normal up');
  }
  const tb = terrain.computeBounds();
  assertClose(tb.min.x, -2, 1e-5); assertClose(tb.max.z, 1.5, 1e-5);
  assertThrows(() => GEO.createTerrain({ width: 1, depth: 1, widthSegments: 4, depthSegments: 4 }), /PrismRT/);
  const plane = GEO.createPlane({ width: 3, depth: 2, widthSegments: 2, depthSegments: 3 });
  checkGeometry('plane', plane, { closed: true });
  const pb = plane.computeBounds();
  assertClose(pb.min.x, -1.5, 1e-5); assertClose(pb.max.z, 1, 1e-5);
});

test('geometry: beveled extrude & holed wall (earcut + holes + bevel)', () => {
  const square = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const solid = GEO.createBeveledExtrude({ shape: square, depth: 0.2, bevelSize: 0.02, bevelSegments: 3 });
  checkGeometry('extrude solid', solid, { closed: true });
  const sb = solid.computeBounds();
  assertClose(sb.min.x, -0.5, 1e-5); assertClose(sb.max.z, 0.2, 1e-5); assertClose(sb.min.z, 0, 1e-5);
  // 前蓋面積（法線 +Z）應為內縮後的方形
  const capArea = (g, sign) => {
    let area = 0;
    for (let t = 0; t < g.indices.length; t += 3) {
      const a = g.indices[t], b = g.indices[t + 1], c = g.indices[t + 2];
      if (g.normals[a * 3 + 2] * sign < 0.99 || g.normals[b * 3 + 2] * sign < 0.99 || g.normals[c * 3 + 2] * sign < 0.99) continue;
      const ax = g.positions[a * 3], ay = g.positions[a * 3 + 1];
      const bx = g.positions[b * 3], by = g.positions[b * 3 + 1];
      const cx = g.positions[c * 3], cy = g.positions[c * 3 + 1];
      area += 0.5 * Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay));
    }
    return area;
  };
  assertClose(capArea(solid, 1), 0.96 * 0.96, 1e-3, 'front cap inset area');
  assertClose(capArea(solid, -1), 0.96 * 0.96, 1e-3, 'back cap inset area');

  // 圓孔（以 32 邊形近似）
  const holeR = 0.2, K = 32;
  const circle = [];
  for (let i = 0; i < K; i++) { const a = -(i / K) * Math.PI * 2; circle.push([holeR * Math.cos(a), holeR * Math.sin(a)]); }
  const holed = GEO.createBeveledExtrude({ shape: square, holes: [circle], depth: 0.1, bevelSize: 0.01, bevelSegments: 2 });
  checkGeometry('extrude with hole', holed, { closed: true });
  const circleArea = 0.5 * K * holeR * holeR * Math.sin((2 * Math.PI) / K);
  const inset = 0.49;
  const insetArea = (2 * inset) ** 2 - 0.5 * K * ((holeR + 0.01) ** 2) * Math.sin((2 * Math.PI) / K);
  assertClose(capArea(holed, 1), insetArea, 3e-3, 'holed front cap area');
  assertClose(capArea(holed, -1), insetArea, 3e-3, 'holed back cap area');

  // 帶孔牆板
  const wall = GEO.createHoledWall({ width: 3, height: 2.4, thickness: 0.2, holes: [{ x: -0.9, y: 0.6, radius: 0.04 }, { x: 0.9, y: 0.6, radius: 0.04 }, { x: -0.9, y: -0.6, radius: 0.04 }, { x: 0.9, y: -0.6, radius: 0.04 }, { x: 0, y: 0.2, width: 0.8, height: 1.0 }], bevel: 0.006, bevelSegments: 2 });
  checkGeometry('holedWall', wall, { closed: true });
  const wb = wall.computeBounds();
  assertClose(wb.min.x, -1.5, 1e-5); assertClose(wb.max.x, 1.5, 1e-5);
  assertClose(wb.min.z, -0.1, 1e-5); assertClose(wb.max.z, 0.1, 1e-5);
  assertThrows(() => GEO.createHoledWall({ width: 1, height: 1, thickness: 0.1, holes: [{ x: 0, y: 0, radius: 2 }] }), /PrismRT/);
  assertThrows(() => GEO.createBeveledExtrude({ shape: square, depth: 0.01, bevelSize: 0.02 }), /PrismRT/);
});

test('geometry: merge / transform / scatter / spacing / registry', () => {
  const a = GEO.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0.02 });
  const b = GEO.createSphere({ radius: 0.5, widthSegments: 12, heightSegments: 8 });
  const merged = GEO.mergeGeometries([a, b]);
  checkGeometry('merged', merged, { closed: true });
  const m = merged.computeBounds();
  assertClose(m.max.x, 0.5, 1e-4);
  assertThrows(() => GEO.mergeGeometries([]), /PrismRT/);

  const t = GEO.transformGeometry(a, new M.Mat4().makeTranslation(1, 2, 3).multiply(new M.Mat4().makeScale(2, 2, 2)));
  const tb = t.computeBounds();
  assertClose(tb.min.x, 0, 1e-4); assertClose(tb.max.z, 4, 1e-4); assertClose(tb.max.y, 3, 1e-4);
  checkGeometry('transformed', t, { closed: true });
  // 鏡像縮放：法線仍朝外（行列式 < 0 時纏繞與法線同時反轉，dot 仍 > 0）
  const mirrored = GEO.transformGeometry(a, new M.Mat4().makeScale(-1, 1, 1));
  checkGeometry('mirrored', mirrored, { closed: true });

  const hf = (x, z) => 0.05 * Math.sin(x * 2) + 0.03 * z;
  const pts = GEO.scatterOnHeightField(hf, { bounds: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 }, count: 120, seed: 42, minSpacing: 0.25, minNormalY: 0.9 });
  assert(pts.length === 120, 'scatter count');
  const pts2 = GEO.scatterOnHeightField(hf, { bounds: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 }, count: 120, seed: 42, minSpacing: 0.25, minNormalY: 0.9 });
  assert(pts[5].position.equals(pts2[5].position, 1e-9), 'scatter deterministic');
  for (let i = 0; i < pts.length; i++) {
    assertClose(pts[i].position.y, hf(pts[i].position.x, pts[i].position.z), 1e-9);
    assert(pts[i].normal.y >= 0.9 - 1e-6 && pts[i].normal.length() > 0.999, 'scatter normal');
    for (let j = i + 1; j < pts.length; j++) {
      assert(Math.hypot(pts[i].position.x - pts[j].position.x, pts[i].position.z - pts[j].position.z) >= 0.25 - 1e-6, 'scatter minSpacing violated');
    }
  }
  assertThrows(() => GEO.scatterOnHeightField(hf, { bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 }, count: 30, minSpacing: 0.5 }), /PrismRT/);
  const filtered = GEO.filterByMinSpacing(pts, 0.5);
  assert(filtered.length > 0 && filtered.length < pts.length, 'filterByMinSpacing reduces');
  GEO.snapToHeight(pts, hf, 0.01);
  assertClose(pts[0].position.y, hf(pts[0].position.x, pts[0].position.z) + 0.01, 1e-9);
  const n = GEO.evaluateHeightFieldNormal((x, z) => 2 * x + 0 * z, 1, 0);
  assert(n.equals(new M.Vec3(-2, 1, 0).normalize(), 1e-5), 'height normal');

  const names = GEO.listGeometryGenerators();
  for (const need of ['beveledBox', 'lathe', 'sweep', 'beveledExtrude', 'holedWall', 'cylinder', 'sphere', 'terrain', 'plane', 'tube']) {
    assert(names.includes(need), `missing generator ${need}`);
  }
  assert(GEO.createGeometry('beveledBox', { width: 0.2, height: 0.2, depth: 0.2, radius: 0.01 }) instanceof GEO.Geometry);
  GEO.registerGeometryGenerator('testGen', () => GEO.createPlane({ width: 1, depth: 1 }));
  assert(GEO.createGeometry('testGen', {}).positions.length === 12);
  assertThrows(() => GEO.createGeometry('unknownGen', {}), /PrismRT/);
  assertThrows(() => GEO.getGeometryGenerator('unknownGen'), /PrismRT/);
});

// ============ 7. BVH / TLAS ============

function mollerTrumbore(ro, rd, v0, v1, v2) {
  const e1 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
  const e2 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
  const p = [rd[1] * e2[2] - rd[2] * e2[1], rd[2] * e2[0] - rd[0] * e2[2], rd[0] * e2[1] - rd[1] * e2[0]];
  const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const tv = [ro[0] - v0[0], ro[1] - v0[1], ro[2] - v0[2]];
  const u = (tv[0] * p[0] + tv[1] * p[1] + tv[2] * p[2]) * inv;
  if (u < 0 || u > 1) return null;
  const q = [tv[1] * e1[2] - tv[2] * e1[1], tv[2] * e1[0] - tv[0] * e1[2], tv[0] * e1[1] - tv[1] * e1[0]];
  const v = (rd[0] * q[0] + rd[1] * q[1] + rd[2] * q[2]) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
  return t > 1e-6 ? t : null;
}

test('bvh: SAH build matches brute force', () => {
  const rng = new M.PRNG(1234);
  const triCount = 600;
  const positions = new Float32Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const cx = rng.range(-3, 3), cy = rng.range(0, 2), cz = rng.range(-3, 3);
    const s = rng.range(0.02, 0.4);
    for (let k = 0; k < 3; k++) {
      positions[t * 9 + k * 3] = cx + rng.range(-s, s);
      positions[t * 9 + k * 3 + 1] = cy + rng.range(-s, s);
      positions[t * 9 + k * 3 + 2] = cz + rng.range(-s, s);
      indices[t * 3 + k] = t * 3 + k;
    }
  }
  const bvh = new BVH({ maxLeafSize: 4 });
  bvh.build(positions, indices);
  assert(bvh.nodeCount > 0 && bvh.triOrder.length === triCount, 'bvh built');
  // 驗證樹結構
  const u = bvh.nodes.u32;
  const stack = [0];
  let seenTris = 0;
  const seen = new Uint8Array(triCount);
  while (stack.length) {
    const n = stack.pop();
    const cnt = u[n * 8 + 7];
    if (cnt > 0) {
      assert(cnt <= 4, 'leaf size');
      for (let i = 0; i < cnt; i++) { const ti = bvh.triOrder[u[n * 8 + 3] + i]; assert(!seen[ti], 'triangle visited twice'); seen[ti] = 1; seenTris++; }
    } else {
      const left = u[n * 8 + 3];
      assert(left > n, 'child index forward');
      stack.push(left, left + 1);
    }
  }
  assert(seenTris === triCount, 'all triangles in tree');
  // 射線對照
  let hits = 0;
  const rayO = new M.Vec3(), rayD = new M.Vec3();
  for (let r = 0; r < 400; r++) {
    rayO.set(rng.range(-5, 5), rng.range(0.2, 2.5), rng.range(-5, 5));
    if (r % 2 === 0) {
      // 瞄準三角形聚集區，確保有足夠命中樣本
      rayD.set(rng.range(-3, 3), rng.range(0, 2), rng.range(-3, 3)).sub(rayO).normalize();
    } else {
      rayD.copy(rng.unitVec3());
    }
    let bestT = Infinity, bestTri = -1;
    for (let t = 0; t < triCount; t++) {
      const v0 = [positions[t * 9], positions[t * 9 + 1], positions[t * 9 + 2]];
      const v1 = [positions[t * 9 + 3], positions[t * 9 + 4], positions[t * 9 + 5]];
      const v2 = [positions[t * 9 + 6], positions[t * 9 + 7], positions[t * 9 + 8]];
      const tt = mollerTrumbore([rayO.x, rayO.y, rayO.z], [rayD.x, rayD.y, rayD.z], v0, v1, v2);
      if (tt !== null && tt < bestT) { bestT = tt; bestTri = t; }
    }
    const h = bvh.intersect(new M.Ray(rayO, rayD), 0, Infinity);
    if (bestTri < 0) {
      assert(h === null, `expected miss, got tri ${h && h.tri}`);
    } else {
      assert(h !== null, `expected hit tri ${bestTri}`);
      assertClose(h.t, bestT, 1e-3, 't mismatch');
      assertClose(h.u + h.v <= 1.0001 && h.u >= -1e-4 && h.v >= -1e-4 ? 1 : 0, 1, 1e-6, 'barycentric');
      hits++;
    }
  }
  assert(hits > 60, `expected many hits, got ${hits}`);
  assertThrows(() => new BVH().build(new Float32Array(0), new Uint32Array(0)), /PrismRT/);
});

test('bvh: TLAS build & boxes', () => {
  const rng = new M.PRNG(77);
  const boxes = [];
  for (let i = 0; i < 150; i++) {
    const x = rng.range(-10, 10), y = rng.range(0, 5), z = rng.range(-10, 10), s = rng.range(0.1, 1);
    boxes.push({ min: [x - s, y - s, z - s], max: [x + s, y + s, z + s] });
  }
  const tlas = new TLAS({ maxLeafSize: 1 });
  tlas.build(boxes);
  assert(tlas.nodeCount > 0 && tlas.bounds instanceof M.AABB, 'tlas built');
  const u = tlas.nodes.u32;
  let leaves = 0;
  const stack = [0];
  while (stack.length) {
    const n = stack.pop();
    const cnt = u[n * 8 + 7];
    if (cnt > 0) {
      assert(cnt === 1, 'TLAS leaf size 1');
      const idx = u[n * 8 + 3];
      assert(idx >= 0 && idx < boxes.length, 'instance index in range');
      leaves++;
    } else {
      const left = u[n * 8 + 3];
      stack.push(left, left + 1);
    }
  }
  assert(leaves === boxes.length, `tlas leaves ${leaves}`);
  assertThrows(() => new TLAS().build([]), /PrismRT/);
});

// ============ 8. TextureAtlas ============

function makeTile(w, h, seed) {
  const data = new Uint8Array(w * h * 4);
  const rng = new M.PRNG(seed);
  for (let i = 0; i < data.length; i++) data[i] = rng.int(256);
  return { width: w, height: h, data };
}

test('texture atlas: shelf packing, padding, data copy, overflow', () => {
  const atlas = new TextureAtlas({ maxSize: 256, padding: 2, name: 'test' });
  const tiles = [
    ['a', makeTile(64, 64, 1)], ['b', makeTile(100, 40, 2)], ['c', makeTile(1, 1, 3)],
    ['d', makeTile(120, 90, 4)], ['e', makeTile(30, 30, 5)], ['f', makeTile(64, 70, 6)],
  ];
  for (const [k, t] of tiles) atlas.add(k, t);
  assertThrows(() => atlas.add('a', makeTile(4, 4, 9)), /duplicate/);
  assertThrows(() => atlas.getRect('a'), /not built/);
  atlas.build();
  const px = atlas.pixels;
  assert(px.width <= 256 && px.height <= 256, 'atlas dims');
  const rects = tiles.map(([k]) => atlas.getRect(k));
  for (let i = 0; i < rects.length; i++) {
    const r1 = rects[i];
    assert(r1.x >= 2 && r1.y >= 2 && r1.x + r1.w <= px.width - 2 && r1.y + r1.h <= px.height - 2, 'rect inside atlas with padding');
    const t = tiles[i][1];
    for (let row = 0; row < t.height; row++) {
      for (let col = 0; col < t.width * 4; col++) {
        const got = px.data[((r1.y + row) * px.width + (r1.x)) * 4 + col];
        const exp = t.data[row * t.width * 4 + col];
        if (got !== exp) throw new Error(`tile ${tiles[i][0]} pixel mismatch`);
      }
    }
    const uv = atlas.uvRect(tiles[i][0]);
    assert(uv.length === 4 && uv[0] >= 0 && uv[2] <= 1 && uv[0] < uv[2], 'uv rect');
    for (let j = i + 1; j < rects.length; j++) {
      const r2 = rects[j];
      const apart = r1.x + r1.w + 2 <= r2.x || r2.x + r2.w + 2 <= r1.x || r1.y + r1.h + 2 <= r2.y || r2.y + r2.h + 2 <= r1.y;
      assert(apart, `tiles ${tiles[i][0]} and ${tiles[j][0]} overlap or padding violated`);
    }
  }
  assertThrows(() => new TextureAtlas({ maxSize: 100 }), /power of two/);
  const small = new TextureAtlas({ maxSize: 64, padding: 2 });
  assertThrows(() => small.add('big', makeTile(80, 10, 1)), /overflow/);
  const over = new TextureAtlas({ maxSize: 64, padding: 2 });
  over.add('x1', makeTile(40, 40, 1)); over.add('x2', makeTile(40, 40, 2));
  assertThrows(() => over.build(), /overflow/);
  assertThrows(() => atlas.add('bad', { width: 4, height: 4, data: new Uint8Array(8) }), /length/);
});

// ============ 9. Procedural noise volume ============

test('procedural noise volume: deterministic, tileable, full range', () => {
  const t0 = Date.now();
  const a = generateNoiseVolume(32, 123);
  const dt = Date.now() - t0;
  assert(a instanceof Uint8Array && a.length === 32 * 32 * 32 * 4, 'length');
  const b = generateNoiseVolume(32, 123);
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  assert(diff === 0, 'deterministic');
  const c = generateNoiseVolume(32, 124);
  let diff2 = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) diff2++;
  assert(diff2 > a.length * 0.5, 'seed changes output');
  for (let ch = 0; ch < 4; ch++) {
    let sum = 0, sq = 0, mn = 255, mx = 0;
    const n = 32 ** 3;
    for (let i = 0; i < n; i++) { const v = a[i * 4 + ch]; sum += v; sq += v * v; if (v < mn) mn = v; if (v > mx) mx = v; }
    const mean = sum / n, std = Math.sqrt(sq / n - mean * mean);
    assert(std > 8, `channel ${ch} std too small (${std})`);
    assert(mx - mn > 100, `channel ${ch} range too small (${mn}..${mx})`);
  }
  // 平鋪連續性：x 邊界差 vs 內部相鄰差
  let wrap = 0, inner = 0;
  for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) {
    const idxW0 = (z * 32 + y) * 32, idxW1 = (z * 32 + y) * 32 + 31;
    wrap += Math.abs(a[idxW0 * 4] - a[idxW1 * 4]);
    for (let x = 0; x < 31; x++) inner += Math.abs(a[(idxW0 + x) * 4] - a[(idxW0 + x + 1) * 4]);
  }
  wrap /= 32 * 32; inner /= 32 * 32 * 31;
  assert(wrap < inner * 2.5 + 4, `tileability: wrap diff ${wrap.toFixed(2)} vs inner ${inner.toFixed(2)}`);
  assertThrows(() => generateNoiseVolume(30, 1), /PrismRT/);
  assert(dt < 3000, `noise generation too slow: ${dt}ms`);
});

// ============ 10. Controls ============

function makeEventTarget(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    _listeners: listeners,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
    dispatch(type, event) { const set = listeners.get(type); if (set) for (const fn of [...set]) fn(event); },
    count() { let n = 0; for (const s of listeners.values()) n += s.size; return n; },
  };
}

test('controls: rotate / zoom / pan / keys / reset / adaptive near / dispose', () => {
  const cam = new S.Camera({ fov: 45, position: [0, 0, 5] });
  cam.lookAt([0, 0, 0]);
  cam.updateMatrixWorld();
  const canvas = makeEventTarget({ clientWidth: 800, clientHeight: 600, width: 800, height: 600, style: {}, setPointerCapture() {}, releasePointerCapture() {} });
  const keyTarget = makeEventTarget();
  const ev = (o) => ({ preventDefault() {}, ...o });
  const controls = new OrbitControls(cam, canvas, { target: new M.Vec3(0, 0, 0), keyTarget, enableDamping: false, minDistance: 0.01, maxDistance: 50 });
  controls.update(1 / 60);
  const baseNear = cam.near;
  // 旋轉
  canvas.dispatch('pointerdown', ev({ pointerId: 1, button: 0, clientX: 400, clientY: 300 }));
  canvas.dispatch('pointermove', ev({ pointerId: 1, clientX: 500, clientY: 280 }));
  canvas.dispatch('pointerup', ev({ pointerId: 1 }));
  controls.update(1 / 60);
  assert(Math.abs(cam.position.x) > 0.3, 'rotate changed azimuth');
  assertClose(Math.hypot(cam.position.x, cam.position.y, cam.position.z), 5, 0.05, 'rotate keeps radius');
  // 縮放（滾輪）
  const rBefore = Math.hypot(cam.position.x, cam.position.y, cam.position.z);
  canvas.dispatch('wheel', ev({ deltaY: -400, deltaMode: 0 }));
  controls.update(1 / 60);
  const rAfter = Math.hypot(cam.position.x, cam.position.y, cam.position.z);
  assert(rAfter < rBefore - 0.1, `wheel zoom in: ${rBefore} → ${rAfter}`);
  // 平移（右鍵）
  canvas.dispatch('pointerdown', ev({ pointerId: 2, button: 2, clientX: 400, clientY: 300 }));
  canvas.dispatch('pointermove', ev({ pointerId: 2, clientX: 450, clientY: 300 }));
  canvas.dispatch('pointerup', ev({ pointerId: 2 }));
  controls.update(1 / 60);
  assert(Math.abs(controls.target.x) + Math.abs(controls.target.y) > 0.05, 'pan moved target');
  // 鍵盤 W 前進
  const posBefore = cam.position.clone();
  keyTarget.dispatch('keydown', ev({ code: 'KeyW', repeat: false }));
  for (let i = 0; i < 30; i++) controls.update(1 / 60);
  keyTarget.dispatch('keyup', ev({ code: 'KeyW' }));
  assert(cam.position.distanceTo(posBefore) > 0.2, 'W moves camera forward');
  // 雙指縮放
  const rPinch0 = Math.hypot(cam.position.x - controls.target.x, cam.position.y - controls.target.y, cam.position.z - controls.target.z);
  canvas.dispatch('pointerdown', ev({ pointerId: 10, button: 0, clientX: 300, clientY: 300 }));
  canvas.dispatch('pointerdown', ev({ pointerId: 11, button: 0, clientX: 500, clientY: 300 }));
  canvas.dispatch('pointermove', ev({ pointerId: 10, clientX: 250, clientY: 300 }));
  canvas.dispatch('pointermove', ev({ pointerId: 11, clientX: 550, clientY: 300 }));
  canvas.dispatch('pointerup', ev({ pointerId: 10 }));
  canvas.dispatch('pointerup', ev({ pointerId: 11 }));
  controls.update(1 / 60);
  const rPinch1 = Math.hypot(cam.position.x - controls.target.x, cam.position.y - controls.target.y, cam.position.z - controls.target.z);
  assert(rPinch1 < rPinch0 - 0.05, `pinch zoom in: ${rPinch0} → ${rPinch1}`);
  // 重置
  cam.near = baseNear;
  controls.reset(true);
  controls.update(1 / 60);
  assert(cam.position.distanceTo(new M.Vec3(0, 0, 5)) < 1e-3, 'reset restores camera position');
  assert(controls.target.distanceTo(new M.Vec3(0, 0, 0)) < 1e-3, 'reset restores target');
  // 微距自適應 near
  const cam2 = new S.Camera({ fov: 45, position: [0, 0, 0.03], near: 0.05 });
  cam2.lookAt([0, 0, 0]);
  const canvas2 = makeEventTarget({ clientWidth: 800, clientHeight: 600, width: 800, height: 600, style: {}, setPointerCapture() {}, releasePointerCapture() {} });
  const c2 = new OrbitControls(cam2, canvas2, { target: new M.Vec3(0, 0, 0), keyTarget: null, minDistance: 0.001, enableDamping: false });
  c2.update(1 / 60);
  assert(cam2.near < 0.01 && cam2.near >= 0.0005, `macro near adapted: ${cam2.near}`);
  const posFar = new M.Vec3(0, 0, 5);
  cam2.position.copy(posFar); cam2.lookAt([0, 0, 0]);
  // 透過 wheel 拉遠不如直接重建：重建控制器以驗證還原
  const c3 = new OrbitControls(cam, canvas, { target: new M.Vec3(0, 0, 0), keyTarget, enableDamping: false });
  cam.position.set(0, 0, 5); cam.near = 0.001;
  c3.update(1 / 60);
  assertClose(cam.near, baseNear, 1e-9, 'near restored when far');
  c2.dispose(); c3.dispose(); controls.dispose();
  assert(canvas.count() === 0 && keyTarget.count() === 0, `listeners leaked: canvas ${canvas.count()} keys ${keyTarget.count()}`);
});

// ============ 11. Shader 組裝與靜態契約 ============

test('shaders: bindings, entry points, assembly order, custom injection', async () => {
  const files = ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'bvh.wgsl', 'pathtrace.wgsl', 'denoise_atrous.wgsl', 'blit.wgsl', 'bloom.wgsl', 'hybrid.wgsl', 'hybrid_ao.wgsl', 'hybrid_composite.wgsl'];
  globalThis.__PRISM_INLINE_SHADERS__ = {};
  for (const f of files) globalThis.__PRISM_INLINE_SHADERS__[f] = readFileSync(join(ROOT, 'src/shaders', f), 'utf8');
  const { loadShader } = await import('../src/renderer/shader_loader.js');

  const bindings = (src) => [...src.matchAll(/@group\(0\)\s*@binding\((\d+)\)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const hasAll = (arr, n) => { for (let i = 0; i <= n; i++) assert(arr.includes(i), `missing binding ${i}`); };
  const pt = await loadShader('pathtrace');
  const common = globalThis.__PRISM_INLINE_SHADERS__['common.wgsl'];
  hasAll(bindings(pt), 18);
  assert(pt.includes('fn traceClosest(') && pt.includes('fn main(') && pt.includes('fn evalOpaqueBsdf(') && pt.includes('fn buildSurface('), 'pt symbols');
  assert(pt.indexOf('===== common.wgsl') < pt.indexOf('===== procedural.wgsl') && pt.indexOf('===== procedural.wgsl') < pt.indexOf('===== bsdf.wgsl') && pt.indexOf('===== bsdf.wgsl') < pt.indexOf('===== bvh.wgsl') && pt.indexOf('===== bvh.wgsl') < pt.indexOf('===== pathtrace.wgsl'), 'pt assembly order');
  const hy = await loadShader('hybrid');
  hasAll(bindings(hy), 14);
  assert(hy.includes('fn vsShadow(') && hy.includes('fn vsMain(') && hy.includes('fn fsMain(') && hy.includes('fn vsSky(') && hy.includes('fn fsSky(') && hy.includes('fn vsSpotShadow(') && hy.includes('fn vsDepth('), 'hybrid entry points');
  assert(hy.includes('fn sampleSpotShadow(') && hy.includes('fn skyPrefilter(') && hy.includes('fn skyDiffuse(') && hy.includes('fn envBRDFApprox(') && hy.includes('fn fresnelSchlickRoughness('), 'hybrid spot/IBL functions');
  // M8：介質霧（slab 自由飛行 + 解析穿透率）、功率加權多燈 NEE、太陽盤面、HG 相位
  for (const s of ['fn sunDiscRadiance(', 'fn phaseHG(', 'fn sampleHG(', 'fn mediumSlabSpan(', 'fn mediumTransmittance(', 'fn traceShadowCore(', 'fn traceShadow(', 'fn neeFogLights(']) assert(pt.includes(s), `pt M8 symbol ${s}`);
  assert(pt.includes('params.fogAlbedo') && pt.includes('params.misc.w') && pt.includes('sunDiscRadiance('), 'pt M8 fog/sun disc usage');
  assert(pt.includes('totalPower') && pt.includes('chosenPower'), 'pt power-weighted NEE');
  assert(hy.includes('fn sunDiscRadiance(') && hy.indexOf('sunDiscRadiance', hy.indexOf('fn fsSky')) > 0, 'hybrid fsSky sun disc');
  assert(common.includes('fogAlbedo'), 'common FrameParams fogAlbedo');
  assert(!hy.includes('===== bvh.wgsl'), 'hybrid excludes bvh');
  const dn = await loadShader('denoise');
  hasAll(bindings(dn), 5);
  assert(dn.includes('fn main('), 'denoise main');
  const bl = await loadShader('blit');
  hasAll(bindings(bl), 2);
  assert(bl.includes('fn vsMain(') && bl.includes('fn fsMain('), 'blit entry');
  const bloom = await loadShader('bloom');
  hasAll(bindings(bloom), 2);
  assert(bloom.includes('fn main(') && !bloom.includes('===== procedural.wgsl'), 'bloom main + common-only assembly');
  const ssao = await loadShader('ssao');
  hasAll(bindings(ssao), 3);
  assert(ssao.includes('fn main(') && ssao.includes('worldFromDepth('), 'ssao main');
  const comp = await loadShader('composite');
  hasAll(bindings(comp), 2);
  assert(comp.includes('fn vsComposite(') && comp.includes('fn fsComposite('), 'composite entries');
  for (const s of ['struct SpotShadowUBO', 'struct SpotLayerUBO', 'struct SSAOParams', 'struct BloomParams']) assert(common.includes(s), `common.wgsl ${s}`);

  // 自訂程序化注入
  MAT.registerProceduralTexture('injectProbe', { wgsl: 'fn prismProc_injectProbe(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }' });
  const pt2 = await loadShader('pathtrace');
  assert(pt2.includes('prismProc_injectProbe') && /case 64u/.test(pt2), 'custom procedural injected');
  // 括號平衡（粗略靜態檢查）
  for (const [name, src] of [['pt', pt], ['hybrid', hy], ['denoise', dn], ['blit', bl], ['bloom', bloom], ['ssao', ssao], ['composite', comp]]) {
    let depth = 0;
    for (const ch of src) { if (ch === '{') depth++; else if (ch === '}') depth--; if (depth < 0) throw new Error(`${name}: unbalanced braces`); }
    assert(depth === 0, `${name}: unbalanced braces (${depth})`);
  }
  // 反引號/模板字面量不應出現在 WGSL
  assert(!pt.includes('${'), 'no template interpolation in wgsl');
});

test('M7/hotfix：Light/Material 驗證、parent-aware 矩陣、OBJ 法線與 Ke、pool、screw seed、GLB percent data URI', async () => {
  // Light 驗證與線性色
  const l0 = new S.Light('spot', { color: [0.5, 0.25, 0.125], intensity: 2, castShadow: false, angle: 20 });
  assert(l0.color.x === 0.5 && l0.castShadow === false, 'Light linear [r,g,b] + castShadow');
  assertThrows(() => new S.Light('point', { castShadow: 'yes' }), /PrismRT/);
  assertThrows(() => new S.Light('point', { color: 'red' }), /PrismRT/);
  assertThrows(() => new S.Light('point', { intensity: NaN }), /PrismRT/);
  assertThrows(() => new S.Light('toString'), /PrismRT/);
  assertThrows(() => new S.Light('point', { range: Infinity }), /PrismRT/);
  assertThrows(() => new S.Light('point', { sourceRadius: -1 }), /PrismRT/);
  // Object3D.updateMatrixWorld 考慮 parent、忽略布林 force；InstancedMesh.computeBounds 走根更新
  const parent = new S.Group(); parent.position.set(2, 0, 0);
  const child = new S.Object3D(); child.position.set(1, 0, 0);
  parent.add(child);
  parent.updateMatrixWorld();
  assertClose(child.getWorldPosition(new M.Vec3()).x, 3, 1e-6, 'child world uses parent');
  child.updateMatrixWorld(true);
  assertClose(child.getWorldPosition(new M.Vec3()).x, 3, 1e-6, 'updateMatrixWorld(true) keeps parent');
  const im = new S.InstancedMesh(GEO.createPlane({ width: 1, depth: 1 }), MAT.Material.fromPreset('default'), 1);
  im.setMatrixAt(0, new M.Mat4());
  parent.add(im);
  const ib = im.computeBounds();
  assertClose(ib.getCenter().x, 2, 1e-5, 'InstancedMesh.computeBounds under parent');
  // Material 嚴格驗證
  assertThrows(() => new MAT.Material({ opacity: 1.5 }), /PrismRT/, 'opacity range');
  assertThrows(() => new MAT.Material({ roughness: null }), /PrismRT/, 'explicit null invalid');
  assertThrows(() => new MAT.Material({ uvScale: [NaN, 1] }), /PrismRT/, 'uvScale finite');
  assertThrows(() => new MAT.Material({ seed: 1.5 }), /PrismRT/, 'seed integer');
  // MTL Ke：emissive 正規化 × emissiveStrength = Ke
  const mtlKe = OBJ.parseMTL('newmtl K\nKe 2 1 0.5\nnewmtl Z\nKe 0 0 0');
  const km = mtlKe.materials.get('K'), zm = mtlKe.materials.get('Z');
  assertClose(km.emissive.x, 1, 1e-6); assertClose(km.emissive.y, 0.5, 1e-6); assertClose(km.emissive.z, 0.25, 1e-6);
  assertClose(km.emissiveStrength, 2, 1e-6, 'Ke strength = max(Ke)');
  assertClose(km.emissive.x * km.emissiveStrength, 2, 1e-6, 'Ke preserved after split');
  assert(zm.emissiveStrength === 1 && zm.emissive.x === 0 && zm.emissive.y === 0 && zm.emissive.z === 0, 'Ke 0 → black emissive');
  // OBJ 法線：混合 vn 時保留作者法線、缺 vn 逐頂點補齊
  const mixed = OBJ.parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\nf 2 4 3', { mtlText: 'newmtl M' }).root.children[0].geometry;
  for (let i = 0; i < 3; i++) assertClose(mixed.normals[i * 3 + 2], 1, 1e-5, 'authored vn kept');
  for (let i = 3; i < 6; i++) assertClose(mixed.normals[i * 3 + 2], 1, 1e-5, 'missing vn filled');
  // s off → 平面法線；預設（平滑）→ 共享頂點平均
  const twoFaces = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 -1\n';
  const flat = OBJ.parseOBJ(`${twoFaces}s off\nf 1 2 3\nf 1 2 4`).root.children[0].geometry;
  assert(flat.vertexCount === 6, `s off flat vertexCount ${flat.vertexCount}`);
  for (let i = 0; i < 3; i++) { assertClose(flat.normals[i * 3], 0, 1e-5); assertClose(flat.normals[i * 3 + 1], 0, 1e-5); assertClose(flat.normals[i * 3 + 2], 1, 1e-5, 'face1 flat normal'); }
  for (let i = 3; i < 6; i++) { assertClose(flat.normals[i * 3], 0, 1e-5); assertClose(flat.normals[i * 3 + 1], 1, 1e-5, 'face2 flat normal'); }
  const smooth = OBJ.parseOBJ(`${twoFaces}f 1 2 3\nf 1 2 4`).root.children[0].geometry;
  assert(smooth.vertexCount === 4, `smooth vertexCount ${smooth.vertexCount}`);
  assertClose(smooth.normals[1], Math.SQRT1_2, 1e-4, 'smooth averaged y');
  assertClose(smooth.normals[2], Math.SQRT1_2, 1e-4, 'smooth averaged z');
  // Builders 驗證
  assertThrows(() => ENV.createReflectingPool({ basinDepth: 0.01, waterDrop: 0.05 }), /basinDepth > waterDrop/, 'pool water below basin');
  assertThrows(() => ENV.createReflectingPool({ basinDepth: 0.02, waterDrop: 0.02 }), /PrismRT/, 'pool coplanar');
  assert(ENV.createReflectingPool({ basinDepth: 0.12, waterDrop: 0.03 }).name === 'reflecting_pool', 'valid pool');
  assertThrows(() => HS.createScrewArray({ seed: 7.9 }), /integer/, 'screw seed integer');
  // GLB data URI：非 base64 的 percent 編碼需逐位元組解碼（含非 UTF-8 位元組）
  const uriJson = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: 'data:image/png,%00%01%80%FF' }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  };
  const uriGlb = makeGLB(uriJson, [new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])]);
  let seen = null;
  const uriRes = await GLB.parseGLB(uriGlb.buffer, {
    decodeImage: async (bytes) => { seen = Array.from(bytes); return { width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }; },
    atlasMaxSize: 64,
  });
  assert(seen && seen.length === 4 && seen[0] === 0 && seen[1] === 1 && seen[2] === 0x80 && seen[3] === 0xff, `percent-decoded bytes ${JSON.stringify(seen)}`);
  assert(uriRes.root.children.length === 1, 'data URI GLB parsed');
});


// ============ 12. Builders：botany / env ============

test('builders: arch（木構亭、懸浮樓梯、窗框、穿孔牆板）', () => {
  const pav = ARCH.createPavilion({ width: 3.2, depth: 2.6, height: 2.4, overhang: 0.4, floorSegments: 2 });
  assert(pav instanceof S.Group && pav.name === 'pavilion', 'pavilion group');
  const slab = pav.getObjectByName('pavilion_slab');
  assert(slab instanceof S.Mesh, 'pavilion_slab');
  const sb = slab.geometry.computeBounds();
  assertClose(sb.max.y + slab.position.y, 0, 1e-5, 'slab top at y=0');
  assert(sb.min.y + slab.position.y < -0.1, 'slab extends below y=0');
  const cols = [];
  for (let i = 0; i < 4; i++) {
    const col = pav.getObjectByName(`pavilion_column_${i}`);
    assert(col instanceof S.Mesh, `column ${i}`);
    cols.push(col);
    const cb = col.geometry.computeBounds();
    assertClose(cb.min.y + col.position.y, 0, 1e-5, 'column base y=0');
    assertClose(cb.max.y + col.position.y, 2.4, 1e-5, 'column top = height');
    assert(pav.getSocket(`column_${i}_top`), `column_${i}_top socket`);
  }
  // 四根柱位於四角
  const xs = cols.map((c) => Math.sign(c.position.x)), zs = cols.map((c) => Math.sign(c.position.z));
  assert(xs.filter((v) => v < 0).length === 2 && xs.filter((v) => v > 0).length === 2 && zs.filter((v) => v < 0).length === 2 && zs.filter((v) => v > 0).length === 2, 'columns at 4 corners');
  const roof = pav.getObjectByName('pavilion_roof');
  assert(roof instanceof S.Mesh, 'pavilion_roof');
  const rb = roof.geometry.computeBounds();
  assertClose(rb.max.x - rb.min.x, 3.2 + 0.8, 1e-4, 'roof overhang width');
  assertClose(rb.max.z - rb.min.z, 2.6 + 0.8, 1e-4, 'roof overhang depth');
  assertClose(rb.min.y + roof.position.y, 2.4, 1e-4, 'roof bottom at height');
  for (const n of ['pavilion_beam_front', 'pavilion_beam_back', 'pavilion_beam_left', 'pavilion_beam_right']) assert(pav.getObjectByName(n) instanceof S.Mesh, n);
  const floors = pav.children.filter((c) => c.name.startsWith('pavilion_floor_'));
  assert(floors.length >= 2, `floor slats ${floors.length}`);
  for (const f of floors) {
    const fb = f.geometry.computeBounds();
    assert(fb.min.y + f.position.y >= -1e-6 && fb.max.y + f.position.y <= 0.1, 'floor slat above slab top');
  }
  const rc = pav.getSocket('roof_center');
  assert(rc && Math.abs(rc.position.y - (2.4 + 0.16)) < 1e-5, 'roof_center socket');
  assert(pav.getObjectByName('pavilion_beam_front').material === roof.material, 'beams and roof share wood material');
  assert(pav.getObjectByName('pavilion_floor_0').material === roof.material, 'floor shares wood material');
  assert(slab.material === cols[0].material, 'slab and columns share concrete material');
  checkGeometry('pavilion_slab', slab.geometry, { closed: true });
  checkGeometry('pavilion_column', cols[0].geometry, { closed: true });
  const oak = MAT.Material.fromPreset('oak');
  const steel = MAT.Material.fromPreset('steel');
  const pav2 = ARCH.createPavilion({ floorMaterial: oak, roofMaterial: oak, columnMaterial: steel, floorSegments: 0 });
  assert(pav2.getObjectByName('pavilion_roof').material === oak && pav2.getObjectByName('pavilion_beam_front').material !== null, 'custom roof material');
  assert(pav2.getObjectByName('pavilion_column_0').material === steel, 'custom column material');
  assert(pav2.children.filter((c) => c.name.startsWith('pavilion_floor_')).length === 0, 'floorSegments 0 → no floor slats');
  assertThrows(() => ARCH.createPavilion({ height: -1 }), /PrismRT/);
  assertThrows(() => ARCH.createPavilion({ columnSize: 5 }), /PrismRT/);
  assertThrows(() => ARCH.createPavilion({ floorSegments: -1 }), /PrismRT/);
  assertThrows(() => ARCH.createPavilion({ roofMaterial: 'wood' }), /PrismRT/);

  const stair = ARCH.createStaircase({ steps: 5, width: 1.0, rise: 0.16, run: 0.28, thickness: 0.08 });
  assert(stair instanceof S.Mesh && stair.name === 'staircase', 'staircase mesh');
  checkGeometry('staircase', stair.geometry);
  const stb = stair.geometry.computeBounds();
  assertClose(stb.min.x, -0.5, 1e-4, 'stair width'); assertClose(stb.max.x, 0.5, 1e-4, 'stair width');
  assertClose(stb.min.z, 0, 1e-4, 'stair first tread front z=0'); assertClose(stb.max.z, 5 * 0.28, 1e-4, 'stair depth');
  assertClose(stb.max.y, 5 * 0.16, 1e-4, 'stair top step y'); assertClose(stb.min.y, 0.16 - 0.08, 1e-4, 'stair first step bottom');
  // 第一階前緣在 z=0、第 5 階在 z≈1.4
  let zMinTop = Infinity, zMaxTop = -Infinity;
  for (let i = 0; i < stair.geometry.vertexCount; i++) {
    if (Math.abs(stair.geometry.positions[i * 3 + 1] - 0.16) < 1e-4) zMinTop = Math.min(zMinTop, stair.geometry.positions[i * 3 + 2]);
    if (Math.abs(stair.geometry.positions[i * 3 + 1] - 0.8) < 1e-4) zMaxTop = Math.max(zMaxTop, stair.geometry.positions[i * 3 + 2]);
  }
  assert(zMinTop <= 0.0085 && zMinTop >= 0, `first step top begins near z=0 (${zMinTop})`);
  assertClose(zMaxTop, 1.4 - 0.008, 0.001, 'last step top ends near z=1.4');
  const stairMat = MAT.Material.fromPreset('stone');
  assert(ARCH.createStaircase({ material: stairMat }).material === stairMat, 'staircase custom material');
  assertThrows(() => ARCH.createStaircase({ steps: 0 }), /PrismRT/);
  assertThrows(() => ARCH.createStaircase({ steps: 2.5 }), /PrismRT/);

  const win = ARCH.createWindowFrame({ width: 1.0, height: 1.2, mullions: 1 });
  assert(win instanceof S.Group && win.name === 'window_frame', 'window_frame group');
  const bars = win.getObjectByName('window_frame_bars'), glass = win.getObjectByName('window_frame_glass');
  assert(bars instanceof S.Mesh && glass instanceof S.Mesh, 'window children');
  checkGeometry('window bars', bars.geometry);
  const wb = bars.geometry.computeBounds();
  assertClose(wb.max.x - wb.min.x, 1.0, 1e-4, 'window width'); assertClose(wb.max.y - wb.min.y, 1.2, 1e-4, 'window height');
  assertClose(wb.max.z - wb.min.z, 0.08, 1e-4, 'frame depth');
  assert(glass.material.thickness > 0 && glass.material.thickness <= 0.01, 'glass thin sheet thickness');
  assert(bars.material.name.toLowerCase().includes('aluminum'), `frame material ${bars.material.name}`);
  const win0 = ARCH.createWindowFrame({ mullions: 0, withGlass: false });
  assert(win0.children.length === 1 && win0.children[0].geometry.triangleCount < bars.geometry.triangleCount, 'window mullions add geometry; withGlass false → one child');
  assertThrows(() => ARCH.createWindowFrame({ width: 0.05, frameWidth: 0.05 }), /PrismRT/);
  assertThrows(() => ARCH.createWindowFrame({ mullions: -1 }), /PrismRT/);

  const panel = ARCH.createWallPanel({ width: 2.0, height: 2.4, thickness: 0.2, holes: [{ x: -0.4, y: 0.2, radius: 0.18 }, { x: 0.4, y: 0.2, width: 0.3, height: 0.4 }] });
  assert(panel instanceof S.Mesh && panel.name === 'wall_panel', 'wall_panel mesh');
  checkGeometry('wall_panel', panel.geometry, { closed: true });
  const sf = panel.getSocket('hole_0_front'), sbk = panel.getSocket('hole_0_back');
  assert(sf && sbk, 'circular hole sockets');
  assertClose(sf.position.x, -0.4, 1e-6); assertClose(sf.position.y, 0.2, 1e-6); assertClose(sf.position.z, 0.1, 1e-6, 'front socket z');
  assertClose(sbk.position.z, -0.1, 1e-6, 'back socket z');
  assert(!panel.getSocket('hole_1_front'), 'rect hole has no socket');
  const solid = ARCH.createWallPanel({});
  assert(solid.geometry.triangleCount < panel.geometry.triangleCount, 'holes add geometry');
  assertThrows(() => ARCH.createWallPanel({ holes: 'bad' }), /PrismRT/);
  assertThrows(() => ARCH.createWallPanel({ width: -1 }), /PrismRT/);
});

test('builders: hard_surface（螺絲、陣列、金屬板、吸收玻璃器皿）', () => {
  const seg = 20;
  const sg = HS.createScrewGeometry({ headRadius: 0.012, headHeight: 0.006, segments: seg, bevel: 0.0015 });
  assert(sg instanceof GEO.Geometry, 'screw Geometry');
  assert(sg.triangleCount <= seg * 8, `screw triangles ${sg.triangleCount} > ${seg * 8}`);
  checkGeometry('screw', sg, { closed: true });
  const sgb = sg.computeBounds();
  assertClose(sgb.min.y, 0, 1e-6, 'screw base y=0');
  assertClose(sgb.max.y, 0.006, 1e-6, 'screw height exact');
  assertClose(Math.max(Math.abs(sgb.min.x), Math.abs(sgb.max.x)), 0.012, 1e-5, 'screw radius exact');
  // 頂面有中央凹槽：存在低於 headHeight 的內圈頂點
  let recessed = false;
  for (let i = 0; i < sg.vertexCount; i++) {
    const r = Math.hypot(sg.positions[i * 3], sg.positions[i * 3 + 2]);
    const y = sg.positions[i * 3 + 1];
    if (r < 0.002 && y > 0.001 && y < 0.0055) recessed = true;
  }
  assert(recessed, 'screw head has central recess');
  assertThrows(() => HS.createScrewGeometry({ headRadius: 0 }), /PrismRT/);
  assertThrows(() => HS.createScrewGeometry({ segments: 2 }), /PrismRT/);
  assertThrows(() => HS.createScrewGeometry({ bevel: 0.02 }), /PrismRT/);

  const arr = HS.createScrewArray({ rows: 4, cols: 6, spacing: 0.12, seed: 3 });
  assert(arr instanceof S.Group && arr.name === 'screw_array', 'screw_array group');
  const base = arr.getObjectByName('screw_array_base'), screws = arr.getObjectByName('screw_array_screws');
  assert(base instanceof S.Mesh && screws instanceof S.InstancedMesh && screws.count === 24, 'screw array children');
  const bb = base.geometry.computeBounds();
  assertClose(bb.max.y + base.position.y, 0, 1e-6, 'base top at y=0');
  assertClose(bb.max.x - bb.min.x, 5 * 0.12 + 2 * 0.06, 1e-4, 'base width (margin 0.06)');
  assertClose(bb.max.z - bb.min.z, 3 * 0.12 + 2 * 0.06, 1e-4, 'base depth');
  const have = new Set();
  const m = new M.Mat4();
  for (let i = 0; i < 24; i++) {
    screws.getMatrixAt(i, m);
    const x = m.elements[12], y = m.elements[13], z = m.elements[14];
    assertClose(y, 0, 1e-6, 'screw sits on base top');
    have.add(`${Math.round(x * 100)}:${Math.round(z * 100)}`);
  }
  assert(have.size === 24, 'screw grid positions unique');
  assert(have.has('-30:-18') && have.has('30:18') && have.has('-6:-6'), `grid corners/center: ${[...have].slice(0, 4)}`);
  // 相同 seed 決定性、不同 seed 不同
  const arr2 = HS.createScrewArray({ rows: 4, cols: 6, spacing: 0.12, seed: 3 });
  const arr3 = HS.createScrewArray({ rows: 4, cols: 6, spacing: 0.12, seed: 4 });
  assert(arr2.getObjectByName('screw_array_screws').instanceMatrix.every((v, i) => v === screws.instanceMatrix[i]), 'screw array deterministic');
  assert(!arr3.getObjectByName('screw_array_screws').instanceMatrix.every((v, i) => v === screws.instanceMatrix[i]), 'screw array seed changes rotation');
  const arrZero = HS.createScrewArray({ jitterRotation: 0, withBase: false });
  assert(arrZero.children.length === 1 && arrZero.getObjectByName('screw_array_screws').count === 24, 'withBase false');
  arrZero.getObjectByName('screw_array_screws').getMatrixAt(0, m);
  assertClose(m.elements[0], 1, 1e-6, 'zero jitter identity rotation');
  assertThrows(() => HS.createScrewArray({ rows: 0 }), /PrismRT/);
  assertThrows(() => HS.createScrewArray({ spacing: 0.01 }), /PrismRT/);

  const mp = HS.createMetalPanel({ width: 1.0, height: 0.7, thickness: 0.03, rows: 3, cols: 4, margin: 0.06 });
  assert(mp instanceof S.Group && mp.name === 'metal_panel', 'metal_panel group');
  const plate = mp.getObjectByName('metal_panel_plate'), ms = mp.getObjectByName('metal_panel_screws');
  assert(plate instanceof S.Mesh && ms instanceof S.InstancedMesh && ms.count === 12, 'metal panel children');
  const pb = plate.geometry.computeBounds();
  assertClose(pb.max.x - pb.min.x, 1.0, 1e-4); assertClose(pb.max.y - pb.min.y, 0.7, 1e-4); assertClose(pb.max.z, 0.015, 1e-4, 'thickness centered on Z');
  for (let i = 0; i < 12; i++) {
    ms.getMatrixAt(i, m);
    assertClose(m.elements[14], 0.015, 1e-6, 'screw base on front face (+Z)');
    // 螺絲局部 +Y 軸映射到世界 +Z
    assertClose(m.elements[4], 0, 1e-6); assertClose(m.elements[5], 0, 1e-6); assertClose(m.elements[6], 1, 1e-6, 'screw axis → +Z');
    assert(Math.abs(m.elements[12]) <= 0.5 - 0.06 + 1e-6 && Math.abs(m.elements[13]) <= 0.35 - 0.06 + 1e-6, 'screw within plate margin');
  }
  const mpNo = HS.createMetalPanel({ withScrews: false });
  assert(mpNo.children.length === 1, 'withScrews false → plate only');
  assertThrows(() => HS.createMetalPanel({ margin: 0.4 }), /PrismRT/);

  const seenTints = new Set();
  for (const type of ['tumbler', 'bottle', 'vase']) {
    const gw = HS.createGlassware({ type, height: 0.16, radius: 0.04, wall: 0.004, segments: 32 });
    assert(gw instanceof S.Mesh && gw.name === `glassware_${type}`, `glassware ${type}`);
    checkGeometry(`glassware ${type}`, gw.geometry, { closed: true });
    const gb = gw.geometry.computeBounds();
    assertClose(gb.min.y, 0, 1e-5, 'vessel base y=0');
    assertClose(gb.max.y, 0.16, 1e-5, 'vessel height');
    assertClose(Math.max(gb.max.x, gb.max.z), 0.04, 0.001, 'vessel max radius');
    // 杯口為開口：頂部存在半徑小於外緣的內壁頂點
    let innerRim = 0;
    for (let i = 0; i < gw.geometry.vertexCount; i++) {
      const y = gw.geometry.positions[i * 3 + 1];
      if (Math.abs(y - 0.16) < 1e-5) {
        const r = Math.hypot(gw.geometry.positions[i * 3], gw.geometry.positions[i * 3 + 2]);
        if (r > 1e-4 && r < 0.04 - 0.003) innerRim = Math.max(innerRim, r);
      }
    }
    assert(innerRim > 0, `${type}: hollow opening (inner wall at rim)`);
    assertClose(gw.material.thickness, 0.008, 1e-6, 'thickness = wall*2');
    assert(gw.material.attenuationDistance > 0.005 && gw.material.attenuationDistance < 0.5, `${type}: attenuationDistance`);
    assert(gw.material.transmission > 0.5, `${type}: glass transmission`);
    seenTints.add(gw.material.attenuationColor.toArray().map((v) => v.toFixed(3)).join(','));
  }
  assert(seenTints.size === 3, 'three distinct attenuation tints');
  // 綠色瓶的透射色偏綠（linear G > R）、琥珀瓶偏紅、青杯偏藍
  const bottle = HS.createGlassware({ type: 'bottle' });
  const vase = HS.createGlassware({ type: 'vase' });
  const tumbler = HS.createGlassware({ type: 'tumbler' });
  assert(bottle.material.attenuationColor.y > bottle.material.attenuationColor.x, 'bottle green tint');
  assert(vase.material.attenuationColor.x > vase.material.attenuationColor.z, 'vase amber tint');
  assert(tumbler.material.attenuationColor.z > tumbler.material.attenuationColor.x, 'tumbler cyan tint');
  const customGlass = MAT.Material.fromPreset('glass', { thickness: 0.01 });
  assert(HS.createGlassware({ material: customGlass }).material === customGlass, 'custom glassware material');
  assertThrows(() => HS.createGlassware({ type: 'bowl' }), /PrismRT/);
  assertThrows(() => HS.createGlassware({ wall: 0.03 }), /PrismRT/);
  assertThrows(() => HS.createGlassware({ height: 0 }), /PrismRT/);
});

const FR = (x) => Math.fround(x) - Math.floor(Math.fround(x));
const leafHash = (seed, k) => FR(Math.fround(Math.fround(seed) * Math.fround(k)));
function classifyLeafSeed(seed) {
  const h1 = leafHash(seed, 0.6180339887), h3 = leafHash(seed, 0.5698402910);
  if (h3 < 0.045) return 'yellow';
  if (h1 < 0.45) return 'olive';
  return 'bright';
}

test('builders: botany（8 三角葉片、5000 葉樹木、seed 色彩分類、deterministic）', () => {
  const leaf = BOT.createLeafGeometry({ length: 0.11, width: 0.055, fold: 0.22, droop: 0.18 });
  assert(leaf instanceof GEO.Geometry, 'leaf Geometry');
  assert(leaf.triangleCount === 8, `leaf triangleCount ${leaf.triangleCount}`);
  const lb = leaf.computeBounds();
  assertClose(lb.min.y, 0, 1e-6, 'leaf base y'); assertClose(lb.max.y, 0.11, 1e-5, 'leaf tip y');
  assert(lb.min.z <= -0.015, `leaf droop toward -Z (min z ${lb.min.z})`);
  assert(leaf.uvs.every((v) => v >= -1e-6 && v <= 1 + 1e-6), 'leaf uv range');
  let nzSum = 0, degenerate = 0;
  for (let i = 0; i < leaf.vertexCount; i++) {
    const nl = Math.hypot(leaf.normals[i * 3], leaf.normals[i * 3 + 1], leaf.normals[i * 3 + 2]);
    assertClose(nl, 1, 1e-3, 'leaf normal unit');
    nzSum += leaf.normals[i * 3 + 2];
  }
  assert(nzSum / leaf.vertexCount > 0.6, 'leaf normals mostly +Z');
  for (let t = 0; t < leaf.indices.length; t += 3) {
    const a = leaf.indices[t], b = leaf.indices[t + 1], c = leaf.indices[t + 2];
    const ax = leaf.positions[a * 3], ay = leaf.positions[a * 3 + 1], az = leaf.positions[a * 3 + 2];
    const e1 = [leaf.positions[b * 3] - ax, leaf.positions[b * 3 + 1] - ay, leaf.positions[b * 3 + 2] - az];
    const e2 = [leaf.positions[c * 3] - ax, leaf.positions[c * 3 + 1] - ay, leaf.positions[c * 3 + 2] - az];
    const gl = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]);
    if (gl < 1e-10) degenerate++;
  }
  assert(degenerate === 0, `leaf degenerate triangles ${degenerate}`);
  assertThrows(() => BOT.createLeafGeometry({ length: -1 }), /PrismRT/);

  const t0 = Date.now();
  const tree = BOT.createTree();
  const buildMs = Date.now() - t0;
  assert(tree instanceof S.Group && tree.name === 'tree', 'tree group');
  const { leafCount, leafMesh, barkMesh, petioleMesh } = tree.userData;
  assert(leafCount === 5000, `default leafCount ${leafCount}`);
  assert(leafMesh instanceof S.InstancedMesh && leafMesh.count === 5000, 'leafMesh count');
  assert(leafMesh.wind === true, 'leaves wind flag');
  assert(petioleMesh instanceof S.InstancedMesh && petioleMesh.count === 5000, 'petiole count');
  assert(barkMesh instanceof S.Mesh && barkMesh.geometry.triangleCount > 100, 'bark mesh');
  assert(tree.getObjectByName('tree_leaves') === leafMesh && tree.getObjectByName('tree_bark') === barkMesh && tree.getObjectByName('tree_petioles') === petioleMesh, 'named children');
  // seeds：唯一、分類比例
  const seeds = leafMesh.instanceSeeds;
  assert(seeds && seeds.length === 5000, 'instanceSeeds set');
  const set = new Set(seeds);
  assert(set.size === 5000, 'seeds unique');
  let nY = 0, nO = 0, nB = 0;
  for (const sd of seeds) { const c = classifyLeafSeed(sd); if (c === 'yellow') nY++; else if (c === 'olive') nO++; else nB++; }
  assertClose(nY / 5000, 0.04, 0.012, 'yellow leaf ratio');
  assertClose(nO / 5000, 0.45, 0.03, 'inner olive leaf ratio');
  assert(nB > 2300, `bright leaves ${nB}`);
  for (const sd of seeds) assert(sd >= 1, 'seed >= 1');
  // 葉柄錨定：每個葉柄矩陣平移 = 枝條附著點、+Y 映射到 (葉基 - 附著點)
  const lm = new M.Mat4(), pm = new M.Mat4();
  let petioleOk = 0;
  for (let i = 0; i < 5000; i += 97) {
    leafMesh.getMatrixAt(i, lm); petioleMesh.getMatrixAt(i, pm);
    const leafBase = new M.Vec3().setFromMatrixPosition ? null : null;
    const lbp = new M.Vec3(lm.elements[12], lm.elements[13], lm.elements[14]);
    const base = new M.Vec3(pm.elements[12], pm.elements[13], pm.elements[14]);
    const up = new M.Vec3(pm.elements[4], pm.elements[5], pm.elements[6]); // 第 1 欄 = 本地 +Y 的縮放後方向（葉柄幾何 y∈[-0.5,0.5]）
    const end = base.clone().addScaledVector(up, 0.5);
    if (end.distanceTo(lbp) < 1e-3) petioleOk++;
  }
  assert(petioleOk === Math.ceil(5000 / 97), `petiole ends should meet leaf bases (${petioleOk})`);
  // 決定性
  const tree2 = BOT.createTree();
  const a1 = leafMesh.instanceMatrix, a2 = tree2.userData.leafMesh.instanceMatrix;
  let same = true;
  for (let i = 0; i < a1.length; i++) if (a1[i] !== a2[i]) { same = false; break; }
  assert(same, 'tree deterministic for same seed');
  // 葉片分布高度與樹高
  const tb = leafMesh.computeBounds();
  assert(tb.min.y > 0.8 && tb.max.y <= 2.8 * 1.25 + 0.3, `leaf spread height ${tb.min.y}..${tb.max.y}`);
  assert(buildMs < 2500, `tree build too slow: ${buildMs}ms`);
  // 參數變體
  const t0leaf = BOT.createTree({ leafCount: 0 });
  assert(t0leaf.userData.leafMesh.count === 0, 'leafCount 0');
  const tSmall = BOT.createTree({ leafCount: 120, yellowLeafRatio: 0.1, innerLeafRatio: 0.2 });
  let sy = 0;
  for (const sd of tSmall.userData.leafMesh.instanceSeeds) if (classifyLeafSeed(sd) === 'yellow') sy++;
  assertClose(sy / 120, 0.1, 0.02, 'yellow ratio override');
  assertThrows(() => BOT.createTree({ leafCount: -1 }), /PrismRT/);
  assertThrows(() => BOT.createTree({ leafCount: 50000 }), /PrismRT/);
  assertThrows(() => BOT.createTree({ height: 0 }), /PrismRT/);

  const cluster = BOT.createLeafCluster({ count: 48, radius: 0.3, seed: 5 });
  assert(cluster.name === 'leaf_cluster' && cluster.userData.leafMesh.count === 48, 'leaf cluster');
  assert(cluster.userData.petioleMesh.count === 48, 'cluster petioles');
  const cb = cluster.userData.leafMesh.computeBounds();
  assert(cb.max.x - cb.min.x > 0.2 && cb.max.y - cb.min.y > 0.2, 'cluster bounds spread');
  assertThrows(() => BOT.createLeafCluster({ count: 9000 }), /PrismRT/);
});

test('builders: env（地面、反射水池、石板路、草地）', () => {
  const ground = ENV.createGround({ width: 10, depth: 8, thickness: 0.2, y: 0.5 });
  assert(ground instanceof S.Mesh && ground.name === 'ground', 'ground mesh');
  const gb = ground.geometry.computeBounds();
  ground.updateMatrixWorld();
  const gt = ground.getWorldPosition(new M.Vec3());
  assertClose(gb.max.y + gt.y, 0.5, 1e-5, 'ground top at y');
  assertClose(gb.min.x + gt.x, -5, 1e-5, 'ground width');

  const pool = ENV.createReflectingPool({ width: 3.0, depth: 2.0, rimWidth: 0.15, rimHeight: 0.1, waterDrop: 0.03, basinDepth: 0.12 });
  assert(pool instanceof S.Group && pool.name === 'reflecting_pool', 'pool group');
  const rim = pool.getObjectByName('pool_rim'), basin = pool.getObjectByName('pool_basin'), water = pool.getObjectByName('pool_water');
  assert(rim instanceof S.Mesh && basin instanceof S.Mesh && water instanceof S.Mesh, 'pool children');
  assert(water.water === true && water.material.waterSurface === true, 'water flags');
  assertClose(water.position.y, 0.1 - 0.03, 1e-6, 'water y');
  assertClose(basin.position.y, 0.1 - 0.12, 1e-6, 'basin y');
  const wb = water.geometry.computeBounds();
  assertClose(wb.max.x - wb.min.x, 3.0 - 2 * 0.15, 1e-4, 'water inner width');
  assertClose(wb.max.z - wb.min.z, 2.0 - 2 * 0.15, 1e-4, 'water inner depth');
  const rb = rim.geometry.computeBounds();
  assertClose(rb.max.y, 0.1, 1e-5, 'rim height');
  assert(water.material.waterSurface === true, 'water material instance');
  assertThrows(() => ENV.createReflectingPool({ width: 1, rimWidth: 0.6 }), /PrismRT/);
  assertThrows(() => ENV.createReflectingPool({ rimHeight: 0.02, waterDrop: 0.05 }), /PrismRT/);

  const hf = (x, z) => 0.1 * Math.sin(x * 2) + 0.02 * z;
  const path = ENV.createStonePath({ path: [[-1.5, 0], [0, 0], [1.5, 0.4]], slabWidth: 0.5, slabLength: 0.42, gap: 0.08, thickness: 0.04, heightFn: hf, seed: 3 });
  assert(path instanceof S.Group && path.name === 'stone_path', 'stone path group');
  const slabs = path.children[0];
  assert(slabs instanceof S.InstancedMesh && slabs.name === 'stone_path_slabs' && slabs.count >= 6, `slab count ${slabs && slabs.count}`);
  const mm = new M.Mat4();
  for (let i = 0; i < slabs.count; i++) {
    slabs.getMatrixAt(i, mm);
    const px = mm.elements[12], py = mm.elements[13], pz = mm.elements[14];
    assert(px >= -1.75 && px <= 1.75 && pz >= -0.4 && pz <= 0.8, 'slab within path bounds');
    assertClose(py, hf(px, pz) + 0.02, 0.012, 'slab follows heightFn');
  }
  assertThrows(() => ENV.createStonePath({ path: [[0, 0]] }), /PrismRT/);

  const grass = ENV.createGrassPatch({ bounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 }, count: 300, seed: 9 });
  assert(grass instanceof S.InstancedMesh && grass.name === 'grass_patch' && grass.count === 300 && grass.wind === true, 'grass mesh');
  assert(grass.geometry.triangleCount === 6, `grass tuft triangles ${grass.geometry.triangleCount}`);
  const gbnds = grass.computeBounds();
  assert(gbnds.min.x >= -1.2 && gbnds.max.x <= 1.2 && gbnds.max.y > 0.05 && gbnds.max.y < 0.4, 'grass bounds');
  const g0 = ENV.createGrassPatch({ count: 0 });
  assert(g0.count === 0, 'grass count 0');
  assertThrows(() => ENV.createGrassPatch({ count: -5 }), /PrismRT/);
  assertThrows(() => ENV.createGrassPatch({ bounds: { minX: 1, maxX: 0, minZ: 0, maxZ: 1 } }), /PrismRT/);
});

// ============ 13. Importers：OBJ / GLB ============

test('importers: OBJ（多邊形三角化、負索引、MTL、分組、warnings、loadOBJ）', async () => {
  const obj = [
    '# quad + negative index + v//vn + missing normals',
    'mtllib scene.mtl',
    'v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0', 'v 2 0 0', 'v 2 1 0',
    'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1',
    'vn 0 0 1',
    'o QuadA', 'usemtl Red', 'f 1/1/1 2/2/1 3/3/1 4/4/1',
    'o TriB', 'usemtl Blue', 'f -2 -5 -4',
    'o NoMat', 'f 1//1 2//1 3//1',
  ].join('\n');
  const mtl = [
    'newmtl Red', 'Kd 0.8 0.1 0.1', 'Ks 0.2 0.2 0.2', 'Ns 100', 'd 0.9', 'Ni 1.45', 'illum 2', 'map_Kd red.png',
    'newmtl Blue', 'Kd 0.1 0.2 0.8', 'Pr 0.3', 'Pm 0.25', 'Ke 1 0.5 0.25', 'weird_directive 1',
  ].join('\n');
  const res = OBJ.parseOBJ(obj, { mtlText: mtl });
  assert(res.root instanceof S.Group, 'root group');
  assert(res.root.children.length === 3, `children ${res.root.children.length}`);
  const [qa, tb, nm] = res.root.children;
  assert(qa instanceof S.Mesh && qa.name === 'QuadA' && qa.geometry.triangleCount === 2, 'QuadA triangulated');
  assert(qa.geometry.vertexCount === 4, `shared unique vertices ${qa.geometry.vertexCount}`);
  assertClose(qa.geometry.uvs[0], 0, 1e-6); assertClose(qa.geometry.uvs[1], 1, 1e-6, 'flipV default (vt 0 0 → v 1)');
  assert(tb.name === 'TriB' && tb.geometry.triangleCount === 1, 'TriB negative indices');
  // 負索引：-2 → v5=(2,0,0)，-5 → v2=(1,0,0)，-4 → v3=(1,1,0)
  assertClose(tb.geometry.positions[0], 2, 1e-6); assertClose(tb.geometry.positions[3], 1, 1e-6); assertClose(tb.geometry.positions[6], 1, 1e-6);
  assertClose(tb.geometry.positions[7], 1, 1e-6, 'negative index -4 y');
  // 法線：TriB 無 vn → 自動計算 (0,0,±1)
  for (let i = 0; i < 3; i++) assertClose(Math.abs(tb.geometry.normals[i * 3 + 2]), 1, 1e-5, 'computed normal');
  // MTL
  assert(res.materials.length === 2, `materials ${res.materials.length}`);
  const red = res.materials.find((m) => m.name === 'Red'), blue = res.materials.find((m) => m.name === 'Blue');
  assert(red && blue, 'materials parsed');
  // OBJ 語意：usemtl 狀態持續到下一次切換 → NoMat 沿用 Blue
  assert(nm.name === 'NoMat' && nm.material === blue, 'usemtl state persists across object groups');
  assertClose(red.baseColor.x, 0.8, 1e-6); assertClose(red.baseColor.z, 0.1, 1e-6);
  assertClose(red.ior, 1.45, 1e-6); assertClose(red.opacity, 0.9, 1e-6);
  assert(red.roughness < 0.5 && red.roughness > 0.2, `Ns→roughness ${red.roughness}`);
  assert(red.clearcoat > 0, 'Ks → clearcoat');
  assertClose(blue.roughness, 0.3, 1e-6, 'Pr overrides Ns'); assertClose(blue.metallic, 0.25, 1e-6, 'Pm');
  assertClose(blue.emissive.x, 1, 1e-6); assertClose(blue.emissive.y, 0.5, 1e-6); assertClose(blue.emissiveStrength, 1, 1e-6, 'Ke strength');
  assert(qa.material === red, 'Red mesh material identity');
  assert(res.warnings.some((w) => /map_Kd/.test(w)), 'map_Kd warning');
  // 多材質同物件 / 同一材質跨群組共用實例
  const res2 = OBJ.parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nusemtl M\nf 1 2 3\nusemtl M\nf 2 4 3\ng Other\nusemtl M\nf 1 2 3', { mtlText: 'newmtl M\nKd 0.5 0.5 0.5' });
  assert(res2.materials.length === 1, 'material reused');
  assert(res2.root.children.every((c) => c.material === res2.materials[0]), 'same material instance');
  // 無 MTL 的 OBJ
  const res3 = OBJ.parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3');
  assert(res3.root.children.length === 1 && res3.root.children[0].geometry.triangleCount === 1, 'OBJ without vt/vn/mtl');
  assert(res3.root.children[0].material.name === 'default' && res3.materials.length === 0, 'default material when no usemtl');
  // 錯誤
  assertThrows(() => OBJ.parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9'), /PrismRT/, 'out of range index');
  assertThrows(() => OBJ.parseOBJ('v 0 0 0\nf 1 1'), /PrismRT/, 'face with < 3 vertices');
  assertThrows(() => OBJ.parseOBJ('v 0 0 zero\nf 1 1 1'), /PrismRT/, 'non-numeric vertex');
  assertThrows(() => OBJ.parseOBJ(123), /PrismRT/);
  const mtlRes = OBJ.parseMTL('newmtl X\nKd 0.2 0.4 0.6\nunknownfoo 1');
  assert(mtlRes.materials instanceof Map && mtlRes.materials.get('X'), 'parseMTL');
  assertClose(mtlRes.materials.get('X').baseColor.y, 0.4, 1e-6, 'parseMTL Kd');
  assert(mtlRes.warnings.some((w) => /unknownfoo/.test(w)), 'unknown MTL directive warning');
  // loadOBJ（mock fetch）
  const origFetch = globalThis.fetch;
  let fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    if (String(url).endsWith('.mtl')) return { ok: true, status: 200, text: async () => 'newmtl Red\nKd 0.8 0.1 0.1' };
    return { ok: true, status: 200, text: async () => obj };
  };
  try {
    const g = await OBJ.loadOBJ('http://example.test/models/thing.obj');
    assert(g instanceof S.Group && g.children.length === 3, 'loadOBJ children');
    assert(fetched.some((u) => u === 'http://example.test/models/scene.mtl'), `mtllib resolved: ${fetched}`);
    assert(Array.isArray(g.userData.warnings) && Array.isArray(g.userData.materials), 'userData');
    assert(g.children[0].material.name === 'Red', 'material from fetched MTL');
    // MTL 取得失敗 → warning，不崩潰
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('.mtl')) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, status: 200, text: async () => 'v 0 0 0\nv 1 0 0\nv 0 1 0\nmtllib missing.mtl\nf 1 2 3' };
    };
    const g2 = await OBJ.loadOBJ('http://example.test/m.obj');
    assert(g2.children.length === 1 && g2.userData.warnings.length >= 1, 'missing MTL warning');
    globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => '' });
    let threwFetch = false;
    try { await OBJ.loadOBJ('http://example.test/bad.obj'); } catch (e) { threwFetch = /PrismRT/.test(e.message); }
    assert(threwFetch, 'HTTP error throws PrismRT');
  } finally {
    globalThis.fetch = origFetch;
  }
});

function makeGLB(json, binParts) {
  let total = 0;
  const offs = [];
  for (const part of binParts) { offs.push(total); total += part.byteLength; total = (total + 3) & ~3; }
  const bin = new Uint8Array(total);
  for (let i = 0; i < binParts.length; i++) bin.set(new Uint8Array(binParts[i].buffer, binParts[i].byteOffset, binParts[i].byteLength), offs[i]);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jpad = (4 - (jsonBytes.length % 4)) % 4;
  const jlen = jsonBytes.length + jpad;
  const totalLen = 12 + 8 + jlen + 8 + total;
  const buf = new ArrayBuffer(totalLen);
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jlen, true); dv.setUint32(16, 0x4E4F534A, true);
  u8.set(jsonBytes, 20); for (let i = 0; i < jpad; i++) u8[20 + jsonBytes.length + i] = 0x20;
  dv.setUint32(20 + jlen, total, true); dv.setUint32(24 + jlen, 0x004E4942, true);
  u8.set(bin, 28 + jlen);
  return { buffer: buf, offs };
}

test('importers: GLB（幾何、TRS、貼圖圖集、ORM 合成、emissive、warnings、loadGLB）', async () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
  const idx = new Uint16Array([0, 1, 2, 2, 1, 3]);
  const imgAlbedo = new Uint8Array([1]);   // marker byte
  const imgOccl = new Uint8Array([2]);
  const imgMR = new Uint8Array([3]);
  const parts = [pos, uv, idx, imgAlbedo, imgOccl, imgMR];
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: [
      { name: 'Quad', mesh: 0, translation: [1, 2, 3], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] },
      { name: 'Child', mesh: 1, translation: [0, 1, 0] },
      { name: 'DracoNode', mesh: 2 },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] },
      { primitives: [{ attributes: { POSITION: 0 }, indices: 2, material: 1, mode: 4 }] },
      { primitives: [{ attributes: { POSITION: 0 }, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } } }] },
    ],
    materials: [
      {
        name: 'PBR', doubleSided: true,
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.2, roughnessFactor: 0.6, metallicRoughnessTexture: { index: 1 } },
        occlusionTexture: { index: 2 }, normalTexture: { index: 4, scale: 0.7 },
      },
      {
        name: 'Glow', alphaMode: 'MASK', alphaCutoff: 0.5,
        emissiveFactor: [1, 0.5, 0.25], extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4.0 } },
      },
    ],
    textures: [{ source: 0, sampler: 0 }, { source: 2 }, { source: 1 }, { source: 3 }, { source: 3, sampler: 1 }],
    samplers: [{ wrapS: 10497, wrapT: 10497 }, { wrapS: 33071, wrapT: 33071 }],
    images: [
      { bufferView: 3, mimeType: 'image/png' }, { bufferView: 4, mimeType: 'image/png' },
      { bufferView: 5, mimeType: 'image/jpeg' }, { bufferView: 3, mimeType: 'image/png' },
    ],
    extensionsUsed: ['KHR_materials_emissive_strength', 'KHR_draco_mesh_compression'],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: 0, byteLength: 0 })).map((v, i) => ({ buffer: 0, byteOffset: 0, byteLength: 0 })),
    buffers: [{ byteLength: 0 }],
  };
  // 依實際對齊位移填入 bufferViews / buffers（先建 GLB 取得 offsets）
  const dummy = makeGLB({}, parts);
  void dummy;
  // makeGLB 內部 offsets 需要先算：直接重算
  let off = 0; const offs = [];
  for (const part of parts) { offs.push(off); off += part.byteLength; off = (off + 3) & ~3; }
  json.bufferViews = parts.map((part, i) => ({ buffer: 0, byteOffset: offs[i], byteLength: part.byteLength }));
  json.buffers = [{ byteLength: off }];
  const glb = makeGLB(json, parts);
  // decodeImage：依 marker byte 回傳不同 2×2 像素
  const palette = {
    1: new Uint8Array([255, 10, 10, 255, 10, 255, 10, 255, 10, 10, 255, 255, 255, 255, 255, 255]), // baseColor
    2: new Uint8Array([40, 0, 0, 255, 80, 0, 0, 255, 120, 0, 0, 255, 200, 0, 0, 255]),                 // occlusion (R=AO)
    3: new Uint8Array([0, 60, 90, 255, 0, 180, 90, 255, 0, 60, 200, 255, 0, 220, 40, 255]),             // MR (G=rough, B=metal)
  };
  const decodeImage = async (bytes) => ({ width: 2, height: 2, data: new Uint8Array(palette[bytes[0]]) });
  const res = await GLB.parseGLB(glb.buffer, { decodeImage, atlasMaxSize: 256 });
  const { root, atlases, materials, warnings } = res;
  assert(root instanceof S.Group, 'GLB root');
  const quad = root.getObjectByName('Quad');
  assert(quad instanceof S.Mesh && quad.geometry.triangleCount === 2 && quad.geometry.vertexCount === 4, 'Quad mesh');
  root.updateMatrixWorld();
  const qw = quad.getWorldPosition(new M.Vec3());
  assert(qw.equals(new M.Vec3(1, 2, 3), 1e-5), 'node translation applied');
  // rotation 90° around Y + scale 2：本地 (1,0,0) → 世界位移 (0,0,-2)
  const p1 = new M.Vec3(1, 0, 0).applyMat4(quad.matrixWorld).sub(qw);
  assert(p1.equals(new M.Vec3(0, 0, -2), 1e-4), `node rotation+scale: ${p1.x},${p1.y},${p1.z}`);
  const child = root.getObjectByName('Child');
  assert(child instanceof S.Mesh && child.geometry.triangleCount === 2, 'Child mesh');
  // 無法解析法線？glTF primitive 無 NORMAL → 自動計算
  for (let i = 0; i < 3; i++) assertClose(Math.abs(child.geometry.normals[i * 3 + 2]), 1, 1e-5, 'computed normal');
  assert(!root.getObjectByName('DracoNode') || root.getObjectByName('DracoNode').children.length === 0, 'Draco primitive skipped');
  assert(warnings.some((w) => /Draco|draco|KHR_draco_mesh_compression/.test(w)), `Draco warning (${warnings.join(' | ')})`);
  assert(warnings.some((w) => /MASK/.test(w)), 'MASK warning');
  // materials
  assert(materials.length === 2, `materials ${materials.length}`);
  const pbr = materials.find((m) => m.name === 'PBR'), glow = materials.find((m) => m.name === 'Glow');
  assert(pbr && glow, 'materials present');
  assert(pbr.doubleSided === true && Math.abs(pbr.metallic - 0.2) < 1e-6 && Math.abs(pbr.roughness - 0.6) < 1e-6, 'PBR factors');
  assertClose(pbr.normalScale, 0.7, 1e-6, 'normal scale');
  assert(pbr.maps.albedo && pbr.maps.albedo.tile === true, 'albedo map tile repeat');
  assert(pbr.maps.normal && pbr.maps.normal.tile === false, 'normal map tile=false (CLAMP_TO_EDGE sampler)');
  assert(pbr.maps.orm && pbr.maps.orm.tile === true, 'orm map tile=true (default sampler repeat)');
  assert(glow.maps.albedo === null && glow.maps.emissive === null, 'Glow has no maps');
  assertClose(glow.emissive.x, 1, 1e-6); assertClose(glow.emissive.y, 0.5, 1e-6); assertClose(glow.emissive.z, 0.25, 1e-6);
  assertClose(glow.emissiveStrength, 4.0, 1e-6, 'emissive strength extension');
  // atlas 像素檢查：ORM 由 occlusion(R) + metallicRoughness(G,B) 合成
  assert(atlases && atlases.albedo && atlases.orm && atlases.normal, 'three atlases');
  const ap = atlases.albedo.pixels;
  const ar = pbr.maps.albedo.rect;
  const ax = Math.round(ar[0] * ap.width), ay = Math.round(ar[1] * ap.height);
  assert(ap.data[(ay * ap.width + ax) * 4] === 255 && ap.data[(ay * ap.width + ax) * 4 + 1] === 10, 'albedo pixel copy (top-left of tile)');
  const op = atlases.orm.pixels;
  const or = pbr.maps.orm.rect;
  const ox = Math.round(or[0] * op.width), oy = Math.round(or[1] * op.height);
  const px = (dx, dy) => { const i = ((oy + dy) * op.width + (ox + dx)) * 4; return [op.data[i], op.data[i + 1], op.data[i + 2], op.data[i + 3]]; };
  const p00 = px(0, 0);
  assert(p00[0] === 40 && p00[1] === 60 && p00[2] === 90 && p00[3] === 255, `ORM pixel(0,0) = ${p00}`);
  const p11 = px(1, 1);
  assert(p11[0] === 200 && p11[1] === 220 && p11[2] === 40, `ORM pixel(1,1) = ${p11}`);
  const p01 = px(0, 1);
  assert(p01[0] === 120 && p01[1] === 60 && p01[2] === 200, `ORM pixel(0,1) = ${p01}`);
  // 無解碼器（Node 預設）→ warning + 不崩潰
  const resNo = await GLB.parseGLB(glb.buffer);
  assert(resNo.atlases === null && resNo.warnings.some((w) => /decoder|decode/i.test(w)), 'no decoder warning');
  assert(resNo.root.getObjectByName('Quad') instanceof S.Mesh, 'geometry still parsed without decoder');
  // 無效 GLB
  const bad = new ArrayBuffer(20); new DataView(bad).setUint32(0, 0x12345678, true);
  let threw = false; try { await GLB.parseGLB(bad); } catch (e) { threw = /PrismRT/.test(e.message); }
  assert(threw, 'invalid GLB magic throws');
  // loadGLB（mock fetch）
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => glb.buffer.slice(0) });
  try {
    const g = await GLB.loadGLB('http://example.test/model.glb', { decodeImage });
    assert(g instanceof S.Group && g.userData.prismAtlases && g.userData.prismAtlases.albedo, 'loadGLB userData');
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============ 14. 打包產物可 import ============

test('build: dist/prismrt.js 產出可 import 且匯出完整', async () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, stdio: 'pipe' });
  const bundlePath = join(ROOT, 'dist/prismrt.js');
  assert(existsSync(bundlePath), 'dist/prismrt.js exists');
  const srcIndex = await import('../src/index.js');
  const bundle = await import(`${pathToFileURL(bundlePath).href}?t=${Date.now()}`);
  const srcKeys = Object.keys(srcIndex).sort();
  const bundleKeys = Object.keys(bundle).sort();
  for (const k of srcKeys) assert(k in bundle, `bundle missing export ${k}`);
  for (const k of bundleKeys) assert(k in srcIndex, `bundle has extra export ${k}`);
  assert(typeof bundle.PrismRT === 'function' && bundle.PrismRT.registerMaterialPreset === bundle.registerMaterialPreset, 'PrismRT static registries');
  assert(globalThis.__PRISM_INLINE_SHADERS__ && globalThis.__PRISM_INLINE_SHADERS__['common.wgsl'].includes('struct CameraUBO'), 'inline shaders injected');
  const geo = bundle.createBeveledBox({ width: 0.2, height: 0.2, depth: 0.2, radius: 0.02 });
  assert(geo.triangleCount > 12, 'bundle geometry works');
  const m = bundle.Material.fromPreset('jade');
  assert(m.subsurface > 0.5 && m.baseColor.x >= 0, 'bundle material works');
  const { loadShader } = await import('../src/renderer/shader_loader.js');
  const code = await loadShader('pathtrace');
  assert(code.includes('fn traceClosest('), 'bundle inline shader assembly works');
});

// ============ 15. 單檔打包（standalone HTML）與零 UI 契約 ============

function listFilesRecursive(dir, filter) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, filter));
    else if (filter(full)) out.push(full);
  }
  return out;
}

/** 依 HTML 解析語意切出 <script> 區塊（內容中第一個 </script 即結束） */
function splitHtmlScripts(html) {
  const blocks = [];
  const remainder = [];
  const openRe = /<script(?=[\s/>])/gi;
  const closeRe = /<\/script(?=[\s/>])/gi;
  let cursor = 0;
  while (cursor < html.length) {
    openRe.lastIndex = cursor;
    const open = openRe.exec(html);
    if (!open) break;
    remainder.push(html.slice(cursor, open.index));
    const openEnd = html.indexOf('>', open.index);
    assert(openEnd !== -1, 'script 起始標籤未閉合');
    const attrs = html.slice(open.index + 7, openEnd);
    closeRe.lastIndex = openEnd + 1;
    const close = closeRe.exec(html);
    assert(close, 'script 缺少對應的 </script>（可能有未跳脫的 </script）');
    const closeEnd = html.indexOf('>', close.index);
    assert(closeEnd !== -1, 'script 結束標籤未閉合');
    blocks.push({ attrs, code: html.slice(openEnd + 1, close.index) });
    cursor = closeEnd + 1;
  }
  remainder.push(html.slice(cursor));
  return { blocks, remainder: remainder.join('') };
}

/** 掃描單檔 HTML：零外部依賴、零 fetch、零 ES 模組語法、<script> 成對且每塊語法正確 */
function assertStandaloneHtml(label, html) {
  assert(!/<script\b[^>]*\bsrc\s*=/i.test(html), `${label}: 含外部 <script src=>`);
  assert(!/<link\b[^>]*\bhref\s*=/i.test(html), `${label}: 含外部 <link href=>`);
  assert(!/\bfetch\s*\(/.test(html), `${label}: 含 fetch( 呼叫`);
  assert(!/^[ \t]*import\s+[^;]*\bfrom\s*["'][^"']+["']/m.test(html), `${label}: 含 ES import ... from`);
  assert(!/^[ \t]*export\s+(?:default|const|let|var|function|class|async|\{|\*)/m.test(html), `${label}: 含 ES export`);
  assert(!/import\.meta\b/.test(html), `${label}: 含 import.meta`);
  assert(!/\btype\s*=\s*["']?module\b/i.test(html), `${label}: 含 type="module"`);
  assert(html.includes('__PrismRT_Bundle'), `${label}: 缺少 __PrismRT_Bundle`);
  const { blocks, remainder } = splitHtmlScripts(html);
  assert(!/<\/script/i.test(remainder), `${label}: script 區塊外有孤立 </script`);
  assert(!/<script/i.test(remainder), `${label}: script 區塊外有孤立 <script`);
  const closingCount = (html.match(/<\/script\s*>/gi) || []).length;
  assert(closingCount === blocks.length, `${label}: </script> 數量 ${closingCount} 與 script 區塊數 ${blocks.length} 不符（未跳脫的 </script>？）`);
  let compiled = 0;
  blocks.forEach((b, i) => {
    assert(!/\bsrc\s*=/i.test(b.attrs), `${label}: script #${i + 1} 含 src 屬性`);
    assert(!/\btype\s*=\s*["']?module\b/i.test(b.attrs), `${label}: script #${i + 1} 仍是 module`);
    if (b.code.trim() === '') return;
    try {
      new vm.Script(b.code, { filename: `${label}#script${i + 1}` });
    } catch (err) {
      throw new Error(`${label}: script #${i + 1} 語法錯誤：${err.message}`);
    }
    compiled++;
  });
  assert(compiled >= 2, `${label}: 應有引擎與場景兩個可編譯 script（實際 ${compiled}）`);
  return compiled;
}

test('zero-ui: src/ 無 DOM 污染、shader_loader 僅開發模式 fetch', () => {
  const srcFiles = listFilesRecursive(join(ROOT, 'src'), (f) => f.endsWith('.js'));
  assert(srcFiles.length >= 18, `src .js 檔案數 ${srcFiles.length}`);
  const rules = [
    { re: /\bdocument\b/, allow: () => false, what: 'document' },
    { re: /\binnerHTML\b/, allow: () => false, what: 'innerHTML' },
    { re: /\bcreateElement\b/, allow: () => false, what: 'createElement' },
    { re: /\balert\s*\(/, allow: () => false, what: 'alert(' },
    { re: /\bwindow\s*[.[]/, allow: (rel) => rel === 'src/core/controls.js', what: 'window' },
    { re: /\bnavigator\b/, allow: (rel) => rel === 'src/renderer/renderer.js', what: 'navigator' },
    { re: /\bcreateImageBitmap\b/, allow: (rel) => rel === 'src/importers/glb_loader.js', what: 'createImageBitmap' },
    { re: /\bnew\s+OffscreenCanvas\b/, allow: (rel) => rel === 'src/importers/glb_loader.js', what: 'new OffscreenCanvas' },
  ];
  for (const file of srcFiles) {
    const rel = relative(ROOT, file).split('\\').join('/');
    const code = readFileSync(file, 'utf8').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const rule of rules) {
      if (!rule.allow(rel) && rule.re.test(code)) throw new Error(`${rel}: 禁止使用 ${rule.what}（違反零 UI 邊界）`);
    }
  }
  // shader_loader：內聯表優先；import.meta 只允許出現在 <prism-dev-fetch> 標記區塊內
  const sl = readFileSync(join(ROOT, 'src/renderer/shader_loader.js'), 'utf8');
  const blockMatch = sl.match(/\/\/ <prism-dev-fetch>[\s\S]*?\/\/ <\/prism-dev-fetch>/);
  assert(blockMatch, 'shader_loader.js 缺少 <prism-dev-fetch> 標記');
  const outside = sl.replace(blockMatch[0], '');
  assert(!/import\.meta\b/.test(outside), 'shader_loader.js 的 import.meta 只能出現在 dev-fetch 區塊');
  assert(!/\bfetch\s*\(/.test(outside), 'shader_loader.js 的 fetch( 只能出現在 dev-fetch 區塊');
  assert(outside.includes('__PRISM_INLINE_SHADERS__') && outside.includes('INLINED_SHADERS'), 'shader_loader.js 必須優先讀取內聯 INLINED_SHADERS 表');
  assert(/const inline =[\s\S]{0,320}return inline\[name\]/.test(outside), 'shader_loader.js 先檢查內聯表才走 fetch');
});

test('standalone: dist 單檔 HTML 零外部依賴且語法正確', () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/bundle.mjs')], { cwd: ROOT, stdio: 'pipe' });

  // dist/prismrt.js：INLINED_SHADERS 以 JSON.stringify 逐項跳脫（非範本字串硬塞）
  const libPath = join(ROOT, 'dist/prismrt.js');
  assert(existsSync(libPath), 'dist/prismrt.js exists');
  const lib = readFileSync(libPath, 'utf8');
  assert(/const INLINED_SHADERS = \{\n  "[a-z_]+\.wgsl": "/.test(lib), 'dist/prismrt.js 缺少 INLINED_SHADERS JSON 對照表');
  assert(/  "common\.wgsl": "/.test(lib) && /  "pathtrace\.wgsl": "/.test(lib), 'INLINED_SHADERS 需含全部 WGSL 鍵');
  assert(lib.includes("'common.wgsl': ") === false, 'INLINED_SHADERS 應使用 JSON 雙引號 key');
  assert(/\/\/ <prism-dev-fetch>[\s\S]*?\/\/ <\/prism-dev-fetch>/.test(lib), 'dist/prismrt.js 需保留僅開發模式使用的 dev-fetch 區塊');
  assert(!/^[ \t]*import\s/m.test(lib), 'dist/prismrt.js 不應含 import 語句');
  assert(!lib.includes('__prismNetFetch'), 'dist/prismrt.js（ESM）不應改寫成 __prismNetFetch');
  assert(lib.includes('globalThis.__PRISM_INLINE_SHADERS__ = INLINED_SHADERS;'), 'dist/prismrt.js 注入內聯表');

  // 空白範本
  const templatePath = join(ROOT, 'dist/prismrt-standalone-template.html');
  assert(existsSync(templatePath), 'dist/prismrt-standalone-template.html exists');
  const template = readFileSync(templatePath, 'utf8');
  const templateScripts = assertStandaloneHtml('prismrt-standalone-template.html', template);
  assert(templateScripts >= 2, 'template script 數');
  assert(template.includes('// === 在這裡撰寫你的 3D 場景 ==='), 'template 缺少場景撰寫標記');
  assert(template.includes('__prismShowFatal') && template.includes('navigator.gpu'), 'template 缺少 WebGPU 錯誤外殼');
  assert(template.includes('Chrome / Edge / Firefox / Safari') && template.includes('http://127.0.0.1:8765/'), 'template 錯誤提示需含瀏覽器與 localhost 建議');
  assert(template.includes('INLINED_SHADERS'), 'template 需內聯完整引擎（INLINED_SHADERS）');
  assert(template.includes('__PRISM_INLINE_SHADERS__'), 'template 引擎 IIFE 應注入 __PRISM_INLINE_SHADERS__');

  // examples 全部範例 → dist/*.standalone.html
  const exampleFiles = readdirSync(join(ROOT, 'examples')).filter((f) => f.toLowerCase().endsWith('.html')).sort();
  assert(exampleFiles.length >= 3, `examples 數量 ${exampleFiles.length}`);
  for (const file of exampleFiles) {
    const base = file.replace(/\.html?$/i, '');
    const outPath = join(ROOT, 'dist', `${base}.standalone.html`);
    assert(existsSync(outPath), `dist/${base}.standalone.html exists`);
    const html = readFileSync(outPath, 'utf8');
    assertStandaloneHtml(`${base}.standalone.html`, html);
    assert(/const \{ [^}]+ \} = globalThis\.__PrismRT_Bundle;/.test(html), `${base}: 未從 __PrismRT_Bundle 解構公有匯出`);
    assert(html.includes('__prismNetFetch'), `${base}: 缺少單檔網路請求防護`);
    assert(statSync(outPath).size > 400 * 1024, `${base}.standalone.html 大小異常`);
  }
});

test('standalone: --html 通用打包、</script> 跳脫與大聲失敗', () => {
  // 跳脫函式單元測試
  const escaped = escapeForScriptTag('a</script>b</SCRIPT>c</Script >d</scriptx>');
  assert(escaped === 'a<\\/script>b<\\/SCRIPT>c<\\/Script >d<\\/scriptx>', `escapeForScriptTag 輸出：${escaped}`);
  assert(!/<\/script/i.test(escaped), '跳脫後不得再出現 </script');

  const tmp = mkdtempSync(join(tmpdir(), 'prismrt-bundle-'));
  const relToRoot = (p) => relative(tmp, join(ROOT, p)).split('\\').join('/');
  const srcSpec = relToRoot('src/index.js');
  const distSpec = relToRoot('dist/prismrt.js');
  const runBundle = (...args) => {
    try {
      execFileSync(process.execPath, [join(ROOT, 'scripts/bundle.mjs'), ...args], { cwd: ROOT, stdio: 'pipe' });
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String((err.stderr || '') + (err.stdout || '')) };
    }
  };
  try {
    writeFileSync(join(tmp, 'theme.css'), '.probe { color: #f60; }\n', 'utf8');
    const page = `<!doctype html>
<html><head><meta charset="utf-8"><link rel="stylesheet" href="theme.css"><title>probe</title></head>
<body><canvas id="c"></canvas>
<script>const classicMarker = 1 + 1;</script>
<script type="module">
import { PrismRT, Scene, Vec3 as V3, createBeveledBox as Box } from '${srcSpec}';
const tricky = '<\\/script><SCRIPT>alert(1)<\\/SCRIPT>';
window.__probe = { PrismRT, Scene, V3, Box, tricky };
</script>
</body></html>`;
    writeFileSync(join(tmp, 'in.html'), page, 'utf8');
    const outPath = join(tmp, 'out.html');
    let r = runBundle('--html', join(tmp, 'in.html'), '--out', outPath);
    assert(r.ok, `--html 打包失敗：${r.message}`);
    const html = readFileSync(outPath, 'utf8');
    assertStandaloneHtml('custom out.html', html);
    assert(html.includes('.probe { color: #f60; }') && !/<link\b/i.test(html), '本地 CSS 應內聯為 <style>');
    assert(html.includes('const classicMarker = 1 + 1;'), '一般 classic script 應原樣保留');
    assert(html.includes('const { PrismRT, Scene, Vec3: V3, createBeveledBox: Box } = globalThis.__PrismRT_Bundle;'), '具名匯入（含 as 別名）應正確解構');
    assert(html.includes('<\\/script><SCRIPT>alert(1)<\\/SCRIPT>'), '字串中的 </script> 應保持跳脫');
    assert((html.match(/<script>/g) || []).length >= 2, '應注入引擎與場景兩個 script');

    // dist/prismrt.js 匯入路徑
    writeFileSync(join(tmp, 'in_dist.html'), `<!doctype html><html><body>
<script type="module">
import { PrismRT, Vec3 } from '${distSpec}';
window.__ok = [typeof PrismRT, typeof Vec3];
</script></body></html>`, 'utf8');
    const outDist = join(tmp, 'out_dist.html');
    r = runBundle('--html', join(tmp, 'in_dist.html'), '--out', outDist);
    assert(r.ok, `dist/prismrt.js 匯入打包失敗：${r.message}`);
    const htmlDist = readFileSync(outDist, 'utf8');
    assertStandaloneHtml('custom out_dist.html', htmlDist);
    assert(htmlDist.includes('const { PrismRT, Vec3 } = globalThis.__PrismRT_Bundle;'), 'dist 匯入應正確解構');

    // 失敗要大聲
    const badCases = [
      { name: 'ext_script.html', content: '<!doctype html><script src="x.js"></script><script type="module">import { PrismRT } from \'' + srcSpec + '\';</script>', pattern: /外部 <script src/ },
      { name: 'ext_css.html', content: '<!doctype html><link rel="stylesheet" href="https://example.test/a.css"><script type="module">import { PrismRT } from \'' + srcSpec + '\';</script>', pattern: /外部樣式表/ },
      { name: 'fetch_use.html', content: '<!doctype html><script type="module">import { PrismRT } from \'' + srcSpec + '\'; const r = fetch("./x");</script>', pattern: /fetch\( 呼叫/ },
      { name: 'unknown_export.html', content: '<!doctype html><script type="module">import { NoSuchExport } from \'' + srcSpec + '\';</script>', pattern: /不存在的 PrismRT 匯出/ },
      { name: 'local_import.html', content: '<!doctype html><script type="module">import { x } from "./helper.js";</script>', pattern: /非 PrismRT 模組/ },
      { name: 'no_prism.html', content: '<!doctype html><script>console.log(1);</script>', pattern: /找不到匯入 PrismRT/ },
      { name: 'import_meta.html', content: '<!doctype html><script type="module">import { PrismRT } from \'' + srcSpec + '\'; console.log(import.meta.url);</script>', pattern: /import\.meta/ },
    ];
    for (const c of badCases) {
      const p = join(tmp, c.name);
      writeFileSync(p, c.content, 'utf8');
      const res = runBundle('--html', p, '--out', join(tmp, c.name + '.out.html'));
      assert(!res.ok, `${c.name}: 預期打包失敗但成功`);
      assert(c.pattern.test(res.message), `${c.name}: 錯誤訊息不符 ${c.pattern}：${res.message.slice(0, 200)}`);
    }
    const missingOut = runBundle('--html', join(tmp, 'in.html'));
    assert(!missingOut.ok && /--html 與 --out/.test(missingOut.message), '--html 缺 --out 應丟錯');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============ 主執行器 ============

let current = '';
for (const t of tests) {
  current = t.name;
  try {
    await t.fn();
    passed++;
    console.log(`  PASS  ${t.name}`);
  } catch (err) {
    failures.push({ name: t.name, error: err });
    console.log(`  FAIL  ${t.name}\n        ${err.message}`);
  }
}
console.log(`\nPrismRT verify_core: ${passed}/${tests.length} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.error(`\n[FAIL] ${f.name}\n${f.error.stack}`);
  process.exit(1);
}
