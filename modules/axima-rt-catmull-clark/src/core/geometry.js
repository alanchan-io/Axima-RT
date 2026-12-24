// Axima-RT 幾何核心：Geometry 類別、程序化幾何生成器、幾何工具與登錄表（與 AGENTS.md §10 對應）

import { Vec3, AABB, PRNG, clamp, computeNormals, computeCurvature } from './math.js';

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

function _int(value, label, min) {
  if (!Number.isInteger(value) || value < min) throw new Error(`Axima-RT: ${label} must be an integer >= ${min}`);
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`Axima-RT: ${label} must be a boolean`);
  return value;
}

function _toF32(data, label) {
  if (data instanceof Float32Array) return data;
  if (ArrayBuffer.isView(data)) {
    if (data instanceof DataView) throw new Error(`Axima-RT: ${label} must be a numeric TypedArray`);
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: ${label}[${i}] must be a finite number`);
      out[i] = v;
    }
    return out;
  }
  if (Array.isArray(data)) {
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: ${label}[${i}] must be a finite number`);
      out[i] = v;
    }
    return out;
  }
  throw new Error(`Axima-RT: ${label} must be a TypedArray`);
}

function _toU32(data, label) {
  if (data instanceof Uint32Array) return data;
  const convert = (len) => {
    const out = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const v = data[i];
      if (!Number.isInteger(v) || v < 0) throw new Error(`Axima-RT: ${label}[${i}] must be a non-negative integer`);
      out[i] = v;
    }
    return out;
  };
  if (Array.isArray(data)) return convert(data.length);
  if (ArrayBuffer.isView(data) && !(data instanceof DataView)) return convert(data.length);
  throw new Error(`Axima-RT: ${label} must be a TypedArray`);
}

function _checkFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) throw new Error(`Axima-RT: ${label}[${i}] is not finite`);
  }
}

function _toPoint3(p, label) {
  if (!p || typeof p !== 'object') throw new Error(`Axima-RT: ${label} must be a Vec3 or [x, y, z]`);
  let x, y, z;
  if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
    if (p.length < 3) throw new Error(`Axima-RT: ${label} must have 3 components`);
    x = p[0]; y = p[1]; z = p[2];
  } else {
    x = p.x; y = p.y; z = p.z;
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`Axima-RT: ${label} must have finite numeric x, y, z`);
  }
  return new Vec3(x, y, z);
}

/**
 * 局部切線計算（與 math.computeTangents 相同契約：XYZ + handedness w）。
 * math.js 目前的 Gram-Schmidt 步驟有誤（會把切線投影成法線方向），
 * 故在此以正確的 t - n(n·t) 實作，確保切線恆垂直法線。
 */
function _computeTangents(positions, normals, uvs, indices) {
  const vertexCount = Math.floor(positions.length / 3);
  const tan1 = new Float64Array(vertexCount * 3);
  const tan2 = new Float64Array(vertexCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const a = ia * 3, b = ib * 3, c = ic * 3;
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2];
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2];
    const ua = ia * 2, ub = ib * 2, uc = ic * 2;
    const du1 = uvs[ub] - uvs[ua], dv1 = uvs[ub + 1] - uvs[ua + 1];
    const du2 = uvs[uc] - uvs[ua], dv2 = uvs[uc + 1] - uvs[ua + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (det === 0 || !Number.isFinite(det)) continue;
    const r = 1 / det;
    const sx = (e1x * dv2 - e2x * dv1) * r, sy = (e1y * dv2 - e2y * dv1) * r, sz = (e1z * dv2 - e2z * dv1) * r;
    const tx = (e2x * du1 - e1x * du2) * r, ty = (e2y * du1 - e1y * du2) * r, tz = (e2z * du1 - e1z * du2) * r;
    tan1[a] += sx; tan1[b] += sx; tan1[c] += sx;
    tan1[a + 1] += sy; tan1[b + 1] += sy; tan1[c + 1] += sy;
    tan1[a + 2] += sz; tan1[b + 2] += sz; tan1[c + 2] += sz;
    tan2[a] += tx; tan2[b] += tx; tan2[c] += tx;
    tan2[a + 1] += ty; tan2[b + 1] += ty; tan2[c + 1] += ty;
    tan2[a + 2] += tz; tan2[b + 2] += tz; tan2[c + 2] += tz;
  }
  const out = new Float32Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    let nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    let nl = Math.hypot(nx, ny, nz);
    if (!(nl > 1e-12)) { nx = 0; ny = 1; nz = 0; nl = 1; }
    nx /= nl; ny /= nl; nz /= nl;
    let tx = tan1[i * 3], ty = tan1[i * 3 + 1], tz = tan1[i * 3 + 2];
    const ndt = nx * tx + ny * ty + nz * tz;
    tx -= nx * ndt; ty -= ny * ndt; tz -= nz * ndt;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-8) {
      let ax = 1, ay = 0, az = 0;
      if (Math.abs(nx) >= 0.9) { ax = 0; ay = 1; az = 0; }
      tx = ny * az - nz * ay; ty = nz * ax - nx * az; tz = nx * ay - ny * ax;
      tl = Math.hypot(tx, ty, tz);
      if (!(tl > 1e-12)) { tx = 0; ty = 0; tz = 1; tl = 1; }
      out[i * 4] = tx / tl; out[i * 4 + 1] = ty / tl; out[i * 4 + 2] = tz / tl; out[i * 4 + 3] = 1;
      continue;
    }
    tx /= tl; ty /= tl; tz /= tl;
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
    const w = cx * tan2[i * 3] + cy * tan2[i * 3 + 1] + cz * tan2[i * 3 + 2] < 0 ? -1 : 1;
    out[i * 4] = tx; out[i * 4 + 1] = ty; out[i * 4 + 2] = tz; out[i * 4 + 3] = w;
  }
  return out;
}

/** 以頂點法線決定三角形纏繞（使幾何法線 · 頂點法線 > 0）；退化三角形略過 */
function _emitTriangle(indices, P, N, a, b, c) {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
  const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
  const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
  if (Math.hypot(gx, gy, gz) <= 1e-16) return;
  const nx = N[a * 3] + N[b * 3] + N[c * 3];
  const ny = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1];
  const nz = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2];
  if (gx * nx + gy * ny + gz * nz < 0) indices.push(a, c, b);
  else indices.push(a, b, c);
}

/** 四邊形 (a,b,c,d) 拆成兩個三角形，各依自身頂點法線決定纏繞；退化三角形略過 */
function _emitQuad(indices, P, N, a, b, c, d) {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const bx = P[b * 3] - ax, by = P[b * 3 + 1] - ay, bz = P[b * 3 + 2] - az;
  const cx = P[c * 3] - ax, cy = P[c * 3 + 1] - ay, cz = P[c * 3 + 2] - az;
  const dx = P[d * 3] - ax, dy = P[d * 3 + 1] - ay, dz = P[d * 3 + 2] - az;
  const n1x = by * cz - bz * cy, n1y = bz * cx - bx * cz, n1z = bx * cy - by * cx;
  const n2x = cy * dz - cz * dy, n2y = cz * dx - cx * dz, n2z = cx * dy - cy * dx;
  const nax = N[a * 3], nay = N[a * 3 + 1], naz = N[a * 3 + 2];
  const nbx = N[b * 3], nby = N[b * 3 + 1], nbz = N[b * 3 + 2];
  const ncx = N[c * 3], ncy = N[c * 3 + 1], ncz = N[c * 3 + 2];
  const ndx = N[d * 3], ndy = N[d * 3 + 1], ndz = N[d * 3 + 2];
  if (Math.hypot(n1x, n1y, n1z) > 1e-16) {
    const vx = nax + nbx + ncx, vy = nay + nby + ncy, vz = naz + nbz + ncz;
    if (n1x * vx + n1y * vy + n1z * vz < 0) indices.push(a, c, b); else indices.push(a, b, c);
  }
  if (Math.hypot(n2x, n2y, n2z) > 1e-16) {
    const vx = nax + ncx + ndx, vy = nay + ncy + ndy, vz = naz + ncz + ndz;
    if (n2x * vx + n2y * vy + n2z * vz < 0) indices.push(a, d, c); else indices.push(a, c, d);
  }
}

/** 由 plain arrays 建立完整 Geometry（含切線、曲率、bounds） */
function _finalize(name, P, N, U, I) {
  const positions = new Float32Array(P);
  const normals = new Float32Array(N);
  const uvs = new Float32Array(U);
  const indices = new Uint32Array(I);
  const g = new Geometry({
    positions,
    normals,
    uvs,
    tangents: _computeTangents(positions, normals, uvs, indices),
    curvature: computeCurvature(positions, normals, indices),
    indices,
    name,
  });
  g.computeBounds();
  return g;
}

// ---------- Geometry ----------

export class Geometry {
  constructor(params = {}) {
    _requireObject(params, 'Geometry');
    const { positions, normals = null, uvs = null, tangents = null, curvature = null, indices, name = '' } = params;
    if (positions === undefined || positions === null) throw new Error('Axima-RT: Geometry requires positions');
    if (indices === undefined || indices === null) throw new Error('Axima-RT: Geometry requires indices');
    if (typeof name !== 'string') throw new Error('Axima-RT: Geometry name must be a string');
    const pos = _toF32(positions, 'Geometry positions');
    if (pos.length === 0 || pos.length % 3 !== 0) {
      throw new Error(`Axima-RT: Geometry positions length ${pos.length} must be a positive multiple of 3`);
    }
    _checkFinite(pos, 'Geometry positions');
    const vertexCount = pos.length / 3;
    const idx = _toU32(indices, 'Geometry indices');
    if (idx.length % 3 !== 0) throw new Error(`Axima-RT: Geometry indices length ${idx.length} must be a multiple of 3`);
    for (let i = 0; i < idx.length; i++) {
      if (idx[i] >= vertexCount) throw new Error(`Axima-RT: Geometry indices[${i}] = ${idx[i]} out of range [0, ${vertexCount})`);
    }
    let nrm = null;
    if (normals !== null && normals !== undefined) {
      nrm = _toF32(normals, 'Geometry normals');
      if (nrm.length !== pos.length) throw new Error(`Axima-RT: Geometry normals length ${nrm.length} must equal positions length ${pos.length}`);
      _checkFinite(nrm, 'Geometry normals');
    }
    let uv;
    if (uvs !== null && uvs !== undefined) {
      uv = _toF32(uvs, 'Geometry uvs');
      if (uv.length !== vertexCount * 2) throw new Error(`Axima-RT: Geometry uvs length ${uv.length} must equal 2 * vertexCount (${vertexCount * 2})`);
      _checkFinite(uv, 'Geometry uvs');
    } else {
      uv = new Float32Array(vertexCount * 2);
    }
    let tan = null;
    if (tangents !== null && tangents !== undefined) {
      tan = _toF32(tangents, 'Geometry tangents');
      if (tan.length !== vertexCount * 4) throw new Error(`Axima-RT: Geometry tangents length ${tan.length} must equal 4 * vertexCount (${vertexCount * 4})`);
      _checkFinite(tan, 'Geometry tangents');
    }
    let curv;
    if (curvature !== null && curvature !== undefined) {
      curv = _toF32(curvature, 'Geometry curvature');
      if (curv.length !== vertexCount) throw new Error(`Axima-RT: Geometry curvature length ${curv.length} must equal vertexCount (${vertexCount})`);
      _checkFinite(curv, 'Geometry curvature');
    } else {
      curv = new Float32Array(vertexCount);
    }
    this.positions = pos;
    this.normals = nrm;
    this.uvs = uv;
    this.tangents = tan;
    this.curvature = curv;
    this.indices = idx;
    this.name = name;
    this.bounds = null;
    this.version = 0;
  }

