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
import { BVH, TLAS, GPU_BVH_MAX_DEPTH } from '../src/core/bvh.js';
import { generateNoiseVolume } from '../src/core/procedural_noise.js';
import { OrbitControls } from '../src/core/controls.js';
import * as ARCH from '../src/builders/arch_builder.js';
import * as HS from '../src/builders/hard_surface_builder.js';
import * as BOT from '../src/builders/botany_builder.js';
import * as ENV from '../src/builders/env_builder.js';
import * as EAST from '../src/builders/east_asian_builder.js';
import * as CITY from '../src/builders/city_builder.js';
import * as LAND from '../src/builders/landscape_builder.js';
import * as OBJ from '../src/importers/obj_loader.js';
import * as GLB from '../src/importers/glb_loader.js';
import * as HDR from '../src/importers/hdr_loader.js';
import * as ANIM from '../src/core/animation.js';
import * as SKIN from '../src/core/skinning.js';
import * as RAY from '../src/core/raycaster.js';
import * as FRUS from '../src/core/frustum.js';
import * as EXPORT from '../src/exporters/glb_exporter.js';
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
  // P0-A4：maxDepth 與實際樹深一致，且不超過 GPU 走訪堆疊上限
  {
    let manualDepth = 0;
    const ds = [0, 0];
    while (ds.length) {
      const dp = ds.pop(), n = ds.pop();
      if (dp > manualDepth) manualDepth = dp;
      if (u[n * 8 + 7] === 0) { const lf = u[n * 8 + 3]; ds.push(lf, dp + 1, lf + 1, dp + 1); }
    }
    assert(bvh.maxDepth === manualDepth, `BVH maxDepth ${bvh.maxDepth} !== ${manualDepth}`);
    assert(bvh.maxDepth <= GPU_BVH_MAX_DEPTH, `BVH depth ${bvh.maxDepth} exceeds GPU stack limit ${GPU_BVH_MAX_DEPTH}`);
  }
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
  // P0-A4：TLAS maxDepth 與樹深一致且在 GPU 走訪堆疊上限內
  {
    let md = 0;
    const ds = [0, 0];
    while (ds.length) {
      const dp = ds.pop(), n = ds.pop();
      if (dp > md) md = dp;
      if (u[n * 8 + 7] === 0) { const lf = u[n * 8 + 3]; ds.push(lf, dp + 1, lf + 1, dp + 1); }
    }
    assert(tlas.maxDepth === md, `TLAS maxDepth ${tlas.maxDepth} !== ${md}`);
    assert(tlas.maxDepth <= GPU_BVH_MAX_DEPTH, 'TLAS depth within GPU stack');
  }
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
  const small = new TextureAtlas({ maxSize: 64, padding: 2, autoDownsample: false });
  assertThrows(() => small.add('big', makeTile(80, 10, 1)), /overflow/);
  // M19：預設 autoDownsample 會把超限貼圖逐級 2x2 box 降採樣至可放入圖集
  const auto = new TextureAtlas({ maxSize: 128, padding: 2 });
  auto.add('big8k', makeTile(256, 128, 7));
  auto.build();
  const autoRect = auto.getRect('big8k');
  assert(autoRect.w === 64 && autoRect.h === 32, `autoDownsample dims ${autoRect.w}x${autoRect.h}`);
  assert(auto.tileCount === 1, 'autoDownsample tile count');
  assertThrows(() => new TextureAtlas({ maxSize: 64, autoDownsample: 'yes' }), /autoDownsample/);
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
  assert(t0leaf.userData.leafMesh === null && t0leaf.userData.petioleMesh === null
    && t0leaf.getObjectByName('tree_bark') != null, 'leafCount 0 bare branch mode');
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
  // M9：map_Kd 已支援 → 不發 warning，改為 albedo textureRequest（見 M9 OBJ 貼圖測試）
  assert(!res.warnings.some((w) => /map_Kd/.test(w)), `map_Kd supported (no warning), got: ${res.warnings.join(' | ')}`);
  assert(res.textureRequests.length === 1 && res.textureRequests[0].kind === 'albedo' && res.textureRequests[0].path === 'red.png' && res.textureRequests[0].material === red, 'map_Kd yields albedo textureRequest');
  assert(res.root.userData.textureRequests === res.textureRequests, 'userData.textureRequests');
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
    { re: /\bcreateImageBitmap\b/, allow: (rel) => rel === 'src/importers/glb_loader.js' || rel === 'src/importers/obj_loader.js' || rel === 'src/importers/image_loader.js', what: 'createImageBitmap' },
    { re: /\bnew\s+OffscreenCanvas\b/, allow: (rel) => rel === 'src/importers/glb_loader.js' || rel === 'src/importers/obj_loader.js' || rel === 'src/importers/image_loader.js', what: 'new OffscreenCanvas' },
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

// ============ 16. M9：動畫、蒙皮、glTF 擴充、OBJ 貼圖、GLB 匯出 ============

/** 合成 KTX2 容器：12-byte identifier + 80-byte header + level 索引 + level 0 資料（預設為未壓縮 RGBA8） */
function makeKTX2({ width, height, vkFormat = 37, pixels = null, supercompression = 0, levelCount = 1 }) {
  const levelEntries = Math.max(1, levelCount === 0 ? 1 : levelCount);
  const levelOffset = 80 + 24 * levelEntries;
  const data = pixels ?? new Uint8Array(width * height * 4);
  const buf = new Uint8Array(levelOffset + data.length);
  const dv = new DataView(buf.buffer);
  buf.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  dv.setUint32(12, vkFormat, true);      // vkFormat
  dv.setUint32(16, 1, true);             // typeSize
  dv.setUint32(20, width, true);         // pixelWidth
  dv.setUint32(24, height, true);        // pixelHeight
  dv.setUint32(40, levelCount, true);    // levelCount
  dv.setUint32(44, supercompression, true);
  dv.setUint32(80, levelOffset, true);   // level 0 byteOffset (u64 lo)
  dv.setUint32(88, data.length, true);   // level 0 byteLength (u64 lo)
  dv.setUint32(96, data.length, true);   // level 0 uncompressedByteLength (u64 lo)
  buf.set(data, levelOffset);
  return buf;
}

/** 收集 BIN parts / accessors 並組出 GLB（bufferView 與 part 一一對應，自動填 offsets） */
function createGLBPartBuilder() {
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

function makePartGLB(json, parts) {
  let off = 0;
  const offs = [];
  for (const part of parts) { offs.push(off); off += part.byteLength; off = (off + 3) & ~3; }
  json.bufferViews = parts.map((part, i) => ({ buffer: 0, byteOffset: offs[i], byteLength: part.byteLength }));
  json.buffers = [{ byteLength: off }];
  return makeGLB(json, parts).buffer;
}

/** M9 合成 GLB：2 joints + skinned mesh + morph mesh + lights + KTX2 albedo + KHR_materials_* + 動畫 */
function buildM9SceneGLB(ktxPixels) {
  const parts = createGLBPartBuilder();
  const acc = parts.addAccessor;
  const FLOAT = 5126, U16 = 5123, U8 = 5121;
  const f32 = (arr) => new Float32Array(arr);

  // mesh 0：蒙皮三角形（3 頂點）
  const aPosS = acc(f32([0, 0, 0, 1, 0, 0, 0, 1, 0]), FLOAT, 'VEC3', 3, { min: [0, 0, 0], max: [1, 1, 0] });
  const aNrmS = acc(f32([0, 0, 1, 0, 0, 1, 0, 0, 1]), FLOAT, 'VEC3', 3);
  const aUvS = acc(f32([0, 0, 1, 0, 0, 1]), FLOAT, 'VEC2', 3);
  const aIdxS = acc(new Uint16Array([0, 1, 2]), U16, 'SCALAR', 3);
  const aJoints = acc(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0]), U8, 'VEC4', 3);
  // normalized ubyte：255→1、128/255、127/255
  const aWeights = acc(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 128, 127, 0, 0]), U8, 'VEC4', 3, { normalized: true });
  // 綁定姿勢 IBM：Joint0 world = (1,0,0)、Joint1 world = (3,0,0) 的反矩陣
  const aIbm = acc(f32([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 1,
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -3, 0, 0, 1,
  ]), FLOAT, 'MAT4', 2);

  // mesh 1：morph 三角形（2 個 target：POSITION；target 1 另有 NORMAL delta）
  const aPosM = acc(f32([0, 0, 0, 1, 0, 0, 0, 1, 0]), FLOAT, 'VEC3', 3, { min: [0, 0, 0], max: [1, 1, 0] });
  const aNrmM = acc(f32([0, 0, 1, 0, 0, 1, 0, 0, 1]), FLOAT, 'VEC3', 3);
  const aIdxM = acc(new Uint16Array([0, 1, 2]), U16, 'SCALAR', 3);
  const aMorph0 = acc(f32([0, 0, 1, 0, 0, 1, 0, 0, 1]), FLOAT, 'VEC3', 3);
  const aMorph1 = acc(f32([0, 2, 0, 0, 2, 0, 0, 2, 0]), FLOAT, 'VEC3', 3);
  const aMorphN1 = acc(f32([0, 1, 0, 0, 1, 0, 0, 1, 0]), FLOAT, 'VEC3', 3);

  // mesh 2：unlit 材質用三角形
  const aPosU = acc(f32([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0]), FLOAT, 'VEC3', 3, { min: [0, 0, 0], max: [0.5, 0.5, 0] });
  const aNrmU = acc(f32([0, 0, 1, 0, 0, 1, 0, 0, 1]), FLOAT, 'VEC3', 3);
  const aIdxU = acc(new Uint16Array([0, 1, 2]), U16, 'SCALAR', 3);

  // KTX2 RGBA8 2×2（vkFormat 37、supercompression 0）
  const ktxPart = parts.addPart(makeKTX2({ width: 2, height: 2, vkFormat: 37, pixels: ktxPixels }));

  // 動畫取樣資料（times 皆 [0, 2] → clip.duration = 2）
  const aTime = acc(f32([0, 2]), FLOAT, 'SCALAR', 2, { min: [0], max: [2] });
  const aJoint0T = acc(f32([1, 0, 0, 2, 0, 0]), FLOAT, 'VEC3', 2);
  const aJoint1T = acc(f32([2, 0, 0, 2, 4, 0]), FLOAT, 'VEC3', 2);
  // key0: in [0,0,0] value [0,1,0] out [1,0,0]；key1: in [0,0,0] value [4,1,0] out [0,0,0]
  const aMorphCubic = acc(f32([
    0, 0, 0, 0, 1, 0, 1, 0, 0,
    0, 0, 0, 4, 1, 0, 0, 0, 0,
  ]), FLOAT, 'VEC3', 6);
  const aMorphW = acc(f32([0.25, 0.75, 0.5, 0.0]), FLOAT, 'SCALAR', 4);

  const json = {
    asset: { version: '2.0', generator: 'PrismRT-M9-test' },
    scene: 0,
    scenes: [{ name: 'M9Scene', nodes: [0, 2, 3, 4, 5, 6] }],
    nodes: [
      { name: 'Joint0', translation: [1, 0, 0], children: [1] },
      { name: 'Joint1', translation: [2, 0, 0] },
      // 依 glTF 規範 skinned mesh 節點自身變換被忽略（[5,6,7] 不應套用）
      { name: 'Skinned', mesh: 0, skin: 0, translation: [5, 6, 7] },
      { name: 'MorphMesh', mesh: 1, translation: [0, 1, 0], weights: [0.25, 0.75] },
      // -90° 繞 X → 世界 -Z = (0,-1,0)
      { name: 'SunNode', rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], extensions: { KHR_lights_punctual: { light: 0 } } },
      // +90° 繞 Y → 世界 -Z = (-1,0,0)
      { name: 'SpotNode', translation: [2, 3, 1], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], extensions: { KHR_lights_punctual: { light: 1 } } },
      { name: 'UnlitQuad', mesh: 2 },
    ],
    meshes: [
      { name: 'SkinnedMeshData', primitives: [{ attributes: { POSITION: aPosS, NORMAL: aNrmS, TEXCOORD_0: aUvS, JOINTS_0: aJoints, WEIGHTS_0: aWeights }, indices: aIdxS, material: 0 }] },
      { name: 'MorphMeshData', weights: [0.5, 0.5], primitives: [{ attributes: { POSITION: aPosM, NORMAL: aNrmM }, indices: aIdxM, material: 2, targets: [{ POSITION: aMorph0 }, { POSITION: aMorph1, NORMAL: aMorphN1 }] }] },
      { name: 'UnlitMeshData', primitives: [{ attributes: { POSITION: aPosU, NORMAL: aNrmU }, indices: aIdxU, material: 1 }] },
    ],
    materials: [
      {
        name: 'GlassExt', doubleSided: true,
        pbrMetallicRoughness: { baseColorFactor: [0.9, 0.95, 1, 1], baseColorTexture: { index: 0 }, metallicFactor: 0.1, roughnessFactor: 0.2 },
        emissiveFactor: [1, 0.5, 0.25],
        extensions: {
          KHR_materials_transmission: { transmissionFactor: 0.85 },
          KHR_materials_volume: { thicknessFactor: 0.02, attenuationColor: [0.6, 0.9, 0.8], attenuationDistance: 0.5 },
          KHR_materials_ior: { ior: 1.33 },
          KHR_materials_clearcoat: { clearcoatFactor: 0.7, clearcoatRoughnessFactor: 0.1 },
          KHR_materials_sheen: { sheenColorFactor: [0.3, 0.2, 0.1], sheenRoughnessFactor: 0.4 },
          KHR_materials_emissive_strength: { emissiveStrength: 2.5 },
        },
      },
      {
        name: 'Unlit',
        pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 1], metallicFactor: 0.5, roughnessFactor: 0.3 },
        extensions: { KHR_materials_unlit: {} },
      },
      {
        name: 'Glow',
        pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.8 },
        emissiveFactor: [1, 0.25, 0.5],
        extensions: { KHR_materials_emissive_strength: { emissiveStrength: 3 } },
      },
    ],
    textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    images: [{ bufferView: ktxPart, mimeType: 'image/ktx2' }],
    skins: [{ name: 'Rig', joints: [0, 1], inverseBindMatrices: aIbm }],
    animations: [{
      name: 'Take',
      channels: [
        { sampler: 0, target: { node: 0, path: 'translation' } },
        { sampler: 1, target: { node: 1, path: 'translation' } },
        { sampler: 2, target: { node: 3, path: 'translation' } },
        { sampler: 3, target: { node: 3, path: 'weights' } },
      ],
      samplers: [
        { input: aTime, output: aJoint0T, interpolation: 'LINEAR' },
        { input: aTime, output: aJoint1T, interpolation: 'LINEAR' },
        { input: aTime, output: aMorphCubic, interpolation: 'CUBICSPLINE' },
        { input: aTime, output: aMorphW, interpolation: 'LINEAR' },
      ],
    }],
    extensions: {
      KHR_lights_punctual: {
        lights: [
          { name: 'Sun', type: 'directional', color: [1, 0.95, 0.9], intensity: 3 },
          { name: 'Spot', type: 'spot', color: [0.2, 0.4, 1], intensity: 10, range: 8, spot: { innerConeAngle: Math.PI / 12, outerConeAngle: Math.PI / 6 } },
        ],
      },
    },
    extensionsUsed: [
      'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_ior', 'KHR_materials_clearcoat',
      'KHR_materials_sheen', 'KHR_materials_unlit', 'KHR_materials_emissive_strength', 'KHR_lights_punctual',
      'KHR_texture_basisu', 'EXT_mystery_unknown',
    ],
    accessors: parts.accessors,
  };
  return makePartGLB(json, parts.parts);
}

