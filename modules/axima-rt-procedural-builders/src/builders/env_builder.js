// Axima-RT 環境類場景建構器：地面、反射水池、石板步道、草叢（純 CPU；與 AGENTS.md §10 builders → env_builder.js 對應）

import { Vec3, Quat, Mat4, PRNG, clamp } from '../core/math.js';
import { Geometry, createBeveledBox, createPlane, transformGeometry, mergeGeometries, scatterOnHeightField } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh, InstancedMesh } from '../core/scene.js';

// ---------- 參數驗證與通用助手 ----------

function _requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Axima-RT: ${label} expects an options object`);
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Axima-RT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`Axima-RT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`Axima-RT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`Axima-RT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`Axima-RT: ${label} must be a boolean`);
  return value;
}

/** PRNG 以位元運算消耗 seed，非整數會被靜默截斷，故要求整數 */
function _seed(value, label) {
  if (!Number.isInteger(value)) throw new Error(`Axima-RT: ${label} must be an integer`);
  return value;
}

function _heightFn(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'function') throw new Error(`Axima-RT: ${label} must be a function`);
  return value;
}

function _resolveMaterial(value, label, defaultFactory) {
  if (value === undefined || value === null) return defaultFactory();
  if (!(value instanceof Material)) throw new Error(`Axima-RT: ${label} must be a Material instance`);
  return value;
}

function _checkBevel(bevel, minHalf, label) {
  if (bevel > minHalf) {
    throw new Error(`Axima-RT: ${label} bevel ${bevel} does not fit within half-extent ${minHalf}`);
  }
}

/** 接受 [x, z] 或 { x, z }，驗證有限數值 */
function _toXZ(p, label) {
  let x, z;
  if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
    if (p.length < 2) throw new Error(`Axima-RT: ${label} must be [x, z]`);
    x = p[0]; z = p[1];
  } else if (p && typeof p === 'object') {
    x = p.x; z = p.z;
  } else {
    throw new Error(`Axima-RT: ${label} must be [x, z] or { x, z }`);
  }
  if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) {
    throw new Error(`Axima-RT: ${label} must have finite numeric x, z`);
  }
  return { x, z };
}

// ---------- createGround ----------

/**
 * 地面板：beveledBox（pivot bottom，幾何 y ∈ [0, thickness]）向下平移 thickness，
 * 使頂面恰好落在 y、底面在 y − thickness。
 */
