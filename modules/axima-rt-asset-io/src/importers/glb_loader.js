// Axima-RT glTF 2.0 二進位（GLB）載入器：純 CPU 解析、影像解碼可注入（契約見 AGENTS.md §10、§12）

import { Mat4, Vec3, radToDeg, computeNormals, computeCurvature } from '../core/math.js';
import { Geometry } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh, Light } from '../core/scene.js';
import { TextureAtlas } from '../core/texture_atlas.js';
import { AnimationClip } from '../core/animation.js';
import { Bone, SkinnedMesh } from '../core/skinning.js';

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

const ACCESSOR_TYPES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

const WRAP_REPEAT = 10497;
const WRAP_CLAMP = 33071;
const WRAP_MIRRORED = 33648;

const SUPPORTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

// 已實作的擴充：不發 warning
const SUPPORTED_EXTENSIONS = new Set([
  'KHR_materials_emissive_strength',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_ior',
  'KHR_materials_clearcoat',
  'KHR_materials_sheen',
  'KHR_materials_unlit',
  'KHR_lights_punctual',
  'KHR_texture_basisu',
  'KHR_texture_transform',
  'EXT_texture_webp',
]);

// 已認識但未支援（使用處發固定 warning）；其餘為未知擴充
const KNOWN_EXTENSIONS = new Set([
  'KHR_materials_emissive_strength',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_ior',
  'KHR_materials_clearcoat',
  'KHR_materials_sheen',
  'KHR_materials_unlit',
  'KHR_lights_punctual',
  'KHR_texture_basisu',
  'EXT_texture_webp',
  'KHR_draco_mesh_compression',
  'KHR_texture_transform',
  'EXT_meshopt_compression',
  'EXT_mesh_gpu_instancing',
]);

const WARN = Object.freeze({
  draco: 'KHR_draco_mesh_compression is not supported; primitive skipped',
  meshopt: 'EXT_meshopt_compression is not supported; compressed data skipped',
  gpuInstancing: 'EXT_mesh_gpu_instancing is not supported; ignored',
  noDecoder: 'no image decoder available; textures skipped',
});

// KTX2 未壓縮 RGBA8 格式
const KTX2_VK_FORMAT_R8G8B8A8_UNORM = 37;
const KTX2_VK_FORMAT_R8G8B8A8_SRGB = 43;
const KTX2_HEADER_BYTES = 80;
const KTX2_LEVEL_ENTRY_BYTES = 24;
const MAX_SPOT_ANGLE_DEG = 89.5;

function _isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function _finite(value, fallback, label) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Axima-RT: ${label} must be a finite number`);
  return value;
}

function _numberArray(value, length, fallback, label) {
  if (value === undefined) return fallback.slice();
  if (!Array.isArray(value) || value.length !== length) throw new Error(`Axima-RT: ${label} must be an array of ${length} numbers`);
  for (let i = 0; i < length; i++) {
    if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) throw new Error(`Axima-RT: ${label}[${i}] must be a finite number`);
  }
  return value.slice();
}

function _list(json, key) {
  const value = json[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Axima-RT: glTF "${key}" must be an array`);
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
  if (s.length % 4 === 1) throw new Error('Axima-RT: invalid base64 length');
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
    if (c0 < 0 || c1 < 0) throw new Error('Axima-RT: invalid base64 character');
    const ch2 = s.charCodeAt(i + 2);
    const ch3 = s.charCodeAt(i + 3);
    if (ch2 === 61) {
      if (!isLast || ch3 !== 61) throw new Error('Axima-RT: invalid base64 padding');
      const v = (c0 << 18) | (c1 << 12);
      out[o++] = (v >> 16) & 255;
    } else if (ch3 === 61) {
      if (!isLast) throw new Error('Axima-RT: invalid base64 padding');
      const c2 = val(ch2);
      if (c2 < 0) throw new Error('Axima-RT: invalid base64 character');
      const v = (c0 << 18) | (c1 << 12) | (c2 << 6);
      out[o++] = (v >> 16) & 255;
      out[o++] = (v >> 8) & 255;
    } else {
      const c2 = val(ch2);
      const c3 = val(ch3);
      if (c2 < 0 || c3 < 0) throw new Error('Axima-RT: invalid base64 character');
      const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
      out[o++] = (v >> 16) & 255;
      out[o++] = (v >> 8) & 255;
      out[o++] = v & 255;
    }
  }
  return out;
}

function _parseDataUri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) throw new Error('Axima-RT: not a data URI');
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('Axima-RT: malformed data URI (missing comma)');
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
        if (i + 2 >= payload.length) throw new Error('Axima-RT: malformed percent-encoding in data URI (truncated %XX)');
        const hi = hexVal(payload.charCodeAt(i + 1));
        const lo = hexVal(payload.charCodeAt(i + 2));
        if (hi < 0 || lo < 0) throw new Error(`Axima-RT: malformed percent-encoding in data URI ("${payload.slice(i, i + 3)}")`);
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

// ---------- KTX2 ----------

function _ktx2View(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Axima-RT: readKtx2 requires an ArrayBuffer or Uint8Array');
}

function _readU64(dv, offset, label) {
  const lo = dv.getUint32(offset, true);
  const hi = dv.getUint32(offset + 4, true);
  if (hi > 0x1fffff) throw new Error(`Axima-RT: invalid KTX2 ${label} (out of range)`);
  const value = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(value)) throw new Error(`Axima-RT: invalid KTX2 ${label} (out of range)`);
  return value;
}

/**
 * 解析 KTX2 容器標頭與 level 0 索引。
 * vkFormat 37/43（RGBA8 UNORM/SRGB）且 supercompression 0 時，data 為 level 0 緊密排列的 RGBA8 像素（width*height*4）；
 * 其餘格式 data 為 null（由呼叫端委派 decodeKtx2 hook 或警告跳過）；可解碼但 level 資料不足時 error 為原因字串。
 * @param {ArrayBuffer|ArrayBufferView} bytes
 * @returns {{width:number, height:number, vkFormat:number, supercompression:number, levelCount:number, levelByteOffset:number, levelByteLength:number, data:Uint8Array|null, error:string|null}}
 */
export function readKtx2(bytes) {
  const u8 = _ktx2View(bytes);
  if (u8.length < 12) throw new Error(`Axima-RT: invalid KTX2 data: ${u8.length} bytes is shorter than the 12-byte identifier`);
  if (!_isKtx2(u8)) throw new Error('Axima-RT: invalid KTX2 identifier');
  if (u8.length < KTX2_HEADER_BYTES) {
    throw new Error(`Axima-RT: invalid KTX2 data: ${u8.length} bytes is shorter than the ${KTX2_HEADER_BYTES}-byte header`);
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const vkFormat = dv.getUint32(12, true);
  const width = dv.getUint32(20, true);
  const height = dv.getUint32(24, true);
  const levelCountRaw = dv.getUint32(40, true);
  const supercompression = dv.getUint32(44, true);
  if (width === 0 || height === 0) throw new Error(`Axima-RT: invalid KTX2 dimensions ${width}x${height}`);
  // 規格：levelCount 為 0 時視為僅 level 0
  const levelCount = levelCountRaw === 0 ? 1 : levelCountRaw;
  if (levelCount > 64) throw new Error(`Axima-RT: invalid KTX2 levelCount ${levelCountRaw}`);
  const levelIndexBytes = levelCount * KTX2_LEVEL_ENTRY_BYTES;
  if (KTX2_HEADER_BYTES + levelIndexBytes > u8.length) {
    throw new Error(`Axima-RT: invalid KTX2 data: level index (${levelIndexBytes} bytes at offset ${KTX2_HEADER_BYTES}) exceeds file length ${u8.length}`);
  }
  const levelByteOffset = _readU64(dv, KTX2_HEADER_BYTES, 'level 0 byteOffset');
  const levelByteLength = _readU64(dv, KTX2_HEADER_BYTES + 8, 'level 0 byteLength');
  if (levelByteOffset + levelByteLength > u8.length) {
    throw new Error(`Axima-RT: invalid KTX2 data: level 0 range [${levelByteOffset}, ${levelByteOffset + levelByteLength}) exceeds file length ${u8.length}`);
  }
  const result = {
    width,
    height,
    vkFormat,
    supercompression,
    levelCount: levelCountRaw,
    levelByteOffset,
    levelByteLength,
    data: null,
    error: null,
  };
  if (supercompression === 0 && (vkFormat === KTX2_VK_FORMAT_R8G8B8A8_UNORM || vkFormat === KTX2_VK_FORMAT_R8G8B8A8_SRGB)) {
    const required = width * height * 4;
    if (!Number.isSafeInteger(required)) {
      result.error = `dimensions ${width}x${height} exceed supported size`;
      return result;
    }
    if (levelByteLength < required) {
      result.error = `level 0 byteLength ${levelByteLength} is smaller than ${required} required for ${width}x${height} RGBA8`;
      return result;
    }
    result.data = u8.slice(levelByteOffset, levelByteOffset + required);
  }
  return result;
}

// ---------- 容器解析（12-byte header + chunks） ----------

function _normalizeParseOptions(options) {
  if (options === undefined) options = {};
  if (!_isPlainObject(options)) throw new Error('Axima-RT: parseGLB options must be an object');
  const { decodeImage, decodeKtx2, atlasMaxSize = 4096, baseUrl = null } = options;
  if (decodeImage !== undefined && decodeImage !== null && typeof decodeImage !== 'function') {
    throw new Error('Axima-RT: parseGLB decodeImage must be a function');
  }
  if (decodeKtx2 !== undefined && decodeKtx2 !== null && typeof decodeKtx2 !== 'function') {
    throw new Error('Axima-RT: parseGLB decodeKtx2 must be a function');
  }
  if (!Number.isInteger(atlasMaxSize) || atlasMaxSize < 16 || (atlasMaxSize & (atlasMaxSize - 1)) !== 0) {
    throw new Error(`Axima-RT: parseGLB atlasMaxSize must be a power of two >= 16 (got ${atlasMaxSize})`);
  }
  if (baseUrl !== null && typeof baseUrl !== 'string') throw new Error('Axima-RT: parseGLB baseUrl must be a string');
  return { decodeImage: decodeImage ?? null, decodeKtx2: decodeKtx2 ?? null, atlasMaxSize, baseUrl };
}

function _toByteView(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Axima-RT: parseGLB requires an ArrayBuffer');
}

function _parseContainer(bytes) {
  if (bytes.byteLength < 12) throw new Error(`Axima-RT: GLB data too short (${bytes.byteLength} bytes; need at least 12)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Axima-RT: invalid GLB magic 0x${magic.toString(16).padStart(8, '0')} (expected 0x${GLB_MAGIC.toString(16).padStart(8, '0')})`);
  }
  const version = dv.getUint32(4, true);
  if (version !== GLB_VERSION) throw new Error(`Axima-RT: unsupported GLB version ${version} (only version 2 is supported)`);
  const totalLength = dv.getUint32(8, true);
  if (totalLength < 12 || totalLength > bytes.byteLength) {
    throw new Error(`Axima-RT: GLB header length ${totalLength} is invalid for ${bytes.byteLength}-byte input`);
  }
  if (totalLength !== bytes.byteLength) {
    throw new Error(`Axima-RT: GLB header length ${totalLength} does not match data length ${bytes.byteLength}`);
  }
  let offset = 12;
  let chunkIndex = 0;
  let jsonChunk = null;
  let binChunk = null;
  while (offset < totalLength) {
    if (offset + 8 > totalLength) throw new Error(`Axima-RT: GLB chunk header at offset ${offset} is truncated`);
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (dataStart + chunkLength > totalLength) {
      throw new Error(`Axima-RT: GLB chunk ${chunkIndex} (length ${chunkLength}) exceeds declared file length ${totalLength}`);
    }
    const data = bytes.subarray(dataStart, dataStart + chunkLength);
    if (chunkIndex === 0 && chunkType !== CHUNK_JSON) {
      throw new Error(`Axima-RT: GLB first chunk must be JSON (found chunk type 0x${chunkType.toString(16).padStart(8, '0')})`);
    }
    if (chunkType === CHUNK_JSON) {
      if (jsonChunk) throw new Error('Axima-RT: GLB contains multiple JSON chunks');
      jsonChunk = data;
    } else if (chunkType === CHUNK_BIN) {
      if (binChunk) throw new Error('Axima-RT: GLB contains multiple BIN chunks');
      binChunk = data;
    }
    // 其他 chunkType 依 glTF 規格忽略
    offset = dataStart + chunkLength;
    chunkIndex++;
  }
  if (!jsonChunk) throw new Error('Axima-RT: GLB has no JSON chunk');
  const text = new TextDecoder('utf-8').decode(jsonChunk).replace(/[\s\u0000]+$/, '');
  let json;
  try { json = JSON.parse(text); } catch (err) { throw new Error(`Axima-RT: GLB JSON chunk is invalid: ${err.message}`); }
  if (!_isPlainObject(json)) throw new Error('Axima-RT: GLB JSON root must be an object');
  return { json, bin: binChunk };
}

