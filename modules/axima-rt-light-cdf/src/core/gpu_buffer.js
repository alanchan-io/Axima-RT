// Axima-RT GPU 佈局常數與緩衝打包工具（與 AGENTS.md §4 完全對應）

export const VERTEX_STRIDE = 64;
export const BVH_NODE_STRIDE = 32;
export const INSTANCE_STRIDE = 128;
export const MATERIAL_STRIDE = 320;
export const LIGHT_STRIDE = 64;
export const EMISSIVE_TRI_STRIDE = 64;
export const CAMERA_UBO_SIZE = 128;
export const FRAME_PARAMS_UBO_SIZE = 256;
export const SHADOW_UBO_SIZE = 64;
export const DENOISE_PARAMS_UBO_SIZE = 64;
export const BLIT_PARAMS_UBO_SIZE = 64;
export const SPOT_SHADOW_COUNT = 4;
export const MAX_SPOT_SHADOWS = SPOT_SHADOW_COUNT;
export const SPOT_SHADOW_UBO_SIZE = 256;
export const SPOT_LAYER_UBO_SIZE = 16;
export const SSAO_PARAMS_UBO_SIZE = 64;
export const NOISE_VOLUME_SIZE = 64;
export const MAX_LIGHTS = 256; // M21：256 盞（Light CDF 二分選燈，PT O(log n)）
export const MAX_EMISSIVE_TRIS = 65536;

export const VERTEX_OFFSETS = { pos: 0, normal: 16, tangent: 32, uv: 48 };
export const BVH_NODE_OFFSETS = { bmin: 0, leftFirst: 12, bmax: 16, count: 28 };
export const INSTANCE_OFFSETS = { l2w0: 0, l2w1: 16, l2w2: 32, w2l0: 48, w2l1: 64, w2l2: 80, meta: 96, spare: 112 };
export const MATERIAL_OFFSETS = {
  baseColor: 0,
  emissive: 16,
  attenuationColor: 32,
  sheenColor: 48,
  subsurfaceColor: 64,
  pbr: 80,
  coat: 96,
  aniso: 112,
  micro: 128,
  weathering: 144,
  weather2: 160,
  albedoRect: 176,
  normalRect: 192,
  ormRect: 208,
  emissiveRect: 224,
  uvParams: 240,
  translucency: 256,
  flags: 272,
  reserved0: 288,
  reserved1: 304,
};
export const LIGHT_OFFSETS = { position: 0, direction: 16, color: 32, params: 48 };
export const EMISSIVE_TRI_OFFSETS = { p0: 0, p1: 16, p2: 32, emission: 48 };
export const CAMERA_OFFSETS = {
  camPos: 0,
  tanHalfFovY: 12,
  camRight: 16,
  aspect: 28,
  camUp: 32,
  near: 44,
  camForward: 48,
  far: 60,
  lens: 64,
  resolution: 80,
  reserved0: 96,
  reserved1: 112,
};
export const FRAME_PARAM_OFFSETS = {
  info: 0,
  flags: 16,
  clamp: 32,
  skySun: 48,
  skyParams: 64,
  skyGround: 80,
  wind: 96,
  water: 112,
  viewport: 128,
  emissive: 144,
  misc: 160,
  fogAlbedo: 176,
  skyClouds: 192,
  skyStars: 208,
  envParams: 224,  // M12：IBL（faceSize, mipCount, intensity, pad）
  fogNoise: 240,   // M17：異質霧（noiseAmount, noiseScale, pad, pad）
};
export const SHADOW_UBO_OFFSETS = { right: 0, up: 16, dir: 32, origin: 48 };
export const DENOISE_PARAM_OFFSETS = { info: 0, res: 16, sigmas: 32, mix: 48 };
// reserved0 (offset 32) 用作 flare：(flareStrength, flareW, flareH, pad)
export const BLIT_PARAM_OFFSETS = { resolution: 0, output: 16, reserved0: 32, reserved1: 48 };
export const SSAO_PARAM_OFFSETS = { res: 0, params: 16, reserved0: 32, reserved1: 48 };

// 材質 texFlags / instance flags / frame flags 位元定義
export const TEX_FLAG = {
  ALBEDO: 1 << 0,
  NORMAL: 1 << 1,
  ORM: 1 << 2,
  EMISSIVE: 1 << 3,
  ALBEDO_TILE: 1 << 4,
  NORMAL_TILE: 1 << 5,
  ORM_TILE: 1 << 6,
  EMISSIVE_TILE: 1 << 7,
};
export const MATERIAL_FLAG = { DOUBLE_SIDED: 1 << 0 };
export const INSTANCE_FLAG = { WIND: 1 << 0, WATER: 1 << 1, EMISSIVE_LISTED: 1 << 2 };
export const FRAME_FLAG = {
  WIND: 1 << 0,
  SKY: 1 << 1,
  EMISSIVE_NEE: 1 << 2,
  WATER: 1 << 3,
  FOG: 1 << 4,
  SUN_SHADOW: 1 << 5,
  IBL: 1 << 6,  // M12：hybrid 使用預濾波環境貼圖（IBL）而非解析天空多點取樣
  HDRI: 1 << 7, // M16：HDRI 環境圖（equirect）取代 skyRadiance 解析天空
  TEMPORAL: 1 << 8, // M18：PT temporal reprojection（上一幀 VP 重投影累積）
};

