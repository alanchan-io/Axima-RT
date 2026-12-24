// Axima-RT 碰撞系統：無外部依賴，複用 Raycaster/BVH；AABB/球體/膠囊重疊、射線 sweep、碰撞解析

import { Vec3, AABB, Ray, Mat4 } from './math.js';
import { Object3D, Mesh, InstancedMesh } from './scene.js';
import { Raycaster } from './raycaster.js';

const EPS = 1e-12;

// ---------- 輸入驗證 ----------

function _vec(value, label) {
  if (value instanceof Vec3) return new Vec3(value.x, value.y, value.z);
  if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length < 3) throw new Error(`Axima-RT: ${label} must have 3 components`);
    const x = value[0], y = value[1], z = value[2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Axima-RT: ${label} must have finite components`);
    }
    return new Vec3(x, y, z);
  }
  if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.z)) {
      throw new Error(`Axima-RT: ${label} must have finite components`);
    }
    return new Vec3(value.x, value.y, value.z);
  }
  throw new Error(`Axima-RT: ${label} must be a Vec3 or [x, y, z]`);
}

function _finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Axima-RT: ${label} must be a finite number`);
  }
  return value;
}

function _radius(value, label) {
  const r = _finite(value, label);
  if (r < 0) throw new Error(`Axima-RT: ${label} must be >= 0`);
  return r;
}

function _box(value, label) {
  let min, max;
  if (value instanceof AABB) { min = value.min; max = value.max; }
  else if (value && value.min && value.max) { min = value.min; max = value.max; }
  else throw new Error(`Axima-RT: ${label} must be an AABB or { min, max }`);
  const lo = _vec(min, `${label}.min`);
  const hi = _vec(max, `${label}.max`);
  if (lo.x > hi.x || lo.y > hi.y || lo.z > hi.z) throw new Error(`Axima-RT: ${label} has min > max`);
  return { min: lo, max: hi };
}

/** 正規化形狀：{type:'aabb'|'sphere'|'capsule', ...}；省略 type 時以欄位推斷 */
function _shape(value, label) {
  if (!value || typeof value !== 'object') throw new Error(`Axima-RT: ${label} must be a shape object`);
  const type = value.type || (value.min && value.max ? 'aabb' : (value.center !== undefined ? 'sphere' : ((value.a !== undefined && value.b !== undefined) ? 'capsule' : null)));
  if (type === 'aabb') {
    const b = _box(value, label);
    return { type, min: b.min, max: b.max };
  }
  if (type === 'sphere') {
    return { type, center: _vec(value.center, `${label}.center`), radius: _radius(value.radius, `${label}.radius`) };
  }
  if (type === 'capsule') {
    return {
      type,
      a: _vec(value.a, `${label}.a`),
      b: _vec(value.b, `${label}.b`),
      radius: _radius(value.radius, `${label}.radius`),
    };
  }
  throw new Error(`Axima-RT: ${label} has unknown shape type`);
}

function _asObjects(objects) {
  if (objects instanceof Object3D) return [objects];
  if (Array.isArray(objects)) {
    for (let i = 0; i < objects.length; i++) {
      if (!(objects[i] instanceof Object3D)) {
        throw new Error(`Axima-RT: collision objects[${i}] must be an Object3D`);
      }
    }
    return objects;
  }
  throw new Error('Axima-RT: collision expects an Object3D or an array of Object3D');
}

// ---------- 幾何工具 ----------

function _closestOnSegment(p, a, b, out) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const denom = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (denom > EPS) {
    t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / denom;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
  }
  return out.set(a.x + abx * t, a.y + aby * t, a.z + abz * t);
}

/** 兩線段最近距離平方（Ericson, Real-Time Collision Detection） */
function _segmentSegmentDistanceSq(p1, q1, p2, q2) {
  const d1 = new Vec3().subVectors(q1, p1);
  const d2 = new Vec3().subVectors(q2, p2);
  const r = new Vec3().subVectors(p1, p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a <= EPS && e <= EPS) return r.lengthSq();
  if (a <= EPS) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  const c1 = p1.clone().addScaledVector(d1, s);
  const c2 = p2.clone().addScaledVector(d2, t);
  return c1.distanceToSquared(c2);
}

/** 點到 AABB 的距離平方；點在盒內時回傳 0 */
function _pointBoxDistanceSq(p, box) {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return dx * dx + dy * dy + dz * dz;
}

/** 線段與 AABB 的 slab 相交測試 */
function _segmentIntersectsBox(a, b, box) {
  const d = new Vec3().subVectors(b, a);
  let tMin = 0, tMax = 1;
  const axes = ['x', 'y', 'z'];
  for (const axis of axes) {
    const o = a[axis], dir = d[axis];
    if (Math.abs(dir) < EPS) {
      if (o < box.min[axis] || o > box.max[axis]) return false;
      continue;
    }
    let t0 = (box.min[axis] - o) / dir;
    let t1 = (box.max[axis] - o) / dir;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }
  return true;
}