function _validateAsset(json) {
  const asset = json.asset;
  if (asset === undefined) return;
  if (!_isPlainObject(asset)) throw new Error('Axima-RT: glTF "asset" must be an object');
  if (asset.version !== undefined) {
    const version = String(asset.version);
    if (!/^2(\.|$)/.test(version)) throw new Error(`Axima-RT: unsupported glTF version "${version}" (only 2.x is supported)`);
  }
}

function _resolveBuffer0(json, bin, buffers) {
  if (buffers.length === 0) return null;
  const b = buffers[0];
  if (!_isPlainObject(b)) throw new Error('Axima-RT: glTF buffer 0 must be an object');
  if (!Number.isInteger(b.byteLength) || b.byteLength < 0) throw new Error('Axima-RT: glTF buffer 0 byteLength must be a non-negative integer');
  if (b.uri === undefined) {
    if (!bin) throw new Error('Axima-RT: GLB buffer 0 requires a BIN chunk, but none was found');
    if (b.byteLength > bin.length) throw new Error(`Axima-RT: glTF buffer 0 byteLength ${b.byteLength} exceeds BIN chunk length ${bin.length}`);
    return bin.subarray(0, b.byteLength);
  }
  if (typeof b.uri === 'string' && b.uri.startsWith('data:')) {
    let parsed;
    try { parsed = _parseDataUri(b.uri); } catch (err) { throw new Error(`Axima-RT: glTF buffer 0 has invalid data URI (${err.message})`); }
    if (parsed.bytes.length < b.byteLength) throw new Error(`Axima-RT: glTF buffer 0 byteLength ${b.byteLength} exceeds data URI buffer length ${parsed.bytes.length}`);
    return parsed.bytes.subarray(0, b.byteLength);
  }
  throw new Error('Axima-RT: glTF buffer 0 uses an external URI; only the embedded GLB BIN chunk is supported');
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
    if (!ctx.buffer0) throw new Error('Axima-RT: glTF has no buffer 0');
    if (!ctx._dv) ctx._dv = new DataView(ctx.buffer0.buffer, ctx.buffer0.byteOffset, ctx.buffer0.byteLength);
    return ctx._dv;
  };
  return ctx;
}

function _emitTopLevelWarnings(ctx) {
  const json = ctx.json;
  const extUsed = json.extensionsUsed === undefined ? [] : json.extensionsUsed;
  const extRequired = json.extensionsRequired === undefined ? [] : json.extensionsRequired;
  if (!Array.isArray(extUsed)) throw new Error('Axima-RT: glTF "extensionsUsed" must be an array');
  if (!Array.isArray(extRequired)) throw new Error('Axima-RT: glTF "extensionsRequired" must be an array');
  const notifyExtension = (ext) => {
    if (SUPPORTED_EXTENSIONS.has(ext)) return;
    if (ext === 'KHR_draco_mesh_compression') return ctx.warn(WARN.draco);
    if (ext === 'EXT_meshopt_compression') return ctx.warn(WARN.meshopt);
    if (ext === 'EXT_mesh_gpu_instancing') return ctx.warn(WARN.gpuInstancing);
    return _unknownExtensionWarn(ctx, ext);
  };
  const seen = new Set();
  for (const ext of [...extUsed, ...extRequired]) {
    if (typeof ext !== 'string' || ext.length === 0) throw new Error('Axima-RT: glTF extension names must be non-empty strings');
    if (seen.has(ext)) continue;
    seen.add(ext);
    notifyExtension(ext);
  }
  if (json.extensions !== undefined) {
    if (!_isPlainObject(json.extensions)) throw new Error('Axima-RT: glTF "extensions" must be an object');
    for (const key of Object.keys(json.extensions)) notifyExtension(key);
  }
}

// ---------- bufferView / accessor ----------

function _getBufferView(ctx, index) {
  if (!Number.isInteger(index) || index < 0 || index >= ctx.bufferViews.length) {
    throw new Error(`Axima-RT: bufferView index ${index} out of range [0, ${ctx.bufferViews.length})`);
  }
  const bv = ctx.bufferViews[index];
  if (!_isPlainObject(bv)) throw new Error(`Axima-RT: bufferView ${index} must be an object`);
  return bv;
}

function _bufferViewLayout(ctx, index) {
  const bv = _getBufferView(ctx, index);
  if (bv.extensions !== undefined) {
    if (!_isPlainObject(bv.extensions)) throw new Error(`Axima-RT: bufferView ${index} extensions must be an object`);
    if (bv.extensions.EXT_meshopt_compression) throw new Error(`Axima-RT: EXT_meshopt_compression bufferView ${index} is not supported`);
    for (const key of Object.keys(bv.extensions)) {
      if (key !== 'EXT_meshopt_compression' && !KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  if (!Number.isInteger(bv.buffer) || bv.buffer < 0) throw new Error(`Axima-RT: bufferView ${index} buffer must be a non-negative integer`);
  if (bv.buffer !== 0) throw new Error(`Axima-RT: bufferView ${index} references buffer ${bv.buffer}; only buffer 0 is supported`);
  if (!ctx.buffer0) throw new Error(`Axima-RT: bufferView ${index} requires buffer 0, but the file defines no buffers`);
  const byteOffset = bv.byteOffset ?? 0;
  const byteLength = bv.byteLength;
  if (!Number.isInteger(byteOffset) || byteOffset < 0) throw new Error(`Axima-RT: bufferView ${index} byteOffset must be a non-negative integer`);
  if (!Number.isInteger(byteLength) || byteLength < 0) throw new Error(`Axima-RT: bufferView ${index} byteLength must be a non-negative integer`);
  if (byteOffset + byteLength > ctx.buffer0.length) {
    throw new Error(`Axima-RT: bufferView ${index} range [${byteOffset}, ${byteOffset + byteLength}) exceeds buffer 0 length ${ctx.buffer0.length}`);
  }
  let byteStride = null;
  if (bv.byteStride !== undefined) {
    if (!Number.isInteger(bv.byteStride) || bv.byteStride <= 0) throw new Error(`Axima-RT: bufferView ${index} byteStride must be a positive integer`);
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

/** normalized 純量換算（與 glTF 規格一致；signed 型別下限鉗制到 -1） */
function _normalizeComponent(v, componentType) {
  if (componentType === 5120) return Math.max(v / 127, -1);
  if (componentType === 5121) return v / 255;
  if (componentType === 5122) return Math.max(v / 32767, -1);
  if (componentType === 5123) return v / 65535;
  if (componentType === 5125) return v / 4294967295;
  return v;
}

/**
 * 將 sparse.indices / sparse.values 覆寫到已讀出的 base 陣列。
 * sparse.values 沿用 base accessor 的 componentType/type/normalized（glTF 規格），
 * indices 只能是 UNSIGNED_BYTE/SHORT/INT；兩邊 bufferView 個別處理 byteStride/byteOffset。
 */
function _applySparse(ctx, acc, accessorIndex, out, comp, numComponents, count, applyNorm, elemSize) {
  const sparse = acc.sparse;
  if (!_isPlainObject(sparse)) throw new Error(`Axima-RT: accessor ${accessorIndex} sparse must be an object`);
  if (!Number.isInteger(sparse.count) || sparse.count < 0) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.count must be a non-negative integer`);
  }
  const sparseCount = sparse.count;
  const indices = sparse.indices;
  const values = sparse.values;
  if (!_isPlainObject(indices)) throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.indices must be an object`);
  if (!_isPlainObject(values)) throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.values must be an object`);
  const idxComp = COMPONENT_TYPES[indices.componentType];
  if (!idxComp || (indices.componentType !== 5121 && indices.componentType !== 5123 && indices.componentType !== 5125)) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.indices.componentType must be UNSIGNED_BYTE/SHORT/INT`);
  }
  if (!Number.isInteger(indices.bufferView) || indices.bufferView < 0 || indices.bufferView >= ctx.bufferViews.length) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.indices.bufferView out of range [0, ${ctx.bufferViews.length})`);
  }
  if (!Number.isInteger(values.bufferView) || values.bufferView < 0 || values.bufferView >= ctx.bufferViews.length) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.values.bufferView out of range [0, ${ctx.bufferViews.length})`);
  }
  const idxByteOffset = indices.byteOffset ?? 0;
  const valByteOffset = values.byteOffset ?? 0;
  if (!Number.isInteger(idxByteOffset) || idxByteOffset < 0) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.indices.byteOffset must be a non-negative integer`);
  }
  if (!Number.isInteger(valByteOffset) || valByteOffset < 0) {
    throw new Error(`Axima-RT: accessor ${accessorIndex} sparse.values.byteOffset must be a non-negative integer`);
  }
  const idxLayout = _bufferViewLayout(ctx, indices.bufferView);
  const valLayout = _bufferViewLayout(ctx, values.bufferView);
  if (idxLayout.byteStride !== null && idxLayout.byteStride < idxComp.size) {
    throw new Error(`Axima-RT: bufferView ${idxLayout.index} byteStride is smaller than sparse index size ${idxComp.size}`);
  }
  if (valLayout.byteStride !== null && valLayout.byteStride < elemSize) {
    throw new Error(`Axima-RT: bufferView ${valLayout.index} byteStride is smaller than sparse element size ${elemSize}`);
  }
  const idxStride = idxLayout.byteStride ?? idxComp.size;
  const valStride = valLayout.byteStride ?? elemSize;
  if (sparseCount > 0) {
    const idxNeeded = idxByteOffset + (sparseCount - 1) * idxStride + idxComp.size;
    if (idxNeeded > idxLayout.byteLength) {
      throw new Error(`Axima-RT: accessor ${accessorIndex} sparse indices need ${idxNeeded} bytes but bufferView ${idxLayout.index} has ${idxLayout.byteLength}`);
    }
    const valNeeded = valByteOffset + (sparseCount - 1) * valStride + elemSize;
    if (valNeeded > valLayout.byteLength) {
      throw new Error(`Axima-RT: accessor ${accessorIndex} sparse values need ${valNeeded} bytes but bufferView ${valLayout.index} has ${valLayout.byteLength}`);
    }
  }
  const dv = ctx.getBufferViewData();
  const idxBase = idxLayout.byteOffset + idxByteOffset;
  const valBase = valLayout.byteOffset + valByteOffset;
  // 先全部索引讀出並驗證，避免部分寫入後才發現非法索引
  const targetIndices = new Uint32Array(sparseCount);
  for (let s = 0; s < sparseCount; s++) {
    const idx = idxComp.read(dv, idxBase + s * idxStride);
    if (idx < 0 || idx >= count) {
      throw new Error(`Axima-RT: accessor ${accessorIndex} sparse index ${idx} at ${s} is out of range [0, ${count})`);
    }
    targetIndices[s] = idx;
  }
  for (let s = 0; s < sparseCount; s++) {
    const itemBase = valBase + s * valStride;
    const k = targetIndices[s] * numComponents;
    for (let c = 0; c < numComponents; c++) {
      let v = comp.read(dv, itemBase + c * comp.size);
      if (applyNorm) v = _normalizeComponent(v, acc.componentType);
      out[k + c] = v;
    }
  }
}

function _readAccessor(ctx, accessorIndex) {
  if (!Number.isInteger(accessorIndex) || accessorIndex < 0 || accessorIndex >= ctx.accessors.length) {
    throw new Error(`Axima-RT: accessor index ${accessorIndex} out of range [0, ${ctx.accessors.length})`);
  }
  const acc = ctx.accessors[accessorIndex];
  if (!_isPlainObject(acc)) throw new Error(`Axima-RT: accessor ${accessorIndex} must be an object`);
  const hasSparse = acc.sparse !== undefined && acc.sparse !== null;
  const comp = COMPONENT_TYPES[acc.componentType];
  if (!comp) throw new Error(`Axima-RT: accessor ${accessorIndex} has unsupported componentType ${acc.componentType}`);
  const numComponents = ACCESSOR_TYPES[acc.type];
  if (!numComponents) throw new Error(`Axima-RT: accessor ${accessorIndex} has unsupported type "${acc.type}"`);
  if (!Number.isInteger(acc.count) || acc.count < 0) throw new Error(`Axima-RT: accessor ${accessorIndex} count must be a non-negative integer`);
  const count = acc.count;
  const normalized = acc.normalized === undefined ? false : acc.normalized;
  if (typeof normalized !== 'boolean') throw new Error(`Axima-RT: accessor ${accessorIndex} normalized must be a boolean`);
  const applyNorm = normalized && acc.componentType !== 5126;
  const elemSize = comp.size * numComponents;
  const total = count * numComponents;
  const useFloat = acc.componentType === 5126 || applyNorm;
  let out;
  if (acc.bufferView === undefined) {
    // 無 bufferView 的 accessor 依規格初始化為 0
    out = useFloat ? new Float32Array(total) : new comp.ArrayCtor(total);
  } else {
    const layout = _bufferViewLayout(ctx, acc.bufferView);
    const accByteOffset = acc.byteOffset ?? 0;
    if (!Number.isInteger(accByteOffset) || accByteOffset < 0) throw new Error(`Axima-RT: accessor ${accessorIndex} byteOffset must be a non-negative integer`);
    const stride = layout.byteStride ?? elemSize;
    if (layout.byteStride !== null && layout.byteStride < elemSize) {
      throw new Error(`Axima-RT: bufferView ${layout.index} byteStride ${layout.byteStride} is smaller than element size ${elemSize}`);
    }
    if (count > 0) {
      const needed = accByteOffset + (count - 1) * stride + elemSize;
      if (needed > layout.byteLength) {
        throw new Error(`Axima-RT: accessor ${accessorIndex} needs ${needed} bytes but bufferView ${layout.index} has ${layout.byteLength}`);
      }
    }
    const dv = ctx.getBufferViewData();
    const base = layout.byteOffset + accByteOffset;
    out = useFloat ? new Float32Array(total) : new comp.ArrayCtor(total);
    let k = 0;
    for (let i = 0; i < count; i++) {
      const itemBase = base + i * stride;
      for (let c = 0; c < numComponents; c++) {
        let v = comp.read(dv, itemBase + c * comp.size);
        if (applyNorm) v = _normalizeComponent(v, acc.componentType);
        out[k++] = v;
      }
    }
  }
  if (hasSparse) {
    // 先驗證 sparse 結構（即使 base 無 bufferView 也要驗證）
    if (!_isPlainObject(acc.sparse)) throw new Error(`Axima-RT: accessor ${accessorIndex} sparse must be an object`);
    _applySparse(ctx, acc, accessorIndex, out, comp, numComponents, count, applyNorm, elemSize);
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

function _validateDecodedImage(decoded, imageIndex, label) {
  // 解碼器回傳形狀錯誤屬於呼叫端契約違反，大聲失敗
  if (!decoded || typeof decoded !== 'object') {
    throw new Error(`Axima-RT: ${label} must resolve to { width, height, data } for image ${imageIndex}`);
  }
  const { width, height, data } = decoded;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Axima-RT: ${label} returned invalid dimensions (${width}x${height}) for image ${imageIndex}`);
  }
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new Error(`Axima-RT: ${label} data for image ${imageIndex} must be a Uint8Array or Uint8ClampedArray`);
  }
  if (data.length !== width * height * 4) {
    throw new Error(`Axima-RT: ${label} data length ${data.length} for image ${imageIndex} must equal width*height*4 (${width * height * 4})`);
  }
  return { width, height, data };
}