export function alignTo(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

export function assertAlignment(byteLength, alignment, label = 'buffer') {
  if (byteLength % alignment !== 0) {
    throw new Error(`Axima-RT: ${label} byteLength ${byteLength} is not aligned to ${alignment}`);
  }
}

export function nextPowerOfTwo(value) {
  if (value <= 1) return 1;
  return 2 ** Math.ceil(Math.log2(value));
}

// 可成長的 TypedArray 寫入器：以 byte 為單位追蹤游標，支援 f32/u32 混合（用於 BVHNode 等）
export class BufferWriter {
  constructor(initialBytes = 1024) {
    const size = Math.max(16, alignTo(initialBytes, 16));
    this._buffer = new ArrayBuffer(size);
    this._f32 = new Float32Array(this._buffer);
    this._u32 = new Uint32Array(this._buffer);
    this._u8 = new Uint8Array(this._buffer);
    this.byteLength = 0;
  }

  _ensure(extra) {
    const need = this.byteLength + extra;
    if (need <= this._buffer.byteLength) return;
    let size = this._buffer.byteLength;
    while (size < need) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(this._u8.subarray(0, this.byteLength));
    this._buffer = next;
    this._f32 = new Float32Array(next);
    this._u32 = new Uint32Array(next);
    this._u8 = new Uint8Array(next);
  }

  align(alignment = 16) {
    const pad = (alignment - (this.byteLength % alignment)) % alignment;
    if (pad > 0) {
      this._ensure(pad);
      this._u8.fill(0, this.byteLength, this.byteLength + pad);
      this.byteLength += pad;
    }
    return this;
  }

  f32(...values) {
    this._ensure(values.length * 4);
    const i = this.byteLength / 4;
    for (let k = 0; k < values.length; k++) this._f32[i + k] = values[k];
    this.byteLength += values.length * 4;
    return this;
  }

  u32(...values) {
    this._ensure(values.length * 4);
    const i = this.byteLength / 4;
    for (let k = 0; k < values.length; k++) this._u32[i + k] = values[k] >>> 0;
    this.byteLength += values.length * 4;
    return this;
  }

  vec2(x, y) { return this.f32(x, y); }
  vec3(x, y, z) { return this.f32(x, y, z); }
  vec4(x, y, z, w) { return this.f32(x, y, z, w); }

  mat4(elements) {
    this._ensure(64);
    const i = this.byteLength / 4;
    for (let k = 0; k < 16; k++) this._f32[i + k] = elements[k];
    this.byteLength += 64;
    return this;
  }

  bytes(u8) {
    this._ensure(u8.byteLength);
    this._u8.set(u8, this.byteLength);
    this.byteLength += u8.byteLength;
    return this;
  }

  /** 以位元樣式寫入 f32（用於混合節點） */
  f32Bits(value) {
    this._ensure(4);
    this._f32[this.byteLength / 4] = value;
    this.byteLength += 4;
    return this;
  }

  /** 覆寫已寫入位置（byteOffset 必須 4 對齊） */
  setU32At(byteOffset, value) {
    this._u32[byteOffset / 4] = value >>> 0;
    return this;
  }

  setF32At(byteOffset, value) {
    this._f32[byteOffset / 4] = value;
    return this;
  }

  finish() {
    const len = alignTo(this.byteLength, 4);
    const out = this._buffer.slice(0, Math.max(len, 4));
    return out;
  }
}

// ---------- WebGPU 緩衝工具 ----------

export function createGPUBuffer(device, { label = 'prism-buffer', data = null, size = null, usage }) {
  let byteLength = size !== null ? size : data ? data.byteLength : 0;
  if (!usage) throw new Error(`Axima-RT: createGPUBuffer("${label}") requires usage`);
  byteLength = Math.max(4, alignTo(byteLength, 4));
  if (data) {
    const buffer = device.createBuffer({ label, size: byteLength, usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true });
    const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    new Uint8Array(buffer.getMappedRange()).set(src);
    buffer.unmap();
    return buffer;
  }
  return device.createBuffer({ label, size: byteLength, usage });
}

export function writeGPUBuffer(device, buffer, byteOffset, data) {
  const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  device.queue.writeBuffer(buffer, byteOffset, src, 0, src.byteLength);
}

/**
 * 具名 GPU 緩衝登錄表：replace() 建立新緩衝並 destroy() 舊緩衝。
 * 已提交的 GPU 命令在 WebGPU 規格下仍持有舊緩衝底層配置的參考，destroy() 不會破壞飛行中工作。
 */
export class GPUBufferRegistry {
  constructor(device, label = 'prism') {
    this.device = device;
    this.label = label;
    this._map = new Map();
  }

  create(key, { data = null, size = null, usage }) {
    if (this._map.has(key)) this._map.get(key).destroy();
    const buffer = createGPUBuffer(this.device, { label: `${this.label}:${key}`, data, size, usage });
    this._map.set(key, buffer);
    return buffer;
  }

  replace(key, opts) {
    return this.create(key, opts);
  }

  get(key) {
    const b = this._map.get(key);
    if (!b) throw new Error(`Axima-RT: GPU buffer "${key}" not found`);
    return b;
  }

  has(key) { return this._map.has(key); }

  destroy(key) {
    const b = this._map.get(key);
    if (b) { b.destroy(); this._map.delete(key); }
  }

  destroyAll() {
    for (const b of this._map.values()) b.destroy();
    this._map.clear();
  }
}
