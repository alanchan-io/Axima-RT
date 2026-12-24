// Axima-RT LOD：依相機距離選級 + M10 視錐剔除；純 CPU、零 npm 依賴、不碰渲染器

import { Vec3, AABB } from './math.js';
import { Geometry } from './geometry.js';

// ---------- 驗證助手 ----------

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Axima-RT: ${label} must be a finite number`);
  return value;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`Axima-RT: ${label} must be >= 0`);
  return v;
}

function _toVec3(v, label) {
  if (v instanceof Vec3 || (v && v.isVector3)) return v;
  if (Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView))) {
    if (v.length < 3) throw new Error(`Axima-RT: ${label} must have 3 components`);
    const x = v[0], y = v[1], z = v[2];
    _num(x, `${label}[0]`); _num(y, `${label}[1]`); _num(z, `${label}[2]`);
    return new Vec3(x, y, z);
  }
  if (v && typeof v === 'object') {
    _num(v.x, `${label}.x`); _num(v.y, `${label}.y`); _num(v.z, `${label}.z`);
    return new Vec3(v.x, v.y, v.z);
  }
  throw new Error(`Axima-RT: ${label} must be a Vec3, [x, y, z] or { x, y, z }`);
}

/** 直接由 positions 計 AABB：不依賴 geometry.bounds 快取，version 變動即能重算 */
function _computeBounds(geometry, label) {
  const p = geometry.positions;
  if (!p || p.length === 0 || p.length % 3 !== 0) throw new Error(`Axima-RT: ${label} geometry has invalid positions`);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`Axima-RT: ${label} geometry positions[${i}] is not finite`);
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
}

// ---------- LODLevel ----------

export class LODLevel {
  constructor(params = {}) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('Axima-RT: LODLevel expects an options object');
    const { geometry, distance = 0, name = '' } = params;
    if (!(geometry instanceof Geometry)) throw new Error('Axima-RT: LODLevel requires a Geometry');
    if (typeof name !== 'string') throw new Error('Axima-RT: LODLevel name must be a string');
    this.geometry = geometry;
    this.name = name;
    // distance = 切換至此關卡的最小相機距離（升序排列）
    this.distance = _nonNeg(distance, 'LODLevel distance');
    this._cache = { version: -1, positionsRef: null, indicesRef: null, positionsLength: -1, indicesLength: -1, bounds: null };
  }

  get version() { return this.geometry.version ?? 0; }

  get triangleCount() { return this.geometry.triangleCount; }

  /** 快取 AABB；version／陣列參考／長度任一變動即重算（對應 Geometry.version 失效契約） */
  getBounds() {
    const g = this.geometry;
    const version = this.version;
    const p = g.positions, idx = g.indices;
    const c = this._cache;
    if (!c.bounds || c.version !== version || c.positionsRef !== p || c.indicesRef !== idx ||
        c.positionsLength !== p.length || c.indicesLength !== idx.length) {
      c.bounds = _computeBounds(g, 'LODLevel');
      c.version = version;
      c.positionsRef = p;
      c.indicesRef = idx;
      c.positionsLength = p.length;
      c.indicesLength = idx.length;
    }
    return c.bounds;
  }
}

// ---------- LODGroup ----------

const _scratchPos = new Vec3();

export class LODGroup {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('Axima-RT: LODGroup expects an options object');
    const { name = '', position = new Vec3(), object = null, levels = [] } = options;
    if (typeof name !== 'string') throw new Error('Axima-RT: LODGroup name must be a string');
    if (object !== null && (typeof object !== 'object' ||
        (typeof object.getWorldPosition !== 'function' && !object.position))) {
      throw new Error('Axima-RT: LODGroup object must be Object3D-like (getWorldPosition or position)');
    }
    if (!Array.isArray(levels)) throw new Error('Axima-RT: LODGroup levels must be an array');
    this.name = name;
    this.position = _toVec3(position, 'LODGroup position').clone();
    this.object = object;
    this.visible = true;
    this.levels = [];
    this._worldBounds = null;
    this._worldKey = '';
    for (const l of levels) this.addLevel(l);
  }

  addLevel(level) {
    const out = level instanceof LODLevel ? level : new LODLevel(level);
    this.levels.push(out);
    this.levels.sort((a, b) => a.distance - b.distance); // 穩定排序：距離升序、同距離維持加入順序
    this._worldBounds = null;
    return out;
  }

  clearLevels() { this.levels.length = 0; this._worldBounds = null; return this; }

  setPosition(p) { this.position.copy(_toVec3(p, 'LODGroup position')); this._worldBounds = null; return this; }

  getWorldPosition(target = new Vec3()) {
    if (this.object && typeof this.object.getWorldPosition === 'function') return this.object.getWorldPosition(target);
    if (this.object && this.object.position) return target.copy(_toVec3(this.object.position, 'LODGroup object.position'));
    return target.copy(this.position);
  }

  distanceTo(cameraPosition) {
    return this.getWorldPosition(_scratchPos).distanceTo(_toVec3(cameraPosition, 'LODGroup cameraPosition'));
  }

  /** 所有關卡本地 AABB 聯集（保守剔除用） */
  getBounds(target = new AABB()) {
    target.makeEmpty();
    for (const l of this.levels) target.expandByAABB(l.getBounds());
    return target;
  }

  /** 世界 AABB；以關卡 version 簽章 + 世界矩陣／位置失效快取 */
  getWorldBounds(target = new AABB()) {
    const obj = this.object;
    const matrix = obj && obj.matrixWorld && obj.matrixWorld.elements ? obj.matrixWorld : null;
    let key = `${this.position.x},${this.position.y},${this.position.z}|${this.levels.length}|`;
    for (const l of this.levels) key += `${l.version},`;
    if (matrix) {
      for (let i = 0; i < 16; i++) key += `${matrix.elements[i]},`;
    } else {
      const p = this.getWorldPosition(_scratchPos);
      key += `${p.x},${p.y},${p.z}`;
    }
    if (this._worldBounds && this._worldKey === key) return this._worldBounds;
    const local = this.getBounds(new AABB());
    const out = new AABB();
    if (matrix) {
      out.copy(local).transform(matrix);
    } else {
      const p = this.getWorldPosition(_scratchPos);
      out.min.copy(local.min).add(p);
      out.max.copy(local.max).add(p);
    }
    this._worldBounds = out;
    this._worldKey = key;
    return out;
  }

  /** 距離升序選級：取最後一個 distance <= d 的關卡；全大於 d 時取第一關（最精細） */
  select(cameraPosition) {
    if (this.levels.length === 0) throw new Error('Axima-RT: LODGroup.select requires at least one level');
    const d = this.distanceTo(cameraPosition);
    let chosen = this.levels[0];
    for (let i = 0; i < this.levels.length; i++) {
      if (this.levels[i].distance <= d) chosen = this.levels[i];
      else break;
    }
    return chosen;
  }

  /**
   * 每幀呼叫：回傳 { level, index, distance, culled, visible }。
   * 傳入 M10 Frustum 時以世界 AABB 做視錐剔除。
   */
  update(cameraPosition, frustum = null) {
    const level = this.select(cameraPosition);
    const distance = this.distanceTo(cameraPosition);
    let culled = false;
    if (frustum !== null) {
      if (typeof frustum.intersectsAABB !== 'function') throw new Error('Axima-RT: LODGroup.update frustum must be a Frustum');
      culled = !frustum.intersectsAABB(this.getWorldBounds());
    }
    return { level, index: this.levels.indexOf(level), distance, culled, visible: this.visible && !culled };
  }

  /** duck-typing 套用至 mesh-like 物件（不依賴 scene.js）：設定 geometry 與 visible */
  applyTo(mesh, cameraPosition, frustum = null) {
    if (!mesh || typeof mesh !== 'object') throw new Error('Axima-RT: LODGroup.applyTo requires a mesh-like object');
    const r = this.update(cameraPosition, frustum);
    mesh.geometry = r.level.geometry;
    mesh.visible = r.visible;
    return r;
  }
}

// ---------- LOD 登錄表（與 registerGeometryGenerator 風格一致） ----------

const lodFactories = new Map();

export function registerLOD(name, factory) {
  if (typeof name !== 'string' || name.trim().length === 0) throw new Error('Axima-RT: registerLOD requires a non-empty string name');
  if (typeof factory !== 'function') throw new Error(`Axima-RT: registerLOD("${name}") requires a function`);
  lodFactories.set(name, factory);
  return factory;
}

export function getLOD(name) {
  const factory = lodFactories.get(name);
  if (!factory) throw new Error(`Axima-RT: unknown LOD factory "${name}"`);
  return factory;
}

export function createLOD(name, options = {}) {
  const factory = getLOD(name);
  const group = factory(options);
  if (!(group instanceof LODGroup)) throw new Error(`Axima-RT: LOD factory "${name}" must return a LODGroup`);
  return group;
}

export function listLODs() {
  return [...lodFactories.keys()];
}
