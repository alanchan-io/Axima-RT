// Axima-RT Uber PBR 材質、Preset 登錄表、程序化紋理登錄表（與 AGENTS.md §4.4、§8、§9 對應）

import { Vec2, Vec3, colorFromHex, clamp } from './math.js';
import { MATERIAL_STRIDE, MATERIAL_OFFSETS, TEX_FLAG, MATERIAL_FLAG } from './gpu_buffer.js';

// 內建程序化紋理 ID（必須與 procedural.wgsl 一致）
export const PROCEDURAL_IDS = Object.freeze({
  none: 0,
  concrete: 1,
  wood: 2,
  brushedMetal: 3,
  fabric: 4,
  stone: 5,
  asphalt: 6,
  soil: 7,
  moss: 8,
  plaster: 9,
  leaf: 10,
  glassMicro: 11,
  ceramic: 12,
  jade: 13,
  brick: 14,
  roofTile: 15,
});

const customProcedurals = new Map(); // name -> { id, wgsl }
let nextCustomProceduralId = 64;
let proceduralVersion = 1;

export function registerProceduralTexture(name, definition) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Axima-RT: registerProceduralTexture invalid name "${name}" (must be a WGSL-safe identifier)`);
  }
  if (Object.prototype.hasOwnProperty.call(PROCEDURAL_IDS, name)) {
    throw new Error(`Axima-RT: registerProceduralTexture cannot override built-in procedural "${name}"`);
  }
  if (!definition || typeof definition.wgsl !== 'string') {
    throw new Error(`Axima-RT: registerProceduralTexture("${name}") requires { wgsl }`);
  }
  const fnName = `prismProc_${name}`;
  if (!new RegExp(`fn\\s+${fnName}\\s*\\(`).test(definition.wgsl)) {
    throw new Error(`Axima-RT: registerProceduralTexture("${name}") wgsl must define "fn ${fnName}(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample"`);
  }
  const existing = customProcedurals.get(name);
  const id = existing ? existing.id : nextCustomProceduralId++;
  customProcedurals.set(name, { id, wgsl: definition.wgsl, fnName });
  proceduralVersion++;
  return id;
}

export function getProceduralId(name) {
  if (name === undefined || name === null || name === 'none') return 0;
  if (typeof name === 'number') {
    if (Number.isInteger(name) && name >= 0) return name;
    throw new Error(`Axima-RT: invalid procedural id ${name}`);
  }
  if (Object.prototype.hasOwnProperty.call(PROCEDURAL_IDS, name)) return PROCEDURAL_IDS[name];
  const entry = customProcedurals.get(name);
  if (!entry) throw new Error(`Axima-RT: unknown procedural texture "${name}"`);
  return entry.id;
}

export function getCustomProceduralEntries() {
  return [...customProcedurals.values()].map(({ id, wgsl, fnName }) => ({ id, wgsl, fnName }));
}

export function getProceduralVersion() { return proceduralVersion; }

export function listProceduralTextures() {
  return [...Object.keys(PROCEDURAL_IDS), ...customProcedurals.keys()];
}

// ---------- Preset 登錄 ----------

const materialPresets = new Map();

export function registerMaterialPreset(name, definition) {
  if (typeof name !== 'string' || name.length === 0) throw new Error('Axima-RT: registerMaterialPreset requires a non-empty name');
  const isFn = typeof definition === 'function';
  const isObj = definition !== null && typeof definition === 'object' && !Array.isArray(definition);
  if (!isFn && !isObj) throw new Error(`Axima-RT: registerMaterialPreset("${name}") definition must be an object or factory function`);
  materialPresets.set(name, definition);
  return definition;
}

export function getMaterialPreset(name) {
  const def = materialPresets.get(name);
  if (def === undefined) throw new Error(`Axima-RT: unknown material preset "${name}"`);
  return def;
}

export function hasMaterialPreset(name) { return materialPresets.has(name); }

export function listMaterialPresets() { return [...materialPresets.keys()]; }

function resolvePresetParams(name, overrides, seen = new Set()) {
  if (seen.has(name)) throw new Error(`Axima-RT: circular material preset inheritance at "${name}"`);
  seen.add(name);
  const def = getMaterialPreset(name);
  let params;
  if (typeof def === 'function') {
    params = def(overrides || {});
    if (!params || typeof params !== 'object') throw new Error(`Axima-RT: preset factory "${name}" must return an object`);
    params = { ...params };
  } else {
    params = { ...def, ...(overrides || {}) };
  }
  if (params.preset && params.preset !== name) {
    const chain = new Set(seen);
    const base = resolvePresetParams(params.preset, {}, chain);
    const { preset: _drop, ...rest } = params;
    params = { ...base, ...rest };
  }
  seen.delete(name);
  return params;
}

// ---------- Material ----------

const LINEAR_COLOR_KEYS = new Set(['baseColor', 'emissive', 'attenuationColor', 'sheenColor', 'subsurfaceColor', 'translucencyColor']);
const HEX_COLOR_ALIASES = {
  color: 'baseColor',
  emissiveColor: 'emissive',
};

const NUMERIC_DEFAULTS = {
  opacity: 1,
  emissiveStrength: 0,
  attenuationDistance: 0,
  sheenRoughness: 0.5,
  subsurface: 0,
  metallic: 0,
  roughness: 0.5,
  ior: 1.5,
  normalScale: 1,
  clearcoat: 0,
  clearcoatRoughness: 0.03,
  sheen: 0,
  transmission: 0,
  anisotropy: 0,
  anisotropyRotation: 0,
  thickness: 0,
  dispersion: 0,
  microBump: 0,
  proceduralScale: 4,
  proceduralDetail: 1,
  proceduralStrength: 1,
  cavity: 0,
  edgeWear: 0,
  edgeWearWidth: 0.01,
  bottomWet: 0,
  wetHeight: 0,
  scratches: 0,
  dirt: 0,
  translucency: 0,
  roughnessVariation: 0,
};

function toLinearColor(value, label) {
  if (typeof value === 'number') return new Vec3(...colorFromHex(value));
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    if (value.length < 3) throw new Error(`Axima-RT: Material ${label} array needs 3 components`);
    return new Vec3(value[0], value[1], value[2]);
  }
  if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) return new Vec3(value.x, value.y, value.z);
  throw new Error(`Axima-RT: Material invalid color for ${label}`);
}

function normalizeRect(rect, label) {
  if (!rect) return null;
  if (!Array.isArray(rect) && !ArrayBuffer.isView(rect)) throw new Error(`Axima-RT: Material map "${label}" needs { rect: [u0,v0,u1,v1] }`);
  if (rect.length !== 4) throw new Error(`Axima-RT: Material map "${label}" rect must have 4 numbers`);
  for (let i = 0; i < 4; i++) if (!Number.isFinite(rect[i])) throw new Error(`Axima-RT: Material map "${label}" rect contains non-finite value`);
  return [rect[0], rect[1], rect[2], rect[3]];
}

export class Material {
  constructor(params = {}) {
    if (params === null || typeof params !== 'object') throw new Error('Axima-RT: Material params must be an object');
    if (params.preset) {
      const base = resolvePresetParams(params.preset, {});
      const { preset: _p, ...rest } = params;
      params = { ...base, ...rest };
    }
    this.name = params.name ?? 'material';
    // hex 別名：color → baseColor、emissiveColor → emissive（別名為 sRGB hex；顯式主欄位優先）
    this.baseColor = toLinearColor(params.baseColor ?? params.color ?? 0xcccccc, 'baseColor');
    this.emissive = toLinearColor(params.emissive ?? params.emissiveColor ?? 0x000000, 'emissive');
    this.attenuationColor = toLinearColor(params.attenuationColor ?? 0xffffff, 'attenuationColor');
    this.sheenColor = toLinearColor(params.sheenColor ?? 0xffffff, 'sheenColor');
    this.subsurfaceColor = toLinearColor(params.subsurfaceColor ?? 0xffffff, 'subsurfaceColor');
    this.translucencyColor = toLinearColor(params.translucencyColor ?? 0xffffff, 'translucencyColor');

    for (const [k, v] of Object.entries(NUMERIC_DEFAULTS)) {
      const val = params[k] === undefined ? v : params[k];
      if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error(`Axima-RT: Material "${this.name}" parameter ${k} must be a finite number`);
      this[k] = val;
    }
    if (this.opacity < 0 || this.opacity > 1) throw new Error(`Axima-RT: Material "${this.name}" opacity must be in [0,1]`);
    if (this.roughness < 0 || this.roughness > 1) throw new Error(`Axima-RT: Material "${this.name}" roughness must be in [0,1]`);
    if (this.metallic < 0 || this.metallic > 1) throw new Error(`Axima-RT: Material "${this.name}" metallic must be in [0,1]`);
    if (this.ior < 1 || this.ior > 4) throw new Error(`Axima-RT: Material "${this.name}" ior must be in [1,4]`);
    for (const k of ['clearcoat', 'sheen', 'transmission', 'subsurface', 'translucency', 'anisotropy', 'dispersion']) {
      if (this[k] < 0 || this[k] > 1) throw new Error(`Axima-RT: Material "${this.name}" ${k} must be in [0,1]`);
    }

    this.procedural = params.procedural ?? 'none';
    this.proceduralId = getProceduralId(this.procedural);
    this.doubleSided = !!params.doubleSided;
    this.waterSurface = !!params.waterSurface;
    this.castShadow = params.castShadow ?? true;
    this.seed = params.seed ?? 0;
    if (!Number.isInteger(this.seed) || this.seed < 0) throw new Error(`Axima-RT: Material "${this.name}" seed must be a non-negative integer`);

    const uvScale = params.uvScale ?? [1, 1];
    const uvOffset = params.uvOffset ?? [0, 0];
    const pair = (arr, label) => {
      if (!arr || typeof arr !== 'object' || arr.length < 2 || !Number.isFinite(arr[0]) || !Number.isFinite(arr[1])) {
        throw new Error(`Axima-RT: Material "${this.name}" ${label} must be two finite numbers`);
      }
      return arr;
    };
    pair(uvScale, 'uvScale');
    pair(uvOffset, 'uvOffset');
    this.uvScale = new Vec2(uvScale[0], uvScale[1]);
    this.uvOffset = new Vec2(uvOffset[0], uvOffset[1]);

    const maps = params.maps ?? {};
    this.maps = { albedo: null, normal: null, orm: null, emissive: null };
    for (const key of ['albedo', 'normal', 'orm', 'emissive']) {
      const entry = maps[key];
      if (entry) {
        const rect = normalizeRect(entry.rect, key);
        if (!rect) throw new Error(`Axima-RT: Material "${this.name}" map "${key}" requires rect`);
        const map = { rect, tile: !!entry.tile };
        // M13：KHR_texture_transform 逐貼圖欄位需保留（clone / fromParams 不可遺失）
        if (entry.uvScale !== undefined) map.uvScale = Array.isArray(entry.uvScale) ? entry.uvScale.slice() : entry.uvScale;
        if (entry.uvOffset !== undefined) map.uvOffset = Array.isArray(entry.uvOffset) ? entry.uvOffset.slice() : entry.uvOffset;
        if (entry.uvRotation !== undefined) map.uvRotation = entry.uvRotation;
        if (entry.uvMatrix !== undefined) map.uvMatrix = Array.isArray(entry.uvMatrix) ? entry.uvMatrix.slice() : entry.uvMatrix;
        if (entry.uvTexCoord !== undefined) map.uvTexCoord = entry.uvTexCoord;
        if (entry.hasTextureTransform !== undefined) map.hasTextureTransform = entry.hasTextureTransform;
        this.maps[key] = map;
      }
    }

    // 嚴格檢查未知參數，避免拼字錯誤被靜默忽略
    const allowed = new Set([
      'name', 'color', 'emissiveColor', 'baseColor', 'emissive', 'attenuationColor', 'sheenColor', 'subsurfaceColor', 'translucencyColor',
      'procedural', 'doubleSided', 'waterSurface', 'castShadow', 'seed', 'uvScale', 'uvOffset', 'maps', 'preset',
      ...Object.keys(NUMERIC_DEFAULTS),
    ]);
    for (const key of Object.keys(params)) {
      if (!allowed.has(key)) throw new Error(`Axima-RT: Material "${this.name}" unknown parameter "${key}"`);
    }
  }

  static fromPreset(name, overrides = {}) {
    return new Material(resolvePresetParams(name, overrides));
  }

  clone() {
    return Material.fromParams(this);
  }

  /** 由既有 Material 複製所有參數 */
  static fromParams(m) {
    const maps = {};
    for (const key of ['albedo', 'normal', 'orm', 'emissive']) {
      if (m.maps[key]) {
        const src = m.maps[key];
        const copy = { rect: [...src.rect], tile: src.tile };
        // M13：KHR_texture_transform 逐貼圖欄位需隨 clone 保留
        if (src.uvScale) copy.uvScale = [...src.uvScale];
        if (src.uvOffset) copy.uvOffset = [...src.uvOffset];
        if (src.uvRotation !== undefined) copy.uvRotation = src.uvRotation;
        if (src.uvMatrix) copy.uvMatrix = [...src.uvMatrix];
        if (src.uvTexCoord !== undefined) copy.uvTexCoord = src.uvTexCoord;
        if (src.hasTextureTransform !== undefined) copy.hasTextureTransform = src.hasTextureTransform;
        maps[key] = copy;
      }
    }
    const out = new Material({
      name: m.name,
      baseColor: [m.baseColor.x, m.baseColor.y, m.baseColor.z],
      emissive: [m.emissive.x, m.emissive.y, m.emissive.z],
      emissiveStrength: m.emissiveStrength,
      attenuationColor: [m.attenuationColor.x, m.attenuationColor.y, m.attenuationColor.z],
      attenuationDistance: m.attenuationDistance,
      sheenColor: [m.sheenColor.x, m.sheenColor.y, m.sheenColor.z],
      sheenRoughness: m.sheenRoughness,
      subsurfaceColor: [m.subsurfaceColor.x, m.subsurfaceColor.y, m.subsurfaceColor.z],
      subsurface: m.subsurface,
      translucencyColor: [m.translucencyColor.x, m.translucencyColor.y, m.translucencyColor.z],
      translucency: m.translucency,
      roughnessVariation: m.roughnessVariation,
      opacity: m.opacity,
      metallic: m.metallic, roughness: m.roughness, ior: m.ior, normalScale: m.normalScale,
      clearcoat: m.clearcoat, clearcoatRoughness: m.clearcoatRoughness, sheen: m.sheen, transmission: m.transmission,
      anisotropy: m.anisotropy, anisotropyRotation: m.anisotropyRotation, thickness: m.thickness, dispersion: m.dispersion,
      microBump: m.microBump, proceduralScale: m.proceduralScale, proceduralDetail: m.proceduralDetail, proceduralStrength: m.proceduralStrength,
      cavity: m.cavity, edgeWear: m.edgeWear, edgeWearWidth: m.edgeWearWidth, bottomWet: m.bottomWet, wetHeight: m.wetHeight,
      scratches: m.scratches, dirt: m.dirt,
      procedural: m.procedural, doubleSided: m.doubleSided, waterSurface: m.waterSurface, castShadow: m.castShadow, seed: m.seed,
      uvScale: [m.uvScale.x, m.uvScale.y], uvOffset: [m.uvOffset.x, m.uvOffset.y],
      maps,
    });
    // M13：glTF 載入器在 material 上附加的全域 UV transform（rotation/matrix）需隨 clone 保留
    if (m.uvMatrix) out.uvMatrix = [...m.uvMatrix];
    if (m.uvRotation !== undefined) out.uvRotation = m.uvRotation;
    return out;
  }
}

/** 將單一材質寫入已配置好的 GPU 視圖（byteOffset 必須 16 對齊） */
export function writeMaterialToViews(material, f32, u32, byteOffset, index = 0) {
  const fo = byteOffset / 4;
  const uo = byteOffset / 4;
  const o = MATERIAL_OFFSETS;
  const put4 = (byteOff, a, b, c, d) => {
    const i = fo + byteOff / 4;
    f32[i] = a; f32[i + 1] = b; f32[i + 2] = c; f32[i + 3] = d;
  };
  const b = material.baseColor, em = material.emissive, at = material.attenuationColor;
  const sh = material.sheenColor, ss = material.subsurfaceColor, tl = material.translucencyColor;
  put4(o.baseColor, b.x, b.y, b.z, material.opacity);
  put4(o.emissive, em.x, em.y, em.z, material.emissiveStrength);
  put4(o.attenuationColor, at.x, at.y, at.z, material.attenuationDistance);
  put4(o.sheenColor, sh.x, sh.y, sh.z, material.sheenRoughness);
  put4(o.subsurfaceColor, ss.x, ss.y, ss.z, material.subsurface);
  put4(o.pbr, material.metallic, material.roughness, material.ior, material.normalScale);
  put4(o.coat, material.clearcoat, material.clearcoatRoughness, material.sheen, material.transmission);
  put4(o.aniso, material.anisotropy, material.anisotropyRotation, material.thickness, material.dispersion);
  put4(o.micro, material.microBump, material.proceduralScale, material.proceduralDetail, material.proceduralStrength);
  put4(o.weathering, material.cavity, material.edgeWear, material.edgeWearWidth, material.bottomWet);
  put4(o.weather2, material.wetHeight, material.scratches, material.dirt, material.translucency);
  const rectOrZero = (m) => (m ? m.rect : [0, 0, 0, 0]);
  put4(o.albedoRect, ...rectOrZero(material.maps.albedo));
  put4(o.normalRect, ...rectOrZero(material.maps.normal));
  put4(o.ormRect, ...rectOrZero(material.maps.orm));
  put4(o.emissiveRect, ...rectOrZero(material.maps.emissive));
  put4(o.uvParams, material.uvScale.x, material.uvScale.y, material.uvOffset.x, material.uvOffset.y);
  put4(o.translucency, tl.x, tl.y, tl.z, material.roughnessVariation);

  let texFlags = 0;
  const flagFor = { albedo: TEX_FLAG.ALBEDO, normal: TEX_FLAG.NORMAL, orm: TEX_FLAG.ORM, emissive: TEX_FLAG.EMISSIVE };
  const tileFor = { albedo: TEX_FLAG.ALBEDO_TILE, normal: TEX_FLAG.NORMAL_TILE, orm: TEX_FLAG.ORM_TILE, emissive: TEX_FLAG.EMISSIVE_TILE };
  for (const key of ['albedo', 'normal', 'orm', 'emissive']) {
    const m = material.maps[key];
    if (m) {
      texFlags |= flagFor[key];
      if (m.tile) texFlags |= tileFor[key];
    }
  }
  let matFlags = 0;
  if (material.doubleSided) matFlags |= MATERIAL_FLAG.DOUBLE_SIDED;
  u32[uo + o.flags / 4] = material.proceduralId >>> 0;
  u32[uo + o.flags / 4 + 1] = texFlags >>> 0;
  u32[uo + o.flags / 4 + 2] = matFlags >>> 0;
  u32[uo + o.flags / 4 + 3] = (material.seed || index) >>> 0;
  put4(o.reserved0, 0, 0, 0, 0);
  put4(o.reserved1, 0, 0, 0, 0);
}

/** 打包所有材質為單一 ArrayBuffer（count × MATERIAL_STRIDE） */
export function packMaterialBuffer(materials) {
  const count = Math.max(1, materials.length);
  const buffer = new ArrayBuffer(count * MATERIAL_STRIDE);
  const f32 = new Float32Array(buffer);
  const u32 = new Uint32Array(buffer);
  for (let i = 0; i < materials.length; i++) {
    writeMaterialToViews(materials[i], f32, u32, i * MATERIAL_STRIDE, i);
  }
  return buffer;
}

// ---------- 內建 Presets ----------

const P = (name, params) => registerMaterialPreset(name, params);

P('default', { name: 'default', color: 0xcccccc, roughness: 0.5, metallic: 0 });

P('concrete', {
  name: 'concrete', color: 0x9a9a96, roughness: 0.82, metallic: 0,
  procedural: 'concrete', proceduralScale: 1.6, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0025, cavity: 0.35, edgeWear: 0.18, edgeWearWidth: 0.008, dirt: 0.22, roughnessVariation: 0.08,
});

P('wood', {
  name: 'wood', color: 0x9c7a52, roughness: 0.62, metallic: 0,
  procedural: 'wood', proceduralScale: 3.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0014, clearcoat: 0.08, clearcoatRoughness: 0.35, cavity: 0.12, edgeWear: 0.22, edgeWearWidth: 0.006, dirt: 0.08,
  roughnessVariation: 0.07,
});

P('oak', { preset: 'wood', name: 'oak', color: 0x9b7748 });
P('walnut', { preset: 'wood', name: 'walnut', color: 0x5e4127, roughness: 0.55 });

P('teak', { preset: 'wood', name: 'teak', color: 0xa67a4e, roughness: 0.56 });
P('pine', { preset: 'wood', name: 'pine', color: 0xd2a878, roughness: 0.66 });
P('birch', { preset: 'wood', name: 'birch', color: 0xd8c9a8, roughness: 0.58 });
P('bamboo', { preset: 'wood', name: 'bamboo', color: 0xb9a55a, roughness: 0.48, clearcoat: 0.25, proceduralScale: 8.0 });
P('darkWood', { preset: 'wood', name: 'darkWood', color: 0x2e2118, roughness: 0.58 });
P('lacqueredWood', { preset: 'wood', name: 'lacqueredWood', color: 0x6e1410, roughness: 0.28, clearcoat: 0.85, clearcoatRoughness: 0.08, dirt: 0.05, roughnessVariation: 0.04 });
P('vermilion', { preset: 'wood', name: 'vermilion', color: 0xd23a1e, roughness: 0.32, clearcoat: 0.75, clearcoatRoughness: 0.08, proceduralScale: 2.4, edgeWear: 0.3 });

P('brushedMetal', {
  name: 'brushedMetal', color: 0xcfd2d6, metallic: 1, roughness: 0.32,
  anisotropy: 0.78, procedural: 'brushedMetal', proceduralScale: 6.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.00035, edgeWear: 0.2, edgeWearWidth: 0.004, scratches: 0.25, dirt: 0.06, roughnessVariation: 0.05,
});

P('steel', { preset: 'brushedMetal', name: 'steel', color: 0xb9bcc0, roughness: 0.3 });
P('aluminum', { preset: 'brushedMetal', name: 'aluminum', color: 0xd6d8db, roughness: 0.27, anisotropy: 0.62 });
P('brass', { preset: 'brushedMetal', name: 'brass', color: 0xd4a84a, roughness: 0.28, anisotropy: 0.55 });
P('copper', { preset: 'brushedMetal', name: 'copper', color: 0xd07a56, roughness: 0.3, anisotropy: 0.5 });
P('bronze', { preset: 'brushedMetal', name: 'bronze', color: 0x9a6a3a, roughness: 0.38, anisotropy: 0.55 });
P('gold', { preset: 'brushedMetal', name: 'gold', color: 0xffd27a, roughness: 0.22, anisotropy: 0.6 });
P('silver', { preset: 'brushedMetal', name: 'silver', color: 0xe8e8ea, roughness: 0.16, anisotropy: 0.45 });
P('chrome', {
  preset: 'brushedMetal', name: 'chrome', color: 0xf2f3f5, roughness: 0.06, anisotropy: 0,
  microBump: 0.00008, edgeWear: 0.1, scratches: 0.06, dirt: 0.03, roughnessVariation: 0.02,
});
P('iron', { preset: 'brushedMetal', name: 'iron', color: 0x5a5c60, roughness: 0.62, anisotropy: 0.4, dirt: 0.25, scratches: 0.3 });
P('titanium', { preset: 'brushedMetal', name: 'titanium', color: 0xa9adb2, roughness: 0.34, anisotropy: 0.5 });
P('rust', {
  preset: 'stone', name: 'rust', color: 0x8a4a2a, metallic: 0.25, roughness: 0.88,
  proceduralScale: 5.0, microBump: 0.004, cavity: 0.3, edgeWear: 0.15, dirt: 0.35,
});

P('fabric', {
  name: 'fabric', color: 0x8f8478, roughness: 0.9, metallic: 0,
  sheen: 0.85, sheenRoughness: 0.55, sheenColor: 0xffffff,
  procedural: 'fabric', proceduralScale: 16.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0009, dirt: 0.06, roughnessVariation: 0.05,
});

P('linen', { preset: 'fabric', name: 'linen', color: 0xd8cfbf, sheen: 0.65 });
P('velvet', { preset: 'fabric', name: 'velvet', color: 0x4a2230, sheen: 1.0, sheenRoughness: 0.35, roughness: 0.95 });
P('suede', { preset: 'fabric', name: 'suede', color: 0x8a6a4a, roughness: 0.92, sheen: 0.9, sheenRoughness: 0.7, proceduralScale: 22.0, microBump: 0.001 });
P('silk', {
  preset: 'fabric', name: 'silk', color: 0xd8c8c8, roughness: 0.32, sheen: 1.0, sheenRoughness: 0.25,
  anisotropy: 0.5, proceduralScale: 40.0, microBump: 0.0004, dirt: 0.03, roughnessVariation: 0.04,
});
P('leather', {
  preset: 'fabric', name: 'leather', color: 0x5a3722, roughness: 0.55, sheen: 0.35,
  proceduralScale: 14.0, microBump: 0.0012, cavity: 0.2, dirt: 0.1, roughnessVariation: 0.08,
});
P('cardboard', {
  preset: 'fabric', name: 'cardboard', color: 0xb08a5a, roughness: 0.92, sheen: 0.25,
  proceduralScale: 18.0, microBump: 0.0008, dirt: 0.08,
});

P('stone', {
  name: 'stone', color: 0x8b8a86, roughness: 0.85, metallic: 0,
  procedural: 'stone', proceduralScale: 2.2, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.003, cavity: 0.32, edgeWear: 0.12, edgeWearWidth: 0.01, dirt: 0.22, roughnessVariation: 0.1,
});

P('slate', { preset: 'stone', name: 'slate', color: 0x55595e, roughness: 0.62, proceduralScale: 3.0, cavity: 0.25, dirt: 0.12 });
P('marble', { preset: 'stone', name: 'marble', color: 0xe6e3dd, roughness: 0.22, clearcoat: 0.35, clearcoatRoughness: 0.08, proceduralScale: 1.8, cavity: 0.05, edgeWear: 0.02, dirt: 0.03 });

P('granite', {
  preset: 'stone', name: 'granite', color: 0x8f8f92, roughness: 0.55,
  proceduralScale: 4.5, cavity: 0.15, edgeWear: 0.06, dirt: 0.08, roughnessVariation: 0.06,
});
P('limestone', { preset: 'stone', name: 'limestone', color: 0xcfc7b4, roughness: 0.82, proceduralScale: 1.8 });
P('sandstone', { preset: 'stone', name: 'sandstone', color: 0xc2a473, roughness: 0.86, proceduralScale: 2.6 });
P('brick', {
  preset: 'stone', name: 'brick', color: 0x9a4632, roughness: 0.88,
  procedural: 'brick', proceduralScale: 2.0, microBump: 0.004, cavity: 0.2, edgeWear: 0.15, dirt: 0.15, roughnessVariation: 0.08,
});
P('terracotta', {
  preset: 'stone', name: 'terracotta', color: 0xb85c3a, roughness: 0.85,
  procedural: 'stone', proceduralScale: 4.0, cavity: 0.2, edgeWear: 0.25, edgeWearWidth: 0.008, dirt: 0.18,
});
P('roofTile', {
  preset: 'stone', name: 'roofTile', color: 0x3a3f47, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.12,
  procedural: 'roofTile', proceduralScale: 3.0, microBump: 0.003, cavity: 0.2, dirt: 0.15,
});
P('gravel', { preset: 'stone', name: 'gravel', color: 0x9a958c, roughness: 0.95, proceduralScale: 12.0, microBump: 0.006 });
P('cork', {
  preset: 'stone', name: 'cork', color: 0xb48a5c, roughness: 0.9,
  proceduralScale: 14.0, microBump: 0.003, cavity: 0.25, edgeWear: 0.05, dirt: 0.08,
});

P('asphalt', {
  name: 'asphalt', color: 0x3a3a3c, roughness: 0.88, metallic: 0,
  procedural: 'asphalt', proceduralScale: 6.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0032, cavity: 0.25, dirt: 0.3, roughnessVariation: 0.08,
});

P('soil', {
  name: 'soil', color: 0x5a4634, roughness: 0.95, metallic: 0,
  procedural: 'soil', proceduralScale: 4.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.01, cavity: 0.3, dirt: 0.25, roughnessVariation: 0.08, sheen: 0.1, sheenColor: 0x9a8a70,
});

P('sand', {
  preset: 'soil', name: 'sand', color: 0xd2bd94, roughness: 0.95,
  proceduralScale: 10.0, microBump: 0.004, cavity: 0.12, dirt: 0.08, sheen: 0.15,
});

P('moss', {
  name: 'moss', color: 0x5c7a3a, roughness: 0.95, metallic: 0,
  procedural: 'moss', proceduralScale: 6.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.008, cavity: 0.22, sheen: 0.4, sheenRoughness: 0.7, sheenColor: 0xa8c86a, subsurface: 0.12, subsurfaceColor: 0x86a84e,
  translucency: 0.12, translucencyColor: 0x9fbf5f,
});

P('plaster', {
  name: 'plaster', color: 0xe6e2da, roughness: 0.9, metallic: 0,
  procedural: 'plaster', proceduralScale: 2.5, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0012, cavity: 0.12, dirt: 0.06, roughnessVariation: 0.05,
});

P('stucco', {
  preset: 'plaster', name: 'stucco', color: 0xe4dfd2, roughness: 0.9,
  proceduralScale: 3.2, microBump: 0.002, cavity: 0.16, dirt: 0.08,
});
P('drywall', {
  preset: 'plaster', name: 'drywall', color: 0xe8e8e4, roughness: 0.9,
  proceduralScale: 2.0, microBump: 0.0004, cavity: 0.05, dirt: 0.04, roughnessVariation: 0.03,
});

P('glass', {
  name: 'glass', color: 0xffffff, roughness: 0.015, metallic: 0, ior: 1.5, transmission: 1.0, thickness: 0.006,
  attenuationColor: 0xdff2ee, attenuationDistance: 0.6, dispersion: 0.0,
  procedural: 'glassMicro', proceduralScale: 3.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.00006, scratches: 0.12, dirt: 0.06, doubleSided: true, castShadow: false,
});

P('frostedGlass', {
  preset: 'glass', name: 'frostedGlass', color: 0xffffff, roughness: 0.42, ior: 1.5, transmission: 1.0, thickness: 0.006,
  procedural: 'glassMicro', proceduralScale: 8.0, microBump: 0.0004, scratches: 0.06, dirt: 0.08,
  doubleSided: true, castShadow: false,
});
P('acrylic', {
  preset: 'glass', name: 'acrylic', color: 0xffffff, roughness: 0.06, ior: 1.49, transmission: 0.92, thickness: 0.008,
  procedural: 'glassMicro', proceduralScale: 6.0, microBump: 0.00005, scratches: 0.15, dirt: 0.04,
  doubleSided: true, castShadow: false,
});
P('ice', {
  preset: 'glass', name: 'ice', color: 0xf4fbff, roughness: 0.08, ior: 1.31, transmission: 0.9, thickness: 0.05,
  attenuationColor: 0xa8d8e8, attenuationDistance: 0.4,
  procedural: 'glassMicro', proceduralScale: 10.0, microBump: 0.00035, scratches: 0.2, dirt: 0.08,
  doubleSided: true, castShadow: false,
});
P('mirror', { name: 'mirror', color: 0xf8f8f8, metallic: 1, roughness: 0.01, anisotropy: 0, microBump: 0 });

P('water', {
  name: 'water', color: 0xffffff, roughness: 0.01, metallic: 0, ior: 1.333, transmission: 1.0, thickness: 0,
  attenuationColor: 0x8fd2dc, attenuationDistance: 1.8, dispersion: 0.0,
  doubleSided: true, castShadow: false, waterSurface: true,
});

P('leaf', {
  name: 'leaf', color: 0x5f9a3a, roughness: 0.55, metallic: 0, ior: 1.42,
  translucency: 0.62, translucencyColor: 0xa8d85a, subsurface: 0.25, subsurfaceColor: 0x86c246,
  sheen: 0.18, sheenRoughness: 0.6, sheenColor: 0xcfe89a,
  procedural: 'leaf', proceduralScale: 10.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.0005, doubleSided: true,
});

P('sakura', {
  name: 'sakura', color: 0xf6b8cc, roughness: 0.55, metallic: 0, ior: 1.42,
  sheen: 0.4, sheenRoughness: 0.55, sheenColor: 0xffe0ea,
  translucency: 0.7, translucencyColor: 0xffc8d8, subsurface: 0.35, subsurfaceColor: 0xffb0c4,
  procedural: 'none', doubleSided: true, castShadow: false,
});

P('jade', {
  name: 'jade', color: 0x6fae8a, roughness: 0.26, metallic: 0, ior: 1.66,
  subsurface: 0.85, subsurfaceColor: 0x9ce8bd, translucency: 0.35, translucencyColor: 0x8fe0b0,
  clearcoat: 0.3, clearcoatRoughness: 0.07,
  procedural: 'jade', proceduralScale: 5.0, proceduralDetail: 1.0, proceduralStrength: 1.0, microBump: 0.0003,
});

P('ceramic', {
  name: 'ceramic', color: 0xe8e4dc, roughness: 0.22, metallic: 0, ior: 1.55,
  clearcoat: 0.9, clearcoatRoughness: 0.04, procedural: 'ceramic', proceduralScale: 6.0, proceduralDetail: 1.0, proceduralStrength: 1.0,
  microBump: 0.00035, dirt: 0.04,
});

P('rubber', { name: 'rubber', color: 0x1b1b1d, roughness: 0.92, metallic: 0, sheen: 0.12, sheenColor: 0x333333 });
P('plastic', { name: 'plastic', color: 0xd8d8d8, roughness: 0.42, metallic: 0, clearcoat: 0.15, clearcoatRoughness: 0.2 });
P('glossyPlastic', { name: 'glossyPlastic', color: 0xd0d0d0, roughness: 0.12, metallic: 0, clearcoat: 0.6, clearcoatRoughness: 0.04 });
P('paper', {
  name: 'paper', color: 0xf0ead8, roughness: 0.9, metallic: 0,
  translucency: 0.15, translucencyColor: 0xfff6e4, sheen: 0.1, sheenRoughness: 0.7,
});
P('wax', {
  name: 'wax', color: 0xf0e2c0, roughness: 0.42, metallic: 0,
  subsurface: 0.8, subsurfaceColor: 0xffedc8, translucency: 0.3, translucencyColor: 0xffe4b0,
  clearcoat: 0.1, clearcoatRoughness: 0.2,
});
P('foam', {
  name: 'foam', color: 0xf2f0ec, roughness: 0.96, metallic: 0, ior: 1.05,
  sheen: 0.3, sheenRoughness: 0.8, procedural: 'plaster', proceduralScale: 22.0,
  microBump: 0.004, cavity: 0.1, dirt: 0.04,
});
P('snow', {
  name: 'snow', color: 0xf4f7fb, roughness: 0.78, metallic: 0, ior: 1.31,
  sheen: 0.5, sheenRoughness: 0.6, sheenColor: 0xffffff,
  subsurface: 0.55, subsurfaceColor: 0xe8f2ff, translucency: 0.15, translucencyColor: 0xdfeeff,
  procedural: 'plaster', proceduralScale: 5.0, microBump: 0.002,
});
P('carPaint', { name: 'carPaint', color: 0x8a1420, metallic: 0.65, roughness: 0.34, clearcoat: 1.0, clearcoatRoughness: 0.03, microBump: 0.0002 });
P('emissive', { name: 'emissive', color: 0x000000, emissive: 0xffffff, emissiveStrength: 10, roughness: 0.6, castShadow: false });