// ---------- 重疊測試 ----------

/** AABB vs AABB */
export function aabbOverlap(a, b) {
  const ba = _box(a, 'aabbOverlap a');
  const bb = _box(b, 'aabbOverlap b');
  return new AABB(ba.min, ba.max).intersectsAABB(new AABB(bb.min, bb.max));
}

/** Sphere vs Sphere */
export function sphereOverlap(a, b) {
  const sa = _shape(a, 'sphereOverlap a');
  const sb = _shape(b, 'sphereOverlap b');
  if (sa.type !== 'sphere' || sb.type !== 'sphere') {
    throw new Error('Axima-RT: sphereOverlap expects two spheres');
  }
  const rr = sa.radius + sb.radius;
  return sa.center.distanceToSquared(sb.center) <= rr * rr;
}

/** Capsule vs Capsule（線段最近距離） */
export function capsuleOverlap(a, b) {
  const ca = _shape(a, 'capsuleOverlap a');
  const cb = _shape(b, 'capsuleOverlap b');
  if (ca.type !== 'capsule' || cb.type !== 'capsule') {
    throw new Error('Axima-RT: capsuleOverlap expects two capsules');
  }
  const rr = ca.radius + cb.radius;
  return _segmentSegmentDistanceSq(ca.a, ca.b, cb.a, cb.b) <= rr * rr;
}

/** Sphere vs AABB */
export function sphereAabbOverlap(sphere, box) {
  const s = _shape(sphere, 'sphereAabbOverlap sphere');
  if (s.type !== 'sphere') throw new Error('Axima-RT: sphereAabbOverlap expects a sphere');
  const b = _box(box, 'sphereAabbOverlap box');
  return _pointBoxDistanceSq(s.center, b) <= s.radius * s.radius;
}

/** Capsule vs Sphere */
export function capsuleSphereOverlap(capsule, sphere) {
  const c = _shape(capsule, 'capsuleSphereOverlap capsule');
  const s = _shape(sphere, 'capsuleSphereOverlap sphere');
  if (c.type !== 'capsule' || s.type !== 'sphere') {
    throw new Error('Axima-RT: capsuleSphereOverlap expects a capsule and a sphere');
  }
  const cp = _closestOnSegment(s.center, c.a, c.b, new Vec3());
  const rr = c.radius + s.radius;
  return cp.distanceToSquared(s.center) <= rr * rr;
}

/**
 * Capsule vs AABB：先做線段 slab 相交，再沿線段取樣檢查點到盒距離。
 * 取樣為保守近似（samples 越大越精確），足以作為碰撞解析的 broadphase。
 */
export function capsuleAabbOverlap(capsule, box, samples = 5) {
  const c = _shape(capsule, 'capsuleAabbOverlap capsule');
  if (c.type !== 'capsule') throw new Error('Axima-RT: capsuleAabbOverlap expects a capsule');
  const b = _box(box, 'capsuleAabbOverlap box');
  if (_segmentIntersectsBox(c.a, c.b, b)) return true;
  if (!Number.isInteger(samples) || samples < 1) throw new Error('Axima-RT: capsuleAabbOverlap samples must be a positive integer');
  const rr = c.radius * c.radius;
  const p = new Vec3();
  const steps = Math.max(1, samples - 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    p.set(c.a.x + (c.b.x - c.a.x) * t, c.a.y + (c.b.y - c.a.y) * t, c.a.z + (c.b.z - c.a.z) * t);
    if (_pointBoxDistanceSq(p, b) <= rr) return true;
  }
  return false;
}

/** 通用派遣：overlap(a, b) 依形狀類型自動選擇 */
export function overlap(a, b, options = {}) {
  const sa = _shape(a, 'overlap a');
  const sb = _shape(b, 'overlap b');
  if (sa.type === 'aabb' && sb.type === 'aabb') return aabbOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'sphere') return sphereOverlap(sa, sb);
  if (sa.type === 'capsule' && sb.type === 'capsule') return capsuleOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'aabb') return sphereAabbOverlap(sa, sb);
  if (sa.type === 'aabb' && sb.type === 'sphere') return sphereAabbOverlap(sb, sa);
  if (sa.type === 'capsule' && sb.type === 'sphere') return capsuleSphereOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'capsule') return capsuleSphereOverlap(sb, sa);
  if (sa.type === 'capsule' && sb.type === 'aabb') return capsuleAabbOverlap(sa, sb, options.samples ?? 5);
  if (sa.type === 'aabb' && sb.type === 'capsule') return capsuleAabbOverlap(sb, sa, options.samples ?? 5);
  throw new Error('Axima-RT: overlap received an unsupported shape pair');
}

