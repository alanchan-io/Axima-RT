// Axima-RT CPU 射線拾取：Raycaster（Mesh / InstancedMesh / SkinnedMesh / Group 遞迴，BVH 快取）

import { Vec3, Ray, Mat4 } from './math.js';
import { BVH } from './bvh.js';
import { Object3D, Mesh, InstancedMesh } from './scene.js';

// geometry → BVH 快取；version／positions／indices 任一變動即重建
const _bvhCache = new WeakMap();

function _readVec3(value, label) {
  let x, y, z;
  if (value instanceof Vec3) {
    x = value.x; y = value.y; z = value.z;
  } else if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length < 3) throw new Error(`Axima-RT: ${label} must have 3 components`);
    x = value[0]; y = value[1]; z = value[2];
  } else if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    x = value.x; y = value.y; z = value.z;
  } else {
    throw new Error(`Axima-RT: ${label} must be a Vec3 or [x, y, z]`);
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' ||
      !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`Axima-RT: ${label} must have finite numeric x, y, z`);
  }
  return new Vec3(x, y, z);
}

function _validateMeshGeometry(geometry, object) {
  const label = object && object.name ? `"${object.name}"` : object ? object.constructor.name : 'Mesh';
  if (!geometry || typeof geometry !== 'object') {
    throw new Error(`Axima-RT: Raycaster ${label} has no geometry`);
  }
  const positions = geometry.positions;
  const indices = geometry.indices;
  if (!positions || typeof positions.length !== 'number' || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error(`Axima-RT: Raycaster ${label} geometry.positions must be a non-empty array with length a multiple of 3`);
  }
  if (!indices || typeof indices.length !== 'number' || indices.length % 3 !== 0) {
    throw new Error(`Axima-RT: Raycaster ${label} geometry.indices must be an array with length a multiple of 3`);
  }
}

function _getGeometryBVH(geometry) {
  const version = geometry.version ?? 0;
  const positions = geometry.positions;
  const indices = geometry.indices;
  let entry = _bvhCache.get(geometry);
  if (!entry || entry.version !== version || entry.positionsRef !== positions || entry.indicesRef !== indices ||
      entry.positionsLength !== positions.length || entry.indicesLength !== indices.length) {
    const bvh = new BVH({ maxLeafSize: 4 }).build(positions, indices);
    entry = { bvh, version, positionsRef: positions, indicesRef: indices, positionsLength: positions.length, indicesLength: indices.length };
    _bvhCache.set(geometry, entry);
  }
  return entry.bvh;
}

/** local 空間法線：法線屬性存在時以重心座標內插，否則用幾何面法線（退化時回傳零向量） */
function _localNormal(geometry, i0, i1, i2, w0, w1, w2) {
  const positions = geometry.positions;
  const vertexCount = positions.length / 3;
  const normals = geometry.normals;
  const i03 = i0 * 3, i13 = i1 * 3, i23 = i2 * 3;
  if (normals && typeof normals.length === 'number' && normals.length === vertexCount * 3) {
    const nx = w0 * normals[i03] + w1 * normals[i13] + w2 * normals[i23];
    const ny = w0 * normals[i03 + 1] + w1 * normals[i13 + 1] + w2 * normals[i23 + 1];
    const nz = w0 * normals[i03 + 2] + w1 * normals[i13 + 2] + w2 * normals[i23 + 2];
    if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && Math.hypot(nx, ny, nz) > 1e-12) {
      return [nx, ny, nz];
    }
  }
  const ax = positions[i03], ay = positions[i03 + 1], az = positions[i03 + 2];
  const e1x = positions[i13] - ax, e1y = positions[i13 + 1] - ay, e1z = positions[i13 + 2] - az;
  const e2x = positions[i23] - ax, e2y = positions[i23 + 1] - ay, e2z = positions[i23 + 2] - az;
  return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x];
}