class _AtlasPacker {
  constructor(ctx, decodeImage, atlasMaxSize, baseUrl, decodeKtx2 = null) {
    this.ctx = ctx;
    this.decodeImage = decodeImage;
    this.decodeKtx2 = decodeKtx2;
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
      throw new Error(`Axima-RT: image index ${imageIndex} out of range [0, ${ctx.images.length})`);
    }
    const image = ctx.images[imageIndex];
    if (!_isPlainObject(image)) throw new Error(`Axima-RT: image ${imageIndex} must be an object`);
    let mimeType = typeof image.mimeType === 'string' ? image.mimeType.trim().toLowerCase() : '';
    if (mimeType.includes(';')) mimeType = mimeType.split(';')[0].trim();
    let bytes = null;

    if (image.bufferView !== undefined) {
      if (!Number.isInteger(image.bufferView) || image.bufferView < 0 || image.bufferView >= ctx.bufferViews.length) {
        throw new Error(`Axima-RT: image ${imageIndex} bufferView index ${image.bufferView} out of range [0, ${ctx.bufferViews.length})`);
      }
      const bv = ctx.bufferViews[image.bufferView];
      if (bv && _isPlainObject(bv) && _isPlainObject(bv.extensions) && bv.extensions.EXT_meshopt_compression) {
        ctx.warn(WARN.meshopt);
        return null;
      }
      bytes = _readBufferViewBytes(ctx, image.bufferView);
    } else if (image.uri !== undefined) {
      if (typeof image.uri !== 'string') throw new Error(`Axima-RT: image ${imageIndex} uri must be a string`);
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
      throw new Error(`Axima-RT: image ${imageIndex} has neither bufferView nor uri`);
    }

    if (!bytes || bytes.length === 0) { ctx.warn(`Image ${imageIndex} has no data; skipped`); return null; }
    if (!mimeType) mimeType = _sniffMime(bytes) ?? '';
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    if (mimeType === 'image/ktx2' || _isKtx2(bytes)) return this._decodeKtx2Image(bytes, imageIndex);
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
    return _validateDecodedImage(decoded, imageIndex, 'decodeImage');
  }

  /** KTX2：未壓縮 RGBA8 直讀；其餘格式委派 decodeKtx2 hook，否則警告跳過 */
  async _decodeKtx2Image(bytes, imageIndex) {
    const ctx = this.ctx;
    let info;
    try {
      info = readKtx2(bytes);
    } catch (err) {
      ctx.warn(`Failed to parse KTX2 image ${imageIndex}: ${err && err.message ? err.message : err}; skipped`);
      return null;
    }
    if (info.data) return { width: info.width, height: info.height, data: info.data };
    if (info.error) {
      ctx.warn(`KTX2 image ${imageIndex}: ${info.error}; skipped`);
      return null;
    }
    if (!this.decodeKtx2) {
      ctx.warn(`KTX2 image ${imageIndex} (vkFormat ${info.vkFormat}, supercompressionScheme ${info.supercompression}) is not directly decodable (need uncompressed RGBA8 or decodeKtx2 hook); skipped`);
      return null;
    }
    let decoded;
    try {
      decoded = await this.decodeKtx2(bytes, { width: info.width, height: info.height, vkFormat: info.vkFormat });
    } catch (err) {
      ctx.warn(`Failed to decode KTX2 image ${imageIndex}: ${err && err.message ? err.message : err}; skipped`);
      return null;
    }
    return _validateDecodedImage(decoded, imageIndex, 'decodeKtx2');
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
        if (!atlas) throw new Error(`Axima-RT: internal error: atlas "${entry.role}" is missing tile "${entry.key}"`);
        materials[i].maps[mapKey] = { rect: atlas.uvRect(entry.key), tile: entry.tile };
      }
    }
    return any ? result : null;
  }
}

// ---------- 材質與貼圖解析 ----------

function _wrapMode(value, label) {
  if (value !== WRAP_REPEAT && value !== WRAP_CLAMP && value !== WRAP_MIRRORED) {
    throw new Error(`Axima-RT: ${label} has invalid wrap mode ${value}`);
  }
  return value;
}