/** 最小 GLB：單一三角形 + baseColorTexture(KTX2)，用於不支援格式 / decodeKtx2 hook 測試 */
function buildMinimalKtxGLB(ktxBytes) {
  const builder = createGLBPartBuilder();
  const aPos = builder.addAccessor(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 5126, 'VEC3', 3, { min: [0, 0, 0], max: [1, 1, 0] });
  const aIdx = builder.addAccessor(new Uint16Array([0, 1, 2]), 5123, 'SCALAR', 3);
  const ktxPart = builder.addPart(ktxBytes);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Quad', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: aPos }, indices: aIdx, material: 0 }] }],
    materials: [{ name: 'Tex', pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
    images: [{ bufferView: ktxPart, mimeType: 'image/ktx2' }],
    extensionsUsed: ['KHR_texture_basisu'],
    accessors: builder.accessors,
  };
  return makePartGLB(json, builder.parts);
}

test('M9: animation（LINEAR/STEP/CUBICSPLINE、slerp、weights、loop/timeScale/paused、target 解析）', () => {
  const root = new S.Group('anim_root');
  const mover = new S.Group('mover'); root.add(mover);
  const spinner = new S.Group('spinner'); root.add(spinner);
  const sizer = new S.Group('sizer'); root.add(sizer);

  // --- LINEAR translation / scale / quaternion slerp ---
  const qY90 = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const basicClip = new ANIM.AnimationClip({
    name: 'Basic',
    tracks: [
      { type: 'translation', target: mover, times: [0, 2], values: [0, 0, 0, 4, 8, -12], interpolation: 'LINEAR' },
      { type: 'scale', target: sizer, times: [0, 2], values: [1, 1, 1, 3, 5, 7], interpolation: 'LINEAR' },
      { type: 'rotation', target: spinner, times: [0, 2], values: [0, 0, 0, 1, ...qY90], interpolation: 'LINEAR' },
    ],
  });
  assert(basicClip.name === 'Basic' && basicClip.duration === 2 && basicClip.tracks.length === 3, 'clip metadata');
  const mixer = new ANIM.AnimationMixer(root);
  const action = mixer.clipAction(basicClip);
  assert(mixer.clipAction(basicClip) === action, 'clipAction caches action for same clip');
  assert(action.clip === basicClip && action.time === 0 && action.timeScale === 1 && action.paused === false && action.loop === true && action.enabled === true && action.weight === 1, 'action defaults');
  assert(mixer.update(1) === true, 'update returns true when tracks applied');
  assertClose(mover.position.x, 2, 1e-6, 'translation mid x');
  assertClose(mover.position.y, 4, 1e-6, 'translation mid y');
  assertClose(mover.position.z, -6, 1e-6, 'translation mid z');
  assertClose(sizer.scale.x, 2, 1e-6, 'scale mid x');
  assertClose(sizer.scale.y, 3, 1e-6, 'scale mid y');
  assertClose(sizer.scale.z, 4, 1e-6, 'scale mid z');
  // 中點 = 45° 繞 Y
  assertClose(spinner.quaternion.x, 0, 1e-6, 'slerp mid x');
  assertClose(spinner.quaternion.y, Math.sin(Math.PI / 8), 1e-6, 'slerp mid y');
  assertClose(spinner.quaternion.z, 0, 1e-6, 'slerp mid z');
  assertClose(spinner.quaternion.w, Math.cos(Math.PI / 8), 1e-6, 'slerp mid w');
  assertClose(Math.hypot(spinner.quaternion.x, spinner.quaternion.y, spinner.quaternion.z, spinner.quaternion.w), 1, 1e-6, 'slerp mid normalized');
  const v45 = new M.Vec3(1, 0, 0).transformQuat(spinner.quaternion);
  assertClose(v45.x, Math.SQRT1_2, 1e-6, '45° +X → x');
  assertClose(v45.y, 0, 1e-6, '45° +X → y');
  assertClose(v45.z, -Math.SQRT1_2, 1e-6, '45° +X → z');
  // 90° 端點（loop=false 使 time 停在 duration = 2）
  action.loop = false;
  action.time = 1;
  assert(mixer.update(1) === true, 'update to end');
  assertClose(action.time, 2, 1e-9, 'clamped at duration');
  assertClose(mover.position.x, 4, 1e-6); assertClose(mover.position.y, 8, 1e-6); assertClose(mover.position.z, -12, 1e-6);
  assertClose(sizer.scale.x, 3, 1e-6); assertClose(sizer.scale.y, 5, 1e-6); assertClose(sizer.scale.z, 7, 1e-6);
  assertClose(spinner.quaternion.y, Math.SQRT1_2, 1e-6, '90° y');
  assertClose(spinner.quaternion.w, Math.SQRT1_2, 1e-6, '90° w');
  assertClose(Math.hypot(spinner.quaternion.x, spinner.quaternion.y, spinner.quaternion.z, spinner.quaternion.w), 1, 1e-6, '90° normalized');
  const v90 = new M.Vec3(1, 0, 0).transformQuat(spinner.quaternion);
  assertClose(v90.x, 0, 1e-6, '90° +X → x');
  assertClose(v90.y, 0, 1e-6, '90° +X → y');
  assertClose(v90.z, -1, 1e-6, '90° +X → -Z');
  // slerp 最短路徑：q 與 -q 等價 → 中點仍為 +45°（y、w 與 +q90 相同）
  const negSpinner = new S.Group('neg_spinner'); root.add(negSpinner);
  const negClip = new ANIM.AnimationClip({
    tracks: [{ type: 'rotation', target: negSpinner, times: [0, 2], values: [0, 0, 0, 1, 0, -Math.SQRT1_2, 0, -Math.SQRT1_2] }],
  });
  const negMixer = new ANIM.AnimationMixer(root);
  negMixer.clipAction(negClip);
  negMixer.update(1);
  assert(negClip.duration === 2, 'neg clip duration');
  assertClose(negSpinner.quaternion.y, Math.sin(Math.PI / 8), 1e-6, 'shortest-path slerp y');
  assertClose(negSpinner.quaternion.w, Math.cos(Math.PI / 8), 1e-6, 'shortest-path slerp w');

  // --- STEP 保持前一 key；CUBICSPLINE Hermite 手算 ---
  const stepper = new S.Group('stepper'); stepper.position.set(9, 9, 9); root.add(stepper);
  const hermit = new S.Group('hermite'); hermit.position.set(9, 9, 9); root.add(hermit);
  const cubicRot = new S.Group('cubicRot'); root.add(cubicRot);
  // Hermite（times [0,2]，dt = 2）：
  //   key0 = (in [100,100,100], value [0,0,0], out [4,-2,1])
  //   key1 = (in [0,4,2], value [2,6,-4], out [-50,0,50])
  // t=0.5 → s=0.25：h00=0.84375、h10=0.140625、h01=0.15625、h11=-0.046875 → (1.4375, 0, -0.53125)
  // t=1   → s=0.5 ：h00=0.5、h10=0.125、h01=0.5、h11=-0.125 → 0.25·out0 + 0.5·v1 − 0.25·in1 = (2, 1.5, -2.25)
  const cubicClip = new ANIM.AnimationClip({
    name: 'Curves',
    tracks: [
      { type: 'translation', target: stepper, times: [0, 1, 3], values: [0, 0, 0, 5, 5, 5, 9, 9, 9], interpolation: 'STEP' },
      {
        type: 'translation', target: hermit, times: [0, 2], interpolation: 'CUBICSPLINE',
        values: [
          100, 100, 100, 0, 0, 0, 4, -2, 1,
          0, 4, 2, 2, 6, -4, -50, 0, 50,
        ],
      },
      {
        type: 'rotation', target: cubicRot, times: [0, 2], interpolation: 'CUBICSPLINE',
        values: [
          0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0,
          0, 0, 0, 0, 0, 2, 0, 2, 0, 0, 0, 0,
        ],
      },
    ],
  });
  assert(cubicClip.duration === 3, `auto duration from max key time (got ${cubicClip.duration})`);
  const curveMixer = new ANIM.AnimationMixer(root);
  const curveAction = curveMixer.clipAction(cubicClip);
  assert(curveMixer.update(0.5) === true, 'curves update 0.5');
  // STEP 在 key0..key1 之間保持 key0
  assertClose(stepper.position.x, 0, 1e-6, 'STEP holds key 0 x');
  assertClose(stepper.position.y, 0, 1e-6, 'STEP holds key 0 y');
  assertClose(stepper.position.z, 0, 1e-6, 'STEP holds key 0 z');
  assertClose(hermit.position.x, 1.4375, 1e-6, 'Hermite t=0.5 x');
  assertClose(hermit.position.y, 0, 1e-6, 'Hermite t=0.5 y');
  assertClose(hermit.position.z, -0.53125, 1e-6, 'Hermite t=0.5 z');
  // CUBICSPLINE rotation：(0, 0.3125, 0, 1.15625) 正規化
  const hypA = Math.hypot(0.3125, 1.15625);
  assertClose(Math.hypot(cubicRot.quaternion.x, cubicRot.quaternion.y, cubicRot.quaternion.z, cubicRot.quaternion.w), 1, 1e-6, 'CUBICSPLINE rotation normalized');
  assertClose(cubicRot.quaternion.y, 0.3125 / hypA, 1e-6, 'CUBICSPLINE rotation y');
  assertClose(cubicRot.quaternion.w, 1.15625 / hypA, 1e-6, 'CUBICSPLINE rotation w');
  curveMixer.update(0.5); // t = 1
  assertClose(hermit.position.x, 2, 1e-6, 'Hermite midpoint x');
  assertClose(hermit.position.y, 1.5, 1e-6, 'Hermite midpoint y');
  assertClose(hermit.position.z, -2.25, 1e-6, 'Hermite midpoint z');
  curveMixer.update(1.0); // t = 2
  // STEP 在 key1..key2 之間保持 key1（(5,5,5)，非 (9,9,9) 亦非插值）
  assertClose(stepper.position.x, 5, 1e-6, 'STEP holds key 1 at t=2 x');
  assertClose(stepper.position.y, 5, 1e-6, 'STEP holds key 1 at t=2 y');
  assertClose(stepper.position.z, 5, 1e-6, 'STEP holds key 1 at t=2 z');
  assertClose(hermit.position.x, 2, 1e-6, 'Hermite endpoint value x (not tangent)');
  assertClose(hermit.position.y, 6, 1e-6, 'Hermite endpoint value y');
  assertClose(hermit.position.z, -4, 1e-6, 'Hermite endpoint value z');
  // loop=false：clamp 至 duration = 3
  curveAction.loop = false;
  curveMixer.update(5);
  assertClose(curveAction.time, 3, 1e-9, 'clamp to clip duration');
  assertClose(stepper.position.x, 9, 1e-6, 'STEP last key after clamp');
  assertClose(hermit.position.x, 2, 1e-6, 'Hermite clamped at last key x');
  assertClose(hermit.position.z, -4, 1e-6, 'Hermite clamped at last key z');
  curveMixer.update(-10);
  assertClose(curveAction.time, 0, 1e-9, 'clamp low to 0');
  assertClose(stepper.position.x, 0, 1e-6, 'STEP key 0 at t=0');
  // t=0 取 value（[0,0,0]）而非 in-tangent（[100,100,100]）
  assertClose(hermit.position.x, 0, 1e-6, 'Hermite t=0 value (not in-tangent 100)');
  assertClose(hermit.position.y, 0, 1e-6);
  assertClose(hermit.position.z, 0, 1e-6);

  // --- weights track：建立 / 寫入 morphWeights ---
  const triGeo = () => new GEO.Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] });
  const morphMesh = new S.Mesh(triGeo(), null, { name: 'morph_anim' });
  assert(morphMesh.morphWeights === undefined, 'morphWeights initially absent');
  const morphMesh2 = new S.Mesh(triGeo(), null, { name: 'morph_anim2' });
  const presetWeights = new Float32Array([9, 9, 9]);
  morphMesh2.morphWeights = presetWeights;
  const weightsClip = new ANIM.AnimationClip({
    name: 'Weights',
    duration: 4,
    tracks: [
      { type: 'weights', target: morphMesh, times: [0, 2], values: [0, 1, 1, 0], interpolation: 'LINEAR', weightCount: 2 },
      { type: 'weights', target: morphMesh2, times: [0, 2], values: [1, 0, 0, 1], interpolation: 'STEP' },
    ],
  });
  assert(weightsClip.duration === 4, 'explicit duration retained');
  const wMixer = new ANIM.AnimationMixer(root);
  wMixer.clipAction(weightsClip);
  assert(wMixer.update(1) === true, 'weights update');
  assert(morphMesh.morphWeights instanceof Float32Array && morphMesh.morphWeights.length === 2, 'weights track creates Float32Array morphWeights');
  assertClose(morphMesh.morphWeights[0], 0.5, 1e-6, 'linear weight 0');
  assertClose(morphMesh.morphWeights[1], 0.5, 1e-6, 'linear weight 1');
  assert(morphMesh2.morphWeights === presetWeights, 'existing morphWeights reused');
  assertClose(morphMesh2.morphWeights[0], 1, 1e-6, 'STEP weight 0 holds key 0');
  assertClose(morphMesh2.morphWeights[1], 0, 1e-6, 'STEP weight 1 holds key 0');
  const shortMesh = new S.Mesh(triGeo(), null);
  shortMesh.morphWeights = new Float32Array(1);
  const shortMixer = new ANIM.AnimationMixer(root);
  shortMixer.clipAction(new ANIM.AnimationClip({ tracks: [{ type: 'weights', target: shortMesh, times: [0, 1], values: [0.5, 0.5, 1, 1] }] }));
  assertThrows(() => shortMixer.update(0.5), /PrismRT/, 'morphWeights too short throws');

  // --- loop wrap / loop=false clamp / timeScale / paused / play / stop ---
  const looper = new S.Group('looper'); root.add(looper);
  const moveClip = new ANIM.AnimationClip({
    name: 'Move', duration: 2,
    tracks: [{ type: 'translation', target: looper, times: [0, 2], values: [0, 0, 0, 10, 0, 0], interpolation: 'LINEAR' }],
  });
  const lMixer = new ANIM.AnimationMixer(root);
  const lAction = lMixer.clipAction(moveClip);
  lMixer.update(2.5); // loop → 0.5
  assertClose(lAction.time, 0.5, 1e-9, 'loop wraps 2.5 → 0.5');
  assertClose(looper.position.x, 2.5, 1e-5, 'loop sample at 0.5');
  lMixer.update(-1.0); // 0.5 − 1 = −0.5 → wrap 1.5
  assertClose(lAction.time, 1.5, 1e-9, 'negative time wraps → 1.5');
  assertClose(looper.position.x, 7.5, 1e-5, 'negative wrap sample');
  lAction.loop = false;
  lAction.time = 0;
  lAction.timeScale = 2;
  lMixer.update(0.25); // += 0.25 × 2 = 0.5
  assertClose(lAction.time, 0.5, 1e-9, 'timeScale advances 2×');
  assertClose(looper.position.x, 2.5, 1e-5, 'timeScale sample');
  lMixer.update(5); // loop=false → clamp 至 duration = 2
  assertClose(lAction.time, 2, 1e-9, 'loop=false clamps high');
  assertClose(looper.position.x, 10, 1e-5, 'loop=false high sample');
  lMixer.update(-10);
  assertClose(lAction.time, 0, 1e-9, 'loop=false clamps low');
  assertClose(looper.position.x, 0, 1e-5, 'loop=false low sample');
  // paused：不推進、不套用
  lAction.time = 1;
  assert(lMixer.update(0) === true, 'update(0) samples current time');
  assertClose(looper.position.x, 5, 1e-5, 'sample at t=1');
  lAction.paused = true;
  assert(lMixer.update(1) === false, 'paused action not applied');
  assertClose(lAction.time, 1, 1e-9, 'paused time unchanged');
  assertClose(looper.position.x, 5, 1e-5, 'paused sample unchanged');
  lAction.paused = false;
  // stop / play / stopAllAction
  lAction.stop();
  assert(lAction.enabled === false && lAction.time === 0, 'stop() disables and resets time');
  assert(lMixer.update(1) === false, 'disabled action not applied');
  assertClose(looper.position.x, 5, 1e-5, 'position untouched while stopped');
  lAction.timeScale = 1;
  lAction.play();
  assert(lAction.enabled === true && lAction.time === 0, 'play() re-enables and resets time');
  assert(lMixer.update(0.5) === true, 're-enabled action applies');
  assertClose(looper.position.x, 2.5, 1e-5, 're-enabled sample');
  lMixer.stopAllAction();
  assert(lAction.enabled === false && lAction.time === 0, 'stopAllAction stops every action');
  // duration = 0 的 clip 不可對 0 取模
  const emptyMixer = new ANIM.AnimationMixer(root);
  const emptyClip = new ANIM.AnimationClip({ name: 'Empty' });
  const emptyAction = emptyMixer.clipAction(emptyClip);
  assert(emptyClip.duration === 0 && emptyClip.tracks.length === 0, 'empty clip');
  assert(emptyMixer.update(0.5) === false && emptyAction.time === 0, 'duration 0 stays at t=0 without NaN');

  // --- 字串 target 以 root.getObjectByName 解析 ---
  const named = new S.Group('NamedTarget'); root.add(named);
  const strClip = new ANIM.AnimationClip({
    name: 'ByName',
    tracks: [{ type: 'translation', target: 'NamedTarget', times: [0, 1], values: [1, 2, 3, 4, 5, 6] }],
  });
  assert(strClip.duration === 1, 'duration inferred from key times');
  const strMixer = new ANIM.AnimationMixer(root);
  strMixer.clipAction(strClip);
  strMixer.update(0.5);
  assertClose(named.position.x, 2.5, 1e-6, 'string target x');
  assertClose(named.position.y, 3.5, 1e-6, 'string target y');
  assertClose(named.position.z, 4.5, 1e-6, 'string target z');
  const missingClip = new ANIM.AnimationClip({
    tracks: [{ type: 'translation', target: 'NoSuchNode', times: [0, 1], values: [0, 0, 0, 1, 1, 1] }],
  });
  assertThrows(() => new ANIM.AnimationMixer(root).clipAction(missingClip), /PrismRT: animation target not found "NoSuchNode"/, 'missing string target throws at clipAction');
  assertThrows(
    () => new ANIM.AnimationMixer(root).clipAction(new ANIM.AnimationClip({ tracks: [{ type: 'scale', target: {}, times: [0, 1], values: [1, 1, 1, 2, 2, 2] }] })),
    /PrismRT/, 'target missing scale.set() throws',
  );

  // --- 非法輸入大聲失敗 ---
  assertThrows(() => new ANIM.AnimationClip('nope'), /PrismRT/, 'clip options must be object');
  assertThrows(() => new ANIM.AnimationClip({ duration: NaN }), /PrismRT/, 'duration finite');
  assertThrows(() => new ANIM.AnimationClip({ tracks: 'x' }), /PrismRT/, 'tracks array');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [null] }), /PrismRT/, 'track must be object');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'bogus', target: mover, times: [0, 1], values: [0, 0, 0, 1, 1, 1] }] }), /PrismRT/, 'invalid track type');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: null, times: [0, 1], values: [0, 0, 0, 1, 1, 1] }] }), /PrismRT/, 'invalid target');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [], values: [] }] }), /PrismRT/, 'empty times');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [0, 0], values: [0, 0, 0, 1, 1, 1] }] }), /PrismRT/, 'non-ascending times');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [1, 0], values: [0, 0, 0, 1, 1, 1] }] }), /PrismRT/, 'descending times');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [0, 1], values: [0, 0, 0, 1, 1] }] }), /PrismRT/, 'values length mismatch');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [0, 1], values: [0, 0, 0, 1, 1, Infinity] }] }), /PrismRT/, 'non-finite value');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'translation', target: mover, times: [0, 1], values: [0, 0, 0, 1, 1, 1], interpolation: 'BEZIER' }] }), /PrismRT/, 'invalid interpolation');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'rotation', target: spinner, times: [0, 1], values: [0, 0, 0, 0, 0, 0, 0, 1] }] }), /PrismRT/, 'zero quaternion key');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'weights', target: morphMesh, times: [0, 1], values: [1, 2, 3] }] }), /PrismRT/, 'weights values length');
  assertThrows(() => new ANIM.AnimationClip({ tracks: [{ type: 'weights', target: morphMesh, times: [0, 1], values: [1, 2, 3, 4], weightCount: 3 }] }), /PrismRT/, 'weightCount mismatch');
  assertThrows(() => new ANIM.AnimationMixer(null), /PrismRT/, 'mixer requires root');
  assertThrows(() => new ANIM.AnimationMixer(root).clipAction({}), /PrismRT/, 'clipAction requires AnimationClip');
  assertThrows(() => new ANIM.AnimationMixer(root).update(NaN), /PrismRT/, 'update dt must be finite');
});

test('M9: skinning（LBS、bindMatrixInverse、morph target、bounds、輸入驗證）', () => {
  const IDENTITY = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const triGeo = (positions = [0, 0, 0, 1, 0, 0, 0, 1, 0], normals = [0, 0, 1, 0, 0, 1, 0, 0, 1]) =>
    new GEO.Geometry({ positions, normals, indices: [0, 1, 2] });
  const singleWeights = (boneIdx = 0, count = 3) => {
    const out = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) out[i * 4 + boneIdx] = 1;
    return out;
  };
  const indicesAll = (joints, count = 3) => {
    const out = new Uint16Array(count * 4);
    for (let i = 0; i < count; i++) for (let j = 0; j < 4; j++) out[i * 4 + j] = joints[j] ?? 0;
    return out;
  };
  const inv5 = 1 / Math.sqrt(5);

  // --- 恆等：幾何不變 ---
  {
    const root = new S.Group('skin_identity');
    const bone = new SKIN.Bone('root_bone');
    root.add(bone);
    const geo = triGeo([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 1, 0, 1, 0, 1, 0, 0]);
    geo.computeBounds();
    const sm = new SKIN.SkinnedMesh(geo, MAT.Material.fromPreset('default'), {
      name: 'IdentitySkin', bones: [bone], inverseBindMatrices: IDENTITY(),
      skinIndices: new Uint16Array(12), skinWeights: singleWeights(0),
    });
    root.add(sm);
    assert(sm.isSkinnedMesh === true && sm instanceof SKIN.SkinnedMesh && sm instanceof S.Mesh, 'SkinnedMesh extends Mesh + isSkinnedMesh');
    assert(bone.isBone === true && bone instanceof SKIN.Bone && bone instanceof S.Object3D, 'Bone extends Object3D');
    assert(sm.bones.length === 1 && sm.bones[0] === bone, 'bones stored');
    assert(sm.inverseBindMatrices instanceof Float32Array && sm.inverseBindMatrices.length === 16, 'inverseBindMatrices copied');
    assert(sm.skinIndices instanceof Uint16Array && sm.skinIndices.length === 12, 'skinIndices');
    assert(sm.skinWeights instanceof Float32Array && sm.skinWeights.length === 12, 'skinWeights');
    assert(sm.bindMatrixInverse instanceof M.Mat4 && sm.bindMatrixInverse.equalsApprox(new M.Mat4(), 1e-6), 'default bindMatrixInverse identity');
    assert(sm.restPositions instanceof Float32Array && sm.restNormals instanceof Float32Array, 'rest snapshots');
    const restPos = Float32Array.from(geo.positions), restNrm = Float32Array.from(geo.normals);
    root.updateMatrixWorld();
    sm.updateSkin();
    for (let i = 0; i < restPos.length; i++) assertClose(geo.positions[i], restPos[i], 1e-6, `identity position[${i}]`);
    for (let i = 0; i < restNrm.length; i++) assertClose(geo.normals[i], restNrm[i], 1e-6, `identity normal[${i}]`);
    assert(sm.geometry === geo && sm.geometry.positions === geo.positions, 'in-place geometry update');
  }

  // --- 骨骼平移移動頂點、重算 bounds；旋轉連同法線一起轉換 ---
  {
    const root = new S.Group('skin_move');
    const bone = new SKIN.Bone('b0'); root.add(bone);
    const geo = triGeo([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 1, 1, 0, 0, 0, 1, 0]);
    geo.computeBounds();
    const sm = new SKIN.SkinnedMesh(geo, null, {
      bones: [bone], inverseBindMatrices: IDENTITY(),
      skinIndices: indicesAll([0, 0, 0, 0]), skinWeights: singleWeights(0),
    });
    root.add(sm);
    bone.position.set(2, 3, 4);
    root.updateMatrixWorld();
    sm.updateSkin();
    assertClose(geo.positions[0], 2, 1e-6, 'v0 x'); assertClose(geo.positions[1], 3, 1e-6, 'v0 y'); assertClose(geo.positions[2], 4, 1e-6, 'v0 z');
    assertClose(geo.positions[3], 3, 1e-6, 'v1 x'); assertClose(geo.positions[4], 3, 1e-6, 'v1 y'); assertClose(geo.positions[5], 4, 1e-6, 'v1 z');
    assertClose(geo.positions[6], 2, 1e-6, 'v2 x'); assertClose(geo.positions[7], 4, 1e-6, 'v2 y'); assertClose(geo.positions[8], 4, 1e-6, 'v2 z');
    // 平移不改法線
    assertClose(geo.normals[2], 1, 1e-6, 'translation keeps normal v0');
    assertClose(geo.normals[3], 1, 1e-6, 'translation keeps normal v1');
    assertClose(geo.normals[7], 1, 1e-6, 'translation keeps normal v2');
    assert(geo.bounds && geo.bounds.min.x === 2 && geo.bounds.min.y === 3 && geo.bounds.min.z === 4
      && geo.bounds.max.x === 3 && geo.bounds.max.y === 4 && geo.bounds.max.z === 4,
      `bounds after translation: ${JSON.stringify({ min: geo.bounds && geo.bounds.min.toArray(), max: geo.bounds && geo.bounds.max.toArray() })}`);
    // 90° 繞 Z
    bone.position.set(0, 0, 0);
    bone.quaternion.setFromAxisAngle(new M.Vec3(0, 0, 1), Math.PI / 2);
    root.updateMatrixWorld();
    sm.updateSkin();
    assertClose(geo.positions[3], 0, 1e-6, 'v1 rotated x'); assertClose(geo.positions[4], 1, 1e-6, 'v1 rotated y');
    assertClose(geo.positions[6], -1, 1e-6, 'v2 rotated x'); assertClose(geo.positions[7], 0, 1e-6, 'v2 rotated y');
    assertClose(geo.normals[3], 0, 1e-6, 'normal +X → +Y x'); assertClose(geo.normals[4], 1, 1e-6, 'normal +X → +Y y');
    assertClose(geo.normals[6], -1, 1e-6, 'normal +Y → -X x'); assertClose(geo.normals[7], 0, 1e-6, 'normal +Y → -X y');
    assertClose(geo.normals[2], 1, 1e-6, 'normal +Z unchanged');
    assert(geo.bounds && Math.abs(geo.bounds.min.x + 1) < 1e-6 && Math.abs(geo.bounds.max.x) < 1e-6
      && Math.abs(geo.bounds.min.y) < 1e-6 && Math.abs(geo.bounds.max.y - 1) < 1e-6,
      `bounds after rotation: min=(${geo.bounds && geo.bounds.min.toArray()}) max=(${geo.bounds && geo.bounds.max.toArray()})`);
  }

  // --- 雙骨 0.5/0.5 中點混合 ---
  {
    const root = new S.Group('skin_blend');
    const b0 = new SKIN.Bone('b0'), b1 = new SKIN.Bone('b1');
    b1.position.set(4, 0, 0);
    root.add(b0, b1);
    const geo = new GEO.Geometry({ positions: [0, 0, 0, 2, 0, 0, 0, 2, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
    const sm = new SKIN.SkinnedMesh(geo, null, {
      bones: [b0, b1],
      inverseBindMatrices: new Float32Array([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
      ]),
      skinIndices: new Uint16Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]),
      skinWeights: new Float32Array([0.5, 0.5, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]),
    });
    root.add(sm);
    root.updateMatrixWorld();
    sm.updateSkin();
    assertClose(geo.positions[0], 2, 1e-6, 'blend v0 x'); assertClose(geo.positions[1], 0, 1e-6, 'blend v0 y');
    assertClose(geo.positions[3], 4, 1e-6, 'blend v1 x');
    assertClose(geo.positions[6], 4, 1e-6, 'blend v2 x'); assertClose(geo.positions[7], 2, 1e-6, 'blend v2 y');
    b1.position.set(6, 0, 0);
    root.updateMatrixWorld();
    sm.updateSkin();
    assertClose(geo.positions[0], 3, 1e-6, 'blend v0 x after b1 move');
    assertClose(geo.positions[3], 5, 1e-6, 'blend v1 x after b1 move');
    assertClose(geo.positions[6], 6, 1e-6, 'blend v2 x after b1 move'); assertClose(geo.positions[7], 2, 1e-6);
  }

  // --- 權重正規化與全 0 權重 → (1,0,0,0) ---
  {
    const root = new S.Group('skin_weights');
    const bone = new SKIN.Bone('w'); root.add(bone);
    const sm = new SKIN.SkinnedMesh(triGeo(), null, {
      bones: [bone], inverseBindMatrices: IDENTITY(),
      skinIndices: new Uint16Array(12),
      skinWeights: new Float32Array([1, 3, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0]),
    });
    assertClose(sm.skinWeights[0], 0.25, 1e-6, 'normalized w0');
    assertClose(sm.skinWeights[1], 0.75, 1e-6, 'normalized w1');
    assert(sm.skinWeights[4] === 1 && sm.skinWeights[5] === 0 && sm.skinWeights[6] === 0 && sm.skinWeights[7] === 0, 'all-zero weights → (1,0,0,0)');
    assertClose(sm.skinWeights[8], 1, 1e-6, 'normalized (2,0,0,0)');
    for (let v = 0; v < 3; v++) {
      const sum = sm.skinWeights[v * 4] + sm.skinWeights[v * 4 + 1] + sm.skinWeights[v * 4 + 2] + sm.skinWeights[v * 4 + 3];
      assertClose(sum, 1, 1e-6, `weights sum vertex ${v}`);
    }
  }

  // --- 非 identity bindMatrixInverse 抵銷 mesh 世界變換 ---
  {
    const root = new S.Group('skin_world');
    root.position.set(10, 5, -3);
    const bone = new SKIN.Bone('wBone'); root.add(bone);
    const geo = triGeo();
    const bindInv = new M.Mat4().makeTranslation(10, 5, -3).invert();
    const bindInvCopy = bindInv.clone();
    const sm = new SKIN.SkinnedMesh(geo, null, {
      bones: [bone], inverseBindMatrices: IDENTITY(),
      skinIndices: new Uint16Array(12), skinWeights: singleWeights(0),
      bindMatrixInverse: bindInv,
    });
    root.add(sm);
    assert(sm.bindMatrixInverse !== bindInv && sm.bindMatrixInverse.equalsApprox(bindInvCopy, 1e-6), 'bindMatrixInverse cloned');
    root.updateMatrixWorld();
    sm.updateSkin();
    // 綁定姿勢：J = inv(W) · W · I = I → geometry 為 rest；經 root.matrixWorld 後落在世界 rest 位置
    assertClose(geo.positions[0], 0, 1e-6, 'bind pose local x0');
    assertClose(geo.positions[3], 1, 1e-6, 'bind pose local x1');
    assertClose(geo.positions[7], 1, 1e-6, 'bind pose local y2');
    const restWorld = new M.Vec3(geo.positions[3], geo.positions[4], geo.positions[5]).applyMat4(root.matrixWorld);
    assertClose(restWorld.x, 11, 1e-5, 'rest world x'); assertClose(restWorld.y, 5, 1e-5, 'rest world y'); assertClose(restWorld.z, -3, 1e-5, 'rest world z');
    // 骨骼 local (+1,+2,+3)：J = inv(W) · W·T = T(1,2,3)；套用 root 後 = 骨骼世界位置 + rest 偏移
    bone.position.set(1, 2, 3);
    root.updateMatrixWorld();
    sm.updateSkin();
    assertClose(geo.positions[0], 1, 1e-5, 'bone move local x'); assertClose(geo.positions[1], 2, 1e-5, 'bone move local y'); assertClose(geo.positions[2], 3, 1e-5, 'bone move local z');
    const movedWorld = new M.Vec3(geo.positions[0], geo.positions[1], geo.positions[2]).applyMat4(root.matrixWorld);
    assertClose(movedWorld.x, 11, 1e-5, 'moved world x'); assertClose(movedWorld.y, 7, 1e-5, 'moved world y'); assertClose(movedWorld.z, 0, 1e-5, 'moved world z');
    assertClose(geo.positions[3], 2, 1e-5, 'v1 local x'); assertClose(geo.positions[4], 2, 1e-5, 'v1 local y'); assertClose(geo.positions[5], 3, 1e-5, 'v1 local z');
  }

  // --- 一般 Mesh 的 applyMorphTargets ---
  {
    const geo = triGeo([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 1, 1, 0, 0, 0, 1, 0]);
    geo.computeBounds();
    const mesh = new S.Mesh(geo, null, { name: 'morph_only' });
    mesh.morphTargets = [
      { positions: new Float32Array([0, 0, 2, 0, 0, 2, 0, 0, 2]), normals: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]) },
      { positions: new Float32Array([0, 4, 0, 0, 4, 0, 0, 4, 0]) },
    ];
    mesh.morphWeights = new Float32Array([0.5, 0.25]);
    assertClose(geo.bounds.max.y, 1, 1e-6, 'bounds before morph');
    SKIN.applyMorphTargets(mesh);
    // v0: rest + 0.5·(0,0,2) + 0.25·(0,4,0) = (0,1,1)
    assertClose(geo.positions[0], 0, 1e-6, 'morph v0 x'); assertClose(geo.positions[1], 1, 1e-6, 'morph v0 y'); assertClose(geo.positions[2], 1, 1e-6, 'morph v0 z');
    assertClose(geo.positions[3], 1, 1e-6, 'morph v1 x'); assertClose(geo.positions[4], 1, 1e-6, 'morph v1 y'); assertClose(geo.positions[5], 1, 1e-6, 'morph v1 z');
    assertClose(geo.positions[6], 0, 1e-6, 'morph v2 x'); assertClose(geo.positions[7], 2, 1e-6, 'morph v2 y'); assertClose(geo.positions[8], 1, 1e-6, 'morph v2 z');
    // 法線：rest + 0.5·deltaN 後 normalize
    assertClose(geo.normals[0], inv5, 1e-5, 'morph normal v0 x'); assertClose(geo.normals[1], 0, 1e-6); assertClose(geo.normals[2], 2 * inv5, 1e-5, 'morph normal v0 z');
    const hyp15 = Math.hypot(1, 0.5);
    assertClose(geo.normals[3], 1 / hyp15, 1e-5, 'morph normal v1 x'); assertClose(geo.normals[4], 0.5 / hyp15, 1e-5, 'morph normal v1 y');
    assertClose(geo.normals[8], 0.5 / hyp15, 1e-5, 'morph normal v2 z');
    assert(geo.bounds.min.x === 0 && geo.bounds.min.y === 1 && geo.bounds.min.z === 1 && geo.bounds.max.x === 1 && geo.bounds.max.y === 2 && geo.bounds.max.z === 1,
      `morph bounds ${JSON.stringify({ min: geo.bounds.min.toArray(), max: geo.bounds.max.toArray() })}`);
    assert(mesh.restPositions instanceof Float32Array && mesh.restPositions[7] === 1, 'restPositions captured on first call');
    // 再套用（權重改變）由 rest 重算，不累積；缺少的權重視為 0
    mesh.morphWeights = new Float32Array([0.5]);
    SKIN.applyMorphTargets(mesh);
    assertClose(geo.positions[1], 0, 1e-6, 'morph reapply y (missing weight = 0)');
    assertClose(geo.positions[2], 1, 1e-6, 'morph reapply z');
    assertClose(geo.positions[7], 1, 1e-6, 'morph reapply v2 y');
    assert(geo.bounds.min.y === 0 && geo.bounds.max.y === 1, 'bounds updated on reapply');
    // 權重歸零 → 回到 rest
    mesh.morphWeights = new Float32Array([0, 0]);
    SKIN.applyMorphTargets(mesh);
    assertClose(geo.positions[2], 0, 1e-6, 'morph zero → rest z');
    assertClose(geo.positions[7], 1, 1e-6, 'morph zero → rest y');
    assertClose(geo.normals[0], 0, 1e-6, 'morph zero → rest normal x');
    assertClose(geo.normals[2], 1, 1e-6, 'morph zero → rest normal z');
  }

  // --- morph + skin 合併 ---
  {
    const root = new S.Group('skin_morph');
    const bone = new SKIN.Bone('mb'); bone.position.set(0, 0, 5); root.add(bone);
    const geo = triGeo();
    const sm = new SKIN.SkinnedMesh(geo, null, {
      bones: [bone], inverseBindMatrices: IDENTITY(),
      skinIndices: new Uint16Array(12), skinWeights: singleWeights(0),
      morphTargets: [
        { positions: new Float32Array([0, 2, 0, 0, 2, 0, 0, 2, 0]), normals: new Float32Array([1, 0, 0, 0, 0, 0, 0, 0, 0]) },
      ],
      morphWeights: [0.5],
    });
    root.add(sm);
    assert(sm.morphTargets.length === 1 && sm.morphWeights instanceof Float32Array, 'SkinnedMesh morph fields');
    root.updateMatrixWorld();
    sm.updateSkin();
    // base = rest + 0.5·(0,2,0)，再套 bone T(0,0,5)
    assertClose(geo.positions[0], 0, 1e-6); assertClose(geo.positions[1], 1, 1e-6, 'morph+skin base y'); assertClose(geo.positions[2], 5, 1e-6, 'morph+skin bone z');
    assertClose(geo.positions[3], 1, 1e-6); assertClose(geo.positions[4], 1, 1e-6); assertClose(geo.positions[5], 5, 1e-6);
    assertClose(geo.positions[6], 0, 1e-6); assertClose(geo.positions[7], 2, 1e-6, 'morph+skin v2 y'); assertClose(geo.positions[8], 5, 1e-6);
    // 法線：rest (0,0,1) + 0.5·(1,0,0) → normalize
    assertClose(geo.normals[0], inv5, 1e-5, 'morph+skin normal v0 x');
    assertClose(geo.normals[2], 2 * inv5, 1e-5, 'morph+skin normal v0 z');
    // 重複 updateSkin 冪等（由 rest 重算）
    sm.updateSkin();
    assertClose(geo.positions[1], 1, 1e-6, 'updateSkin idempotent y'); assertClose(geo.positions[2], 5, 1e-6, 'updateSkin idempotent z');
  }

  // --- 非法輸入大聲失敗 ---
  const okBone = new SKIN.Bone('ok');
  const mkSkin = (opts = {}) => new SKIN.SkinnedMesh(triGeo(), null, {
    bones: [okBone], inverseBindMatrices: IDENTITY(),
    skinIndices: new Uint16Array(12), skinWeights: singleWeights(0),
    ...opts,
  });
  assertThrows(() => new SKIN.Bone(123), /PrismRT/, 'Bone name must be string');
  assertThrows(() => new SKIN.SkinnedMesh(null, null, {}), /PrismRT/, 'geometry required');
  assertThrows(() => mkSkin({ bones: [] }), /PrismRT/, 'at least one bone');
  assertThrows(() => mkSkin({ bones: 'nope' }), /PrismRT/, 'bones array');
  assertThrows(() => mkSkin({ bones: [{}] }), /PrismRT/, 'bone must be Object3D');
  assertThrows(() => mkSkin({ inverseBindMatrices: undefined }), /PrismRT/, 'inverseBindMatrices required');
  assertThrows(() => mkSkin({ inverseBindMatrices: new Float32Array(15) }), /PrismRT/, 'inverseBindMatrices too short');
  assertThrows(() => mkSkin({ skinIndices: new Uint16Array(8) }), /PrismRT/, 'skinIndices length');
  assertThrows(() => mkSkin({ skinIndices: new Uint16Array([0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]) }), /PrismRT/, 'joint index out of range');
  assertThrows(() => mkSkin({ skinWeights: new Float32Array(11) }), /PrismRT/, 'skinWeights length');
  assertThrows(() => mkSkin({ skinWeights: new Float32Array([1, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0]) }), /PrismRT/, 'negative weight');
  assertThrows(() => mkSkin({ bindMatrixInverse: {} }), /PrismRT/, 'bindMatrixInverse must be Mat4');
  assertThrows(() => mkSkin({ morphTargets: [{ positions: new Float32Array(3) }] }), /PrismRT/, 'morph target delta length');
  assertThrows(() => mkSkin({ morphWeights: [NaN] }), /PrismRT/, 'morphWeights finite');
  const badSkin = mkSkin();
  badSkin.skinIndices = new Uint16Array(4);
  assertThrows(() => badSkin.updateSkin(), /PrismRT/, 'updateSkin validates skinIndices length');
  assertThrows(() => SKIN.applyMorphTargets(null), /PrismRT/, 'applyMorphTargets requires mesh');
  const noTargets = new S.Mesh(triGeo(), null);
  assertThrows(() => SKIN.applyMorphTargets(noTargets), /PrismRT/, 'applyMorphTargets requires morphTargets array');
  const badMorph = new S.Mesh(triGeo(), null);
  badMorph.morphTargets = [{ positions: new Float32Array(3) }];
  badMorph.morphWeights = [1];
  assertThrows(() => SKIN.applyMorphTargets(badMorph), /PrismRT/, 'applyMorphTargets delta length');
});

