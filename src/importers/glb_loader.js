// PrismRT glTF 2.0 二進位（GLB）載入器：純 CPU 解析、影像解碼可注入（契約見 AGENTS.md §10、§12）

import { Mat4, computeNormals, computeCurvature } from '../core/math.js';
import { Geometry } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';
import { TextureAtlas } from '../core/texture_atlas.js';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const COMPONENT_TYPES = {
  5120: { size: 1, read: (dv, o) => dv.getInt8(o), ArrayCtor: Int8Array, name: 'BYTE' },
  5121: { size: 1, read: (dv, o) => dv.getUint8(o), ArrayCtor: Uint8Array, name: 'UNSIGNED_BYTE' },
  5122: { size: 2, read: (dv, o) => dv.getInt16(o, true), ArrayCtor: Int16Array, name: 'SHORT' },
  5123: { size: 2, read: (dv, o) => dv.getUint16(o, true), ArrayCtor: Uint16Array, name: 'UNSIGNED_SHORT' },
  5125: { size: 4, read: (dv, o) => dv.getUint32(o, true), ArrayCtor: Uint32Array, name: 'UNSIGNED_INT' },
  5126: { size: 4, read: (dv, o) => dv.getFloat32(o, true), ArrayCtor: Float32Array, name: 'FLOAT' },
};

const ACCESSOR_TYPES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

const WRAP_REPEAT = 10497;
const WRAP_CLAMP = 33071;
const WRAP_MIRRORED = 33648;

const SUPPORTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

// 已認識的擴充；其中除 emissive_strength / EXT_texture_webp 外皆不支援，於使用處或 extensionsUsed 發出固定 warning
const KNOWN_EXTENSIONS = new Set([
  'KHR_materials_emissive_strength',
  'KHR_draco_mesh_compression',
  'KHR_texture_basisu',
  'KHR_texture_transform',
  'KHR_lights_punctual',
  'EXT_meshopt_compression',
  'EXT_mesh_gpu_instancing',
  'EXT_texture_webp',
]);

const WARN = Object.freeze({
  draco: 'KHR_draco_mesh_compression is not supported; primitive skipped',
  basisu: 'KHR_texture_basisu is not supported; texture skipped',
  ktx2: 'KTX2 images are not supported; skipped',
  textureTransform: 'KHR_texture_transform is not supported; texture transform ignored',
  lights: 'KHR_lights_punctual is not supported; lights ignored',
  meshopt: 'EXT_meshopt_compression is not supported; compressed data skipped',
  gpuInstancing: 'EXT_mesh_gpu_instancing is not supported; ignored',
  morph: 'Morph targets are not supported; ignored',
  skins: 'Skins are not supported; static mesh loaded',
  animations: 'Animations are not supported; static pose loaded',
  noDecoder: 'no image decoder available; textures skipped',
});

function _isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function _finite(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _numberArray(value, length, fallback, label) {
  if (value === undefined) return fallback.slice();
  if (!Array.isArray(value) || value.length !== length) throw new Error(`PrismRT: ${label} must be an array of ${length} numbers`);
  for (let i = 0; i < length; i++) {
    if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) throw new Error(`PrismRT: ${label}[${i}] must be a finite number`);
  }
  return value.slice();
}

function _list(json, key) {
  const value = json[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`PrismRT: glTF "${key}" must be an array`);
  return value;
}

function _unknownExtensionWarn(ctx, key) {
  ctx.warn(`Unsupported glTF extension "${key}" ignored`);
}

/** fetch Response（或測試用 mock）是否代表失敗 */
function _isFailedResponse(res) {
  if (!res) return true;
  if (res.ok === false) return true;
  if (res.ok === undefined && typeof res.status === 'number' && res.status >= 400) return true;
  return false;
}

// ---------- Base64 / data URI / MIME ----------

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) lut[B64_CHARS.charCodeAt(i)] = i;
  return lut;
})();

function _decodeBase64(input) {
  let s = String(input).replace(/[\r\n\t ]+/g, '');
  if (s.length === 0) return new Uint8Array(0);
  if (s.length % 4 === 1) throw new Error('PrismRT: invalid base64 length');
  if (s.length % 4 !== 0) s += '='.repeat(4 - (s.length % 4));
  let pad = 0;
  if (s.charCodeAt(s.length - 1) === 61) pad++;
  if (s.charCodeAt(s.length - 2) === 61) pad++;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  const val = (ch) => (ch >= 0 && ch < 128 ? B64_LUT[ch] : -1);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const isLast = i + 4 === s.length;
    const c0 = val(s.charCodeAt(i));
    const c1 = val(s.charCodeAt(i + 1));
    if (c0 < 0 || c1 < 0) throw new Error('PrismRT: invalid base64 character');
    const ch2 = s.charCodeAt(i + 2);
    const ch3 = s.charCodeAt(i + 3);
    if (ch2 === 61) {
      if (!isLast || ch3 !== 61) throw new Error('PrismRT: invalid base64 padding');
      const v = (c0 << 18) | (c1 << 12);
      out[o++] = (v >> 16) & 255;
    } else if (ch3 === 61) {
      if (!isLast) throw new Error('PrismRT: invalid base64 padding');
      const c2 = val(ch2);
      if (c2 < 0) throw new Error('PrismRT: invalid base64 character');
      const v = (c0 << 18) | (c1 << 12) | (c2 << 6);
      out[o++] = (v >> 16) & 255;
      out[o++] = (v >> 8) & 255;
    } else {
      const c2 = val(ch2);
      const c3 = val(ch3);
      if (c2 < 0 || c3 < 0) throw new Error('PrismRT: invalid base64 character');
      const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      out[o++] = (v >> 16) & 255;
      out[o++] = (v >> 8) & 255;
      out[o++] = v & 255;
    }
  }
  return out;
}

function _parseDataUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) throw new Error('PrismRT: not a data URI');
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('PrismRT: malformed data URI (missing comma)');
  const meta = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  const parts = meta.split(';');
  const mimeType = (parts[0] || '').trim().toLowerCase();
  let isBase64 = false;
  for (let i = 1; i < parts.length; i++) if (parts[i].trim().toLowerCase() === 'base64') isBase64 = true;
  let bytes;
  if (isBase64) {
    bytes = _decodeBase64(payload);
  } else {
    // 逐位元組 percent 解碼（不可用 decodeURIComponent：會把 %C3%A9 當 UTF-8 合併並拒絕非文字位元組）
    const out = new Uint8Array(payload.length);
    let o = 0;
    const hexVal = (c) => {
      if (c >= 48 && c <= 57) return c - 48;
      if (c >= 65 && c <= 70) return c - 55;
      if (c >= 97 && c <= 102) return c - 87;
      return -1;
    };
    for (let i = 0; i < payload.length; i++) {
      const ch = payload.charCodeAt(i);
      if (ch === 37) {
        if (i + 2 >= payload.length) throw new Error('PrismRT: malformed percent-encoding in data URI (truncated %XX)');
        const hi = hexVal(payload.charCodeAt(i + 1));
        const lo = hexVal(payload.charCodeAt(i + 2));
        if (hi < 0 || lo < 0) throw new Error(`PrismRT: malformed percent-encoding in data URI ("${payload.slice(i, i + 3)}")`);
        out[o++] = (hi << 4) | lo;
        i += 2;
      } else {
        out[o++] = ch & 0xff;
      }
    }
    bytes = out.subarray(0, o);
  }
  return { bytes, mimeType };
}

function _isKtx2(bytes) {
  return bytes.length >= 12
    && bytes[0] === 0xab && bytes[1] === 0x4b && bytes[2] === 0x54 && bytes[3] === 0x58
    && bytes[4] === 0x20 && bytes[5] === 0x32 && bytes[6] === 0x30 && bytes[7] === 0xbb
    && bytes[8] === 0x0d && bytes[9] === 0x0a && bytes[10] === 0x1a && bytes[11] === 0x0a;
}

function _sniffMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (_isKtx2(bytes)) return 'image/ktx2';
  return null;
}