  get vertexCount() { return this.positions.length / 3; }

  get triangleCount() { return this.indices.length / 3; }

  computeBounds() {
    if (this.bounds) return this.bounds;
    const p = this.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    this.bounds = new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
    return this.bounds;
  }

  /** 以 computeNormals(positions, indices) 重算並回傳 geometry.normals */
  computeNormals() {
    this.normals = computeNormals(this.positions, this.indices);
    return this.normals;
  }

  computeTangents() {
    const vc = this.positions.length / 3;
    if (!this.uvs || this.uvs.length !== vc * 2) throw new Error('Axima-RT: Geometry.computeTangents requires uvs with length 2 * vertexCount');
    if (!this.normals || this.normals.length !== vc * 3) this.normals = computeNormals(this.positions, this.indices);
    this.tangents = _computeTangents(this.positions, this.normals, this.uvs, this.indices);
    return this.tangents;
  }

  ensureAttributes() {
    const vc = this.positions.length / 3;
    if (!this.normals || this.normals.length !== vc * 3) this.normals = computeNormals(this.positions, this.indices);
    if (!this.uvs || this.uvs.length !== vc * 2) this.uvs = new Float32Array(vc * 2);
    if (!this.tangents || this.tangents.length !== vc * 4) this.tangents = _computeTangents(this.positions, this.normals, this.uvs, this.indices);
    if (!this.curvature || this.curvature.length !== vc) this.curvature = computeCurvature(this.positions, this.normals, this.indices);
    return this;
  }

  clone() {
    return new Geometry({
      positions: new Float32Array(this.positions),
      normals: this.normals ? new Float32Array(this.normals) : null,
      uvs: new Float32Array(this.uvs),
      tangents: this.tangents ? new Float32Array(this.tangents) : null,
      curvature: new Float32Array(this.curvature),
      indices: new Uint32Array(this.indices),
      name: this.name,
    });
  }
}

// ---------- createBeveledBox ----------

export function createBeveledBox(params = {}) {
  _requireObject(params, 'createBeveledBox');
  const { width = 1, height = 1, depth = 1, radius = 0.05, bevelSegments = 3, segments = 1, pivot = 'center' } = params;
  const w = _pos(width, 'createBeveledBox width');
  const h = _pos(height, 'createBeveledBox height');
  const d = _pos(depth, 'createBeveledBox depth');
  const rad = _num(radius, 'createBeveledBox radius');
  const B = _int(bevelSegments, 'createBeveledBox bevelSegments', 1);
  const S = _int(segments, 'createBeveledBox segments', 1);
  if (pivot !== 'center' && pivot !== 'bottom') throw new Error(`Axima-RT: createBeveledBox pivot must be "center" or "bottom" (got "${pivot}")`);

  const half = [w / 2, h / 2, d / 2];
  const r = clamp(rad, 0, Math.min(half[0], half[1], half[2]));
  const inner = [half[0] - r, half[1] - r, half[2] - r];
  // 每軸取樣：負倒角區、平面區、正倒角區
  const axisCoords = (ax) => {
    const H = half[ax], IN = inner[ax];
    const vals = [];
    for (let i = 0; i <= B; i++) vals.push(-H + (H - IN) * (i / B));
    for (let i = 1; i <= S; i++) vals.push(-IN + 2 * IN * (i / S));
    for (let i = 1; i <= B; i++) vals.push(IN + (H - IN) * (i / B));
    return vals;
  };
  const coords = [axisCoords(0), axisCoords(1), axisCoords(2)];
  const ns = coords[0].length;
  // u/v 軸對應：±X→(z,y)、±Y→(x,z)、±Z→(x,y)
  const faces = [
    { axis: 0, sign: 1, u: 2, v: 1 },
    { axis: 0, sign: -1, u: 2, v: 1 },
    { axis: 1, sign: 1, u: 0, v: 2 },
    { axis: 1, sign: -1, u: 0, v: 2 },
    { axis: 2, sign: 1, u: 0, v: 1 },
    { axis: 2, sign: -1, u: 0, v: 1 },
  ];
  const P = [], N = [], U = [], I = [];
  const yShift = pivot === 'bottom' ? h / 2 : 0;
  for (const f of faces) {
    const base = P.length / 3;
    const cu = coords[f.u], cv = coords[f.v];
    for (let iu = 0; iu < ns; iu++) {
      for (let iv = 0; iv < ns; iv++) {
        const p = [0, 0, 0];
        p[f.axis] = f.sign * half[f.axis];
        p[f.u] = cu[iu];
        p[f.v] = cv[iv];
        const qx = clamp(p[0], -inner[0], inner[0]);
        const qy = clamp(p[1], -inner[1], inner[1]);
        const qz = clamp(p[2], -inner[2], inner[2]);
        const ox = p[0] - qx, oy = p[1] - qy, oz = p[2] - qz;
        const ol = Math.hypot(ox, oy, oz);
        let nx, ny, nz;
        if (ol < 1e-9) {
          nx = f.axis === 0 ? f.sign : 0;
          ny = f.axis === 1 ? f.sign : 0;
          nz = f.axis === 2 ? f.sign : 0;
        } else {
          nx = ox / ol; ny = oy / ol; nz = oz / ol;
        }
        P.push(qx + nx * r, qy + ny * r + yShift, qz + nz * r);
        N.push(nx, ny, nz);
        U.push((p[f.u] + half[f.u]) / (2 * half[f.u]), (p[f.v] + half[f.v]) / (2 * half[f.v]));
      }
    }
    for (let iu = 0; iu < ns - 1; iu++) {
      for (let iv = 0; iv < ns - 1; iv++) {
        const a = base + iu * ns + iv;
        const b = base + (iu + 1) * ns + iv;
        const c = base + (iu + 1) * ns + iv + 1;
        const e = base + iu * ns + iv + 1;
        _emitQuad(I, P, N, a, b, c, e);
      }
    }
  }
  return _finalize('beveledBox', P, N, U, I);
}

// ---------- createLathe ----------

export function createLathe(params = {}) {
  _requireObject(params, 'createLathe');
  const { profile, segments = 48, phiStart = 0, phiLength = Math.PI * 2 } = params;
  if (!Array.isArray(profile) || profile.length < 2) throw new Error('Axima-RT: createLathe requires profile [[r, y], ...] with at least 2 points');
  const m = profile.length;
  const pts = [];
  for (let i = 0; i < m; i++) {
    const p = profile[i];
    if (!p || typeof p !== 'object' || p.length < 2) throw new Error(`Axima-RT: createLathe profile[${i}] must be [r, y]`);
    const rr = _nonNeg(p[0], `createLathe profile[${i}][0] (r)`);
    const yy = _num(p[1], `createLathe profile[${i}][1] (y)`);
    if (i > 0) {
      const prev = pts[i - 1];
      if (Math.hypot(rr - prev.r, yy - prev.y) < 1e-12) throw new Error(`Axima-RT: createLathe profile has a zero-length segment at index ${i}`);
    }
    pts.push({ r: rr, y: yy });
  }
  const seg = _int(segments, 'createLathe segments', 1);
  const start = _num(phiStart, 'createLathe phiStart');
  const length = _num(phiLength, 'createLathe phiLength');
  if (length === 0) throw new Error('Axima-RT: createLathe phiLength must be non-zero');

  const cum = new Array(m);
  cum[0] = 0;
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].r - pts[i - 1].r, pts[i].y - pts[i - 1].y);
  const totalLen = cum[m - 1];
  // 2D 徑向截面法線 n2 = normalize(dy, -dr)（profile 前進方向右側）
  const n2 = new Array(m);
  for (let i = 0; i < m; i++) {
    let dr, dy;
    if (i === 0) { dr = pts[1].r - pts[0].r; dy = pts[1].y - pts[0].y; }
    else if (i === m - 1) { dr = pts[m - 1].r - pts[m - 2].r; dy = pts[m - 1].y - pts[m - 2].y; }
    else { dr = pts[i + 1].r - pts[i - 1].r; dy = pts[i + 1].y - pts[i - 1].y; }
    let l = Math.hypot(dr, dy);
    if (l < 1e-12) {
      // 中央差分退化（封閉迴圈端點）：改用相鄰線段的極限
      if (i > 0) { dr = pts[i].r - pts[i - 1].r; dy = pts[i].y - pts[i - 1].y; l = Math.hypot(dr, dy); }
      if (l < 1e-12 && i < m - 1) { dr = pts[i + 1].r - pts[i].r; dy = pts[i + 1].y - pts[i].y; l = Math.hypot(dr, dy); }
    }
    n2[i] = l < 1e-12 ? { x: 0, y: 1 } : { x: dy / l, y: -dr / l };
  }
  const cols = seg + 1;
  const P = [], N = [], U = [], I = [];
  for (let i = 0; i < m; i++) {
    const p = pts[i], nn = n2[i];
    for (let j = 0; j <= seg; j++) {
      const t = j / seg;
      const phi = start + t * length;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      P.push(p.r * sp, p.y, p.r * cp);
      if (p.r <= 1e-12) {
        N.push(0, nn.y >= 0 ? 1 : -1, 0);
      } else {
        N.push(nn.x * sp, nn.y, nn.x * cp);
      }
      U.push(t, cum[i] / totalLen);
    }
  }
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  return _finalize('lathe', P, N, U, I);
}

// ---------- createSweep ----------

function _vec3Cross(a, b) {
  return new Vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}

function _projectPerp(v, axis) {
  const d = v.x * axis.x + v.y * axis.y + v.z * axis.z;
  const x = v.x - axis.x * d, y = v.y - axis.y * d, z = v.z - axis.z * d;
  const l = Math.hypot(x, y, z);
  if (l < 1e-9) return null;
  return new Vec3(x / l, y / l, z / l);
}