test('M9: glTF（skin/morph/animation、KTX2 RGBA8、KHR_materials_*、KHR_lights_punctual、未知擴充）', async () => {
  const ktxPixels = new Uint8Array([
    255, 10, 20, 255, 30, 220, 40, 255,
    50, 60, 230, 255, 240, 230, 20, 255,
  ]);
  const glb = buildM9SceneGLB(ktxPixels);

  // --- readKtx2 直接呼叫 ---
  const ktxInfo = GLB.readKtx2(makeKTX2({ width: 2, height: 2, vkFormat: 37, pixels: ktxPixels }));
  assert(ktxInfo.width === 2 && ktxInfo.height === 2 && ktxInfo.vkFormat === 37 && ktxInfo.supercompression === 0 && ktxInfo.levelCount === 1 && ktxInfo.error === null, 'readKtx2 header');
  assert(ktxInfo.data instanceof Uint8Array && ktxInfo.data.length === 16 && ktxInfo.data[0] === 255 && ktxInfo.data[5] === 220 && ktxInfo.data[15] === 255, 'readKtx2 RGBA8 level 0 data');
  assertThrows(() => GLB.readKtx2(new Uint8Array(5)), /PrismRT/, 'readKtx2 short data');
  assertThrows(() => GLB.readKtx2(new Uint8Array(104)), /PrismRT/, 'readKtx2 bad identifier');

  // --- 主 GLB 解析（vkFormat 37 直讀，decodeKtx2 不被呼叫）---
  let directHookCalled = false;
  const res = await GLB.parseGLB(glb, {
    decodeKtx2: async () => { directHookCalled = true; return { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }; },
  });
  assert(!directHookCalled, 'uncompressed RGBA8 KTX2 decoded directly (decodeKtx2 not called)');
  const { root, atlases, materials, warnings, animations, skins, lights } = res;
  assert(root instanceof S.Group && root.name === 'M9Scene', `root group/name (${root.name})`);
  assert(root.userData.prismAtlases === atlases && root.userData.materials === materials && root.userData.animations === animations
    && root.userData.skins === skins && root.userData.lights === lights && root.userData.warnings === warnings, 'root.userData references');

  // 未知擴充 warning；已支援擴充不 warn
  assert(warnings.some((w) => /EXT_mystery_unknown/.test(w) && /Unsupported|ignored/i.test(w)), `unknown extension warning: ${warnings.join(' | ')}`);
  assert(!warnings.some((w) => /KHR_materials_|KHR_lights_punctual|KHR_texture_basisu|KTX2/.test(w)), `supported extensions must not warn: ${warnings.join(' | ')}`);

  // --- 材質（KHR_materials_*）---
  assert(materials.length === 3 && materials.map((m) => m.name).join(',') === 'GlassExt,Unlit,Glow', `materials ${materials.map((m) => m.name)}`);
  const glass = materials[0], unlit = materials[1], glow = materials[2];
  assert(glass instanceof MAT.Material && glass.doubleSided === true, 'GlassExt doubleSided');
  assertClose(glass.baseColor.x, 0.9, 1e-6, 'Glass base x'); assertClose(glass.baseColor.y, 0.95, 1e-6, 'Glass base y'); assertClose(glass.baseColor.z, 1, 1e-6, 'Glass base z');
  assertClose(glass.opacity, 1, 1e-6, 'Glass opacity'); assertClose(glass.metallic, 0.1, 1e-6, 'Glass metallic'); assertClose(glass.roughness, 0.2, 1e-6, 'Glass roughness');
  assertClose(glass.transmission, 0.85, 1e-6, 'KHR_materials_transmission');
  assertClose(glass.thickness, 0.02, 1e-6, 'KHR_materials_volume thickness');
  assertClose(glass.attenuationColor.x, 0.6, 1e-6, 'attenuationColor x'); assertClose(glass.attenuationColor.y, 0.9, 1e-6, 'attenuationColor y'); assertClose(glass.attenuationColor.z, 0.8, 1e-6, 'attenuationColor z');
  assertClose(glass.attenuationDistance, 0.5, 1e-6, 'attenuationDistance');
  assertClose(glass.ior, 1.33, 1e-6, 'KHR_materials_ior');
  assertClose(glass.clearcoat, 0.7, 1e-6, 'KHR_materials_clearcoat'); assertClose(glass.clearcoatRoughness, 0.1, 1e-6, 'clearcoatRoughness');
  assert(glass.sheen === 1, 'KHR_materials_sheen enables sheen when color non-zero');
  assertClose(glass.sheenColor.x, 0.3, 1e-6, 'sheenColor x'); assertClose(glass.sheenColor.y, 0.2, 1e-6, 'sheenColor y'); assertClose(glass.sheenColor.z, 0.1, 1e-6, 'sheenColor z');
  assertClose(glass.sheenRoughness, 0.4, 1e-6, 'sheenRoughness');
  assertClose(glass.emissiveStrength, 2.5, 1e-6, 'KHR_materials_emissive_strength');
  assertClose(glass.emissive.x, 1, 1e-6, 'emissive x'); assertClose(glass.emissive.y, 0.5, 1e-6, 'emissive y'); assertClose(glass.emissive.z, 0.25, 1e-6, 'emissive z');
  // KHR_materials_unlit → baseColor 移至 emissive、baseColor 黑、roughness 1、metallic 0
  assert(unlit.baseColor.x === 0 && unlit.baseColor.y === 0 && unlit.baseColor.z === 0, 'unlit baseColor black');
  assertClose(unlit.emissive.x, 0.2, 1e-6, 'unlit emissive x'); assertClose(unlit.emissive.y, 0.4, 1e-6, 'unlit emissive y'); assertClose(unlit.emissive.z, 0.6, 1e-6, 'unlit emissive z');
  assert(unlit.emissive.x === 0.2 && unlit.emissive.y === 0.4 && unlit.emissive.z === 0.6, 'unlit emissive == baseColorFactor');
  assertClose(unlit.roughness, 1, 1e-6, 'unlit roughness 1'); assert(unlit.metallic === 0, 'unlit metallic 0'); assertClose(unlit.emissiveStrength, 1, 1e-6, 'unlit emissiveStrength 1');
  assert(unlit.maps.albedo === null && unlit.maps.emissive === null, 'unlit has no maps');
  assertClose(glow.metallic, 0, 1e-6, 'Glow metallic'); assertClose(glow.roughness, 0.8, 1e-6, 'Glow roughness');
  assertClose(glow.emissiveStrength, 3, 1e-6, 'Glow emissiveStrength'); assertClose(glow.emissive.x, 1, 1e-6); assertClose(glow.emissive.y, 0.25, 1e-6); assertClose(glow.emissive.z, 0.5, 1e-6);

  // --- KTX2 albedo → atlas 像素逐一比對 ---
  assert(atlases && atlases.albedo, 'albedo atlas present');
  assert(atlases.normal === null && atlases.orm === null, 'unused atlases null');
  assert(glass.maps.albedo && glass.maps.albedo.tile === true, 'Glass albedo map tile=true');
  const ap = atlases.albedo.pixels;
  assert(ap && ap.data instanceof Uint8ClampedArray && ap.width > 0 && ap.height > 0, 'albedo atlas built with pixels');
  const rect = glass.maps.albedo.rect;
  assert(Array.isArray(rect) && rect.length === 4 && rect.every((v) => v >= 0 && v <= 1), `albedo rect normalized ${JSON.stringify(rect)}`);
  const ax0 = Math.round(rect[0] * ap.width), ay0 = Math.round(rect[1] * ap.height);
  const ax1 = Math.round(rect[2] * ap.width), ay1 = Math.round(rect[3] * ap.height);
  assert(ax1 - ax0 === 2 && ay1 - ay0 === 2, `KTX2 tile rect must be 2×2 (${ax1 - ax0}×${ay1 - ay0})`);
  for (let dy = 0; dy < 2; dy++) {
    for (let dx = 0; dx < 2; dx++) {
      const i = ((ay0 + dy) * ap.width + (ax0 + dx)) * 4;
      const o = (dy * 2 + dx) * 4;
      assert(ap.data[i] === ktxPixels[o] && ap.data[i + 1] === ktxPixels[o + 1] && ap.data[i + 2] === ktxPixels[o + 2] && ap.data[i + 3] === ktxPixels[o + 3],
        `KTX2 albedo pixel (${dx},${dy}) = [${ap.data[i]},${ap.data[i + 1]},${ap.data[i + 2]},${ap.data[i + 3]}] expected [${ktxPixels[o]},${ktxPixels[o + 1]},${ktxPixels[o + 2]},${ktxPixels[o + 3]}]`);
    }
  }

  // --- morph mesh 與 unlit mesh ---
  const morph = root.getObjectByName('MorphMesh');
  assert(morph instanceof S.Mesh && !(morph instanceof SKIN.SkinnedMesh), 'MorphMesh is regular Mesh');
  assert(morph.material === glow, 'MorphMesh material Glow');
  assertClose(morph.position.x, 0, 1e-6); assertClose(morph.position.y, 1, 1e-6, 'MorphMesh node translation y'); assertClose(morph.position.z, 0, 1e-6);
  assert(morph.morphTargets.length === 2, `morphTargets length ${morph.morphTargets.length}`);
  assert(Array.from(morph.morphTargets[0].positions).join(',') === '0,0,1,0,0,1,0,0,1', 'morph target 0 POSITION delta');
  assert(morph.morphTargets[0].normals === undefined, 'morph target 0 has no NORMAL delta');
  assert(Array.from(morph.morphTargets[1].positions).join(',') === '0,2,0,0,2,0,0,2,0', 'morph target 1 POSITION delta');
  assert(Array.from(morph.morphTargets[1].normals).join(',') === '0,1,0,0,1,0,0,1,0', 'morph target 1 NORMAL delta');
  assert(morph.morphWeights instanceof Float32Array && morph.morphWeights.length === 2, 'morphWeights Float32Array(2)');
  // node.weights [0.25, 0.75] 覆蓋 mesh.weights [0.5, 0.5]
  assertClose(morph.morphWeights[0], 0.25, 1e-6, 'morphWeights[0] from node.weights'); assertClose(morph.morphWeights[1], 0.75, 1e-6, 'morphWeights[1] from node.weights');
  const unlitMesh = root.getObjectByName('UnlitQuad');
  assert(unlitMesh instanceof S.Mesh && unlitMesh.material === unlit && unlitMesh.geometry.triangleCount === 1, 'UnlitQuad mesh + material');

  // --- skin：SkinnedMesh + Bone + 忽略自身變換 + ubyte/normalized 屬性 ---
  assert(skins.length === 1 && skins[0] instanceof SKIN.SkinnedMesh, 'skins[0] is SkinnedMesh');
  const skinned = skins[0];
  const joint0 = root.getObjectByName('Joint0'), joint1 = root.getObjectByName('Joint1');
  assert(skinned.name === 'Skinned' && skinned.parent === root, 'SkinnedMesh attached directly under root');
  assert(skinned.position.x === 0 && skinned.position.y === 0 && skinned.position.z === 0 && skinned.scale.x === 1 && skinned.scale.y === 1 && skinned.scale.z === 1, 'skinned mesh node transform ignored');
  assertClose(skinned.quaternion.w, 1, 1e-6, 'skinned mesh local identity quaternion');
  assert(skinned.bindMatrixInverse.equalsApprox(new M.Mat4(), 1e-6), 'bindMatrixInverse = invert(root.matrixWorld)');
  assert(skinned.bones.length === 2 && skinned.bones.every((b) => b instanceof SKIN.Bone), 'bones are Bone instances');
  assert(joint0 instanceof SKIN.Bone && joint1 instanceof SKIN.Bone, 'joint nodes created as Bone');
  assert(skinned.bones[0] === joint0 && skinned.bones[1] === joint1, 'bones reference hierarchy joints');
  assert(joint0.children.includes(joint1), 'Joint1 child of Joint0');
  assertClose(joint0.position.x, 1, 1e-6, 'Joint0 rest x'); assertClose(joint1.position.x, 2, 1e-6, 'Joint1 rest x');
  assert(skinned.inverseBindMatrices.length === 32 && skinned.inverseBindMatrices[12] === -1 && skinned.inverseBindMatrices[28] === -3, 'inverseBindMatrices loaded');
  assert(skinned.skinIndices instanceof Uint32Array && Array.from(skinned.skinIndices).join(',') === '0,0,0,0,1,0,0,0,0,1,0,0', 'JOINTS_0 ubyte → Uint32Array');
  assert(skinned.skinWeights instanceof Float32Array && skinned.skinWeights.length === 12, 'skinWeights Float32Array');
  assertClose(skinned.skinWeights[0], 1, 1e-6, 'normalized ubyte weight 255 → 1');
  assertClose(skinned.skinWeights[8], 128 / 255, 1e-6, 'normalized ubyte weight 128'); assertClose(skinned.skinWeights[9], 127 / 255, 1e-6, 'normalized ubyte weight 127');
  // rest pose（綁定姿勢）：updateSkin 後幾何不變
  root.updateMatrixWorld();
  skinned.updateSkin();
  assert(Array.from(skinned.geometry.positions).every((v, i) => Math.abs(v - [0, 0, 0, 1, 0, 0, 0, 1, 0][i]) < 1e-6), `rest pose skin unchanged: ${Array.from(skinned.geometry.positions)}`);

  // --- 動畫 clip ---
  assert(animations.length === 1 && animations[0] instanceof ANIM.AnimationClip, 'animations[0] is AnimationClip');
  const clip = animations[0];
  assert(clip.name === 'Take' && clip.duration === 2 && clip.tracks.length === 4, `clip ${clip.name} dur ${clip.duration} tracks ${clip.tracks.length}`);
  const sigs = clip.tracks.map((t) => `${t.type}:${t.interpolation}:${t.target.name}`).sort().join('|');
  assert(sigs === 'translation:CUBICSPLINE:MorphMesh|translation:LINEAR:Joint0|translation:LINEAR:Joint1|weights:LINEAR:MorphMesh', `track targets/interpolations: ${sigs}`);
  const trackCubic = clip.tracks.find((t) => t.type === 'translation' && t.interpolation === 'CUBICSPLINE');
  assert(trackCubic.target === morph && trackCubic.values.length === 18, 'CUBICSPLINE track values 3× per key');

  // --- AnimationMixer 播放 → 骨骼/網格行動 + updateSkin 改變幾何 ---
  const mixer = new ANIM.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  assert(mixer.update(1) === true && action.time === 1, 'mixer update(1)');
  // LINEAR：Joint0 x 1→2 中點 1.5；Joint1 (2,0)→(2,4) 中點 (2,2)
  assertClose(joint0.position.x, 1.5, 1e-6, 'Joint0 animated x'); assertClose(joint0.position.y, 0, 1e-6, 'Joint0 animated y');
  assertClose(joint1.position.x, 2, 1e-6, 'Joint1 animated x'); assertClose(joint1.position.y, 2, 1e-6, 'Joint1 animated y');
  // CUBICSPLINE：0.5·(0,1,0) + 0.25·(1,0,0) + 0.5·(4,1,0) = (2.25, 1, 0)
  assertClose(morph.position.x, 2.25, 1e-5, 'MorphMesh Hermite x'); assertClose(morph.position.y, 1, 1e-6, 'MorphMesh Hermite y'); assertClose(morph.position.z, 0, 1e-6, 'MorphMesh Hermite z');
  // weights LINEAR：[0.25,0.75] → [0.5,0] 中點 [0.375,0.375]
  assertClose(morph.morphWeights[0], 0.375, 1e-6, 'animated morphWeight 0'); assertClose(morph.morphWeights[1], 0.375, 1e-6, 'animated morphWeight 1');
  root.updateMatrixWorld();
  skinned.updateSkin();
  // J0 = T(1.5,0,0)·T(-1,0,0) = T(0.5,0,0)；J1 = T(3.5,2,0)·T(-3,0,0) = T(0.5,2,0)
  const w1 = 127 / 255;
  assertClose(skinned.geometry.positions[0], 0.5, 1e-5, 'skinned v0 x moved from 0'); assertClose(skinned.geometry.positions[1], 0, 1e-5, 'skinned v0 y'); assertClose(skinned.geometry.positions[2], 0, 1e-5, 'skinned v0 z');
  assertClose(skinned.geometry.positions[3], 1.5, 1e-5, 'skinned v1 x'); assertClose(skinned.geometry.positions[4], 2, 1e-5, 'skinned v1 y'); assertClose(skinned.geometry.positions[5], 0, 1e-5, 'skinned v1 z');
  assertClose(skinned.geometry.positions[6], 0.5, 1e-5, 'skinned v2 x'); assertClose(skinned.geometry.positions[7], 1 + 2 * w1, 1e-5, 'skinned v2 blended y'); assertClose(skinned.geometry.positions[8], 0, 1e-5, 'skinned v2 z');
  // 對 morph mesh 套用 morph target（weights 0.375/0.375）
  SKIN.applyMorphTargets(morph);
  assertClose(morph.geometry.positions[1], 0.75, 1e-5, 'Morphed Geometry v0 y'); assertClose(morph.geometry.positions[2], 0.375, 1e-5, 'Morphed Geometry v0 z');
  assertClose(morph.geometry.positions[7], 1.75, 1e-5, 'Morphed Geometry v2 y');
  assert(morph.geometry.bounds && Math.abs(morph.geometry.bounds.min.z - 0.375) < 1e-5 && Math.abs(morph.geometry.bounds.max.y - 1.75) < 1e-5, 'morphed bounds recomputed');

  // --- KHR_lights_punctual：方向沿節點世界 -Z ---
  assert(lights.length === 2 && lights.every((l) => l instanceof S.Light), 'lights are Light instances');
  const sun = lights.find((l) => l.type === 'directional'), spot = lights.find((l) => l.type === 'spot');
  assert(sun && spot, 'directional + spot lights');
  const sunNode = root.getObjectByName('SunNode'), spotNode = root.getObjectByName('SpotNode');
  assert(sunNode && sunNode.children.includes(sun), 'directional light attached to SunNode');
  assert(spotNode && spotNode.children.includes(spot), 'spot light attached to SpotNode');
  root.updateMatrixWorld();
  assert(sun.name === 'Sun' && Math.abs(sun.intensity - 3) < 1e-6, 'sun name/intensity');
  assertClose(sun.color.x, 1, 1e-6); assertClose(sun.color.y, 0.95, 1e-6); assertClose(sun.color.z, 0.9, 1e-6);
  const sunDir = sun.getDirection(new M.Vec3());
  assertClose(sunDir.x, 0, 1e-5, 'sun dir x'); assertClose(sunDir.y, -1, 1e-5, 'sun dir y (node world -Z)'); assertClose(sunDir.z, 0, 1e-5, 'sun dir z');
  assertClose(sun.direction.y, -1, 1e-5, 'sun.direction cached world -Z');
  assert(spot.name === 'Spot' && Math.abs(spot.intensity - 10) < 1e-6 && Math.abs(spot.range - 8) < 1e-6, 'spot name/intensity/range');
  assertClose(spot.color.x, 0.2, 1e-6); assertClose(spot.color.y, 0.4, 1e-6); assertClose(spot.color.z, 1, 1e-6);
  assertClose(spot.angle, 30, 1e-4, 'spot angle = outerConeAngle rad → deg');
  assertClose(spot.penumbra, 0.5, 1e-6, 'spot penumbra = 1 − inner/outer');
  const spotDir = spot.getDirection(new M.Vec3());
  assertClose(spotDir.x, -1, 1e-5, 'spot dir x (node world -Z)'); assertClose(spotDir.y, 0, 1e-5, 'spot dir y'); assertClose(spotDir.z, 0, 1e-5, 'spot dir z');

  // --- 不支援的 KTX2（vkFormat 0 + supercompression 1）：無 hook → warning；有 hook → 委派 ---
  const badKtx = makeKTX2({ width: 2, height: 2, vkFormat: 0, pixels: new Uint8Array(16), supercompression: 1 });
  const badInfo = GLB.readKtx2(badKtx);
  assert(badInfo.data === null && badInfo.error === null && badInfo.vkFormat === 0 && badInfo.supercompression === 1 && badInfo.levelByteLength === 16, 'readKtx2 unsupported format → data null');
  const badGlb = buildMinimalKtxGLB(badKtx);
  const badNoHook = await GLB.parseGLB(badGlb);
  assert(badNoHook.warnings.length >= 1 && badNoHook.warnings.some((w) => /KTX2/.test(w) && /vkFormat 0/.test(w) && /skipped/.test(w)), `KTX2 unsupported warning: ${badNoHook.warnings.join(' | ')}`);
  assert(badNoHook.atlases === null && badNoHook.materials[0].maps.albedo === null, 'unsupported KTX2 skipped without hook');
  assert(badNoHook.root.getObjectByName('Quad') instanceof S.Mesh, 'geometry still parsed without KTX2');
  const hookPixels = new Uint8Array([9, 8, 7, 255, 6, 5, 4, 255, 3, 2, 1, 255, 200, 150, 100, 255]);
  const hookCalls = [];
  const badHooked = await GLB.parseGLB(badGlb, {
    decodeKtx2: async (bytes, info) => {
      hookCalls.push({ bytes, info });
      return { width: 2, height: 2, data: hookPixels };
    },
  });
  assert(hookCalls.length === 1, `decodeKtx2 called once (got ${hookCalls.length})`);
  assert(hookCalls[0].bytes instanceof Uint8Array && hookCalls[0].bytes.length === badKtx.length && hookCalls[0].bytes[0] === 0xab && hookCalls[0].bytes[1] === 0x4b, 'decodeKtx2 receives raw KTX2 bytes');
  assert(hookCalls[0].info.width === 2 && hookCalls[0].info.height === 2 && hookCalls[0].info.vkFormat === 0, `decodeKtx2 info ${JSON.stringify(hookCalls[0].info)}`);
  assert(badHooked.warnings.length === 0, `no warnings with decodeKtx2 hook: ${badHooked.warnings.join(' | ')}`);
  assert(badHooked.materials[0].maps.albedo && badHooked.atlases && badHooked.atlases.albedo, 'decodeKtx2 result packed into albedo atlas');
  const hp = badHooked.atlases.albedo.pixels, hr = badHooked.materials[0].maps.albedo.rect;
  const hx = Math.round(hr[0] * hp.width), hy = Math.round(hr[1] * hp.height);
  const hookOut = [];
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const i = ((hy + dy) * hp.width + (hx + dx)) * 4;
    hookOut.push(hp.data[i], hp.data[i + 1], hp.data[i + 2], hp.data[i + 3]);
  }
  assert(hookOut.join(',') === Array.from(hookPixels).join(','), 'decodeKtx2 pixels copied to atlas');
  // vkFormat 37 但 supercompression ≠ 0 → 亦無法直讀（warning）
  const scKtx = makeKTX2({ width: 2, height: 2, vkFormat: 37, pixels: new Uint8Array(16), supercompression: 2 });
  const scRes = await GLB.parseGLB(buildMinimalKtxGLB(scKtx));
  assert(scRes.atlases === null && scRes.warnings.some((w) => /supercompressionScheme 2/.test(w) && /KTX2/.test(w)), `supercompressed KTX2 warning: ${scRes.warnings.join(' | ')}`);

  // --- loadGLB：root.userData 掛載 M9 欄位（animations / skins / lights / atlases / warnings）---
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => glb.slice(0) });
  try {
    const g = await GLB.loadGLB('http://example.test/m9.glb');
    assert(g instanceof S.Group, 'loadGLB returns root Group');
    assert(Array.isArray(g.userData.animations) && g.userData.animations.length === 1 && g.userData.animations[0] instanceof ANIM.AnimationClip, 'loadGLB userData.animations');
    assert(Array.isArray(g.userData.skins) && g.userData.skins.length === 1 && g.userData.skins[0] instanceof SKIN.SkinnedMesh, 'loadGLB userData.skins');
    assert(Array.isArray(g.userData.lights) && g.userData.lights.length === 2 && g.userData.lights.every((l) => l instanceof S.Light), 'loadGLB userData.lights');
    assert(g.userData.prismAtlases && g.userData.prismAtlases.albedo && g.userData.prismAtlases.albedo.pixels, 'loadGLB userData.prismAtlases');
    assert(Array.isArray(g.userData.warnings) && g.userData.warnings.some((w) => /EXT_mystery_unknown/.test(w)), 'loadGLB userData.warnings');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('M9: OBJ 貼圖（map_Kd/Ke/Bump/Ns、textureRequests、loadTexture、無解碼器 warning）', async () => {
  const objText = [
    '# textured panel',
    'mtllib materials/panel.mtl',
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0',
    'vt 0 0', 'vt 1 0', 'vt 0 1',
    'vn 0 0 1',
    'o Panel', 'usemtl Textured',
    'f 1/1/1 2/2/1 3/3/1',
  ].join('\n');
  const mtlText = [
    'newmtl Textured',
    'Kd 0.8 0.2 0.1',
    'map_Kd -s 1 1 1 -o 0 0 0 textures/color.png',
    'map_Ke glow.png',
    'map_Bump -bm 2.0 textures/bump.png',
    'map_Ns -s 1 1 1 textures/rough.png',
    'map_d alpha.png',
    'strange_option 1',
  ].join('\n');

  // --- parseMTL：4 個支援的 map → textures；map_d / 未知指令 → warnings ---
  const mtlRes = OBJ.parseMTL(mtlText);
  const tex = mtlRes.textures.get('Textured');
  assert(tex && tex.albedo === 'textures/color.png' && tex.emissive === 'glow.png' && tex.normal === 'textures/bump.png' && tex.roughness === 'textures/rough.png',
    `parseMTL textures: ${JSON.stringify(tex)}`);
  assert(mtlRes.warnings.some((w) => /unsupported MTL texture map "map_d"/.test(w)), `map_d warning: ${mtlRes.warnings.join(' | ')}`);
  assert(mtlRes.warnings.some((w) => /strange_option/.test(w)), 'unknown MTL directive warning');
  assert(!mtlRes.warnings.some((w) => /map_Kd|map_Ke|map_Bump|map_Ns/.test(w)), 'supported maps must not warn');
  const aliasRes = OBJ.parseMTL('newmtl Alt\nmap_Pr pr.png\nbump b.png\nmap_Kd -clamp on color.png');
  assert(aliasRes.textures.get('Alt').roughness === 'pr.png' && aliasRes.textures.get('Alt').normal === 'b.png' && aliasRes.textures.get('Alt').albedo === 'color.png', 'map_Pr / bump / map_Kd options parsing');
  assert(OBJ.parseMTL('newmtl Plain\nKd 0.5 0.5 0.5').textures.size === 0, 'no textures when no map directive');
  assertThrows(() => OBJ.parseMTL('newmtl X\nmap_Kd -s 1 1 1'), /PrismRT/, 'map directive with only options throws');
  assertThrows(() => OBJ.parseMTL('map_Kd orphan.png'), /PrismRT/, 'directive before newmtl throws');

  // --- parseOBJ：textureRequests 4 筆（僅使用到的材質），warnings 含不支援 map ---
  const parsed = OBJ.parseOBJ(objText, { mtlText });
  assert(parsed.root instanceof S.Group && parsed.root.children.length === 1, 'one mesh bucket');
  const panel = parsed.root.children[0];
  assert(panel.name === 'Panel' && panel.material === parsed.materials[0] && panel.geometry.triangleCount === 1, 'panel mesh + material');
  assert(parsed.textureRequests.length === 4, `textureRequests ${parsed.textureRequests.length}`);
  const byKind = Object.fromEntries(parsed.textureRequests.map((r) => [r.kind, r]));
  assert(byKind.albedo && byKind.albedo.path === 'textures/color.png', 'albedo request path');
  assert(byKind.emissive && byKind.emissive.path === 'glow.png', 'emissive request path');
  assert(byKind.normal && byKind.normal.path === 'textures/bump.png', 'normal request path');
  assert(byKind.roughness && byKind.roughness.path === 'textures/rough.png', 'roughness request path');
  assert(parsed.textureRequests.every((r) => r.material === parsed.materials[0]), 'requests reference used material instance');
  assert(parsed.root.userData.textureRequests === parsed.textureRequests, 'root.userData.textureRequests');
  assert(parsed.warnings.some((w) => /map_d/.test(w) && /unsupported MTL texture map/.test(w)), `unsupported map warning in parseOBJ: ${parsed.warnings.join(' | ')}`);
  assert(parsed.materials[0].maps.albedo === null && parsed.materials[0].maps.emissive === null && parsed.materials[0].maps.normal === null && parsed.materials[0].maps.orm === null, 'parseOBJ does not decode textures');
  // 未被 usemtl 使用的材質不產生貼圖請求
  const unused = OBJ.parseOBJ(objText, { mtlText: `${mtlText}\nnewmtl Unused\nmap_Kd unused.png\nmap_Ke unused_e.png` });
  assert(unused.textureRequests.length === 4, `unused material maps must not be requested (${unused.textureRequests.length})`);

  // --- loadOBJ：loadTexture stub（不網路抓貼圖）+ 相對 URL 解析 ---
  const images = {
    'textures/color.png': new Uint8Array([200, 10, 20, 255, 30, 40, 210, 255, 60, 70, 80, 255, 250, 240, 230, 255]),
    'glow.png': new Uint8Array([10, 220, 30, 255, 20, 210, 40, 255, 30, 200, 50, 255, 40, 190, 60, 255]),
    'textures/bump.png': new Uint8Array([128, 128, 255, 255, 120, 130, 250, 255, 130, 120, 240, 255, 100, 140, 220, 255]),
    'textures/rough.png': new Uint8Array([102, 102, 102, 255, 153, 153, 153, 255, 51, 51, 51, 255, 204, 204, 204, 255]),
  };
  const tilePixels = (atlasInst, mapRect) => {
    const px = atlasInst.pixels;
    const x0 = Math.round(mapRect[0] * px.width), y0 = Math.round(mapRect[1] * px.height);
    const w = Math.round((mapRect[2] - mapRect[0]) * px.width), h = Math.round((mapRect[3] - mapRect[1]) * px.height);
    assert(w === 2 && h === 2, `tile size ${w}×${h} (expected 2×2)`);
    const out = [];
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
      const i = ((y0 + dy) * px.width + (x0 + dx)) * 4;
      out.push(px.data[i], px.data[i + 1], px.data[i + 2], px.data[i + 3]);
    }
    return out;
  };
  const origFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.endsWith('.mtl')) return { ok: true, status: 200, text: async () => mtlText };
    if (u.endsWith('.png')) throw new Error(`unexpected network texture fetch: ${u}`);
    return { ok: true, status: 200, text: async () => objText };
  };
  try {
    const loadCalls = [];
    const root = await OBJ.loadOBJ('models/panel.obj', {
      loadTexture: async (path, kind) => {
        loadCalls.push([path, kind]);
        return { width: 2, height: 2, data: images[path] };
      },
    });
    // 相對 URL 以 http://localhost/（Node 無 location）為基準解析；貼圖不經 fetch
    assert(fetched.length === 2 && fetched[0] === 'http://localhost/models/panel.obj' && fetched[1] === 'http://localhost/models/materials/panel.mtl', `resolved fetch URLs: ${JSON.stringify(fetched)}`);
    assert(!fetched.some((u) => /\.png$/.test(u)), 'loadTexture stub bypasses texture fetch');
    assert(loadCalls.length === 4, `loadTexture called 4 times (got ${loadCalls.length})`);
    for (const [p, k] of [['textures/color.png', 'albedo'], ['glow.png', 'emissive'], ['textures/bump.png', 'normal'], ['textures/rough.png', 'roughness']]) {
      assert(loadCalls.some(([cp, ck]) => cp === p && ck === k), `loadTexture(${p}, ${k}) called`);
    }
    assert(root instanceof S.Group && root.children[0].material === root.userData.materials[0], 'loadOBJ root/material');
    const mat = root.userData.materials[0];
    // albedo / emissive / normal / orm（map_Ns → ORM）皆有 rect 與 tile 旗標
    for (const key of ['albedo', 'emissive', 'normal', 'orm']) {
      const m = mat.maps[key];
      assert(m && Array.isArray(m.rect) && m.rect.length === 4 && m.rect.every((v) => Number.isFinite(v) && v >= 0 && v <= 1), `${key} map rect ${JSON.stringify(m)}`);
      assert(m.rect[2] > m.rect[0] && m.rect[3] > m.rect[1], `${key} rect non-empty`);
      assert(m.tile === true, `${key} tile=true`);
    }
    assert(mat.maps.roughness === undefined, 'map_Ns stored as orm (Material maps keys: albedo/normal/orm/emissive)');
    const atl = root.userData.prismAtlases;
    assert(atl && atl.albedo && atl.normal && atl.orm, 'root.userData.prismAtlases has albedo/normal/orm');
    for (const role of ['albedo', 'normal', 'orm']) {
      assert(atl[role].isBuilt && atl[role].pixels && atl[role].pixels.width > 0 && atl[role].pixels.height > 0 && atl[role].pixels.data instanceof Uint8ClampedArray, `${role} atlas built with pixels`);
    }
    assert(tilePixels(atl.albedo, mat.maps.albedo.rect).join(',') === Array.from(images['textures/color.png']).join(','), 'albedo tile pixels');
    assert(tilePixels(atl.albedo, mat.maps.emissive.rect).join(',') === Array.from(images['glow.png']).join(','), 'emissive tile pixels (packed in albedo atlas)');
    assert(tilePixels(atl.normal, mat.maps.normal.rect).join(',') === Array.from(images['textures/bump.png']).join(','), 'normal tile pixels');
    // roughness → ORM：R=255（無 AO）、G=亮度、B=0（無金屬）、A=255
    const ormPx = tilePixels(atl.orm, mat.maps.orm.rect);
    const lum = [102, 153, 51, 204];
    for (let p = 0; p < 4; p++) {
      assert(ormPx[p * 4] === 255 && ormPx[p * 4 + 1] === lum[p] && ormPx[p * 4 + 2] === 0 && ormPx[p * 4 + 3] === 255,
        `ORM pixel ${p} = [${ormPx.slice(p * 4, p * 4 + 4)}] expected [255,${lum[p]},0,255]`);
    }
    assert(root.userData.warnings.some((w) => /map_d/.test(w)), 'loadOBJ keeps MTL warnings');
    assert(!root.userData.warnings.some((w) => /decode|skipped|failed/i.test(w)), `no texture failure warnings: ${root.userData.warnings.join(' | ')}`);

    // --- Node 無解碼器（無 loadTexture / decodeImage）→ warning + maps 缺席 ---
    fetched.length = 0;
    const rootNoDec = await OBJ.loadOBJ('models/panel.obj');
    assert(rootNoDec.userData.prismAtlases === null, 'no atlases without decoder');
    const matNoDec = rootNoDec.userData.materials[0];
    assert(matNoDec.maps.albedo === null && matNoDec.maps.emissive === null && matNoDec.maps.normal === null && matNoDec.maps.orm === null, 'maps absent without decoder');
    const noDecWarnings = rootNoDec.userData.warnings.filter((w) => /no decoder/i.test(w));
    assert(noDecWarnings.length === 4 && noDecWarnings.some((w) => /textures\/color\.png/.test(w)), `no decoder warnings: ${rootNoDec.userData.warnings.join(' | ')}`);
    assert(!fetched.some((u) => /\.png$/.test(u)), 'no texture fetch when decoder unavailable');
    assert(fetched.length === 2, `only OBJ + MTL fetched (got ${JSON.stringify(fetched)})`);

    // --- 非法 options 大聲失敗 ---
    const rejects = async (fn, pattern, msg) => {
      let err = null;
      try { await fn(); } catch (e) { err = e; }
      assert(err && pattern.test(String(err.message)), `${msg}: expected reject ${pattern}, got ${err ? err.message : 'resolved'}`);
    };
    await rejects(() => OBJ.loadOBJ('models/panel.obj', { loadTexture: 'nope' }), /PrismRT/, 'invalid loadTexture option');
    await rejects(() => OBJ.loadOBJ('models/panel.obj', { decodeImage: 42 }), /PrismRT/, 'invalid decodeImage option');
    await rejects(() => OBJ.loadOBJ(''), /PrismRT/, 'empty url');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('M9: exportGLB round-trip（TRS 階層、材質擴充、KHR 燈光、InstancedMesh、動畫）', async () => {
  // --- 建構來源場景 ---
  const root = new S.Group('export_root');
  const pivot = new S.Group('Pivot');
  pivot.position.set(1.5, -2, 3);
  pivot.quaternion.setFromEuler(0.3, 0.7, -0.2, 'XYZ').normalize();
  pivot.scale.set(1.5, 2, 0.5);
  root.add(pivot);

  const geo = new GEO.Geometry({
    name: 'UniqueQuad',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0.5]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 1, 2, 2, 1, 3]),
  });
  const fancy = new MAT.Material({
    name: 'Fancy', baseColor: [0.2, 0.4, 0.6], opacity: 1, metallic: 0.7, roughness: 0.3,
    emissive: [0.1, 0.2, 0.3], emissiveStrength: 2.0,
    transmission: 0.6, thickness: 0.05, attenuationColor: [0.7, 0.8, 0.9], attenuationDistance: 0.4,
    ior: 1.33, clearcoat: 0.8, clearcoatRoughness: 0.15,
    sheen: 0.4, sheenColor: [0.5, 0.6, 0.7], sheenRoughness: 0.25, doubleSided: true,
  });
  const childMesh = new S.Mesh(geo, fancy, { name: 'ChildMesh' });
  childMesh.position.set(0, 0.5, 0);
  pivot.add(childMesh);

  const sun = new S.Light('directional', { name: 'Sun', color: [1, 0.9, 0.8], intensity: 2.5 });
  sun.setDirection(new M.Vec3(0.3, -0.8, -0.5));
  root.add(sun);

  const instGeo = new GEO.Geometry({
    name: 'InstTri',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  });
  const blendMat = new MAT.Material({ name: 'BlendMat', baseColor: [0.1, 0.9, 0.8], opacity: 0.5, metallic: 0, roughness: 0.25, doubleSided: false });
  const q90y = new M.Quat(0, Math.SQRT1_2, 0, Math.SQRT1_2);
  const inst = new S.InstancedMesh(instGeo, blendMat, [
    { position: new M.Vec3(2, 0, 0), quaternion: new M.Quat(), scale: new M.Vec3(1, 1, 1) },
    { position: new M.Vec3(-1, 4, 1), quaternion: q90y, scale: new M.Vec3(2, 2, 2) },
  ], { name: 'Instances' });
  root.add(inst);

  const clip = new ANIM.AnimationClip({
    name: 'Take',
    tracks: [
      { type: 'translation', target: childMesh, times: [0, 1], values: [0, 0, 0, 1, 2, 3], interpolation: 'LINEAR' },
      { type: 'rotation', target: 'Pivot', times: [0, 1], values: [0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2], interpolation: 'LINEAR' },
    ],
  });

  root.updateMatrixWorld();
  const origPivotWorld = pivot.matrixWorld.clone();
  const origChildWorld = childMesh.matrixWorld.clone();
  const origInstMats = [inst.getMatrixAt(0), inst.getMatrixAt(1)];
  const origSunDir = sun.getDirection(new M.Vec3());

  // --- 匯出：GLB 標頭 / chunk 對齊 / JSON 內容 ---
  const buf = EXPORT.exportGLB(root, { animations: [clip] });
  assert(buf instanceof ArrayBuffer, 'exportGLB returns ArrayBuffer');
  assert(buf.byteLength % 4 === 0, `GLB byteLength ${buf.byteLength} must be 4-byte aligned`);
  const dv = new DataView(buf);
  assert(dv.getUint32(0, true) === 0x46546C67, 'GLB magic glTF');
  assert(dv.getUint32(4, true) === 2, 'GLB version 2');
  assert(dv.getUint32(8, true) === buf.byteLength, 'GLB total length field');
  const jsonLen = dv.getUint32(12, true);
  assert(jsonLen % 4 === 0 && dv.getUint32(16, true) === 0x4E4F534A, 'JSON chunk type + 4-byte alignment');
  const binHeader = 20 + jsonLen;
  const binLen = dv.getUint32(binHeader, true);
  assert(binLen % 4 === 0 && dv.getUint32(binHeader + 4, true) === 0x004E4942, 'BIN chunk type + 4-byte alignment');
  assert(binHeader + 8 + binLen === buf.byteLength, 'chunk lengths sum to file length');
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  assert(json.asset && json.asset.version === '2.0' && json.asset.generator === 'PrismRT', 'asset metadata');
  assert(json.buffers.length === 1 && json.buffers[0].byteLength === binLen, 'buffer byteLength === BIN chunk length');
  for (const bv of json.bufferViews) {
    assert(bv.byteOffset % 4 === 0, `bufferView offset ${bv.byteOffset} 4-byte aligned`);
    assert(bv.byteOffset + bv.byteLength <= binLen, `bufferView [${bv.byteOffset},${bv.byteOffset + bv.byteLength}) in BIN range`);
  }
  const childMeshJson = json.meshes.find((m) => m.name === 'ChildMesh');
  assert(childMeshJson && childMeshJson.primitives.length === 1, 'exported ChildMesh');
  const primJson = childMeshJson.primitives[0];
  assert(primJson.attributes.POSITION !== undefined && primJson.attributes.NORMAL !== undefined && primJson.attributes.TEXCOORD_0 !== undefined && primJson.indices !== undefined, 'primitive attributes');
  const posAccJson = json.accessors[primJson.attributes.POSITION];
  assert(Array.isArray(posAccJson.min) && posAccJson.min.length === 3 && Array.isArray(posAccJson.max) && posAccJson.max.length === 3, 'POSITION accessor min/max');
  assert(posAccJson.min.join(',') === '0,0,0' && posAccJson.max.join(',') === '1,1,0.5', `POSITION min/max ${posAccJson.min} / ${posAccJson.max}`);
  for (const ext of ['KHR_lights_punctual', 'KHR_materials_transmission', 'KHR_materials_volume', 'KHR_materials_ior', 'KHR_materials_clearcoat', 'KHR_materials_sheen', 'KHR_materials_emissive_strength']) {
    assert(Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes(ext), `extensionsUsed includes ${ext}`);
  }
  const fancyJson = json.materials.find((m) => m.name === 'Fancy');
  assert(fancyJson && fancyJson.alphaMode === 'OPAQUE' && fancyJson.doubleSided === true, 'Fancy JSON alphaMode/doubleSided');
  assertClose(fancyJson.extensions.KHR_materials_transmission.transmissionFactor, 0.6, 1e-6, 'JSON transmissionFactor');
  assertClose(fancyJson.extensions.KHR_materials_volume.thicknessFactor, 0.05, 1e-6, 'JSON thicknessFactor');
  assertClose(fancyJson.extensions.KHR_materials_ior.ior, 1.33, 1e-6, 'JSON ior');
  assertClose(fancyJson.extensions.KHR_materials_clearcoat.clearcoatFactor, 0.8, 1e-6, 'JSON clearcoatFactor');
  assertClose(fancyJson.extensions.KHR_materials_sheen.sheenRoughnessFactor, 0.25, 1e-6, 'JSON sheenRoughnessFactor');
  assert(fancyJson.extensions.KHR_materials_emissive_strength.emissiveStrength === 2, 'JSON emissiveStrength');
  const blendJson = json.materials.find((m) => m.name === 'BlendMat');
  assert(blendJson && blendJson.alphaMode === 'BLEND' && blendJson.pbrMetallicRoughness.baseColorFactor[3] === 0.5, 'BlendMat JSON alphaMode BLEND');
  assert(json.extensions && json.extensions.KHR_lights_punctual && json.extensions.KHR_lights_punctual.lights.length === 1, 'JSON KHR_lights_punctual');
  const lightJson = json.extensions.KHR_lights_punctual.lights[0];
  assert(lightJson.type === 'directional' && lightJson.intensity === 2.5, 'JSON light entry');
  const childNodeIdx = json.nodes.findIndex((n) => n.name === 'ChildMesh');
  assert(childNodeIdx >= 0, 'ChildMesh node exported');
  assert(json.animations && json.animations.length === 1 && json.animations[0].name === 'Take', 'JSON animations');
  assert(json.animations[0].channels.some((ch) => ch.target.node === childNodeIdx && ch.target.path === 'translation'), 'JSON channel targets ChildMesh node');

  // --- parseGLB 回讀 ---
  const res = await GLB.parseGLB(buf);
  assert(res.warnings.length === 0, `round-trip warnings must be empty: ${res.warnings.join(' | ')}`);
  const pr = res.root;
  pr.updateMatrixWorld();
  assert(pr instanceof S.Group, 'parsed root Group');
  const parsedPivot = pr.getObjectByName('Pivot');
  const parsedChild = pr.getObjectByName('ChildMesh');
  assert(parsedPivot instanceof S.Group && parsedPivot.name === 'Pivot', 'Pivot Group restored');
  assert(parsedChild instanceof S.Mesh && parsedChild.name === 'ChildMesh', 'ChildMesh Mesh restored');
  assert(parsedPivot.parent && parsedPivot.parent.name === 'export_root' && parsedChild.parent === parsedPivot, 'hierarchy restored (export_root → Pivot → ChildMesh)');
  // TRS 階層
  assertClose(parsedPivot.position.x, 1.5, 1e-5, 'Pivot x'); assertClose(parsedPivot.position.y, -2, 1e-5, 'Pivot y'); assertClose(parsedPivot.position.z, 3, 1e-5, 'Pivot z');
  assert(parsedPivot.quaternion.equals(pivot.quaternion, 1e-5), `Pivot quaternion ${parsedPivot.quaternion.toArray()} vs ${pivot.quaternion.toArray()}`);
  assertClose(parsedPivot.scale.x, 1.5, 1e-5, 'Pivot scale x'); assertClose(parsedPivot.scale.y, 2, 1e-5, 'Pivot scale y'); assertClose(parsedPivot.scale.z, 0.5, 1e-5, 'Pivot scale z');
  assertClose(parsedChild.position.x, 0, 1e-6, 'ChildMesh x'); assertClose(parsedChild.position.y, 0.5, 1e-6, 'ChildMesh y'); assertClose(parsedChild.position.z, 0, 1e-6, 'ChildMesh z');
  assert(parsedPivot.matrixWorld.equalsApprox(origPivotWorld, 1e-4), 'Pivot world matrix matches original');
  assert(parsedChild.matrixWorld.equalsApprox(origChildWorld, 1e-4), 'ChildMesh world matrix matches original');
  // 幾何
  assert(parsedChild.geometry.vertexCount === 4 && parsedChild.geometry.triangleCount === 2, `vertex/triangle counts ${parsedChild.geometry.vertexCount}/${parsedChild.geometry.triangleCount}`);
  for (let i = 0; i < geo.positions.length; i++) assertClose(parsedChild.geometry.positions[i], geo.positions[i], 1e-6, `position[${i}]`);
  for (let i = 0; i < geo.normals.length; i++) assertClose(parsedChild.geometry.normals[i], geo.normals[i], 1e-6, `normal[${i}]`);
  for (let i = 0; i < geo.uvs.length; i++) assertClose(parsedChild.geometry.uvs[i], geo.uvs[i], 1e-6, `uv[${i}]`);
  assert(Array.from(parsedChild.geometry.indices).join(',') === '0,1,2,2,1,3', 'indices restored');
  // 材質參數
  assert(res.materials.length === 2, `materials ${res.materials.length}`);
  const fancyP = res.materials.find((m) => m.name === 'Fancy'), blendP = res.materials.find((m) => m.name === 'BlendMat');
  assert(fancyP && blendP && parsedChild.material === fancyP, 'materials restored + mesh material identity');
  assertClose(fancyP.baseColor.x, 0.2, 1e-6, 'Fancy base x'); assertClose(fancyP.baseColor.y, 0.4, 1e-6, 'Fancy base y'); assertClose(fancyP.baseColor.z, 0.6, 1e-6, 'Fancy base z');
  assertClose(fancyP.opacity, 1, 1e-6, 'Fancy opacity'); assertClose(fancyP.metallic, 0.7, 1e-6, 'Fancy metallic'); assertClose(fancyP.roughness, 0.3, 1e-6, 'Fancy roughness');
  assertClose(fancyP.emissive.x, 0.1, 1e-6, 'Fancy emissive x'); assertClose(fancyP.emissive.y, 0.2, 1e-6, 'Fancy emissive y'); assertClose(fancyP.emissive.z, 0.3, 1e-6, 'Fancy emissive z');
  assertClose(fancyP.emissiveStrength, 2, 1e-6, 'Fancy emissiveStrength');
  assertClose(fancyP.transmission, 0.6, 1e-6, 'Fancy transmission'); assertClose(fancyP.thickness, 0.05, 1e-6, 'Fancy thickness');
  assertClose(fancyP.attenuationColor.x, 0.7, 1e-6, 'Fancy attenuationColor x'); assertClose(fancyP.attenuationColor.y, 0.8, 1e-6, 'Fancy attenuationColor y'); assertClose(fancyP.attenuationColor.z, 0.9, 1e-6, 'Fancy attenuationColor z');
  assertClose(fancyP.attenuationDistance, 0.4, 1e-6, 'Fancy attenuationDistance'); assertClose(fancyP.ior, 1.33, 1e-6, 'Fancy ior');
  assertClose(fancyP.clearcoat, 0.8, 1e-6, 'Fancy clearcoat'); assertClose(fancyP.clearcoatRoughness, 0.15, 1e-6, 'Fancy clearcoatRoughness');
  assert(fancyP.sheen === 1, 'sheen enabled on import (KHR_materials_sheen has no scalar weight)');
  assertClose(fancyP.sheenColor.x, 0.5, 1e-6, 'Fancy sheenColor x'); assertClose(fancyP.sheenColor.y, 0.6, 1e-6, 'Fancy sheenColor y'); assertClose(fancyP.sheenColor.z, 0.7, 1e-6, 'Fancy sheenColor z');
  assertClose(fancyP.sheenRoughness, 0.25, 1e-6, 'Fancy sheenRoughness');
  assert(fancyP.doubleSided === true, 'Fancy doubleSided');
  assertClose(blendP.baseColor.x, 0.1, 1e-6, 'Blend base x'); assertClose(blendP.baseColor.y, 0.9, 1e-6, 'Blend base y'); assertClose(blendP.baseColor.z, 0.8, 1e-6, 'Blend base z');
  assertClose(blendP.opacity, 0.5, 1e-6, 'Blend opacity (BLEND alphaMode)'); assertClose(blendP.metallic, 0, 1e-6, 'Blend metallic'); assertClose(blendP.roughness, 0.25, 1e-6, 'Blend roughness');
  assert(blendP.doubleSided === false && blendP.transmission === 0 && blendP.clearcoat === 0 && blendP.sheen === 0, 'Blend defaults preserved');
  assertClose(blendP.emissiveStrength, 0, 1e-6, 'Blend emissiveStrength default 0 preserved');
  // InstancedMesh → 2 個實例 node（matrix），共用同一 mesh
  const parsedInst = pr.getObjectByName('Instances');
  assert(parsedInst instanceof S.Group && parsedInst.children.length === 2, 'Instances container with 2 instance nodes');
  const inst0 = pr.getObjectByName('Instances_0'), inst1 = pr.getObjectByName('Instances_1');
  assert(inst0 instanceof S.Mesh && inst1 instanceof S.Mesh, 'instances expanded to Mesh nodes');
  assert(inst0.parent === parsedInst && inst1.parent === parsedInst, 'instance nodes under Instances container');
  assert(inst0.geometry.vertexCount === 3 && inst0.geometry.triangleCount === 1 && inst1.geometry.vertexCount === 3, 'instance geometry counts');
  assert(inst0.material === blendP && inst1.material === blendP, 'instance material restored');
  assert(inst0.matrixWorld.equalsApprox(origInstMats[0], 1e-4), 'instance 0 world matrix matches original');
  assert(inst1.matrixWorld.equalsApprox(origInstMats[1], 1e-4), 'instance 1 world matrix matches original');
  assertClose(inst1.matrixWorld.elements[12], -1, 1e-5, 'instance 1 world x'); assertClose(inst1.matrixWorld.elements[13], 4, 1e-5, 'instance 1 world y'); assertClose(inst1.matrixWorld.elements[14], 1, 1e-5, 'instance 1 world z');
  let meshCount = 0;
  pr.traverse((o) => { if (o instanceof S.Mesh && !(o instanceof S.InstancedMesh)) meshCount++; });
  assert(meshCount === 3, `parsed mesh count ${meshCount} (ChildMesh + 2 instances)`);
  // 燈光
  assert(res.lights.length === 1 && res.lights[0] instanceof S.Light, 'parsed light');
  const parsedSun = res.lights[0];
  assert(parsedSun.type === 'directional' && parsedSun.name === 'Sun', 'light type/name');
  assertClose(parsedSun.intensity, 2.5, 1e-6, 'light intensity');
  assertClose(parsedSun.color.x, 1, 1e-6, 'light color x'); assertClose(parsedSun.color.y, 0.9, 1e-6, 'light color y'); assertClose(parsedSun.color.z, 0.8, 1e-6, 'light color z');
  const sunNodeP = pr.getObjectByName('Sun');
  assert(sunNodeP && sunNodeP.children.includes(parsedSun), 'light attached to Sun node');
  const parsedDir = parsedSun.getDirection(new M.Vec3());
  assert(parsedDir.equals(origSunDir, 1e-5), `light direction ${parsedDir.toArray()} vs ${origSunDir.toArray()}`);
  // 動畫
  assert(res.animations.length === 1 && res.animations[0] instanceof ANIM.AnimationClip, 'parsed clip is AnimationClip');
  const clipP = res.animations[0];
  assert(clipP.name === 'Take' && Math.abs(clipP.duration - 1) < 1e-6 && clipP.tracks.length === 2, `clip ${clipP.name} dur ${clipP.duration} tracks ${clipP.tracks.length}`);
  const tTrans = clipP.tracks.find((t) => t.type === 'translation'), tRot = clipP.tracks.find((t) => t.type === 'rotation');
  assert(tTrans && tTrans.target === parsedChild && tTrans.interpolation === 'LINEAR', 'translation track targets parsed ChildMesh');
  assert(Array.from(tTrans.times).join(',') === '0,1' && Array.from(tTrans.values).join(',') === '0,0,0,1,2,3', 'translation track times/values');
  assert(tRot && tRot.target === parsedPivot && tRot.interpolation === 'LINEAR', 'rotation track string target resolved to parsed Pivot');
  assertClose(tRot.values[5], Math.SQRT1_2, 1e-6, 'rotation track value y'); assertClose(tRot.values[7], Math.SQRT1_2, 1e-6, 'rotation track value w');
  // 對回讀後的場景實際播放動畫
  const mixerP = new ANIM.AnimationMixer(pr);
  const actionP = mixerP.clipAction(clipP);
  assert(mixerP.update(0.5) === true && actionP.time === 0.5, 'parsed mixer update');
  assertClose(parsedChild.position.x, 0.5, 1e-5, 'animated ChildMesh x'); assertClose(parsedChild.position.y, 1, 1e-5, 'animated ChildMesh y'); assertClose(parsedChild.position.z, 1.5, 1e-5, 'animated ChildMesh z');
  assertClose(parsedPivot.quaternion.y, Math.sin(Math.PI / 8), 1e-5, 'animated Pivot 45° y'); assertClose(parsedPivot.quaternion.w, Math.cos(Math.PI / 8), 1e-5, 'animated Pivot 45° w');

  // --- includeMaterials: false ---
  const noMatBuf = EXPORT.exportGLB(root, { includeMaterials: false });
  const noMatJson = JSON.parse(new TextDecoder().decode(new Uint8Array(noMatBuf, 20, new DataView(noMatBuf).getUint32(12, true))));
  assert(noMatJson.materials.length === 0, 'includeMaterials=false → no materials');
  assert(noMatJson.meshes.every((m) => m.primitives.every((p) => p.material === undefined)), 'includeMaterials=false → no primitive.material');
  const noMatRes = await GLB.parseGLB(noMatBuf);
  assert(noMatRes.materials.length === 1 && noMatRes.materials[0].name === 'default', 'importer falls back to default material');

  // --- SkinnedMesh 匯出當前變形後的靜態網格（不匯出 skin）---
  {
    const skinRoot = new S.Group('skin_export_root');
    const sBone = new SKIN.Bone('sb'); sBone.position.set(0, 2, 0); skinRoot.add(sBone);
    const sGeo = new GEO.Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2] });
    const sMesh = new SKIN.SkinnedMesh(sGeo, MAT.Material.fromPreset('default'), {
      name: 'Deformed', bones: [sBone],
      inverseBindMatrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
      skinIndices: new Uint16Array(12), skinWeights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    });
    skinRoot.add(sMesh);
    skinRoot.updateMatrixWorld();
    sMesh.updateSkin();
    const sRes = await GLB.parseGLB(EXPORT.exportGLB(skinRoot));
    assert(sRes.warnings.length === 0 && sRes.skins.length === 0, 'SkinnedMesh exported as static mesh (no skin, no warnings)');
    const sParsed = sRes.root.getObjectByName('Deformed');
    assert(sParsed instanceof S.Mesh && !(sParsed instanceof SKIN.SkinnedMesh) && sParsed.geometry.vertexCount === 3, 'deformed mesh re-imported as regular Mesh');
    for (let i = 0; i < 9; i++) assertClose(sParsed.geometry.positions[i], sGeo.positions[i], 1e-5, `deformed position[${i}]`);
  }

  // --- 錯誤大聲失敗 ---
  assertThrows(() => EXPORT.exportGLB(null), /PrismRT/, 'root null');
  assertThrows(() => EXPORT.exportGLB({}), /PrismRT/, 'root must be Object3D');
  assertThrows(() => EXPORT.exportGLB(root, { animations: [{}] }), /PrismRT/, 'animations entries must be AnimationClip');
  assertThrows(() => EXPORT.exportGLB(root, { includeMaterials: 'yes' }), /PrismRT/, 'includeMaterials must be boolean');
  const missingTargetClip = new ANIM.AnimationClip({ name: 'Bad', tracks: [{ type: 'translation', target: 'MissingNode', times: [0, 1], values: [0, 0, 0, 1, 1, 1] }] });
  assertThrows(() => EXPORT.exportGLB(root, { animations: [missingTargetClip] }), /PrismRT: exportGLB animation target not found/, 'string target not found throws');
  const outsideMesh = new S.Mesh(instGeo, blendMat, { name: 'Outside' });
  const outsideClip = new ANIM.AnimationClip({ name: 'Bad2', tracks: [{ type: 'translation', target: outsideMesh, times: [0, 1], values: [0, 0, 0, 1, 1, 1] }] });
  assertThrows(() => EXPORT.exportGLB(root, { animations: [outsideClip] }), /PrismRT/, 'object target outside root throws');
});

