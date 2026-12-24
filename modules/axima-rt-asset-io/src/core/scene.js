// Axima-RT 場景圖：Object3D / Group / Mesh / InstancedMesh / Light / Camera / Scene / Socket 錨定

import { Vec3, Quat, Mat4, AABB, colorFromHex, clamp, degToRad, lerp } from './math.js';

export class Object3D {
  constructor() {
    this.name = '';
    this.parent = null;
    this.children = [];
    this.position = new Vec3();
    this.quaternion = new Quat();
    this.scale = new Vec3(1, 1, 1);
    this.visible = true;
    this.userData = {};
    this.matrix = new Mat4();
    this.matrixWorld = new Mat4();
  }

  add(...objects) {
    for (const o of objects) {
      if (!(o instanceof Object3D)) throw new Error('Axima-RT: Object3D.add() expects Object3D instances');
      if (o === this) throw new Error('Axima-RT: Object3D.add() cannot add an object to itself');
      if (o.parent) o.parent.remove(o);
      o.parent = this;
      this.children.push(o);
    }
    return this;
  }

  remove(object) {
    const i = this.children.indexOf(object);
    if (i >= 0) {
      this.children.splice(i, 1);
      object.parent = null;
    }
    return this;
  }

  clear() {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    return this;
  }

  getObjectByName(name) {
    if (this.name === name) return this;
    for (const c of this.children) {
      const found = c.getObjectByName(name);
      if (found) return found;
    }
    return undefined;
  }

  traverse(fn) {
    fn(this);
    for (const c of this.children) c.traverse(fn);
  }

  traverseVisible(fn) {
    if (!this.visible) return;
    fn(this);
    for (const c of this.children) c.traverseVisible(fn);
  }

  updateMatrix() {
    this.matrix.compose(this.position, this.quaternion, this.scale);
    return this;
  }

  updateMatrixWorld(parentWorld = null) {
    this.updateMatrix();
    // 允許布林 force 參數（與 three.js 相容）；非矩陣參數一律忽略，預設沿用 parent.matrixWorld
    let pw = parentWorld && typeof parentWorld === 'object' && parentWorld.elements ? parentWorld : null;
    if (!pw && this.parent && this.parent.matrixWorld) pw = this.parent.matrixWorld;
    if (pw) this.matrixWorld.multiplyMatrices(pw, this.matrix);
    else this.matrixWorld.copy(this.matrix);
    for (const c of this.children) c.updateMatrixWorld(this.matrixWorld);
    return this;
  }

  getWorldPosition(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(e[12], e[13], e[14]);
  }

  localToWorld(v) { return v.applyMat4(this.matrixWorld); }

  worldToLocal(v) {
    const inv = new Mat4().copy(this.matrixWorld).invert();
    return v.applyMat4(inv);
  }

  /** 預設：局部 +Z 軸指向 target（Camera / Light 覆寫為 -Z） */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'lookAt up'));
    _rotationFromView(m, this.quaternion, true);
    return this;
  }

  addSocket(name, position = new Vec3(), quaternion = new Quat()) {
    if (!name || typeof name !== 'string') throw new Error('Axima-RT: addSocket() requires a name');
    if (this.getSocket(name)) throw new Error(`Axima-RT: socket "${name}" already exists on "${this.name}"`);
    const socket = new Object3D();
    socket.name = name;
    socket.userData.socket = true;
    socket.position.copy(position);
    socket.quaternion.copy(quaternion);
    this.add(socket);
    return socket;
  }

  getSocket(name) {
    let found = null;
    this.traverse((o) => {
      if (!found && o.userData.socket && o.name === name) found = o;
    });
    return found;
  }
}

const _rotM = new Mat4();

