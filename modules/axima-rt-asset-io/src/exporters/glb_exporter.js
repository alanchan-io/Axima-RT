// Axima-RT GLB 2.0 匯出器：場景圖 → 單一二進位 glTF（契約見 AGENTS.md §10 exporters、§12）

import { computeNormals } from '../core/math.js';
import { Object3D, Mesh, InstancedMesh, Light } from '../core/scene.js';
import { AnimationClip } from '../core/animation.js';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENT_FLOAT = 5126;
const COMPONENT_UNSIGNED_SHORT = 5123;
const COMPONENT_UNSIGNED_INT = 5125;

const DEG2RAD = Math.PI / 180;

function _isNumericArray(value) {
  return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
}

function _finiteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Axima-RT: exportGLB ${label} must be a finite number`);
  }
  return value;
}

function _readVec3(value, label) {
  if (value && typeof value === 'object' && typeof value.x === 'number') {
    return [_finiteNumber(value.x, `${label}.x`), _finiteNumber(value.y, `${label}.y`), _finiteNumber(value.z, `${label}.z`)];
  }
  if (_isNumericArray(value) && value.length >= 3) {
    return [_finiteNumber(value[0], `${label}[0]`), _finiteNumber(value[1], `${label}[1]`), _finiteNumber(value[2], `${label}[2]`)];
  }
  throw new Error(`Axima-RT: exportGLB ${label} must be a Vec3 or [x, y, z]`);
}

function _normalizeQuat(x, y, z, w, label) {
  const len = Math.hypot(x, y, z, w);
  if (!Number.isFinite(len) || !(len > 1e-12)) {
    throw new Error(`Axima-RT: exportGLB ${label} quaternion has zero or non-finite length`);
  }
  return [x / len, y / len, z / len, w / len];
}

function _objectLabel(obj) {
  return typeof obj.name === 'string' && obj.name.length > 0 ? `node "${obj.name}"` : 'node';
}

/** 寫入非預設的 TRS（translation / rotation / scale）；回傳是否寫入任何欄位 */
function _writeTRS(node, obj) {
  const label = _objectLabel(obj);
  const p = obj.position;
  const q = obj.quaternion;
  const s = obj.scale;
  if (!p || !q || !s) throw new Error(`Axima-RT: exportGLB ${label} is missing position/quaternion/scale`);
  const pos = _readVec3(p, `${label} position`);
  const scale = _readVec3(s, `${label} scale`);
  const qx = _finiteNumber(q.x, `${label} quaternion.x`);
  const qy = _finiteNumber(q.y, `${label} quaternion.y`);
  const qz = _finiteNumber(q.z, `${label} quaternion.z`);
  const qw = _finiteNumber(q.w, `${label} quaternion.w`);
  if (pos[0] !== 0 || pos[1] !== 0 || pos[2] !== 0) node.translation = pos;
  if (qx !== 0 || qy !== 0 || qz !== 0 || qw !== 1) node.rotation = _normalizeQuat(qx, qy, qz, qw, label);
  if (scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1) node.scale = scale;
}

/** 由 Geometry（或相容物件）擷取 positions / normals / uvs / indices */
function _extractGeometryData(geometry, label) {
  if (!geometry || typeof geometry !== 'object') throw new Error(`Axima-RT: exportGLB ${label} has no geometry`);
  const rawPositions = geometry.positions;
  if (!_isNumericArray(rawPositions) || rawPositions.length === 0 || rawPositions.length % 3 !== 0) {
    throw new Error(`Axima-RT: exportGLB ${label} geometry.positions must be a non-empty numeric array with length a multiple of 3`);
  }
  const positions = new Float32Array(rawPositions.length);
  for (let i = 0; i < rawPositions.length; i++) {
    const v = rawPositions[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: exportGLB ${label} geometry.positions[${i}] must be a finite number`);
    positions[i] = v;
  }
  const vertexCount = positions.length / 3;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  let indices;
  const rawIndices = geometry.indices;
  if (rawIndices === undefined || rawIndices === null) {
    if (vertexCount % 3 !== 0) {
      throw new Error(`Axima-RT: exportGLB ${label} has no indices and vertexCount ${vertexCount} is not a multiple of 3`);
    }
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  } else {
    if (!_isNumericArray(rawIndices)) throw new Error(`Axima-RT: exportGLB ${label} geometry.indices must be a Float32Array or numeric array`);
    if (rawIndices.length === 0 || rawIndices.length % 3 !== 0) {
      throw new Error(`Axima-RT: exportGLB ${label} geometry.indices length ${rawIndices.length} must be a non-zero multiple of 3`);
    }
    indices = new Uint32Array(rawIndices.length);
    for (let i = 0; i < rawIndices.length; i++) {
      const v = rawIndices[i];
      if (!Number.isInteger(v) || v < 0 || v >= vertexCount) {
        throw new Error(`Axima-RT: exportGLB ${label} geometry.indices[${i}] = ${v} is out of range [0, ${vertexCount})`);
      }
      indices[i] = v;
    }
  }

  let normals;
  const rawNormals = geometry.normals;
  if (rawNormals === undefined || rawNormals === null) {
    normals = computeNormals(positions, indices);
  } else {
    if (!_isNumericArray(rawNormals) || rawNormals.length !== vertexCount * 3) {
      throw new Error(`Axima-RT: exportGLB ${label} geometry.normals must have length ${vertexCount * 3} (vertexCount * 3)`);
    }
    normals = new Float32Array(rawNormals.length);
    for (let i = 0; i < rawNormals.length; i++) {
      const v = rawNormals[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: exportGLB ${label} geometry.normals[${i}] must be a finite number`);
      normals[i] = v;
    }
  }

  let uvs;
  const rawUvs = geometry.uvs;
  if (rawUvs === undefined || rawUvs === null) {
    uvs = new Float32Array(vertexCount * 2);
  } else {
    if (!_isNumericArray(rawUvs) || rawUvs.length !== vertexCount * 2) {
      throw new Error(`Axima-RT: exportGLB ${label} geometry.uvs must have length ${vertexCount * 2} (vertexCount * 2)`);
    }
    uvs = new Float32Array(rawUvs.length);
    for (let i = 0; i < rawUvs.length; i++) {
      const v = rawUvs[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: exportGLB ${label} geometry.uvs[${i}] must be a finite number`);
      uvs[i] = v;
    }
  }

  let maxIndex = 0;
  for (let i = 0; i < indices.length; i++) if (indices[i] > maxIndex) maxIndex = indices[i];
  const useUint16 = maxIndex <= 65535;
  const indexData = useUint16 ? new Uint16Array(indices) : indices;
  const indexComponentType = useUint16 ? COMPONENT_UNSIGNED_SHORT : COMPONENT_UNSIGNED_INT;

  return {
    vertexCount,
    positions,
    normals,
    uvs,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    indices,
    indexData,
    indexComponentType,
  };
}