// ============ M10: Frustum / Raycaster / Geometry version / 剔除契約 / Types ============

test('M10: frustum（透視/正交平面萃取、AABB、球體、非法輸入）', () => {
  const aspect = 16 / 9, fov = 60, near = 0.1, far = 100;
  const cam = new S.Camera({ fov, aspect, near, far, position: [0, 0, 5] });
  cam.lookAt([0, 0, 0]);
  cam.updateMatrixWorld();
  const vp = new M.Mat4().multiplyMatrices(cam.getProjectionMatrix(), cam.getViewMatrix());
  const vpManual = new M.Mat4().multiplyMatrices(
    new M.Mat4().perspective(M.degToRad(fov), aspect, near, far),
    new M.Mat4().lookAt(new M.Vec3(0, 0, 5), new M.Vec3(0, 0, 0), new M.Vec3(0, 1, 0)),
  );
  assert(vp.equalsApprox(vpManual, 1e-5), 'camera VP equals manual perspective * lookAt');
  const frustum = new FRUS.Frustum(vp);
  assert(frustum.planes instanceof Float32Array && frustum.planes.length === 24, 'planes is Float32Array(24)');
  for (let o = 0; o < 24; o += 4) {
    assertClose(Math.hypot(frustum.planes[o], frustum.planes[o + 1], frustum.planes[o + 2]), 1, 1e-5, `plane ${o / 4} normalized`);
  }
  assert(frustum.setFromProjectionMatrix(vp) === frustum, 'setFromProjectionMatrix returns this');
  const fresh = new FRUS.Frustum(vpManual); // 建構子直接吃 matrix
  assert(fresh.planes.length === 24, 'constructor(matrix) builds planes');
  const box = (x0, y0, z0, x1, y1, z1) => new M.AABB(new M.Vec3(x0, y0, z0), new M.Vec3(x1, y1, z1));
  const inFront = box(-0.5, -0.5, -0.5, 0.5, 0.5, 0.5); // 相機在 z=5 朝 -Z：距離 4.5..5.5
  assert(frustum.intersectsAABB(inFront), 'AABB in front center intersects');
  assert(fresh.intersectsAABB(inFront), 'manual VP Frustum agrees');
  assert(!frustum.intersectsAABB(box(-0.5, -0.5, 6, 0.5, 0.5, 7)), 'AABB behind camera rejected');
  assert(!frustum.intersectsAABB(box(-0.5, -0.5, 4.95, 0.5, 0.5, 6)), 'AABB between camera and near plane rejected');
  assert(!frustum.intersectsAABB(box(100, 0, 0, 101, 1, 1)), 'AABB far left rejected');
  assert(!frustum.intersectsAABB(box(-101, 0, 0, -100, 1, 1)), 'AABB far right rejected');
  assert(!frustum.intersectsAABB(box(-0.5, 100, 0, 0.5, 101, 1)), 'AABB far above rejected');
  assert(!frustum.intersectsAABB(box(-0.5, -101, 0, 0.5, -100, 1)), 'AABB far below rejected');
  assert(!frustum.intersectsAABB(box(-0.5, -0.5, -96, 0.5, 0.5, -95.5)), 'AABB beyond far plane rejected');
  assert(frustum.intersectsAABB(box(-0.5, -0.5, -94.5, 0.5, 0.5, -94)), 'AABB just inside far plane accepted');
  // 側面/頂面邊界（z=0 距離 5：半寬 5*tan30°*16/9 ≈ 5.132、半高 ≈ 2.887）
  assert(frustum.intersectsAABB(box(4.9, -0.2, -0.2, 5.0, 0.2, 0.2)), 'AABB near right edge inside');
  assert(!frustum.intersectsAABB(box(5.6, -0.2, -0.2, 5.7, 0.2, 0.2)), 'AABB past right edge rejected');
  assert(frustum.intersectsAABB(box(-0.2, 2.7, -0.2, 0.2, 2.8, 0.2)), 'AABB near top edge inside');
  assert(!frustum.intersectsAABB(box(-0.2, 3.1, -0.2, 0.2, 3.2, 0.2)), 'AABB past top edge rejected');
  // 巨大 AABB 跨越近平面（含相機位置）：保守接受，不誤剔
  assert(frustum.intersectsAABB(box(-10, -10, 4, 10, 10, 20)), 'huge AABB straddling near plane accepted');
  assert(!frustum.intersectsAABB(new M.AABB()), 'empty AABB does not intersect');

  // 球體測試
  assert(frustum.intersectsSphere(new M.Vec3(0, 0, 0), 0.5), 'sphere at center');
  assert(!frustum.intersectsSphere(new M.Vec3(0, 0, 6), 0.5), 'sphere behind camera');
  assert(frustum.intersectsSphere(new M.Vec3(0, 0, 5.3), 0.5), 'sphere straddling near plane (conservative)');
  assert(!frustum.intersectsSphere(new M.Vec3(0, 0, 5.45), 0.5), 'sphere fully behind near plane');
  assert(!frustum.intersectsSphere(new M.Vec3(100, 0, 0), 1), 'sphere far left rejected');
  assert(frustum.intersectsSphere(new M.Vec3(100, 0, 0), 200), 'huge sphere reaches frustum');
  assert(!frustum.intersectsSphere(new M.Vec3(0, 0, -200), 10), 'sphere beyond far plane rejected');
  assert(frustum.intersectsSphere(new M.Vec3(0, 0, 0), 0), 'radius 0 at center inside');
  assert(!frustum.intersectsSphere(new M.Vec3(100, 0, 0), 0), 'radius 0 outside');

  // 旋轉相機（非軸對齊）
  const cam2 = new S.Camera({ fov: 60, aspect: 1, near: 0.1, far: 100, position: [3, 2, 5] });
  cam2.lookAt([0, 0, 0]);
  cam2.updateMatrixWorld();
  const f2 = new FRUS.Frustum(new M.Mat4().multiplyMatrices(cam2.getProjectionMatrix(), cam2.getViewMatrix()));
  assert(f2.intersectsAABB(box(-0.5, -0.5, -0.5, 0.5, 0.5, 0.5)), 'rotated camera sees origin');
  assert(!f2.intersectsAABB(box(10, 10, 10, 11, 11, 11)), 'rotated camera rejects behind');
  assert(!f2.intersectsAABB(box(-8, 0, 0, -7, 1, 1)), 'rotated camera rejects far side');

  // 正交投影（WebGPU clip z ∈ [0,1]；near=0.1、far=10、相機在 z=5 → 世界 z ∈ [-5, 4.9]）
  const orthoVP = new M.Mat4().multiplyMatrices(
    new M.Mat4().orthographic(-2, 2, 2, -2, 0.1, 10),
    new M.Mat4().lookAt(new M.Vec3(0, 0, 5), new M.Vec3(0, 0, 0), new M.Vec3(0, 1, 0)),
  );
  const fo = new FRUS.Frustum(orthoVP);
  assert(fo.intersectsAABB(box(-1, -1, 0, 1, 1, 1)), 'ortho inside');
  assert(fo.intersectsAABB(box(-1, -1, -4.5, 1, 1, -3)), 'ortho inside near far limit');
  assert(!fo.intersectsAABB(box(3, 0, 0, 4, 1, 1)), 'ortho outside right');
  assert(!fo.intersectsAABB(box(-1, -1, 6, 1, 1, 7)), 'ortho behind camera');
  assert(!fo.intersectsAABB(box(-1, -1, -12, 1, 1, -11)), 'ortho beyond far');

  // 非法輸入大聲失敗（失敗的 set 不得破壞既有平面）
  assertThrows(() => new FRUS.Frustum({}), /PrismRT/, 'Frustum ctor non-Mat4');
  assertThrows(() => frustum.setFromProjectionMatrix(null), /PrismRT/, 'set null');
  assertThrows(() => frustum.setFromProjectionMatrix({ elements: new Float32Array(16) }), /PrismRT/, 'set plain object');
  const nanM = new M.Mat4(); nanM.elements[5] = NaN;
  assertThrows(() => frustum.setFromProjectionMatrix(nanM), /PrismRT/, 'set NaN matrix');
  const infM = new M.Mat4(); infM.elements[12] = Infinity;
  assertThrows(() => frustum.setFromProjectionMatrix(infM), /PrismRT/, 'set Infinity matrix');
  assert(frustum.intersectsAABB(inFront), 'failed setFromProjectionMatrix leaves planes intact');
  assertThrows(() => frustum.intersectsAABB(null), /PrismRT/, 'AABB null');
  assertThrows(() => frustum.intersectsAABB({ min: new M.Vec3(), max: new M.Vec3() }), /PrismRT/, 'AABB plain object');
  assertThrows(() => frustum.intersectsAABB(box(-Infinity, 0, 0, 1, 1, 1)), /PrismRT/, 'AABB non-finite min');
  assertThrows(() => frustum.intersectsAABB(box(0, 0, 0, NaN, 1, 1)), /PrismRT/, 'AABB NaN max');
  assertThrows(() => frustum.intersectsSphere([0, 0, 0], 1), /PrismRT/, 'sphere non-Vec3');
  assertThrows(() => frustum.intersectsSphere(new M.Vec3(NaN, 0, 0), 1), /PrismRT/, 'sphere NaN center');
  assertThrows(() => frustum.intersectsSphere(new M.Vec3(0, 0, 0), -1), /PrismRT/, 'sphere negative radius');
  assertThrows(() => frustum.intersectsSphere(new M.Vec3(0, 0, 0), Infinity), /PrismRT/, 'sphere infinite radius');
  assertThrows(() => frustum.intersectsSphere(new M.Vec3(0, 0, 0), '1'), /PrismRT/, 'sphere non-number radius');
});