// ---------- 容器解析（12-byte header + chunks） ----------

function _normalizeParseOptions(options) {
  if (options === undefined) options = {};
  if (!_isPlainObject(options)) throw new Error('PrismRT: parseGLB options must be an object');
  const { decodeImage, atlasMaxSize = 4096, baseUrl = null } = options;
  if (decodeImage !== undefined && decodeImage !== null && typeof decodeImage !== 'function') {
    throw new Error('PrismRT: parseGLB decodeImage must be a function');
  }
  if (!Number.isInteger(atlasMaxSize) || atlasMaxSize < 16 || (atlasMaxSize & (atlasMaxSize - 1)) !== 0) {
    throw new Error(`PrismRT: parseGLB atlasMaxSize must be a power of two >= 16 (got ${atlasMaxSize})`);
  }
  if (baseUrl !== null && typeof baseUrl !== 'string') throw new Error('PrismRT: parseGLB baseUrl must be a string');
  return { decodeImage: decodeImage ?? null, atlasMaxSize, baseUrl };
}

function _toByteView(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('PrismRT: parseGLB requires an ArrayBuffer');
}

function _parseContainer(bytes) {
  if (bytes.byteLength < 12) throw new Error(`PrismRT: GLB data too short (${bytes.byteLength} bytes; need at least 12)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`PrismRT: invalid GLB magic 0x${magic.toString(16).padStart(8, '0')} (expected 0x${GLB_MAGIC.toString(16).padStart(8, '0')})`);
  }
  const version = dv.getUint32(4, true);
  if (version !== GLB_VERSION) throw new Error(`PrismRT: unsupported GLB version ${version} (only version 2 is supported)`);
  const totalLength = dv.getUint32(8, true);
  if (totalLength < 12 || totalLength > bytes.byteLength) {
    throw new Error(`PrismRT: GLB header length ${totalLength} is invalid for ${bytes.byteLength}-byte input`);
  }
  if (totalLength !== bytes.byteLength) {
    throw new Error(`PrismRT: GLB header length ${totalLength} does not match data length ${bytes.byteLength}`);
  }
  let offset = 12;
  let chunkIndex = 0;
  let jsonChunk = null;
  let binChunk = null;
  while (offset < totalLength) {
    if (offset + 8 > totalLength) throw new Error(`PrismRT: GLB chunk header at offset ${offset} is truncated`);
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLength > totalLength) {
      throw new Error(`PrismRT: GLB chunk ${chunkIndex} (length ${chunkLength}) exceeds declared file length ${totalLength}`);
    }
    const data = bytes.subarray(dataStart, dataStart + chunkLength);
    if (chunkIndex === 0 && chunkType !== CHUNK_JSON) {
      throw new Error(`PrismRT: GLB first chunk must be JSON (found chunk type 0x${chunkType.toString(16).padStart(8, '0')})`);
    }
    if (chunkType === CHUNK_JSON) {
      if (jsonChunk) throw new Error('PrismRT: GLB contains multiple JSON chunks');
      jsonChunk = data;
    } else if (chunkType === CHUNK_BIN) {
      if (binChunk) throw new Error('PrismRT: GLB contains multiple BIN chunks');
      binChunk = data;
    }
    // 其他 chunkType 依 glTF 規格忽略
    offset = dataStart + chunkLength;
    chunkIndex++;
  }
  if (!jsonChunk) throw new Error('PrismRT: GLB has no JSON chunk');
  const text = new TextDecoder('utf-8').decode(jsonChunk).replace(/[\s\u0000]+$/, '');
  let json;
  try { json = JSON.parse(text); } catch (err) { throw new Error(`PrismRT: GLB JSON chunk is invalid: ${err.message}`); }
  if (!_isPlainObject(json)) throw new Error('PrismRT: GLB JSON root must be an object');
  return { json, bin: binChunk };
}

function _validateAsset(json) {
  const asset = json.asset;
  if (asset === undefined) return;
  if (!_isPlainObject(asset)) throw new Error('PrismRT: glTF "asset" must be an object');
  if (asset.version !== undefined) {
    const version = String(asset.version);
    if (!/^2(\.|$)/.test(version)) throw new Error(`PrismRT: unsupported glTF version "${version}" (only 2.x is supported)`);
  }
}

function _resolveBuffer0(json, bin, buffers) {
  if (buffers.length === 0) return null;
  const b = buffers[0];
  if (!_isPlainObject(b)) throw new Error('PrismRT: glTF buffer 0 must be an object');
  if (!Number.isInteger(b.byteLength) || b.byteLength < 0) throw new Error('PrismRT: glTF buffer 0 byteLength must be a non-negative integer');
  if (b.uri === undefined) {
    if (!bin) throw new Error('PrismRT: GLB buffer 0 requires a BIN chunk, but none was found');
    if (b.byteLength > bin.length) throw new Error(`PrismRT: glTF buffer 0 byteLength ${b.byteLength} exceeds BIN chunk length ${bin.length}`);
    return bin.subarray(0, b.byteLength);
  }
  if (typeof b.uri === 'string' && b.uri.startsWith('data:')) {
    let parsed;
    try { parsed = _parseDataUri(b.uri); } catch (err) { throw new Error(`PrismRT: glTF buffer 0 has invalid data URI (${err.message})`); }
    if (parsed.bytes.length < b.byteLength) throw new Error(`PrismRT: glTF buffer 0 byteLength ${b.byteLength} exceeds data URI buffer length ${parsed.bytes.length}`);
    return parsed.bytes.subarray(0, b.byteLength);
  }
  throw new Error('PrismRT: glTF buffer 0 uses an external URI; only the embedded GLB BIN chunk is supported');
}

function _createContext(json, bin, warn) {
  const ctx = {
    json,
    buffers: _list(json, 'buffers'),
    bufferViews: _list(json, 'bufferViews'),
    accessors: _list(json, 'accessors'),
    nodes: _list(json, 'nodes'),
    meshes: _list(json, 'meshes'),
    materialsJson: _list(json, 'materials'),
    textures: _list(json, 'textures'),
    images: _list(json, 'images'),
    samplers: _list(json, 'samplers'),
    scenes: _list(json, 'scenes'),
    animations: _list(json, 'animations'),
    skins: _list(json, 'skins'),
    warn,
    buffer0: null,
    _dv: null,
  };
  ctx.buffer0 = _resolveBuffer0(json, bin, ctx.buffers);
  ctx.getBufferViewData = () => {
    if (!ctx.buffer0) throw new Error('PrismRT: glTF has no buffer 0');
    if (!ctx._dv) ctx._dv = new DataView(ctx.buffer0.buffer, ctx.buffer0.byteOffset, ctx.buffer0.byteLength);
    return ctx._dv;
  };
  return ctx;
}

function _emitTopLevelWarnings(ctx) {
  const json = ctx.json;
  const extUsed = json.extensionsUsed === undefined ? [] : json.extensionsUsed;
  const extRequired = json.extensionsRequired === undefined ? [] : json.extensionsRequired;
  if (!Array.isArray(extUsed)) throw new Error('PrismRT: glTF "extensionsUsed" must be an array');
  if (!Array.isArray(extRequired)) throw new Error('PrismRT: glTF "extensionsRequired" must be an array');
  const notifyExtension = (ext) => {
    if (ext === 'KHR_materials_emissive_strength' || ext === 'EXT_texture_webp') return;
    if (ext === 'KHR_draco_mesh_compression') return ctx.warn(WARN.draco);
    if (ext === 'KHR_texture_basisu') return ctx.warn(WARN.basisu);
    if (ext === 'KHR_texture_transform') return ctx.warn(WARN.textureTransform);
    if (ext === 'KHR_lights_punctual') return ctx.warn(WARN.lights);
    if (ext === 'EXT_meshopt_compression') return ctx.warn(WARN.meshopt);
    if (ext === 'EXT_mesh_gpu_instancing') return ctx.warn(WARN.gpuInstancing);
    return _unknownExtensionWarn(ctx, ext);
  };
  const seen = new Set();
  for (const ext of [...extUsed, ...extRequired]) {
    if (typeof ext !== 'string' || ext.length === 0) throw new Error('PrismRT: glTF extension names must be non-empty strings');
    if (seen.has(ext)) continue;
    seen.add(ext);
    notifyExtension(ext);
  }
  if (json.extensions !== undefined) {
    if (!_isPlainObject(json.extensions)) throw new Error('PrismRT: glTF "extensions" must be an object');
    for (const key of Object.keys(json.extensions)) notifyExtension(key);
  }
  if (ctx.animations.length > 0) ctx.warn(WARN.animations);
  if (ctx.skins.length > 0) ctx.warn(WARN.skins);
}

// ---------- bufferView / accessor ----------

function _getBufferView(ctx, index) {
  if (!Number.isInteger(index) || index < 0 || index >= ctx.bufferViews.length) {
    throw new Error(`PrismRT: bufferView index ${index} out of range [0, ${ctx.bufferViews.length})`);
  }
  const bv = ctx.bufferViews[index];
  if (!_isPlainObject(bv)) throw new Error(`PrismRT: bufferView ${index} must be an object`);
  return bv;
}

function _bufferViewLayout(ctx, index) {
  const bv = _getBufferView(ctx, index);
  if (bv.extensions !== undefined) {
    if (!_isPlainObject(bv.extensions)) throw new Error(`PrismRT: bufferView ${index} extensions must be an object`);
    if (bv.extensions.EXT_meshopt_compression) throw new Error(`PrismRT: EXT_meshopt_compression bufferView ${index} is not supported`);
    for (const key of Object.keys(bv.extensions)) {
      if (key !== 'EXT_meshopt_compression' && !KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  if (!Number.isInteger(bv.buffer) || bv.buffer < 0) throw new Error(`PrismRT: bufferView ${index} buffer must be a non-negative integer`);
  if (bv.buffer !== 0) throw new Error(`PrismRT: bufferView ${index} references buffer ${bv.buffer}; only buffer 0 is supported`);
  if (!ctx.buffer0) throw new Error(`PrismRT: bufferView ${index} requires buffer 0, but the file defines no buffers`);
  const byteOffset = bv.byteOffset ?? 0;
  const byteLength = bv.byteLength;
  if (!Number.isInteger(byteOffset) || byteOffset < 0) throw new Error(`PrismRT: bufferView ${index} byteOffset must be a non-negative integer`);
  if (!Number.isInteger(byteLength) || byteLength < 0) throw new Error(`PrismRT: bufferView ${index} byteLength must be a non-negative integer`);
  if (byteOffset + byteLength > ctx.buffer0.length) {
    throw new Error(`PrismRT: bufferView ${index} range [${byteOffset}, ${byteOffset + byteLength}) exceeds buffer 0 length ${ctx.buffer0.length}`);
  }
  let byteStride = null;
  if (bv.byteStride !== undefined) {
    if (!Number.isInteger(bv.byteStride) || bv.byteStride <= 0) throw new Error(`PrismRT: bufferView ${index} byteStride must be a positive integer`);
    byteStride = bv.byteStride;
  }
  return { index, byteOffset, byteLength, byteStride };
}

function _readBufferViewBytes(ctx, index) {
  const layout = _bufferViewLayout(ctx, index);
  return ctx.buffer0.slice(layout.byteOffset, layout.byteOffset + layout.byteLength);
}

function _accessorUsesMeshopt(ctx, accessorIndex) {
  if (!Number.isInteger(accessorIndex) || accessorIndex < 0 || accessorIndex >= ctx.accessors.length) return false;
  const acc = ctx.accessors[accessorIndex];
  if (!_isPlainObject(acc) || acc.bufferView === undefined) return false;
  const bvIndex = acc.bufferView;
  if (!Number.isInteger(bvIndex) || bvIndex < 0 || bvIndex >= ctx.bufferViews.length) return false;
  const bv = ctx.bufferViews[bvIndex];
  return !!(bv && _isPlainObject(bv) && _isPlainObject(bv.extensions) && bv.extensions.EXT_meshopt_compression);
}

function _readAccessor(ctx, accessorIndex) {
  if (!Number.isInteger(accessorIndex) || accessorIndex < 0 || accessorIndex >= ctx.accessors.length) {
    throw new Error(`PrismRT: accessor index ${accessorIndex} out of range [0, ${ctx.accessors.length})`);
  }
  const acc = ctx.accessors[accessorIndex];
  if (!_isPlainObject(acc)) throw new Error(`PrismRT: accessor ${accessorIndex} must be an object`);
  if (acc.sparse !== undefined && acc.sparse !== null) throw new Error(`PrismRT: sparse accessors are not supported (accessor ${accessorIndex})`);
  const comp = COMPONENT_TYPES[acc.componentType];
  if (!comp) throw new Error(`PrismRT: accessor ${accessorIndex} has unsupported componentType ${acc.componentType}`);
  const numComponents = ACCESSOR_TYPES[acc.type];
  if (!numComponents) throw new Error(`PrismRT: accessor ${accessorIndex} has unsupported type "${acc.type}"`);
  if (!Number.isInteger(acc.count) || acc.count < 0) throw new Error(`PrismRT: accessor ${accessorIndex} count must be a non-negative integer`);
  const count = acc.count;
  const normalized = acc.normalized === undefined ? false : acc.normalized;
  if (typeof normalized !== 'boolean') throw new Error(`PrismRT: accessor ${accessorIndex} normalized must be a boolean`);
  const applyNorm = normalized && acc.componentType !== 5126;
  const elemSize = comp.size * numComponents;
  const total = count * numComponents;
  const useFloat = acc.componentType === 5126 || applyNorm;
  if (acc.bufferView === undefined) {
    // 無 bufferView 的 accessor 依規格初始化為 0
    const zeros = useFloat ? new Float32Array(total) : new comp.ArrayCtor(total);
    return { data: zeros, count, numComponents, componentType: acc.componentType, type: acc.type, normalized };
  }
  const layout = _bufferViewLayout(ctx, acc.bufferView);
  const accByteOffset = acc.byteOffset ?? 0;
  if (!Number.isInteger(accByteOffset) || accByteOffset < 0) throw new Error(`PrismRT: accessor ${accessorIndex} byteOffset must be a non-negative integer`);
  const stride = layout.byteStride ?? elemSize;
  if (layout.byteStride !== null && layout.byteStride < elemSize) {
    throw new Error(`PrismRT: bufferView ${layout.index} byteStride ${layout.byteStride} is smaller than element size ${elemSize}`);
  }
  if (count > 0) {
    const needed = accByteOffset + (count - 1) * stride + elemSize;
    if (needed > layout.byteLength) {
      throw new Error(`PrismRT: accessor ${accessorIndex} needs ${needed} bytes but bufferView ${layout.index} has ${layout.byteLength}`);
    }
  }
  const dv = ctx.getBufferViewData();
  const base = layout.byteOffset + accByteOffset;
  const out = useFloat ? new Float32Array(total) : new comp.ArrayCtor(total);
  let k = 0;
  for (let i = 0; i < count; i++) {
    const itemBase = base + i * stride;
    for (let c = 0; c < numComponents; c++) {
      let v = comp.read(dv, itemBase + c * comp.size);
      if (applyNorm) {
        if (acc.componentType === 5120) v = Math.max(v / 127, -1);
        else if (acc.componentType === 5121) v = v / 255;
        else if (acc.componentType === 5122) v = Math.max(v / 32767, -1);
        else if (acc.componentType === 5123) v = v / 65535;
        else if (acc.componentType === 5125) v = v / 4294967295;
      }
      out[k++] = v;
    }
  }
  return { data: out, count, numComponents, componentType: acc.componentType, type: acc.type, normalized };
}

// ---------- 影像解碼與 Atlas 打包 ----------

function _defaultDecoderAvailable() {
  return typeof createImageBitmap !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

async function _defaultDecodeImage(bytes, mimeType) {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('createImageBitmap/OffscreenCanvas unavailable');
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('OffscreenCanvas 2D context unavailable');
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: imageData.width, height: imageData.height, data: new Uint8Array(imageData.data) };
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}

function _sampleChannelBilinear(img, channel, u, v) {
  const { width, height, data } = img;
  const fx = u * width - 0.5;
  const fy = v * height - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const clampX = (x) => (x < 0 ? 0 : (x >= width ? width - 1 : x));
  const clampY = (y) => (y < 0 ? 0 : (y >= height ? height - 1 : y));
  const xa = clampX(x0), xb = clampX(x0 + 1), ya = clampY(y0), yb = clampY(y0 + 1);
  const p00 = data[(ya * width + xa) * 4 + channel];
  const p10 = data[(ya * width + xb) * 4 + channel];
  const p01 = data[(yb * width + xa) * 4 + channel];
  const p11 = data[(yb * width + xb) * 4 + channel];
  return Math.round(p00 * (1 - tx) * (1 - ty) + p10 * tx * (1 - ty) + p01 * (1 - tx) * ty + p11 * tx * ty);
}

/** 合併 occlusion（R=AO）與 metallicRoughness（G=roughness、B=metallic）成 ORM tile；缺失部分預設 255 */
function _combineOrm(occImg, mrImg) {
  const width = mrImg ? mrImg.width : occImg.width;
  const height = mrImg ? mrImg.height : occImg.height;
  const out = new Uint8Array(width * height * 4);
  const occSame = !!occImg && occImg.width === width && occImg.height === height;
  const occData = occImg ? occImg.data : null;
  const mrData = mrImg ? mrImg.data : null;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let ao = 255;
      if (occData) ao = occSame ? occData[o] : _sampleChannelBilinear(occImg, 0, (x + 0.5) / width, (y + 0.5) / height);
      const g = mrData ? mrData[o + 1] : 255;
      const b = mrData ? mrData[o + 2] : 255;
      out[o] = ao;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

class _AtlasPacker {
  constructor(ctx, decodeImage, atlasMaxSize, baseUrl) {
    this.ctx = ctx;
    this.decodeImage = decodeImage;
    this.atlasMaxSize = atlasMaxSize;
    this.baseUrl = baseUrl;
    this.atlases = { albedo: null, normal: null, orm: null };
    this.decoded = new Map(); // imageIndex -> {width,height,data} | null
    this.noDecoderWarned = false;
    this.pending = []; // 與 glTF materials 對齊
  }

  _atlasFor(role) {
    let atlas = this.atlases[role];
    if (!atlas) {
      atlas = new TextureAtlas({ maxSize: this.atlasMaxSize, padding: 2, name: `glb_${role}` });
      this.atlases[role] = atlas;
    }
    return atlas;
  }

  addTile(role, key, image) {
    const atlas = this._atlasFor(role);
    if (!atlas.has(key)) atlas.add(key, image);
  }

  async ensureImage(imageIndex) {
    if (this.decoded.has(imageIndex)) return this.decoded.get(imageIndex);
    const result = await this._loadAndDecode(imageIndex);
    this.decoded.set(imageIndex, result);
    return result;
  }

  async _loadAndDecode(imageIndex) {
    const ctx = this.ctx;
    if (!Number.isInteger(imageIndex) || imageIndex < 0 || imageIndex >= ctx.images.length) {
      throw new Error(`PrismRT: image index ${imageIndex} out of range [0, ${ctx.images.length})`);
    }
    const image = ctx.images[imageIndex];
    if (!_isPlainObject(image)) throw new Error(`PrismRT: image ${imageIndex} must be an object`);
    let mimeType = typeof image.mimeType === 'string' ? image.mimeType.trim().toLowerCase() : '';
    if (mimeType.includes(';')) mimeType = mimeType.split(';')[0].trim();
    let bytes = null;

    if (image.bufferView !== undefined) {
      if (!Number.isInteger(image.bufferView) || image.bufferView < 0 || image.bufferView >= ctx.bufferViews.length) {
        throw new Error(`PrismRT: image ${imageIndex} bufferView index ${image.bufferView} out of range [0, ${ctx.bufferViews.length})`);
      }
      const bv = ctx.bufferViews[image.bufferView];
      if (bv && _isPlainObject(bv) && _isPlainObject(bv.extensions) && bv.extensions.EXT_meshopt_compression) {
        ctx.warn(WARN.meshopt);
        return null;
      }
      bytes = _readBufferViewBytes(ctx, image.bufferView);
    } else if (image.uri !== undefined) {
      if (typeof image.uri !== 'string') throw new Error(`PrismRT: image ${imageIndex} uri must be a string`);
      const uri = image.uri;
      if (uri.startsWith('data:')) {
        let parsed;
        try { parsed = _parseDataUri(uri); } catch (err) {
          ctx.warn(`Image ${imageIndex} has an invalid data URI (${err.message}); skipped`);
          return null;
        }
        bytes = parsed.bytes;
        if (!mimeType && parsed.mimeType) mimeType = parsed.mimeType;
      } else {
        if (/\.ktx2($|[?#])/i.test(uri)) { ctx.warn(WARN.ktx2); return null; }
        if (typeof fetch !== 'function') {
          ctx.warn(`External image URI "${uri}" cannot be fetched (fetch unavailable); skipped`);
          return null;
        }
        let target = uri;
        if (this.baseUrl) {
          try { target = new URL(uri, this.baseUrl).href; } catch (err) { target = uri; } // 解析失敗時交由 fetch 原樣處理
        }
        let res;
        try { res = await fetch(target); } catch (err) {
          ctx.warn(`Failed to fetch image "${uri}": ${err.message}; skipped`);
          return null;
        }
        if (!res || typeof res.arrayBuffer !== 'function') {
          ctx.warn(`Failed to fetch image "${uri}": invalid response; skipped`);
          return null;
        }
        if (_isFailedResponse(res)) {
          ctx.warn(`Failed to fetch image "${uri}": HTTP ${res.status}; skipped`);
          return null;
        }
        let ab;
        try { ab = await res.arrayBuffer(); } catch (err) {
          ctx.warn(`Failed to read image "${uri}": ${err.message}; skipped`);
          return null;
        }
        bytes = ab instanceof ArrayBuffer ? new Uint8Array(ab) : _toByteView(ab);
        if (!mimeType && res.headers && typeof res.headers.get === 'function') {
          const ct = res.headers.get('content-type');
          if (typeof ct === 'string' && ct.length > 0) mimeType = ct.split(';')[0].trim().toLowerCase();
        }
      }
    } else {
      throw new Error(`PrismRT: image ${imageIndex} has neither bufferView nor uri`);
    }

    if (!bytes || bytes.length === 0) { ctx.warn(`Image ${imageIndex} has no data; skipped`); return null; }
    if (!mimeType) mimeType = _sniffMime(bytes) ?? '';
    if (mimeType === 'image/ktx2' || _isKtx2(bytes)) { ctx.warn(WARN.ktx2); return null; }
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    if (!SUPPORTED_MIME.has(mimeType)) {
      ctx.warn(`Image ${imageIndex} has unsupported mimeType "${mimeType || 'unknown'}"; skipped`);
      return null;
    }

    if (!this.decodeImage && !_defaultDecoderAvailable()) {
      if (!this.noDecoderWarned) {
        this.noDecoderWarned = true;
        ctx.warn(WARN.noDecoder);
      }
      return null;
    }

    let decoded;
    try {
      decoded = this.decodeImage ? await this.decodeImage(bytes, mimeType) : await _defaultDecodeImage(bytes, mimeType);
    } catch (err) {
      ctx.warn(`Failed to decode image ${imageIndex}: ${err && err.message ? err.message : err}; skipped`);
      return null;
    }
    // 解碼器回傳形狀錯誤屬於呼叫端契約違反，大聲失敗
    if (!decoded || typeof decoded !== 'object') {
      throw new Error(`PrismRT: decodeImage must resolve to { width, height, data } for image ${imageIndex}`);
    }
    const { width, height, data } = decoded;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error(`PrismRT: decodeImage returned invalid dimensions (${width}x${height}) for image ${imageIndex}`);
    }
    if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
      throw new Error(`PrismRT: decodeImage data for image ${imageIndex} must be a Uint8Array or Uint8ClampedArray`);
    }
    if (data.length !== width * height * 4) {
      throw new Error(`PrismRT: decodeImage data length ${data.length} for image ${imageIndex} must equal width*height*4 (${width * height * 4})`);
    }
    return { width, height, data };
  }

  finalize(materials) {
    const result = { albedo: null, normal: null, orm: null };
    let any = false;
    for (const role of ['albedo', 'normal', 'orm']) {
      const atlas = this.atlases[role];
      if (atlas && atlas.tileCount > 0) {
        atlas.build();
        result[role] = atlas;
        any = true;
      }
    }
    for (let i = 0; i < materials.length; i++) {
      const pending = this.pending[i] || {};
      for (const mapKey of ['albedo', 'normal', 'orm', 'emissive']) {
        const entry = pending[mapKey];
        if (!entry) continue;
        const atlas = result[entry.role];
        if (!atlas) throw new Error(`PrismRT: internal error: atlas "${entry.role}" is missing tile "${entry.key}"`);
        materials[i].maps[mapKey] = { rect: atlas.uvRect(entry.key), tile: entry.tile };
      }
    }
    return any ? result : null;
  }
}

// ---------- 材質與貼圖解析 ----------

function _wrapMode(value, label) {
  if (value !== WRAP_REPEAT && value !== WRAP_CLAMP && value !== WRAP_MIRRORED) {
    throw new Error(`PrismRT: ${label} has invalid wrap mode ${value}`);
  }
  return value;
}

function _resolveTexture(ctx, texIndex, label) {
  const tex = ctx.textures[texIndex];
  if (!_isPlainObject(tex)) throw new Error(`PrismRT: texture ${texIndex} must be an object`);
  if (tex.extensions !== undefined) {
    if (!_isPlainObject(tex.extensions)) throw new Error(`PrismRT: texture ${texIndex} extensions must be an object`);
    if (tex.extensions.KHR_texture_basisu) { ctx.warn(WARN.basisu); return null; }
    for (const key of Object.keys(tex.extensions)) {
      if (key === 'KHR_texture_basisu' || key === 'EXT_texture_webp') continue;
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  let source = tex.source;
  if (source === undefined && tex.extensions && tex.extensions.EXT_texture_webp) {
    const webp = tex.extensions.EXT_texture_webp;
    if (!_isPlainObject(webp)) throw new Error(`PrismRT: texture ${texIndex} EXT_texture_webp must be an object`);
    source = webp.source;
  }
  if (source === undefined) throw new Error(`PrismRT: texture ${texIndex} has no image source`);
  if (!Number.isInteger(source) || source < 0 || source >= ctx.images.length) {
    throw new Error(`PrismRT: texture ${texIndex} source image index ${source} is invalid or out of range [0, ${ctx.images.length})`);
  }
  let wrapS = WRAP_REPEAT;
  let wrapT = WRAP_REPEAT;
  if (tex.sampler !== undefined) {
    if (!Number.isInteger(tex.sampler) || tex.sampler < 0 || tex.sampler >= ctx.samplers.length) {
      throw new Error(`PrismRT: texture ${texIndex} sampler index ${tex.sampler} is invalid or out of range [0, ${ctx.samplers.length})`);
    }
    const smp = ctx.samplers[tex.sampler];
    if (!_isPlainObject(smp)) throw new Error(`PrismRT: sampler ${tex.sampler} must be an object`);
    if (smp.wrapS !== undefined) wrapS = _wrapMode(smp.wrapS, `sampler ${tex.sampler} wrapS`);
    if (smp.wrapT !== undefined) wrapT = _wrapMode(smp.wrapT, `sampler ${tex.sampler} wrapT`);
  }
  if (wrapS === WRAP_MIRRORED || wrapT === WRAP_MIRRORED) {
    ctx.warn('Sampler MIRRORED_REPEAT (33648) is not supported; treated as CLAMP_TO_EDGE');
  }
  return { imageIndex: source, tile: wrapS === WRAP_REPEAT && wrapT === WRAP_REPEAT };
}

function _resolveTextureRef(ctx, texInfo, label) {
  if (!_isPlainObject(texInfo)) throw new Error(`PrismRT: ${label} must be a textureInfo object`);
  const texCoord = texInfo.texCoord ?? 0;
  if (!Number.isInteger(texCoord) || texCoord < 0) throw new Error(`PrismRT: ${label} texCoord must be a non-negative integer`);
  if (texCoord !== 0) {
    ctx.warn(`textureInfo.texCoord ${texCoord} is not supported; only TEXCOORD_0 is used; texture skipped`);
    return null;
  }
  if (texInfo.extensions !== undefined) {
    if (!_isPlainObject(texInfo.extensions)) throw new Error(`PrismRT: ${label} extensions must be an object`);
    if (texInfo.extensions.KHR_texture_transform) ctx.warn(WARN.textureTransform);
    for (const key of Object.keys(texInfo.extensions)) {
      if (key === 'KHR_texture_transform') continue;
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  const texIndex = texInfo.index;
  if (!Number.isInteger(texIndex) || texIndex < 0 || texIndex >= ctx.textures.length) {
    throw new Error(`PrismRT: ${label} texture index ${texIndex} is invalid or out of range [0, ${ctx.textures.length})`);
  }
  return _resolveTexture(ctx, texIndex, label);
}

async function _buildMaterial(ctx, packer, index) {
  const gm = ctx.materialsJson[index];
  if (!_isPlainObject(gm)) throw new Error(`PrismRT: material ${index} must be an object`);
  const name = (typeof gm.name === 'string' && gm.name.length > 0) ? gm.name : `material_${index}`;
  const pbr = gm.pbrMetallicRoughness === undefined ? {} : gm.pbrMetallicRoughness;
  if (!_isPlainObject(pbr)) throw new Error(`PrismRT: material "${name}" pbrMetallicRoughness must be an object`);

  const baseFactor = _numberArray(pbr.baseColorFactor, 4, [1, 1, 1, 1], `material "${name}" baseColorFactor`);
  const metallic = _finite(pbr.metallicFactor, 1, `material "${name}" metallicFactor`);
  const roughness = _finite(pbr.roughnessFactor, 1, `material "${name}" roughnessFactor`);
  const emissiveFactor = _numberArray(gm.emissiveFactor, 3, [0, 0, 0], `material "${name}" emissiveFactor`);
  let emissiveStrength = 1;
  if (gm.extensions !== undefined) {
    if (!_isPlainObject(gm.extensions)) throw new Error(`PrismRT: material "${name}" extensions must be an object`);
    for (const key of Object.keys(gm.extensions)) {
      if (key === 'KHR_materials_emissive_strength') {
        const ext = gm.extensions[key];
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: material "${name}" KHR_materials_emissive_strength must be an object`);
        if (ext.emissiveStrength !== undefined) {
          emissiveStrength = _finite(ext.emissiveStrength, 1, `material "${name}" emissiveStrength`);
          if (emissiveStrength < 0) throw new Error(`PrismRT: material "${name}" emissiveStrength must be >= 0`);
        }
      } else if (!KNOWN_EXTENSIONS.has(key) || key.startsWith('KHR_materials_')) {
        _unknownExtensionWarn(ctx, key);
      }
    }
  }

  const alphaMode = gm.alphaMode === undefined ? 'OPAQUE' : gm.alphaMode;
  if (typeof alphaMode !== 'string') throw new Error(`PrismRT: material "${name}" alphaMode must be a string`);
  if (alphaMode === 'MASK') {
    ctx.warn('alphaMode "MASK" is not supported; approximated as OPAQUE');
  } else if (alphaMode !== 'OPAQUE' && alphaMode !== 'BLEND') {
    ctx.warn(`Unknown alphaMode "${alphaMode}" treated as OPAQUE`);
  }

  let doubleSided = false;
  if (gm.doubleSided !== undefined) {
    if (typeof gm.doubleSided !== 'boolean') throw new Error(`PrismRT: material "${name}" doubleSided must be a boolean`);
    doubleSided = gm.doubleSided;
  }
  let normalScale = 1;
  if (gm.normalTexture !== undefined) {
    if (!_isPlainObject(gm.normalTexture)) throw new Error(`PrismRT: material "${name}" normalTexture must be an object`);
    if (gm.normalTexture.scale !== undefined) normalScale = _finite(gm.normalTexture.scale, 1, `material "${name}" normalTexture.scale`);
  }

  const pending = {};

  if (pbr.baseColorTexture !== undefined) {
    const ref = _resolveTextureRef(ctx, pbr.baseColorTexture, `material "${name}" baseColorTexture`);
    if (ref) {
      const img = await packer.ensureImage(ref.imageIndex);
      if (img) {
        const key = `albedo:${ref.imageIndex}`;
        packer.addTile('albedo', key, img);
        pending.albedo = { role: 'albedo', key, tile: ref.tile };
      }
    }
  }

  if (gm.normalTexture !== undefined) {
    const ref = _resolveTextureRef(ctx, gm.normalTexture, `material "${name}" normalTexture`);
    if (ref) {
      const img = await packer.ensureImage(ref.imageIndex);
      if (img) {
        const key = `normal:${ref.imageIndex}`;
        packer.addTile('normal', key, img);
        pending.normal = { role: 'normal', key, tile: ref.tile };
      }
    }
  }

  if (gm.emissiveTexture !== undefined) {
    const ref = _resolveTextureRef(ctx, gm.emissiveTexture, `material "${name}" emissiveTexture`);
    if (ref) {
      const img = await packer.ensureImage(ref.imageIndex);
      if (img) {
        const key = `emissive:${ref.imageIndex}`;
        packer.addTile('albedo', key, img);
        pending.emissive = { role: 'albedo', key, tile: ref.tile };
      }
    }
  }

  const occInfo = gm.occlusionTexture !== undefined ? _resolveTextureRef(ctx, gm.occlusionTexture, `material "${name}" occlusionTexture`) : null;
  const mrInfo = pbr.metallicRoughnessTexture !== undefined ? _resolveTextureRef(ctx, pbr.metallicRoughnessTexture, `material "${name}" metallicRoughnessTexture`) : null;
  if (occInfo || mrInfo) {
    const occImg = occInfo ? await packer.ensureImage(occInfo.imageIndex) : null;
    const mrImg = mrInfo ? await packer.ensureImage(mrInfo.imageIndex) : null;
    if (occImg || mrImg) {
      const key = `orm:${occImg ? occInfo.imageIndex : 'x'}:${mrImg ? mrInfo.imageIndex : 'x'}`;
      const tile = mrImg ? mrInfo.tile : occInfo.tile;
      packer.addTile('orm', key, _combineOrm(occImg, mrImg));
      pending.orm = { role: 'orm', key, tile };
    }
  }

  const material = new Material({
    name,
    baseColor: [baseFactor[0], baseFactor[1], baseFactor[2]], // glTF baseColorFactor 已是 linear
    opacity: baseFactor[3],
    metallic,
    roughness,
    emissive: [emissiveFactor[0], emissiveFactor[1], emissiveFactor[2]],
    emissiveStrength,
    normalScale,
    doubleSided,
  });
  return { material, pending };
}