export function createGround(params = {}) {
  _requireObject(params, 'createGround');
  const { width = 16, depth = 16, thickness = 0.12, bevel = 0.01, bevelSegments = 2, material = null, y = 0 } = params;
  const w = _pos(width, 'createGround width');
  const d = _pos(depth, 'createGround depth');
  const t = _pos(thickness, 'createGround thickness');
  const b = _nonNeg(bevel, 'createGround bevel');
  const B = _int(bevelSegments, 'createGround bevelSegments', 1);
  const yy = _num(y, 'createGround y');
  const mat = _resolveMaterial(material, 'createGround material', () => Material.fromPreset('concrete'));
  _checkBevel(b, Math.min(w / 2, d / 2, t / 2), 'createGround');

  const geometry = createBeveledBox({ width: w, height: t, depth: d, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  geometry.name = 'ground';
  const mesh = new Mesh(geometry, mat, { name: 'ground' });
  mesh.position.set(0, yy - t, 0);
  return mesh;
}

// ---------- createReflectingPool ----------

// 水面直接延伸至池沿內壁（水平面與垂直內壁相交，無共面問題）
const POOL_WATER_INSET = 0;

/**
 * 反射水池：Group('reflecting_pool') 內含
 * - pool_rim：四條 beveledBox 池沿合併（外緣 width×depth、內緣 innerW×innerD、頂面 y = rimHeight）
 * - pool_basin：池底平面（y = rimHeight − basinDepth）
 * - pool_water：水面平面（y = rimHeight − waterDrop、water:true、材質 waterSurface=true）
 */
export function createReflectingPool(params = {}) {
  _requireObject(params, 'createReflectingPool');
  const {
    width = 3.0, depth = 2.2, rimWidth = 0.14, rimHeight = 0.08, basinDepth = 0.1, waterDrop = 0.025,
    bevel = 0.01, bevelSegments = 3, rimMaterial = null, basinMaterial = null, waterMaterial = null,
  } = params;
  const W = _pos(width, 'createReflectingPool width');
  const D = _pos(depth, 'createReflectingPool depth');
  const rw = _pos(rimWidth, 'createReflectingPool rimWidth');
  const rh = _pos(rimHeight, 'createReflectingPool rimHeight');
  const bd = _nonNeg(basinDepth, 'createReflectingPool basinDepth');
  const drop = _nonNeg(waterDrop, 'createReflectingPool waterDrop');
  const b = _nonNeg(bevel, 'createReflectingPool bevel');
  const B = _int(bevelSegments, 'createReflectingPool bevelSegments', 1);
  if (!(rw * 2 < W)) throw new Error(`Axima-RT: createReflectingPool requires rimWidth * 2 < width (got ${rw * 2} vs ${W})`);
  if (!(rw * 2 < D)) throw new Error(`Axima-RT: createReflectingPool requires rimWidth * 2 < depth (got ${rw * 2} vs ${D})`);
  if (!(rh > drop)) throw new Error(`Axima-RT: createReflectingPool requires rimHeight > waterDrop (got ${rh} vs ${drop})`);
  if (!(bd > drop)) throw new Error(`Axima-RT: createReflectingPool requires basinDepth > waterDrop so the water surface stays above the basin (got ${bd} vs ${drop})`);
  const innerW = W - 2 * rw;
  const innerD = D - 2 * rw;
  if (!(innerW > POOL_WATER_INSET)) throw new Error(`Axima-RT: createReflectingPool inner width ${innerW} must be > ${POOL_WATER_INSET}`);
  if (!(innerD > POOL_WATER_INSET)) throw new Error(`Axima-RT: createReflectingPool inner depth ${innerD} must be > ${POOL_WATER_INSET}`);
  _checkBevel(b, Math.min(W / 2, rw / 2, rh / 2, innerD / 2), 'createReflectingPool');
  const rimMat = _resolveMaterial(rimMaterial, 'createReflectingPool rimMaterial', () => Material.fromPreset('concrete'));
  const basinMat = _resolveMaterial(basinMaterial, 'createReflectingPool basinMaterial', () => Material.fromPreset('slate', { color: 0x2b3238, roughness: 0.35 }));
  const waterMat = _resolveMaterial(waterMaterial, 'createReflectingPool waterMaterial', () => Material.fromPreset('water'));
  // 水面語意由材質旗標驅動（renderer 依此設 WATER flag 並啟用 params.flags bit3）
  waterMat.waterSurface = true;

  // 四條池沿：前後為全寬長條，左右為填滿內側深度的短條（端面貼合、不重疊共面）
  const longRail = createBeveledBox({ width: W, height: rh, depth: rw, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  const sideRail = createBeveledBox({ width: rw, height: rh, depth: innerD, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  const rimGeometry = mergeGeometries([
    transformGeometry(longRail, new Mat4().makeTranslation(0, 0, (D - rw) / 2)),
    transformGeometry(longRail, new Mat4().makeTranslation(0, 0, -(D - rw) / 2)),
    transformGeometry(sideRail, new Mat4().makeTranslation((W - rw) / 2, 0, 0)),
    transformGeometry(sideRail, new Mat4().makeTranslation(-(W - rw) / 2, 0, 0)),
  ]);
  rimGeometry.name = 'pool_rim';

  const rimMesh = new Mesh(rimGeometry, rimMat, { name: 'pool_rim' });

  const basinGeometry = createPlane({ width: innerW, depth: innerD });
  basinGeometry.name = 'pool_basin';
  const basinMesh = new Mesh(basinGeometry, basinMat, { name: 'pool_basin' });
  basinMesh.position.set(0, rh - bd, 0);

  const waterGeometry = createPlane({ width: innerW - POOL_WATER_INSET, depth: innerD - POOL_WATER_INSET });
  waterGeometry.name = 'pool_water';
  const waterMesh = new Mesh(waterGeometry, waterMat, { name: 'pool_water', water: true, castShadow: false });
  waterMesh.position.set(0, rh - drop, 0);

  const group = new Group('reflecting_pool');
  group.add(rimMesh, basinMesh, waterMesh);
  return group;
}

// ---------- createStonePath ----------

const STONE_PATH_MAX_SLABS = 2000;
const STONE_PATH_TILT_MAX = 0.02; // 弧度，約 1.15°，每塊石板繞局部 X/Z 的微傾

/**
 * 折線踏石步道：沿路徑弧長等距放置石板（中心自 slabLength/2 起、間隔 slabLength+gap），
 * 局部 +Z 對齊路徑切線，加入決定性抖動（側移、yaw、各軸 0.9..1.1 縮放、微傾）。
 * 回傳 Group('stone_path')，內含單一 InstancedMesh('stone_path_slabs')。
 */
export function createStonePath(params = {}) {
  _requireObject(params, 'createStonePath');
  const {
    path = [[-2, 0], [0, 0.2], [2, 0]],
    slabWidth = 0.62, slabLength = 0.46, thickness = 0.04, gap = 0.07,
    jitter = 0.03, rotJitter = 0.1, bevel = 0.01, bevelSegments = 2,
    seed = 7, heightFn = null, material = null,
  } = params;
  const sw = _pos(slabWidth, 'createStonePath slabWidth');
  const sl = _pos(slabLength, 'createStonePath slabLength');
  const t = _pos(thickness, 'createStonePath thickness');
  const g = _pos(gap, 'createStonePath gap');
  const jit = _nonNeg(jitter, 'createStonePath jitter');
  const rotJit = _nonNeg(rotJitter, 'createStonePath rotJitter');
  const b = _nonNeg(bevel, 'createStonePath bevel');
  const B = _int(bevelSegments, 'createStonePath bevelSegments', 1);
  const sd = _seed(seed, 'createStonePath seed');
  const hFn = _heightFn(heightFn, 'createStonePath heightFn');
  const mat = _resolveMaterial(material, 'createStonePath material', () => Material.fromPreset('slate'));
  _checkBevel(b, Math.min(sw / 2, sl / 2, t / 2), 'createStonePath');

  if (!Array.isArray(path) || path.length < 2) throw new Error('Axima-RT: createStonePath requires path with at least 2 points');
  const pts = path.map((p, i) => _toXZ(p, `createStonePath path[${i}]`));
  const n = pts.length;
  const segLen = new Array(n - 1);
  const cum = new Array(n);
  cum[0] = 0;
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
    const len = Math.hypot(dx, dz);
    if (!(len > 1e-9)) throw new Error(`Axima-RT: createStonePath path has a zero-length segment at index ${i}`);
    segLen[i] = len;
    cum[i + 1] = cum[i] + len;
  }
  const totalLen = cum[n - 1];
  const lenEps = 1e-9 * Math.max(1, totalLen, sl);
  if (totalLen + lenEps < sl) throw new Error(`Axima-RT: createStonePath path length ${totalLen} is shorter than slabLength ${sl}`);
  const step = sl + g;
  const usable = Math.max(0, totalLen - sl);
  const count = Math.floor(usable / step + 1e-9) + 1;
  if (count > STONE_PATH_MAX_SLABS) {
    throw new Error(`Axima-RT: createStonePath would place ${count} slabs (max ${STONE_PATH_MAX_SLABS}); lengthen slabs/gap or shorten the path`);
  }

  // 石板幾何採預設 center pivot：原點位於板厚中心，故 y = 地面高 + thickness·scaleY/2
  const geometry = createBeveledBox({ width: sw, height: t, depth: sl, radius: b, bevelSegments: B, segments: 1 });
  geometry.name = 'stone_path_slab';
  const inst = new InstancedMesh(geometry, mat, count, { name: 'stone_path_slabs' });

  const rng = new PRNG(sd);
  const axisY = new Vec3(0, 1, 0);
  const position = new Vec3();
  const scale = new Vec3();
  const qYaw = new Quat();
  const qTilt = new Quat();
  const scratch = new Mat4();
  let seg = 0; // 弧長 s 單調遞增，段索引只需前進
  for (let k = 0; k < count; k++) {
    const s = sl / 2 + k * step;
    while (seg < n - 2 && s > cum[seg + 1]) seg++;
    const tSeg = clamp((s - cum[seg]) / segLen[seg], 0, 1);
    const p0 = pts[seg], p1 = pts[seg + 1];
    const tx = (p1.x - p0.x) / segLen[seg], tz = (p1.z - p0.z) / segLen[seg];
    const px = p0.x + (p1.x - p0.x) * tSeg;
    const pz = p0.z + (p1.z - p0.z) * tSeg;
    const lateral = rng.range(-jit, jit);
    const x = px - tz * lateral;
    const z = pz + tx * lateral;
    const yaw = Math.atan2(tx, tz) + rng.range(-rotJit, rotJit);
    const sx = rng.range(0.9, 1.1);
    const sy = rng.range(0.9, 1.1);
    const sz = rng.range(0.9, 1.1);
    const tiltX = rng.range(-STONE_PATH_TILT_MAX, STONE_PATH_TILT_MAX);
    const tiltZ = rng.range(-STONE_PATH_TILT_MAX, STONE_PATH_TILT_MAX);
    const baseY = hFn ? hFn(x, z) : 0;
    if (typeof baseY !== 'number' || !Number.isFinite(baseY)) {
      throw new Error(`Axima-RT: createStonePath heightFn returned a non-finite value at (${x}, ${z})`);
    }
    qYaw.setFromAxisAngle(axisY, yaw);
    qTilt.setFromEuler(tiltX, 0, tiltZ, 'XYZ');
    const q = qYaw.multiply(qTilt).normalize();
    position.set(x, baseY + t * sy / 2, z);
    scale.set(sx, sy, sz);
    inst.setMatrixAt(k, { position, quaternion: q, scale }, scratch);
  }
  inst.computeBounds();

  const group = new Group('stone_path');
  group.add(inst);
  return group;
}

// ---------- createGrassPatch ----------

const GRASS_MAX_COUNT = 20000;
// 葉片剖面（比例相對於 bladeHeight / bladeWidth）：中段高度 0.6、寬度 0.7、前彎 0.2；葉尖前彎 0.48
const BLADE_MID_HEIGHT = 0.6;
const BLADE_MID_WIDTH = 0.7;
const BLADE_MID_BEND = 0.2;
const BLADE_TIP_BEND = 0.48;
const BLADE_NORMAL_RADIAL = 0.35; // 法線徑向偏置；其餘朝 +Y，讓草叢近似接受天空/地面漫射

/**
 * 單叢草幾何：3 片葉片繞 Y 旋轉 0°/120°/240°，每片 2 個三角形（下段 base→mid、上段 mid→tip），
 * 共 6 三角形；局部 +Z 為向外前彎方向，形成略向外傾的葉形。
 */
function _createGrassTuftGeometry(bladeHeight, bladeWidth) {
  const h = bladeHeight, w = bladeWidth;
  const midY = h * BLADE_MID_HEIGHT;
  const midZ = h * BLADE_MID_BEND;
  const tipZ = h * BLADE_TIP_BEND;
  const hw = w * 0.5;
  const mw = w * BLADE_MID_WIDTH * 0.5;
  const positions = [], normals = [], uvs = [], indices = [];
  for (let blade = 0; blade < 3; blade++) {
    const phi = (blade * Math.PI * 2) / 3;
    const c = Math.cos(phi), s = Math.sin(phi);
    // 局部 (x 寬度, y 高度, z 前彎) → 繞 Y 旋轉 phi；UV：u 沿寬 0..1、v 沿高 0..1
    const local = [
      [-hw, 0, 0, 0, 0],                        // baseL
      [hw, 0, 0, 1, 0],                         // baseR
      [0, midY, midZ, 0.5, BLADE_MID_HEIGHT],   // midCentre（下段三角形頂點）
      [-mw, midY, midZ, 0, BLADE_MID_HEIGHT],   // midL
      [mw, midY, midZ, 1, BLADE_MID_HEIGHT],    // midR
      [0, h, tipZ, 0.5, 1],                     // tip
    ];
    const base = positions.length / 3;
    for (let i = 0; i < local.length; i++) {
      const lx = local[i][0], ly = local[i][1], lz = local[i][2];
      const x = lx * c + lz * s;
      const z = -lx * s + lz * c;
      positions.push(x, ly, z);
      let rx = x, rz = z;
      const rl = Math.hypot(rx, rz);
      if (rl > 1e-9) { rx /= rl; rz /= rl; } else { rx = s; rz = c; }
      const nx = rx * BLADE_NORMAL_RADIAL, ny = 1, nz = rz * BLADE_NORMAL_RADIAL;
      const nl = Math.hypot(nx, ny, nz);
      normals.push(nx / nl, ny / nl, nz / nl);
      uvs.push(local[i][3], local[i][4]);
    }
    // 纏繞使幾何法線朝上後方（+Y、−Z 局部），與朝上的著色法線一致
    indices.push(base, base + 2, base + 1, base + 3, base + 5, base + 4);
  }
  const geometry = new Geometry({ positions, normals, uvs, indices, name: 'grass_tuft' });
  geometry.ensureAttributes(); // 由 UV/法線補算切線與曲率
  geometry.computeBounds();
  return geometry;
}

/**
 * 草叢：在 bounds 內以 scatterOnHeightField 散佈 count 叢草，每叢隨機 yaw、scaleY 0.6..1.3、
 * 水平縮放 0.8..1.2，底部貼合高度場。回傳 InstancedMesh('grass_patch', { wind })。
 */
export function createGrassPatch(params = {}) {
  _requireObject(params, 'createGrassPatch');
  const {
    bounds = { minX: -3, maxX: 3, minZ: -3, maxZ: 3 },
    count = 2000, seed = 11, bladeHeight = 0.14, bladeWidth = 0.012,
    heightFn = null, material = null, minSpacing = 0.0, wind = true,
  } = params;
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds)) {
    throw new Error('Axima-RT: createGrassPatch bounds must be an object { minX, maxX, minZ, maxZ }');
  }
  const minX = _num(bounds.minX, 'createGrassPatch bounds.minX');
  const maxX = _num(bounds.maxX, 'createGrassPatch bounds.maxX');
  const minZ = _num(bounds.minZ, 'createGrassPatch bounds.minZ');
  const maxZ = _num(bounds.maxZ, 'createGrassPatch bounds.maxZ');
  if (!(minX < maxX)) throw new Error(`Axima-RT: createGrassPatch bounds must satisfy minX < maxX (got ${minX} vs ${maxX})`);
  if (!(minZ < maxZ)) throw new Error(`Axima-RT: createGrassPatch bounds must satisfy minZ < maxZ (got ${minZ} vs ${maxZ})`);
  const n = _int(count, 'createGrassPatch count', 0, GRASS_MAX_COUNT);
  const sd = _seed(seed, 'createGrassPatch seed');
  const bh = _pos(bladeHeight, 'createGrassPatch bladeHeight');
  const bw = _pos(bladeWidth, 'createGrassPatch bladeWidth');
  const hFn = _heightFn(heightFn, 'createGrassPatch heightFn');
  const ms = _nonNeg(minSpacing, 'createGrassPatch minSpacing');
  const useWind = _bool(wind, 'createGrassPatch wind');
  const mat = _resolveMaterial(material, 'createGrassPatch material', () => Material.fromPreset('leaf', {
    color: 0x7fae4a, procedural: 'none', translucency: 0.55, translucencyColor: 0x9bd05a,
    subsurface: 0.15, roughness: 0.7, normalScale: 0.6,
  }));

  const fieldFn = hFn ?? ((x, z) => 0);
  // minSpacing = 0 時 scatterOnHeightField 不啟用間距網格（見 geometry.js），可支撐預設 2000 叢
  const points = scatterOnHeightField(fieldFn, {
    bounds: { minX, maxX, minZ, maxZ },
    count: n, seed: sd, minSpacing: ms, minNormalY: 0.001,
  });

  const geometry = _createGrassTuftGeometry(bh, bw);
  const mesh = new InstancedMesh(geometry, mat, points.length, { name: 'grass_patch', wind: useWind });
  const rng = new PRNG(sd);
  const axisY = new Vec3(0, 1, 0);
  const q = new Quat();
  const scale = new Vec3();
  const scratch = new Mat4();
  for (let i = 0; i < points.length; i++) {
    const p = points[i].position;
    q.setFromAxisAngle(axisY, rng.range(0, Math.PI * 2));
    const sy = rng.range(0.6, 1.3);
    const sxz = rng.range(0.8, 1.2);
    scale.set(sxz, sy, sxz);
    mesh.setMatrixAt(i, { position: p, quaternion: q, scale }, scratch);
  }
  mesh.computeBounds();
  return mesh;
}