test('M10: geometry.computeNormals 與 version（skin/morph 遞增）', () => {
  // 平面 +Y（由 +Y 俯視為 CCW）：v0(-1,0,-1) v1(-1,0,1) v2(1,0,1) v3(1,0,-1)
  const positions = [-1, 0, -1, -1, 0, 1, 1, 0, 1, 1, 0, -1];
  const indices = [0, 1, 2, 0, 2, 3];
  const g = new GEO.Geometry({ positions, indices });
  assert(g.version === 0, `new Geometry version 0 (got ${g.version})`);
  assert(g.normals === null, 'normals null before computeNormals');
  const n = g.computeNormals();
  assert(n instanceof Float32Array && n.length === 12, 'computeNormals returns Float32Array(3V)');
  assert(g.normals === n, 'result stored on geometry.normals');
  for (let i = 0; i < 4; i++) {
    assertClose(n[i * 3], 0, 1e-6, `normal[${i}].x`);
    assertClose(n[i * 3 + 1], 1, 1e-6, `normal[${i}].y`);
    assertClose(n[i * 3 + 2], 0, 1e-6, `normal[${i}].z`);
  }
  // 反向繞序 → -Y
  const flipped = new GEO.Geometry({ positions, indices: [0, 2, 1, 0, 3, 2] });
  const fn = flipped.computeNormals();
  for (let i = 0; i < 4; i++) assertClose(fn[i * 3 + 1], -1, 1e-6, `flipped winding normal[${i}].y`);
  // 已有 normals 也被覆寫；computeNormals 本身不改 version
  const withN = new GEO.Geometry({ positions, normals: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0], indices });
  withN.computeNormals();
  assertClose(withN.normals[1], 1, 1e-6, 'existing normals recomputed');
  assert(withN.version === 0, 'computeNormals does not bump version');

  // SkinnedMesh.updateSkin 遞增 version
  const ID = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const root = new S.Group('m10_skin_root');
  const bone = new SKIN.Bone('m10_bone');
  root.add(bone);
  const skinGeo = GEO.createPlane({ width: 2, depth: 2 });
  const skin = new SKIN.SkinnedMesh(skinGeo, MAT.Material.fromPreset('default'), {
    name: 'm10_skin', bones: [bone], inverseBindMatrices: ID,
    skinIndices: new Uint16Array(16),
    skinWeights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  });
  root.add(skin);
  assert(skinGeo.version === 0, 'skin geometry version 0 initially');
  root.updateMatrixWorld();
  skin.updateSkin();
  assert(skinGeo.version === 1, `updateSkin bumps version to 1 (got ${skinGeo.version})`);
  bone.position.set(2, 0, 0);
  root.updateMatrixWorld();
  skin.updateSkin();
  assert(skinGeo.version === 2, `second updateSkin bumps version to 2 (got ${skinGeo.version})`);
  assertClose(skinGeo.positions[0], 1, 1e-6, 'skinned vertex x shifted by bone +2');

  // applyMorphTargets 遞增 version
  const morphGeo = GEO.createPlane({ width: 1, depth: 1 });
  const mesh = new S.Mesh(morphGeo, MAT.Material.fromPreset('default'), { name: 'm10_morph' });
  const delta = new Float32Array(morphGeo.positions.length);
  for (let i = 1; i < delta.length; i += 3) delta[i] = 3; // 所有頂點 +Y 3
  mesh.morphTargets = [{ positions: delta }];
  mesh.morphWeights = [0.5];
  assert(morphGeo.version === 0, 'morph geometry version 0 initially');
  const ret = SKIN.applyMorphTargets(mesh);
  assert(ret === mesh, 'applyMorphTargets returns mesh');
  assert(morphGeo.version === 1, `applyMorphTargets bumps version to 1 (got ${morphGeo.version})`);
  assertClose(morphGeo.computeBounds().min.y, 1.5, 1e-5, 'morph applied min y');
  assertClose(morphGeo.computeBounds().max.y, 1.5, 1e-5, 'morph applied max y');
  mesh.morphWeights = [0];
  SKIN.applyMorphTargets(mesh);
  assert(morphGeo.version === 2, 'second applyMorphTargets bumps version to 2');
  assertClose(morphGeo.computeBounds().max.y, 0, 1e-6, 'morph weight 0 returns to rest');
  // 非法權重：大聲失敗且不改 version
  mesh.morphWeights = [NaN];
  assertThrows(() => SKIN.applyMorphTargets(mesh), /PrismRT/, 'NaN morph weight throws');
  assert(morphGeo.version === 2, 'failed applyMorphTargets does not bump version');
});