/**
 * 將場景匯出為 GLB 2.0（ArrayBuffer）。
 * 支援：TRS 階層、Mesh/SkinnedMesh（當前幾何）、InstancedMesh（實例展開為子 node + matrix）、
 * Light（KHR_lights_punctual）、材質與 KHR_materials_* 擴充、AnimationClip 動畫。
 * 不匯出貼圖與 skin（SkinnedMesh 匯出當前變形後的靜態網格）。
 */
export function exportGLB(root, options = {}) {
  if (!(root instanceof Object3D)) throw new Error('Axima-RT: exportGLB root must be an Object3D');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Axima-RT: exportGLB options must be an object');
  }
  const animations = options.animations === undefined ? [] : options.animations;
  if (!Array.isArray(animations)) throw new Error('Axima-RT: exportGLB animations must be an array of AnimationClip');
  for (let i = 0; i < animations.length; i++) {
    if (!(animations[i] instanceof AnimationClip)) {
      throw new Error(`Axima-RT: exportGLB animations[${i}] must be an AnimationClip`);
    }
  }
  const includeMaterials = options.includeMaterials === undefined ? true : options.includeMaterials;
  if (typeof includeMaterials !== 'boolean') throw new Error('Axima-RT: exportGLB includeMaterials must be a boolean');

  const json = {
    asset: { version: '2.0', generator: 'Axima-RT' },
    scene: 0,
    scenes: [{ nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    accessors: [],
    bufferViews: [],
  };
  const extensionsUsed = new Set();
  const materialIndexByInstance = new Map();
  const nodeIndexByObject = new Map();
  const lights = [];
  const binParts = [];
  let binLength = 0;

  const addBufferView = (typedArray) => {
    const viewed = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const pad = (4 - (binLength % 4)) % 4;
    if (pad > 0) {
      binParts.push(new Uint8Array(pad));
      binLength += pad;
    }
    const byteOffset = binLength;
    binParts.push(viewed);
    binLength += viewed.byteLength;
    json.bufferViews.push({ buffer: 0, byteOffset, byteLength: viewed.byteLength });
    return json.bufferViews.length - 1;
  };

  const addAccessor = (typedArray, componentType, type, count, extra = null) => {
    const bufferView = addBufferView(typedArray);
    const accessor = { bufferView, componentType, count, type };
    if (extra) {
      if (extra.min !== undefined) accessor.min = extra.min;
      if (extra.max !== undefined) accessor.max = extra.max;
    }
    json.accessors.push(accessor);
    return json.accessors.length - 1;
  };

  const exportMaterial = (material) => {
    const existing = materialIndexByInstance.get(material);
    if (existing !== undefined) return existing;
    if (typeof material !== 'object') throw new Error('Axima-RT: exportGLB material must be a Material instance');
    const name = typeof material.name === 'string' && material.name.length > 0 ? material.name : `material_${json.materials.length}`;
    const label = `material "${name}"`;
    const baseColor = _readVec3(material.baseColor, `${label} baseColor`);
    const emissive = _readVec3(material.emissive, `${label} emissive`);
    const opacity = _finiteNumber(material.opacity, `${label} opacity`);
    const metallic = _finiteNumber(material.metallic, `${label} metallic`);
    const roughness = _finiteNumber(material.roughness, `${label} roughness`);
    if (typeof material.doubleSided !== 'boolean') throw new Error(`Axima-RT: exportGLB ${label} doubleSided must be a boolean`);

    const out = {
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [baseColor[0], baseColor[1], baseColor[2], opacity],
        metallicFactor: metallic,
        roughnessFactor: roughness,
      },
      emissiveFactor: [emissive[0], emissive[1], emissive[2]],
      alphaMode: opacity < 0.999 ? 'BLEND' : 'OPAQUE',
      doubleSided: material.doubleSided,
    };

    const extensions = {};
    const addExtension = (key, value) => {
      extensions[key] = value;
      extensionsUsed.add(key);
    };
    const emissiveStrength = _finiteNumber(material.emissiveStrength, `${label} emissiveStrength`);
    if (emissiveStrength !== 1) addExtension('KHR_materials_emissive_strength', { emissiveStrength });
    const transmission = _finiteNumber(material.transmission, `${label} transmission`);
    if (transmission > 0) addExtension('KHR_materials_transmission', { transmissionFactor: transmission });
    const thickness = _finiteNumber(material.thickness, `${label} thickness`);
    if (thickness > 0) {
      const attenuationColor = _readVec3(material.attenuationColor, `${label} attenuationColor`);
      const attenuationDistance = _finiteNumber(material.attenuationDistance, `${label} attenuationDistance`);
      const volume = { thicknessFactor: thickness, attenuationColor };
      // Axima-RT attenuationDistance <= 0 表示無吸收；glTF 預設 Infinity（省略即無吸收）
      if (attenuationDistance > 0) volume.attenuationDistance = attenuationDistance;
      addExtension('KHR_materials_volume', volume);
    }
    const ior = _finiteNumber(material.ior, `${label} ior`);
    if (ior !== 1.5) addExtension('KHR_materials_ior', { ior });
    const clearcoat = _finiteNumber(material.clearcoat, `${label} clearcoat`);
    if (clearcoat > 0) {
      addExtension('KHR_materials_clearcoat', {
        clearcoatFactor: clearcoat,
        clearcoatRoughnessFactor: _finiteNumber(material.clearcoatRoughness, `${label} clearcoatRoughness`),
      });
    }
    const sheen = _finiteNumber(material.sheen, `${label} sheen`);
    if (sheen > 0) {
      const sheenColor = _readVec3(material.sheenColor, `${label} sheenColor`);
      addExtension('KHR_materials_sheen', {
        sheenColorFactor: sheenColor,
        sheenRoughnessFactor: _finiteNumber(material.sheenRoughness, `${label} sheenRoughness`),
      });
    }
    if (Object.keys(extensions).length > 0) out.extensions = extensions;
    json.materials.push(out);
    const index = json.materials.length - 1;
    materialIndexByInstance.set(material, index);
    return index;
  };

  const exportMesh = (geometry, material, name, sourceMesh = null) => {
    const label = `mesh "${name || 'unnamed'}"`;
    const data = _extractGeometryData(geometry, label);
    const positionAcc = addAccessor(data.positions, COMPONENT_FLOAT, 'VEC3', data.vertexCount, { min: data.min, max: data.max });
    const normalAcc = addAccessor(data.normals, COMPONENT_FLOAT, 'VEC3', data.vertexCount);
    const uvAcc = addAccessor(data.uvs, COMPONENT_FLOAT, 'VEC2', data.vertexCount);
    const indexAcc = addAccessor(data.indexData, data.indexComponentType, 'SCALAR', data.indexData.length);
    const primitive = {
      attributes: { POSITION: positionAcc, NORMAL: normalAcc, TEXCOORD_0: uvAcc },
      indices: indexAcc,
      mode: 4,
    };
    if (includeMaterials && material !== undefined && material !== null) {
      primitive.material = exportMaterial(material);
    }
    const mesh = { primitives: [primitive] };
    if (name) mesh.name = name;
    // Morph targets（POSITION/NORMAL 增量）+ 初始 weights
    const morphTargets = sourceMesh && Array.isArray(sourceMesh.morphTargets) ? sourceMesh.morphTargets : [];
    if (morphTargets.length > 0) {
      const targets = [];
      const weights = [];
      const mw = sourceMesh.morphWeights;
      for (let t = 0; t < morphTargets.length; t++) {
        const target = morphTargets[t];
        if (!target || typeof target !== 'object') throw new Error(`Axima-RT: exportGLB ${label} morphTargets[${t}] is invalid`);
        const tgt = {};
        if (target.positions !== undefined && target.positions !== null) {
          if (target.positions.length !== data.vertexCount * 3) {
            throw new Error(`Axima-RT: exportGLB ${label} morphTargets[${t}].positions length ${target.positions.length} does not match vertexCount ${data.vertexCount}`);
          }
          const delta = target.positions instanceof Float32Array ? target.positions : Float32Array.from(target.positions);
          tgt.POSITION = addAccessor(delta, COMPONENT_FLOAT, 'VEC3', data.vertexCount);
        }
        if (target.normals !== undefined && target.normals !== null) {
          if (target.normals.length !== data.vertexCount * 3) {
            throw new Error(`Axima-RT: exportGLB ${label} morphTargets[${t}].normals length ${target.normals.length} does not match vertexCount ${data.vertexCount}`);
          }
          const deltaN = target.normals instanceof Float32Array ? target.normals : Float32Array.from(target.normals);
          tgt.NORMAL = addAccessor(deltaN, COMPONENT_FLOAT, 'VEC3', data.vertexCount);
        }
        if (Object.keys(tgt).length === 0) throw new Error(`Axima-RT: exportGLB ${label} morphTargets[${t}] has neither positions nor normals`);
        targets.push(tgt);
        const w = mw && t < mw.length ? mw[t] : 0;
        weights.push(Number.isFinite(w) ? w : 0);
      }
      primitive.targets = targets;
      mesh.weights = weights;
    }
    json.meshes.push(mesh);
    return json.meshes.length - 1;
  };

  function exportNode(obj) {
    if (obj instanceof Light) return exportLightNode(obj);
    if (obj instanceof InstancedMesh) return exportInstancedNode(obj);
    if (obj instanceof Mesh) return exportMeshNode(obj);
    return exportGenericNode(obj);
  }

  function attachChildren(node, obj) {
    if (!Array.isArray(obj.children) || obj.children.length === 0) return;
    const children = [];
    for (const child of obj.children) {
      if (!(child instanceof Object3D)) throw new Error(`Axima-RT: exportGLB ${_objectLabel(obj)} has a child that is not an Object3D`);
      children.push(exportNode(child));
    }
    node.children = children;
  }

  const exportGenericNode = (obj) => {
    const node = {};
    const nm = typeof obj.name === 'string' && obj.name.length > 0 ? obj.name : '';
    if (nm) node.name = nm;
    _writeTRS(node, obj);
    const nodeIndex = json.nodes.length;
    json.nodes.push(node);
    nodeIndexByObject.set(obj, nodeIndex);
    attachChildren(node, obj);
    return nodeIndex;
  };

  const exportLightNode = (light) => {
    const node = {};
    const nm = typeof light.name === 'string' && light.name.length > 0 ? light.name : '';
    if (nm) node.name = nm;
    const label = `light "${nm || light.type}"`;
    const p = _readVec3(light.position, `${label} position`);
    const q = _normalizeQuat(
      _finiteNumber(light.quaternion.x, `${label} quaternion.x`),
      _finiteNumber(light.quaternion.y, `${label} quaternion.y`),
      _finiteNumber(light.quaternion.z, `${label} quaternion.z`),
      _finiteNumber(light.quaternion.w, `${label} quaternion.w`),
      label,
    );
    // 方向光忽略位置（glTF 方向光僅由旋轉決定方向）；點光/聚光保留位置
    if (light.type !== 'directional') node.translation = p;
    node.rotation = q;

    const entry = { type: light.type };
    if (nm) entry.name = nm;
    entry.color = _readVec3(light.color, `${label} color`);
    entry.intensity = _finiteNumber(light.intensity, `${label} intensity`);
    if (light.type !== 'directional') {
      const range = _finiteNumber(light.range, `${label} range`);
      if (range > 0) entry.range = range;
    }
    if (light.type === 'spot') {
      const angle = _finiteNumber(light.angle, `${label} angle`);
      const penumbra = _finiteNumber(light.penumbra, `${label} penumbra`);
      const outer = angle * DEG2RAD;
      if (!(outer > 0) || outer > Math.PI / 2) throw new Error(`Axima-RT: exportGLB ${label} angle must be in (0, 90] degrees`);
      const clampedPenumbra = penumbra < 0 ? 0 : penumbra > 1 ? 1 : penumbra;
      // glTF 要求 innerConeAngle < outerConeAngle；penumbra=0 時夾住內錐避免退化（回讀 penumbra ≈ 0）
      const inner = Math.min(outer * (1 - clampedPenumbra), outer * (1 - 1e-6));
      entry.spot = { innerConeAngle: inner, outerConeAngle: outer };
    }
    const lightIndex = lights.length;
    lights.push(entry);
    extensionsUsed.add('KHR_lights_punctual');
    node.extensions = { KHR_lights_punctual: { light: lightIndex } };

    const nodeIndex = json.nodes.length;
    json.nodes.push(node);
    nodeIndexByObject.set(light, nodeIndex);
    attachChildren(node, light);
    return nodeIndex;
  };

  const exportMeshNode = (obj) => {
    const node = {};
    const nm = typeof obj.name === 'string' && obj.name.length > 0 ? obj.name : '';
    if (nm) node.name = nm;
    _writeTRS(node, obj);
    const geometryName = obj.geometry && typeof obj.geometry.name === 'string' ? obj.geometry.name : '';
    node.mesh = exportMesh(obj.geometry, obj.material, nm || geometryName, obj);
    const nodeIndex = json.nodes.length;
    json.nodes.push(node);
    nodeIndexByObject.set(obj, nodeIndex);
    attachChildren(node, obj);
    return nodeIndex;
  };

  const exportInstancedNode = (obj) => {
    // 容器 node 保留 InstancedMesh 自身的 TRS 與子物件；每個實例為其子 node（matrix = 實例 local matrix，共用同一 mesh）
    const node = {};
    const nm = typeof obj.name === 'string' && obj.name.length > 0 ? obj.name : '';
    if (nm) node.name = nm;
    _writeTRS(node, obj);
    if (!Number.isInteger(obj.count) || obj.count < 0) throw new Error('Axima-RT: exportGLB InstancedMesh count must be a non-negative integer');
    const nodeIndex = json.nodes.length;
    json.nodes.push(node);
    nodeIndexByObject.set(obj, nodeIndex);
    const children = [];
    if (obj.count > 0) {
      const geometryName = obj.geometry && typeof obj.geometry.name === 'string' ? obj.geometry.name : '';
      const meshIndex = exportMesh(obj.geometry, obj.material, nm || geometryName || 'instanced', obj);
      for (let i = 0; i < obj.count; i++) {
        const matrix = obj.getMatrixAt(i);
        const e = matrix.elements;
        const arr = new Array(16);
        for (let k = 0; k < 16; k++) {
          if (!Number.isFinite(e[k])) throw new Error(`Axima-RT: exportGLB InstancedMesh "${nm}" instance ${i} matrix contains a non-finite value`);
          arr[k] = e[k];
        }
        const instNode = { matrix: arr, mesh: meshIndex };
        if (nm) instNode.name = `${nm}_${i}`;
        children.push(json.nodes.length);
        json.nodes.push(instNode);
      }
    }
    if (Array.isArray(obj.children)) {
      for (const c of obj.children) {
        if (!(c instanceof Object3D)) throw new Error(`Axima-RT: exportGLB ${_objectLabel(obj)} has a child that is not an Object3D`);
        children.push(exportNode(c));
      }
    }
    if (children.length > 0) node.children = children;
    return nodeIndex;
  };

  const rootIndex = exportNode(root);
  json.scenes[0].nodes = [rootIndex];

  // 動畫（track.target → 匯出 node 索引）
  if (animations.length > 0) {
    json.animations = [];
    for (let ci = 0; ci < animations.length; ci++) {
      const clip = animations[ci];
      const clipName = typeof clip.name === 'string' && clip.name.length > 0 ? clip.name : `animation_${ci}`;
      if (!Array.isArray(clip.tracks)) throw new Error(`Axima-RT: exportGLB animation "${clipName}" tracks must be an array`);
      const samplers = [];
      const channels = [];
      for (let ti = 0; ti < clip.tracks.length; ti++) {
        const track = clip.tracks[ti];
        const where = `animation "${clipName}" track ${ti}`;
        if (!track || typeof track !== 'object' || Array.isArray(track)) throw new Error(`Axima-RT: exportGLB ${where} must be an object`);
        const type = track.type;
        if (type !== 'translation' && type !== 'rotation' && type !== 'scale' && type !== 'weights') {
          throw new Error(`Axima-RT: exportGLB ${where} has invalid type "${type}"`);
        }
        const interpolation = track.interpolation === undefined ? 'LINEAR' : track.interpolation;
        if (interpolation !== 'LINEAR' && interpolation !== 'STEP' && interpolation !== 'CUBICSPLINE') {
          throw new Error(`Axima-RT: exportGLB ${where} has invalid interpolation "${interpolation}"`);
        }
        let targetObj = track.target;
        if (typeof targetObj === 'string') {
          targetObj = typeof root.getObjectByName === 'function' ? root.getObjectByName(targetObj) : undefined;
        }
        if (!(targetObj instanceof Object3D)) {
          throw new Error(`Axima-RT: exportGLB animation target not found (${where})`);
        }
        const nodeIndex = nodeIndexByObject.get(targetObj);
        if (nodeIndex === undefined) {
          const targetName = typeof targetObj.name === 'string' && targetObj.name.length > 0 ? `"${targetObj.name}"` : where;
          throw new Error(`Axima-RT: exportGLB animation target not found ${targetName}`);
        }
        const times = track.times;
        const values = track.values;
        if (!_isNumericArray(times) || times.length === 0) throw new Error(`Axima-RT: exportGLB ${where} times must be a non-empty Float32Array or number[]`);
        if (!_isNumericArray(values)) throw new Error(`Axima-RT: exportGLB ${where} values must be a Float32Array or number[]`);
        const timeData = new Float32Array(times.length);
        for (let k = 0; k < times.length; k++) {
          const t = times[k];
          if (typeof t !== 'number' || !Number.isFinite(t)) throw new Error(`Axima-RT: exportGLB ${where} times[${k}] must be a finite number`);
          if (k > 0 && !(t > times[k - 1])) throw new Error(`Axima-RT: exportGLB ${where} times must be strictly ascending`);
          timeData[k] = t;
        }
        const keyMul = interpolation === 'CUBICSPLINE' ? 3 : 1;
        let outputType;
        let outputCount;
        if (type === 'weights') {
          const perKey = values.length / times.length;
          const weightCount = perKey / keyMul;
          if (!Number.isInteger(weightCount) || weightCount <= 0) {
            throw new Error(`Axima-RT: exportGLB ${where} values length ${values.length} is invalid for weights (must be times.length × ${keyMul === 3 ? '3 × ' : ''}weightCount)`);
          }
          outputType = 'SCALAR';
          outputCount = values.length; // 每個 key 的 weightCount 個純量（CUBICSPLINE 為 3 × weightCount）
        } else {
          const components = type === 'rotation' ? 4 : 3;
          const expected = times.length * components * keyMul;
          if (values.length !== expected) {
            throw new Error(`Axima-RT: exportGLB ${where} values length ${values.length} must equal ${expected}`);
          }
          outputType = components === 4 ? 'VEC4' : 'VEC3';
          outputCount = times.length * keyMul; // 每 key 一個向量（CUBICSPLINE 每 key 為 inTangent/value/outTangent 三個向量）
        }
        const valueData = new Float32Array(values.length);
        for (let k = 0; k < values.length; k++) {
          const v = values[k];
          if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Axima-RT: exportGLB ${where} values[${k}] must be a finite number`);
          valueData[k] = v;
        }
        // CUBICSPLINE 的 [inTangent, value, outTangent] 佈局與 glTF 輸出 accessor 佈局一致
        const inputAcc = addAccessor(timeData, COMPONENT_FLOAT, 'SCALAR', timeData.length, {
          min: [timeData[0]],
          max: [timeData[timeData.length - 1]],
        });
        const outputAcc = addAccessor(valueData, COMPONENT_FLOAT, outputType, outputCount);
        const samplerIndex = samplers.length;
        samplers.push({ input: inputAcc, output: outputAcc, interpolation });
        channels.push({ sampler: samplerIndex, target: { node: nodeIndex, path: type } });
      }
      json.animations.push({ name: clipName, channels, samplers });
    }
  }

  if (lights.length > 0) {
    json.extensions = { KHR_lights_punctual: { lights } };
    extensionsUsed.add('KHR_lights_punctual');
  }
  if (extensionsUsed.size > 0) json.extensionsUsed = [...extensionsUsed];

  // BIN chunk：各 bufferView 起點 4-byte 對齊，結尾補 0x00 至 4-byte 對齊
  const paddedBinLength = (binLength + 3) & ~3;
  const bin = new Uint8Array(paddedBinLength);
  let cursor = 0;
  for (const part of binParts) {
    bin.set(part, cursor);
    cursor += part.byteLength;
  }
  json.buffers = [{ byteLength: paddedBinLength }];

  // JSON chunk：UTF-8，結尾補 0x20 至 4-byte 對齊
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLength = jsonBytes.length + jsonPad;
  const totalLength = 12 + 8 + jsonChunkLength + 8 + paddedBinLength;
  const out = new ArrayBuffer(totalLength);
  const dv = new DataView(out);
  const u8 = new Uint8Array(out);
  dv.setUint32(0, GLB_MAGIC, true);
  dv.setUint32(4, GLB_VERSION, true);
  dv.setUint32(8, totalLength, true);
  dv.setUint32(12, jsonChunkLength, true);
  dv.setUint32(16, CHUNK_JSON, true);
  u8.set(jsonBytes, 20);
  u8.fill(0x20, 20 + jsonBytes.length, 20 + jsonChunkLength);
  const binHeader = 20 + jsonChunkLength;
  dv.setUint32(binHeader, paddedBinLength, true);
  dv.setUint32(binHeader + 4, CHUNK_BIN, true);
  u8.set(bin, binHeader + 8);
  return out;
}