function _toVec3(v, label = 'value') {
  if (v && v.isVector3) return v;
  if (Array.isArray(v) || ArrayBuffer.isView(v) || (v && typeof v === 'object' && 'x' in v && 'y' in v && 'z' in v)) {
    return new Vec3(v[0] ?? v.x, v[1] ?? v.y, v[2] ?? v.z);
  }
  throw new Error(`Axima-RT: ${label} must be a Vec3 or [x,y,z]`);
}

/**
 * 由 lookAt(eye, target, up) 的 view matrix 取出旋轉四元數。
 * flipZ=false：相機風格（-Z 指向 target）；flipZ=true：+Z 指向 target。
 */
function _rotationFromView(viewMatrix, quaternion, flipZ) {
  const e = viewMatrix.elements;
  // V 的旋轉部分是 R^T；轉置回來得到 R（欄位：right, up, back）
  _rotM.identity();
  const r = _rotM.elements;
  r[0] = e[0]; r[1] = e[4]; r[2] = e[8];
  r[4] = e[1]; r[5] = e[5]; r[6] = e[9];
  r[8] = e[2]; r[9] = e[6]; r[10] = e[10];
  if (flipZ) {
    // +Z 指向 target：R' = R · rotY(π) → 第一與第三欄取負
    r[0] = -r[0]; r[1] = -r[1]; r[2] = -r[2];
    r[8] = -r[8]; r[9] = -r[9]; r[10] = -r[10];
  }
  quaternion.setFromRotationMatrix(_rotM).normalize();
}

export class Group extends Object3D {
  constructor(name = '') {
    super();
    this.name = name;
  }
}

export class Mesh extends Object3D {
  constructor(geometry, material, options = {}) {
    super();
    if (!geometry) throw new Error('Axima-RT: Mesh requires a geometry');
    this.geometry = geometry;
    this.material = material;
    this.name = options.name ?? '';
    this.castShadow = options.castShadow ?? true;
    this.wind = options.wind ?? false;
    this.water = options.water ?? false;
  }
}

export class InstancedMesh extends Object3D {
  constructor(geometry, material, countOrTransforms, options = {}) {
    super();
    if (!geometry) throw new Error('Axima-RT: InstancedMesh requires a geometry');
    this.geometry = geometry;
    this.material = material;
    this.name = options.name ?? '';
    this.castShadow = options.castShadow ?? true;
    this.wind = options.wind ?? false;
    this.water = options.water ?? false;
    this.instanceMatrix = new Float32Array(0);
    this.count = 0;
    this.bounds = null;
    // 可選：逐實例 seed 覆寫（Uint32Array / 數字陣列）；null 時 renderer 使用 (material.seed + i + 1)
    this.instanceSeeds = null;
    if (Array.isArray(countOrTransforms) || ArrayBuffer.isView(countOrTransforms)) {
      const list = countOrTransforms;
      this.count = list.length;
      this.instanceMatrix = new Float32Array(this.count * 16);
      const m = new Mat4();
      for (let i = 0; i < this.count; i++) this.setMatrixAt(i, list[i], m);
    } else if (Number.isInteger(countOrTransforms) && countOrTransforms >= 0) {
      this.count = countOrTransforms;
      this.instanceMatrix = new Float32Array(this.count * 16);
      for (let i = 0; i < this.count; i++) {
        this.instanceMatrix.set(IDENTITY_ELEMENTS, i * 16);
      }
    } else {
      throw new Error('Axima-RT: InstancedMesh requires a count or an array of transforms');
    }
  }

  setMatrixAt(index, matrix, scratch = null) {
    if (index < 0 || index >= this.count) throw new Error(`Axima-RT: InstancedMesh.setMatrixAt index ${index} out of range [0, ${this.count})`);
    const m = scratch ?? new Mat4();
    if (matrix instanceof Mat4) {
      this.instanceMatrix.set(matrix.elements, index * 16);
    } else if (matrix && typeof matrix === 'object') {
      const p = matrix.position ?? _zeroVec;
      const q = matrix.quaternion ?? _identityQuat;
      const s = matrix.scale ?? _oneVec;
      m.compose(p, q, s);
      this.instanceMatrix.set(m.elements, index * 16);
    } else {
      throw new Error('Axima-RT: InstancedMesh.setMatrixAt expects Mat4 or {position, quaternion, scale}');
    }
    return this;
  }