test('M10: raycaster（Mesh 命中、變換法線、near/far、多物件排序、Group 遞迴與可見性）', () => {
  const mat = MAT.Material.fromPreset('default');
  const rc = new RAY.Raycaster();
  assert(rc.ray instanceof M.Ray && rc.near === 0 && rc.far === Infinity, 'Raycaster defaults near/far');
  assert(rc.ray.origin.equals(new M.Vec3(0, 0, 0), 1e-9) && rc.ray.direction.equals(new M.Vec3(0, 0, -1), 1e-9), 'default ray');

  // --- 平面：由上方垂直命中 ---
  const planeGeo = GEO.createPlane({ width: 2, depth: 2 });
  const plane = new S.Mesh(planeGeo, mat, { name: 'plane' });
  assert(rc.set(new M.Vec3(0.5, 3, -0.3), new M.Vec3(0, -1, 0)) === rc, 'set returns this');
  let hits = rc.intersectObject(plane);
  assert(hits.length === 1, `plane hit count ${hits.length}`);
  const h0 = hits[0];
  assertClose(h0.distance, 3, 1e-5, 'hit distance');
  assert(h0.point instanceof M.Vec3 && h0.point.equals(new M.Vec3(0.5, 0, -0.3), 1e-5), `hit point ${h0.point.toArray()}`);
  assert(h0.normal instanceof M.Vec3 && h0.normal.equals(new M.Vec3(0, 1, 0), 1e-5), `hit normal ${h0.normal.toArray()}`);
  assertClose(h0.normal.length(), 1, 1e-6, 'hit normal unit length');
  assert(h0.object === plane, 'hit.object identity');
  assert(h0.faceIndex === 0, `faceIndex ${h0.faceIndex}`);
  assert(Array.isArray(h0.uv) && h0.uv.length === 2, 'uv is [u, v]');
  assertClose(h0.uv[0], 0.75, 1e-5, 'uv u'); assertClose(h0.uv[1], 0.35, 1e-5, 'uv v');
  assert(h0.instanceId === null, 'plain Mesh instanceId null');
  assert(h0.normal.dot(rc.ray.direction) < 0, 'normal faces ray');
  // 斜射線：point = origin + direction * distance
  rc.set([-1.25, 2, 0.5], [0.5, -1, -0.25]);
  hits = rc.intersectObject(plane);
  assert(hits.length === 1, 'angled hit');
  assertClose(hits[0].point.y, 0, 1e-6, 'angled hit lies on y=0');
  assert(hits[0].point.equals(rc.ray.origin.clone().addScaledVector(rc.ray.direction, hits[0].distance), 1e-9), 'point = origin + dir*distance');
  // direction 會正規化；未正規化輸入仍回傳世界距離
  rc.set([0.5, 3, -0.3], [0, -7, 0]);
  assertClose(rc.ray.direction.length(), 1, 1e-6, 'direction normalized');
  hits = rc.intersectObject(plane);
  assertClose(hits[0].distance, 3, 1e-5, 'unnormalized input direction → world distance');
  // 由下方命中背面：法線翻轉面向射線
  rc.set([0.5, -2, -0.3], [0, 1, 0]);
  hits = rc.intersectObject(plane);
  assert(hits.length === 1, 'back-face hit');
  assertClose(hits[0].distance, 2, 1e-5, 'back-face distance');
  assert(hits[0].normal.equals(new M.Vec3(0, -1, 0), 1e-5), `back-face normal faces ray ${hits[0].normal.toArray()}`);
  // 輸入格式：{x,y,z} 與 TypedArray
  rc.set({ x: 0.5, y: 3, z: -0.3 }, new Float32Array([0, -1, 0]));
  assert(rc.intersectObject(plane).length === 1, 'plain object / TypedArray ray inputs accepted');
  // 未命中
  rc.set([5, 3, 0], [0, -1, 0]);
  assert(rc.intersectObject(plane).length === 0, 'miss outside plane bounds → []');
  rc.set([0.5, 3, -0.3], [0, 1, 0]);
  assert(rc.intersectObject(plane).length === 0, 'ray pointing away → []');

  // --- 變換 mesh：平移 + 旋轉 Y 90° + 非均勻縮放 (2, 0.5, 4) ---
  // 局部三角形平面 x+y+z=1（法線 (1,1,1)/√3）。非均勻縮放後世界法線 ∝ R·(1/2, 1/0.5, 1/4) = R·(0.5, 2, 0.25) = (0.25, 2, -0.5) ∝ (1, 8, -2)
  // 世界頂點：A(1,0,0)→(2,0,-2)、B(0,1,0)→(2,0.5,0)、C(0,0,1)→(6,0,0)，重心 (10/3, 1/6, -2/3)
  const triGeo = new GEO.Geometry({ positions: [1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 1, 2] });
  triGeo.computeNormals();
  const tilted = new S.Mesh(triGeo, mat, { name: 'tilted' });
  tilted.position.set(2, 0, 0);
  tilted.quaternion.setFromAxisAngle(new M.Vec3(0, 1, 0), Math.PI / 2);
  tilted.scale.set(2, 0.5, 4);
  const expN = new M.Vec3(1, 8, -2).normalize();
  const centroid = new M.Vec3(10 / 3, 1 / 6, -2 / 3);
  rc.set([10 / 3, 2, -2 / 3], [0, -1, 0]);
  hits = rc.intersectObject(tilted);
  assert(hits.length === 1, 'transformed mesh hit');
  assertClose(hits[0].distance, 11 / 6, 1e-5, 'transformed hit world distance');
  assert(hits[0].point.equals(centroid, 1e-5), `transformed hit point ${hits[0].point.toArray()}`);
  assert(hits[0].normal.equals(expN, 1e-5), `inverse-transpose normal ${hits[0].normal.toArray()} vs ${expN.toArray()}`);
  assertClose(hits[0].normal.length(), 1, 1e-6, 'transformed normal unit length');
  assert(hits[0].normal.dot(rc.ray.direction) < 0, 'transformed normal faces ray');
  // 由下方命中背面：法線反向但仍面向射線，距離為世界單位
  rc.set([10 / 3, -1, -2 / 3], [0, 1, 0]);
  hits = rc.intersectObject(tilted);
  assert(hits.length === 1, 'transformed back-face hit');
  assertClose(hits[0].distance, 7 / 6, 1e-5, 'transformed back-face distance');
  assert(hits[0].normal.equals(expN.clone().negate(), 1e-5), `transformed back-face normal flips ${hits[0].normal.toArray()}`);
  assert(hits[0].normal.dot(rc.ray.direction) < 0, 'back-face normal faces ray');

  // --- near / far 過濾 ---
  rc.set([0.5, 3, -0.3], [0, -1, 0]); // 距離 3
  rc.near = 2.99; rc.far = 3.01;
  assert(rc.intersectObject(plane).length === 1, 'hit within near/far window');
  rc.near = 3.01; rc.far = Infinity;
  assert(rc.intersectObject(plane).length === 0, 'distance below near rejected');
  rc.near = 0; rc.far = 2.99;
  assert(rc.intersectObject(plane).length === 0, 'distance beyond far rejected');
  rc.near = 4; rc.far = 1;
  assert(rc.intersectObject(plane).length === 0, 'far < near → []');
  assert(rc.intersectObjects([plane]).length === 0, 'intersectObjects far < near → []');
  rc.near = 0; rc.far = Infinity;

  // --- 多網格：依 distance 升冪排序 ---
  const low = new S.Mesh(planeGeo, mat, { name: 'low' });
  const mid = new S.Mesh(planeGeo, mat, { name: 'mid' }); mid.position.set(0, 2, 0);
  const high = new S.Mesh(planeGeo, mat, { name: 'high' }); high.position.set(0, 3.5, 0);
  rc.set([0.25, 5, 0.1], [0, -1, 0]);
  const sorted = rc.intersectObjects([low, high, mid]);
  assert(sorted.length === 3, `three hits ${sorted.length}`);
  assert(sorted[0].object === high && sorted[1].object === mid && sorted[2].object === low, 'hits sorted ascending by distance');
  assertClose(sorted[0].distance, 1.5, 1e-5, 'high distance');
  assertClose(sorted[1].distance, 3, 1e-5, 'mid distance');
  assertClose(sorted[2].distance, 5, 1e-5, 'low distance');
  assert(rc.intersectObjects([]).length === 0, 'empty array → []');

  // --- Group 遞迴、visible=false 子樹略過、recursive=false ---
  const root = new S.Group('m10_root');
  const nearMesh = new S.Mesh(planeGeo, mat, { name: 'near' }); nearMesh.position.set(0, 1, 0);
  const hiddenGroup = new S.Group('hidden_group'); hiddenGroup.visible = false;
  const hiddenMesh = new S.Mesh(planeGeo, mat, { name: 'hidden_mesh' }); hiddenMesh.position.set(0, 2, 0);
  hiddenGroup.add(hiddenMesh);
  const hiddenSelf = new S.Mesh(planeGeo, mat, { name: 'hidden_self' }); hiddenSelf.position.set(0, 2.5, 0); hiddenSelf.visible = false;
  const farMesh = new S.Mesh(planeGeo, mat, { name: 'far' });
  root.add(nearMesh, hiddenGroup, hiddenSelf, farMesh);
  rc.set([0.25, 5, 0.1], [0, -1, 0]);
  hits = rc.intersectObject(root);
  assert(hits.length === 2 && hits[0].object === nearMesh && hits[1].object === farMesh,
    `visible subtree only: ${hits.map((h) => h.object.name)}`);
  assertClose(hits[0].distance, 4, 1e-5, 'near distance (y=1)');
  assertClose(hits[1].distance, 5, 1e-5, 'far distance (y=0)');
  root.visible = false;
  assert(rc.intersectObject(root).length === 0, 'invisible root skips entire subtree');
  root.visible = true;
  assert(rc.intersectObject(root, false).length === 0, 'recursive=false on Group tests root only');
  const pm = new S.Mesh(planeGeo, mat, { name: 'parent_mesh' });
  const cm = new S.Mesh(planeGeo, mat, { name: 'child_mesh' }); cm.position.set(0, 1, 0);
  pm.add(cm);
  const pmAll = rc.intersectObject(pm);
  assert(pmAll.length === 2 && pmAll[0].object === cm && pmAll[1].object === pm, 'default recursive=true visits child mesh');
  const pmOnly = rc.intersectObject(pm, false);
  assert(pmOnly.length === 1 && pmOnly[0].object === pm, 'recursive=false skips child mesh');
  // intersectObjects：不重複測試同一後代節點
  const dedup = rc.intersectObjects([root, nearMesh]);
  assert(dedup.length === 2 && dedup[0].object === nearMesh && dedup[1].object === farMesh, 'intersectObjects deduplicates descendants');

  // --- 無 normals/uvs 的純物件幾何：面法線 + uv null ---
  const raw = new S.Mesh({ positions: [0, 0, 0, 1, 0, 0, 0, 0, 1], indices: [0, 1, 2] }, mat, { name: 'raw' });
  rc.set([0.25, 2, 0.25], [0, -1, 0]);
  hits = rc.intersectObject(raw);
  assert(hits.length === 1, 'raw geometry hit');
  assertClose(hits[0].distance, 2, 1e-5, 'raw distance');
  assert(hits[0].normal.equals(new M.Vec3(0, 1, 0), 1e-5), `raw face normal faces ray ${hits[0].normal.toArray()}`);
  assert(hits[0].uv === null, 'raw geometry uv null');
  assert(hits[0].faceIndex === 0 && hits[0].instanceId === null, 'raw hit fields');
});