// ---------- 幾何（primitive → Geometry） ----------

function _buildPrimitiveGeometry(ctx, meshIndex, primIndex, prim, geometryName) {
  const label = `mesh ${meshIndex} primitive ${primIndex}`;
  const mode = prim.mode === undefined ? 4 : prim.mode;
  if (typeof mode !== 'number' || !Number.isInteger(mode)) throw new Error(`PrismRT: ${label} mode must be an integer`);
  if (mode !== 4) {
    ctx.warn(`Primitive mode ${mode} is not supported (only TRIANGLES mode 4); skipped primitive`);
    return null;
  }
  if (prim.extensions !== undefined) {
    if (!_isPlainObject(prim.extensions)) throw new Error(`PrismRT: ${label} extensions must be an object`);
    if (prim.extensions.KHR_draco_mesh_compression) { ctx.warn(WARN.draco); return null; }
    for (const key of Object.keys(prim.extensions)) {
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  if (prim.targets !== undefined) {
    if (!Array.isArray(prim.targets)) throw new Error(`PrismRT: ${label} targets must be an array`);
    if (prim.targets.length > 0) ctx.warn(WARN.morph);
  }
  const attributes = prim.attributes;
  if (!_isPlainObject(attributes)) throw new Error(`PrismRT: ${label} missing attributes`);
  if (attributes.POSITION === undefined) throw new Error(`PrismRT: ${label} missing POSITION attribute`);

  // 壓縮資料無法解讀：整顆 primitive 跳過（先偵測，避免讀出亂數）
  for (const key of Object.keys(attributes)) {
    if (_accessorUsesMeshopt(ctx, attributes[key])) { ctx.warn(WARN.meshopt); return null; }
  }
  if (prim.indices !== undefined && _accessorUsesMeshopt(ctx, prim.indices)) { ctx.warn(WARN.meshopt); return null; }

  const posRes = _readAccessor(ctx, attributes.POSITION);
  if (posRes.type !== 'VEC3' || posRes.componentType !== 5126) {
    throw new Error(`PrismRT: ${label} POSITION accessor must be VEC3 FLOAT (got ${posRes.type} componentType ${posRes.componentType})`);
  }
  const vertexCount = posRes.count;
  if (vertexCount === 0) { ctx.warn('Primitive has no vertices; skipped primitive'); return null; }
  const positions = posRes.data;

  let indices;
  if (prim.indices !== undefined) {
    const idxRes = _readAccessor(ctx, prim.indices);
    if (idxRes.type !== 'SCALAR') throw new Error(`PrismRT: ${label} index accessor must be SCALAR (got ${idxRes.type})`);
    if (idxRes.normalized || (idxRes.componentType !== 5121 && idxRes.componentType !== 5123 && idxRes.componentType !== 5125)) {
      throw new Error(`PrismRT: ${label} index accessor must be non-normalized UNSIGNED_BYTE/UNSIGNED_SHORT/UNSIGNED_INT`);
    }
    if (idxRes.count % 3 !== 0) throw new Error(`PrismRT: ${label} index count ${idxRes.count} is not a multiple of 3 for TRIANGLES`);
    indices = new Uint32Array(idxRes.count);
    for (let i = 0; i < idxRes.count; i++) {
      const v = idxRes.data[i];
      if (v >= vertexCount) throw new Error(`PrismRT: ${label} index ${v} at position ${i} is out of range [0, ${vertexCount})`);
      indices[i] = v;
    }
  } else {
    if (vertexCount % 3 !== 0) throw new Error(`PrismRT: ${label} non-indexed TRIANGLES vertex count ${vertexCount} is not a multiple of 3`);
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  }
  if (indices.length === 0) { ctx.warn('Primitive has no triangles; skipped primitive'); return null; }

  let normals;
  if (attributes.NORMAL !== undefined) {
    const nrmRes = _readAccessor(ctx, attributes.NORMAL);
    if (nrmRes.type !== 'VEC3') throw new Error(`PrismRT: ${label} NORMAL accessor must be VEC3 (got ${nrmRes.type})`);
    if (nrmRes.componentType !== 5126 && !nrmRes.normalized) throw new Error(`PrismRT: ${label} NORMAL accessor must be FLOAT or normalized integer`);
    if (nrmRes.count !== vertexCount) throw new Error(`PrismRT: ${label} NORMAL count ${nrmRes.count} does not match POSITION count ${vertexCount}`);
    const raw = nrmRes.data;
    normals = new Float32Array(vertexCount * 3);
    let degenerate = false;
    for (let i = 0; i < vertexCount; i++) {
      const nx = raw[i * 3], ny = raw[i * 3 + 1], nz = raw[i * 3 + 2];
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) throw new Error(`PrismRT: ${label} NORMAL accessor contains non-finite values`);
      const len = Math.hypot(nx, ny, nz);
      if (!(len > 1e-12)) { degenerate = true; continue; }
      normals[i * 3] = nx / len;
      normals[i * 3 + 1] = ny / len;
      normals[i * 3 + 2] = nz / len;
    }
    if (degenerate) {
      ctx.warn('NORMAL accessor contains zero-length normals; filled from geometry');
      const fallback = computeNormals(positions, indices);
      for (let i = 0; i < vertexCount; i++) {
        if (normals[i * 3] === 0 && normals[i * 3 + 1] === 0 && normals[i * 3 + 2] === 0) {
          normals[i * 3] = fallback[i * 3];
          normals[i * 3 + 1] = fallback[i * 3 + 1];
          normals[i * 3 + 2] = fallback[i * 3 + 2];
        }
      }
    }
  } else {
    normals = computeNormals(positions, indices);
  }

  let uvs;
  if (attributes.TEXCOORD_0 !== undefined) {
    const uvRes = _readAccessor(ctx, attributes.TEXCOORD_0);
    if (uvRes.type !== 'VEC2') throw new Error(`PrismRT: ${label} TEXCOORD_0 accessor must be VEC2 (got ${uvRes.type})`);
    const validComp = uvRes.componentType === 5126 || ((uvRes.componentType === 5121 || uvRes.componentType === 5123) && uvRes.normalized);
    if (!validComp) throw new Error(`PrismRT: ${label} TEXCOORD_0 accessor must be FLOAT or normalized UNSIGNED_BYTE/UNSIGNED_SHORT`);
    if (uvRes.count !== vertexCount) throw new Error(`PrismRT: ${label} TEXCOORD_0 count ${uvRes.count} does not match POSITION count ${vertexCount}`);
    const raw = uvRes.data;
    uvs = new Float32Array(vertexCount * 2);
    for (let i = 0; i < vertexCount * 2; i++) {
      const v = raw[i];
      if (!Number.isFinite(v)) throw new Error(`PrismRT: ${label} TEXCOORD_0 accessor contains non-finite values`);
      uvs[i] = v;
    }
  } else {
    uvs = new Float32Array(vertexCount * 2);
  }

  let tangents = null;
  if (attributes.TANGENT !== undefined) {
    const tanRes = _readAccessor(ctx, attributes.TANGENT);
    if (tanRes.type !== 'VEC4') throw new Error(`PrismRT: ${label} TANGENT accessor must be VEC4 (got ${tanRes.type})`);
    if (tanRes.componentType !== 5126 && !tanRes.normalized) throw new Error(`PrismRT: ${label} TANGENT accessor must be FLOAT or normalized integer`);
    if (tanRes.count !== vertexCount) throw new Error(`PrismRT: ${label} TANGENT count ${tanRes.count} does not match POSITION count ${vertexCount}`);
    const raw = tanRes.data;
    const out = new Float32Array(vertexCount * 4);
    let degenerate = false;
    for (let i = 0; i < vertexCount; i++) {
      const tx0 = raw[i * 4], ty0 = raw[i * 4 + 1], tz0 = raw[i * 4 + 2], tw = raw[i * 4 + 3];
      if (!Number.isFinite(tx0) || !Number.isFinite(ty0) || !Number.isFinite(tz0) || !Number.isFinite(tw)) {
        throw new Error(`PrismRT: ${label} TANGENT accessor contains non-finite values`);
      }
      const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
      const ndt = nx * tx0 + ny * ty0 + nz * tz0;
      const tx = tx0 - nx * ndt, ty = ty0 - ny * ndt, tz = tz0 - nz * ndt;
      const len = Math.hypot(tx, ty, tz);
      if (!(len > 1e-8)) { degenerate = true; break; }
      out[i * 4] = tx / len;
      out[i * 4 + 1] = ty / len;
      out[i * 4 + 2] = tz / len;
      out[i * 4 + 3] = tw < 0 ? -1 : 1;
    }
    if (degenerate) {
      ctx.warn('TANGENT accessor contains degenerate tangents; recomputed');
      tangents = null;
    } else {
      tangents = out;
    }
  }

  const curvature = computeCurvature(positions, normals, indices);
  const geometry = new Geometry({ positions, normals, uvs, tangents, curvature, indices, name: geometryName });
  geometry.ensureAttributes();
  geometry.computeBounds();
  return geometry;
}

// ---------- 節點階層 ----------

function _applyNodeTransform(node, nodeIndex, object) {
  const hasMatrix = node.matrix !== undefined;
  const hasTRS = node.translation !== undefined || node.rotation !== undefined || node.scale !== undefined;
  if (hasMatrix && hasTRS) throw new Error(`PrismRT: node ${nodeIndex} defines both matrix and TRS; they are mutually exclusive`);
  if (hasMatrix) {
    const m = node.matrix;
    if (!Array.isArray(m) || m.length !== 16) throw new Error(`PrismRT: node ${nodeIndex} matrix must be an array of 16 numbers`);
    for (let i = 0; i < 16; i++) {
      if (typeof m[i] !== 'number' || !Number.isFinite(m[i])) throw new Error(`PrismRT: node ${nodeIndex} matrix[${i}] must be a finite number`);
    }
    const mat = new Mat4().fromArray(m);
    mat.decompose(object.position, object.quaternion, object.scale);
    const vals = [
      object.position.x, object.position.y, object.position.z,
      object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w,
      object.scale.x, object.scale.y, object.scale.z,
    ];
    for (const v of vals) if (!Number.isFinite(v)) throw new Error(`PrismRT: node ${nodeIndex} matrix cannot be decomposed`);
    const ql = Math.hypot(object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w);
    if (ql > 1e-12) object.quaternion.normalize(); else object.quaternion.identity();
  } else if (hasTRS) {
    if (node.translation !== undefined) {
      const t = _numberArray(node.translation, 3, [0, 0, 0], `node ${nodeIndex} translation`);
      object.position.set(t[0], t[1], t[2]);
    }
    if (node.rotation !== undefined) {
      const r = _numberArray(node.rotation, 4, [0, 0, 0, 1], `node ${nodeIndex} rotation`);
      const len = Math.hypot(r[0], r[1], r[2], r[3]);
      if (!(len > 1e-12)) throw new Error(`PrismRT: node ${nodeIndex} rotation quaternion has zero length`);
      object.quaternion.set(r[0] / len, r[1] / len, r[2] / len, r[3] / len);
    }
    if (node.scale !== undefined) {
      const s = _numberArray(node.scale, 3, [1, 1, 1], `node ${nodeIndex} scale`);
      object.scale.set(s[0], s[1], s[2]);
    }
  }
}

function _buildHierarchy(ctx, materials, defaultHolder) {
  const { nodes, meshes, scenes } = ctx;
  const gltfMaterialCount = ctx.materialsJson.length;
  let rootName = 'glb_root';
  let rootNodeIndices;
  if (scenes.length > 0) {
    const sceneIndex = ctx.json.scene === undefined ? 0 : ctx.json.scene;
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= scenes.length) {
      throw new Error(`PrismRT: scene index ${sceneIndex} out of range [0, ${scenes.length})`);
    }
    const sceneDef = scenes[sceneIndex];
    if (!_isPlainObject(sceneDef)) throw new Error(`PrismRT: scene ${sceneIndex} must be an object`);
    if (typeof sceneDef.name === 'string' && sceneDef.name.length > 0) rootName = sceneDef.name;
    rootNodeIndices = sceneDef.nodes === undefined ? [] : sceneDef.nodes;
    if (!Array.isArray(rootNodeIndices)) throw new Error(`PrismRT: scene ${sceneIndex} nodes must be an array`);
  } else {
    if (ctx.json.scene !== undefined) throw new Error(`PrismRT: glTF defines scene index ${ctx.json.scene} but "scenes" is missing or empty`);
    const isChild = new Set();
    for (const n of nodes) {
      if (_isPlainObject(n) && Array.isArray(n.children)) for (const c of n.children) isChild.add(c);
    }
    rootNodeIndices = nodes.map((_, i) => i).filter((i) => !isChild.has(i));
  }

  const root = new Group(rootName);
  const visiting = new Set();
  const built = new Set();

  const getDefaultMaterial = () => {
    if (!defaultHolder.material) {
      defaultHolder.material = Material.fromPreset('default');
      materials.push(defaultHolder.material);
    }
    return defaultHolder.material;
  };

  const buildNode = (nodeIndex) => {
    if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= nodes.length) {
      throw new Error(`PrismRT: node index ${nodeIndex} out of range [0, ${nodes.length})`);
    }
    if (visiting.has(nodeIndex)) throw new Error(`PrismRT: node hierarchy contains a cycle at node ${nodeIndex}`);
    if (built.has(nodeIndex)) throw new Error(`PrismRT: node ${nodeIndex} is referenced more than once (shared nodes are not supported)`);
    visiting.add(nodeIndex);
    const node = nodes[nodeIndex];
    if (!_isPlainObject(node)) throw new Error(`PrismRT: node ${nodeIndex} must be an object`);
    const nodeName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : `node_${nodeIndex}`;
    if (node.skin !== undefined) ctx.warn(WARN.skins);
    if (node.extensions !== undefined) {
      if (!_isPlainObject(node.extensions)) throw new Error(`PrismRT: node ${nodeIndex} extensions must be an object`);
      for (const key of Object.keys(node.extensions)) {
        if (key === 'KHR_lights_punctual') ctx.warn(WARN.lights);
        else if (key === 'EXT_mesh_gpu_instancing') ctx.warn(WARN.gpuInstancing);
        else if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
      }
    }
    // node.camera 忽略（不載入相機）

    let object;
    if (node.mesh !== undefined) {
      if (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshes.length) {
        throw new Error(`PrismRT: node ${nodeIndex} mesh index ${node.mesh} out of range [0, ${meshes.length})`);
      }
      const mesh = meshes[node.mesh];
      if (!_isPlainObject(mesh)) throw new Error(`PrismRT: mesh ${node.mesh} must be an object`);
      if (!Array.isArray(mesh.primitives)) throw new Error(`PrismRT: mesh ${node.mesh} primitives must be an array`);
      const meshName = (typeof mesh.name === 'string' && mesh.name.length > 0) ? mesh.name : `mesh_${node.mesh}`;
      const baseName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : meshName;
      const prims = mesh.primitives;
      const builtMeshes = [];
      for (let p = 0; p < prims.length; p++) {
        const prim = prims[p];
        if (!_isPlainObject(prim)) throw new Error(`PrismRT: mesh ${node.mesh} primitive ${p} must be an object`);
        const geometryName = prims.length > 1 ? `${meshName}_primitive_${p}` : meshName;
        const geometry = _buildPrimitiveGeometry(ctx, node.mesh, p, prim, geometryName);
        if (!geometry) continue;
        let material;
        if (prim.material === undefined) {
          material = getDefaultMaterial();
        } else {
          if (!Number.isInteger(prim.material) || prim.material < 0 || prim.material >= gltfMaterialCount) {
            throw new Error(`PrismRT: mesh ${node.mesh} primitive ${p} material index ${prim.material} out of range [0, ${gltfMaterialCount})`);
          }
          material = materials[prim.material];
        }
        const meshObjectName = prims.length > 1 ? `${baseName}_primitive_${p}` : baseName;
        builtMeshes.push(new Mesh(geometry, material, { name: meshObjectName }));
      }
      if (prims.length === 1 && builtMeshes.length === 1) {
        object = builtMeshes[0];
      } else {
        const group = new Group(baseName);
        for (const m of builtMeshes) group.add(m);
        object = group;
      }
    } else {
      object = new Group(nodeName);
    }
    _applyNodeTransform(node, nodeIndex, object);
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) throw new Error(`PrismRT: node ${nodeIndex} children must be an array`);
      for (const childIndex of node.children) object.add(buildNode(childIndex));
    }
    visiting.delete(nodeIndex);
    built.add(nodeIndex);
    return object;
  };

  for (const idx of rootNodeIndices) root.add(buildNode(idx));
  return root;
}