function _resolveTexture(ctx, texIndex, label) {
  const tex = ctx.textures[texIndex];
  if (!_isPlainObject(tex)) throw new Error(`Axima-RT: texture ${texIndex} must be an object`);
  if (tex.extensions !== undefined) {
    if (!_isPlainObject(tex.extensions)) throw new Error(`Axima-RT: texture ${texIndex} extensions must be an object`);
    if (tex.extensions.KHR_texture_basisu !== undefined && !_isPlainObject(tex.extensions.KHR_texture_basisu)) {
      throw new Error(`Axima-RT: texture ${texIndex} KHR_texture_basisu must be an object`);
    }
    if (tex.extensions.EXT_texture_webp !== undefined && !_isPlainObject(tex.extensions.EXT_texture_webp)) {
      throw new Error(`Axima-RT: texture ${texIndex} EXT_texture_webp must be an object`);
    }
    for (const key of Object.keys(tex.extensions)) {
      if (key === 'KHR_texture_basisu' || key === 'EXT_texture_webp') continue;
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  let source = tex.source;
  if (tex.extensions && tex.extensions.KHR_texture_basisu && tex.extensions.KHR_texture_basisu.source !== undefined) {
    source = tex.extensions.KHR_texture_basisu.source;
  } else if (source === undefined && tex.extensions && tex.extensions.EXT_texture_webp) {
    source = tex.extensions.EXT_texture_webp.source;
  }
  if (source === undefined) throw new Error(`Axima-RT: texture ${texIndex} has no image source`);
  if (!Number.isInteger(source) || source < 0 || source >= ctx.images.length) {
    throw new Error(`Axima-RT: texture ${texIndex} source image index ${source} is invalid or out of range [0, ${ctx.images.length})`);
  }
  let wrapS = WRAP_REPEAT;
  let wrapT = WRAP_REPEAT;
  if (tex.sampler !== undefined) {
    if (!Number.isInteger(tex.sampler) || tex.sampler < 0 || tex.sampler >= ctx.samplers.length) {
      throw new Error(`Axima-RT: texture ${texIndex} sampler index ${tex.sampler} is invalid or out of range [0, ${ctx.samplers.length})`);
    }
    const smp = ctx.samplers[tex.sampler];
    if (!_isPlainObject(smp)) throw new Error(`Axima-RT: sampler ${tex.sampler} must be an object`);
    if (smp.wrapS !== undefined) wrapS = _wrapMode(smp.wrapS, `sampler ${tex.sampler} wrapS`);
    if (smp.wrapT !== undefined) wrapT = _wrapMode(smp.wrapT, `sampler ${tex.sampler} wrapT`);
  }
  if (wrapS === WRAP_MIRRORED || wrapT === WRAP_MIRRORED) {
    ctx.warn('Sampler MIRRORED_REPEAT (33648) is not supported; treated as CLAMP_TO_EDGE');
  }
  return { imageIndex: source, tile: wrapS === WRAP_REPEAT && wrapT === WRAP_REPEAT };
}

/**
 * KHR_texture_transform → affine UV 參數。
 * 規格：matrix = T * R * S；uv' = (matrix * vec3(uv,1)).xy
 * 展開（column-major GLSL mat3）：u' = cos*r*sx*u - sin*r*sy*v + ox；v' = sin*r*sx*u + cos*r*sy*v + oy
 * 以 matrix=[c*sx, -s*sy, s*sx, c*sy]（列優先 2x2）+ offset 保存，供 renderer 直接套用。
 */
function _parseTextureTransform(texInfo, label) {
  const ext = texInfo.extensions.KHR_texture_transform;
  if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${label} KHR_texture_transform must be an object`);
  const offset = _numberArray(ext.offset, 2, [0, 0], `${label} KHR_texture_transform offset`);
  const scale = _numberArray(ext.scale, 2, [1, 1], `${label} KHR_texture_transform scale`);
  const rotation = _finite(ext.rotation, 0, `${label} KHR_texture_transform rotation`);
  const texCoord = ext.texCoord ?? texInfo.texCoord ?? 0;
  if (!Number.isInteger(texCoord) || texCoord < 0) {
    throw new Error(`Axima-RT: ${label} KHR_texture_transform.texCoord must be a non-negative integer`);
  }
  const c = Math.cos(rotation), s = Math.sin(rotation);
  return {
    offset,
    scale,
    rotation,
    texCoord,
    matrix: [c * scale[0], -s * scale[1], s * scale[0], c * scale[1]],
  };
}

function _resolveTextureRef(ctx, texInfo, label) {
  if (!_isPlainObject(texInfo)) throw new Error(`Axima-RT: ${label} must be a textureInfo object`);
  const texCoord = texInfo.texCoord ?? 0;
  if (!Number.isInteger(texCoord) || texCoord < 0) throw new Error(`Axima-RT: ${label} texCoord must be a non-negative integer`);
  let transform = null;
  if (texInfo.extensions !== undefined) {
    if (!_isPlainObject(texInfo.extensions)) throw new Error(`Axima-RT: ${label} extensions must be an object`);
    if (texInfo.extensions.KHR_texture_transform !== undefined && texInfo.extensions.KHR_texture_transform !== null) {
      transform = _parseTextureTransform(texInfo, label);
    }
    for (const key of Object.keys(texInfo.extensions)) {
      if (key === 'KHR_texture_transform') continue;
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  // KHR_texture_transform.texCoord 可覆蓋 textureInfo.texCoord；目前僅支援 TEXCOORD_0
  const effectiveTexCoord = transform ? transform.texCoord : texCoord;
  if (effectiveTexCoord !== 0) {
    ctx.warn(`textureInfo.texCoord ${effectiveTexCoord} is not supported; only TEXCOORD_0 is used; texture skipped`);
    return null;
  }
  const texIndex = texInfo.index;
  if (!Number.isInteger(texIndex) || texIndex < 0 || texIndex >= ctx.textures.length) {
    throw new Error(`Axima-RT: ${label} texture index ${texIndex} is invalid or out of range [0, ${ctx.textures.length})`);
  }
  const ref = _resolveTexture(ctx, texIndex, label);
  if (ref) ref.transform = transform;
  return ref;
}

/** finalize 後把每張貼圖的 transform 寫回 material.maps[key]，並以主貼圖饋入全域 uvScale/uvOffset */
function _applyMaterialTextureTransforms(materials, pending) {
  for (let i = 0; i < materials.length; i++) {
    const material = materials[i];
    const p = pending[i] || {};
    let primary = null;
    for (const key of ['albedo', 'normal', 'orm', 'emissive']) {
      const entry = p[key];
      const map = material.maps[key];
      const t = entry ? entry.transform : null;
      if (map) {
        map.uvScale = t ? t.scale.slice() : [1, 1];
        map.uvOffset = t ? t.offset.slice() : [0, 0];
        map.uvRotation = t ? t.rotation : 0;
        map.uvMatrix = t ? t.matrix.slice() : [1, 0, 0, 1];
        map.uvTexCoord = t ? t.texCoord : 0;
        map.hasTextureTransform = !!t;
      }
      if (t && !primary) primary = t;
    }
    if (primary) {
      // 現行 renderer 讀全域 uvParams = [uvScale.x, uvScale.y, uvOffset.x, uvOffset.y]
      material.uvScale.set(primary.scale[0], primary.scale[1]);
      material.uvOffset.set(primary.offset[0], primary.offset[1]);
      material.uvMatrix = primary.matrix.slice();
      material.uvRotation = primary.rotation;
    }
  }
}

async function _buildMaterial(ctx, packer, index) {
  const gm = ctx.materialsJson[index];
  if (!_isPlainObject(gm)) throw new Error(`Axima-RT: material ${index} must be an object`);
  const name = (typeof gm.name === 'string' && gm.name.length > 0) ? gm.name : `material_${index}`;
  const pbr = gm.pbrMetallicRoughness === undefined ? {} : gm.pbrMetallicRoughness;
  if (!_isPlainObject(pbr)) throw new Error(`Axima-RT: material "${name}" pbrMetallicRoughness must be an object`);

  const baseFactor = _numberArray(pbr.baseColorFactor, 4, [1, 1, 1, 1], `material "${name}" baseColorFactor`);
  const metallic = _finite(pbr.metallicFactor, 1, `material "${name}" metallicFactor`);
  const roughness = _finite(pbr.roughnessFactor, 1, `material "${name}" roughnessFactor`);
  const emissiveFactor = _numberArray(gm.emissiveFactor, 3, [0, 0, 0], `material "${name}" emissiveFactor`);
  let emissiveStrength = 1;
  const matParams = {
    name,
    baseColor: [baseFactor[0], baseFactor[1], baseFactor[2]], // glTF baseColorFactor 已是 linear
    opacity: baseFactor[3],
    metallic,
    roughness,
    emissive: [emissiveFactor[0], emissiveFactor[1], emissiveFactor[2]],
    emissiveStrength,
    normalScale: 1,
    doubleSided: false,
  };
  let unlit = false;
  if (gm.extensions !== undefined) {
    if (!_isPlainObject(gm.extensions)) throw new Error(`Axima-RT: material "${name}" extensions must be an object`);
    for (const key of Object.keys(gm.extensions)) {
      const ext = gm.extensions[key];
      const extLabel = `material "${name}" ${key}`;
      if (key === 'KHR_materials_emissive_strength') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        if (ext.emissiveStrength !== undefined) {
          emissiveStrength = _finite(ext.emissiveStrength, 1, `material "${name}" emissiveStrength`);
          if (emissiveStrength < 0) throw new Error(`Axima-RT: material "${name}" emissiveStrength must be >= 0`);
          matParams.emissiveStrength = emissiveStrength;
        }
      } else if (key === 'KHR_materials_transmission') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        const t = _finite(ext.transmissionFactor, 0, `${extLabel} transmissionFactor`);
        if (t < 0 || t > 1) throw new Error(`Axima-RT: ${extLabel} transmissionFactor must be in [0,1]`);
        matParams.transmission = t;
      } else if (key === 'KHR_materials_volume') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        if (ext.thicknessFactor !== undefined) {
          const th = _finite(ext.thicknessFactor, 0, `${extLabel} thicknessFactor`);
          if (th < 0) throw new Error(`Axima-RT: ${extLabel} thicknessFactor must be >= 0`);
          matParams.thickness = th;
        }
        if (ext.attenuationColor !== undefined) {
          const c = _numberArray(ext.attenuationColor, 3, [1, 1, 1], `${extLabel} attenuationColor`);
          for (let k = 0; k < 3; k++) {
            if (c[k] < 0 || c[k] > 1) throw new Error(`Axima-RT: ${extLabel} attenuationColor[${k}] must be in [0,1]`);
          }
          matParams.attenuationColor = c;
        }
        if (ext.attenuationDistance !== undefined) {
          const d = _finite(ext.attenuationDistance, 0, `${extLabel} attenuationDistance`);
          if (d < 0) throw new Error(`Axima-RT: ${extLabel} attenuationDistance must be >= 0`);
          matParams.attenuationDistance = d;
        }
      } else if (key === 'KHR_materials_ior') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        const ior = _finite(ext.ior, 1.5, `${extLabel} ior`);
        if (ior < 1 || ior > 4) throw new Error(`Axima-RT: ${extLabel} ior must be in [1,4]`);
        matParams.ior = ior;
      } else if (key === 'KHR_materials_clearcoat') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        const cf = _finite(ext.clearcoatFactor, 0, `${extLabel} clearcoatFactor`);
        const crf = _finite(ext.clearcoatRoughnessFactor, 0, `${extLabel} clearcoatRoughnessFactor`);
        if (cf < 0 || cf > 1) throw new Error(`Axima-RT: ${extLabel} clearcoatFactor must be in [0,1]`);
        if (crf < 0 || crf > 1) throw new Error(`Axima-RT: ${extLabel} clearcoatRoughnessFactor must be in [0,1]`);
        matParams.clearcoat = cf;
        matParams.clearcoatRoughness = crf;
      } else if (key === 'KHR_materials_sheen') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        const sc = _numberArray(ext.sheenColorFactor, 3, [0, 0, 0], `${extLabel} sheenColorFactor`);
        for (let k = 0; k < 3; k++) {
          if (sc[k] < 0 || sc[k] > 1) throw new Error(`Axima-RT: ${extLabel} sheenColorFactor[${k}] must be in [0,1]`);
        }
        const sr = _finite(ext.sheenRoughnessFactor, 0, `${extLabel} sheenRoughnessFactor`);
        if (sr < 0 || sr > 1) throw new Error(`Axima-RT: ${extLabel} sheenRoughnessFactor must be in [0,1]`);
        matParams.sheenColor = sc;
        matParams.sheen = (sc[0] > 0 || sc[1] > 0 || sc[2] > 0) ? 1 : 0;
        matParams.sheenRoughness = sr;
      } else if (key === 'KHR_materials_unlit') {
        if (!_isPlainObject(ext)) throw new Error(`Axima-RT: ${extLabel} must be an object`);
        unlit = true;
      } else if (!KNOWN_EXTENSIONS.has(key) || key.startsWith('KHR_materials_')) {
        _unknownExtensionWarn(ctx, key);
      }
    }
  }

  const alphaMode = gm.alphaMode === undefined ? 'OPAQUE' : gm.alphaMode;
  if (typeof alphaMode !== 'string') throw new Error(`Axima-RT: material "${name}" alphaMode must be a string`);
  if (alphaMode === 'MASK') {
    ctx.warn('alphaMode "MASK" is not supported; approximated as OPAQUE');
  } else if (alphaMode !== 'OPAQUE' && alphaMode !== 'BLEND') {
    ctx.warn(`Unknown alphaMode "${alphaMode}" treated as OPAQUE`);
  }

  let doubleSided = false;
  if (gm.doubleSided !== undefined) {
    if (typeof gm.doubleSided !== 'boolean') throw new Error(`Axima-RT: material "${name}" doubleSided must be a boolean`);
    doubleSided = gm.doubleSided;
  }
  let normalScale = 1;
  if (gm.normalTexture !== undefined) {
    if (!_isPlainObject(gm.normalTexture)) throw new Error(`Axima-RT: material "${name}" normalTexture must be an object`);
    if (gm.normalTexture.scale !== undefined) normalScale = _finite(gm.normalTexture.scale, 1, `material "${name}" normalTexture.scale`);
  }
  matParams.normalScale = normalScale;
  matParams.doubleSided = doubleSided;

  const pending = {};

  if (pbr.baseColorTexture !== undefined) {
    const ref = _resolveTextureRef(ctx, pbr.baseColorTexture, `material "${name}" baseColorTexture`);
    if (ref) {
      const img = await packer.ensureImage(ref.imageIndex);
      if (img) {
        const key = `albedo:${ref.imageIndex}`;
        packer.addTile('albedo', key, img);
        pending.albedo = { role: 'albedo', key, tile: ref.tile, transform: ref.transform };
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
        pending.normal = { role: 'normal', key, tile: ref.tile, transform: ref.transform };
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
        pending.emissive = { role: 'albedo', key, tile: ref.tile, transform: ref.transform };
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
      pending.orm = { role: 'orm', key, tile, transform: (mrInfo && mrInfo.transform) || (occInfo && occInfo.transform) || null };
    }
  }

  if (unlit) {
    // KHR_materials_unlit 近似：baseColor 移到 emissive、baseColor 黑、roughness 1、metallic 0
    matParams.baseColor = [0, 0, 0];
    matParams.emissive = [baseFactor[0], baseFactor[1], baseFactor[2]];
    matParams.emissiveStrength = 1;
    matParams.roughness = 1;
    matParams.metallic = 0;
    if (!pending.emissive && pending.albedo) {
      pending.emissive = { role: pending.albedo.role, key: pending.albedo.key, tile: pending.albedo.tile, transform: pending.albedo.transform };
    }
  }

  const material = new Material(matParams);
  return { material, pending };
}

// ---------- 幾何（primitive → Geometry） ----------

function _buildPrimitiveGeometry(ctx, meshIndex, primIndex, prim, geometryName) {
  const label = `mesh ${meshIndex} primitive ${primIndex}`;
  const mode = prim.mode === undefined ? 4 : prim.mode;
  if (typeof mode !== 'number' || !Number.isInteger(mode)) throw new Error(`Axima-RT: ${label} mode must be an integer`);
  if (mode !== 4) {
    ctx.warn(`Primitive mode ${mode} is not supported (only TRIANGLES mode 4); skipped primitive`);
    return null;
  }
  if (prim.extensions !== undefined) {
    if (!_isPlainObject(prim.extensions)) throw new Error(`Axima-RT: ${label} extensions must be an object`);
    if (prim.extensions.KHR_draco_mesh_compression) { ctx.warn(WARN.draco); return null; }
    for (const key of Object.keys(prim.extensions)) {
      if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
    }
  }
  if (prim.targets !== undefined && !Array.isArray(prim.targets)) {
    throw new Error(`Axima-RT: ${label} targets must be an array`);
  }
  const attributes = prim.attributes;
  if (!_isPlainObject(attributes)) throw new Error(`Axima-RT: ${label} missing attributes`);
  if (attributes.POSITION === undefined) throw new Error(`Axima-RT: ${label} missing POSITION attribute`);

  // 壓縮資料無法解讀：整顆 primitive 跳過（先偵測，避免讀出亂數）
  for (const key of Object.keys(attributes)) {
    if (_accessorUsesMeshopt(ctx, attributes[key])) { ctx.warn(WARN.meshopt); return null; }
  }
  if (prim.indices !== undefined && _accessorUsesMeshopt(ctx, prim.indices)) { ctx.warn(WARN.meshopt); return null; }

  const posRes = _readAccessor(ctx, attributes.POSITION);
  if (posRes.type !== 'VEC3' || posRes.componentType !== 5126) {
    throw new Error(`Axima-RT: ${label} POSITION accessor must be VEC3 FLOAT (got ${posRes.type} componentType ${posRes.componentType})`);
  }
  const vertexCount = posRes.count;
  if (vertexCount === 0) { ctx.warn('Primitive has no vertices; skipped primitive'); return null; }
  const positions = posRes.data;

  let indices;
  if (prim.indices !== undefined) {
    const idxRes = _readAccessor(ctx, prim.indices);
    if (idxRes.type !== 'SCALAR') throw new Error(`Axima-RT: ${label} index accessor must be SCALAR (got ${idxRes.type})`);
    if (idxRes.normalized || (idxRes.componentType !== 5121 && idxRes.componentType !== 5123 && idxRes.componentType !== 5125)) {
      throw new Error(`Axima-RT: ${label} index accessor must be non-normalized UNSIGNED_BYTE/UNSIGNED_SHORT/UNSIGNED_INT`);
    }
    if (idxRes.count % 3 !== 0) throw new Error(`Axima-RT: ${label} index count ${idxRes.count} is not a multiple of 3 for TRIANGLES`);
    indices = new Uint32Array(idxRes.count);
    for (let i = 0; i < idxRes.count; i++) {
      const v = idxRes.data[i];
      if (v >= vertexCount) throw new Error(`Axima-RT: ${label} index ${v} at position ${i} is out of range [0, ${vertexCount})`);
      indices[i] = v;
    }
  } else {
    if (vertexCount % 3 !== 0) throw new Error(`Axima-RT: ${label} non-indexed TRIANGLES vertex count ${vertexCount} is not a multiple of 3`);
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  }
  if (indices.length === 0) { ctx.warn('Primitive has no triangles; skipped primitive'); return null; }

  let normals;
  if (attributes.NORMAL !== undefined) {
    const nrmRes = _readAccessor(ctx, attributes.NORMAL);
    if (nrmRes.type !== 'VEC3') throw new Error(`Axima-RT: ${label} NORMAL accessor must be VEC3 (got ${nrmRes.type})`);
    if (nrmRes.componentType !== 5126 && !nrmRes.normalized) throw new Error(`Axima-RT: ${label} NORMAL accessor must be FLOAT or normalized integer`);
    if (nrmRes.count !== vertexCount) throw new Error(`Axima-RT: ${label} NORMAL count ${nrmRes.count} does not match POSITION count ${vertexCount}`);
    const raw = nrmRes.data;
    normals = new Float32Array(vertexCount * 3);
    let degenerate = false;
    for (let i = 0; i < vertexCount; i++) {
      const nx = raw[i * 3], ny = raw[i * 3 + 1], nz = raw[i * 3 + 2];
      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) throw new Error(`Axima-RT: ${label} NORMAL accessor contains non-finite values`);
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
    if (uvRes.type !== 'VEC2') throw new Error(`Axima-RT: ${label} TEXCOORD_0 accessor must be VEC2 (got ${uvRes.type})`);
    const validComp = uvRes.componentType === 5126 || ((uvRes.componentType === 5121 || uvRes.componentType === 5123) && uvRes.normalized);
    if (!validComp) throw new Error(`Axima-RT: ${label} TEXCOORD_0 accessor must be FLOAT or normalized UNSIGNED_BYTE/UNSIGNED_SHORT`);
    if (uvRes.count !== vertexCount) throw new Error(`Axima-RT: ${label} TEXCOORD_0 count ${uvRes.count} does not match POSITION count ${vertexCount}`);
    const raw = uvRes.data;
    uvs = new Float32Array(vertexCount * 2);
    for (let i = 0; i < vertexCount * 2; i++) {
      const v = raw[i];
      if (!Number.isFinite(v)) throw new Error(`Axima-RT: ${label} TEXCOORD_0 accessor contains non-finite values`);
      uvs[i] = v;
    }
  } else {
    uvs = new Float32Array(vertexCount * 2);
  }

  let tangents = null;
  if (attributes.TANGENT !== undefined) {
    const tanRes = _readAccessor(ctx, attributes.TANGENT);
    if (tanRes.type !== 'VEC4') throw new Error(`Axima-RT: ${label} TANGENT accessor must be VEC4 (got ${tanRes.type})`);
    if (tanRes.componentType !== 5126 && !tanRes.normalized) throw new Error(`Axima-RT: ${label} TANGENT accessor must be FLOAT or normalized integer`);
    if (tanRes.count !== vertexCount) throw new Error(`Axima-RT: ${label} TANGENT count ${tanRes.count} does not match POSITION count ${vertexCount}`);
    const raw = tanRes.data;
    const out = new Float32Array(vertexCount * 4);
    let degenerate = false;
    for (let i = 0; i < vertexCount; i++) {
      const tx0 = raw[i * 4], ty0 = raw[i * 4 + 1], tz0 = raw[i * 4 + 2], tw = raw[i * 4 + 3];
      if (!Number.isFinite(tx0) || !Number.isFinite(ty0) || !Number.isFinite(tz0) || !Number.isFinite(tw)) {
        throw new Error(`Axima-RT: ${label} TANGENT accessor contains non-finite values`);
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

  // Morph targets：POSITION/NORMAL delta（與 base 同頂點數）
  const morphTargets = [];
  if (prim.targets !== undefined) {
    for (let ti = 0; ti < prim.targets.length; ti++) {
      const targetDef = prim.targets[ti];
      if (!_isPlainObject(targetDef)) throw new Error(`Axima-RT: ${label} target ${ti} must be an object`);
      const morph = {};
      if (targetDef.POSITION !== undefined) {
        const pRes = _readAccessor(ctx, targetDef.POSITION);
        if (pRes.type !== 'VEC3' || pRes.componentType !== 5126 || pRes.normalized) {
          throw new Error(`Axima-RT: ${label} target ${ti} POSITION accessor must be non-normalized VEC3 FLOAT`);
        }
        if (pRes.count !== vertexCount) {
          throw new Error(`Axima-RT: ${label} target ${ti} POSITION count ${pRes.count} does not match POSITION count ${vertexCount}`);
        }
        for (let i = 0; i < pRes.data.length; i++) {
          if (!Number.isFinite(pRes.data[i])) throw new Error(`Axima-RT: ${label} target ${ti} POSITION contains non-finite values`);
        }
        morph.positions = pRes.data;
      }
      if (targetDef.NORMAL !== undefined) {
        const nRes = _readAccessor(ctx, targetDef.NORMAL);
        if (nRes.type !== 'VEC3' || nRes.componentType !== 5126 || nRes.normalized) {
          throw new Error(`Axima-RT: ${label} target ${ti} NORMAL accessor must be non-normalized VEC3 FLOAT`);
        }
        if (nRes.count !== vertexCount) {
          throw new Error(`Axima-RT: ${label} target ${ti} NORMAL count ${nRes.count} does not match POSITION count ${vertexCount}`);
        }
        for (let i = 0; i < nRes.data.length; i++) {
          if (!Number.isFinite(nRes.data[i])) throw new Error(`Axima-RT: ${label} target ${ti} NORMAL contains non-finite values`);
        }
        morph.normals = nRes.data;
      }
      if (morph.positions === undefined && morph.normals === undefined) {
        ctx.warn(`${label} morph target ${ti} has neither POSITION nor NORMAL; skipped`);
        continue;
      }
      morphTargets.push(morph);
    }
  }

  const curvature = computeCurvature(positions, normals, indices);
  const geometry = new Geometry({ positions, normals, uvs, tangents, curvature, indices, name: geometryName });
  geometry.ensureAttributes();
  geometry.computeBounds();
  return { geometry, morphTargets, vertexCount };
}

// ---------- 節點階層 ----------

function _applyNodeTransform(node, nodeIndex, object) {
  const hasMatrix = node.matrix !== undefined;
  const hasTRS = node.translation !== undefined || node.rotation !== undefined || node.scale !== undefined;
  if (hasMatrix && hasTRS) throw new Error(`Axima-RT: node ${nodeIndex} defines both matrix and TRS; they are mutually exclusive`);
  if (hasMatrix) {
    const m = node.matrix;
    if (!Array.isArray(m) || m.length !== 16) throw new Error(`Axima-RT: node ${nodeIndex} matrix must be an array of 16 numbers`);
    for (let i = 0; i < 16; i++) {
      if (typeof m[i] !== 'number' || !Number.isFinite(m[i])) throw new Error(`Axima-RT: node ${nodeIndex} matrix[${i}] must be a finite number`);
    }
    const mat = new Mat4().fromArray(m);
    mat.decompose(object.position, object.quaternion, object.scale);
    const vals = [
      object.position.x, object.position.y, object.position.z,
      object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w,
      object.scale.x, object.scale.y, object.scale.z,
    ];
    for (const v of vals) if (!Number.isFinite(v)) throw new Error(`Axima-RT: node ${nodeIndex} matrix cannot be decomposed`);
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
      if (!(len > 1e-12)) throw new Error(`Axima-RT: node ${nodeIndex} rotation quaternion has zero length`);
      object.quaternion.set(r[0] / len, r[1] / len, r[2] / len, r[3] / len);
    }
    if (node.scale !== undefined) {
      const s = _numberArray(node.scale, 3, [1, 1, 1], `node ${nodeIndex} scale`);
      object.scale.set(s[0], s[1], s[2]);
    }
  }
}

// ---------- 蒙皮 / Morph / 燈光 / 動畫 ----------

/** 解析 json.skins[]：驗證 joints 節點索引並讀取 inverseBindMatrices（缺省時每關節 identity） */
function _parseSkinDefs(ctx) {
  const defs = [];
  for (let i = 0; i < ctx.skins.length; i++) {
    const skin = ctx.skins[i];
    if (!_isPlainObject(skin)) throw new Error(`Axima-RT: skin ${i} must be an object`);
    const name = (typeof skin.name === 'string' && skin.name.length > 0) ? skin.name : `skin_${i}`;
    const joints = skin.joints;
    if (!Array.isArray(joints) || joints.length === 0) throw new Error(`Axima-RT: skin ${i} joints must be a non-empty array`);
    for (let k = 0; k < joints.length; k++) {
      const j = joints[k];
      if (!Number.isInteger(j) || j < 0 || j >= ctx.nodes.length) {
        throw new Error(`Axima-RT: skin ${i} joint ${k} node index ${j} out of range [0, ${ctx.nodes.length})`);
      }
    }
    if (skin.skeleton !== undefined) {
      if (!Number.isInteger(skin.skeleton) || skin.skeleton < 0 || skin.skeleton >= ctx.nodes.length) {
        throw new Error(`Axima-RT: skin ${i} skeleton node index ${skin.skeleton} out of range [0, ${ctx.nodes.length})`);
      }
    }
    const ibm = new Float32Array(joints.length * 16);
    if (skin.inverseBindMatrices !== undefined) {
      const res = _readAccessor(ctx, skin.inverseBindMatrices);
      if (res.type !== 'MAT4' || res.componentType !== 5126 || res.normalized) {
        throw new Error(`Axima-RT: skin ${i} inverseBindMatrices accessor must be non-normalized MAT4 FLOAT (got ${res.type} componentType ${res.componentType})`);
      }
      if (res.count < joints.length) {
        throw new Error(`Axima-RT: skin ${i} inverseBindMatrices count ${res.count} is smaller than joint count ${joints.length}`);
      }
      for (let k = 0; k < joints.length * 16; k++) {
        if (!Number.isFinite(res.data[k])) throw new Error(`Axima-RT: skin ${i} inverseBindMatrices contains non-finite values`);
      }
      ibm.set(res.data.subarray(0, joints.length * 16));
    } else {
      for (let k = 0; k < joints.length; k++) {
        const o = k * 16;
        ibm[o] = 1; ibm[o + 5] = 1; ibm[o + 10] = 1; ibm[o + 15] = 1;
      }
    }
    defs.push({ index: i, name, joints: joints.slice(), inverseBindMatrices: ibm, bones: new Array(joints.length).fill(null) });
  }
  return defs;
}

/** 讀取 JOINTS_0（ubyte/ushort）與 WEIGHTS_0（float 或 normalized ubyte/ushort） */
function _readSkinAttributes(ctx, attributes, vertexCount, skin, label) {
  const jRes = _readAccessor(ctx, attributes.JOINTS_0);
  if (jRes.type !== 'VEC4') throw new Error(`Axima-RT: ${label} JOINTS_0 accessor must be VEC4 (got ${jRes.type})`);
  if (jRes.componentType !== 5121 && jRes.componentType !== 5123) {
    throw new Error(`Axima-RT: ${label} JOINTS_0 accessor must be UNSIGNED_BYTE or UNSIGNED_SHORT (got componentType ${jRes.componentType})`);
  }
  if (jRes.normalized) throw new Error(`Axima-RT: ${label} JOINTS_0 accessor must not be normalized`);
  if (jRes.count !== vertexCount) {
    throw new Error(`Axima-RT: ${label} JOINTS_0 count ${jRes.count} does not match POSITION count ${vertexCount}`);
  }
  const wRes = _readAccessor(ctx, attributes.WEIGHTS_0);
  if (wRes.type !== 'VEC4') throw new Error(`Axima-RT: ${label} WEIGHTS_0 accessor must be VEC4 (got ${wRes.type})`);
  const wComp = wRes.componentType;
  const wValid = wComp === 5126 || ((wComp === 5121 || wComp === 5123) && wRes.normalized);
  if (!wValid) {
    throw new Error(`Axima-RT: ${label} WEIGHTS_0 accessor must be FLOAT or normalized UNSIGNED_BYTE/UNSIGNED_SHORT (got componentType ${wComp})`);
  }
  if (wRes.count !== vertexCount) {
    throw new Error(`Axima-RT: ${label} WEIGHTS_0 count ${wRes.count} does not match POSITION count ${vertexCount}`);
  }
  const jointCount = skin.joints.length;
  const quadCount = vertexCount * 4;
  const skinIndices = new Uint32Array(quadCount);
  for (let i = 0; i < quadCount; i++) {
    const v = jRes.data[i];
    if (!Number.isInteger(v) || v < 0 || v >= jointCount) {
      throw new Error(`Axima-RT: ${label} JOINTS_0 index ${v} at vertex ${Math.floor(i / 4)} is out of range [0, ${jointCount})`);
    }
    skinIndices[i] = v;
  }
  const skinWeights = new Float32Array(quadCount);
  for (let i = 0; i < quadCount; i++) {
    const w = wRes.data[i];
    if (typeof w !== 'number' || !Number.isFinite(w)) {
      throw new Error(`Axima-RT: ${label} WEIGHTS_0 contains non-finite values`);
    }
    if (w < 0) throw new Error(`Axima-RT: ${label} WEIGHTS_0 weight ${w} at vertex ${Math.floor(i / 4)} must be >= 0`);
    skinWeights[i] = w;
  }
  return { skinIndices, skinWeights };
}

/** morph 初始權重：node.weights ?? mesh.weights ?? zeros(targetCount) */
function _resolveMorphWeights(nodeWeights, meshWeights, targetCount, nodeIndex, meshIndex) {
  let raw = nodeWeights;
  if (raw === undefined) raw = meshWeights;
  if (raw === undefined) return new Float32Array(targetCount);
  if (!Array.isArray(raw)) {
    throw new Error(`Axima-RT: node ${nodeIndex} (mesh ${meshIndex}) morph weights must be an array of numbers`);
  }
  if (raw.length !== targetCount) {
    throw new Error(`Axima-RT: node ${nodeIndex} (mesh ${meshIndex}) morph weights length ${raw.length} does not match morph target count ${targetCount}`);
  }
  const out = new Float32Array(targetCount);
  for (let i = 0; i < targetCount; i++) {
    const w = raw[i];
    if (typeof w !== 'number' || !Number.isFinite(w)) {
      throw new Error(`Axima-RT: node ${nodeIndex} (mesh ${meshIndex}) morph weights[${i}] must be a finite number`);
    }
    out[i] = w;
  }
  return out;
}

/** 解析 json.extensions.KHR_lights_punctual.lights[] 為 Axima-RT Light 參數 */
function _parseLightDefs(ctx) {
  const json = ctx.json;
  if (json.extensions === undefined || json.extensions.KHR_lights_punctual === undefined) return [];
  const ext = json.extensions.KHR_lights_punctual;
  if (!_isPlainObject(ext)) throw new Error('Axima-RT: KHR_lights_punctual must be an object');
  const list = ext.lights === undefined ? [] : ext.lights;
  if (!Array.isArray(list)) throw new Error('Axima-RT: KHR_lights_punctual.lights must be an array');
  const defs = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i];
    if (!_isPlainObject(l)) throw new Error(`Axima-RT: KHR_lights_punctual light ${i} must be an object`);
    const label = `KHR_lights_punctual light ${i}`;
    const type = l.type;
    if (type !== 'directional' && type !== 'point' && type !== 'spot') {
      throw new Error(`Axima-RT: ${label} has unsupported type "${type}"`);
    }
    const color = _numberArray(l.color, 3, [1, 1, 1], `${label} color`);
    for (let c = 0; c < 3; c++) {
      if (color[c] < 0) throw new Error(`Axima-RT: ${label} color[${c}] must be >= 0`);
    }
    const intensity = _finite(l.intensity, 1, `${label} intensity`);
    if (intensity < 0) throw new Error(`Axima-RT: ${label} intensity must be >= 0`);
    let range = 0;
    if (l.range !== undefined) {
      range = _finite(l.range, 0, `${label} range`);
      if (range < 0) throw new Error(`Axima-RT: ${label} range must be >= 0`);
    }
    let angle = 30;
    let penumbra = 0;
    if (type === 'spot') {
      const spot = l.spot === undefined ? {} : l.spot;
      if (!_isPlainObject(spot)) throw new Error(`Axima-RT: ${label} spot must be an object`);
      const inner = _finite(spot.innerConeAngle, 0, `${label} spot.innerConeAngle`);
      const outer = _finite(spot.outerConeAngle, Math.PI / 4, `${label} spot.outerConeAngle`);
      if (!(outer > 0)) throw new Error(`Axima-RT: ${label} spot.outerConeAngle must be > 0`);
      if (inner < 0 || inner >= outer) throw new Error(`Axima-RT: ${label} spot.innerConeAngle must be >= 0 and < outerConeAngle`);
      if (outer > Math.PI / 2 + 1e-6) throw new Error(`Axima-RT: ${label} spot.outerConeAngle must be <= π/2`);
      angle = radToDeg(outer);
      if (angle > MAX_SPOT_ANGLE_DEG) {
        ctx.warn(`${label} spot.outerConeAngle ${angle.toFixed(2)}° exceeds Axima-RT limit ${MAX_SPOT_ANGLE_DEG}°; clamped`);
        angle = MAX_SPOT_ANGLE_DEG;
      }
      penumbra = 1 - inner / outer;
      if (!(penumbra >= 0)) penumbra = 0;
      if (penumbra > 1) penumbra = 1;
    }
    defs.push({
      index: i,
      name: (typeof l.name === 'string' && l.name.length > 0) ? l.name : null,
      type,
      color: [color[0], color[1], color[2]],
      intensity,
      range,
      angle,
      penumbra,
    });
  }
  return defs;
}

function _resolveNodeLightIndex(ctx, ext, nodeIndex, lightDefs) {
  if (!_isPlainObject(ext)) throw new Error(`Axima-RT: node ${nodeIndex} KHR_lights_punctual must be an object`);
  const lightIndex = ext.light;
  if (!Number.isInteger(lightIndex) || lightIndex < 0 || lightIndex >= lightDefs.length) {
    throw new Error(`Axima-RT: node ${nodeIndex} KHR_lights_punctual.light index ${lightIndex} out of range [0, ${lightDefs.length})`);
  }
  return lightIndex;
}

/**
 * 共享節點：遞迴複製已構建的階層物件（保留 TRS / 可見性 / userData）。
 * geometry / material 為共享參考；場景圖單一父節點限制下，每個父節點需各自一份實例。
 */
function _cloneHierarchyObject(src) {
  let clone;
  if (src instanceof Bone) {
    clone = new Bone(src.name);
  } else if (src instanceof Mesh) {
    clone = new Mesh(src.geometry, src.material, {
      name: src.name,
      castShadow: src.castShadow,
      wind: src.wind,
      water: src.water,
    });
    clone.morphTargets = src.morphTargets;
    clone.morphWeights = src.morphWeights;
  } else if (src instanceof Light) {
    clone = new Light(src.type, {
      name: src.name,
      color: [src.color.x, src.color.y, src.color.z],
      intensity: src.intensity,
      range: src.range,
      angle: src.angle,
      penumbra: src.penumbra,
      sourceRadius: src.sourceRadius,
      castShadow: src.castShadow,
    });
    if (src.direction) clone.direction = src.direction.clone();
  } else {
    clone = new Group(src.name);
  }
  clone.position.copy(src.position);
  clone.quaternion.copy(src.quaternion);
  clone.scale.copy(src.scale);
  clone.visible = src.visible;
  clone.userData = { ...src.userData };
  for (const child of src.children) clone.add(_cloneHierarchyObject(child));
  return clone;
}

function _buildHierarchy(ctx, materials, defaultHolder, skinDefs, lightDefs) {
  const { nodes, meshes, scenes } = ctx;
  const gltfMaterialCount = ctx.materialsJson.length;
  let rootName = 'glb_root';
  let rootNodeIndices;
  if (scenes.length > 0) {
    const sceneIndex = ctx.json.scene === undefined ? 0 : ctx.json.scene;
    if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex >= scenes.length) {
      throw new Error(`Axima-RT: scene index ${sceneIndex} out of range [0, ${scenes.length})`);
    }
    const sceneDef = scenes[sceneIndex];
    if (!_isPlainObject(sceneDef)) throw new Error(`Axima-RT: scene ${sceneIndex} must be an object`);
    if (typeof sceneDef.name === 'string' && sceneDef.name.length > 0) rootName = sceneDef.name;
    rootNodeIndices = sceneDef.nodes === undefined ? [] : sceneDef.nodes;
    if (!Array.isArray(rootNodeIndices)) throw new Error(`Axima-RT: scene ${sceneIndex} nodes must be an array`);
  } else {
    if (ctx.json.scene !== undefined) throw new Error(`Axima-RT: glTF defines scene index ${ctx.json.scene} but "scenes" is missing or empty`);
    const isChild = new Set();
    for (const n of nodes) {
      if (_isPlainObject(n) && Array.isArray(n.children)) for (const c of n.children) isChild.add(c);
    }
    rootNodeIndices = nodes.map((_, i) => i).filter((i) => !isChild.has(i));
  }

  const root = new Group(rootName);
  const visiting = new Set();
  const built = new Set();
  // nodeIndex -> 首次構建的 Object3D；共享節點後續引用由此複製（保留 TRS）
  const builtObjects = new Map();
  const jointNodes = new Set();
  for (const skin of skinDefs) for (const j of skin.joints) jointNodes.add(j);

  // nodeIndex -> { object: 階層物件|null, regular: Mesh[], skinned: 蒙皮紀錄[] }
  const nodeInfo = new Map();
  const skinRecords = [];
  const lights = [];
  const lightRecords = [];

  const getDefaultMaterial = () => {
    if (!defaultHolder.material) {
      defaultHolder.material = Material.fromPreset('default');
      materials.push(defaultHolder.material);
    }
    return defaultHolder.material;
  };

  const registerJointBones = (nodeIndex, bone) => {
    for (const skin of skinDefs) {
      for (let k = 0; k < skin.joints.length; k++) {
        if (skin.joints[k] === nodeIndex) skin.bones[k] = bone;
      }
    }
  };

  const makeLight = (def, nodeName, nodeIndex) => {
    const params = {
      name: def.name ?? nodeName,
      color: [def.color[0], def.color[1], def.color[2]], // glTF light.color 已是 linear
      intensity: def.intensity,
      range: def.range,
    };
    if (def.type === 'spot') {
      params.angle = def.angle;
      params.penumbra = def.penumbra;
    }
    const light = new Light(def.type, params);
    lights.push(light);
    lightRecords.push({ light, nodeIndex });
    return light;
  };

  const buildNode = (nodeIndex) => {
    if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= nodes.length) {
      throw new Error(`Axima-RT: node index ${nodeIndex} out of range [0, ${nodes.length})`);
    }
    // cycle 偵測優先於共享判斷：建構中就再次引用代表真的有環
    if (visiting.has(nodeIndex)) throw new Error(`Axima-RT: node hierarchy contains a cycle at node ${nodeIndex}`);
    if (builtObjects.has(nodeIndex)) {
      // 共享節點：TRS 源自同一 node 定義故一致；場景圖僅容許單一父節點，故複製一份保留 TRS
      return _cloneHierarchyObject(builtObjects.get(nodeIndex));
    }
    visiting.add(nodeIndex);
    const node = nodes[nodeIndex];
    if (!_isPlainObject(node)) throw new Error(`Axima-RT: node ${nodeIndex} must be an object`);
    const nodeName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : `node_${nodeIndex}`;

    // 節點擴充：KHR_lights_punctual（其餘為警告）
    let lightIndex = null;
    if (node.extensions !== undefined) {
      if (!_isPlainObject(node.extensions)) throw new Error(`Axima-RT: node ${nodeIndex} extensions must be an object`);
      for (const key of Object.keys(node.extensions)) {
        if (key === 'KHR_lights_punctual') {
          lightIndex = _resolveNodeLightIndex(ctx, node.extensions[key], nodeIndex, lightDefs);
        } else if (key === 'EXT_mesh_gpu_instancing') ctx.warn(WARN.gpuInstancing);
        else if (!KNOWN_EXTENSIONS.has(key)) _unknownExtensionWarn(ctx, key);
      }
    }
    // node.camera 忽略（不載入相機）

    let childList = [];
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) throw new Error(`Axima-RT: node ${nodeIndex} children must be an array`);
      childList = node.children;
    }

    // 蒙皮引用
    let skinIndex = -1;
    if (node.skin !== undefined) {
      if (!Number.isInteger(node.skin) || node.skin < 0 || node.skin >= skinDefs.length) {
        throw new Error(`Axima-RT: node ${nodeIndex} skin index ${node.skin} out of range [0, ${skinDefs.length})`);
      }
      if (node.mesh === undefined) {
        ctx.warn(`node ${nodeIndex} references skin ${node.skin} but has no mesh; skin ignored`);
      } else {
        skinIndex = node.skin;
      }
    }

    // 建立 mesh primitives（分為一般 Mesh 與蒙皮紀錄）
    let hasMesh = false;
    let prims = null;
    let baseName = nodeName;
    const regularBuilt = [];
    const skinnedBuilt = [];
    if (node.mesh !== undefined) {
      if (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshes.length) {
        throw new Error(`Axima-RT: node ${nodeIndex} mesh index ${node.mesh} out of range [0, ${meshes.length})`);
      }
      const mesh = meshes[node.mesh];
      if (!_isPlainObject(mesh)) throw new Error(`Axima-RT: mesh ${node.mesh} must be an object`);
      if (!Array.isArray(mesh.primitives)) throw new Error(`Axima-RT: mesh ${node.mesh} primitives must be an array`);
      hasMesh = true;
      const meshName = (typeof mesh.name === 'string' && mesh.name.length > 0) ? mesh.name : `mesh_${node.mesh}`;
      baseName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : meshName;
      prims = mesh.primitives;
      for (let p = 0; p < prims.length; p++) {
        const prim = prims[p];
        if (!_isPlainObject(prim)) throw new Error(`Axima-RT: mesh ${node.mesh} primitive ${p} must be an object`);
        const geometryName = prims.length > 1 ? `${meshName}_primitive_${p}` : meshName;
        const builtPrim = _buildPrimitiveGeometry(ctx, node.mesh, p, prim, geometryName);
        if (!builtPrim) continue;
        const { geometry, morphTargets, vertexCount } = builtPrim;
        let material;
        if (prim.material === undefined) {
          material = getDefaultMaterial();
        } else {
          if (!Number.isInteger(prim.material) || prim.material < 0 || prim.material >= gltfMaterialCount) {
            throw new Error(`Axima-RT: mesh ${node.mesh} primitive ${p} material index ${prim.material} out of range [0, ${gltfMaterialCount})`);
          }
          material = materials[prim.material];
        }
        const meshObjectName = prims.length > 1 ? `${baseName}_primitive_${p}` : baseName;
        const morphWeights = _resolveMorphWeights(node.weights, mesh.weights, morphTargets.length, nodeIndex, node.mesh);
        if (skinIndex >= 0) {
          const attributes = prim.attributes;
          if (attributes.JOINTS_0 === undefined || attributes.WEIGHTS_0 === undefined) {
            ctx.warn(`mesh ${node.mesh} primitive ${p} is skinned but is missing JOINTS_0 or WEIGHTS_0; falling back to regular Mesh`);
          } else {
            const skinData = _readSkinAttributes(ctx, attributes, vertexCount, skinDefs[skinIndex], `mesh ${node.mesh} primitive ${p}`);
            const rec = {
              nodeIndex,
              skinIndex,
              geometry,
              material,
              name: meshObjectName,
              skinIndices: skinData.skinIndices,
              skinWeights: skinData.skinWeights,
              morphTargets,
              morphWeights,
              mesh: null,
            };
            skinnedBuilt.push(rec);
            skinRecords.push(rec);
            continue;
          }
        }
        const meshObject = new Mesh(geometry, material, { name: meshObjectName });
        meshObject.morphTargets = morphTargets;
        meshObject.morphWeights = morphWeights;
        regularBuilt.push(meshObject);
      }
    }

    const isJoint = jointNodes.has(nodeIndex);
    const hasRegular = regularBuilt.length > 0;
    const hasSkinned = skinnedBuilt.length > 0;
    let object = null;

    if (isJoint) {
      object = new Bone(nodeName);
      for (const m of regularBuilt) object.add(m);
      registerJointBones(nodeIndex, object);
    } else if (hasRegular) {
      if (prims !== null && prims.length === 1 && regularBuilt.length === 1 && !hasSkinned) {
        object = regularBuilt[0];
      } else {
        const group = new Group(baseName);
        for (const m of regularBuilt) group.add(m);
        object = group;
      }
    } else if (hasSkinned) {
      // 純蒙皮節點：只有需要承載子節點或燈光時才建立階層佔位 Group
      if (childList.length > 0 || lightIndex !== null) object = new Group(baseName);
    } else if (hasMesh) {
      // mesh 存在但所有 primitive 皆被跳過（Draco/meshopt/非 TRIANGLES）
      object = new Group(baseName);
    } else {
      // 無 mesh 節點（含僅帶燈光的節點）：保留為 Group(nodeName)，燈光以 local origin 附加
      object = new Group(nodeName);
    }

    if (lightIndex !== null) {
      object.add(makeLight(lightDefs[lightIndex], nodeName, nodeIndex));
    }
    if (object !== null) _applyNodeTransform(node, nodeIndex, object);
    builtObjects.set(nodeIndex, object);
    nodeInfo.set(nodeIndex, { object, regular: regularBuilt, skinned: skinnedBuilt });
    for (const childIndex of childList) {
      const childObj = buildNode(childIndex);
      if (childObj === null) continue;
      if (object === null) throw new Error('Axima-RT: internal error: child node built without a hierarchy parent');
      object.add(childObj);
    }
    visiting.delete(nodeIndex);
    built.add(nodeIndex);
    return object;
  };

  const rootChildren = [];
  for (const idx of rootNodeIndices) {
    const obj = buildNode(idx);
    if (obj !== null) rootChildren.push(obj);
  }

  // 未出現在場景中的關節節點：補建 Bone 並掛到 root（大聲 warning）
  for (const skin of skinDefs) {
    for (let k = 0; k < skin.joints.length; k++) {
      if (skin.bones[k]) continue;
      const j = skin.joints[k];
      let bone;
      if (built.has(j)) {
        const info = nodeInfo.get(j);
        bone = info ? info.object : null;
      } else {
        bone = buildNode(j);
        if (bone !== null) rootChildren.push(bone);
      }
      if (!(bone instanceof Bone)) {
        throw new Error(`Axima-RT: skin "${skin.name}" joint node ${j} could not be created as Bone`);
      }
      skin.bones[k] = bone;
      ctx.warn(`skin "${skin.name}" joint node ${j} is not part of the scene; attached to root`);
    }
  }

  root.updateMatrixWorld();
  const rootInv = new Mat4().copy(root.matrixWorld).invert();
  const skinnedMeshes = [];
  for (const rec of skinRecords) {
    const skin = skinDefs[rec.skinIndex];
    const skinnedMesh = new SkinnedMesh(rec.geometry, rec.material, {
      name: rec.name,
      bones: skin.bones,
      inverseBindMatrices: skin.inverseBindMatrices,
      skinIndices: rec.skinIndices,
      skinWeights: rec.skinWeights,
      bindMatrixInverse: rootInv.clone(),
      morphTargets: rec.morphTargets,
      morphWeights: rec.morphWeights,
    });
    rec.mesh = skinnedMesh;
    skinnedMeshes.push(skinnedMesh);
    root.add(skinnedMesh);
  }
  for (const obj of rootChildren) root.add(obj);
  root.updateMatrixWorld();

  // 方向光/聚光以節點世界 -Z 為行進方向（renderer 讀 matrixWorld；此處另存世界方向供檢視）
  for (const rec of lightRecords) {
    const e = rec.light.matrixWorld.elements;
    let dx = -e[8], dy = -e[9], dz = -e[10];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-12) { dx /= len; dy /= len; dz /= len; } else { dx = 0; dy = 0; dz = -1; }
    rec.light.direction = new Vec3(dx, dy, dz);
  }

  return { root, nodeInfo, skinnedMeshes, lights };
}

/** 動畫頻道目標：蒙皮節點以 SkinnedMesh（每 primitive 一個）為目標，其餘為節點階層物件 */
function _animationNodeTargets(hier, nodeIndex, path) {
  const info = hier.nodeInfo.get(nodeIndex);
  if (!info) return [];
  const skinned = info.skinned;
  const hasRegular = info.regular.length > 0;
  if (path === 'weights') {
    if (skinned.length > 0) return skinned.map((r) => r.mesh).filter((m) => m !== null);
    return info.object !== null ? [info.object] : [];
  }
  if (skinned.length > 0 && !hasRegular) return skinned.map((r) => r.mesh).filter((m) => m !== null);
  return info.object !== null ? [info.object] : [];
}

/** json.animations[] → AnimationClip[] */
function _buildAnimations(ctx, hier) {
  const clips = [];
  for (let ai = 0; ai < ctx.animations.length; ai++) {
    const anim = ctx.animations[ai];
    if (!_isPlainObject(anim)) throw new Error(`Axima-RT: animation ${ai} must be an object`);
    if (anim.name !== undefined && typeof anim.name !== 'string') throw new Error(`Axima-RT: animation ${ai} name must be a string`);
    const clipName = (typeof anim.name === 'string' && anim.name.length > 0) ? anim.name : `animation_${ai}`;
    const channels = anim.channels === undefined ? [] : anim.channels;
    const samplers = anim.samplers === undefined ? [] : anim.samplers;
    if (!Array.isArray(channels)) throw new Error(`Axima-RT: animation ${ai} channels must be an array`);
    if (!Array.isArray(samplers)) throw new Error(`Axima-RT: animation ${ai} samplers must be an array`);

    const parsedSamplers = [];
    let maxTime = 0;
    for (let si = 0; si < samplers.length; si++) {
      const s = samplers[si];
      if (!_isPlainObject(s)) throw new Error(`Axima-RT: animation ${ai} sampler ${si} must be an object`);
      if (s.input === undefined) throw new Error(`Axima-RT: animation ${ai} sampler ${si} is missing input accessor`);
      if (s.output === undefined) throw new Error(`Axima-RT: animation ${ai} sampler ${si} is missing output accessor`);
      const inRes = _readAccessor(ctx, s.input);
      if (inRes.type !== 'SCALAR' || inRes.componentType !== 5126 || inRes.normalized) {
        throw new Error(`Axima-RT: animation ${ai} sampler ${si} input accessor must be SCALAR FLOAT (got ${inRes.type} componentType ${inRes.componentType})`);
      }
      if (inRes.count === 0) throw new Error(`Axima-RT: animation ${ai} sampler ${si} input accessor has zero keyframes`);
      const times = inRes.data;
      for (let k = 0; k < times.length; k++) {
        const t = times[k];
        if (!Number.isFinite(t)) throw new Error(`Axima-RT: animation ${ai} sampler ${si} input time[${k}] must be a finite number`);
        if (t > maxTime) maxTime = t;
      }
      const outRes = _readAccessor(ctx, s.output);
      if (outRes.componentType !== 5126 || outRes.normalized) {
        throw new Error(`Axima-RT: animation ${ai} sampler ${si} output accessor must be FLOAT (got componentType ${outRes.componentType})`);
      }
      for (let k = 0; k < outRes.data.length; k++) {
        if (!Number.isFinite(outRes.data[k])) throw new Error(`Axima-RT: animation ${ai} sampler ${si} output contains non-finite values`);
      }
      const interpolation = s.interpolation === undefined ? 'LINEAR' : s.interpolation;
      if (typeof interpolation !== 'string') throw new Error(`Axima-RT: animation ${ai} sampler ${si} interpolation must be a string`);
      parsedSamplers.push({ times, values: outRes.data, count: outRes.count, type: outRes.type, interpolation });
    }

    const tracks = [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci];
      if (!_isPlainObject(ch)) throw new Error(`Axima-RT: animation ${ai} channel ${ci} must be an object`);
      if (!Number.isInteger(ch.sampler) || ch.sampler < 0 || ch.sampler >= parsedSamplers.length) {
        throw new Error(`Axima-RT: animation ${ai} channel ${ci} sampler index ${ch.sampler} out of range [0, ${parsedSamplers.length})`);
      }
      const sampler = parsedSamplers[ch.sampler];
      const target = ch.target;
      if (!_isPlainObject(target) || target.node === undefined || target.node === null) {
        ctx.warn(`Animation "${clipName}" channel ${ci} has no target node; skipped`);
        continue;
      }
      if (!Number.isInteger(target.node) || target.node < 0 || target.node >= ctx.nodes.length) {
        throw new Error(`Axima-RT: animation ${ai} channel ${ci} target node ${target.node} out of range [0, ${ctx.nodes.length})`);
      }
      const path = target.path;
      if (path !== 'translation' && path !== 'rotation' && path !== 'scale' && path !== 'weights') {
        ctx.warn(`Animation "${clipName}" channel ${ci} has unsupported target path "${path}"; skipped`);
        continue;
      }
      if (sampler.interpolation !== 'LINEAR' && sampler.interpolation !== 'STEP' && sampler.interpolation !== 'CUBICSPLINE') {
        ctx.warn(`Animation "${clipName}" channel ${ci} uses unsupported interpolation "${sampler.interpolation}"; skipped`);
        continue;
      }
      const targets = _animationNodeTargets(hier, target.node, path);
      if (targets.length === 0) {
        ctx.warn(`Animation "${clipName}" channel ${ci} targets node ${target.node} which is not part of the scene; skipped`);
        continue;
      }
      const keyMul = sampler.interpolation === 'CUBICSPLINE' ? 3 : 1;
      const keyCount = sampler.times.length;
      if (path === 'weights') {
        if (sampler.type !== 'SCALAR') {
          throw new Error(`Axima-RT: animation ${ai} channel ${ci} weights output accessor must be SCALAR (got ${sampler.type})`);
        }
        if (sampler.values.length % keyCount !== 0) {
          throw new Error(`Axima-RT: animation ${ai} channel ${ci} weights output count ${sampler.values.length} is not a multiple of input key count ${keyCount}`);
        }
        const perKey = sampler.values.length / keyCount;
        if (perKey % keyMul !== 0) {
          throw new Error(`Axima-RT: animation ${ai} channel ${ci} weights output count ${sampler.values.length} cannot be split into ${keyCount} keys of ${keyMul === 3 ? '3 × ' : ''}weightCount`);
        }
        const weightCount = perKey / keyMul;
        if (weightCount <= 0) throw new Error(`Axima-RT: animation ${ai} channel ${ci} weights track has zero weights per key`);
        const matching = targets.filter((tgt) => (Array.isArray(tgt.morphTargets) ? tgt.morphTargets.length : 0) === weightCount);
        if (matching.length === 0) {
          const got = Array.isArray(targets[0].morphTargets) ? targets[0].morphTargets.length : 0;
          ctx.warn(`Animation "${clipName}" channel ${ci} weights has ${weightCount} weights per key but target has ${got} morph targets; skipped`);
          continue;
        }
        for (const tgt of matching) {
          tracks.push({ type: 'weights', target: tgt, times: sampler.times, values: sampler.values, interpolation: sampler.interpolation });
        }
      } else {
        const expectedType = path === 'rotation' ? 'VEC4' : 'VEC3';
        if (sampler.type !== expectedType) {
          throw new Error(`Axima-RT: animation ${ai} channel ${ci} ${path} output accessor must be ${expectedType} (got ${sampler.type})`);
        }
        const expectedCount = keyCount * keyMul;
        if (sampler.count !== expectedCount) {
          throw new Error(`Axima-RT: animation ${ai} channel ${ci} ${path} output count ${sampler.count} does not match expected ${expectedCount} (${keyCount} keys${keyMul === 3 ? ' × 3 (CUBICSPLINE)' : ''})`);
        }
        for (const tgt of targets) {
          tracks.push({ type: path, target: tgt, times: sampler.times, values: sampler.values, interpolation: sampler.interpolation });
        }
      }
    }
    clips.push(new AnimationClip({ name: clipName, duration: maxTime, tracks }));
  }
  return clips;
}

// ---------- 公開 API ----------

/**
 * 解析 glTF 2.0 二進位（GLB）資料。
 * @param {ArrayBuffer} arrayBuffer
 * @param {{decodeImage?: (bytes: Uint8Array, mimeType: string) => Promise<{width:number,height:number,data:Uint8Array|Uint8ClampedArray}>, decodeKtx2?: (bytes: Uint8Array, info: {width:number,height:number,vkFormat:number}) => Promise<{width:number,height:number,data:Uint8Array|Uint8ClampedArray}>, atlasMaxSize?: number, baseUrl?: string}} [options]
 * @returns {Promise<{root: Group, atlases: {albedo: TextureAtlas|null, normal: TextureAtlas|null, orm: TextureAtlas|null}|null, materials: Material[], warnings: string[], animations: AnimationClip[], skins: SkinnedMesh[], lights: Light[]}>}
 */
export async function parseGLB(arrayBuffer, options = {}) {
  const opts = _normalizeParseOptions(options);
  const bytes = _toByteView(arrayBuffer);
  const { json, bin } = _parseContainer(bytes);
  _validateAsset(json);

  const warnings = [];
  const warningSet = new Set();
  const warn = (message) => {
    if (typeof message !== 'string' || message.length === 0) throw new Error('Axima-RT: internal warning must be a non-empty string');
    if (!warningSet.has(message)) { warningSet.add(message); warnings.push(message); }
  };

  const ctx = _createContext(json, bin, warn);
  _emitTopLevelWarnings(ctx);
  const skinDefs = _parseSkinDefs(ctx);
  const lightDefs = _parseLightDefs(ctx);

  const packer = new _AtlasPacker(ctx, opts.decodeImage, opts.atlasMaxSize, opts.baseUrl, opts.decodeKtx2);
  const materials = [];
  for (let i = 0; i < ctx.materialsJson.length; i++) {
    const { material, pending } = await _buildMaterial(ctx, packer, i);
    materials.push(material);
    packer.pending.push(pending);
  }
  const atlases = packer.finalize(materials);
  _applyMaterialTextureTransforms(materials, packer.pending);

  const defaultHolder = { material: null };
  const hier = _buildHierarchy(ctx, materials, defaultHolder, skinDefs, lightDefs);
  const root = hier.root;
  const animations = _buildAnimations(ctx, hier);
  const skins = hier.skinnedMeshes;
  const lights = hier.lights;

  root.userData.prismAtlases = atlases;
  root.userData.warnings = warnings;
  root.userData.materials = materials;
  root.userData.animations = animations;
  root.userData.skins = skins;
  root.userData.lights = lights;
  return { root, atlases, materials, warnings, animations, skins, lights };
}

/**
 * 由 URL 載入 GLB；回傳 root Group，並將 atlases / warnings / materials / animations / skins / lights 掛在 root.userData。
 * @param {string} url
 * @param {{decodeImage?: Function, decodeKtx2?: Function, atlasMaxSize?: number}} [options]
 * @returns {Promise<Group>}
 */
export async function loadGLB(url, options = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) throw new Error('Axima-RT: loadGLB requires a non-empty url string');
  if (!_isPlainObject(options)) throw new Error('Axima-RT: loadGLB options must be an object');
  const opts = _normalizeParseOptions(options); // 先驗證參數，避免帶著錯誤選項發網路請求
  if (typeof fetch !== 'function') throw new Error('Axima-RT: loadGLB requires fetch() to be available');
  const rawUrl = url.trim();
  let response;
  try {
    response = await fetch(rawUrl);
  } catch (err) {
    throw new Error(`Axima-RT: loadGLB failed to fetch "${rawUrl}" (${err && err.message ? err.message : err})`);
  }
  if (!response || typeof response.arrayBuffer !== 'function') {
    throw new Error(`Axima-RT: loadGLB fetch("${rawUrl}") returned an invalid response`);
  }
  if (_isFailedResponse(response)) {
    const statusText = typeof response.statusText === 'string' && response.statusText ? ` ${response.statusText}` : '';
    throw new Error(`Axima-RT: loadGLB failed to fetch "${rawUrl}" (HTTP ${response.status}${statusText})`);
  }
  let arrayBuffer;
  try {
    arrayBuffer = await response.arrayBuffer();
  } catch (err) {
    throw new Error(`Axima-RT: loadGLB failed to read response body from "${rawUrl}" (${err && err.message ? err.message : err})`);
  }
  const baseUrl = opts.baseUrl === null ? rawUrl : opts.baseUrl;
  const parsed = await parseGLB(arrayBuffer, { ...options, baseUrl });
  parsed.root.userData.prismAtlases = parsed.atlases;
  parsed.root.userData.warnings = parsed.warnings;
  parsed.root.userData.materials = parsed.materials;
  parsed.root.userData.animations = parsed.animations;
  parsed.root.userData.skins = parsed.skins;
  parsed.root.userData.lights = parsed.lights;
  return parsed.root;
}