test('M10: raycaster（InstancedMesh、SkinnedMesh BVH 快取失效、setFromCamera、非法輸入）', () => {
  const mat = MAT.Material.fromPreset('default');
  const rc = new RAY.Raycaster();
  const planeGeo = GEO.createPlane({ width: 2, depth: 2 });

  // --- InstancedMesh：實例 0 = identity 水平面；實例 1 = 繞 Z 90° 後平移 (0,1,0) 的垂直面 x=0 ---
  const im = new S.InstancedMesh(planeGeo, mat, 2, { name: 'inst' });
  im.setMatrixAt(0, new M.Mat4());
  im.setMatrixAt(1, new M.Mat4().makeTranslation(0, 1, 0).multiply(new M.Mat4().makeRotationZ(Math.PI / 2)));
  const rayLen = Math.hypot(2.5, 2);
  rc.set([2, 2, 0.25], [-2.5, -2, 0]); // 先穿過實例 1 於 (0, 0.4, 0.25)，再穿過實例 0 於 (-0.5, 0, 0.25)
  let hits = rc.intersectObject(im);
  assert(hits.length === 2, `instanced hits ${hits.length}`);
  assert(hits[0].instanceId === 1 && hits[1].instanceId === 0, `instanceIds ${hits.map((h) => h.instanceId)}`);
  assert(hits[0].object === im && hits[1].object === im, 'instanced hit.object identity');
  assertClose(hits[0].distance, 0.8 * rayLen, 1e-5, 'instance 1 distance');
  assertClose(hits[1].distance, rayLen, 1e-5, 'instance 0 distance');
  assert(hits[0].point.equals(new M.Vec3(0, 0.4, 0.25), 1e-5), `inst1 point ${hits[0].point.toArray()}`);
  assert(hits[0].normal.equals(new M.Vec3(1, 0, 0), 1e-5), `inst1 rotated world normal ${hits[0].normal.toArray()}`);
  assertClose(hits[0].normal.length(), 1, 1e-6, 'inst1 normal unit');
  assert(hits[0].normal.dot(rc.ray.direction) < 0, 'inst1 normal faces ray');
  assert(hits[1].point.equals(new M.Vec3(-0.5, 0, 0.25), 1e-5), `inst0 point ${hits[1].point.toArray()}`);
  assert(hits[1].normal.equals(new M.Vec3(0, 1, 0), 1e-5), `inst0 world normal ${hits[1].normal.toArray()}`);
  // InstancedMesh 自身 matrixWorld 也作用於每個實例
  im.position.set(0, 0, 1);
  rc.set([2, 2, 1.25], [-2.5, -2, 0]);
  hits = rc.intersectObject(im);
  assert(hits.length === 2 && hits[0].instanceId === 1 && hits[1].instanceId === 0, 'instances combined with mesh matrixWorld');
  assertClose(hits[0].point.z, 1.25, 1e-5, 'inst1 point shifted by matrixWorld'); assertClose(hits[1].point.z, 1.25, 1e-5, 'inst0 point shifted');
  im.position.set(0, 0, 0);
  rc.set([10, 2, 0.25], [-2.5, -2, 0]);
  assert(rc.intersectObject(im).length === 0, 'instanced miss → []');
  // count === 0 → 無命中
  const emptyIm = new S.InstancedMesh(planeGeo, mat, 0, { name: 'empty_inst' });
  rc.set([0.25, 2, 0.1], [0, -1, 0]);
  assert(rc.intersectObject(emptyIm).length === 0, 'count 0 → no hits');

  // --- SkinnedMesh：骨骼平移後 updateSkin 遞增 version → BVH 快取失效 ---
  const ID = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const root = new S.Group('m10_skin_ray_root');
  const bone = new SKIN.Bone('m10_bone');
  root.add(bone);
  const skinGeo = GEO.createPlane({ width: 2, depth: 2 });
  const skin = new SKIN.SkinnedMesh(skinGeo, mat, {
    name: 'skin_plane', bones: [bone], inverseBindMatrices: ID,
    skinIndices: new Uint16Array(16),
    skinWeights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
  });
  root.add(skin);
  const v0 = skinGeo.version;
  root.updateMatrixWorld();
  skin.updateSkin();
  assert(skinGeo.version === v0 + 1, 'updateSkin increments geometry.version');
  rc.set([0.25, 3, 0.1], [0, -1, 0]);
  hits = rc.intersectObject(skin);
  assert(hits.length === 1, 'skinned mesh hit at rest');
  assertClose(hits[0].distance, 3, 1e-5, 'skinned rest distance');
  assert(hits[0].instanceId === null, 'SkinnedMesh instanceId null');
  const v1 = skinGeo.version;
  bone.position.set(3, 1, 0);
  root.updateMatrixWorld();
  skin.updateSkin();
  assert(skinGeo.version === v1 + 1, 'second updateSkin increments geometry.version');
  // 舊位置不再命中：若 BVH 快取未因 version 失效會仍回報舊幾何
  rc.set([0.25, 5, 0.1], [0, -1, 0]);
  assert(rc.intersectObject(skin).length === 0, 'old skinned position no longer hit (BVH cache invalidated)');
  // 新位置命中：世界座標、距離、法線皆正確
  rc.set([3.25, 5, 0.1], [0, -1, 0]);
  hits = rc.intersectObject(skin);
  assert(hits.length === 1, 'moved skinned mesh hit');
  assertClose(hits[0].distance, 4, 1e-5, 'moved skinned distance');
  assert(hits[0].point.equals(new M.Vec3(3.25, 1, 0.1), 1e-5), `moved skinned point ${hits[0].point.toArray()}`);
  assert(hits[0].normal.equals(new M.Vec3(0, 1, 0), 1e-5), `moved skinned normal ${hits[0].normal.toArray()}`);
  // 第二次再移動骨骼（version 3）仍持續失效
  bone.position.set(-2, 0.5, 0);
  root.updateMatrixWorld();
  skin.updateSkin();
  assert(skinGeo.version === v1 + 2, 'third updateSkin increments version');
  rc.set([3.25, 5, 0.1], [0, -1, 0]);
  assert(rc.intersectObject(skin).length === 0, 'previously moved position no longer hit');
  rc.set([-1.75, 5, 0.1], [0, -1, 0]);
  hits = rc.intersectObject(skin);
  assert(hits.length === 1, 'third position hit');
  assertClose(hits[0].distance, 4.5, 1e-5, 'third position distance');
  assert(hits[0].point.equals(new M.Vec3(-1.75, 0.5, 0.1), 1e-5), `third position point ${hits[0].point.toArray()}`);

  // --- setFromCamera：正對牆面 + 偏離中心 NDC + 非 1 aspect + 父節點相機 ---
  const cam = new S.Camera({ fov: 60, aspect: 1, near: 0.1, far: 100, position: [0, 0, 5] });
  cam.lookAt([0, 0, 0]);
  const wall = new S.Mesh(GEO.createPlane({ width: 4, depth: 4 }), mat, { name: 'wall' });
  wall.quaternion.setFromAxisAngle(new M.Vec3(1, 0, 0), Math.PI / 2); // 立於 z=0，法線 +Z 面向相機
  rc.setFromCamera({ x: 0, y: 0 }, cam);
  assert(rc.ray.origin.equals(new M.Vec3(0, 0, 5), 1e-5), `camera ray origin ${rc.ray.origin.toArray()}`);
  assert(rc.ray.direction.equals(new M.Vec3(0, 0, -1), 1e-4), `camera center dir ${rc.ray.direction.toArray()}`);
  hits = rc.intersectObject(wall);
  assert(hits.length === 1, 'center ray hits wall');
  assertClose(hits[0].distance, 5, 1e-4, 'center ray distance');
  assert(hits[0].point.equals(new M.Vec3(0, 0, 0), 1e-4), `center hit point ${hits[0].point.toArray()}`);
  assert(hits[0].normal.equals(new M.Vec3(0, 0, 1), 1e-4), `center hit normal ${hits[0].normal.toArray()}`);
  // 偏離中心 NDC (0.5, -0.25)：方向 = normalize(x·tanHalf·aspect, y·tanHalf, -1)
  const tanHalf = Math.tan(M.degToRad(30));
  rc.setFromCamera({ x: 0.5, y: -0.25 }, cam);
  const expDir = new M.Vec3(0.5 * tanHalf, -0.25 * tanHalf, -1).normalize();
  assert(rc.ray.direction.equals(expDir, 1e-4), `off-center dir ${rc.ray.direction.toArray()} vs ${expDir.toArray()}`);
  hits = rc.intersectObject(wall);
  assert(hits.length === 1, 'off-center ray hits wall');
  assert(hits[0].point.equals(new M.Vec3(5 * 0.5 * tanHalf, 5 * -0.25 * tanHalf, 0), 1e-3), `off-center point ${hits[0].point.toArray()}`);
  assertClose(hits[0].distance, 5 * Math.hypot(0.5 * tanHalf, 0.25 * tanHalf, 1), 1e-3, 'off-center distance');
  assert(hits[0].normal.equals(new M.Vec3(0, 0, 1), 1e-4), 'off-center hit normal');
  // 非 1 aspect：水平張角隨 aspect 放大
  const wideWall = new S.Mesh(GEO.createPlane({ width: 8, depth: 8 }), mat, { name: 'wide_wall' });
  wideWall.quaternion.setFromAxisAngle(new M.Vec3(1, 0, 0), Math.PI / 2);
  const camAspect = new S.Camera({ fov: 60, aspect: 2, near: 0.1, far: 100, position: [0, 0, 5] });
  camAspect.lookAt([0, 0, 0]);
  rc.setFromCamera({ x: 0.5, y: 0 }, camAspect);
  const expWideDir = new M.Vec3(tanHalf, 0, -1).normalize();
  assert(rc.ray.direction.equals(expWideDir, 1e-4), `aspect 2 dir ${rc.ray.direction.toArray()}`);
  hits = rc.intersectObject(wideWall);
  assert(hits.length === 1, 'aspect 2 ray hits wide wall');
  assert(hits[0].point.equals(new M.Vec3(5 * tanHalf, 0, 0), 1e-3), `aspect 2 point ${hits[0].point.toArray()}`);
  assertClose(hits[0].distance, 5 / Math.cos(M.degToRad(30)), 1e-3, 'aspect 2 distance');
  // 相機掛在父 Group 下：以世界位置為射線原點
  const cam2 = new S.Camera({ fov: 60, aspect: 1, near: 0.1, far: 100, position: [0, 0, 5] });
  cam2.lookAt([0, 0, 0]);
  const camParent = new S.Group('m10_cam_parent');
  camParent.position.set(10, 0, 0);
  camParent.add(cam2);
  const wall2 = new S.Mesh(GEO.createPlane({ width: 4, depth: 4 }), mat, { name: 'wall2' });
  wall2.position.set(10, 0, 0);
  wall2.quaternion.setFromAxisAngle(new M.Vec3(1, 0, 0), Math.PI / 2);
  rc.setFromCamera({ x: 0, y: 0 }, cam2);
  assert(rc.ray.origin.equals(new M.Vec3(10, 0, 5), 1e-4), `parented camera origin ${rc.ray.origin.toArray()}`);
  assertClose(rc.ray.direction.x, 0, 1e-4, 'parented camera dir x'); assertClose(rc.ray.direction.z, -1, 1e-4, 'parented camera dir z');
  hits = rc.intersectObject(wall2);
  assert(hits.length === 1, 'parented camera hits wall');
  assertClose(hits[0].distance, 5, 1e-3, 'parented camera distance');
  assertClose(hits[0].point.x, 10, 1e-3, 'parented camera hit x');

  // --- 非法輸入大聲失敗 ---
  assertThrows(() => rc.set([0, 0, 0], [0, 0, 0]), /PrismRT/, 'zero direction');
  assertThrows(() => rc.set([0, 0, 0], new M.Vec3(0, 0, 0)), /PrismRT/, 'zero Vec3 direction');
  assertThrows(() => rc.set([0, 0, 0], [NaN, 0, 0]), /PrismRT/, 'NaN direction');
  assertThrows(() => rc.set('origin', [0, 0, -1]), /PrismRT/, 'non-object origin');
  assertThrows(() => rc.set([0, 0], [0, 0, -1]), /PrismRT/, 'short origin array');
  assertThrows(() => rc.set({ x: 0, y: 0, z: 0 }, { x: 0, y: Infinity, z: 0 }), /PrismRT/, 'Infinity direction');
  assertThrows(() => rc.set([0, 0, NaN], [0, 0, -1]), /PrismRT/, 'NaN origin');
  assertThrows(() => rc.setFromCamera(null, cam), /PrismRT/, 'null coords');
  assertThrows(() => rc.setFromCamera({ x: NaN, y: 0 }, cam), /PrismRT/, 'NaN coords');
  assertThrows(() => rc.setFromCamera({ x: 0, y: 0 }, null), /PrismRT/, 'null camera');
  assertThrows(() => rc.setFromCamera({ x: 0, y: 0 }, {}), /PrismRT/, 'non-camera object');
  assertThrows(() => rc.setFromCamera({ x: 0, y: 0 }, {
    updateMatrixWorld() {}, getViewMatrix() { return new M.Mat4(); }, getProjectionMatrix() { return new M.Mat4(); }, aspect: 0,
  }), /PrismRT/, 'invalid camera aspect');
  assertThrows(() => rc.intersectObject(null), /PrismRT/, 'intersectObject null');
  assertThrows(() => rc.intersectObject({}), /PrismRT/, 'intersectObject non-Object3D');
  assertThrows(() => rc.intersectObject(wall, 'yes'), /PrismRT/, 'intersectObject non-boolean recursive');
  assertThrows(() => rc.intersectObjects('nope'), /PrismRT/, 'intersectObjects non-array');
  assertThrows(() => rc.intersectObjects([wall, {}]), /PrismRT/, 'intersectObjects bad element');
  rc.set([0.25, 2, 0.1], [0, -1, 0]);
  rc.near = -1;
  assertThrows(() => rc.intersectObject(wall), /PrismRT/, 'negative near');
  rc.near = 0; rc.far = NaN;
  assertThrows(() => rc.intersectObject(wall), /PrismRT/, 'NaN far');
  rc.near = 0; rc.far = -2;
  assertThrows(() => rc.intersectObject(wall), /PrismRT/, 'negative far');
  rc.near = 0; rc.far = Infinity;
  rc.ray.direction.set(0, 0, 0);
  assertThrows(() => rc.intersectObject(wall), /PrismRT/, 'zero ray direction on Raycaster.ray');
  rc.ray.origin.set(NaN, 0, 0);
  rc.ray.direction.set(0, 0, -1);
  assertThrows(() => rc.intersectObject(wall), /PrismRT/, 'NaN ray origin on Raycaster.ray');
  rc.set([0.25, 2, 0.1], [0, -1, 0]);
  // 奇異世界矩陣 / 幾何缺欄位
  const singular = new S.Mesh(planeGeo, mat, { name: 'singular' });
  singular.scale.set(0, 1, 1);
  assertThrows(() => rc.intersectObject(singular), /PrismRT/, 'singular world matrix');
  assertThrows(() => rc.intersectObject(new S.Mesh({ positions: new Float32Array(0), indices: new Uint32Array(0) }, mat)), /PrismRT/, 'empty geometry positions');
  assertThrows(() => rc.intersectObject(new S.Mesh({ positions: [0, 0, 0, 1, 0], indices: [] }, mat)), /PrismRT/, 'positions not multiple of 3');
  assertThrows(() => rc.intersectObject(new S.Mesh({ positions: [0, 0, 0], indices: [0, 1] }, mat)), /PrismRT/, 'indices not multiple of 3');
  // 零三角形幾何：合法但無命中
  const zeroTri = new S.Mesh(new GEO.Geometry({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [] }), mat);
  assert(rc.intersectObject(zeroTri).length === 0, 'zero-triangle geometry → []');
});

test('M10: renderer/hybrid 視錐體剔除靜態契約', () => {
  const rendererSrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  const hybridSrc = readFileSync(join(ROOT, 'src/renderer/realtime_hybrid.js'), 'utf8');
  // renderer 選項：frustumCulling 預設 true、非法值 throw
  assert(/frustumCulling:\s*true\b/.test(rendererSrc), 'DEFAULT_OPTIONS.frustumCulling defaults to true');
  assert(/typeof o\.frustumCulling !== 'boolean'/.test(rendererSrc), 'frustumCulling validated as boolean');
  assert(/PrismRT: frustumCulling must be a boolean/.test(rendererSrc), 'frustumCulling error message');
  // 每個 draw record 都帶 boundsWorld（Mesh 與 InstancedMesh）
  const drawBlocks = rendererSrc.match(/const draw = \{[^}]*\}/g) || [];
  assert(drawBlocks.length >= 2, `hybrid draw record blocks ${drawBlocks.length}`);
  assert(drawBlocks.every((b) => /\bboundsWorld\b/.test(b)), 'every hybrid draw record stores boundsWorld');
  assert(drawBlocks.some((b) => /boundsWorld:\s*inst\.boundsWorld/.test(b)), 'Mesh draw stores world-transformed bounds');
  assert(drawBlocks.some((b) => /boundsWorld\s*,/.test(b)), 'InstancedMesh draw stores union bounds');
  assert(/boundsWorld\.expandByAABB\(inst\.boundsWorld\)/.test(rendererSrc), 'InstancedMesh bounds union over instances');
  // stats：culled 欄位、drawCalls 只計實際繪製、每幀重置（PT 保持 0）
  assert(/this\._culledDraws = 0;/.test(rendererSrc), 'renderFrame resets _culledDraws each frame');
  assert(/this\._culledDraws = 0;[\s\S]*?this\.hybrid\.encode\(/.test(rendererSrc), 'culled/drawn reset before hybrid encode');
  assert(/culled:\s*this\._culledDraws/.test(rendererSrc), 'stats.culled reports culled draw count');
  assert(/drawCalls:\s*this\.mode === 'hybrid'[\s\S]{0,160}this\._drawnDraws/.test(rendererSrc), 'hybrid stats.drawCalls counts only drawn draws');
  // realtime_hybrid：Frustum 匯入、每幀以 camera VP 建平面、剔除不相交 draw
  assert(/import\s*\{\s*Frustum\s*\}\s*from\s*'\.\.\/core\/frustum\.js'/.test(hybridSrc), 'realtime_hybrid imports Frustum');
  assert(/this\.frustum = new Frustum\(\)/.test(hybridSrc), 'HybridPass owns a Frustum');
  assert(/getProjectionMatrix\(aspect, this\._cullProj\)/.test(hybridSrc) && /getViewMatrix\(this\._cullView\)/.test(hybridSrc), 'frustum VP built from camera projection/view');
  assert(/this\.frustum\.setFromProjectionMatrix\(this\._cullVP\)/.test(hybridSrc), 'frustum set from view-projection');
  assert(/this\.frustum\.intersectsAABB\(draw\.boundsWorld\)/.test(hybridSrc), 'culling tests draw.boundsWorld');
  assert(/r\.options\.frustumCulling !== false/.test(hybridSrc), 'hybrid honours frustumCulling option');
  assert(/r\._culledDraws = culledOpaque \+ culledTransparent/.test(hybridSrc), 'hybrid tallies culled opaque+transparent draws');
  assert(/r\._drawnDraws = opaqueDraws\.length \+ transparentDraws\.length/.test(hybridSrc), 'hybrid tallies drawn draws');
  assert(/for \(const d of opaqueDraws\)/.test(hybridSrc) && /for \(const d of transparentDraws\)/.test(hybridSrc), 'main pass draws filtered draw lists');
  // 陰影 pass 不剔除：_encodeShadowPass 區段（位於 _shouldDraw 之前）不得引用 frustum / culling
  const shadowStart = hybridSrc.indexOf('_encodeShadowPass(');
  const cullStart = hybridSrc.indexOf('_shouldDraw(');
  assert(shadowStart >= 0 && cullStart > shadowStart, 'hybrid layout: shadow pass defined before culling helper');
  assert(!/frustum|intersectsAABB|culled|_shouldDraw/.test(hybridSrc.slice(shadowStart, cullStart)), 'shadow pass does not cull draws');
  // SSAO 深度預處理使用過濾後的 opaqueDraws（與主 pass 一致）
  const ssaoIdx = hybridSrc.indexOf('PrismRT:hybridDepthPrepass');
  assert(ssaoIdx > 0 && hybridSrc.slice(ssaoIdx, ssaoIdx + 1500).includes('for (const d of opaqueDraws)'), 'SSAO depth prepass iterates filtered opaqueDraws');
});

test('M10: types 與 package.json（d.ts 涵蓋全部具名匯出、無 import）', async () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert(pkg.types === 'types/prismrt.d.ts', `package.json types "${pkg.types}"`);
  assert(pkg.exports && typeof pkg.exports === 'object', 'package.json exports object');
  const dot = pkg.exports['.'];
  assert(dot && typeof dot === 'object', 'package.json exports["."] exists');
  assert(typeof dot.types === 'string' && dot.types.endsWith('types/prismrt.d.ts'), `exports["."].types "${dot.types}"`);
  assert(typeof dot.default === 'string' && dot.default.endsWith('src/index.js'), `exports["."].default "${dot.default}"`);
  assert(existsSync(join(ROOT, pkg.types)), 'package.json types file exists');
  assert(existsSync(join(ROOT, dot.types)), 'exports["."].types file exists');
  assert(existsSync(join(ROOT, dot.default)), 'exports["."].default file exists');

  const dtsPath = join(ROOT, 'types/prismrt.d.ts');
  assert(existsSync(dtsPath), 'types/prismrt.d.ts exists');
  const dts = readFileSync(dtsPath, 'utf8');
  assert(dts.length > 1000, 'd.ts is non-trivial');
  assert(!/(^|\n)[ \t]*import\b/.test(dts), 'd.ts must not contain import statements');
  assert(!/\bimport\s*\(/.test(dts), 'd.ts must not contain dynamic import()');
  assert(!/\bexport\s+default\b/.test(dts), 'd.ts has no default export');

  // src/index.js 全部具名匯出逐一存在於 d.ts
  const idx = await import(pathToFileURL(join(ROOT, 'src/index.js')).href);
  const names = Object.keys(idx).sort();
  assert(names.length >= 140, `src/index.js named exports ${names.length}`);
  for (const req of ['Frustum', 'Raycaster', 'SkinnedMesh', 'Bone', 'applyMorphTargets', 'Geometry']) {
    assert(names.includes(req), `src/index.js must export ${req}`);
  }
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const missing = [];
  for (const name of names) {
    const re = new RegExp(`(?:class|function|const|let|var|interface|type|enum)\\s+${escapeRe(name)}\\b|export\\s+(?:type\\s+)?\\{[^}]*\\b${escapeRe(name)}\\b`);
    if (!re.test(dts)) missing.push(name);
  }
  assert(missing.length === 0, `types/prismrt.d.ts missing declarations for: ${missing.join(', ')}`);

  // M10 特定宣告與欄位
  assert(/export\s+class\s+Frustum\b/.test(dts), 'd.ts declares class Frustum');
  assert(/export\s+class\s+Raycaster\b/.test(dts), 'd.ts declares class Raycaster');
  assert(/export\s+interface\s+RaycasterHit\b/.test(dts), 'd.ts declares interface RaycasterHit');
  assert(/export\s+interface\s+RaycasterCoords\b/.test(dts), 'd.ts declares interface RaycasterCoords');
  assert(/\bversion\s*:\s*number\s*;/.test(dts), 'd.ts declares Geometry.version');
  assert(/\bfrustumCulling\??\s*:\s*boolean\s*;/.test(dts), 'd.ts declares frustumCulling option');
  assert(/\bculled\s*:\s*number\s*;/.test(dts), 'd.ts declares stats.culled');
  const hitIdx = dts.indexOf('interface RaycasterHit');
  const hitBlock = dts.slice(hitIdx, hitIdx + 520);
  for (const field of ['distance', 'point', 'normal', 'object', 'faceIndex', 'uv', 'instanceId']) {
    assert(new RegExp(`\\b${field}\\b`).test(hitBlock), `d.ts RaycasterHit.${field}`);
  }
  const frIdx = dts.indexOf('class Frustum');
  const frBlock = dts.slice(frIdx, frIdx + 700);
  for (const m of ['setFromProjectionMatrix', 'intersectsAABB', 'intersectsSphere']) {
    assert(new RegExp(`\\b${m}\\b`).test(frBlock), `d.ts Frustum.${m}`);
  }
  const rcIdx = dts.indexOf('class Raycaster');
  const rcBlock = dts.slice(rcIdx, rcIdx + 800);
  for (const m of ['set(', 'setFromCamera', 'intersectObject', 'intersectObjects']) {
    assert(rcBlock.includes(m), `d.ts Raycaster.${m}`);
  }
});

// ============ M11: east_asian / city / landscape / sakura / material / flare / clouds ============

test('M11: east_asian builders（六函數、曲線屋頂、userData、參數校驗）', () => {
  const pagoda = EAST.createPagoda();
  assert(pagoda.name === 'pagoda' && pagoda.userData.tiers === 5, 'pagoda basics');
  assert(pagoda.getObjectByName('pagoda_base') && pagoda.getObjectByName('pagoda_spire'), 'pagoda named children');
  assert(pagoda.userData.spireTop > pagoda.userData.topY, 'spireTop above topY');
  let tris = 0;
  pagoda.traverse((o) => { if (o.geometry && o.geometry.indices) tris += o.geometry.indices.length / 3; });
  assert(tris > 8000, `pagoda triangle budget ${tris}`);
  const hall = EAST.createTempleHall();
  assert(hall.name === 'temple_hall' && hall.userData.roofTop > 0, 'temple hall');
  const torii = EAST.createToriiGate();
  assert(torii.name === 'torii' && torii.children.length >= 4, 'torii');
  const bridge = EAST.createRedBridge();
  assert(bridge.name === 'red_bridge' && bridge.children.length >= 3, 'red bridge');
  const lantern = EAST.createStoneLantern({ lightStrength: 3 });
  assert(lantern.name === 'stone_lantern', 'stone lantern');
  const paper = EAST.createPaperLantern();
  assert(paper.name === 'paper_lantern' && paper instanceof S.Mesh, 'paper lantern');
  assertThrows(() => EAST.createPagoda({ tiers: 0 }), /PrismRT/);
  assertThrows(() => EAST.createRedBridge({ span: -1 }), /PrismRT/);
});

test('M11: city / landscape builders（格構塔、樓宇、路燈、山體）', () => {
  const tower = CITY.createLatticeTower();
  assert(tower.name === 'lattice_tower' && tower.userData.segments === 16, 'lattice tower');
  const building = CITY.createBuildingBlock();
  assert(building.name === 'building' && building.userData.floors === 8, 'building block');
  const lamp = CITY.createStreetLamp();
  assert(lamp.name === 'street_lamp' && Array.isArray(lamp.userData.arms), 'street lamp');
  const mountain = LAND.createMountain();
  assert(mountain.name === 'mountain' && mountain.positions.length > 1000, 'mountain geometry');
  assertThrows(() => CITY.createBuildingBlock({ floors: -1 }), /PrismRT/);
  assertThrows(() => LAND.createMountain({ height: 0 }), /PrismRT/);
});

test('M11: botany createSakuraTree（花瓣實例、枯枝模式、參數校驗）', () => {
  const sakura = BOT.createSakuraTree({ blossomCount: 200 });
  assert(sakura.name === 'sakura_tree' && sakura.userData.blossomCount === 200, 'sakura basics');
  assert(sakura.userData.leafMesh && sakura.userData.leafMesh.count >= 160, 'sakura blossom instances >= 80%');
  assert(sakura.userData.barkMesh && sakura.userData.petioleMesh, 'sakura bark/petiole');
  const bare = BOT.createSakuraTree({ blossomCount: 0 });
  assert(bare.userData.leafMesh === null, 'sakura bare branch mode');
  assertThrows(() => BOT.createSakuraTree({ blossomCount: -1 }), /PrismRT/);
});

test('M11: material 新 preset 與程序化 ID（brick=14 / roofTile=15）', () => {
  for (const name of ['brick', 'roofTile', 'sakura', 'vermilion', 'gold', 'frostedGlass']) {
    assert(MAT.Material.fromPreset(name) instanceof MAT.Material, `preset ${name}`);
  }
  const proc = readFileSync(join(ROOT, 'src/shaders/procedural.wgsl'), 'utf8');
  assert(proc.includes('case 14u') && proc.includes('case 15u'), 'procedural cases 14/15');
  assert(/fn\s+brickFace\b/.test(proc) && /fn\s+roofTileCell\b/.test(proc), 'procedural brick/roofTile fns');
});

test('M11: flare 與天空雲星（WGSL 拼接、binding、選項校驗）', async () => {
  const files = readdirSync(join(ROOT, 'src/shaders')).filter((f) => f.endsWith('.wgsl'));
  globalThis.__PRISM_INLINE_SHADERS__ = {};
  for (const f of files) globalThis.__PRISM_INLINE_SHADERS__[f] = readFileSync(join(ROOT, 'src/shaders', f), 'utf8');
  const { loadShader, SHADER_ENTRIES } = await import('../src/renderer/shader_loader.js');
  assert(SHADER_ENTRIES.includes('flare'), 'SHADER_ENTRIES includes flare');
  const flare = await loadShader('flare');
  assert(flare.includes('struct FlareParams') && flare.includes('fn main'), 'flare WGSL assembled');
  const blit = await loadShader('blit');
  assert(blit.includes('var flareTex') && blit.includes('flareStrength'), 'blit flare binding/composite');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('FLARE_DEFAULTS') && rsrc.includes('normalizeFlare'), 'renderer flare options');
  assert(GB.BLIT_PARAM_OFFSETS.reserved0 === 32, 'BlitParams.reserved0 offset');
  const hybrid = await loadShader('hybrid');
  assert(hybrid.includes('skyClouds') && hybrid.includes('skyStars'), 'sky clouds/stars in bsdf');
});