// ---------- 公開 API ----------

/**
 * 解析 glTF 2.0 二進位（GLB）資料。
 * @param {ArrayBuffer} arrayBuffer
 * @param {{decodeImage?: (bytes: Uint8Array, mimeType: string) => Promise<{width:number,height:number,data:Uint8Array|Uint8ClampedArray}>, atlasMaxSize?: number, baseUrl?: string}} [options]
 * @returns {Promise<{root: Group, atlases: {albedo: TextureAtlas|null, normal: TextureAtlas|null, orm: TextureAtlas|null}|null, materials: Material[], warnings: string[]}>}
 */
export async function parseGLB(arrayBuffer, options = {}) {
  const opts = _normalizeParseOptions(options);
  const bytes = _toByteView(arrayBuffer);
  const { json, bin } = _parseContainer(bytes);
  _validateAsset(json);

  const warnings = [];
  const warningSet = new Set();
  const warn = (message) => {
    if (typeof message !== 'string' || message.length === 0) throw new Error('PrismRT: internal warning must be a non-empty string');
    if (!warningSet.has(message)) { warningSet.add(message); warnings.push(message); }
  };

  const ctx = _createContext(json, bin, warn);
  _emitTopLevelWarnings(ctx);

  const packer = new _AtlasPacker(ctx, opts.decodeImage, opts.atlasMaxSize, opts.baseUrl);
  const materials = [];
  for (let i = 0; i < ctx.materialsJson.length; i++) {
    const { material, pending } = await _buildMaterial(ctx, packer, i);
    materials.push(material);
    packer.pending.push(pending);
  }
  const atlases = packer.finalize(materials);

  const defaultHolder = { material: null };
  const root = _buildHierarchy(ctx, materials, defaultHolder);
  root.userData.prismAtlases = atlases;
  root.userData.warnings = warnings;
  root.userData.materials = materials;
  return { root, atlases, materials, warnings };
}