  getMatrixAt(index, target = new Mat4()) {
    if (index < 0 || index >= this.count) throw new Error(`Axima-RT: InstancedMesh.getMatrixAt index ${index} out of range [0, ${this.count})`);
    target.elements.set(this.instanceMatrix.subarray(index * 16, index * 16 + 16));
    return target;
  }

  setTransformAt(index, position, quaternion, scale) {
    return this.setMatrixAt(index, { position, quaternion, scale });
  }

  /** 設定逐實例 seed（長度必須等於 count；0 會被視為 1） */
  setSeeds(seeds) {
    if (!seeds || seeds.length !== this.count) throw new Error(`Axima-RT: InstancedMesh.setSeeds expects ${this.count} seeds`);
    const out = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const v = seeds[i];
      if (!Number.isInteger(v) || v < 0) throw new Error(`Axima-RT: InstancedMesh.setSeeds[${i}] must be a non-negative integer`);
      out[i] = v === 0 ? 1 : v >>> 0;
    }
    this.instanceSeeds = out;
    return this;
  }

  /** 計算所有實例（含自身世界矩陣）的聯集 AABB（世界空間） */
  computeBounds() {
    const geoBounds = this.geometry.computeBounds ? this.geometry.computeBounds() : this.geometry.bounds;
    if (!geoBounds) throw new Error('Axima-RT: InstancedMesh.computeBounds geometry has no bounds');
    let root = this;
    while (root.parent) root = root.parent;
    root.updateMatrixWorld();
    const out = new AABB();
    const m = new Mat4();
    const local = new AABB();
    for (let i = 0; i < this.count; i++) {
      m.elements.set(this.instanceMatrix.subarray(i * 16, i * 16 + 16));
      m.premultiply(this.matrixWorld);
      local.copy(geoBounds).transform(m);
      out.expandByAABB(local);
    }
    this.bounds = out;
    return out;
  }
}

const IDENTITY_ELEMENTS = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const _zeroVec = new Vec3(0, 0, 0);
const _oneVec = new Vec3(1, 1, 1);
const _identityQuat = new Quat();

export const LIGHT_TYPES = Object.freeze({ directional: 0, point: 1, spot: 2 });