test('M11: types 覆蓋新 builders 與 flare', () => {
  const dts = readFileSync(join(ROOT, 'types/prismrt.d.ts'), 'utf8');
  for (const name of ['createPagoda', 'createTempleHall', 'createToriiGate', 'createRedBridge',
    'createStoneLantern', 'createPaperLantern', 'createLatticeTower', 'createBuildingBlock',
    'createStreetLamp', 'createMountain', 'createSakuraTree']) {
    assert(new RegExp(`export function ${name}\\b`).test(dts), `d.ts ${name}`);
  }
  assert(/flare\??\s*:/.test(dts), 'd.ts flare option');
});

// ============ M12：Atlas mipmap + 真 IBL ============

test('M12: Atlas mip 鏈（層尺寸、內缩無滲色、overflow）', () => {
  const atlas = new TextureAtlas({ maxSize: 64, padding: 2, name: 'm12' });
  const red = new Uint8ClampedArray(8 * 8 * 4);
  const blue = new Uint8ClampedArray(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    red.set([255, 0, 0, 255], i * 4);
    blue.set([0, 0, 255, 255], i * 4);
  }
  atlas.add('a', { width: 8, height: 8, data: red });
  atlas.add('b', { width: 8, height: 8, data: blue });
  atlas.build();
  const px = atlas.pixels;
  assert(Array.isArray(px.mipLevels) && px.mipLevels.length >= 2, 'mipLevels generated');
  assert(px.mipLevels[0] === px.data, 'level 0 is data');
  assert(atlas.mipLevelCount === px.mipLevels.length, 'mipLevelCount getter');
  for (let level = 0; level < px.mipLevels.length; level++) {
    assert(px.mipLevels[level].length === Math.max(1, px.width >> level) * Math.max(1, px.height >> level) * 4, `mip ${level} size`);
  }
  // 每級的 tile 核心不得出現對方顏色（紅區無藍、藍區無紅）
  const ra = atlas.getRect('a'), rb = atlas.getRect('b');
  for (let level = 1; level < px.mipLevels.length; level++) {
    // 低 mip 時兩 tile 會收斂到同一 texel，僅在仍可區分時檢查滲色
    if ((rb.x >> level) <= (ra.x >> level)) continue;
    const src = px.mipLevels[level];
    const w = Math.max(1, px.width >> level);
    const check = (r, noRed) => {
      const x0 = r.x >> level, y0 = r.y >> level;
      const x1 = Math.max(x0 + 1, (r.x + r.w) >> level);
      const y1 = Math.max(y0 + 1, (r.y + r.h) >> level);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const i = (y * w + x) * 4;
        assert(!(noRed ? src[i] > 200 : src[i + 2] > 200), `mip ${level} cross-tile bleed at ${x},${y}`);
      }
    };
    check(ra, false); // 紅區不得有藍
    check(rb, true);  // 藍區不得有紅
  }
  assertThrows(() => new TextureAtlas({ maxSize: 64, autoDownsample: false }).add('big', { width: 65, height: 1, data: new Uint8ClampedArray(65 * 4) }), /overflow/);
});

test('M12: shader 拼接（atlas lod / ibl entry / binding 宣告）', async () => {
  const files = readdirSync(join(ROOT, 'src/shaders')).filter((f) => f.endsWith('.wgsl'));
  globalThis.__PRISM_INLINE_SHADERS__ = {};
  for (const f of files) globalThis.__PRISM_INLINE_SHADERS__[f] = readFileSync(join(ROOT, 'src/shaders', f), 'utf8');
  const { loadShader, SHADER_ENTRIES } = await import('../src/renderer/shader_loader.js');
  assert(SHADER_ENTRIES.includes('ibl'), 'SHADER_ENTRIES includes ibl');

  const common = readFileSync(join(ROOT, 'src/shaders/common.wgsl'), 'utf8');
  assert(/fn atlasSample\([^\)]*lod:\s*i32\)/.test(common), 'atlasSample has lod: i32');
  assert(common.includes('textureLoad(tex, base + i00, l)'), 'atlasSample textureLoad uses lod');
  assert(common.includes('ATLAS_MAX_LEVEL'), 'atlas mip clamp constant');

  const pt = await loadShader('pathtrace');
  assert(pt.includes('atlasSample(atlasAlbedo, mat.albedoRect, uv, (texFlags & 16u) != 0u, 0)'), 'PT passes lod 0');
  const hybrid = await loadShader('hybrid');
  assert(hybrid.includes('atlasSampleAuto('), 'hybrid uses auto lod helper');
  assert(hybrid.includes('gAtlasDdx = dpdx(in.uv)') && hybrid.includes('length(gAtlasDdx)'), 'hybrid helper uses dpdx at uniform flow');
  assert(hybrid.includes('fn sampleEnv(') && hybrid.includes('textureSampleLevel(envSpec'), 'hybrid sampleEnv');
  assert(hybrid.includes('skyPrefilterFallback') && hybrid.includes('skyDiffuseFallback'), 'hybrid fallback kept');
  assert(hybrid.includes('params.flags.x & 64u'), 'hybrid IBL flag bit6');

  const ibl = await loadShader('ibl');
  assert(ibl.includes('struct CameraUBO') && ibl.includes('var<uniform> params: FrameParams'), 'ibl common/FrameParams');
  assert(ibl.includes('var<uniform> camera: CameraUBO'), 'ibl CameraUBO global');
  assert(ibl.includes('var envSpecOut: texture_storage_2d<rgba16float, write>'), 'ibl spec storage binding');
  assert(ibl.includes('var envIrrOut: texture_storage_2d<rgba16float, write>'), 'ibl irr storage binding');
  assert(ibl.includes('fn hammersley(') && ibl.includes('64u'), 'ibl Hammersley 64 samples');
  assert(ibl.includes('fn skyRadiance('), 'ibl reuses skyRadiance');
  assert(ibl.includes('fn main('), 'ibl compute entry');
});

test('M12: IBL 選項校驗、flag bit6、envParams 與 equirect 紋理建立', () => {
  assert(GB.FRAME_FLAG.IBL === 64, 'FRAME_FLAG.IBL bit6');
  assert(GB.FRAME_PARAM_OFFSETS.envParams === 224, 'envParams offset 224');
  assert(GB.FRAME_PARAMS_UBO_SIZE === 256, 'FrameParams stays 256 bytes');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('normalizeIbl') && rsrc.includes('IBL_SPEC_SIZES'), 'renderer ibl options');
  assert(rsrc.includes('flags |= FRAME_FLAG.IBL'), 'renderer writes ibl flag');
  assert(rsrc.includes('f32[56] = IBL_SPEC_SIZES'), 'renderer writes envParams');
  assert(rsrc.includes('mipLevelCount: IBL_MIP_LEVELS') && rsrc.includes('createComputePipeline'), 'renderer creates IBL mip texture + pipeline');
  assert(rsrc.includes('_iblDirty') && rsrc.includes('_encodeIBL'), 'renderer dirty recompute');
  // P0-A2：IBL 資源建立不得因啟動模式是 pathtrace 而被跳過（執行期 setMode('hybrid') 才可即時啟用）
  assert(!rsrc.includes("this.mode !== 'hybrid' || !ibl"), 'IBL resources must not be gated by startup mode');
  assert(rsrc.includes('if (!ibl || !ibl.enabled || !this.options.sky)'), 'IBL guard only checks option/sky');
  assert(rsrc.includes("if (mode === 'hybrid') this._iblDirty = true"), 'setMode marks IBL dirty when switching to hybrid');
  const hr = readFileSync(join(ROOT, 'src/renderer/realtime_hybrid.js'), 'utf8');
  assert(hr.includes("sampleType: 'unfilterable-float'") && hr.includes("type: 'non-filtering'"), 'hybrid env bindings');
  assert(hr.includes('refreshEnvBindGroup') && hr.includes('_computeEnvBindKey'), 'hybrid env bind cache key');
  const ar = readFileSync(join(ROOT, 'src/core/texture_atlas.js'), 'utf8');
  assert(ar.includes('mipLevels') && ar.includes('ATLAS_MAX_MIP_LEVELS'), 'atlas mipLevels');
});

test('M15: 發光體清單收錄 InstancedMesh（靜態契約）', () => {
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('pushEmissiveTriangles'), 'renderer has emissive triangle helper');
  assert(rsrc.includes('const emissiveListed = emissiveSampling && hasEmission && !transparent;'), 'emissiveListed no longer restricted to Mesh');
  assert(/if \(emissiveListed\) pushEmissiveTriangles\(item\.geometry, M, mat\);/.test(rsrc), 'mesh emissive triangles use helper');
  assert(/if \(emissiveListed\) pushEmissiveTriangles\(item\.geometry, worldM, mat\);/.test(rsrc), 'instanced emissive triangles expanded per instance');
  const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
  assert(agents.includes('發光體清單（M15）') && agents.includes('InstancedMesh'), 'AGENTS.md documents M15 emissive listing');
});

test('M16: HDRI loader（Radiance RGBE 解碼、RLE、翻轉、half-float、Sky/IBL 接線）', () => {
  assert(GB.FRAME_FLAG.HDRI === 128, 'FRAME_FLAG.HDRI bit7');
  const enc = new TextEncoder();
  const withHeader = (resLine, body) => {
    const head = enc.encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n${resLine}\n`);
    const out = new Uint8Array(head.length + body.length);
    out.set(head, 0); out.set(body, head.length);
    return out;
  };
  // 平坦 scanline：像素 (1,0,0) 與 (0,0,0)
  {
    const hdr = HDR.parseHDR(withHeader('-Y 1 +X 2', new Uint8Array([128, 0, 0, 129, 0, 0, 0, 0])));
    assert(hdr.width === 2 && hdr.height === 1, 'flat dims');
    assert(Math.abs(hdr.data[0] - 1) < 1e-6 && hdr.data[1] === 0 && hdr.data[2] === 0, 'flat pixel 0 = (1,0,0)');
    assert(hdr.data[3] === 0 && hdr.data[4] === 0 && hdr.data[5] === 0, 'flat pixel 1 = 0');
  }
  // 新式 RLE：寬 8，全部 (128,128,128,129)=1.0
  {
    const body = new Uint8Array([2, 2, 0, 8, 136, 128, 136, 128, 136, 128, 136, 129]);
    const hdr = HDR.parseHDR(withHeader('-Y 1 +X 8', body));
    assert(hdr.width === 8 && hdr.height === 1, 'rle dims');
    for (const i of [0, 7]) assert(Math.abs(hdr.data[i * 3] - 1) < 1e-6 && Math.abs(hdr.data[i * 3 + 2] - 1) < 1e-6, `rle pixel ${i} = 1`);
  }
  // +Y：檔案首行為底行 → 解出後垂直翻轉
  {
    // 每行 2 像素：檔案 row0 = [綠, 黑]、row1 = [紅, 黑]
    const body = new Uint8Array([
      0, 128, 0, 129, 0, 0, 0, 0,
      128, 0, 0, 129, 0, 0, 0, 0,
    ]);
    const hdr = HDR.parseHDR(withHeader('+Y 2 +X 2', body));
    assert(Math.abs(hdr.data[0] - 1) < 1e-6 && hdr.data[1] === 0, '+Y flip row0 = red');
    assert(hdr.data[6] === 0 && Math.abs(hdr.data[7] - 1) < 1e-6, '+Y flip row1 = green');
  }
  // half-float 轉換（1.0=0x3c00、0.5=0x3800、alpha=1.0）
  {
    const out = HDR.hdrToRGBA16F({ width: 1, height: 1, data: new Float32Array([1, 0.5, 0]) });
    assert(out[0] === 0x3c00 && out[1] === 0x3800 && out[2] === 0 && out[3] === 0x3c00, 'hdrToRGBA16F half values');
    assert(HDR.floatToHalf(2.0) === 0x4000, 'floatToHalf 2.0');
  }
  assertThrows(() => HDR.parseHDR(new Uint8Array(4)), /PrismRT/);
  assertThrows(() => HDR.parseHDR(enc.encode('not a hdr\n\n')), /PrismRT/);
  // 靜態接線：shader 宣告 + renderer 資源 + 打包改寫
  const bsdf = readFileSync(join(ROOT, 'src/shaders/bsdf.wgsl'), 'utf8');
  assert(bsdf.includes('fn envHdrRadiance(') && bsdf.includes('fn hdriEnabled('), 'bsdf hdri helpers');
  assert(bsdf.includes('if (hdriEnabled()) {'), 'skyRadiance branches to HDRI');
  const ibl = readFileSync(join(ROOT, 'src/shaders/ibl_prefilter.wgsl'), 'utf8');
  assert(ibl.includes('@binding(12) var envHdrTex') && ibl.includes('@binding(13) var envHdrSampler'), 'ibl hdri bindings');
  const hy = readFileSync(join(ROOT, 'src/shaders/hybrid.wgsl'), 'utf8');
  assert(hy.includes('@binding(18) var envHdrTex') && hy.includes('@binding(19) var envHdrSampler'), 'hybrid hdri bindings');
  const pt = readFileSync(join(ROOT, 'src/shaders/pathtrace.wgsl'), 'utf8');
  assert(pt.includes('@binding(19) var envHdrTex') && pt.includes('@binding(20) var envHdrSampler'), 'pt hdri bindings');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('_createHdriResources') && rsrc.includes('FRAME_FLAG.HDRI'), 'renderer hdri resources + flag');
  assert(rsrc.includes('sky.hdri'), 'renderer sky.hdri option');
  const bsrc = readFileSync(join(ROOT, 'scripts/bundle.mjs'), 'utf8');
  assert(bsrc.includes("'importers/hdr_loader.js'"), 'bundle rewrites hdr_loader fetch in standalone');
});

test('M17: 異質介質霧（fog.noise、3D 噪聲密度、數值積分反演）', () => {
  assert(GB.FRAME_PARAM_OFFSETS.fogNoise === 240 && !('reserved3' in GB.FRAME_PARAM_OFFSETS), 'fogNoise offset 240');
  const common = readFileSync(join(ROOT, 'src/shaders/common.wgsl'), 'utf8');
  assert(common.includes('fogNoise: vec4f'), 'FrameParams.fogNoise field');
  const bvh = readFileSync(join(ROOT, 'src/shaders/bvh.wgsl'), 'utf8');
  assert(bvh.includes('fn fogNoiseAmount(') && bvh.includes('fn fogLocalDensity('), 'bvh fog noise helpers');
  assert(bvh.includes('textureSampleLevel(noiseTex, noiseSampler'), 'fog density samples noise volume');
  assert(bvh.includes('for (var i = 0; i < 12; i = i + 1)'), 'mediumTransmittance numeric integration');
  const pt = readFileSync(join(ROOT, 'src/shaders/pathtrace.wgsl'), 'utf8');
  assert(pt.includes('targetTau = -log(1.0 - uS)') && pt.includes('fogLocalDensity(ro + rd * tMid)'), 'heterogeneous free-flight inversion');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('f32[60] = fogCfg.noise.amount') && rsrc.includes('f32[61] = fogCfg.noise.scale'), 'renderer packs fogNoise');
});

test('M18: Temporal reprojection（history UBO、重投影累積、選項校驗）', async () => {
  assert(GB.FRAME_FLAG.TEMPORAL === 256, 'FRAME_FLAG.TEMPORAL bit8');
  const pt = readFileSync(join(ROOT, 'src/shaders/pathtrace.wgsl'), 'utf8');
  assert(pt.includes('struct HistoryUBO') && pt.includes('prevViewProj: mat4x4f'), 'HistoryUBO struct');
  assert(pt.includes('@binding(21) var<uniform> history'), 'PT binding 21 history');
  assert(pt.includes('fn historyFetch(') && pt.includes('history.prevViewProj * vec4f(wpos, 1.0)'), 'reprojection math');
  assert(pt.includes('clamp(historyDepth, 0.0, 1e6)'), 'accum alpha stores history depth');
  const ptjs = readFileSync(join(ROOT, 'src/renderer/path_tracer.js'), 'utf8');
  assert(ptjs.includes('binding: 21') && ptjs.includes('buffer: r._historyBuffer'), 'PT bind group 21 history buffer');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('temporalReprojection') && rsrc.includes('_historyBuffer'), 'renderer temporal option + buffer');
  assert(rsrc.includes('this._prevVP.set(this._histVP.elements)'), 'renderer records previous view-projection');
  const { PrismRT } = await import('../src/renderer/renderer.js');
  const fakeCanvas = { getContext() { return null; } };
  const mk = (extra) => new PrismRT({ canvas: fakeCanvas, scene: new S.Scene(), ...extra });
  assertThrows(() => mk({ temporalReprojection: 'yes' }), /temporalReprojection/);
  assertThrows(() => mk({ fog: { noise: { amount: 2 } } }), /fog\.noise\.amount/);
  assertThrows(() => mk({ fog: { noise: { scale: 0 } } }), /fog\.noise\.scale/);
  assert(mk({}).options.temporalReprojection === true, 'temporalReprojection default true');
  assert(mk({ fog: { noise: true } }).options.fog.noise.amount === 0.6, 'fog noise defaults');
});

test('M20: 貼圖雙模式內聯（image_loader.resolveAssetURL + --html 資產表）', async () => {
  const IMG = await import('../src/importers/image_loader.js');
  assert(IMG.resolveAssetURL('assets/a.png') === 'assets/a.png', 'resolveAssetURL passthrough');
  globalThis.__PRISM_INLINE_ASSETS__ = { 'assets/a.png': 'data:image/png;base64,AA==' };
  assert(IMG.resolveAssetURL('assets/a.png') === 'data:image/png;base64,AA==', 'resolveAssetURL uses inline map');
  delete globalThis.__PRISM_INLINE_ASSETS__;
  assert(IMG.loadImagePixels && IMG.loadTextureInto, 'image_loader exports');

  const tmp = mkdtempSync(join(tmpdir(), 'prismrt-asset-'));
  try {
    const srcSpec = relative(tmp, join(ROOT, 'src/index.js')).split('\\').join('/');
    writeFileSync(join(tmp, 'tiny.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const page = `<!doctype html><html><body><canvas></canvas><script type="module">
import { loadTextureInto, loadImagePixels } from '${srcSpec}';
const p = ['./tiny.png'];
window.__a = [typeof loadTextureInto, typeof loadImagePixels, p];
</script></body></html>`;
    writeFileSync(join(tmp, 'in.html'), page, 'utf8');
    const outPath = join(tmp, 'out.html');
    execFileSync(process.execPath, [join(ROOT, 'scripts/bundle.mjs'), '--html', join(tmp, 'in.html'), '--out', outPath], { cwd: ROOT, stdio: 'pipe' });
    const html = readFileSync(outPath, 'utf8');
    assert(html.includes('__PRISM_INLINE_ASSETS__'), 'inline asset table injected');
    assert(html.includes('data:image/png;base64,'), 'local png inlined as data URI');
    assert(html.includes('"./tiny.png"') && html.includes('iVBORw0KGgo'), 'asset key + png bytes embedded');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('M21: 大規模光源 — Light CDF 二分選燈 + 256 燈上限', () => {
  assert(GB.MAX_LIGHTS === 256, 'MAX_LIGHTS raised to 256');
  const pt = readFileSync(join(ROOT, 'src/shaders/pathtrace.wgsl'), 'utf8');
  assert(pt.includes('struct LightPick') && pt.includes('fn pickAnalyticLight('), 'LightPick CDF helper');
  assert(pt.includes('lights[mid].params.z > u'), 'binary search over light CDF');
  assert(pt.includes('1.0 / max(pick.norm, 1e-8)'), 'power weight from CDF diff');
  assert(!pt.includes('min(params.info.z, 64u)'), 'no 64-light clamp in pathtrace');
  const hy = readFileSync(join(ROOT, 'src/shaders/hybrid.wgsl'), 'utf8');
  assert(!hy.includes('min(params.info.z, 64u)'), 'no 64-light clamp in hybrid');
  const rsrc = readFileSync(join(ROOT, 'src/renderer/renderer.js'), 'utf8');
  assert(rsrc.includes('M21') && rsrc.includes('cdf / totalPower'), 'renderer builds light CDF');
});

test('M22: Catmull-Clark 細分曲面（屬性、封閉、限制）', async () => {
  const { subdivideCatmullClark } = await import('../src/core/geometry.js');
  const base = GEO.createBeveledBox({ width: 1, height: 1, depth: 1, radius: 0.08, bevelSegments: 1, segments: 1 });
  const baseTris = base.indices.length / 3;
  const sub = subdivideCatmullClark(base, { level: 1 });
  assert(sub instanceof GEO.Geometry, 'returns Geometry');
  assert(sub.indices.length / 3 === baseTris * 6, `tri count ${sub.indices.length / 3} vs ${baseTris * 6}`);
  assert(sub.positions.length / 3 > base.positions.length / 3, 'vertex count grows');
  assert(sub.normals && sub.normals.length === sub.positions.length, 'normals filled');
  assert(sub.uvs.length === (sub.positions.length / 3) * 2, 'uvs sized');
  assert(sub.tangents && sub.tangents.length === (sub.positions.length / 3) * 4, 'tangents filled');
  assert(sub.curvature && sub.curvature.length === sub.positions.length / 3, 'curvature filled');
  for (let i = 0; i < sub.positions.length; i++) assert(Number.isFinite(sub.positions[i]), 'finite positions');
  const b0 = base.computeBounds(), b1 = sub.computeBounds();
  assert(Math.abs(b0.min.x - b1.min.x) < 0.15 && Math.abs(b0.max.y - b1.max.y) < 0.15, 'bounds near base (smoothing)');
  const lvl0 = subdivideCatmullClark(base, { level: 0 });
  assert(lvl0.indices.length === base.indices.length, 'level 0 is copy');
  assertThrows(() => subdivideCatmullClark(base, { level: 5 }), /level/);
  assertThrows(() => subdivideCatmullClark(null), /Geometry/);
});

test('M23: 藍噪聲抖動表（void-and-cluster，決定性/均勻/可重現）', async () => {
  const BN = await import('../src/core/blue_noise.js');
  const a = BN.generateBlueNoiseTile(16, 7);
  const b = BN.generateBlueNoiseTile(16, 7);
  const c = BN.generateBlueNoiseTile(16, 8);
  assert(a instanceof Uint8Array && a.length === 256, 'tile length');
  assert(a.every((v, i) => v === b[i]), 'deterministic same seed');
  let diff = 0; for (let i = 0; i < a.length; i++) if (a[i] !== c[i]) diff++;
  assert(diff > 50, 'seed changes tile');
  let sum = 0, mn = 255, mx = 0;
  for (let i = 0; i < a.length; i++) { sum += a[i]; if (a[i] < mn) mn = a[i]; if (a[i] > mx) mx = a[i]; }
  assert(mn < 16 && mx > 239, `range ${mn}..${mx}`);
  assert(Math.abs(sum / a.length - 127.5) < 45, 'roughly uniform mean');
  const rgba = BN.generateBlueNoiseRGBA(8, 1);
  assert(rgba.length === 8 * 8 * 4, 'RGBA length');
  assertThrows(() => BN.generateBlueNoiseTile(15, 1), /power of two/);
});

test('M24: FFT 海洋波高場（Phillips 波譜 + 2D 逆 FFT）', async () => {
  const W = await import('../src/core/water.js');
  const f = W.createOceanWaveField({ resolution: 16, worldSize: 20, windSpeed: 8, seed: 5 });
  assert(f.resolution === 16 && f.height.length === 256, 'field size');
  let sum = 0, sq = 0, mn = Infinity, mx = -Infinity, bad = 0;
  for (let i = 0; i < f.height.length; i++) {
    const v = f.height[i];
    if (!Number.isFinite(v)) { bad++; continue; }
    sum += v; sq += v * v; if (v < mn) mn = v; if (v > mx) mx = v;
  }
  assert(bad === 0, 'finite heights');
  const mean = sum / 256, variance = sq / 256 - mean * mean;
  assert(variance > 1e-8, `non-trivial variance ${variance}`);
  assert(Math.abs(mean) < 1 && mx > mn, 'zero-mean-ish wave field');
  const f2 = W.createOceanWaveField({ resolution: 16, worldSize: 20, windSpeed: 8, seed: 5 });
  assert(f.height.every((v, i) => v === f2.height[i]), 'deterministic same seed/time');
  const f3 = W.createOceanWaveField({ resolution: 16, worldSize: 20, windSpeed: 8, seed: 5, time: 1.5 });
  let changed = 0; for (let i = 0; i < f.height.length; i++) if (f.height[i] !== f3.height[i]) changed++;
  assert(changed > 100, 'time advances waves');
  assertThrows(() => W.createOceanWaveField({ resolution: 15 }), /power of two/);
  assertThrows(() => W.createOceanWaveField({ windSpeed: 0 }), /windSpeed/);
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