/** 以給定 world 矩陣測試單一幾何（Mesh 與 InstancedMesh 實例共用） */
function _intersectGeometry(object, geometry, bvh, worldMatrix, instanceId, raycaster, out) {
  const ray = raycaster.ray;
  const label = object.name || object.constructor.name;
  const det = worldMatrix.determinant();
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    throw new Error(`Axima-RT: Raycaster cannot intersect ${label} with a singular world matrix`);
  }
  const invWorld = worldMatrix.clone().invert();
  const localOrigin = invWorld.transformPoint(ray.origin);
  const localDir = invWorld.transformDirection(ray.direction);
  if (!Number.isFinite(localOrigin.x) || !Number.isFinite(localOrigin.y) || !Number.isFinite(localOrigin.z) ||
      !Number.isFinite(localDir.x) || !Number.isFinite(localDir.y) || !Number.isFinite(localDir.z)) {
    throw new Error(`Axima-RT: Raycaster ${label} produced a non-finite local ray`);
  }
  // 方向不重新正規化：local ray 參數 t 與世界距離一致
  const hit = bvh.intersect(new Ray(localOrigin, localDir), raycaster.near, raycaster.far);
  if (!hit) return;
  const distance = hit.t;
  if (!(distance >= raycaster.near && distance <= raycaster.far)) return;

  const indices = geometry.indices;
  const tri = hit.tri; // BVH 回傳重排前的原始三角形索引
  const i0 = indices[tri * 3], i1 = indices[tri * 3 + 1], i2 = indices[tri * 3 + 2];
  const w0 = 1 - hit.u - hit.v, w1 = hit.u, w2 = hit.v;

  // 世界法線 = normalize((W⁻¹)ᵀ · n_local)：column-major A = W⁻¹ 時 (Aᵀ n)_x = col0(A)·n、_y = col1(A)·n、_z = col2(A)·n
  const ln = _localNormal(geometry, i0, i1, i2, w0, w1, w2);
  const e = invWorld.elements;
  let nx = e[0] * ln[0] + e[1] * ln[1] + e[2] * ln[2];
  let ny = e[4] * ln[0] + e[5] * ln[1] + e[6] * ln[2];
  let nz = e[8] * ln[0] + e[9] * ln[1] + e[10] * ln[2];
  let nl = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(nl) || nl < 1e-12) {
    nx = 0; ny = 1; nz = 0; nl = 1;
  }
  nx /= nl; ny /= nl; nz /= nl;
  // 雙面命中：法線一律面向射線
  if (nx * ray.direction.x + ny * ray.direction.y + nz * ray.direction.z > 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }

  let uv = null;
  const uvs = geometry.uvs;
  const vertexCount = geometry.positions.length / 3;
  if (uvs && typeof uvs.length === 'number' && uvs.length === vertexCount * 2) {
    uv = [
      w0 * uvs[i0 * 2] + w1 * uvs[i1 * 2] + w2 * uvs[i2 * 2],
      w0 * uvs[i0 * 2 + 1] + w1 * uvs[i1 * 2 + 1] + w2 * uvs[i2 * 2 + 1],
    ];
  }

  out.push({
    distance,
    point: ray.at(distance),
    normal: new Vec3(nx, ny, nz),
    object,
    faceIndex: tri,
    uv,
    instanceId,
  });
}

function _raycastMesh(mesh, raycaster, out) {
  const geometry = mesh.geometry;
  _validateMeshGeometry(geometry, mesh);
  if (geometry.indices.length === 0) return;
  const bvh = _getGeometryBVH(geometry);
  _intersectGeometry(mesh, geometry, bvh, mesh.matrixWorld, null, raycaster, out);
}

function _raycastInstancedMesh(mesh, raycaster, out) {
  const geometry = mesh.geometry;
  _validateMeshGeometry(geometry, mesh);
  if (geometry.indices.length === 0 || mesh.count === 0) return;
  const bvh = _getGeometryBVH(geometry);
  const instanceMatrix = new Mat4();
  const worldMatrix = new Mat4();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, instanceMatrix);
    worldMatrix.multiplyMatrices(mesh.matrixWorld, instanceMatrix);
    _intersectGeometry(mesh, geometry, bvh, worldMatrix, i, raycaster, out);
  }
}

function _visit(node, recursive, visited, raycaster, out) {
  if (visited.has(node)) return;
  visited.add(node);
  if (node.visible === false) return;
  if (node instanceof InstancedMesh) _raycastInstancedMesh(node, raycaster, out);
  else if (node instanceof Mesh) _raycastMesh(node, raycaster, out);
  if (recursive && Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) _visit(node.children[i], true, visited, raycaster, out);
  }
}

/** 自場景根更新世界矩陣，確保祖先 matrixWorld 最新（無 parent 時等同 object.updateMatrixWorld()） */
function _updateWorld(object) {
  let root = object;
  const seen = new Set();
  while (root.parent instanceof Object3D && !seen.has(root.parent)) {
    seen.add(root.parent);
    root = root.parent;
  }
  root.updateMatrixWorld();
}

function _validateRange(rc) {
  if (typeof rc.near !== 'number' || !Number.isFinite(rc.near) || rc.near < 0) {
    throw new Error(`Axima-RT: Raycaster.near must be a finite number >= 0 (got ${rc.near})`);
  }
  if (typeof rc.far !== 'number' || Number.isNaN(rc.far) || rc.far < 0) {
    throw new Error(`Axima-RT: Raycaster.far must be a number >= 0 or Infinity (got ${rc.far})`);
  }
}

function _validateRay(ray) {
  const o = ray.origin, d = ray.direction;
  if (!Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.z)) {
    throw new Error('Axima-RT: Raycaster.ray.origin must have finite components');
  }
  if (!Number.isFinite(d.x) || !Number.isFinite(d.y) || !Number.isFinite(d.z) || Math.hypot(d.x, d.y, d.z) === 0) {
    throw new Error('Axima-RT: Raycaster.ray.direction must be a non-zero finite vector');
  }
}

export class Raycaster {
  constructor() {
    this.ray = new Ray(new Vec3(), new Vec3(0, 0, -1));
    this.near = 0;
    this.far = Infinity;
  }