export class Light extends Object3D {
  constructor(type = 'point', params = {}) {
    super();
    if (!Object.prototype.hasOwnProperty.call(LIGHT_TYPES, type)) throw new Error(`Axima-RT: unknown light type "${type}"`);
    this.type = type;
    this.name = params.name ?? type;
    const colorParam = params.color ?? 0xffffff;
    if (Array.isArray(colorParam) || ArrayBuffer.isView(colorParam)) {
      if (colorParam.length < 3 || !Number.isFinite(colorParam[0]) || !Number.isFinite(colorParam[1]) || !Number.isFinite(colorParam[2]) || colorParam[0] < 0 || colorParam[1] < 0 || colorParam[2] < 0) {
        throw new Error('Axima-RT: Light color array must be 3 finite non-negative linear RGB components');
      }
      this.color = new Vec3(colorParam[0], colorParam[1], colorParam[2]);
    } else {
      if (typeof colorParam !== 'number' || !Number.isInteger(colorParam) || colorParam < 0 || colorParam > 0xffffff) {
        throw new Error('Axima-RT: Light color must be an sRGB hex integer 0xRRGGBB or a linear [r,g,b] array');
      }
      this.color = new Vec3(...colorFromHex(colorParam));
    }
    this.intensity = params.intensity ?? 1;
    if (typeof this.intensity !== 'number' || !Number.isFinite(this.intensity) || this.intensity < 0) throw new Error('Axima-RT: Light intensity must be a finite number >= 0');
    this.range = params.range ?? 0;
    if (typeof this.range !== 'number' || !Number.isFinite(this.range)) throw new Error('Axima-RT: Light range must be a finite number');
    this.angle = params.angle ?? 30; // 度，spot 半角
    if (typeof this.angle !== 'number' || !Number.isFinite(this.angle)) throw new Error('Axima-RT: Light angle must be a finite number');
    const penumbra = params.penumbra ?? 0.3;
    if (typeof penumbra !== 'number' || !Number.isFinite(penumbra)) throw new Error('Axima-RT: Light penumbra must be a finite number');
    this.penumbra = clamp(penumbra, 0, 1);
    this.sourceRadius = params.sourceRadius ?? 0;
    if (typeof this.sourceRadius !== 'number' || !Number.isFinite(this.sourceRadius) || this.sourceRadius < 0) throw new Error('Axima-RT: Light sourceRadius must be a finite number >= 0');
    this.castShadow = params.castShadow ?? true;
    if (typeof this.castShadow !== 'boolean') throw new Error('Axima-RT: Light castShadow must be a boolean');
    if (type === 'spot' && (this.angle <= 0 || this.angle >= 89.9)) throw new Error('Axima-RT: spot light angle must be in (0, 90) degrees');
    if (params.position) {
      if (Array.isArray(params.position)) this.position.set(params.position[0], params.position[1], params.position[2]);
      else this.position.copy(params.position);
    }
    if (params.target) this.lookAt(params.target);
  }

  /** 設定光行進方向（局部 -Z 對齊 dir） */
  setDirection(dir) {
    const d = _toVec3(dir, 'Light.setDirection direction').clone();
    if (d.lengthSq() < 1e-12) throw new Error('Axima-RT: Light.setDirection direction is zero');
    d.normalize();
    const m = new Mat4().lookAt(this.position, this.position.clone().add(d), new Vec3(0, 1, 0));
    _rotationFromView(m, this.quaternion, false);
    if (Math.abs(d.y) > 0.999) {
      // 垂直方向時 up 退化，改用 -Z 為 up 重建
      const up = new Vec3(0, 0, d.y > 0 ? -1 : 1);
      const zAxis = d.clone().negate(); // 局部 +Z = -dir
      const xAxis = new Vec3().crossVectors(up, zAxis).normalize();
      const yAxis = new Vec3().crossVectors(zAxis, xAxis);
      const rot = new Mat4().set(
        xAxis.x, yAxis.x, zAxis.x, 0,
        xAxis.y, yAxis.y, zAxis.y, 0,
        xAxis.z, yAxis.z, zAxis.z, 0,
        0, 0, 0, 1,
      );
      this.quaternion.setFromRotationMatrix(rot).normalize();
    }
    return this;
  }

  /** 光線由自身位置指向 target（局部座標系；建議燈光直接掛在 scene 根） */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'Light.lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'Light.lookAt up'));
    _rotationFromView(m, this.quaternion, false);
    return this;
  }

  getDirection(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(-e[8], -e[9], -e[10]).normalize();
  }
}

export class Camera extends Object3D {
  constructor(params = {}) {
    super();
    this.fov = params.fov ?? 45;
    this.near = params.near ?? 0.05;
    this.far = params.far ?? 1000;
    this.aspect = params.aspect ?? 1;
    this.aperture = params.aperture ?? 0;
    this.focusDistance = params.focusDistance ?? 0;
    this.autoFocus = params.autoFocus ?? true;
    this.name = params.name ?? 'camera';
    if (!(this.fov > 0 && this.fov < 179)) throw new Error('Axima-RT: Camera fov must be in (0, 179) degrees');
    if (!(this.near > 0)) throw new Error('Axima-RT: Camera near must be > 0');
    if (!(this.far > this.near)) throw new Error('Axima-RT: Camera far must be > near');
    if (params.position) {
      if (Array.isArray(params.position)) this.position.set(params.position[0], params.position[1], params.position[2]);
      else this.position.copy(params.position);
    }
    if (params.target) this.lookAt(params.target);
  }