/**
 * 由 URL 載入 GLB；回傳 root Group，並將 atlases / warnings / materials 掛在 root.userData。
 * @param {string} url
 * @param {{decodeImage?: Function, atlasMaxSize?: number}} [options]
 * @returns {Promise<Group>}
 */
export async function loadGLB(url, options = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) throw new Error('PrismRT: loadGLB requires a non-empty url string');
  if (!_isPlainObject(options)) throw new Error('PrismRT: loadGLB options must be an object');
  const opts = _normalizeParseOptions(options); // 先驗證參數，避免帶著錯誤選項發網路請求
  if (typeof fetch !== 'function') throw new Error('PrismRT: loadGLB requires fetch() to be available');
  const rawUrl = url.trim();
  let response;
  try {
    response = await fetch(rawUrl);
  } catch (err) {
    throw new Error(`PrismRT: loadGLB failed to fetch "${rawUrl}" (${err && err.message ? err.message : err})`);
  }
  if (!response || typeof response.arrayBuffer !== 'function') {
    throw new Error(`PrismRT: loadGLB fetch("${rawUrl}") returned an invalid response`);
  }
  if (_isFailedResponse(response)) {
    const statusText = typeof response.statusText === 'string' && response.statusText ? ` ${response.statusText}` : '';
    throw new Error(`PrismRT: loadGLB failed to fetch "${rawUrl}" (HTTP ${response.status}${statusText})`);
  }
  let arrayBuffer;
  try {
    arrayBuffer = await response.arrayBuffer();
  } catch (err) {
    throw new Error(`PrismRT: loadGLB failed to read response body from "${rawUrl}" (${err && err.message ? err.message : err})`);
  }
  const baseUrl = opts.baseUrl === null ? rawUrl : opts.baseUrl;
  const parsed = await parseGLB(arrayBuffer, { ...options, baseUrl });
  parsed.root.userData.prismAtlases = parsed.atlases;
  parsed.root.userData.warnings = parsed.warnings;
  parsed.root.userData.materials = parsed.materials;
  return parsed.root;
}