  /** origin / direction 接受 Vec3 或 [x,y,z]；direction 不得為零向量並會被正規化 */
  set(origin, direction) {
    const o = _readVec3(origin, 'Raycaster.set origin');
    const d = _readVec3(direction, 'Raycaster.set direction');
    const len = Math.hypot(d.x, d.y, d.z);
    if (!Number.isFinite(len) || len === 0) throw new Error('Axima-RT: Raycaster.set direction must be non-zero');
    this.ray.origin.copy(o);
    this.ray.direction.set(d.x / len, d.y / len, d.z / len);
    return this;
  }

  /** coords 為 NDC { x, y }；以相機 view-projection 反矩陣 unproject 近／遠平面點求方向 */
  setFromCamera(coords, camera) {
    if (!coords || typeof coords !== 'object' || typeof coords.x !== 'number' || typeof coords.y !== 'number' ||
        !Number.isFinite(coords.x) || !Number.isFinite(coords.y)) {
      throw new Error('Axima-RT: Raycaster.setFromCamera coords must be { x, y } with finite numbers');
    }
    if (!camera || typeof camera !== 'object' || typeof camera.updateMatrixWorld !== 'function' ||
        typeof camera.getViewMatrix !== 'function' || typeof camera.getProjectionMatrix !== 'function') {
      throw new Error('Axima-RT: Raycaster.setFromCamera requires a camera with updateMatrixWorld/getViewMatrix/getProjectionMatrix');
    }
    if (camera.parent instanceof Object3D) _updateWorld(camera);
    else camera.updateMatrixWorld();

    const aspect = camera.aspect;
    if (aspect !== undefined && aspect !== null && (typeof aspect !== 'number' || !Number.isFinite(aspect) || aspect <= 0)) {
      throw new Error('Axima-RT: Raycaster.setFromCamera camera.aspect must be a finite number > 0');
    }
    const proj = camera.getProjectionMatrix(aspect ?? null);
    const view = camera.getViewMatrix();
    if (!(proj instanceof Mat4) || !(view instanceof Mat4)) {
      throw new Error('Axima-RT: Raycaster.setFromCamera camera projection/view must return Mat4');
    }
    const viewProj = new Mat4().multiplyMatrices(proj, view);
    const inv = viewProj.clone().invert();
    const nearPoint = inv.transformPoint(new Vec3(coords.x, coords.y, 0));
    const farPoint = inv.transformPoint(new Vec3(coords.x, coords.y, 1));
    if (!Number.isFinite(nearPoint.x) || !Number.isFinite(nearPoint.y) || !Number.isFinite(nearPoint.z) ||
        !Number.isFinite(farPoint.x) || !Number.isFinite(farPoint.y) || !Number.isFinite(farPoint.z)) {
      throw new Error('Axima-RT: Raycaster.setFromCamera unprojected points are non-finite');
    }
    const dir = farPoint.sub(nearPoint);
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (!Number.isFinite(len) || len === 0) throw new Error('Axima-RT: Raycaster.setFromCamera degenerate camera ray');

    let origin;
    if (typeof camera.getWorldPosition === 'function') origin = camera.getWorldPosition(new Vec3());
    else if (camera.matrixWorld instanceof Mat4) {
      const m = camera.matrixWorld.elements;
      origin = new Vec3(m[12], m[13], m[14]);
    }
    if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) {
      throw new Error('Axima-RT: Raycaster.setFromCamera could not determine a finite camera world position');
    }
    this.ray.origin.copy(origin);
    this.ray.direction.set(dir.x / len, dir.y / len, dir.z / len);
    return this;
  }

  /** 對單一物件（含子孫若 recursive）拾取，回傳依 distance 升冪排序的 Hit[] */
  intersectObject(object, recursive = true) {
    if (!(object instanceof Object3D)) throw new Error('Axima-RT: Raycaster.intersectObject requires an Object3D');
    if (typeof recursive !== 'boolean') throw new Error('Axima-RT: Raycaster.intersectObject recursive must be a boolean');
    _validateRange(this);
    _validateRay(this.ray);
    if (this.far < this.near) return [];
    _updateWorld(object);
    const hits = [];
    _visit(object, recursive, new Set(), this, hits);
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  /** 對多個根物件拾取並合併排序（不重複測試同一節點） */
  intersectObjects(objects, recursive = true) {
    if (!Array.isArray(objects)) throw new Error('Axima-RT: Raycaster.intersectObjects requires an array of Object3D');
    if (typeof recursive !== 'boolean') throw new Error('Axima-RT: Raycaster.intersectObjects recursive must be a boolean');
    for (let i = 0; i < objects.length; i++) {
      if (!(objects[i] instanceof Object3D)) throw new Error(`Axima-RT: Raycaster.intersectObjects element ${i} must be an Object3D`);
    }
    _validateRange(this);
    _validateRay(this.ray);
    const hits = [];
    if (objects.length === 0 || this.far < this.near) return hits;
    for (let i = 0; i < objects.length; i++) _updateWorld(objects[i]);
    const visited = new Set();
    for (let i = 0; i < objects.length; i++) _visit(objects[i], recursive, visited, this, hits);
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }
}
