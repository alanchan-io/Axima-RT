// Axima-RT CPU 蒙皮（Linear Blend Skinning）與 morph target 套用（對應 AGENTS.md §10 skinning.js）

import { Object3D, Mesh } from './scene.js';
import { Mat4, Vec3, AABB, computeNormals } from './math.js';

function _isNumericArray(v) {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}

function _checkArrayLike(data, label, { length = null, minLength = null } = {}) {
  if (!_isNumericArray(data)) throw new Error(`Axima-RT: ${label} must be a Float32Array or numeric array`);
  if (length !== null && data.length !== length) {
    throw new Error(`Axima-RT: ${label} length ${data.length} must equal ${length}`);
  }
  if (minLength !== null && data.length < minLength) {
    throw new Error(`Axima-RT: ${label} length ${data.length} must be >= ${minLength}`);
  }
  return data;
}

function _validateNumericArray(data, label, opts = {}) {
  _checkArrayLike(data, label, opts);
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Axima-RT: ${label}[${i}] must be a finite number`);
    }
  }
  return data;
}

function _copyFloat32(data, label, opts = {}) {
  _validateNumericArray(data, label, opts);
  return new Float32Array(data);
}

/** 驗證 geometry.positions / geometry.normals 並回傳 float 數量（= vertexCount * 3） */
function _validateGeometryArrays(geometry, label) {
  if (!geometry || typeof geometry !== 'object') throw new Error(`Axima-RT: ${label} requires a geometry`);
  const positions = geometry.positions;
  if (!_isNumericArray(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error(`Axima-RT: ${label} geometry.positions must be a non-empty numeric array with length a multiple of 3`);
  }
  _validateNumericArray(positions, `${label} geometry.positions`);
  if (geometry.normals !== undefined && geometry.normals !== null) {
    _validateNumericArray(geometry.normals, `${label} geometry.normals`, { length: positions.length });
  }
  return positions.length;
}

/** 複製並驗證 morphTargets：每項為 { positions?: Float32Array, normals?: Float32Array } */
function _copyMorphTargets(targets, floatCount, label) {
  if (targets === undefined || targets === null) return [];
  if (!Array.isArray(targets)) throw new Error(`Axima-RT: ${label} morphTargets must be an array`);
  const out = [];
  for (let k = 0; k < targets.length; k++) {
    const t = targets[k];
    if (!t || typeof t !== 'object') throw new Error(`Axima-RT: ${label} morphTargets[${k}] must be an object`);
    const hasPos = t.positions !== undefined && t.positions !== null;
    const hasNrm = t.normals !== undefined && t.normals !== null;
    if (!hasPos && !hasNrm) throw new Error(`Axima-RT: ${label} morphTargets[${k}] must provide positions and/or normals`);
    const copy = {};
    if (hasPos) copy.positions = _copyFloat32(t.positions, `${label} morphTargets[${k}].positions`, { length: floatCount });
    if (hasNrm) copy.normals = _copyFloat32(t.normals, `${label} morphTargets[${k}].normals`, { length: floatCount });
    out.push(copy);
  }
  return out;
}

/** 確保 geometry.normals 為可寫入的等長陣列（既有陣列則原地寫入） */
function _ensureNormalArray(geometry, floatCount) {
  let normals = geometry.normals;
  if (!_isNumericArray(normals) || normals.length !== floatCount) {
    normals = new Float32Array(floatCount);
    geometry.normals = normals;
  }
  return normals;
}

/** restNormals 為 null 時由目前 positions 重算法線 */
function _computeGeometryNormals(geometry) {
  const positions = geometry.positions;
  if (typeof geometry.computeNormals === 'function') {
    const result = geometry.computeNormals();
    if (result && result.length === positions.length) {
      geometry.normals = result;
      return;
    }
    if (!geometry.normals || geometry.normals.length !== positions.length) {
      throw new Error('Axima-RT: geometry.computeNormals() did not produce normals');
    }
    return;
  }
  if (!geometry.indices || !_isNumericArray(geometry.indices) || geometry.indices.length % 3 !== 0) {
    throw new Error('Axima-RT: cannot compute geometry normals without valid geometry.indices');
  }
  geometry.normals = computeNormals(positions, geometry.indices);
}

/** geometry.computeBounds() 會快取；先清掉 bounds 再重算，並遞增 version 使 Raycaster BVH 快取失效 */
function _recomputeBounds(geometry) {
  geometry.version = (geometry.version || 0) + 1;
  geometry.bounds = null;
  if (typeof geometry.computeBounds === 'function') {
    geometry.computeBounds();
    return;
  }
  const p = geometry.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  geometry.bounds = new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
}

/** 寫入正規化後的法線；長度趨近 0 或非有限時退回 (0, 1, 0) */
function _writeNormalizedNormal(out, i3, x, y, z) {
  const l = Math.hypot(x, y, z);
  if (Number.isFinite(l) && l > 1e-12) {
    out[i3] = x / l;
    out[i3 + 1] = y / l;
    out[i3 + 2] = z / l;
  } else {
    out[i3] = 0;
    out[i3 + 1] = 1;
    out[i3 + 2] = 0;
  }
}

export class Bone extends Object3D {
  constructor(name = '') {
    super();
    if (typeof name !== 'string') throw new Error('Axima-RT: Bone name must be a string');
    this.name = name;
    this.isBone = true;
  }
}

export class SkinnedMesh extends Mesh {
  constructor(geometry, material, {
    name = 'skinned_mesh',
    bones = [],
    inverseBindMatrices,
    skinIndices,
    skinWeights,
    bindMatrixInverse,
    morphTargets = [],
    morphWeights = null,
  } = {}) {
    super(geometry, material, { name });
    const floatCount = _validateGeometryArrays(geometry, 'SkinnedMesh');
    const vertexCount = floatCount / 3;

    if (!Array.isArray(bones)) throw new Error('Axima-RT: SkinnedMesh bones must be an array of Bone');
    if (bones.length === 0) throw new Error('Axima-RT: SkinnedMesh requires at least one bone');
    for (let i = 0; i < bones.length; i++) {
      if (!(bones[i] instanceof Object3D)) throw new Error(`Axima-RT: SkinnedMesh bones[${i}] must be a Bone (Object3D)`);
    }
    const boneCount = bones.length;
    if (inverseBindMatrices === undefined || inverseBindMatrices === null) {
      throw new Error(`Axima-RT: SkinnedMesh requires inverseBindMatrices (length >= ${boneCount * 16})`);
    }
    const ibm = _copyFloat32(inverseBindMatrices, 'SkinnedMesh inverseBindMatrices', { minLength: boneCount * 16 });

    const quadCount = vertexCount * 4;
    _checkArrayLike(skinIndices, 'SkinnedMesh skinIndices', { length: quadCount });
    const indicesOut = skinIndices instanceof Uint16Array ? new Uint16Array(quadCount) : new Uint32Array(quadCount);
    for (let i = 0; i < quadCount; i++) {
      const idx = skinIndices[i];
      if (!Number.isInteger(idx) || idx < 0) throw new Error(`Axima-RT: SkinnedMesh skinIndices[${i}] must be a non-negative integer`);
      if (idx >= boneCount) throw new Error(`Axima-RT: SkinnedMesh skinIndices[${i}] = ${idx} out of range [0, ${boneCount})`);
      indicesOut[i] = idx;
    }

    _validateNumericArray(skinWeights, 'SkinnedMesh skinWeights', { length: quadCount });
    const weightsOut = new Float32Array(quadCount);
    for (let v = 0; v < vertexCount; v++) {
      const o = v * 4;
      let w0 = skinWeights[o], w1 = skinWeights[o + 1], w2 = skinWeights[o + 2], w3 = skinWeights[o + 3];
      if (w0 < 0 || w1 < 0 || w2 < 0 || w3 < 0) {
        throw new Error(`Axima-RT: SkinnedMesh skinWeights[${o}..${o + 3}] must be >= 0`);
      }
      const sum = w0 + w1 + w2 + w3;
      if (sum > 0) {
        w0 /= sum; w1 /= sum; w2 /= sum; w3 /= sum;
      } else {
        // 全 0 權重視為綁定到第一關節
        w0 = 1; w1 = 0; w2 = 0; w3 = 0;
      }
      weightsOut[o] = w0;
      weightsOut[o + 1] = w1;
      weightsOut[o + 2] = w2;
      weightsOut[o + 3] = w3;
    }

    if (bindMatrixInverse !== undefined && bindMatrixInverse !== null && !(bindMatrixInverse instanceof Mat4)) {
      throw new Error('Axima-RT: SkinnedMesh bindMatrixInverse must be a Mat4');
    }

    this.isSkinnedMesh = true;
    this.bones = bones.slice();
    this.inverseBindMatrices = ibm;
    this.skinIndices = indicesOut;
    this.skinWeights = weightsOut;
    this.bindMatrixInverse = bindMatrixInverse ? bindMatrixInverse.clone() : new Mat4();
    this.restPositions = new Float32Array(geometry.positions);
    this.restNormals = geometry.normals !== undefined && geometry.normals !== null ? new Float32Array(geometry.normals) : null;
    this.morphTargets = _copyMorphTargets(morphTargets, floatCount, 'SkinnedMesh');
    if (morphWeights === undefined || morphWeights === null) {
      this.morphWeights = null;
    } else {
      this.morphWeights = _copyFloat32(morphWeights, 'SkinnedMesh morphWeights');
    }
  }

  /**
   * CPU Linear Blend Skinning：呼叫前需先對場景根節點執行 updateMatrixWorld()。
   * 關節矩陣 J_k = bindMatrixInverse · bones[k].matrixWorld · inverseBindMatrices[k]（Mat4.multiply 為 this · m）。
   * 若設有 morphTargets/morphWeights，先求 base = rest + Σ w_k · delta_k，再以 4 關節加權混合。
   */
  updateSkin() {
    const geo = this.geometry;
    if (!geo || typeof geo !== 'object') throw new Error('Axima-RT: SkinnedMesh.updateSkin requires a geometry');
    const positions = geo.positions;
    const rest = this.restPositions;
    if (!_isNumericArray(positions) || !_isNumericArray(rest) || rest.length !== positions.length || positions.length === 0 || positions.length % 3 !== 0) {
      throw new Error('Axima-RT: SkinnedMesh.updateSkin geometry.positions no longer matches restPositions');
    }
    const floatCount = positions.length;
    const vertexCount = floatCount / 3;
    const quadCount = vertexCount * 4;

    const bones = this.bones;
    const boneCount = Array.isArray(bones) ? bones.length : 0;
    if (boneCount === 0) throw new Error('Axima-RT: SkinnedMesh.updateSkin requires at least one bone');
    if (!(this.bindMatrixInverse instanceof Mat4)) throw new Error('Axima-RT: SkinnedMesh.bindMatrixInverse must be a Mat4');
    const ibm = this.inverseBindMatrices;
    if (!_isNumericArray(ibm) || ibm.length < boneCount * 16) {
      throw new Error(`Axima-RT: SkinnedMesh.inverseBindMatrices length must be >= ${boneCount * 16}`);
    }
    const indices = this.skinIndices;
    const weights = this.skinWeights;
    if (!_isNumericArray(indices) || indices.length !== quadCount) {
      throw new Error(`Axima-RT: SkinnedMesh.skinIndices length must equal ${quadCount}`);
    }
    if (!_isNumericArray(weights) || weights.length !== quadCount) {
      throw new Error(`Axima-RT: SkinnedMesh.skinWeights length must equal ${quadCount}`);
    }

    // 預先計算每個關節的 jointMatrix（column-major）
    const jointMats = new Float32Array(boneCount * 16);
    const m = new Mat4();
    const ibmMat = new Mat4();
    for (let k = 0; k < boneCount; k++) {
      const bone = bones[k];
      if (!(bone instanceof Object3D) || !(bone.matrixWorld instanceof Mat4)) {
        throw new Error(`Axima-RT: SkinnedMesh bones[${k}] must be a Bone (Object3D)`);
      }
      m.copy(this.bindMatrixInverse).multiply(bone.matrixWorld).multiply(ibmMat.fromArray(ibm, k * 16));
      jointMats.set(m.elements, k * 16);
    }

    // morph：僅收集權重非 0 的 delta
    const morphTargets = this.morphTargets;
    if (!Array.isArray(morphTargets)) throw new Error('Axima-RT: SkinnedMesh.morphTargets must be an array');
    const morphWeights = this.morphWeights;
    if (morphWeights !== null && morphWeights !== undefined && !_isNumericArray(morphWeights)) {
      throw new Error('Axima-RT: SkinnedMesh.morphWeights must be a Float32Array or numeric array');
    }
    const hasNormals = this.restNormals !== null && this.restNormals !== undefined;
    const restN = hasNormals ? this.restNormals : null;
    if (hasNormals && (!_isNumericArray(restN) || restN.length !== floatCount)) {
      throw new Error('Axima-RT: SkinnedMesh.restNormals length does not match restPositions');
    }
    const posDeltas = [];
    const nrmDeltas = [];
    for (let k = 0; k < morphTargets.length; k++) {
      const target = morphTargets[k];
      if (!target || typeof target !== 'object') throw new Error(`Axima-RT: SkinnedMesh.morphTargets[${k}] must be an object`);
      let w = 0;
      if (morphWeights !== null && morphWeights !== undefined && k < morphWeights.length) {
        w = morphWeights[k];
        if (typeof w !== 'number' || !Number.isFinite(w)) throw new Error(`Axima-RT: SkinnedMesh.morphWeights[${k}] must be a finite number`);
      }
      if (w === 0) continue;
      if (target.positions !== undefined && target.positions !== null) {
        if (!_isNumericArray(target.positions) || target.positions.length !== floatCount) {
          throw new Error(`Axima-RT: SkinnedMesh.morphTargets[${k}].positions length must equal ${floatCount}`);
        }
        posDeltas.push({ data: target.positions, weight: w });
      }
      if (hasNormals && target.normals !== undefined && target.normals !== null) {
        if (!_isNumericArray(target.normals) || target.normals.length !== floatCount) {
          throw new Error(`Axima-RT: SkinnedMesh.morphTargets[${k}].normals length must equal ${floatCount}`);
        }
        nrmDeltas.push({ data: target.normals, weight: w });
      }
    }

    const normals = hasNormals ? _ensureNormalArray(geo, floatCount) : null;
    const posDeltaCount = posDeltas.length;
    const nrmDeltaCount = nrmDeltas.length;

    for (let v = 0; v < vertexCount; v++) {
      const i3 = v * 3;
      // base position / normal（rest + morph）
      let bx = rest[i3], by = rest[i3 + 1], bz = rest[i3 + 2];
      for (let d = 0; d < posDeltaCount; d++) {
        const dp = posDeltas[d].data, dw = posDeltas[d].weight;
        bx += dp[i3] * dw;
        by += dp[i3 + 1] * dw;
        bz += dp[i3 + 2] * dw;
      }
      let baseNx = 0, baseNy = 0, baseNz = 0;
      if (hasNormals) {
        baseNx = restN[i3]; baseNy = restN[i3 + 1]; baseNz = restN[i3 + 2];
        for (let d = 0; d < nrmDeltaCount; d++) {
          const dn = nrmDeltas[d].data, dw = nrmDeltas[d].weight;
          baseNx += dn[i3] * dw;
          baseNy += dn[i3 + 1] * dw;
          baseNz += dn[i3 + 2] * dw;
        }
      }

      // 4 關節加權混合：位置以完整仿射矩陣，法線以上 3×3 線性部分加權累積
      const o = v * 4;
      let px = 0, py = 0, pz = 0;
      let l00 = 0, l01 = 0, l02 = 0;
      let l10 = 0, l11 = 0, l12 = 0;
      let l20 = 0, l21 = 0, l22 = 0;
      for (let j = 0; j < 4; j++) {
        const w = weights[o + j];
        if (w === 0) continue;
        const jIdx = indices[o + j];
        if (!(jIdx >= 0 && jIdx < boneCount)) {
          throw new Error(`Axima-RT: SkinnedMesh skinIndices[${o + j}] = ${jIdx} out of range [0, ${boneCount})`);
        }
        const jo = jIdx * 16;
        const e0 = jointMats[jo], e1 = jointMats[jo + 1], e2 = jointMats[jo + 2];
        const e4 = jointMats[jo + 4], e5 = jointMats[jo + 5], e6 = jointMats[jo + 6];
        const e8 = jointMats[jo + 8], e9 = jointMats[jo + 9], e10 = jointMats[jo + 10];
        px += w * (e0 * bx + e4 * by + e8 * bz + jointMats[jo + 12]);
        py += w * (e1 * bx + e5 * by + e9 * bz + jointMats[jo + 13]);
        pz += w * (e2 * bx + e6 * by + e10 * bz + jointMats[jo + 14]);
        if (hasNormals) {
          l00 += w * e0; l01 += w * e4; l02 += w * e8;
          l10 += w * e1; l11 += w * e5; l12 += w * e9;
          l20 += w * e2; l21 += w * e6; l22 += w * e10;
        }
      }
      positions[i3] = px;
      positions[i3 + 1] = py;
      positions[i3 + 2] = pz;
      if (hasNormals) {
        const tx = l00 * baseNx + l01 * baseNy + l02 * baseNz;
        const ty = l10 * baseNx + l11 * baseNy + l12 * baseNz;
        const tz = l20 * baseNx + l21 * baseNy + l22 * baseNz;
        _writeNormalizedNormal(normals, i3, tx, ty, tz);
      }
    }

    if (!hasNormals) _computeGeometryNormals(geo);
    _recomputeBounds(geo);
    return this;
  }
}

/**
 * 對一般 Mesh 套用 morph targets：geometry.positions = rest + Σ w_k · delta_k（normals 同理後 normalize）。
 * 首次呼叫時把 rest pose 存於 mesh.restPositions / mesh.restNormals；缺少的權重視為 0。
 */
export function applyMorphTargets(mesh) {
  if (!mesh || typeof mesh !== 'object' || !mesh.geometry) {
    throw new Error('Axima-RT: applyMorphTargets requires a mesh with geometry');
  }
  const geometry = mesh.geometry;
  const positions = geometry.positions;
  if (!_isNumericArray(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error('Axima-RT: applyMorphTargets geometry.positions must be a non-empty numeric array with length a multiple of 3');
  }
  const floatCount = positions.length;
  const vertexCount = floatCount / 3;
  const targets = mesh.morphTargets;
  if (!Array.isArray(targets)) throw new Error('Axima-RT: applyMorphTargets requires mesh.morphTargets to be an array');

  if (!mesh.restPositions) {
    _validateNumericArray(positions, 'applyMorphTargets geometry.positions');
    if (geometry.normals !== undefined && geometry.normals !== null) {
      _validateNumericArray(geometry.normals, 'applyMorphTargets geometry.normals', { length: floatCount });
    }
    mesh.restPositions = new Float32Array(positions);
    mesh.restNormals = geometry.normals !== undefined && geometry.normals !== null ? new Float32Array(geometry.normals) : null;
  }
  const restPos = mesh.restPositions;
  if (mesh.restNormals === undefined) mesh.restNormals = null;
  const restN = mesh.restNormals;
  if (!(restPos instanceof Float32Array) || restPos.length !== floatCount) {
    throw new Error('Axima-RT: applyMorphTargets mesh.restPositions length does not match geometry.positions');
  }
  if (restN !== null && (!(restN instanceof Float32Array) || restN.length !== floatCount)) {
    throw new Error('Axima-RT: applyMorphTargets mesh.restNormals length does not match geometry.positions');
  }

  const weightsSrc = mesh.morphWeights;
  if (weightsSrc !== undefined && weightsSrc !== null && !_isNumericArray(weightsSrc)) {
    throw new Error('Axima-RT: applyMorphTargets mesh.morphWeights must be a Float32Array or numeric array');
  }
  const weightCount = weightsSrc ? weightsSrc.length : 0;
  const posDeltas = [];
  const nrmDeltas = [];
  for (let k = 0; k < targets.length; k++) {
    const t = targets[k];
    if (!t || typeof t !== 'object') throw new Error(`Axima-RT: applyMorphTargets mesh.morphTargets[${k}] must be an object`);
    const hasPos = t.positions !== undefined && t.positions !== null;
    const hasNrm = t.normals !== undefined && t.normals !== null;
    if (!hasPos && !hasNrm) throw new Error(`Axima-RT: applyMorphTargets mesh.morphTargets[${k}] must contain positions and/or normals`);
    let w = 0;
    if (k < weightCount) {
      w = weightsSrc[k];
      if (typeof w !== 'number' || !Number.isFinite(w)) throw new Error(`Axima-RT: applyMorphTargets mesh.morphWeights[${k}] must be a finite number`);
    }
    if (hasPos) {
      _validateNumericArray(t.positions, `applyMorphTargets mesh.morphTargets[${k}].positions`, { length: floatCount });
      if (w !== 0) posDeltas.push({ data: t.positions, weight: w });
    }
    if (hasNrm) {
      _validateNumericArray(t.normals, `applyMorphTargets mesh.morphTargets[${k}].normals`, { length: floatCount });
      if (w !== 0 && restN !== null) nrmDeltas.push({ data: t.normals, weight: w });
    }
  }

  const posDeltaCount = posDeltas.length;
  for (let v = 0; v < vertexCount; v++) {
    const i3 = v * 3;
    let px = restPos[i3], py = restPos[i3 + 1], pz = restPos[i3 + 2];
    for (let d = 0; d < posDeltaCount; d++) {
      const dp = posDeltas[d].data, dw = posDeltas[d].weight;
      px += dp[i3] * dw;
      py += dp[i3 + 1] * dw;
      pz += dp[i3 + 2] * dw;
    }
    positions[i3] = px;
    positions[i3 + 1] = py;
    positions[i3 + 2] = pz;
  }

  if (restN !== null) {
    const normals = _ensureNormalArray(geometry, floatCount);
    const nrmDeltaCount = nrmDeltas.length;
    for (let v = 0; v < vertexCount; v++) {
      const i3 = v * 3;
      let nx = restN[i3], ny = restN[i3 + 1], nz = restN[i3 + 2];
      for (let d = 0; d < nrmDeltaCount; d++) {
        const dn = nrmDeltas[d].data, dw = nrmDeltas[d].weight;
        nx += dn[i3] * dw;
        ny += dn[i3 + 1] * dw;
        nz += dn[i3 + 2] * dw;
      }
      _writeNormalizedNormal(normals, i3, nx, ny, nz);
    }
  }

  _recomputeBounds(geometry);
  return mesh;
}