// ---------- 碰撞世界（AABB proxy，隨 Geometry.version 失效） ----------

// geometry -> { version, positionsRef, indicesRef, positionsLength, box }；版本或資料變動即重算
const _localBoxCache = new WeakMap();

function _geometryLocalBox(geometry) {
  if (!geometry || typeof geometry !== 'object') throw new Error('Axima-RT: geometry is required');
  const positions = geometry.positions;
  const indices = geometry.indices;
  if (!positions || positions.length < 3 || positions.length % 3 !== 0) {
    throw new Error('Axima-RT: geometry.positions must be a non-empty array with length a multiple of 3');
  }
  const version = geometry.version ?? 0;
  const entry = _localBoxCache.get(geometry);
  if (entry && entry.version === version && entry.positionsRef === positions &&
      entry.indicesRef === indices && entry.positionsLength === positions.length) {
    return entry.box;
  }
  const box = new AABB();
  for (let i = 0; i < positions.length; i += 3) {
    box.expandByPoint(new Vec3(positions[i], positions[i + 1], positions[i + 2]));
  }
  if (box.isEmpty()) throw new Error('Axima-RT: geometry.positions produced an empty bounds');
  _localBoxCache.set(geometry, {
    version, positionsRef: positions, indicesRef: indices, positionsLength: positions.length, box,
  });
  return box;
}

/**
 * 由 Scene / Object3D 建立 AABB proxy 集合。
 * Mesh / SkinnedMesh：幾何 local box × matrixWorld（skinned 為 rest-pose 近似）。
 * InstancedMesh：逐實例 local box × (matrixWorld × instanceMatrix)。
 * 每次 update() 重新整理，geometry.version 變動時 _geometryLocalBox 自動重算 local bounds。
 */
export class CollisionWorld {
  constructor(objects = [], options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('Axima-RT: CollisionWorld options must be an object');
    this.objects = _asObjects(objects);
    this.proxies = [];
    this.version = 0;
    this.update();
  }

  update() {
    const proxies = [];
    const instanceMatrix = new Mat4();
    const worldMatrix = new Mat4();
    const seen = new Set();
    const visit = (object) => {
      if (seen.has(object)) return;
      seen.add(object);
      if (object.visible === false) return;
      if (object instanceof InstancedMesh) {
        const local = _geometryLocalBox(object.geometry);
        for (let i = 0; i < object.count; i++) {
          object.getMatrixAt(i, instanceMatrix);
          worldMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
          const box = local.clone().transform(worldMatrix);
          proxies.push({ object, instanceId: i, box });
        }
      } else if (object instanceof Mesh) {
        const local = _geometryLocalBox(object.geometry);
        const box = local.clone().transform(object.matrixWorld);
        proxies.push({ object, instanceId: null, box });
      }
      if (Array.isArray(object.children)) for (const child of object.children) visit(child);
    };
    for (const root of this.objects) {
      let top = root;
      while (top.parent instanceof Object3D) top = top.parent;
      top.updateMatrixWorld();
      visit(root);
    }
    this.proxies = proxies;
    this.version++;
    return this;
  }

  /** 回傳與指定 AABB 重疊的 proxy 列表 */
  query(box, out = []) {
    const b = _box(box, 'CollisionWorld.query box');
    for (const proxy of this.proxies) {
      if (proxy.box.intersectsAABB(new AABB(b.min, b.max))) out.push(proxy);
    }
    return out;
  }

  get count() { return this.proxies.length; }
}

export function createCollisionWorld(objects, options = {}) {
  return new CollisionWorld(objects, options);
}

function _asWorld(worldOrObjects) {
  if (worldOrObjects instanceof CollisionWorld) {
    worldOrObjects.update();
    return worldOrObjects;
  }
  return new CollisionWorld(_asObjects(worldOrObjects));
}

// ---------- 射線 sweep ----------

/**
 * 球體沿方向掃掠：以 Raycaster/BVH 精確求交，接觸距離 = hit.distance - radius。
 * radius=0 時等同一般射線拾取。回傳最近命中或 null。
 */