  setPosition(x, y, z) { this.position.set(x, y, z); return this; }

  /** 相機局部 -Z 指向 target */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'Camera.lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'Camera.lookAt up'));
    _rotationFromView(m, this.quaternion, false);
    return this;
  }

  getWorldDirection(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(-e[8], -e[9], -e[10]).normalize();
  }

  getViewMatrix(out = new Mat4()) {
    return out.copy(this.matrixWorld).invert();
  }

  getProjectionMatrix(aspectOverride = null, out = new Mat4()) {
    const aspect = aspectOverride ?? this.aspect;
    return out.perspective(degToRad(this.fov), aspect, this.near, this.far);
  }
}

export class Scene extends Object3D {
  constructor() {
    super();
    this.isScene = true;
    this.name = 'scene';
  }

  /** 場景內所有可見 Mesh/InstancedMesh 的世界 AABB */
  computeBounds() {
    this.updateMatrixWorld();
    const out = new AABB();
    const local = new AABB();
    this.traverseVisible((o) => {
      if (o instanceof InstancedMesh) {
        if (o.count === 0) return;
        const b = o.computeBounds();
        out.expandByAABB(b);
      } else if (o instanceof Mesh) {
        const gb = o.geometry.computeBounds ? o.geometry.computeBounds() : o.geometry.bounds;
        if (!gb) return;
        local.copy(gb).transform(o.matrixWorld);
        out.expandByAABB(local);
      }
    });
    return out;
  }
}

/**
 * 將 child 錨定到 socketOwner 的具名 socket。
 * preserveWorld=false（預設）：child 的局部變換重置為 identity，直接繼承 socket 世界變換。
 * preserveWorld=true：維持 child 目前的世界變換。
 */
export function attachToSocket(socketOwner, socketName, child, { preserveWorld = false } = {}) {
  if (!(socketOwner instanceof Object3D)) throw new Error('Axima-RT: attachToSocket socketOwner must be an Object3D');
  if (!(child instanceof Object3D)) throw new Error('Axima-RT: attachToSocket child must be an Object3D');
  const socket = socketOwner.getSocket(socketName);
  if (!socket) throw new Error(`Axima-RT: socket "${socketName}" not found on "${socketOwner.name || socketOwner.constructor.name}"`);

  if (preserveWorld) {
    // 先確保 socket 的世界矩陣最新
    let root = socketOwner;
    while (root.parent) root = root.parent;
    root.updateMatrixWorld();
    const childWorld = new Mat4();
    if (child.parent) {
      let croot = child;
      while (croot.parent) croot = croot.parent;
      croot.updateMatrixWorld();
      childWorld.copy(child.matrixWorld);
    } else {
      childWorld.compose(child.position, child.quaternion, child.scale);
    }
    socket.add(child);
    const local = new Mat4().copy(socket.matrixWorld).invert().multiply(childWorld);
    local.decompose(child.position, child.quaternion, child.scale);
  } else {
    socket.add(child);
    child.position.set(0, 0, 0);
    child.quaternion.identity();
    child.scale.set(1, 1, 1);
  }
  return child;
}

/** 線性插值球面座標相機輔助（範例切換視角用） */
export function lerpCameraPose(camera, from, to, t) {
  camera.position.set(lerp(from.position[0], to.position[0], t), lerp(from.position[1], to.position[1], t), lerp(from.position[2], to.position[2], t));
  camera.lookAt(new Vec3(lerp(from.target[0], to.target[0], t), lerp(from.target[1], to.target[1], t), lerp(from.target[2], to.target[2], t)));
  return camera;
}