function _anyPerp(t) {
  // 與 t 最不平行的座標軸做 cross 取得初始 normal
  const ax = Math.abs(t.x), ay = Math.abs(t.y), az = Math.abs(t.z);
  const axis = ax <= ay && ax <= az ? new Vec3(1, 0, 0) : (ay <= az ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1));
  const n = _vec3Cross(t, axis);
  const l = Math.hypot(n.x, n.y, n.z);
  if (!(l > 1e-9)) throw new Error('Axima-RT: createSweep failed to build a perpendicular frame');
  return n.set(n.x / l, n.y / l, n.z / l);
}

export function createSweep(params = {}) {
  _requireObject(params, 'createSweep');
  const { path, radius = 0.02, radialSegments = 12, closed = false, capStart = true, capEnd = true } = params;
  const isClosed = _bool(closed, 'createSweep closed');
  const doCapStart = _bool(capStart, 'createSweep capStart');
  const doCapEnd = _bool(capEnd, 'createSweep capEnd');
  const R = _int(radialSegments, 'createSweep radialSegments', 3);
  if (!Array.isArray(path) || path.length < 2) throw new Error('Axima-RT: createSweep requires path with at least 2 points');
  const n = path.length;
  if (isClosed && n < 3) throw new Error('Axima-RT: createSweep closed path requires at least 3 points');
  const pts = path.map((p, i) => _toPoint3(p, `createSweep path[${i}]`));
  for (let i = 1; i < n; i++) {
    if (pts[i].distanceTo(pts[i - 1]) < 1e-9) throw new Error(`Axima-RT: createSweep path contains a duplicate point at index ${i}`);
  }
  if (isClosed && pts[0].distanceTo(pts[n - 1]) < 1e-9) throw new Error('Axima-RT: createSweep path first and last points coincide on a closed path');
  let radii;
  if (typeof radius === 'number') {
    const rr = _pos(radius, 'createSweep radius');
    radii = new Array(n).fill(rr);
  } else if (Array.isArray(radius) || (ArrayBuffer.isView(radius) && !(radius instanceof DataView))) {
    if (radius.length !== n) throw new Error(`Axima-RT: createSweep radius array length ${radius.length} must equal path length ${n}`);
    radii = new Array(n);
    for (let i = 0; i < n; i++) radii[i] = _pos(radius[i], `createSweep radius[${i}]`);
  } else {
    throw new Error('Axima-RT: createSweep radius must be a number or an array of numbers');
  }
  // 路徑切線 T_i（相鄰點差分）
  const tangents = new Array(n);
  for (let i = 0; i < n; i++) {
    let dx, dy, dz;
    if (isClosed) {
      const prev = pts[(i + n - 1) % n], next = pts[(i + 1) % n];
      dx = next.x - prev.x; dy = next.y - prev.y; dz = next.z - prev.z;
    } else if (i === 0) {
      dx = pts[1].x - pts[0].x; dy = pts[1].y - pts[0].y; dz = pts[1].z - pts[0].z;
    } else if (i === n - 1) {
      dx = pts[n - 1].x - pts[n - 2].x; dy = pts[n - 1].y - pts[n - 2].y; dz = pts[n - 1].z - pts[n - 2].z;
    } else {
      dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; dz = pts[i + 1].z - pts[i - 1].z;
    }
    let l = Math.hypot(dx, dy, dz);
    if (l < 1e-9) {
      // 尖角折返（前後點重合）：退回前一段方向，再退回後一段
      const hasPrev = isClosed || i > 0;
      const hasNext = isClosed || i < n - 1;
      if (hasPrev) {
        const p = pts[(i + n - 1) % n];
        dx = pts[i].x - p.x; dy = pts[i].y - p.y; dz = pts[i].z - p.z;
        l = Math.hypot(dx, dy, dz);
      }
      if (l < 1e-9 && hasNext) {
        const q = pts[(i + 1) % n];
        dx = q.x - pts[i].x; dy = q.y - pts[i].y; dz = q.z - pts[i].z;
        l = Math.hypot(dx, dy, dz);
      }
    }
    if (!(l > 1e-12)) throw new Error(`Axima-RT: createSweep cannot determine tangent at path index ${i}`);
    tangents[i] = new Vec3(dx / l, dy / l, dz / l);
  }
  // 平行移動框架
  const frames = new Array(n);
  frames[0] = _anyPerp(tangents[0]);
  for (let i = 1; i < n; i++) frames[i] = _projectPerp(frames[i - 1], tangents[i]) || _anyPerp(tangents[i]);
  if (isClosed) {
    // 量測首尾框架扭轉角並沿路徑均勻補償，使封閉管無縫
    const endN = _projectPerp(frames[n - 1], tangents[0]);
    if (endN) {
      const N0 = frames[0];
      const B0 = _vec3Cross(tangents[0], N0);
      const twist = Math.atan2(endN.dot(B0), endN.dot(N0));
      if (Math.abs(twist) > 1e-12) {
        for (let i = 0; i < n; i++) {
          const ang = -twist * (i / n);
          const c = Math.cos(ang), s = Math.sin(ang);
          const Ni = frames[i];
          const Bi = _vec3Cross(tangents[i], Ni);
          frames[i] = new Vec3(c * Ni.x + s * Bi.x, c * Ni.y + s * Bi.y, c * Ni.z + s * Bi.z).normalize();
        }
      }
    }
  }
  const sCum = new Array(n);
  sCum[0] = 0;
  for (let i = 1; i < n; i++) sCum[i] = sCum[i - 1] + pts[i].distanceTo(pts[i - 1]);
  const totalLen = isClosed ? sCum[n - 1] + pts[0].distanceTo(pts[n - 1]) : sCum[n - 1];
  const ringCount = isClosed ? n + 1 : n;
  const cols = R + 1;
  const P = [], N = [], U = [], I = [];
  for (let ri = 0; ri < ringCount; ri++) {
    const fi = ri % n;
    const Pv = pts[fi], T = tangents[fi], Nv = frames[fi];
    const Bv = _vec3Cross(T, Nv);
    const rr = radii[fi];
    const u = isClosed && ri === n ? totalLen : sCum[fi];
    for (let j = 0; j <= R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const c = Math.cos(theta), s = Math.sin(theta);
      const dx = c * Nv.x + s * Bv.x, dy = c * Nv.y + s * Bv.y, dz = c * Nv.z + s * Bv.z;
      P.push(Pv.x + rr * dx, Pv.y + rr * dy, Pv.z + rr * dz);
      N.push(dx, dy, dz);
      U.push(u, j / R);
    }
  }
  for (let ri = 0; ri < ringCount - 1; ri++) {
    for (let j = 0; j < R; j++) {
      const a = ri * cols + j;
      const b = a + 1;
      const c = (ri + 1) * cols + j + 1;
      const d = (ri + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  // 端蓋：中心扇形（法線 ±T、UV 平面），僅非封閉路徑
  const addCap = (idx, sign) => {
    const Pv = pts[idx], T = tangents[idx], Nv = frames[idx];
    const Bv = _vec3Cross(T, Nv);
    const rr = radii[idx];
    const center = P.length / 3;
    P.push(Pv.x, Pv.y, Pv.z);
    N.push(sign * T.x, sign * T.y, sign * T.z);
    U.push(0.5, 0.5);
    const ringStart = P.length / 3;
    for (let j = 0; j < R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const c = Math.cos(theta), s = Math.sin(theta);
      const dx = c * Nv.x + s * Bv.x, dy = c * Nv.y + s * Bv.y, dz = c * Nv.z + s * Bv.z;
      P.push(Pv.x + rr * dx, Pv.y + rr * dy, Pv.z + rr * dz);
      N.push(sign * T.x, sign * T.y, sign * T.z);
      U.push(0.5 + 0.5 * c, 0.5 + 0.5 * s);
    }
    for (let j = 0; j < R; j++) _emitTriangle(I, P, N, center, ringStart + j, ringStart + (j + 1) % R);
  };
  if (!isClosed) {
    if (doCapStart) addCap(0, -1);
    if (doCapEnd) addCap(n - 1, 1);
  }
  return _finalize('sweep', P, N, U, I);
}

// ---------- 2D 多邊形工具與含孔洞三角化（ear clipping + 孔洞橋接） ----------

function _cross2(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function _signedArea2D(pts) {
  let sum = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum * 0.5;
}

/** 驗證 2D 迴圈、清理重複點、確保指定方向（wantCCW=true 為逆時針） */
function _normalizeLoop(points, wantCCW, label) {
  if (!Array.isArray(points)) throw new Error(`Axima-RT: ${label} must be an array of [x, y] points`);
  const raw = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let x, y;
    if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
      if (p.length < 2) throw new Error(`Axima-RT: ${label}[${i}] must be [x, y]`);
      x = p[0]; y = p[1];
    } else if (p && typeof p === 'object') {
      x = p.x; y = p.y;
    } else {
      throw new Error(`Axima-RT: ${label}[${i}] must be [x, y]`);
    }
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Axima-RT: ${label}[${i}] must have finite numeric x, y`);
    }
    raw.push({ x, y });
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const scale = Math.max(maxX - minX, maxY - minY, 1e-12);
  const dupTol = scale * 1e-9;
  const out = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) <= dupTol) continue; // 清理近乎重複的連續點
    out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= dupTol) out.pop();
  if (out.length < 3) throw new Error(`Axima-RT: ${label} requires at least 3 distinct points`);
  // 非相鄰的重複頂點代表自觸碰（非簡單多邊形），大聲失敗
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y) <= dupTol) {
        throw new Error(`Axima-RT: ${label} has a repeated vertex at indices ${i} and ${j} (polygon must be simple)`);
      }
    }
  }
  const area = _signedArea2D(out);
  if (Math.abs(area) <= scale * scale * 1e-12) throw new Error(`Axima-RT: ${label} has zero area`);
  if ((area > 0) !== wantCCW) out.reverse();
  return out;
}

/** 移除外輪廓/孔洞中位於前後頂點之間的共線點 */
function _removeCollinear2D(pts, label) {
  let cur = pts;
  let changed = true;
  while (changed && cur.length > 3) {
    changed = false;
    const n = cur.length;
    const keep = new Array(n).fill(true);
    for (let i = 0; i < n; i++) {
      const a = cur[(i + n - 1) % n], b = cur[i], c = cur[(i + 1) % n];
      const abx = b.x - a.x, aby = b.y - a.y, bcx = c.x - b.x, bcy = c.y - b.y;
      const la = Math.hypot(abx, aby), lb = Math.hypot(bcx, bcy);
      if (la === 0 || lb === 0) { keep[i] = false; changed = true; continue; }
      if (Math.abs(abx * bcy - aby * bcx) <= 1e-10 * la * lb && abx * bcx + aby * bcy >= 0) {
        keep[i] = false;
        changed = true;
      }
    }
    if (!changed) break;
    const next = [];
    for (let i = 0; i < n; i++) if (keep[i]) next.push(cur[i]);
    if (next.length < 3) throw new Error(`Axima-RT: ${label} collapses to fewer than 3 points after removing collinear points`);
    cur = next;
  }
  return cur;
}

/** 包含邊界的點在三角形內測試（與纏繞方向無關） */
function _pointInTriangleGeneral(ax, ay, bx, by, cx, cy, px, py) {
  const d1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const d2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const d3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function _ringSize(start) {
  let n = 1;
  let p = start.next;
  while (p !== start) { n++; p = p.next; }
  return n;
}

/**
 * 含孔洞多邊形三角化：外輪廓 CCW、孔洞 CW。
 * 流程：清理/去共線 → 每個孔洞取最右頂點向右投射射線找最近外輪廓邊、以可見頂點橋接合併 →
 * ear clipping（只允許嚴格凸耳，且耳三角形內不得有反射/共線頂點）→ 面積守恆驗證。
 * 回傳 { vertices: [{x,y}], triangles: [i0,i1,i2,...] }（全部三角形為 CCW）。
 */
function _triangulatePolygon(outerPts, holePtsList, label) {
  const outer = _removeCollinear2D(_normalizeLoop(outerPts, true, `${label} outer`), `${label} outer`);
  const holes = holePtsList.map((h, i) => _removeCollinear2D(_normalizeLoop(h, false, `${label} hole ${i}`), `${label} hole ${i}`));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const scan = (loop) => {
    for (const p of loop) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
  };
  scan(outer);
  for (const h of holes) scan(h);
  const scale = Math.max(maxX - minX, maxY - minY, 1e-12);
  const areaEps = scale * scale * 1e-13;
  const posTol = scale * 1e-9;
  const samePos = (a, b) => Math.abs(a.x - b.x) <= posTol && Math.abs(a.y - b.y) <= posTol;

  const vertices = [];
  const makeRing = (loop) => {
    let first = null, prev = null;
    for (const p of loop) {
      const node = { x: p.x, y: p.y, id: vertices.length, prev: null, next: null };
      vertices.push({ x: p.x, y: p.y });
      if (!first) first = node;
      if (prev) { prev.next = node; node.prev = prev; }
      prev = node;
    }
    prev.next = first; first.prev = prev;
    return first;
  };
  let ring = makeRing(outer);

  // 對角線是否在頂點 a 的本地內側錐形內（CCW 多邊形）
  const locallyInside = (a, b) => {
    const prevC = _cross2(a.prev.x, a.prev.y, a.x, a.y, a.next.x, a.next.y);
    if (prevC > 0) {
      return _cross2(a.x, a.y, b.x, b.y, a.next.x, a.next.y) <= 0 && _cross2(a.x, a.y, a.prev.x, a.prev.y, b.x, b.y) <= 0;
    }
    return _cross2(a.x, a.y, b.x, b.y, a.prev.x, a.prev.y) > 0 || _cross2(a.x, a.y, a.next.x, a.next.y, b.x, b.y) > 0;
  };

  const findHoleBridge = (hole) => {
    const hx = hole.x, hy = hole.y;
    // 1) 向右射線找最近交點的外輪廓邊
    let bestX = Infinity, cand = null;
    let p = ring;
    do {
      const q = p.next;
      if ((p.y <= hy && q.y > hy) || (q.y <= hy && p.y > hy)) {
        const x = p.x + (hy - p.y) * (q.x - p.x) / (q.y - p.y);
        if (x >= hx - posTol && x < bestX) {
          bestX = x;
          cand = p.x >= q.x ? p : q;
        }
      }
      p = q;
    } while (p !== ring);
    if (!cand) throw new Error(`Axima-RT: ${label}: cannot bridge hole at (${hx}, ${hy}); hole must lie inside the outer contour`);
    if (bestX <= hx + posTol) return cand; // 孔洞碰觸外輪廓
    // 2) 三角形 (M, I, cand) 內若有其他頂點，改選與射線夾角最小且本地可見者
    const cx = cand.x, cy = cand.y;
    let best = cand;
    let bestTan = Infinity;
    p = ring;
    do {
      if (p.x >= hx - posTol && p.x <= cx + posTol && Math.abs(p.x - hx) > posTol) {
        if (_pointInTriangleGeneral(hx, hy, bestX, hy, cx, cy, p.x, p.y)) {
          const tan = Math.abs(hy - p.y) / (p.x - hx);
          const better = tan < bestTan - 1e-12 || (Math.abs(tan - bestTan) <= 1e-12 && p.x < best.x);
          if (better && locallyInside(p, hole)) { best = p; bestTan = tan; }
        }
      }
      p = p.next;
    } while (p !== ring);
    return best;
  };

  const splitPolygon = (a, b) => {
    const a2 = { x: a.x, y: a.y, id: vertices.length, prev: null, next: null };
    vertices.push({ x: a.x, y: a.y });
    const b2 = { x: b.x, y: b.y, id: vertices.length, prev: null, next: null };
    vertices.push({ x: b.x, y: b.y });
    const an = a.next, bp = b.prev;
    a.next = b; b.prev = a;
    a2.next = an; an.prev = a2;
    b2.next = a2; a2.prev = b2;
    bp.next = b2; b2.prev = bp;
    return b2;
  };

  if (holes.length > 0) {
    const holeRings = holes.map((h) => {
      const first = makeRing(h);
      let best = first, p = first.next;
      while (p !== first) {
        if (p.x > best.x + posTol || (Math.abs(p.x - best.x) <= posTol && p.y > best.y)) best = p;
        p = p.next;
      }
      return best;
    });
    holeRings.sort((a, b) => (Math.abs(b.x - a.x) <= posTol ? b.y - a.y : b.x - a.x));
    for (const holeRight of holeRings) splitPolygon(findHoleBridge(holeRight), holeRight);
  }

  const triangles = [];
  let remaining = _ringSize(ring);
  const isEar = (a, b, c, relaxed) => {
    const cr = _cross2(a.x, a.y, b.x, b.y, c.x, c.y);
    if (!(cr > areaEps)) return false; // 需嚴格凸
    const x0 = Math.min(a.x, b.x, c.x) - posTol, x1 = Math.max(a.x, b.x, c.x) + posTol;
    const y0 = Math.min(a.y, b.y, c.y) - posTol, y1 = Math.max(a.y, b.y, c.y) + posTol;
    let p = c.next;
    while (p !== a) {
      if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && !samePos(p, a) && !samePos(p, b) && !samePos(p, c)) {
        if (relaxed) {
          const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
          const d2 = (c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x);
          const d3 = (a.x - c.x) * (p.y - c.y) - (a.y - c.y) * (p.x - c.x);
          if (d1 > areaEps && d2 > areaEps && d3 > areaEps && _cross2(p.prev.x, p.prev.y, p.x, p.y, p.next.x, p.next.y) <= 0) return false;
        } else if (_pointInTriangleGeneral(a.x, a.y, b.x, b.y, c.x, c.y, p.x, p.y)) {
          if (_cross2(p.prev.x, p.prev.y, p.x, p.y, p.next.x, p.next.y) <= 0) return false; // 反射或共線頂點阻擋
        }
      }
      p = p.next;
    }
    return true;
  };

  // 救援：移除重複或位於前後節點之間的共線節點；成功時回傳新的存活節點
  const filterRing = (start) => {
    const nodes = [];
    let p = start;
    do { nodes.push(p); p = p.next; } while (p !== start);
    const n = nodes.length;
    if (n <= 3) return null;
    const keep = new Array(n).fill(true);
    let removed = 0;
    const drop = (i) => { if (keep[i]) { keep[i] = false; removed++; } };
    for (let i = 0; i < n; i++) {
      const pr = nodes[(i + n - 1) % n], cur = nodes[i], nx = nodes[(i + 1) % n];
      if (samePos(cur, nx)) { drop(i); continue; }
      const abx = cur.x - pr.x, aby = cur.y - pr.y, bcx = nx.x - cur.x, bcy = nx.y - cur.y;
      const la = Math.hypot(abx, aby), lb = Math.hypot(bcx, bcy);
      if (la > 0 && lb > 0 && Math.abs(abx * bcy - aby * bcx) <= 1e-10 * la * lb && abx * bcx + aby * bcy >= 0) drop(i);
    }
    if (removed === 0 || n - removed < 3) return null;
    let firstKept = null, prevKept = null;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const node = nodes[i];
      if (!firstKept) firstKept = node;
      if (prevKept) { prevKept.next = node; node.prev = prevKept; }
      prevKept = node;
    }
    prevKept.next = firstKept; firstKept.prev = prevKept;
    return firstKept;
  };

  let ear = ring;
  let clipGuard = 0;
  const maxClip = remaining * remaining * 4 + 1000;
  while (remaining > 3) {
    if (++clipGuard > maxClip) throw new Error(`Axima-RT: ${label}: triangulation exceeded ear-clipping limit`);
    let found = false;
    const stop = ear;
    for (let k = 0; k < remaining; k++) {
      const a = ear.prev, b = ear, c = ear.next;
      if (isEar(a, b, c, false)) {
        triangles.push(a.id, b.id, c.id);
        a.next = c; c.prev = a;
        remaining--;
        ear = c.next;
        found = true;
        break;
      }
      ear = ear.next;
      if (ear === stop) break;
    }
    if (found) continue;
    ring = ear;
    // 救援 1：清理重複/共線節點後重試
    const live = filterRing(ear);
    if (live) { ring = live; ear = live; remaining = _ringSize(live); continue; }
    // 救援 2：放寬為僅嚴格內部點阻擋
    let clipped = false;
    let p = ear;
    for (let k = 0; k < remaining; k++) {
      const a = p.prev, b = p, c = p.next;
      if (isEar(a, b, c, true)) {
        triangles.push(a.id, b.id, c.id);
        a.next = c; c.prev = a;
        remaining--;
        ear = c.next;
        clipped = true;
        break;
      }
      p = p.next;
    }
    if (clipped) continue;
    throw new Error(`Axima-RT: ${label}: ear clipping failed (polygon may be self-intersecting or holes overlapping)`);
  }
  if (remaining === 3) {
    const a = ear.prev, b = ear, c = ear.next;
    if (_cross2(a.x, a.y, b.x, b.y, c.x, c.y) > areaEps) triangles.push(a.id, b.id, c.id);
  }

  // 面積守恆驗證（同時偵測孔洞在外部/重疊/自交）
  const expected = _signedArea2D(outer) + holes.reduce((s, h) => s + _signedArea2D(h), 0);
  if (!(expected > 0)) throw new Error(`Axima-RT: ${label}: invalid polygon area (holes exceed outer contour)`);
  let actual = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const A = vertices[triangles[i]], B = vertices[triangles[i + 1]], C = vertices[triangles[i + 2]];
    const a = _cross2(A.x, A.y, B.x, B.y, C.x, C.y) * 0.5;
    if (!(a > 0)) throw new Error(`Axima-RT: ${label}: triangulation produced a non-CCW or zero-area triangle`);
    actual += a;
  }
  const areaTol = Math.max(Math.abs(expected), scale * scale) * 1e-7;
  if (Math.abs(actual - expected) > areaTol) {
    throw new Error(`Axima-RT: ${label}: triangulation area mismatch (expected ${expected}, got ${actual}); holes must lie strictly inside the outer contour without overlap`);
  }
  return { vertices, triangles };
}

// ---------- createBeveledExtrude ----------

function _computeLoopMiters(loop, label) {
  const n = loop.length;
  const inward = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    const dx = q.x - p.x, dy = q.y - p.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) throw new Error(`Axima-RT: ${label} has a zero-length edge at vertex ${i}`);
    inward[i] = { x: -dy / len, y: dx / len };
  }
  const miters = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = inward[(i + n - 1) % n], next = inward[i];
    let mx = prev.x + next.x, my = prev.y + next.y;
    let ml = Math.hypot(mx, my);
    if (ml < 1e-9) { mx = prev.x; my = prev.y; ml = 1; }
    mx /= ml; my /= ml;
    const d = mx * prev.x + my * prev.y;
    const miterLen = 1 / Math.max(0.4, d);
    miters[i] = { x: mx * miterLen, y: my * miterLen, nx: mx, ny: my };
  }
  return miters;
}

function _loopPerimeter(loop) {
  const n = loop.length;
  const u = new Array(n);
  u[0] = 0;
  for (let i = 1; i < n; i++) u[i] = u[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y);
  return { u, perimeter: u[n - 1] + Math.hypot(loop[0].x - loop[n - 1].x, loop[0].y - loop[n - 1].y) };
}

function _offsetLoop2D(loop, miters, inset) {
  return loop.map((p, i) => ({ x: p.x + miters[i].x * inset, y: p.y + miters[i].y * inset }));
}

export function createBeveledExtrude(params = {}) {
  _requireObject(params, 'createBeveledExtrude');
  const { shape, holes = [], depth = 0.02, bevelSize = 0.004, bevelSegments = 2 } = params;
  const D = _pos(depth, 'createBeveledExtrude depth');
  const b = _nonNeg(bevelSize, 'createBeveledExtrude bevelSize');
  const B = _int(bevelSegments, 'createBeveledExtrude bevelSegments', 1);
  if (!(D > 2 * b)) throw new Error(`Axima-RT: createBeveledExtrude requires depth (${D}) > 2 * bevelSize (${2 * b})`);
  if (!Array.isArray(holes)) throw new Error('Axima-RT: createBeveledExtrude holes must be an array of loops');
  const outerLoop = _normalizeLoop(shape, true, 'createBeveledExtrude shape');
  const holeLoops = holes.map((h, i) => _normalizeLoop(h, false, `createBeveledExtrude holes[${i}]`));
  const loops = [{ pts: outerLoop, miters: _computeLoopMiters(outerLoop, 'createBeveledExtrude shape'), ..._loopPerimeter(outerLoop) }];
  for (let i = 0; i < holeLoops.length; i++) {
    const hl = holeLoops[i];
    loops.push({ pts: hl, miters: _computeLoopMiters(hl, `createBeveledExtrude holes[${i}]`), ..._loopPerimeter(hl) });
  }
  // 倒角剖面環：z 由 0（後蓋邊緣）到 D（前蓋邊緣）
  const rings = [];
  if (b > 0) {
    for (let k = B; k >= 0; k--) {
      const alpha = (k / B) * (Math.PI / 2);
      rings.push({ inset: b * (1 - Math.cos(alpha)), z: b - b * Math.sin(alpha), cos: Math.cos(alpha), sin: -Math.sin(alpha) });
    }
    rings.push({ inset: 0, z: D - b, cos: 1, sin: 0 }); // 牆面前端（同前緣 k=0）
    for (let k = 1; k <= B; k++) {
      const alpha = (k / B) * (Math.PI / 2);
      rings.push({ inset: b * (1 - Math.cos(alpha)), z: D - b + b * Math.sin(alpha), cos: Math.cos(alpha), sin: Math.sin(alpha) });
    }
  } else {
    rings.push({ inset: 0, z: 0, cos: 1, sin: 0 });
    rings.push({ inset: 0, z: D, cos: 1, sin: 0 });
  }
  const P = [], N = [], U = [], I = [];
  for (const lp of loops) {
    const n = lp.pts.length;
    const cols = n + 1;
    const base = P.length / 3;
    for (const R of rings) {
      for (let c = 0; c < cols; c++) {
        const i = c % n;
        const p = lp.pts[i], m = lp.miters[i];
        P.push(p.x + m.x * R.inset, p.y + m.y * R.inset, R.z);
        N.push(-m.nx * R.cos, -m.ny * R.cos, R.sin);
        U.push(c < n ? lp.u[i] : lp.perimeter, R.z);
      }
    }
    for (let r = 0; r < rings.length - 1; r++) {
      for (let c = 0; c < n; c++) {
        const a = base + r * cols + c;
        const bb = a + 1;
        const cc = base + (r + 1) * cols + c + 1;
        const dd = base + (r + 1) * cols + c;
        _emitQuad(I, P, N, a, bb, cc, dd);
      }
    }
  }
  // 蓋面：以內縮 bevelSize 的迴圈（含孔洞）三角化；前蓋 +Z、後蓋 -Z 反向
  const capOuter = _offsetLoop2D(loops[0].pts, loops[0].miters, b);
  const capHoles = [];
  for (let i = 1; i < loops.length; i++) capHoles.push(_offsetLoop2D(loops[i].pts, loops[i].miters, b));
  const tri = _triangulatePolygon(capOuter, capHoles, 'createBeveledExtrude cap');
  const frontBase = P.length / 3;
  for (const v of tri.vertices) { P.push(v.x, v.y, D); N.push(0, 0, 1); U.push(v.x, v.y); }
  for (let i = 0; i < tri.triangles.length; i += 3) I.push(frontBase + tri.triangles[i], frontBase + tri.triangles[i + 1], frontBase + tri.triangles[i + 2]);
  const backBase = P.length / 3;
  for (const v of tri.vertices) { P.push(v.x, v.y, 0); N.push(0, 0, -1); U.push(v.x, v.y); }
  for (let i = 0; i < tri.triangles.length; i += 3) I.push(backBase + tri.triangles[i], backBase + tri.triangles[i + 2], backBase + tri.triangles[i + 1]);
  return _finalize('beveledExtrude', P, N, U, I);
}

// ---------- createHoledWall ----------

export function createHoledWall(params = {}) {
  _requireObject(params, 'createHoledWall');
  const { width = 2, height = 2.5, thickness = 0.2, holes = [], bevel = 0.006, bevelSegments = 2 } = params;
  const w = _pos(width, 'createHoledWall width');
  const h = _pos(height, 'createHoledWall height');
  const t = _pos(thickness, 'createHoledWall thickness');
  const bv = _nonNeg(bevel, 'createHoledWall bevel');
  const B = _int(bevelSegments, 'createHoledWall bevelSegments', 1);
  if (!Array.isArray(holes)) throw new Error('Axima-RT: createHoledWall holes must be an array');
  const hw = w / 2, hh = h / 2;
  const edgeEps = Math.max(w, h) * 1e-9;
  const holeLoops = [];
  for (let hi = 0; hi < holes.length; hi++) {
    const hole = holes[hi];
    if (!hole || typeof hole !== 'object') throw new Error(`Axima-RT: createHoledWall holes[${hi}] must be an object`);
    const cx = hole.x === undefined ? 0 : _num(hole.x, `createHoledWall holes[${hi}].x`);
    const cy = hole.y === undefined ? 0 : _num(hole.y, `createHoledWall holes[${hi}].y`);
    let loop;
    if (hole.shape !== undefined) {
      if (!Array.isArray(hole.shape) || hole.shape.length < 3) throw new Error(`Axima-RT: createHoledWall holes[${hi}].shape must be an array with at least 3 points`);
      loop = hole.shape.map((p, k) => {
        let rx, ry;
        if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) { rx = p[0]; ry = p[1]; }
        else if (p && typeof p === 'object') { rx = p.x; ry = p.y; }
        else throw new Error(`Axima-RT: createHoledWall holes[${hi}].shape[${k}] must be [x, y]`);
        if (typeof rx !== 'number' || typeof ry !== 'number' || !Number.isFinite(rx) || !Number.isFinite(ry)) {
          throw new Error(`Axima-RT: createHoledWall holes[${hi}].shape[${k}] must be finite`);
        }
        return [cx + rx, cy + ry];
      });
    } else if (hole.radius !== undefined) {
      const rad = _pos(hole.radius, `createHoledWall holes[${hi}].radius`);
      loop = [];
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        loop.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
      }
    } else if (hole.width !== undefined || hole.height !== undefined) {
      const rw = _pos(hole.width, `createHoledWall holes[${hi}].width`);
      const rh = _pos(hole.height, `createHoledWall holes[${hi}].height`);
      loop = [
        [cx - rw / 2, cy - rh / 2], [cx + rw / 2, cy - rh / 2],
        [cx + rw / 2, cy + rh / 2], [cx - rw / 2, cy + rh / 2],
      ];
    } else {
      throw new Error(`Axima-RT: createHoledWall holes[${hi}] must specify radius, width/height, or shape`);
    }
    for (let k = 0; k < loop.length; k++) {
      const px = loop[k][0], py = loop[k][1];
      if (!(px > -hw + edgeEps && px < hw - edgeEps && py > -hh + edgeEps && py < hh - edgeEps)) {
        throw new Error(`Axima-RT: createHoledWall holes[${hi}] exceeds wall bounds (point ${k} at (${px}, ${py}); wall ${w}x${h})`);
      }
    }
    holeLoops.push(loop);
  }
  const rect = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const geo = createBeveledExtrude({ shape: rect, holes: holeLoops, depth: t, bevelSize: bv, bevelSegments: B });
  const positions = new Float32Array(geo.positions);
  for (let i = 2; i < positions.length; i += 3) positions[i] -= t / 2;
  const out = new Geometry({ positions, normals: geo.normals, uvs: geo.uvs, tangents: geo.tangents, curvature: geo.curvature, indices: geo.indices, name: 'holedWall' });
  out.computeBounds();
  return out;
}

// ---------- createCylinder ----------

export function createCylinder(params = {}) {
  _requireObject(params, 'createCylinder');
  const { radiusTop = 1, radiusBottom = 1, height = 2, radialSegments = 32, heightSegments = 1, capTop = true, capBottom = true } = params;
  const rTop = _nonNeg(radiusTop, 'createCylinder radiusTop');
  const rBot = _nonNeg(radiusBottom, 'createCylinder radiusBottom');
  if (rTop === 0 && rBot === 0) throw new Error('Axima-RT: createCylinder radiusTop and radiusBottom cannot both be 0');
  const H = _pos(height, 'createCylinder height');
  const R = _int(radialSegments, 'createCylinder radialSegments', 3);
  const HS = _int(heightSegments, 'createCylinder heightSegments', 1);
  const doTop = _bool(capTop, 'createCylinder capTop');
  const doBottom = _bool(capBottom, 'createCylinder capBottom');
  // 側面法線：剖面斜率 n2 = normalize(dy, -dr)
  const dr = rTop - rBot;
  const nl = Math.hypot(H, dr);
  const n2x = H / nl, n2y = -dr / nl;
  const cols = R + 1;
  const P = [], N = [], U = [], I = [];
  for (let i = 0; i <= HS; i++) {
    const t = i / HS;
    const y = -H / 2 + t * H;
    const r = rBot + (rTop - rBot) * t;
    for (let j = 0; j <= R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const sp = Math.sin(theta), cp = Math.cos(theta);
      P.push(r * sp, y, r * cp);
      if (r <= 1e-12) N.push(0, n2y >= 0 ? 1 : -1, 0);
      else N.push(n2x * sp, n2y, n2x * cp);
      U.push(j / R, t);
    }
  }
  for (let i = 0; i < HS; i++) {
    for (let j = 0; j < R; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  // 端蓋：平坦法線 + 中心扇形；半徑為 0 時不生成
  const addCap = (r, y, sign) => {
    if (!(r > 0)) return;
    const center = P.length / 3;
    P.push(0, y, 0);
    N.push(0, sign, 0);
    U.push(0.5, 0.5);
    const ringStart = P.length / 3;
    for (let j = 0; j < R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const sp = Math.sin(theta), cp = Math.cos(theta);
      P.push(r * sp, y, r * cp);
      N.push(0, sign, 0);
      U.push(0.5 + 0.5 * sp, 0.5 + 0.5 * cp);
    }
    for (let j = 0; j < R; j++) _emitTriangle(I, P, N, center, ringStart + j, ringStart + (j + 1) % R);
  };
  if (doBottom) addCap(rBot, -H / 2, -1);
  if (doTop) addCap(rTop, H / 2, 1);
  return _finalize('cylinder', P, N, U, I);
}

// ---------- createSphere ----------

export function createSphere(params = {}) {
  _requireObject(params, 'createSphere');
  const { radius = 0.5, widthSegments = 32, heightSegments = 16 } = params;
  const rad = _pos(radius, 'createSphere radius');
  const W = _int(widthSegments, 'createSphere widthSegments', 3);
  const H = _int(heightSegments, 'createSphere heightSegments', 2);
  const cols = W + 1;
  const P = [], N = [], U = [], I = [];
  for (let iy = 0; iy <= H; iy++) {
    const v = iy / H; // 0 = 北極（+Y）、1 = 南極（-Y）
    const phi = Math.PI * v;
    // 極點精確落在軸上，使零面積三角形可被安全略過
    const isPole = iy === 0 || iy === H;
    const sp = isPole ? 0 : Math.sin(phi);
    const cp = iy === 0 ? 1 : (iy === H ? -1 : Math.cos(phi));
    for (let ix = 0; ix <= W; ix++) {
      const u = ix / W;
      const theta = Math.PI * 2 * u;
      const nx = sp * Math.sin(theta), ny = cp, nz = sp * Math.cos(theta);
      P.push(rad * nx, rad * ny, rad * nz);
      N.push(nx, ny, nz);
      U.push(u, 1 - v);
    }
  }
  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix + 1;
      const d = (iy + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  return _finalize('sphere', P, N, U, I);
}

// ---------- createTerrain ----------

export function createTerrain(params = {}) {
  _requireObject(params, 'createTerrain');
  const { width = 10, depth = 10, widthSegments = 64, depthSegments = 64, heightFunction } = params;
  const w = _pos(width, 'createTerrain width');
  const d = _pos(depth, 'createTerrain depth');
  const WS = _int(widthSegments, 'createTerrain widthSegments', 1);
  const DS = _int(depthSegments, 'createTerrain depthSegments', 1);
  if (typeof heightFunction !== 'function') throw new Error('Axima-RT: createTerrain requires heightFunction(x, z)');
  const cols = WS + 1;
  const P = [], N = [], U = [], I = [];
  for (let iz = 0; iz <= DS; iz++) {
    const z = -d / 2 + (iz / DS) * d;
    for (let ix = 0; ix <= WS; ix++) {
      const x = -w / 2 + (ix / WS) * w;
      const y = heightFunction(x, z);
      if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`Axima-RT: createTerrain heightFunction returned a non-finite value at (${x}, ${z})`);
      const n = evaluateHeightFieldNormal(heightFunction, x, z);
      P.push(x, y, z);
      N.push(n.x, n.y, n.z);
      U.push(x / w + 0.5, z / d + 0.5);
    }
  }
  for (let iz = 0; iz < DS; iz++) {
    for (let ix = 0; ix < WS; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const e = (iz + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, e);
    }
  }
  return _finalize('terrain', P, N, U, I);
}

// ---------- createPlane ----------

export function createPlane(params = {}) {
  _requireObject(params, 'createPlane');
  const { width = 1, depth = 1, widthSegments = 1, depthSegments = 1 } = params;
  const w = _pos(width, 'createPlane width');
  const d = _pos(depth, 'createPlane depth');
  const WS = _int(widthSegments, 'createPlane widthSegments', 1);
  const DS = _int(depthSegments, 'createPlane depthSegments', 1);
  const cols = WS + 1;
  const P = [], N = [], U = [], I = [];
  for (let iz = 0; iz <= DS; iz++) {
    const z = -d / 2 + (iz / DS) * d;
    for (let ix = 0; ix <= WS; ix++) {
      const x = -w / 2 + (ix / WS) * w;
      P.push(x, 0, z);
      N.push(0, 1, 0);
      U.push(x / w + 0.5, z / d + 0.5);
    }
  }
  for (let iz = 0; iz < DS; iz++) {
    for (let ix = 0; ix < WS; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const e = (iz + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, e);
    }
  }
  return _finalize('plane', P, N, U, I);
}

// ---------- createTube ----------

export function createTube(params = {}) {
  _requireObject(params, 'createTube');
  const { path, radius, radialSegments = 12, closed = false } = params;
  const geo = createSweep({ path, radius, radialSegments, closed, capStart: false, capEnd: false });
  geo.name = 'tube';
  return geo;
}

// ---------- 高度場、合併、變換與散佈工具 ----------

export function evaluateHeightFieldNormal(heightFn, x, z, eps = 0.01) {
  if (typeof heightFn !== 'function') throw new Error('Axima-RT: evaluateHeightFieldNormal requires a heightFn function');
  _num(x, 'evaluateHeightFieldNormal x');
  _num(z, 'evaluateHeightFieldNormal z');
  _pos(eps, 'evaluateHeightFieldNormal eps');
  const evalH = (px, pz) => {
    const h = heightFn(px, pz);
    if (typeof h !== 'number' || !Number.isFinite(h)) throw new Error(`Axima-RT: heightFunction returned a non-finite value at (${px}, ${pz})`);
    return h;
  };
  const hxp = evalH(x + eps, z), hxm = evalH(x - eps, z);
  const hzp = evalH(x, z + eps), hzm = evalH(x, z - eps);
  const nx = -(hxp - hxm), ny = 2 * eps, nz = -(hzp - hzm);
  const l = Math.hypot(nx, ny, nz);
  return new Vec3(nx / l, ny / l, nz / l);
}

export function mergeGeometries(geometries) {
  if (!Array.isArray(geometries) || geometries.length === 0) throw new Error('Axima-RT: mergeGeometries requires a non-empty array of Geometry');
  let totalV = 0, totalI = 0;
  for (let i = 0; i < geometries.length; i++) {
    const g = geometries[i];
    if (!(g instanceof Geometry)) throw new Error(`Axima-RT: mergeGeometries element ${i} is not a Geometry`);
    totalV += g.positions.length / 3;
    totalI += g.indices.length;
  }
  const positions = new Float32Array(totalV * 3);
  const normals = new Float32Array(totalV * 3);
  const uvs = new Float32Array(totalV * 2);
  const tangents = new Float32Array(totalV * 4);
  const curvature = new Float32Array(totalV);
  const indices = new Uint32Array(totalI);
  let vOff = 0, iOff = 0;
  for (let gi = 0; gi < geometries.length; gi++) {
    const g = geometries[gi];
    const vc = g.positions.length / 3;
    // 缺屬性時以預設補齊
    const nrm = g.normals && g.normals.length === vc * 3 ? g.normals : computeNormals(g.positions, g.indices);
    const uv = g.uvs && g.uvs.length === vc * 2 ? g.uvs : new Float32Array(vc * 2);
    const tan = g.tangents && g.tangents.length === vc * 4 ? g.tangents : _computeTangents(g.positions, nrm, uv, g.indices);
    const curv = g.curvature && g.curvature.length === vc ? g.curvature : new Float32Array(vc);
    positions.set(g.positions, vOff * 3);
    normals.set(nrm, vOff * 3);
    uvs.set(uv, vOff * 2);
    tangents.set(tan, vOff * 4);
    curvature.set(curv, vOff);
    for (let k = 0; k < g.indices.length; k++) indices[iOff + k] = g.indices[k] + vOff;
    vOff += vc;
    iOff += g.indices.length;
  }
  const out = new Geometry({ positions, normals, uvs, tangents, curvature, indices, name: 'merged' });
  out.computeBounds();
  return out;
}

export function transformGeometry(geometry, matrix) {
  if (!(geometry instanceof Geometry)) throw new Error('Axima-RT: transformGeometry requires a Geometry');
  if (!matrix || !matrix.elements || matrix.elements.length !== 16 || typeof matrix.clone !== 'function' || typeof matrix.determinant !== 'function') {
    throw new Error('Axima-RT: transformGeometry requires a Mat4');
  }
  const e = matrix.elements;
  const det3 = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
  const normInf = Math.max(
    Math.abs(e[0]) + Math.abs(e[1]) + Math.abs(e[2]),
    Math.abs(e[4]) + Math.abs(e[5]) + Math.abs(e[6]),
    Math.abs(e[8]) + Math.abs(e[9]) + Math.abs(e[10]),
  );
  if (!Number.isFinite(det3) || Math.abs(det3) <= Math.pow(Math.max(normInf, 1e-30), 3) * 1e-12) {
    throw new Error('Axima-RT: transformGeometry matrix is singular or degenerate');
  }
  let inv;
  try { inv = matrix.clone().invert(); } catch (err) { throw new Error('Axima-RT: transformGeometry matrix is not invertible'); }
  const ie = inv.elements;
  for (let k = 0; k < 16; k++) if (!Number.isFinite(ie[k])) throw new Error('Axima-RT: transformGeometry matrix inverse is not finite');
  const vc = geometry.positions.length / 3;
  const srcN = geometry.normals && geometry.normals.length === vc * 3 ? geometry.normals : computeNormals(geometry.positions, geometry.indices);
  const srcUv = geometry.uvs && geometry.uvs.length === vc * 2 ? geometry.uvs : new Float32Array(vc * 2);
  const srcT = geometry.tangents && geometry.tangents.length === vc * 4 ? geometry.tangents : _computeTangents(geometry.positions, srcN, srcUv, geometry.indices);
  const srcC = geometry.curvature && geometry.curvature.length === vc ? geometry.curvature : new Float32Array(vc);
  const positions = new Float32Array(vc * 3);
  const normals = new Float32Array(vc * 3);
  const tangents = new Float32Array(vc * 4);
  const wSign = det3 < 0 ? -1 : 1;
  // 法線矩陣 = (M⁻¹)ᵀ 的線性 3x3（column-major inv 的每列 ie[4*i + j]）
  const n00 = ie[0], n01 = ie[1], n02 = ie[2];
  const n10 = ie[4], n11 = ie[5], n12 = ie[6];
  const n20 = ie[8], n21 = ie[9], n22 = ie[10];
  for (let i = 0; i < vc; i++) {
    const px = geometry.positions[i * 3], py = geometry.positions[i * 3 + 1], pz = geometry.positions[i * 3 + 2];
    const w = e[3] * px + e[7] * py + e[11] * pz + e[15];
    if (!Number.isFinite(w) || w === 0) throw new Error('Axima-RT: transformGeometry produced a non-finite point (w = 0)');
    const iw = 1 / w;
    const ox = (e[0] * px + e[4] * py + e[8] * pz + e[12]) * iw;
    const oy = (e[1] * px + e[5] * py + e[9] * pz + e[13]) * iw;
    const oz = (e[2] * px + e[6] * py + e[10] * pz + e[14]) * iw;
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) throw new Error('Axima-RT: transformGeometry produced a non-finite position');
    positions[i * 3] = ox; positions[i * 3 + 1] = oy; positions[i * 3 + 2] = oz;

    const snx = srcN[i * 3], sny = srcN[i * 3 + 1], snz = srcN[i * 3 + 2];
    let tnx = n00 * snx + n01 * sny + n02 * snz;
    let tny = n10 * snx + n11 * sny + n12 * snz;
    let tnz = n20 * snx + n21 * sny + n22 * snz;
    let tnl = Math.hypot(tnx, tny, tnz);
    if (!(tnl > 1e-12)) { tnx = 0; tny = 1; tnz = 0; tnl = 1; }
    tnx /= tnl; tny /= tnl; tnz /= tnl;
    normals[i * 3] = tnx; normals[i * 3 + 1] = tny; normals[i * 3 + 2] = tnz;

    // 切線：以矩陣線性部變換後對 n' 正交化、正規化；det < 0 反轉手性 w
    const stx = srcT[i * 4], sty = srcT[i * 4 + 1], stz = srcT[i * 4 + 2];
    const sw = srcT[i * 4 + 3] < 0 ? -1 : 1;
    let tx = e[0] * stx + e[4] * sty + e[8] * stz;
    let ty = e[1] * stx + e[5] * sty + e[9] * stz;
    let tz = e[2] * stx + e[6] * sty + e[10] * stz;
    const ndt = tnx * tx + tny * ty + tnz * tz;
    tx -= tnx * ndt; ty -= tny * ndt; tz -= tnz * ndt;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-8) {
      let ax = 1, ay = 0, az = 0;
      if (Math.abs(tnx) >= 0.9) { ax = 0; ay = 1; az = 0; }
      tx = tny * az - tnz * ay; ty = tnz * ax - tnx * az; tz = tnx * ay - tny * ax;
      tl = Math.hypot(tx, ty, tz);
      if (!(tl > 1e-12)) { tx = 0; ty = 0; tz = 1; tl = 1; }
    }
    tangents[i * 4] = tx / tl; tangents[i * 4 + 1] = ty / tl; tangents[i * 4 + 2] = tz / tl;
    tangents[i * 4 + 3] = sw * wSign;
  }
  // 鏡像變換（det < 0）反轉三角形纏繞，與法線方向保持一致
  const indices = new Uint32Array(geometry.indices);
  if (wSign < 0) {
    for (let t = 0; t < indices.length; t += 3) { const tmp = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = tmp; }
  }
  const out = new Geometry({
    positions,
    normals,
    uvs: new Float32Array(srcUv),
    tangents,
    curvature: new Float32Array(srcC),
    indices,
    name: geometry.name,
  });
  out.computeBounds();
  return out;
}

/** 空間雜湊網格（cell = minSpacing）：檢查與已保留點距離是否 < minSpacing */
function _makeSpacingGrid(minSpacing) {
  const cell = minSpacing;
  const cellSq = cell * cell;
  const buckets = new Map();
  const key = (cx, cz) => cx + ',' + cz;
  return {
    tooClose(x, z) {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const b = buckets.get(key(cx + dx, cz + dz));
          if (!b) continue;
          for (let i = 0; i < b.length; i += 2) {
            const ddx = b[i] - x, ddz = b[i + 1] - z;
            if (ddx * ddx + ddz * ddz < cellSq) return true;
          }
        }
      }
      return false;
    },
    add(x, z) {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      const k = key(cx, cz);
      let b = buckets.get(k);
      if (!b) { b = []; buckets.set(k, b); }
      b.push(x, z);
    },
  };
}

export function filterByMinSpacing(points, minSpacing, getXZ = (p) => [p.position ? p.position.x : p.x, p.position ? p.position.z : p.z]) {
  if (!Array.isArray(points)) throw new Error('Axima-RT: filterByMinSpacing points must be an array');
  const ms = _num(minSpacing, 'filterByMinSpacing minSpacing');
  if (typeof getXZ !== 'function') throw new Error('Axima-RT: filterByMinSpacing getXZ must be a function');
  if (ms <= 0) return points.slice();
  const grid = _makeSpacingGrid(ms);
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p || typeof p !== 'object') throw new Error(`Axima-RT: filterByMinSpacing points[${i}] must be an object`);
    const xz = getXZ(p);
    if (!xz || typeof xz[0] !== 'number' || typeof xz[1] !== 'number' || !Number.isFinite(xz[0]) || !Number.isFinite(xz[1])) {
      throw new Error(`Axima-RT: filterByMinSpacing getXZ must return [x, z] finite numbers for points[${i}]`);
    }
    const x = xz[0], z = xz[1];
    if (grid.tooClose(x, z)) continue;
    grid.add(x, z);
    out.push(p);
  }
  return out;
}

export function scatterOnHeightField(heightFn, options = {}) {
  if (typeof heightFn !== 'function') throw new Error('Axima-RT: scatterOnHeightField requires a heightFn function');
  _requireObject(options, 'scatterOnHeightField');
  const { bounds, count, seed = 1, minSpacing = 0, minNormalY = 0.7 } = options;
  if (!bounds || typeof bounds !== 'object') throw new Error('Axima-RT: scatterOnHeightField requires bounds {minX, maxX, minZ, maxZ}');
  const minX = _num(bounds.minX, 'scatterOnHeightField bounds.minX');
  const maxX = _num(bounds.maxX, 'scatterOnHeightField bounds.maxX');
  const minZ = _num(bounds.minZ, 'scatterOnHeightField bounds.minZ');
  const maxZ = _num(bounds.maxZ, 'scatterOnHeightField bounds.maxZ');
  if (!(minX < maxX) || !(minZ < maxZ)) throw new Error('Axima-RT: scatterOnHeightField bounds must satisfy minX < maxX and minZ < maxZ');
  const n = _int(count, 'scatterOnHeightField count', 0);
  if (n === 0) return [];
  _num(seed, 'scatterOnHeightField seed');
  const ms = _nonNeg(minSpacing, 'scatterOnHeightField minSpacing');
  const minNY = _num(minNormalY, 'scatterOnHeightField minNormalY');
  const rng = new PRNG(seed);
  const grid = ms > 0 ? _makeSpacingGrid(ms) : null;
  const out = [];
  const maxAttempts = n * 40;
  let attempts = 0;
  while (out.length < n && attempts < maxAttempts) {
    attempts++;
    const x = rng.range(minX, maxX);
    const z = rng.range(minZ, maxZ);
    const nrm = evaluateHeightFieldNormal(heightFn, x, z);
    if (!(nrm.y >= minNY)) continue;
    if (grid && grid.tooClose(x, z)) continue;
    const y = heightFn(x, z);
    if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`Axima-RT: scatterOnHeightField heightFn returned a non-finite value at (${x}, ${z})`);
    if (grid) grid.add(x, z);
    out.push({ position: new Vec3(x, y, z), normal: nrm });
  }
  if (out.length < n) {
    throw new Error(`Axima-RT: scatterOnHeightField placed only ${out.length}/${n} points after ${maxAttempts} attempts; relax bounds, lower minNormalY (currently ${minNY}), or reduce minSpacing (currently ${ms})`);
  }
  return out;
}

export function snapToHeight(points, heightFn, offset = 0) {
  if (!Array.isArray(points)) throw new Error('Axima-RT: snapToHeight points must be an array');
  if (typeof heightFn !== 'function') throw new Error('Axima-RT: snapToHeight requires a heightFn function');
  const off = _num(offset, 'snapToHeight offset');
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p || typeof p !== 'object' || !p.position || typeof p.position !== 'object') throw new Error(`Axima-RT: snapToHeight points[${i}] must have a position Vec3`);
    const pos = p.position;
    if (typeof pos.x !== 'number' || typeof pos.z !== 'number' || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
      throw new Error(`Axima-RT: snapToHeight points[${i}].position must have finite x, z`);
    }
    const y = heightFn(pos.x, pos.z);
    if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`Axima-RT: snapToHeight heightFn returned a non-finite value at (${pos.x}, ${pos.z})`);
    pos.y = y + off;
  }
  return points;
}

// ---------- 幾何生成器登錄表 ----------

const geometryGenerators = new Map();

export function registerGeometryGenerator(name, fn) {
  if (typeof name !== 'string' || name.trim().length === 0) throw new Error('Axima-RT: registerGeometryGenerator requires a non-empty string name');
  if (typeof fn !== 'function') throw new Error(`Axima-RT: registerGeometryGenerator("${name}") requires a function`);
  geometryGenerators.set(name, fn);
  return fn;
}

export function getGeometryGenerator(name) {
  const fn = geometryGenerators.get(name);
  if (!fn) throw new Error(`Axima-RT: unknown geometry generator "${name}"`);
  return fn;
}

export function createGeometry(name, params = {}) {
  const fn = getGeometryGenerator(name);
  const geo = fn(params);
  if (!(geo instanceof Geometry)) throw new Error(`Axima-RT: geometry generator "${name}" must return a Geometry instance`);
  return geo;
}

export function listGeometryGenerators() {
  return [...geometryGenerators.keys()];
}

registerGeometryGenerator('beveledBox', createBeveledBox);
registerGeometryGenerator('lathe', createLathe);
registerGeometryGenerator('sweep', createSweep);
registerGeometryGenerator('beveledExtrude', createBeveledExtrude);
registerGeometryGenerator('holedWall', createHoledWall);
registerGeometryGenerator('cylinder', createCylinder);
registerGeometryGenerator('sphere', createSphere);
registerGeometryGenerator('terrain', createTerrain);
registerGeometryGenerator('plane', createPlane);
registerGeometryGenerator('tube', createTube);


// ---------- M22：Catmull-Clark 細分曲面（純 CPU） ----------

/**
 * Catmull-Clark 細分（封閉或流形三角網格）。每個原始三角形 → 3 個四邊形（6 個三角形）。
 * 回傳新 Geometry（已 ensureAttributes 補齊 normals / tangents / curvature）。level ∈ [0,4]。
 */
export function subdivideCatmullClark(geometry, options = {}) {
  if (!(geometry instanceof Geometry)) throw new Error('Axima-RT: subdivideCatmullClark expects a Geometry');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Axima-RT: subdivideCatmullClark options must be an object');
  }
  const level = options.level ?? 1;
  if (!Number.isInteger(level) || level < 0 || level > 4) {
    throw new Error('Axima-RT: subdivideCatmullClark level must be an integer in [0,4]');
  }
  let pos = Float32Array.from(geometry.positions);
  let vCount = pos.length / 3;
  let uv = (geometry.uvs && geometry.uvs.length === vCount * 2) ? Float32Array.from(geometry.uvs) : new Float32Array(vCount * 2);
  let idx = Uint32Array.from(geometry.indices);
  const edgeKey = (a, b) => (a < b ? a * 33554432 + b : b * 33554432 + a);

  for (let lv = 0; lv < level; lv++) {
    vCount = pos.length / 3;
    const triCount = idx.length / 3;
    if (triCount === 0) throw new Error('Axima-RT: subdivideCatmullClark requires at least one triangle');

    // 1) 面點 + 邊表
    const facePos = new Float32Array(triCount * 3);
    const faceUv = new Float32Array(triCount * 2);
    const edgeMap = new Map();
    for (let f = 0; f < triCount; f++) {
      const i0 = idx[f * 3], i1 = idx[f * 3 + 1], i2 = idx[f * 3 + 2];
      const fx = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
      const fy = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
      const fz = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
      facePos[f * 3] = fx; facePos[f * 3 + 1] = fy; facePos[f * 3 + 2] = fz;
      const fu = (uv[i0 * 2] + uv[i1 * 2] + uv[i2 * 2]) / 3;
      const fv = (uv[i0 * 2 + 1] + uv[i1 * 2 + 1] + uv[i2 * 2 + 1]) / 3;
      faceUv[f * 2] = fu; faceUv[f * 2 + 1] = fv;
      const cs = [i0, i1, i2];
      for (let c = 0; c < 3; c++) {
        const a = cs[c], b = cs[(c + 1) % 3];
        const k = edgeKey(a, b);
        let e = edgeMap.get(k);
        if (!e) { e = { a: Math.min(a, b), b: Math.max(a, b), fCount: 0, fx: 0, fy: 0, fz: 0, fu: 0, fv: 0 }; edgeMap.set(k, e); }
        e.fCount++; e.fx += fx; e.fy += fy; e.fz += fz; e.fu += fu; e.fv += fv;
      }
    }

    // 2) 頂點鄰接
    const vFaceX = new Float64Array(vCount), vFaceY = new Float64Array(vCount), vFaceZ = new Float64Array(vCount);
    const vFaceCnt = new Int32Array(vCount);
    const vEdgeX = new Float64Array(vCount), vEdgeY = new Float64Array(vCount), vEdgeZ = new Float64Array(vCount);
    const vEdgeCnt = new Int32Array(vCount);
    const vBoundary = new Array(vCount);
    let eCount = 0;
    for (const e of edgeMap.values()) {
      const a = e.a, b = e.b;
      const mx = (pos[a * 3] + pos[b * 3]) * 0.5;
      const my = (pos[a * 3 + 1] + pos[b * 3 + 1]) * 0.5;
      const mz = (pos[a * 3 + 2] + pos[b * 3 + 2]) * 0.5;
      e.mx = mx; e.my = my; e.mz = mz;
      vEdgeX[a] += mx; vEdgeY[a] += my; vEdgeZ[a] += mz; vEdgeCnt[a]++;
      vEdgeX[b] += mx; vEdgeY[b] += my; vEdgeZ[b] += mz; vEdgeCnt[b]++;
      if (e.fCount === 1) {
        if (!vBoundary[a]) vBoundary[a] = [];
        if (!vBoundary[b]) vBoundary[b] = [];
        vBoundary[a].push(b); vBoundary[b].push(a);
      }
      e.pi = vCount + eCount;
      eCount++;
    }
    for (let f = 0; f < triCount; f++) {
      for (let c = 0; c < 3; c++) {
        const v = idx[f * 3 + c];
        vFaceX[v] += facePos[f * 3]; vFaceY[v] += facePos[f * 3 + 1]; vFaceZ[v] += facePos[f * 3 + 2];
        vFaceCnt[v]++;
      }
    }

    // 3) 新頂點位置：原頂點（內點 / 邊界規則）+ 邊點 + 面點
    const total = vCount + eCount + triCount;
    const npos = new Float32Array(total * 3);
    const nuv = new Float32Array(total * 2);
    for (let v = 0; v < vCount; v++) {
      const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
      const bd = vBoundary[v];
      if (bd && bd.length === 2) {
        const n1 = bd[0], n2 = bd[1];
        npos[v * 3] = 0.75 * px + 0.125 * (pos[n1 * 3] + pos[n2 * 3]);
        npos[v * 3 + 1] = 0.75 * py + 0.125 * (pos[n1 * 3 + 1] + pos[n2 * 3 + 1]);
        npos[v * 3 + 2] = 0.75 * pz + 0.125 * (pos[n1 * 3 + 2] + pos[n2 * 3 + 2]);
      } else if (bd && bd.length !== 2) {
        npos[v * 3] = px; npos[v * 3 + 1] = py; npos[v * 3 + 2] = pz;
      } else {
        const n = Math.max(1, vFaceCnt[v]);
        const fx = vFaceCnt[v] > 0 ? vFaceX[v] / vFaceCnt[v] : px;
        const fy = vFaceCnt[v] > 0 ? vFaceY[v] / vFaceCnt[v] : py;
        const fz = vFaceCnt[v] > 0 ? vFaceZ[v] / vFaceCnt[v] : pz;
        const ex = vEdgeCnt[v] > 0 ? vEdgeX[v] / vEdgeCnt[v] : px;
        const ey = vEdgeCnt[v] > 0 ? vEdgeY[v] / vEdgeCnt[v] : py;
        const ez = vEdgeCnt[v] > 0 ? vEdgeZ[v] / vEdgeCnt[v] : pz;
        npos[v * 3] = (fx + 2 * ex + (n - 3) * px) / n;
        npos[v * 3 + 1] = (fy + 2 * ey + (n - 3) * py) / n;
        npos[v * 3 + 2] = (fz + 2 * ez + (n - 3) * pz) / n;
      }
      nuv[v * 2] = uv[v * 2]; nuv[v * 2 + 1] = uv[v * 2 + 1];
    }
    for (const e of edgeMap.values()) {
      const a = e.a, b = e.b, pi = e.pi;
      if (e.fCount === 1) {
        npos[pi * 3] = e.mx; npos[pi * 3 + 1] = e.my; npos[pi * 3 + 2] = e.mz;
        nuv[pi * 2] = (uv[a * 2] + uv[b * 2]) * 0.5;
        nuv[pi * 2 + 1] = (uv[a * 2 + 1] + uv[b * 2 + 1]) * 0.5;
      } else {
        const invF = 1 / e.fCount;
        npos[pi * 3] = (pos[a * 3] + pos[b * 3] + 2 * e.fx * invF) * 0.25;
        npos[pi * 3 + 1] = (pos[a * 3 + 1] + pos[b * 3 + 1] + 2 * e.fy * invF) * 0.25;
        npos[pi * 3 + 2] = (pos[a * 3 + 2] + pos[b * 3 + 2] + 2 * e.fz * invF) * 0.25;
        nuv[pi * 2] = (uv[a * 2] + uv[b * 2] + 2 * e.fu * invF) * 0.25;
        nuv[pi * 2 + 1] = (uv[a * 2 + 1] + uv[b * 2 + 1] + 2 * e.fv * invF) * 0.25;
      }
    }
    for (let f = 0; f < triCount; f++) {
      const fi = vCount + eCount + f;
      npos[fi * 3] = facePos[f * 3]; npos[fi * 3 + 1] = facePos[f * 3 + 1]; npos[fi * 3 + 2] = facePos[f * 3 + 2];
      nuv[fi * 2] = faceUv[f * 2]; nuv[fi * 2 + 1] = faceUv[f * 2 + 1];
    }

    // 4) 新索引：每面 3 個四邊形（各拆 2 三角）
    const nidx = new Uint32Array(triCount * 18);
    let w = 0;
    for (let f = 0; f < triCount; f++) {
      const v0 = idx[f * 3], v1 = idx[f * 3 + 1], v2 = idx[f * 3 + 2];
      const e01 = edgeMap.get(edgeKey(v0, v1)).pi;
      const e12 = edgeMap.get(edgeKey(v1, v2)).pi;
      const e20 = edgeMap.get(edgeKey(v2, v0)).pi;
      const F = vCount + eCount + f;
      nidx[w++] = v0; nidx[w++] = e01; nidx[w++] = F;
      nidx[w++] = v0; nidx[w++] = F; nidx[w++] = e20;
      nidx[w++] = v1; nidx[w++] = e12; nidx[w++] = F;
      nidx[w++] = v1; nidx[w++] = F; nidx[w++] = e01;
      nidx[w++] = v2; nidx[w++] = e20; nidx[w++] = F;
      nidx[w++] = v2; nidx[w++] = F; nidx[w++] = e12;
    }
    pos = npos; uv = nuv; idx = nidx;
  }

  const out = new Geometry({ positions: pos, uvs: uv, indices: idx, name: geometry.name });
  out.ensureAttributes();
  return out;
}