export function sweepSphere(origin, direction, radius, objects, options = {}) {
  const o = _vec(origin, 'sweepSphere origin');
  const d = _vec(direction, 'sweepSphere direction');
  const len = d.length();
  if (!(len > EPS)) throw new Error('Axima-RT: sweepSphere direction must be non-zero');
  d.scale(1 / len);
  const r = _radius(radius, 'sweepSphere radius');
  if (options === null || typeof options !== 'object') throw new Error('Axima-RT: sweepSphere options must be an object');
  const { maxDistance = Infinity, recursive = true, near = 0 } = options;
  if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
    throw new Error('Axima-RT: sweepSphere maxDistance must be >= 0 or Infinity');
  }
  if (typeof recursive !== 'boolean') throw new Error('Axima-RT: sweepSphere recursive must be a boolean');
  const nearValue = _finite(near, 'sweepSphere near');
  if (nearValue < 0) throw new Error('Axima-RT: sweepSphere near must be >= 0');

  const rc = new Raycaster();
  rc.set(o, d);
  rc.near = nearValue;
  rc.far = maxDistance === Infinity ? Infinity : maxDistance + r;
  const hits = rc.intersectObjects(_asObjects(objects), recursive);
  if (hits.length === 0) return null;
  const hit = hits[0];
  const distance = Math.max(0, hit.distance - r);
  if (distance > maxDistance) return null;
  return {
    distance,
    point: new Ray(o, d).at(distance),
    normal: hit.normal,
    object: hit.object,
    faceIndex: hit.faceIndex,
    instanceId: hit.instanceId,
    uv: hit.uv,
  };
}

// ---------- 碰撞解析 ----------

/** 球體推出 AABB；回傳 { position, contacts } */
export function resolveSphere(position, radius, worldOrObjects, options = {}) {
  const p = _vec(position, 'resolveSphere position');
  const r = _radius(radius, 'resolveSphere radius');
  if (options === null || typeof options !== 'object') throw new Error('Axima-RT: resolveSphere options must be an object');
  const { iterations = 4, skin = 0 } = options;
  if (!Number.isInteger(iterations) || iterations < 0) throw new Error('Axima-RT: resolveSphere iterations must be a non-negative integer');
  const skinValue = _finite(skin, 'resolveSphere skin');
  if (skinValue < 0) throw new Error('Axima-RT: resolveSphere skin must be >= 0');
  const world = _asWorld(worldOrObjects);
  let contacts = 0;
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (const proxy of world.proxies) {
      const box = proxy.box;
      const cx = Math.max(box.min.x, Math.min(p.x, box.max.x));
      const cy = Math.max(box.min.y, Math.min(p.y, box.max.y));
      const cz = Math.max(box.min.z, Math.min(p.z, box.max.z));
      let dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq >= r * r) continue;
      if (distSq > EPS) {
        const dist = Math.sqrt(distSq);
        const push = r - dist + skinValue;
        p.x += dx / dist * push;
        p.y += dy / dist * push;
        p.z += dz / dist * push;
      } else {
        // 球心在盒內：沿最淺穿透軸推出
        const cand = [
          { axis: 'x', dist: p.x - box.min.x, target: box.min.x - r - skinValue },
          { axis: 'x', dist: box.max.x - p.x, target: box.max.x + r + skinValue },
          { axis: 'y', dist: p.y - box.min.y, target: box.min.y - r - skinValue },
          { axis: 'y', dist: box.max.y - p.y, target: box.max.y + r + skinValue },
          { axis: 'z', dist: p.z - box.min.z, target: box.min.z - r - skinValue },
          { axis: 'z', dist: box.max.z - p.z, target: box.max.z + r + skinValue },
        ];
        cand.sort((u, v) => u.dist - v.dist);
        p[cand[0].axis] = cand[0].target;
      }
      moved = true;
      contacts++;
    }
    if (!moved) break;
  }
  return { position: p, contacts };
}

/**
 * 膠囊解析：沿線段取樣球體推出後，平均位移套用至兩端點（近似）。
 * 回傳 { a, b, radius, contacts }。
 */
export function resolveCapsule(capsule, worldOrObjects, options = {}) {
  const c = _shape(capsule, 'resolveCapsule capsule');
  if (c.type !== 'capsule') throw new Error('Axima-RT: resolveCapsule expects a capsule');
  if (options === null || typeof options !== 'object') throw new Error('Axima-RT: resolveCapsule options must be an object');
  const { samples = 3, iterations = 4, skin = 0 } = options;
  if (!Number.isInteger(samples) || samples < 2) throw new Error('Axima-RT: resolveCapsule samples must be an integer >= 2');
  const world = _asWorld(worldOrObjects);
  const displacement = new Vec3();
  let contacts = 0;
  const steps = samples - 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const point = new Vec3(
      c.a.x + (c.b.x - c.a.x) * t,
      c.a.y + (c.b.y - c.a.y) * t,
      c.a.z + (c.b.z - c.a.z) * t,
    );
    const res = resolveSphere(point, c.radius, world, { iterations, skin });
    displacement.add(new Vec3().subVectors(res.position, point));
    contacts += res.contacts;
  }
  displacement.scale(1 / samples);
  return {
    a: c.a.clone().add(displacement),
    b: c.b.clone().add(displacement),
    radius: c.radius,
    contacts,
  };
}
