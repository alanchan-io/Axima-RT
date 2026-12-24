// Axima-RT 東方建築建構器：寶塔、本堂、鳥居、朱紅拱橋、石燈籠、紙燈籠（純 CPU；與 AGENTS.md §10 builders → east_asian_builder.js 對應）

import { Vec3, Mat4 } from '../core/math.js';
import {
  Geometry, createBeveledBox, createCylinder, createSphere, createSweep, createLathe,
  transformGeometry, mergeGeometries,
} from '../core/geometry.js';
import { Material, hasMaterialPreset } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Axima-RT: ${label} expects an options object`);
  return value;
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

function _hexColor(value, label) {
  const v = _num(value, label);
  if (!Number.isInteger(v) || v < 0 || v > 0xffffff) throw new Error(`Axima-RT: ${label} must be an integer color in [0, 0xffffff]`);
  return v;
}

function _materialOverrides(value, allowedKeys, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`Axima-RT: ${label} must be an object mapping material roles to Material instances`);
  const out = {};
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`Axima-RT: ${label} unknown material role "${key}" (allowed: ${allowedKeys.join(', ')})`);
    const m = value[key];
    if (m === null || m === undefined) continue;
    if (!(m instanceof Material)) throw new Error(`Axima-RT: ${label}.${key} must be a Material instance`);
    out[key] = m;
  }
  return out;
}

/** 優先使用具名 preset；不存在時退回最接近的既有 preset（兩者皆無則大聲失敗） */
function _preset(name, overrides, fallbackName = null) {
  if (hasMaterialPreset(name)) return Material.fromPreset(name, overrides);
  if (fallbackName && hasMaterialPreset(fallbackName)) return Material.fromPreset(fallbackName, overrides);
  return Material.fromPreset(name, overrides);
}

const ROLE_PRESETS = {
  vermilion: ['vermilion', 'lacqueredWood'], // 朱漆：漆木為最接近的既有 preset
  darkWood: ['darkWood', 'walnut'],
  plaster: ['plaster', 'limestone'],
  roof: ['roofTile', 'stone'], // 瓦：屋瓦 preset 缺時退回石材
  gold: ['gold', 'brass'],
  bronze: ['bronze', 'brass'],
  stone: ['stone', 'granite'],
};

function _materialSet(overrides, roles) {
  const out = {};
  for (const role of roles) {
    const [name, fallback] = ROLE_PRESETS[role] ?? ['default', 'default'];
    out[role] = overrides[role] ?? _preset(name, undefined, fallback);
  }
  return out;
}

/** 發光材質：emissive preset 不存在時以一般 Material 建立，避免在舊版本執行期出錯 */
function _emissive(color, strength, name) {
  const params = { name, color, emissive: color, emissiveStrength: strength, roughness: 0.6, castShadow: false };
  if (hasMaterialPreset('emissive')) return _preset('emissive', params);
  return new Material(params);
}

// ---------- 幾何助手 ----------

function _moved(geo, x, y, z) {
  return transformGeometry(geo, new Mat4().makeTranslation(x, y, z));
}

function _quad(I, a, b, c, d) {
  I.push(a, b, c, a, c, d);
}

/** 12 三角的簡易盒（每面獨立頂點，computeNormals 得平面法線）；格柵/欄杆/斗拱用 */
function _box(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const faces = [
    [[x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]],       // +X
    [[-x, -y, z], [-x, y, z], [-x, y, -z], [-x, -y, -z]],   // -X
    [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]],       // +Y
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]],   // -Y
    [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]],       // +Z
    [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]],   // -Z
  ];
  const P = [], U = [], I = [];
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const f of faces) {
    const base = P.length / 3;
    for (let k = 0; k < 4; k++) {
      P.push(f[k][0], f[k][1], f[k][2]);
      U.push(uv[k][0], uv[k][1]);
    }
    _quad(I, base, base + 1, base + 2, base + 3);
  }
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'box' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 底面對齊 baseY 的簡易盒 */
function _boxAt(w, h, d, x, baseY, z) {
  return _moved(_box(w, h, d), x, baseY + h / 2, z);
}

function _cylAt(radius, height, x, yCenter, z, radialSegments = 10) {
  const geo = createCylinder({ radiusTop: radius, radiusBottom: radius, height, radialSegments, heightSegments: 1 });
  return _moved(geo, x, yCenter, z);
}

/** 矩形截面梁：沿折線路徑掃出（笠木、扶手、正脊用），端點封蓋 */
function _rectBeam(path, halfA, halfB) {
  const pts = path.map((p) => (p instanceof Vec3 ? p : new Vec3(p.x, p.y, p.z)));
  if (pts.length < 2) throw new Error('Axima-RT: _rectBeam requires at least 2 path points');
  const n = pts.length;
  const tangents = [];
  for (let i = 0; i < n; i++) {
    let dx, dy, dz;
    if (i === 0) { dx = pts[1].x - pts[0].x; dy = pts[1].y - pts[0].y; dz = pts[1].z - pts[0].z; }
    else if (i === n - 1) { dx = pts[i].x - pts[i - 1].x; dy = pts[i].y - pts[i - 1].y; dz = pts[i].z - pts[i - 1].z; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; dz = pts[i + 1].z - pts[i - 1].z; }
    const l = Math.hypot(dx, dy, dz);
    if (!(l > 1e-12)) throw new Error(`Axima-RT: _rectBeam degenerate tangent at ${i}`);
    tangents.push(new Vec3(dx / l, dy / l, dz / l));
  }
  const t0 = tangents[0];
  const ref = Math.abs(t0.y) < 0.9 ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1);
  let n0 = new Vec3(
    t0.y * ref.z - t0.z * ref.y,
    t0.z * ref.x - t0.x * ref.z,
    t0.x * ref.y - t0.y * ref.x,
  );
  n0 = n0.normalize();
  const frames = [n0];
  for (let i = 1; i < n; i++) {
    const t = tangents[i];
    const prev = frames[i - 1];
    const d = prev.x * t.x + prev.y * t.y + prev.z * t.z;
    const proj = new Vec3(prev.x - d * t.x, prev.y - d * t.y, prev.z - d * t.z);
    frames.push(proj.length() > 1e-8 ? proj.normalize() : n0.clone());
  }
  const P = [], U = [], I = [];
  const ring = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], t = tangents[i], nv = frames[i];
    const b = new Vec3(t.y * nv.z - t.z * nv.y, t.z * nv.x - t.x * nv.z, t.x * nv.y - t.y * nv.x);
    const corners = [
      [p.x + nv.x * halfA + b.x * halfB, p.y + nv.y * halfA + b.y * halfB, p.z + nv.z * halfA + b.z * halfB],
      [p.x + nv.x * halfA - b.x * halfB, p.y + nv.y * halfA - b.y * halfB, p.z + nv.z * halfA - b.z * halfB],
      [p.x - nv.x * halfA - b.x * halfB, p.y - nv.y * halfA - b.y * halfB, p.z - nv.z * halfA - b.z * halfB],
      [p.x - nv.x * halfA + b.x * halfB, p.y - nv.y * halfA + b.y * halfB, p.z - nv.z * halfA + b.z * halfB],
    ];
    const base = P.length / 3;
    for (let k = 0; k < 4; k++) {
      P.push(corners[k][0], corners[k][1], corners[k][2]);
      U.push(i / (n - 1), k / 4);
    }
    ring.push(base);
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      _quad(I, ring[i] + k, ring[i + 1] + k, ring[i + 1] + k2, ring[i] + k2);
    }
  }
  _quad(I, ring[0], ring[0] + 1, ring[0] + 2, ring[0] + 3);
  _quad(I, ring[n - 1] + 3, ring[n - 1] + 2, ring[n - 1] + 1, ring[n - 1]);
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'rectBeam' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 屋面高度：凹曲坡面 + 四角起翹；style='hip' 四坡攢尖、'gable' 入母屋 */
function _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style) {
  let s;
  if (style === 'gable') {
    const gableStart = 0.52;
    const au = Math.abs(u);
    const hip = au <= gableStart ? 0 : (au - gableStart) / (1 - gableStart);
    s = Math.max(Math.abs(v), hip);
  } else {
    s = Math.max(Math.abs(u), Math.abs(v));
  }
  s = Math.min(1, Math.max(0, s));
  const curvePower = 1 + 3.4 * eaveCurve; // eaveCurve 真實作用於頂點：>0 時坡面下凹
  const slope = eaveY + (ridgeY - eaveY) * Math.pow(1 - s, curvePower);
  const corner = Math.pow(Math.abs(u * v), 2) * Math.pow(s, 3); // 僅四角起翹
  return slope + eaveLift * corner;
}

/** 真實網格屋面：上表面 + 下表面（厚 roofThickness）+ 四周側壁 */
function _roofGeometry({ halfX, halfZ, eaveY, ridgeY, thickness, eaveLift, eaveCurve, segments, style }) {
  const n = segments;
  const rows = n + 1;
  const layerSize = rows * rows;
  const P = [], U = [], I = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i <= n; i++) {
      const u = -1 + (2 * i) / n;
      for (let j = 0; j <= n; j++) {
        const v = -1 + (2 * j) / n;
        const y = _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style);
        P.push(u * halfX, y - layer * thickness, v * halfZ);
        U.push((u + 1) / 2, (v + 1) / 2);
      }
    }
  }
  const top = (i, j) => i * rows + j;
  const bot = (i, j) => layerSize + i * rows + j;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      _quad(I, top(i, j), top(i, j + 1), top(i + 1, j + 1), top(i + 1, j));       // 上表面 +Y
      _quad(I, bot(i, j), bot(i + 1, j), bot(i + 1, j + 1), bot(i, j + 1));       // 下表面 -Y
    }
  }
  for (let i = 0; i < n; i++) _quad(I, top(i, 0), top(i + 1, 0), bot(i + 1, 0), bot(i, 0));       // -Z
  for (let j = 0; j < n; j++) _quad(I, top(n, j), top(n, j + 1), bot(n, j + 1), bot(n, j));       // +X
  for (let i = n; i > 0; i--) _quad(I, top(i, n), top(i - 1, n), bot(i - 1, n), bot(i, n));       // +Z
  for (let j = n; j > 0; j--) _quad(I, top(0, j), top(0, j - 1), bot(0, j - 1), bot(0, j));       // -X
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'roof' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 瓦壟、屋脊與檐口滾邊：皆為沿真實屋面高度取樣的 sweep */
function _roofDetails({ halfX, halfZ, eaveY, ridgeY, eaveLift, eaveCurve, style, ribCount, ribRadius }) {
  const lift = (u, v) => _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style) + ribRadius * 0.7;
  const at = (u, v) => new Vec3(u * halfX, lift(u, v), v * halfZ);
  const parts = [];
  const ribSteps = 5;

  // 四面斜坡的放射狀瓦壟
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [du, dv] of dirs) {
    for (let k = 0; k < ribCount; k++) {
      const f = -0.86 + (1.72 * (k + 0.5)) / ribCount;
      const path = [];
      for (let s = 0; s <= ribSteps; s++) {
        const t = 0.08 + (0.9 * s) / ribSteps;
        path.push(du !== 0 ? at(du * t, f * t) : at(f * t, dv * t));
      }
      parts.push(createSweep({ path, radius: ribRadius, radialSegments: 4, capStart: false, capEnd: false }));
    }
  }

  // 屋脊 / 垂脊
  const ridgeRadius = ribRadius * 2.1;
  if (style === 'gable') {
    const start = -0.52;
    const path = [];
    for (let i = 0; i <= 6; i++) path.push(at(start + (1.04 * i) / 6, 0));
    parts.push(createSweep({ path, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rp = [];
        for (let i = 0; i <= 5; i++) {
          const t = i / 5;
          rp.push(at(sx * (0.52 + 0.48 * t), sz * t));
        }
        parts.push(createSweep({ path: rp, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
  } else {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rp = [];
        for (let i = 0; i <= 5; i++) {
          const t = i / 5;
          rp.push(at(sx * t, sz * t));
        }
        parts.push(createSweep({ path: rp, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
  }

  // 檐口滾邊
  const edgeSteps = 8;
  for (let side = 0; side < 4; side++) {
    const ep = [];
    for (let i = 0; i <= edgeSteps; i++) {
      const t = -1 + (2 * i) / edgeSteps;
      if (side === 0) ep.push(at(t, -1));
      else if (side === 1) ep.push(at(1, t));
      else if (side === 2) ep.push(at(-t, 1));
      else ep.push(at(-1, -t));
    }
    parts.push(createSweep({ path: ep, radius: ribRadius * 1.35, radialSegments: 5, capStart: false, capEnd: false }));
  }
  return parts;
}

/** 拱橋橋面：分段薄板（上/下表面 + 兩側 + 兩端），真實跟隨拱形 */
function _archDeck(span, width, rise, segments, thickness) {
  const rows = segments + 1;
  const layerSize = rows * 2;
  const P = [], U = [], I = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i < rows; i++) {
      const t = i / segments;
      const x = (t - 0.5) * span;
      const y = rise * (1 - Math.pow(2 * t - 1, 2)) - layer * thickness;
      for (let j = 0; j < 2; j++) {
        P.push(x, y, (j - 0.5) * width);
        U.push(t, j);
      }
    }
  }
  const top = (i, j) => i * 2 + j;
  const bot = (i, j) => layerSize + i * 2 + j;
  for (let i = 0; i < segments; i++) {
    _quad(I, top(i, 0), top(i, 1), top(i + 1, 1), top(i + 1, 0));
    _quad(I, bot(i, 0), bot(i + 1, 0), bot(i + 1, 1), bot(i, 1));
    _quad(I, top(i, 0), top(i + 1, 0), bot(i + 1, 0), bot(i, 0));
    _quad(I, top(i, 1), bot(i, 1), bot(i + 1, 1), top(i + 1, 1));
  }
  _quad(I, top(0, 0), bot(0, 0), bot(0, 1), top(0, 1));
  _quad(I, top(segments, 1), bot(segments, 1), bot(segments, 0), top(segments, 0));
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'archDeck' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

// ---------- createPagoda ----------

/**
 * 五重塔：石基座 + 逐層柱壁窗欄杆 + 曲線起翹屋頂 + 斗拱 + 懸燈 + 相輪。
 * 每層寬度依 taper 收分，高度按 tierHeight/baseTierHeight 累加，相輪計入 spireTop。
 */
export function createPagoda(options = {}) {
  const p = _opts(options, 'createPagoda');
  const {
    tiers = 5, baseWidth = 4.2, tierHeight = 2.3, baseTierHeight = 2.9,
    taper = 0.86, roofOverhang = 0.95, roofThickness = 0.14,
    eaveLift = 0.34, eaveCurve = 0.22, columnRadius = 0.11,
    railing = true, brackets = true, lanterns = true, spireHeight = 4.6,
    core = true, materials,
  } = p;

  const T = _int(tiers, 'createPagoda tiers', 1, 24);
  const BW = _pos(baseWidth, 'createPagoda baseWidth');
  const TH = _pos(tierHeight, 'createPagoda tierHeight');
  const BTH = _pos(baseTierHeight, 'createPagoda baseTierHeight');
  const TP = _num(taper, 'createPagoda taper');
  if (!(TP > 0 && TP <= 1)) throw new Error('Axima-RT: createPagoda taper must be in (0, 1]');
  const OV = _nonNeg(roofOverhang, 'createPagoda roofOverhang');
  const RT = _pos(roofThickness, 'createPagoda roofThickness');
  const LIFT = _nonNeg(eaveLift, 'createPagoda eaveLift');
  const CURVE = _nonNeg(eaveCurve, 'createPagoda eaveCurve');
  const CR = _pos(columnRadius, 'createPagoda columnRadius');
  const SH = _pos(spireHeight, 'createPagoda spireHeight');
  const hasRailing = _bool(railing, 'createPagoda railing');
  const hasBrackets = _bool(brackets, 'createPagoda brackets');
  const hasLanterns = _bool(lanterns, 'createPagoda lanterns');
  const hasCore = _bool(core, 'createPagoda core');
  const overrides = _materialOverrides(materials, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone', 'lantern'], 'createPagoda materials');
  const mats = _materialSet(overrides, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone']);
  const lanternMat = overrides.lantern ?? _emissive(0xffb060, 3, 'pagoda_lantern');
  if (!(BW / 2 > CR * 2)) throw new Error('Axima-RT: createPagoda baseWidth is too small for columnRadius');

  const group = new Group('pagoda');

  // 石基座（頂面 y=0）
  const baseW = BW * 1.12;
  const baseGeo = mergeGeometries([
    _moved(createBeveledBox({ width: baseW, height: 0.42, depth: baseW, radius: 0.03, bevelSegments: 2, pivot: 'bottom' }), 0, -0.42, 0),
    _moved(createBeveledBox({ width: baseW * 0.9, height: 0.18, depth: baseW * 0.9, radius: 0.02, bevelSegments: 2, pivot: 'bottom' }), 0, -0.18, 0),
  ]);
  baseGeo.name = 'pagoda_base';
  group.add(new Mesh(baseGeo, mats.stone, { name: 'pagoda_base' }));

  const lanternProfile = [
    [0, -0.11], [0.055, -0.11], [0.075, -0.08], [0.085, 0], [0.075, 0.08], [0.055, 0.11], [0, 0.11],
  ];
  const lanternGeo = createLathe({ profile: lanternProfile, segments: 10 });

  let floorY = 0;
  let topY = 0;
  for (let i = 0; i < T; i++) {
    const idx = i + 1;
    const w = BW * Math.pow(TP, i);
    const th = i === 0 ? BTH : TH;
    const half = w / 2;
    const roofBaseY = floorY + th;
    const roofRise = Math.max(0.5, w * 0.32);
    const ridgeY = roofBaseY + roofRise;
    topY = ridgeY;

    const tier = new Group(`pagoda_tier_${idx}`);
    const inset = CR * 1.6;
    const cx = half - inset;
    const cz = half - inset;
    const colMidY = floorY + th / 2;

    // 朱紅柱：四角 + 四邊中柱
    const colParts = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) colParts.push(_cylAt(CR, th, sx * cx, colMidY, sz * cz));
      colParts.push(_cylAt(CR, th, sx * cx, colMidY, 0));
      colParts.push(_cylAt(CR, th, 0, colMidY, sx * cz));
    }
    const colsGeo = mergeGeometries(colParts);
    colsGeo.name = `pagoda_tier_${idx}_columns`;
    tier.add(new Mesh(colsGeo, mats.vermilion, { name: `pagoda_tier_${idx}_columns` }));

    // 白灰泥壁（底層正面留門洞）
    const wallH = th * 0.74;
    const wallBase = floorY + 0.06;
    const wallParts = [];
    if (i === 0) {
      const door = w * 0.22;
      const side = (w - 2 * inset - door) / 2;
      const zFace = cz - inset * 0.35;
      for (const sz of [-1, 1]) {
        wallParts.push(_boxAt(side, wallH, 0.07, -(door + side) / 2, wallBase, sz * zFace));
        wallParts.push(_boxAt(side, wallH, 0.07, (door + side) / 2, wallBase, sz * zFace));
      }
    } else {
      for (const sz of [-1, 1]) wallParts.push(_boxAt(w - 2 * inset, wallH, 0.07, 0, wallBase, sz * (cz - inset * 0.35)));
    }
    for (const sx of [-1, 1]) wallParts.push(_boxAt(0.07, wallH, w - 2 * inset, sx * (cx - inset * 0.35), wallBase, 0));
    const wallsGeo = mergeGeometries(wallParts);
    wallsGeo.name = `pagoda_tier_${idx}_walls`;
    tier.add(new Mesh(wallsGeo, mats.plaster, { name: `pagoda_tier_${idx}_walls` }));

    // 深木格柵窗：四面各二窗，每窗框 + 三直欞 + 二橫欞
    const winParts = [];
    const winW = w * 0.18;
    const winH = th * 0.34;
    const winY = floorY + th * 0.46;
    const bar = Math.max(0.018, CR * 0.22);
    const addWindow = (x, z, alongX) => {
      const bw = alongX ? winW : bar;
      const bd = alongX ? bar : winW;
      winParts.push(_moved(_box(bw, bar, bd), x, winY + winH / 2, z));
      winParts.push(_moved(_box(bw, bar, bd), x, winY - winH / 2, z));
      winParts.push(_moved(_box(bw, winH, bd), x, winY, z));
      for (let k = 0; k < 3; k++) {
        const off = ((k + 1) / 4 - 0.5) * winW;
        winParts.push(alongX
          ? _moved(_box(bar, winH, bar), x + off, winY, z)
          : _moved(_box(bar, winH, bar), x, winY, z + off));
      }
      for (let k = 0; k < 2; k++) {
        const off = ((k + 1) / 3 - 0.5) * winH;
        winParts.push(alongX
          ? _moved(_box(winW, bar, bar), x, winY + off, z)
          : _moved(_box(bar, bar, winW), x, winY + off, z));
      }
    };
    for (const sx of [-1, 1]) {
      const xFace = sx * (cx + CR * 0.4);
      for (const k of [-1, 1]) addWindow(xFace, k * w * 0.26, false);
      for (const k of [-1, 1]) addWindow(k * w * 0.26, sx * (cz + CR * 0.4), true);
    }
    const windowsGeo = mergeGeometries(winParts);
    windowsGeo.name = `pagoda_tier_${idx}_windows`;
    tier.add(new Mesh(windowsGeo, mats.darkWood, { name: `pagoda_tier_${idx}_windows` }));

    // 陽台欄杆
    if (hasRailing) {
      const railParts = [];
      const rY = roofBaseY - 0.04;
      const reach = half + OV * 0.55;
      const postH = 0.34;
      for (let side = 0; side < 4; side++) {
        const alongX = side < 2;
        const fixed = side % 2 === 0 ? -reach : reach;
        for (let k = 0; k <= 5; k++) {
          const t = -reach + (2 * reach * k) / 5;
          railParts.push(alongX
            ? _boxAt(0.05, postH, 0.05, t, rY, fixed)
            : _boxAt(0.05, postH, 0.05, fixed, rY, t));
        }
        for (const hh of [0.12, 0.3]) {
          railParts.push(alongX
            ? _moved(_box(2 * reach, 0.04, 0.05), 0, rY + hh, fixed)
            : _moved(_box(0.05, 0.04, 2 * reach), fixed, rY + hh, 0));
        }
      }
      const railGeo = mergeGeometries(railParts);
      railGeo.name = `pagoda_tier_${idx}_railing`;
      tier.add(new Mesh(railGeo, mats.vermilion, { name: `pagoda_tier_${idx}_railing` }));
    }

    // 檐下斗拱
    if (hasBrackets) {
      const bracketParts = [];
      const by = roofBaseY - 0.16;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const bxx = sx * cx, bzz = sz * cz;
          bracketParts.push(_boxAt(CR * 3.4, 0.055, CR * 1.3, bxx, by, bzz));
          bracketParts.push(_boxAt(CR * 1.3, 0.055, CR * 3.4, bxx, by + 0.06, bzz));
          bracketParts.push(_boxAt(CR * 2.6, 0.05, CR * 2.6, bxx, by + 0.12, bzz));
        }
      }
      for (const sx of [-1, 1]) {
        bracketParts.push(_boxAt(CR * 3.0, 0.05, CR * 1.2, sx * cx, by, 0));
        bracketParts.push(_boxAt(CR * 1.2, 0.05, CR * 3.0, 0, by, sx * cz));
      }
      const bracketGeo = mergeGeometries(bracketParts);
      bracketGeo.name = `pagoda_tier_${idx}_brackets`;
      tier.add(new Mesh(bracketGeo, mats.darkWood, { name: `pagoda_tier_${idx}_brackets` }));
    }

    // 曲線起翹屋頂：凹曲屋面 + 瓦壟 + 垂脊 + 檐口
    const roofArgs = {
      halfX: half + OV, halfZ: half + OV, eaveY: roofBaseY, ridgeY,
      thickness: RT, eaveLift: LIFT, eaveCurve: CURVE, segments: 14, style: 'hip',
    };
    const roofGeo = mergeGeometries([
      _roofGeometry(roofArgs),
      ..._roofDetails({ ...roofArgs, ribCount: 7, ribRadius: 0.03 }),
    ]);
    roofGeo.name = `pagoda_roof_${idx}`;
    tier.add(new Mesh(roofGeo, mats.roof, { name: `pagoda_roof_${idx}` }));

    // 四角懸掛紙燈籠
    if (hasLanterns) {
      const lParts = [];
      const reach = half + OV * 0.5;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          lParts.push(_moved(lanternGeo, sx * reach, roofBaseY - 0.42, sz * reach));
        }
      }
      const lGeo = mergeGeometries(lParts);
      lGeo.name = `pagoda_lantern_${idx}`;
      tier.add(new Mesh(lGeo, lanternMat, { name: `pagoda_lantern_${idx}`, castShadow: false }));
    }

    group.add(tier);
    floorY = roofBaseY + roofRise * 0.62;
  }

  // 相輪：lathe 九輪 + 寶珠
  const spireProfile = [[0, 0], [0.17, 0.02], [0.17, 0.06], [0, 0.09]];
  for (let k = 0; k < 9; k++) {
    const y0 = 0.13 + k * (SH * 0.082);
    const r = 0.34 * (1 - (0.6 * k) / 9);
    spireProfile.push([0, y0], [r, y0 + 0.012], [r, y0 + 0.032], [0, y0 + 0.05]);
  }
  spireProfile.push([0, SH * 0.75], [0.12, SH * 0.84], [0.19, SH * 0.9], [0.16, SH * 0.95], [0.08, SH * 0.99], [0, SH]);
  const spire = new Group('pagoda_spire');
  const spireGeo = _moved(createLathe({ profile: spireProfile, segments: 16 }), 0, topY, 0);
  spireGeo.name = 'pagoda_spire_rings';
  spire.add(new Mesh(spireGeo, mats.gold, { name: 'pagoda_spire_rings' }));
  group.add(spire);

  if (hasCore) {
    const coreGeo = _cylAt(CR * 0.7, topY, 0, topY / 2, 0, 8);
    coreGeo.name = 'pagoda_core';
    group.add(new Mesh(coreGeo, mats.darkWood, { name: 'pagoda_core' }));
  }

  group.userData = { tiers: T, tierHeight: TH, topY, spireTop: topY + SH };
  return group;
}

// ---------- createTempleHall ----------

/** 本堂／大殿：柱列、白壁格栅、入母屋風曲線大屋頂、正脊鬼瓦、石階、檐下斗拱。 */
export function createTempleHall(options = {}) {
  const p = _opts(options, 'createTempleHall');
  const {
    width = 10, depth = 6.5, height = 4.2, roofHeight = 2.7, roofOverhang = 1.1,
    eaveLift = 0.32, eaveCurve = 0.25, columns = 6, wallPanels = true,
    steps = 4, ridgeOrnaments = true, materials,
  } = p;

  const W = _pos(width, 'createTempleHall width');
  const D = _pos(depth, 'createTempleHall depth');
  const H = _pos(height, 'createTempleHall height');
  const RH = _pos(roofHeight, 'createTempleHall roofHeight');
  const OV = _nonNeg(roofOverhang, 'createTempleHall roofOverhang');
  const LIFT = _nonNeg(eaveLift, 'createTempleHall eaveLift');
  const CURVE = _nonNeg(eaveCurve, 'createTempleHall eaveCurve');
  const C = _int(columns, 'createTempleHall columns', 2, 24);
  const S = _int(steps, 'createTempleHall steps', 0, 24);
  const walls = _bool(wallPanels, 'createTempleHall wallPanels');
  const ornaments = _bool(ridgeOrnaments, 'createTempleHall ridgeOrnaments');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone'], 'createTempleHall materials'),
    ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone'],
  );
  if (!(W / 2 > 0.5)) throw new Error('Axima-RT: createTempleHall width is too small');
  if (!(D / 2 > 0.5)) throw new Error('Axima-RT: createTempleHall depth is too small');

  const group = new Group('temple_hall');

  // 石臺基（頂面 y=0）
  const baseGeo = mergeGeometries([
    _moved(createBeveledBox({ width: W + 0.9, height: 0.4, depth: D + 0.9, radius: 0.04, bevelSegments: 2, pivot: 'bottom' }), 0, -0.4, 0),
    _moved(createBeveledBox({ width: W + 0.5, height: 0.14, depth: D + 0.5, radius: 0.02, bevelSegments: 2, pivot: 'bottom' }), 0, -0.14, 0),
  ]);
  baseGeo.name = 'temple_base';
  group.add(new Mesh(baseGeo, mats.stone, { name: 'temple_base' }));

  const body = new Group('hall_body');
  const colR = Math.min(0.17, W / (C * 6));
  const marginX = W / 2 - colR - 0.18;
  const marginZ = D / 2 - colR - 0.18;
  const colParts = [];
  for (let k = 0; k < C; k++) {
    const x = -marginX + (2 * marginX * k) / (C - 1);
    colParts.push(_cylAt(colR, H, x, H / 2, -marginZ, 12));
    colParts.push(_cylAt(colR, H, x, H / 2, marginZ, 12));
  }
  const colGeo = mergeGeometries(colParts);
  colGeo.name = 'hall_columns';
  body.add(new Mesh(colGeo, mats.vermilion, { name: 'hall_columns' }));

  if (walls) {
    const wallParts = [];
    const wallH = H * 0.8;
    const doorW = W * 0.2;
    const wallBase = 0.04;
    for (const sz of [-1, 1]) {
      if (sz > 0) {
        const side = (W - doorW) / 2;
        for (const sx of [-1, 1]) wallParts.push(_boxAt(side, wallH, 0.09, sx * (doorW + side) / 2, wallBase, sz * (marginZ - 0.06)));
      } else {
        wallParts.push(_boxAt(W - 0.4, wallH, 0.09, 0, wallBase, sz * (marginZ - 0.06)));
      }
    }
    for (const sx of [-1, 1]) wallParts.push(_boxAt(0.09, wallH, D - 0.4, sx * (marginX - 0.06), wallBase, 0));
    const wallGeo = mergeGeometries(wallParts);
    wallGeo.name = 'hall_walls';
    body.add(new Mesh(wallGeo, mats.plaster, { name: 'hall_walls' }));

    const lattice = [];
    const bar = 0.03;
    const addPanel = (x, z, alongX, pw, ph, cy) => {
      const bw = alongX ? pw : bar, bd = alongX ? bar : pw;
      lattice.push(_moved(_box(bw, bar, bd), x, cy + ph / 2, z));
      lattice.push(_moved(_box(bw, bar, bd), x, cy - ph / 2, z));
      for (let k = 0; k < 4; k++) {
        lattice.push(alongX
          ? _moved(_box(bar, ph, bar), x + ((k + 1) / 5 - 0.5) * pw, cy, z)
          : _moved(_box(bar, ph, bar), x, cy, z + ((k + 1) / 5 - 0.5) * pw));
      }
      for (let k = 0; k < 3; k++) {
        lattice.push(alongX
          ? _moved(_box(pw, bar, bar), x, cy + ((k + 1) / 4 - 0.5) * ph, z)
          : _moved(_box(bar, bar, pw), x, cy + ((k + 1) / 4 - 0.5) * ph, z));
      }
    };
    for (const sz of [-1, 1]) {
      const z = sz * (marginZ + 0.02);
      const panelCenter = (doorW + (W - doorW) / 2) / 2;
      for (const sx of [-1, 1]) addPanel(sx * panelCenter, z, true, (W - doorW) * 0.4, H * 0.5, H * 0.46);
    }
    for (const sx of [-1, 1]) {
      for (const k of [-1, 1]) addPanel(sx * (marginX + 0.02), k * D * 0.23, false, D * 0.3, H * 0.5, H * 0.46);
    }
    const latticeGeo = mergeGeometries(lattice);
    latticeGeo.name = 'hall_lattice';
    body.add(new Mesh(latticeGeo, mats.darkWood, { name: 'hall_lattice' }));
  }

  // 額枋與斗拱
  const beamParts = [];
  for (const sz of [-1, 1]) beamParts.push(_moved(_box(2 * marginX + 0.3, 0.16, 0.2), 0, H - 0.08, sz * marginZ));
  for (const sx of [-1, 1]) beamParts.push(_moved(_box(0.2, 0.16, 2 * marginZ + 0.3), sx * marginX, H - 0.08, 0));
  for (let k = 0; k < C; k++) {
    const x = -marginX + (2 * marginX * k) / (C - 1);
    for (const sz of [-1, 1]) beamParts.push(_boxAt(0.42, 0.09, 0.16, x, H + 0.08, sz * marginZ));
  }
  const beamGeo = mergeGeometries(beamParts);
  beamGeo.name = 'hall_beams';
  body.add(new Mesh(beamGeo, mats.vermilion, { name: 'hall_beams' }));
  group.add(body);

  // 入母屋風曲線大屋頂
  const roofArgs = {
    halfX: W / 2 + OV, halfZ: D / 2 + OV, eaveY: H, ridgeY: H + RH,
    thickness: Math.max(0.12, RH * 0.055), eaveLift: LIFT, eaveCurve: CURVE, segments: 16, style: 'gable',
  };
  const roofGeo = mergeGeometries([
    _roofGeometry(roofArgs),
    ..._roofDetails({ ...roofArgs, ribCount: 9, ribRadius: 0.042 }),
  ]);
  roofGeo.name = 'roof';
  group.add(new Mesh(roofGeo, mats.roof, { name: 'roof' }));

  if (ornaments) {
    const ridgePath = [
      new Vec3(-roofArgs.halfX * 0.52, H + RH + 0.06, 0),
      new Vec3(0, H + RH + 0.06, 0),
      new Vec3(roofArgs.halfX * 0.52, H + RH + 0.06, 0),
    ];
    const ridgeGeo = _rectBeam(ridgePath, 0.11, 0.13);
    ridgeGeo.name = 'ridge_main';
    group.add(new Mesh(ridgeGeo, mats.roof, { name: 'ridge_main' }));

    const oniProfile = [[0, 0], [0.12, 0.01], [0.16, 0.08], [0.1, 0.18], [0.05, 0.24], [0, 0.26]];
    for (const sx of [-1, 1]) {
      const oniGeo = _moved(createLathe({ profile: oniProfile, segments: 8 }), sx * roofArgs.halfX * 0.52, H + RH + 0.04, 0);
      oniGeo.name = `ridge_onigawara_${sx < 0 ? 0 : 1}`;
      group.add(new Mesh(oniGeo, mats.gold, { name: `ridge_onigawara_${sx < 0 ? 0 : 1}` }));
    }
  }

  // 正面石階
  if (S > 0) {
    const stepParts = [];
    const stepW = Math.min(2.4, W * 0.32);
    const stepH = 0.15, stepD = 0.36;
    for (let i = 0; i < S; i++) {
      const topY = -0.03 - i * stepH;
      stepParts.push(_boxAt(stepW, stepH, stepD, 0, topY - stepH, D / 2 + OV + 0.18 + i * stepD * 0.82));
    }
    const stepGeo = mergeGeometries(stepParts);
    stepGeo.name = 'steps';
    group.add(new Mesh(stepGeo, mats.stone, { name: 'steps' }));
  }

  group.userData = { width: W, depth: D, height: H, roofTop: H + RH };
  return group;
}

// ---------- createToriiGate ----------

/** 朱紅鳥居：微內傾兩柱、貫、上緣微翹的笠木／島木、額束。 */
export function createToriiGate(options = {}) {
  const p = _opts(options, 'createToriiGate');
  const { width = 3.4, height = 3.4, pillarRadius = 0.17, topBeam = 0.34, materials } = p;
  const W = _pos(width, 'createToriiGate width');
  const H = _pos(height, 'createToriiGate height');
  const R = _pos(pillarRadius, 'createToriiGate pillarRadius');
  const TB = _pos(topBeam, 'createToriiGate topBeam');
  if (!(R < W / 2)) throw new Error('Axima-RT: createToriiGate pillarRadius must be < width/2');
  if (!(TB < H / 2)) throw new Error('Axima-RT: createToriiGate topBeam must be < height/2');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood'], 'createToriiGate materials'),
    ['vermilion', 'darkWood'],
  );

  const group = new Group('torii');
  for (const sx of [-1, 1]) {
    const x0 = sx * W / 2;
    const pillar = createSweep({
      path: [
        new Vec3(x0, 0, 0),
        new Vec3(x0 * 0.99, H * 0.5, 0),
        new Vec3(x0 * 0.965, H, 0),
      ],
      radius: R,
      radialSegments: 12,
      capStart: true,
      capEnd: true,
    });
    pillar.name = `torii_pillar_${sx < 0 ? 0 : 1}`;
    group.add(new Mesh(pillar, mats.vermilion, { name: `torii_pillar_${sx < 0 ? 0 : 1}` }));
  }

  const nuki = _moved(_box(W + 0.5, TB * 0.5, TB * 0.7), 0, H * 0.68, 0);
  nuki.name = 'torii_nuki';
  group.add(new Mesh(nuki, mats.vermilion, { name: 'torii_nuki' }));

  const lift = TB * 0.6;
  const capPath = (yOffset, scale) => [
    new Vec3(-W / 2 - 0.55 * scale, H + lift * scale + yOffset, 0),
    new Vec3(-W / 2 - 0.28 * scale, H + lift * 0.55 * scale + yOffset, 0),
    new Vec3(-W / 2, H + 0.02 + yOffset, 0),
    new Vec3(0, H + 0.06 + yOffset, 0),
    new Vec3(W / 2, H + 0.02 + yOffset, 0),
    new Vec3(W / 2 + 0.28 * scale, H + lift * 0.55 * scale + yOffset, 0),
    new Vec3(W / 2 + 0.55 * scale, H + lift * scale + yOffset, 0),
  ];
  const kasagi = _rectBeam(capPath(0, 1), TB * 0.38, TB * 0.5);
  kasagi.name = 'torii_kasagi';
  group.add(new Mesh(kasagi, mats.vermilion, { name: 'torii_kasagi' }));

  const shimaki = _rectBeam(capPath(-TB * 0.52, 0.94), TB * 0.26, TB * 0.4);
  shimaki.name = 'torii_shimaki';
  group.add(new Mesh(shimaki, mats.vermilion, { name: 'torii_shimaki' }));

  const gaku = _moved(_box(TB * 0.6, H * 0.12, TB * 0.42), 0, H * 0.85, 0);
  gaku.name = 'torii_gakuzuka';
  group.add(new Mesh(gaku, mats.darkWood, { name: 'torii_gakuzuka' }));
  return group;
}

// ---------- createRedBridge ----------

/** 朱紅拱橋：拱形橋面、兩側扶手 sweep、立柱與寶珠、兩端石橋墩。 */
export function createRedBridge(options = {}) {
  const p = _opts(options, 'createRedBridge');
  const {
    span = 6, width = 1.7, rise = 1.15, segments = 28,
    railHeight = 0.85, railPosts = 9, deckThickness = 0.08, materials,
  } = p;
  const SP = _pos(span, 'createRedBridge span');
  const W = _pos(width, 'createRedBridge width');
  const RISE = _pos(rise, 'createRedBridge rise');
  const SEG = _int(segments, 'createRedBridge segments', 4, 256);
  const RH = _pos(railHeight, 'createRedBridge railHeight');
  const RP = _int(railPosts, 'createRedBridge railPosts', 2, 64);
  const DT = _pos(deckThickness, 'createRedBridge deckThickness');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood', 'stone'], 'createRedBridge materials'),
    ['vermilion', 'darkWood', 'stone'],
  );
  if (!(DT < RISE)) throw new Error('Axima-RT: createRedBridge deckThickness must be < rise');

  const group = new Group('red_bridge');
  const archY = (t) => RISE * (1 - Math.pow(2 * t - 1, 2));

  const deckGeo = _archDeck(SP, W, RISE, SEG, DT);
  deckGeo.name = 'bridge_deck';
  group.add(new Mesh(deckGeo, mats.darkWood, { name: 'bridge_deck' }));

  const railPathSteps = Math.max(SEG, 24);
  for (const sz of [-1, 1]) {
    const z = sz * (W / 2 - 0.04);
    const railPath = [];
    for (let i = 0; i <= railPathSteps; i++) {
      const t = i / railPathSteps;
      railPath.push(new Vec3((t - 0.5) * SP, archY(t) + RH, z));
    }
    const railGeo = _rectBeam(railPath, 0.055, 0.055);
    railGeo.name = `bridge_rail_${sz < 0 ? 0 : 1}`;
    group.add(new Mesh(railGeo, mats.vermilion, { name: `bridge_rail_${sz < 0 ? 0 : 1}` }));

    const postParts = [];
    for (let i = 0; i < RP; i++) {
      const t = i / (RP - 1);
      const x = (t - 0.5) * SP;
      const base = archY(t) + DT * 0.4;
      const h = archY(t) + RH - base;
      postParts.push(_boxAt(0.075, h, 0.075, x, base, z));
      postParts.push(_moved(createSphere({ radius: 0.055, widthSegments: 8, heightSegments: 5 }), x, archY(t) + RH + 0.05, z));
    }
    const postGeo = mergeGeometries(postParts);
    postGeo.name = `bridge_posts_${sz < 0 ? 0 : 1}`;
    group.add(new Mesh(postGeo, mats.vermilion, { name: `bridge_posts_${sz < 0 ? 0 : 1}` }));
  }

  for (const sx of [-1, 1]) {
    const pierGeo = _moved(
      createBeveledBox({ width: 0.52, height: 0.72, depth: W + 0.28, radius: 0.03, bevelSegments: 2, pivot: 'bottom' }),
      sx * SP / 2, -0.72, 0,
    );
    pierGeo.name = `bridge_pier_${sx < 0 ? 0 : 1}`;
    group.add(new Mesh(pierGeo, mats.stone, { name: `bridge_pier_${sx < 0 ? 0 : 1}` }));
  }

  group.userData = { span: SP, width: W, rise: RISE };
  return group;
}

// ---------- createStoneLantern ----------

/** 石燈籠：lathe 基座／竿／中台／笠／寶珠，火袋四面開窗並可發光。 */
export function createStoneLantern(options = {}) {
  const p = _opts(options, 'createStoneLantern');
  const { height = 1.5, baseWidth = 0.62, lightColor = 0xffc880, lightStrength = 0, material } = p;
  const H = _pos(height, 'createStoneLantern height');
  const BW = _pos(baseWidth, 'createStoneLantern baseWidth');
  const LC = _hexColor(lightColor, 'createStoneLantern lightColor');
  const LS = _nonNeg(lightStrength, 'createStoneLantern lightStrength');
  let stoneMat;
  if (material === undefined || material === null) stoneMat = _preset('granite', undefined, 'stone');
  else if (material instanceof Material) stoneMat = material;
  else throw new Error('Axima-RT: createStoneLantern material must be a Material instance');

  const group = new Group('stone_lantern');
  const addLathe = (name, profile, segments, phiStart = 0) => {
    const geo = createLathe({ profile, segments, phiStart });
    geo.name = name;
    group.add(new Mesh(geo, stoneMat, { name }));
  };

  // 基座
  addLathe('lantern_base', [
    [0, 0], [BW * 0.5, 0], [BW * 0.52, H * 0.03], [BW * 0.42, H * 0.09], [BW * 0.34, H * 0.12], [0, H * 0.12],
  ], 4, Math.PI / 4);
  // 竿
  addLathe('lantern_pole', [
    [0, H * 0.12], [BW * 0.11, H * 0.12], [BW * 0.095, H * 0.4], [BW * 0.13, H * 0.42], [0, H * 0.42],
  ], 12);
  // 中台
  addLathe('lantern_middle', [
    [0, H * 0.42], [BW * 0.26, H * 0.42], [BW * 0.29, H * 0.45], [BW * 0.24, H * 0.5], [0, H * 0.5],
  ], 4, Math.PI / 4);

  // 火袋：上下 lathe 環 + 四角柱，四面留空為窗
  const fireParts = [
    createLathe({ profile: [[0, H * 0.5], [BW * 0.27, H * 0.5], [BW * 0.27, H * 0.525], [0, H * 0.525]], segments: 4, phiStart: Math.PI / 4 }),
    createLathe({ profile: [[0, H * 0.695], [BW * 0.27, H * 0.695], [BW * 0.27, H * 0.72], [0, H * 0.72]], segments: 4, phiStart: Math.PI / 4 }),
  ];
  const postH = H * 0.17;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      fireParts.push(_boxAt(BW * 0.075, postH, BW * 0.075, sx * BW * 0.21, H * 0.525, sz * BW * 0.21));
    }
  }
  const fireGeo = mergeGeometries(fireParts);
  fireGeo.name = 'lantern_firebox';
  group.add(new Mesh(fireGeo, stoneMat, { name: 'lantern_firebox' }));

  // 發光內芯：lightStrength > 0 才發光，否則 emissiveStrength = 0
  const lightMat = _emissive(LC, LS, 'lantern_firebox_light');
  const lightGeo = _moved(_box(BW * 0.34, H * 0.14, BW * 0.34), 0, H * 0.61, 0);
  lightGeo.name = 'lantern_firebox_light';
  group.add(new Mesh(lightGeo, lightMat, { name: 'lantern_firebox_light', castShadow: false }));

  // 笠（傘蓋）
  addLathe('lantern_roof', [
    [0, H * 0.72], [BW * 0.34, H * 0.72], [BW * 0.5, H * 0.78], [BW * 0.46, H * 0.83],
    [BW * 0.28, H * 0.88], [BW * 0.06, H * 0.9], [0, H * 0.9],
  ], 4, Math.PI / 4);
  // 寶珠
  addLathe('lantern_finial', [
    [0, H * 0.9], [BW * 0.08, H * 0.92], [BW * 0.1, H * 0.96], [BW * 0.06, H * 0.99], [0, H],
  ], 12);
  return group;
}

// ---------- createPaperLantern ----------

/** 紙燈籠：略鼓筒形 lathe + 竹骨環，發光色 × strength。 */
export function createPaperLantern(options = {}) {
  const p = _opts(options, 'createPaperLantern');
  const { radius = 0.14, height = 0.36, color = 0xff5a3c, strength = 6, ribs = 12 } = p;
  const R = _pos(radius, 'createPaperLantern radius');
  const H = _pos(height, 'createPaperLantern height');
  const C = _hexColor(color, 'createPaperLantern color');
  const S = _nonNeg(strength, 'createPaperLantern strength');
  const RIBS = _int(ribs, 'createPaperLantern ribs', 3, 64);

  const profile = [
    [0, -H / 2], [R * 0.55, -H / 2], [R * 0.8, -H * 0.42], [R, -H * 0.2],
    [R * 1.05, 0], [R, H * 0.2], [R * 0.8, H * 0.42], [R * 0.55, H / 2], [0, H / 2],
  ];
  const parts = [createLathe({ profile, segments: 20 })];

  // 竹骨環：位置沿筒形半徑取樣，閉合 sweep
  const ringRadiusAt = (y) => {
    const a = Math.abs(y) / (H / 2);
    return R * (1.05 - 0.5 * Math.pow(a, 2));
  };
  const ringSegments = 16;
  for (let i = 1; i <= RIBS; i++) {
    const y = -H / 2 + (H * i) / (RIBS + 1);
    const rr = ringRadiusAt(y) + 0.003;
    const path = [];
    for (let j = 0; j < ringSegments; j++) {
      const theta = (2 * Math.PI * j) / ringSegments;
      path.push(new Vec3(rr * Math.sin(theta), y, rr * Math.cos(theta)));
    }
    parts.push(createSweep({ path, radius: 0.005, radialSegments: 5, closed: true }));
  }
  const geo = mergeGeometries(parts);
  geo.name = 'paper_lantern';
  const mat = _emissive(C, S, 'paper_lantern');
  return new Mesh(geo, mat, { name: 'paper_lantern', castShadow: false });
}
