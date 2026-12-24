// Axima-RT renderer.js — 主控制器：WebGPU Device、Swapchain、場景→GPU 幾何/BVH 上傳、雙模式切換、Pass 鉤子、生命週期

import {
  Vec2, Vec3, Mat4, Quat, AABB, clamp, colorFromHex, degToRad,
} from '../core/math.js';
import {
  VERTEX_STRIDE, BVH_NODE_STRIDE, INSTANCE_STRIDE, MATERIAL_STRIDE, LIGHT_STRIDE, EMISSIVE_TRI_STRIDE,
  CAMERA_UBO_SIZE, FRAME_PARAMS_UBO_SIZE, NOISE_VOLUME_SIZE, MAX_LIGHTS, MAX_EMISSIVE_TRIS, SPOT_SHADOW_COUNT,
  INSTANCE_FLAG, FRAME_FLAG, BufferWriter, GPUBufferRegistry, createGPUBuffer, writeGPUBuffer, alignTo,
} from '../core/gpu_buffer.js';
import { Material, packMaterialBuffer } from '../core/material.js';
import { Object3D, Mesh, InstancedMesh, Light, Camera, Scene, LIGHT_TYPES } from '../core/scene.js';
import { BVH, TLAS, GPU_BVH_MAX_DEPTH } from '../core/bvh.js';
import { generateNoiseVolume } from '../core/procedural_noise.js';
import { BlitPass, PathTracerPass } from './path_tracer.js';
import { HybridPass } from './realtime_hybrid.js';
import { loadShader } from './shader_loader.js';
import { loadHDR, hdrToRGBA16F } from '../importers/hdr_loader.js';

const PASS_STAGES = ['beforePathtrace', 'afterPathtrace', 'beforeDenoise', 'afterDenoise', 'beforeBlit', 'afterBlit', 'beforeShadow', 'beforeHybrid', 'afterHybrid'];

const DEFAULT_SKY = {
  rayleigh: 1.0,
  mie: 0.05,
  mieG: 0.8,
  intensity: 0.6,
  groundColor: 0x8a877e,
  horizonBlend: 0.16,
  sunAngularRadius: 0.53,
  hdri: null, // M16：URL 字串、{ url } 或 parseHDR 結果 { width, height, data }；設定後取代解析天空
};

const SKY_CLOUDS_DEFAULTS = { enabled: true, coverage: 0.45, density: 0.8, scale: 1.6, speed: 0.004 };
const SKY_STARS_DEFAULTS = { enabled: true, intensity: 0.8, density: 0.6, twinkle: 0.35 };
const FLARE_DEFAULTS = { enabled: true, threshold: 1.0, strength: 0.35, arms: 6, length: 0.35, sharpness: 2.5, halo: 0.25, rotation: 0, tint: [1, 1, 1] };
const IBL_DEFAULTS = { enabled: true, quality: 'medium', intensity: 1.0 };
// M12：equirect specular 解析度（寬 = 2×高）、mip 層數、irradiance 尺寸
const IBL_SPEC_SIZES = { low: [64, 32], medium: [128, 64], high: [256, 128] };
const IBL_MIP_LEVELS = 7;
const IBL_IRR_SIZE = [32, 16];
const ATLAS_MAX_MIP_LEVELS = 8; // 與 texture_atlas.js / common.wgsl 一致

const DEFAULT_OPTIONS = {
  mode: 'pathtrace',
  exposure: 1.0,
  tonemap: 'agx',
  maxBounces: 5,
  clampIndirect: 8.0,
  clampRadiance: 24.0,
  rrStartBounce: 3,
  rrFactor: 0.9,
  denoise: { enabled: true, iterations: 4, sigmaNormal: 96, sigmaDepth: 0.03, sigmaAlbedo: 0.12, blendSamples: 0 },
  wind: { enabled: false, strength: 0.03, speed: 1.6, turbulence: 2.0 },
  water: { enabled: true, scale: 6.0, strength: 0.35 },
  sky: { ...DEFAULT_SKY, clouds: false, stars: false },
  resolutionScale: 1.0,
  maxPixelRatio: 2,
  shadowMapSize: 2048,
  spotShadowMapSize: 1024,
  ssao: { enabled: true, radius: 0.5, intensity: 0.85, bias: 0.025, power: 1.5 },
  bloom: { enabled: true, threshold: 1.1, strength: 0.07 },
  flare: false,
  fog: false,
  ibl: false,
  frustumCulling: true,
  msaa: 4,
  autoResize: true,
  emissiveSampling: true,
  temporalReprojection: true, // M18：PT 相機移動時以 history 重投影（false = 舊行為，相機動即重置累積）
  atlasMaxSize: 4096,
  onLost: null,
  onStats: null,
};

function normalizeSkyClouds(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...SKY_CLOUDS_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Axima-RT: sky.clouds must be false, true or an options object');
  const c = { ...SKY_CLOUDS_DEFAULTS, ...value };
  if (typeof c.enabled !== 'boolean') throw new Error('Axima-RT: sky.clouds.enabled must be a boolean');
  if (typeof c.coverage !== 'number' || !Number.isFinite(c.coverage) || c.coverage < 0 || c.coverage > 1) {
    throw new Error('Axima-RT: sky.clouds.coverage must be a finite number in [0,1]');
  }
  if (typeof c.density !== 'number' || !Number.isFinite(c.density) || c.density < 0) {
    throw new Error('Axima-RT: sky.clouds.density must be a finite number >= 0');
  }
  if (typeof c.scale !== 'number' || !Number.isFinite(c.scale) || !(c.scale > 0)) {
    throw new Error('Axima-RT: sky.clouds.scale must be a positive finite number');
  }
  if (typeof c.speed !== 'number' || !Number.isFinite(c.speed)) {
    throw new Error('Axima-RT: sky.clouds.speed must be a finite number');
  }
  return c;
}

function normalizeSkyStars(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...SKY_STARS_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Axima-RT: sky.stars must be false, true or an options object');
  const s = { ...SKY_STARS_DEFAULTS, ...value };
  if (typeof s.enabled !== 'boolean') throw new Error('Axima-RT: sky.stars.enabled must be a boolean');
  if (typeof s.intensity !== 'number' || !Number.isFinite(s.intensity) || s.intensity < 0) {
    throw new Error('Axima-RT: sky.stars.intensity must be a finite number >= 0');
  }
  if (typeof s.density !== 'number' || !Number.isFinite(s.density) || s.density < 0) {
    throw new Error('Axima-RT: sky.stars.density must be a finite number >= 0');
  }
  if (typeof s.twinkle !== 'number' || !Number.isFinite(s.twinkle) || s.twinkle < 0) {
    throw new Error('Axima-RT: sky.stars.twinkle must be a finite number >= 0');
  }
  return s;
}

function normalizeFlare(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...FLARE_DEFAULTS, tint: [...FLARE_DEFAULTS.tint] };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Axima-RT: flare must be false, true or an options object');
  const f = { ...FLARE_DEFAULTS, ...value };
  f.tint = Array.isArray(value.tint) ? [...value.tint] : [...FLARE_DEFAULTS.tint];
  if (typeof f.enabled !== 'boolean') throw new Error('Axima-RT: flare.enabled must be a boolean');
  if (typeof f.threshold !== 'number' || !Number.isFinite(f.threshold) || f.threshold < 0) throw new Error('Axima-RT: flare.threshold must be a finite number >= 0');
  if (typeof f.strength !== 'number' || !Number.isFinite(f.strength) || f.strength < 0) throw new Error('Axima-RT: flare.strength must be a finite number >= 0');
  if (!Number.isInteger(f.arms) || f.arms < 2 || f.arms > 12) throw new Error('Axima-RT: flare.arms must be an integer in [2,12]');
  if (typeof f.length !== 'number' || !Number.isFinite(f.length) || f.length <= 0 || f.length > 0.6) throw new Error('Axima-RT: flare.length must be a finite number in (0,0.6]');
  if (typeof f.sharpness !== 'number' || !Number.isFinite(f.sharpness)) throw new Error('Axima-RT: flare.sharpness must be a finite number');
  if (typeof f.halo !== 'number' || !Number.isFinite(f.halo) || f.halo < 0 || f.halo > 1) throw new Error('Axima-RT: flare.halo must be a finite number in [0,1]');
  if (typeof f.rotation !== 'number' || !Number.isFinite(f.rotation)) throw new Error('Axima-RT: flare.rotation must be a finite number');
  if (!Array.isArray(f.tint) || f.tint.length !== 3 || !f.tint.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
    throw new Error('Axima-RT: flare.tint must be an array of 3 finite non-negative numbers');
  }
  return f;
}

function normalizeIbl(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...IBL_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Axima-RT: ibl must be false, true or an options object');
  const ibl = { ...IBL_DEFAULTS, ...value };
  if (typeof ibl.enabled !== 'boolean') throw new Error('Axima-RT: ibl.enabled must be a boolean');
  if (!Object.prototype.hasOwnProperty.call(IBL_SPEC_SIZES, ibl.quality)) throw new Error('Axima-RT: ibl.quality must be low, medium or high');
  if (typeof ibl.intensity !== 'number' || !Number.isFinite(ibl.intensity) || ibl.intensity < 0) {
    throw new Error('Axima-RT: ibl.intensity must be a finite number >= 0');
  }
  return ibl;
}

function mergeOptions(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('Axima-RT: options must be an object');
  const o = { ...DEFAULT_OPTIONS, ...raw };
  o.denoise = raw.denoise === false ? false : { ...DEFAULT_OPTIONS.denoise, ...(raw.denoise || {}) };
  o.ssao = raw.ssao === false ? false : { ...DEFAULT_OPTIONS.ssao, ...(raw.ssao || {}) };
  o.bloom = raw.bloom === false ? false : { ...DEFAULT_OPTIONS.bloom, ...(raw.bloom || {}) };
  o.flare = normalizeFlare(raw.flare);
  o.ibl = normalizeIbl(raw.ibl);
  const fogRaw = raw.fog === undefined || raw.fog === null || raw.fog === false ? false : (raw.fog === true ? {} : raw.fog);
  if (fogRaw !== false && (typeof fogRaw !== 'object' || Array.isArray(fogRaw))) throw new Error('Axima-RT: fog must be false, true or an options object');
  o.fog = fogRaw === false ? false : { enabled: true, density: 0.02, heightMin: 0, heightMax: 4, anisotropy: 0.4, albedo: [1, 1, 1], ...fogRaw };
  if (o.fog !== false) {
    // M17：異質介質霧（3D noise 調變密度）
    const nz = o.fog.noise;
    if (nz === undefined || nz === null || nz === false) {
      o.fog.noise = false;
    } else {
      const n = nz === true ? {} : nz;
      if (typeof n !== 'object' || Array.isArray(n)) throw new Error('Axima-RT: fog.noise must be false, true or an options object');
      const noise = { amount: 0.6, scale: 0.15, ...n };
      if (typeof noise.amount !== 'number' || !Number.isFinite(noise.amount) || noise.amount < 0 || noise.amount > 1) {
        throw new Error('Axima-RT: fog.noise.amount must be a finite number in [0,1]');
      }
      if (typeof noise.scale !== 'number' || !Number.isFinite(noise.scale) || !(noise.scale > 0)) {
        throw new Error('Axima-RT: fog.noise.scale must be a positive finite number');
      }
      o.fog.noise = noise;
    }
  }
  o.wind = { ...DEFAULT_OPTIONS.wind, ...(raw.wind || {}) };
  o.water = { ...DEFAULT_OPTIONS.water, ...(raw.water || {}) };
  o.sky = raw.sky === false ? false : { ...DEFAULT_SKY, ...(raw.sky || {}) };
  if (o.sky) {
    const rawSky = (raw.sky && typeof raw.sky === 'object') ? raw.sky : {};
    o.sky.clouds = normalizeSkyClouds(rawSky.clouds);
    o.sky.stars = normalizeSkyStars(rawSky.stars);
  }
  if (o.mode !== 'pathtrace' && o.mode !== 'hybrid') throw new Error(`Axima-RT: unknown render mode "${o.mode}"`);
  if (o.tonemap !== 'agx' && o.tonemap !== 'neutral') throw new Error(`Axima-RT: unknown tonemap "${o.tonemap}" (use 'agx' or 'neutral')`);
  if (!(o.exposure > 0) || !Number.isFinite(o.exposure)) throw new Error('Axima-RT: exposure must be a positive finite number');
  if (!Number.isInteger(o.maxBounces) || o.maxBounces < 1 || o.maxBounces > 16) throw new Error('Axima-RT: maxBounces must be an integer in [1,16]');
  if (!(o.resolutionScale > 0) || o.resolutionScale > 1) throw new Error('Axima-RT: resolutionScale must be in (0,1]');
  if (![1, 2, 4].includes(o.msaa)) throw new Error('Axima-RT: msaa must be 1, 2 or 4');
  if (typeof o.frustumCulling !== 'boolean') throw new Error('Axima-RT: frustumCulling must be a boolean');
  if (typeof o.temporalReprojection !== 'boolean') throw new Error('Axima-RT: temporalReprojection must be a boolean');
  if (!Number.isInteger(o.shadowMapSize) || o.shadowMapSize < 64 || o.shadowMapSize > 8192) throw new Error('Axima-RT: shadowMapSize must be an integer in [64,8192]');
  if (!Number.isInteger(o.spotShadowMapSize) || o.spotShadowMapSize < 64 || o.spotShadowMapSize > 4096) throw new Error('Axima-RT: spotShadowMapSize must be an integer in [64,4096]');
  if (o.denoise) {
    if (!Number.isInteger(o.denoise.iterations) || o.denoise.iterations < 0 || o.denoise.iterations > 5) throw new Error('Axima-RT: denoise.iterations must be an integer in [0,5]');
    if (!(o.denoise.sigmaNormal > 0) || !(o.denoise.sigmaDepth > 0) || !(o.denoise.sigmaAlbedo > 0)) throw new Error('Axima-RT: denoise sigmas must be positive');
    if (!Number.isInteger(o.denoise.blendSamples) || o.denoise.blendSamples < 0) throw new Error('Axima-RT: denoise.blendSamples must be a non-negative integer');
  }
  if (o.ssao) {
    if (typeof o.ssao.enabled !== 'boolean') throw new Error('Axima-RT: ssao.enabled must be a boolean');
    if (typeof o.ssao.radius !== 'number' || !Number.isFinite(o.ssao.radius) || !(o.ssao.radius > 0)) throw new Error('Axima-RT: ssao.radius must be a positive finite number');
    if (typeof o.ssao.intensity !== 'number' || !Number.isFinite(o.ssao.intensity) || o.ssao.intensity < 0 || o.ssao.intensity > 1) throw new Error('Axima-RT: ssao.intensity must be a finite number in [0,1]');
    if (typeof o.ssao.bias !== 'number' || !Number.isFinite(o.ssao.bias) || !(o.ssao.bias >= 0)) throw new Error('Axima-RT: ssao.bias must be a finite number >= 0');
    if (typeof o.ssao.power !== 'number' || !Number.isFinite(o.ssao.power) || !(o.ssao.power > 0)) throw new Error('Axima-RT: ssao.power must be a positive finite number');
  }
  if (o.bloom) {
    if (typeof o.bloom.enabled !== 'boolean') throw new Error('Axima-RT: bloom.enabled must be a boolean');
    if (typeof o.bloom.threshold !== 'number' || !Number.isFinite(o.bloom.threshold) || o.bloom.threshold < 0) throw new Error('Axima-RT: bloom.threshold must be a finite number >= 0');
    if (typeof o.bloom.strength !== 'number' || !Number.isFinite(o.bloom.strength) || o.bloom.strength < 0) throw new Error('Axima-RT: bloom.strength must be a finite number >= 0');
  }
  if (o.fog !== false) {
    if (typeof o.fog.enabled !== 'boolean') throw new Error('Axima-RT: fog.enabled must be a boolean');
    if (typeof o.fog.density !== 'number' || !Number.isFinite(o.fog.density) || o.fog.density < 0) throw new Error('Axima-RT: fog.density must be a finite number >= 0');
    if (typeof o.fog.heightMin !== 'number' || !Number.isFinite(o.fog.heightMin)) throw new Error('Axima-RT: fog.heightMin must be a finite number');
    if (typeof o.fog.heightMax !== 'number' || !Number.isFinite(o.fog.heightMax)) throw new Error('Axima-RT: fog.heightMax must be a finite number');
    if (!(o.fog.heightMin < o.fog.heightMax)) throw new Error('Axima-RT: fog.heightMin must be less than fog.heightMax');
    if (typeof o.fog.anisotropy !== 'number' || !Number.isFinite(o.fog.anisotropy) || !(o.fog.anisotropy > -1 && o.fog.anisotropy < 1)) throw new Error('Axima-RT: fog.anisotropy must be a finite number in (-1,1)');
    if (!Array.isArray(o.fog.albedo) || o.fog.albedo.length !== 3 || !o.fog.albedo.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('Axima-RT: fog.albedo must be an array of 3 finite numbers in [0,1]');
  }
  if (!(o.wind.strength >= 0) || !(o.wind.speed > 0)) throw new Error('Axima-RT: invalid wind options');
  if (!(o.water.scale > 0) || !(o.water.strength >= 0)) throw new Error('Axima-RT: invalid water options');
  if (o.sky) {
    if (o.sky.groundColor !== undefined && typeof o.sky.groundColor === 'number') {
      const [r, g, b] = colorFromHex(o.sky.groundColor);
      o.sky = { ...o.sky, groundColor: [r, g, b] };
    }
    if (!Array.isArray(o.sky.groundColor) || o.sky.groundColor.length < 3) throw new Error('Axima-RT: sky.groundColor must be hex or [r,g,b] linear');
    // M16：HDRI 環境圖（URL 字串、{ url } 或 parseHDR 結果）
    const hdri = o.sky.hdri;
    if (hdri === undefined || hdri === null || hdri === false) {
      o.sky.hdri = null;
    } else {
      const validUrl = typeof hdri === 'string' && hdri.length > 0;
      const validParsed = typeof hdri === 'object' && !Array.isArray(hdri) && hdri.data &&
        Number.isInteger(hdri.width) && hdri.width > 0 && Number.isInteger(hdri.height) && hdri.height > 0;
      const validRef = typeof hdri === 'object' && !Array.isArray(hdri) && typeof hdri.url === 'string' && hdri.url.length > 0;
      if (!validUrl && !validParsed && !validRef) {
        throw new Error('Axima-RT: sky.hdri must be a URL string, { url } or parsed HDR { width, height, data }');
      }
      if (typeof o.sky.intensity !== 'number' || !Number.isFinite(o.sky.intensity) || o.sky.intensity < 0) {
        throw new Error('Axima-RT: sky.intensity must be a finite number >= 0');
      }
      // 預設 HDRI 以 1.0 強度顯示（解析天空預設 0.6 係為大氣散射調的）
      if (!raw.sky || raw.sky.intensity === undefined) o.sky.intensity = 1.0;
    }
  }
  return o;
}

function bytesEqualF32(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  const ua = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const ub = new Uint32Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false;
  return true;
}

function f32EqualIgnoring(a, b, skipIndex) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (i === skipIndex) continue;
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class Axima-RT {
  constructor(params = {}) {
    const { canvas, scene, camera = null, ...rawOptions } = params;
    if (!canvas || typeof canvas.getContext !== 'function') throw new Error('Axima-RT: constructor requires { canvas } (an HTMLCanvasElement or OffscreenCanvas)');
    if (!scene || !(scene instanceof Object3D)) throw new Error('Axima-RT: constructor requires { scene } (a Axima-RT Scene)');
    this.canvas = canvas;
    this.scene = scene;
    this.options = mergeOptions(rawOptions);
    if (camera !== null) {
      if (!(camera instanceof Camera)) throw new Error('Axima-RT: camera must be a Axima-RT Camera instance');
      this.camera = camera;
    } else {
      this.camera = new Camera({ fov: 45, near: 0.05, far: 1000 });
      this.camera.position.set(0, 1.2, 3.2);
      this.camera.lookAt(new Vec3(0, 0.8, 0));
    }
    this.mode = this.options.mode;
    this.time = 0;
    this.animateTime = false;
    this.onUpdate = null;
    this.autoResize = this.options.autoResize;
    this.initialized = false;
    this.lost = false;
    this._disposed = false;
    this.lastError = null;
    this.lastValidationError = null;
    this._running = false;
    this._raf = 0;
    this._hooks = new Map(PASS_STAGES.map((s) => [s, new Set()]));
    this.atlases = null;
    this.atlasViews = null;
    this._atlasTextures = [];
    // M12 IBL：hybrid 專用，天空/燈光變化時才重算
    this.iblPass = null;
    this.envSpecView = null;
    this.envIrrView = null;
    this.envDummyView = null;
    this.envSampler = null;
    this._iblTextures = [];
    this._iblDirty = true;
    this._iblSig = null;
    // M16 HDRI 環境圖（equirect，rgba16float）；未設定時 envHdrView 為 1×1 dummy
    this._hdriTextures = [];
    this.envHdrView = null;
    this.envHdrSampler = null;
    this._hdriActive = false;
    // M18 temporal reprojection（PT history：上一幀 view-projection 128B UBO）
    this._historyBuffer = null;
    this._histProj = new Mat4();
    this._histView = new Mat4();
    this._histVP = new Mat4();
    this._histScratch = new Float32Array(32);
    this._prevVP = null;
    this.internalSize = { width: 0, height: 0 };
    this._sizeReady = false;
    this._resetAccum = true;
    this._sampleIndex = 0;
    this._frameCount = 0;
    this._shadowDirty = true;
    this._needsSceneUpload = false;
    this._prevCam = null;
    this._prevParams = null;
    this._hasWindInstances = false;
    this._hasWaterInstances = false;
    this._lightDataU32 = null;
    this._spotShadowLights = [];
    this._lastTime = 0;
    this._culledDraws = 0;
    this._drawnDraws = 0;
    this.drawList = { opaque: [], transparent: [] };
    this.stats = {
      mode: this.mode, frame: 0, samples: 0, width: 0, height: 0, canvasWidth: 0, canvasHeight: 0,
      triangles: 0, instances: 0, materials: 0, lights: 0, emissiveTris: 0, drawCalls: 0, culled: 0,
      blasNodes: 0, tlasNodes: 0, frameTimeMs: 0, fps: 0, spotShadowCount: 0,
    };
    this._cameraScratch = new Float32Array(CAMERA_UBO_SIZE / 4);
    this._paramsScratch = new ArrayBuffer(FRAME_PARAMS_UBO_SIZE);
    this._skyGround = this.options.sky ? this.options.sky.groundColor : [0.06, 0.06, 0.055];
  }

  // ---------------- 生命週期 ----------------

  async init() {
    if (this.initialized) return this;
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      throw new Error('Axima-RT: WebGPU is not available (navigator.gpu missing). Use a WebGPU-capable browser such as Chrome/Edge 113+.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('Axima-RT: no WebGPU adapter available');
    const device = await adapter.requestDevice();
    this.adapter = adapter;
    this.device = device;
    device.lost.then((info) => {
      if (this._disposed) return;
      this.lost = true;
      this._running = false;
      if (typeof this.options.onLost === 'function') {
        this.options.onLost(info);
      } else {
        console.error(`Axima-RT: WebGPU device lost (${info.reason}): ${info.message}`);
      }
    });
    const context = this.canvas.getContext('webgpu');
    if (!context) throw new Error('Axima-RT: failed to obtain a WebGPU canvas context');
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode: 'opaque' });
    this._canvasFormat = this.format;

    this.cameraBuffer = device.createBuffer({ label: 'Axima-RT:cameraUBO', size: CAMERA_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.paramsBuffer = device.createBuffer({ label: 'Axima-RT:frameParamsUBO', size: FRAME_PARAMS_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // M18：PT temporal reprojection 用：prevViewProj (mat4x4f) + info vec4f
    this._historyBuffer = device.createBuffer({ label: 'Axima-RT:historyUBO', size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this._createNoiseResources();
    this._createAtlasResources();
    this.gpuBuffers = new GPUBufferRegistry(device, 'Axima-RT');

    this.blitter = new BlitPass(this);
    this.pathTracer = new PathTracerPass(this);
    this.hybrid = new HybridPass(this);
    await this.blitter.init();
    await this.pathTracer.init();
    await this.hybrid.init();
    // M16：HDRI 資源需先於 _createIblResources()（IBL bind group 會讀 envHdrView）
    await this._createHdriResources();
    // M12：IBL 必須先於 _uploadScene()（後者會建立 hybrid bind group 並讀取 env view）
    await this._createIblResources();

    this._uploadScene();

    // 初始尺寸（無 CSS 尺寸時使用 canvas 屬性）
    this._autoResize();
    if (!this._sizeReady) {
      if (!this.canvas.width) this.canvas.width = 640;
      if (!this.canvas.height) this.canvas.height = 360;
      this._applySize();
    }
    this.initialized = true;
    return this;
  }

  async _createModule(label, code) {
    const device = this.device;
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ label: `Axima-RT:${label}`, code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    const errText = errors.map((m) => `  line ${m.lineNum}:${m.linePos}: ${m.message}`).join('\n');
    const scopeErr = await device.popErrorScope();
    if (errors.length > 0) {
      throw new Error(`Axima-RT: WGSL compile error in ${label}:\n${errText}`);
    }
    if (scopeErr) {
      throw new Error(`Axima-RT: shader module "${label}" failed validation: ${scopeErr.message}`);
    }
    return module;
  }

  _createNoiseResources() {
    const device = this.device;
    const size = NOISE_VOLUME_SIZE;
    const data = generateNoiseVolume(size, 1337);
    this.noiseTexture = device.createTexture({
      label: 'Axima-RT:noiseVolume3D',
      size: [size, size, size],
      dimension: '3d',
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.noiseTexture },
      data,
      { bytesPerRow: size * 4, rowsPerImage: size },
      { width: size, height: size, depthOrArrayLayers: size },
    );
    this.noiseView = this.noiseTexture.createView({ dimension: '3d' });
    this.noiseSampler = device.createSampler({
      label: 'Axima-RT:noiseSampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
    });
    this.shadowSampler = device.createSampler({
      label: 'Axima-RT:shadowSampler',
      compare: 'less',
      magFilter: 'linear',
      minFilter: 'linear',
    });
  }

  _destroyAtlasTextures() {
    for (const t of this._atlasTextures) t.destroy();
    this._atlasTextures = [];
  }

  _createAtlasResources() {
    const device = this.device;
    this._destroyAtlasTextures();
    const atlases = this.atlases || {};
    const make = (key, dummy) => {
      const atlas = atlases[key] || null;
      let width = 1, height = 1;
      let data = new Uint8Array(dummy);
      let px = null;
      if (atlas) {
        if (typeof atlas.isBuilt === 'boolean' && !atlas.isBuilt && atlas.tileCount > 0 && typeof atlas.build === 'function') atlas.build();
        px = atlas.pixels;
        if (px) {
          width = px.width; height = px.height;
          data = px.data instanceof Uint8Array ? px.data : new Uint8Array(px.data.buffer, px.data.byteOffset, px.data.byteLength);
        }
      }
      // M12：atlas 附 mip 鏈時逐級上傳；統一開足層數，令 fragment 的 lod 查詢永遠合法
      const srcLevels = (px && Array.isArray(px.mipLevels) && px.mipLevels.length > 0)
        ? px.mipLevels : [data];
      const levels = [];
      for (let level = 0; level < ATLAS_MAX_MIP_LEVELS; level++) {
        const w = Math.max(1, width >> level);
        const h = Math.max(1, height >> level);
        let src = srcLevels[Math.min(level, srcLevels.length - 1)];
        const need = w * h * 4;
        if (src.length < need) {
          const padded = new Uint8Array(need);
          for (let i = 0; i < need; i++) padded[i] = src[i % src.length];
          src = padded;
        }
        levels.push(src);
      }
      // WebGPU 容許的 mip 層數上限 = floor(log2(max(w,h))) + 1；不可硬開 8 層
      const maxValidLevels = Math.floor(Math.log2(Math.max(1, width, height))) + 1;
      const mipLevelCount = Math.min(ATLAS_MAX_MIP_LEVELS, maxValidLevels);
      const texture = device.createTexture({
        label: `Axima-RT:atlas:${key}`, size: [width, height], format: 'rgba8unorm',
        mipLevelCount,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      for (let level = 0; level < mipLevelCount; level++) {
        const w = Math.max(1, width >> level);
        const h = Math.max(1, height >> level);
        const bytesPerRow = alignTo(w * 4, 256);
        const src = levels ? levels[level] : data;
        // writeTexture 的 bytesPerRow 必須 256 對齊；不足時補齊每一列
        let upload = src;
        if (bytesPerRow !== w * 4) {
          upload = new Uint8Array(bytesPerRow * h);
          for (let row = 0; row < h; row++) {
            upload.set(src.subarray(row * w * 4, (row + 1) * w * 4), row * bytesPerRow);
          }
        }
        device.queue.writeTexture(
          { texture, mipLevel: level }, upload,
          { bytesPerRow, rowsPerImage: h },
          { width: w, height: h, depthOrArrayLayers: 1 },
        );
      }
      this._atlasTextures.push(texture);
      return texture.createView({ baseMipLevel: 0, mipLevelCount });
    };
    // 預設 dummy：albedo 白、normal 平面 (0.5,0.5,1)、orm (AO=1, rough=1, metal=0)
    this.atlasViews = {
      albedo: make('albedo', [255, 255, 255, 255]),
      normal: make('normal', [128, 128, 255, 255]),
      orm: make('orm', [255, 255, 0, 255]),
    };
  }

  // ---------------- M16：HDRI 環境圖（equirectangular rgba16float） ----------------

  _destroyHdriResources() {
    for (const t of this._hdriTextures) t.destroy();
    this._hdriTextures = [];
    this.envHdrView = null;
    this._hdriActive = false;
  }

  async _createHdriResources() {
    const device = this.device;
    this._destroyHdriResources();
    // 預設 1×1 dummy（rgba16float：RGBA = 0.0）；HDRI 啟用時才換成真紋理
    const dummy = device.createTexture({
      label: 'Axima-RT:hdriDummy', size: [1, 1], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: dummy }, new Uint16Array([0, 0, 0, 0x3c00]),
      { bytesPerRow: 8 }, { width: 1, height: 1 });
    this._hdriTextures.push(dummy);
    this.envHdrView = dummy.createView();
    this.envHdrSampler = device.createSampler({
      label: 'Axima-RT:hdriSampler',
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'clamp-to-edge',
    });
    const sky = this.options.sky;
    if (!sky || !sky.hdri) return;
    let hdr = sky.hdri;
    if (typeof hdr === 'string') hdr = await loadHDR(hdr);
    else if (typeof hdr.url === 'string' && !hdr.data) hdr = await loadHDR(hdr.url);
    if (!hdr || !Number.isInteger(hdr.width) || !Number.isInteger(hdr.height) || !hdr.data) {
      throw new Error('Axima-RT: sky.hdri must resolve to { width, height, data } (use parseHDR/loadHDR)');
    }
    const rgba16 = hdrToRGBA16F(hdr);
    const tex = device.createTexture({
      label: 'Axima-RT:hdriEnv', size: [hdr.width, hdr.height], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: tex }, rgba16,
      { bytesPerRow: hdr.width * 8, rowsPerImage: hdr.height }, { width: hdr.width, height: hdr.height });
    this._hdriTextures.push(tex);
    this.envHdrView = tex.createView();
    this._hdriActive = true;
  }

  // ---------------- M12：真 IBL 預濾波 ----------------

  _destroyIblResources() {
    for (const t of this._iblTextures) t.destroy();
    this._iblTextures = [];
    if (this.iblPass) {
      for (const b of this.iblPass.levelBuffers) b.destroy();
      this.iblPass = null;
    }
    this.envSpecView = null;
    this.envIrrView = null;
  }

  async _createIblResources() {
    const device = this.device;
    this._destroyIblResources();
    // IBL 關閉：綁定 1×1 dummy；flags bit6 保持 0，hybrid 走舊解析天空路徑
    const dummy = device.createTexture({
      label: 'Axima-RT:iblDummy', size: [1, 1], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: dummy }, new Uint8Array([0, 0, 0, 0]),
      { bytesPerRow: 256 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
    this._iblTextures.push(dummy);
    this.envDummyView = dummy.createView();
    this.envSpecView = this.envDummyView;
    this.envIrrView = this.envDummyView;
    this.envSampler = device.createSampler({
      label: 'Axima-RT:iblSampler',
      magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest',
      addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
    });
    const ibl = this.options.ibl;
    // P0-A2：資源建立不依啟動模式。即使 init() 時是 pathtrace，之後 setMode('hybrid') 仍能即時使用；
    // 實際是否套用 IBL 由 _packParams 的 iblOn（mode === 'hybrid'）把關。
    if (!ibl || !ibl.enabled || !this.options.sky) {
      this._iblDirty = false;
      return;
    }

    const [specW, specH] = IBL_SPEC_SIZES[ibl.quality];
    const envSpecTexture = device.createTexture({
      label: 'Axima-RT:iblEnvSpec', size: [specW, specH], format: 'rgba16float',
      mipLevelCount: IBL_MIP_LEVELS,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const envIrrTexture = device.createTexture({
      label: 'Axima-RT:iblEnvIrr', size: IBL_IRR_SIZE, format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this._iblTextures.push(envSpecTexture, envIrrTexture);
    this.envSpecView = envSpecTexture.createView({ baseMipLevel: 0, mipLevelCount: IBL_MIP_LEVELS });
    this.envIrrView = envIrrTexture.createView();

    const code = await loadShader('ibl');
    const module = await this._createModule('ibl', code);
    const pipeline = device.createComputePipeline({
      label: 'Axima-RT:iblPrefilterPipeline',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    const layout = pipeline.getBindGroupLayout(0);
    const levelBuffers = [];
    const bindGroups = [];
    const dispatchSizes = [];
    for (let level = 0; level <= IBL_MIP_LEVELS; level++) {
      const buf = device.createBuffer({
        label: `Axima-RT:iblDispatch${level}`, size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, new Uint32Array([level, IBL_MIP_LEVELS, 0, 0]));
      levelBuffers.push(buf);
      // storage view 僅單一 mip；最後一層用作 irradiance dispatch（該分支不寫 spec）
      const storageView = envSpecTexture.createView({
        baseMipLevel: Math.min(level, IBL_MIP_LEVELS - 1), mipLevelCount: 1,
      });
      bindGroups.push(device.createBindGroup({
        label: `Axima-RT:iblBindGroup${level}`,
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.paramsBuffer } },
          { binding: 1, resource: { buffer: this.cameraBuffer } },
          { binding: 2, resource: storageView },
          { binding: 3, resource: this.envIrrView },
          { binding: 4, resource: this.noiseView },
          { binding: 5, resource: this.noiseSampler },
          { binding: 6, resource: { buffer: buf } },
          // M16：HDRI 環境圖（未啟用時 envHdrView 為 1×1 dummy，hdriEnabled=false 不會取樣）
          { binding: 12, resource: this.envHdrView || this.envDummyView },
          { binding: 13, resource: this.envHdrSampler },
        ],
      }));
      dispatchSizes.push(level < IBL_MIP_LEVELS
        ? [Math.max(1, specW >> level), Math.max(1, specH >> level)]
        : IBL_IRR_SIZE);
    }
    this.iblPass = { pipeline, levelBuffers, bindGroups, dispatchSizes };
    this._iblDirty = true;
    this._iblSig = null;
  }

  /** 天空/燈光相關 FrameParams 簽章；時間（camera.time）刻意排除，IBL 保持靜態不每幀重算 */
  _iblSignature(paramsF32) {
    const idx = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58];
    let s = '';
    for (const i of idx) s += `${paramsF32[i]},`;
    return s;
  }

  _encodeIBL(encoder) {
    const ibl = this.iblPass;
    if (!ibl) return;
    const pass = encoder.beginComputePass({ label: 'Axima-RT:iblPrefilter' });
    pass.setPipeline(ibl.pipeline);
    for (let level = 0; level < ibl.bindGroups.length; level++) {
      pass.setBindGroup(0, ibl.bindGroups[level]);
      const [w, h] = ibl.dispatchSizes[level];
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8), 1);
    }
    pass.end();
  }

  setAtlases(atlases) {
    if (atlases !== null && typeof atlases !== 'object') throw new Error('Axima-RT: setAtlases expects { albedo, normal, orm } TextureAtlas instances');
    this.atlases = atlases;
    if (!this.initialized) return this;
    this._createAtlasResources();
    this.pathTracer.createBindGroups();
    this.hybrid.createBindGroup();
    this.blitter.clearCache();
    this._sampleIndex = 0;
    this._resetAccum = true;
    for (const key of Object.keys(this.pathTracer.textures)) {
      // 尺寸沒變，只需重建 bind groups；為安全起見重建 denoise 綁定群
    }
    this.pathTracer.dnBindGroups.clear();
    return this;
  }

  // ---------------- 場景上傳 ----------------

  _uploadScene() {
    const scene = this.scene;
    const device = this.device;
    scene.updateMatrixWorld();

    const materials = [];
    const materialIds = new Map();
    const getMatId = (m) => {
      let id = materialIds.get(m);
      if (id === undefined) {
        id = materials.length;
        materials.push(m);
        materialIds.set(m, id);
      }
      return id;
    };
    const emissiveSampling = this.options.emissiveSampling !== false;
    const items = [];
    scene.traverseVisible((o) => {
      if (o instanceof InstancedMesh) {
        if (o.count <= 0) return;
        if (!o.material) throw new Error(`Axima-RT: InstancedMesh "${o.name}" has no material`);
        items.push({ kind: 'instanced', node: o, geometry: o.geometry, material: o.material, matId: getMatId(o.material) });
      } else if (o instanceof Mesh) {
        if (!o.material) throw new Error(`Axima-RT: Mesh "${o.name}" has no material`);
        items.push({ kind: 'mesh', node: o, geometry: o.geometry, material: o.material, matId: getMatId(o.material) });
      }
    });
    if (items.length === 0) throw new Error('Axima-RT: scene has no visible Mesh / InstancedMesh to render');

    // --- 幾何、BLAS、頂點/索引全局緩衝 ---
    const geoCache = new Map();
    const vertexWriter = new BufferWriter(1 << 16);
    const indexWriter = new BufferWriter(1 << 16);
    const blasWriter = new BufferWriter(1 << 16);
    let vertexOffset = 0;
    let triOffset = 0;
    let blasNodeOffset = 0;

    for (const item of items) {
      let info = geoCache.get(item.geometry);
      if (!info) {
        const g = item.geometry;
        if (!g || !g.positions || !g.indices) throw new Error('Axima-RT: geometry requires positions and indices');
        if (typeof g.ensureAttributes === 'function') g.ensureAttributes();
        const vcount = g.positions.length / 3;
        const bounds = typeof g.computeBounds === 'function' ? g.computeBounds() : g.bounds;
        if (!bounds || bounds.isEmpty()) throw new Error(`Axima-RT: geometry "${g.name || ''}" has empty bounds`);
        const bvh = new BVH({ maxLeafSize: 4, bins: 12 });
        bvh.build(g.positions, g.indices);
        // P0-A4：GPU 走訪堆疊固定 64（bvh.wgsl）；樹深超限時靜默丟幾何 → 在此大聲失敗
        if (bvh.maxDepth > GPU_BVH_MAX_DEPTH) {
          throw new Error(`Axima-RT: geometry "${g.name || ''}" BVH depth ${bvh.maxDepth} exceeds GPU traversal stack limit ${GPU_BVH_MAX_DEPTH}; split or simplify the mesh`);
        }
        const triCount = bvh.triOrder.length;
        const nodeCount = bvh.nodeCount;
        info = { vertexOffset, triOffset, triCount, nodeOffset: blasNodeOffset, nodeCount, bounds: bounds.clone(), bvh };
        // 頂點打包（Vertex 64 bytes）
        const P = g.positions, N = g.normals, T = g.tangents, U = g.uvs, C = g.curvature;
        for (let i = 0; i < vcount; i++) {
          const i3 = i * 3, i4 = i * 4, i2 = i * 2;
          vertexWriter.f32(
            P[i3], P[i3 + 1], P[i3 + 2], 1,
            N ? N[i3] : 0, N ? N[i3 + 1] : 1, N ? N[i3 + 2] : 0, C ? C[i] : 0,
            T ? T[i4] : 1, T ? T[i4 + 1] : 0, T ? T[i4 + 2] : 0, T ? T[i4 + 3] : 1,
            U ? U[i2] : 0, U ? U[i2 + 1] : 0, 0, 0,
          );
        }
        // 三角形索引（依 BVH 重排；全域頂點索引）
        for (let k = 0; k < triCount; k++) {
          const orig = bvh.triOrder[k];
          const b = orig * 3;
          indexWriter.u32(g.indices[b] + vertexOffset, g.indices[b + 1] + vertexOffset, g.indices[b + 2] + vertexOffset);
        }
        // BLAS 節點（套用全域偏移）
        const nu = bvh.nodes.u32;
        for (let n = 0; n < nodeCount; n++) {
          const w = n * 8;
          const lf = nu[w + 3];
          const cnt = nu[w + 7];
          const patched = cnt > 0 ? lf + triOffset : lf + blasNodeOffset;
          blasWriter.u32(nu[w], nu[w + 1], nu[w + 2], patched, nu[w + 4], nu[w + 5], nu[w + 6], cnt);
        }
        vertexOffset += vcount;
        triOffset += triCount;
        blasNodeOffset += nodeCount;
        geoCache.set(item.geometry, info);
      }
      item.geoInfo = info;
    }
    const totalTris = triOffset;

    // --- 材質表 ---
    const materialsBuffer = packMaterialBuffer(materials);

    // --- Instances / TLAS / Draw list / 發光體 ---
    const instWriter = new BufferWriter(1 << 16);
    const boxes = [];
    const drawList = { opaque: [], transparent: [] };
    const emissiveTris = []; // 每筆 16 floats
    let totalEmissiveArea = 0;
    const windEnabled = !!(this.options.wind && this.options.wind.enabled);
    const windMargin = windEnabled ? Math.max(0, this.options.wind.strength) * 1.3 + 1e-3 : 0;
    let instanceCount = 0;
    const invTmp = new Mat4();
    const centerTmp = new Vec3();
    const p0 = new Vec3(), p1 = new Vec3(), p2 = new Vec3(), e1 = new Vec3(), e2 = new Vec3(), nrm = new Vec3();
    this._hasWindInstances = false;
    this._hasWaterInstances = false;

    const pushInstance = (M, item, seed, flags) => {
      const e = M.elements;
      const inv = invTmp.copy(M);
      if (Math.abs(inv.determinant()) < 1e-14) throw new Error(`Axima-RT: singular transform matrix on "${item.node.name || item.kind}"`);
      inv.invert();
      const ie = inv.elements;
      instWriter.f32(e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]);
      instWriter.f32(ie[0], ie[4], ie[8], ie[12], ie[1], ie[5], ie[9], ie[13], ie[2], ie[6], ie[10], ie[14]);
      instWriter.u32(item.matId >>> 0, item.geoInfo.nodeOffset >>> 0, flags >>> 0, seed >>> 0);
      instWriter.f32(0, 0, 0, 0);
      const wb = item.geoInfo.bounds.clone().transform(M);
      if ((flags & INSTANCE_FLAG.WIND) !== 0 && windMargin > 0) wb.grow(windMargin);
      boxes.push({ min: [wb.min.x, wb.min.y, wb.min.z], max: [wb.max.x, wb.max.y, wb.max.z] });
      const index = instanceCount++;
      return { index, boundsWorld: wb };
    };

    // 將幾何的發光三角形（世界空間）推入 emissiveTris 並累加面積（供 NEE CDF 與 MIS）
    const pushEmissiveTriangles = (g, worldM, mat) => {
      const P = g.positions, I = g.indices;
      const er = mat.emissive.x * mat.emissiveStrength;
      const eg = mat.emissive.y * mat.emissiveStrength;
      const eb = mat.emissive.z * mat.emissiveStrength;
      const triCount = I.length / 3;
      for (let t = 0; t < triCount; t++) {
        if (emissiveTris.length / 16 >= MAX_EMISSIVE_TRIS) {
          throw new Error(`Axima-RT: emissive triangle count exceeds ${MAX_EMISSIVE_TRIS} (attempted ${emissiveTris.length / 16}). Reduce emissive triangle count or construct Axima-RT with { emissiveSampling: false }`);
        }
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
        p0.set(P[a], P[a + 1], P[a + 2]).applyMat4(worldM);
        p1.set(P[b], P[b + 1], P[b + 2]).applyMat4(worldM);
        p2.set(P[c], P[c + 1], P[c + 2]).applyMat4(worldM);
        e1.subVectors(p1, p0); e2.subVectors(p2, p0); nrm.crossVectors(e1, e2);
        const area = 0.5 * nrm.length();
        if (!(area > 1e-10)) continue;
        totalEmissiveArea += area;
        emissiveTris.push(p0.x, p0.y, p0.z, area, p1.x, p1.y, p1.z, 0, p2.x, p2.y, p2.z, 0, er, eg, eb, 0);
      }
    };

    for (const item of items) {
      const mat = item.material;
      const geo = item.geoInfo;
      const hasEmission = mat.emissiveStrength > 0 && (mat.emissive.x !== 0 || mat.emissive.y !== 0 || mat.emissive.z !== 0 || !!mat.maps.emissive);
      const transparent = mat.transmission >= 0.5 || mat.opacity < 0.999;
      const castShadow = item.node.castShadow !== false && mat.castShadow !== false;
      const isMesh = item.kind === 'mesh';
      // M15：InstancedMesh 的發光材質同樣列入 NEE 取樣（每實例展開三角形、套用實例世界矩陣）
      const emissiveListed = emissiveSampling && hasEmission && !transparent;
      const baseFlags = (item.node.wind ? INSTANCE_FLAG.WIND : 0) | ((item.node.water || mat.waterSurface) ? INSTANCE_FLAG.WATER : 0) | (emissiveListed ? INSTANCE_FLAG.EMISSIVE_LISTED : 0);
      if ((baseFlags & INSTANCE_FLAG.WIND) !== 0) this._hasWindInstances = true;
      if ((baseFlags & INSTANCE_FLAG.WATER) !== 0) this._hasWaterInstances = true;

      if (isMesh) {
        const M = item.node.matrixWorld;
        const seed = ((mat.seed + 1) >>> 0) || 1;
        const inst = pushInstance(M, item, seed, baseFlags);
        const firstInstance = inst.index;
        centerTmp.copy(geo.bounds.getCenter()).applyMat4(M);
        const draw = {
          firstIndex: geo.triOffset * 3, indexCount: geo.triCount * 3, firstInstance, instanceCount: 1,
          centerWorld: centerTmp.clone(), boundsWorld: inst.boundsWorld, castShadow, matId: item.matId,
        };
        (transparent ? drawList.transparent : drawList.opaque).push(draw);

        if (emissiveListed) pushEmissiveTriangles(item.geometry, M, mat);
      } else {
        const node = item.node;
        const instMat = node.instanceMatrix;
        const firstInstance = instanceCount;
        const MW = node.matrixWorld;
        const localM = new Mat4();
        const worldM = new Mat4();
        const boundsWorld = new AABB();
        for (let i = 0; i < node.count; i++) {
          localM.elements.set(instMat.subarray(i * 16, i * 16 + 16));
          worldM.multiplyMatrices(MW, localM);
          const seedOverride = node.instanceSeeds ? node.instanceSeeds[i] : 0;
          const seed = (seedOverride ? (seedOverride >>> 0) : ((mat.seed + i + 1) >>> 0)) || 1;
          const inst = pushInstance(worldM, item, seed, baseFlags);
          boundsWorld.expandByAABB(inst.boundsWorld);
          if (emissiveListed) pushEmissiveTriangles(item.geometry, worldM, mat);
        }
        // 世界 bounding box 中心（透明排序用）：粗略取 node 世界中心
        const wb = geo.bounds.clone().transform(MW);
        const draw = {
          firstIndex: geo.triOffset * 3, indexCount: geo.triCount * 3,
          firstInstance, instanceCount: node.count,
          centerWorld: wb.getCenter(), boundsWorld, castShadow, matId: item.matId,
        };
        (transparent ? drawList.transparent : drawList.opaque).push(draw);
      }
    }

    // 發光體 CDF
    const emissiveCount = emissiveTris.length / 16;
    if (emissiveCount > 0 && totalEmissiveArea > 0) {
      let cum = 0;
      for (let i = 0; i < emissiveCount; i++) {
        const area = emissiveTris[i * 16 + 3];
        cum += area / totalEmissiveArea;
        emissiveTris[i * 16 + 7] = i === emissiveCount - 1 ? 1 : cum;
      }
    }
    const emissiveBuffer = new ArrayBuffer(Math.max(1, emissiveCount) * EMISSIVE_TRI_STRIDE);
    new Float32Array(emissiveBuffer).set(emissiveTris);

    // TLAS
    const tlas = new TLAS({ maxLeafSize: 1 });
    tlas.build(boxes);
    // P0-A4：同 BLAS，TLAS 樹深超限會令 traceClosest 靜默漏掉實例 → 大聲失敗
    if (tlas.maxDepth > GPU_BVH_MAX_DEPTH) {
      throw new Error(`Axima-RT: scene instance BVH depth ${tlas.maxDepth} exceeds GPU traversal stack limit ${GPU_BVH_MAX_DEPTH}; reduce or regroup instances`);
    }
    const tlasWords = new Uint32Array(tlas.nodeCount * 8);
    tlasWords.set(tlas.nodes.u32.subarray(0, tlas.nodeCount * 8));

    // 上傳緩衝
    this.gpuBuffers.create('vertices', { data: vertexWriter.finish(), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('triIndices', { data: indexWriter.finish(), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('blasNodes', { data: blasWriter.finish(), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('tlasNodes', { data: tlasWords.buffer, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('instances', { data: instWriter.finish(), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('materials', { data: materialsBuffer, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.gpuBuffers.create('emissiveTris', { data: emissiveBuffer, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

    // 燈光
    this._collectLights();
    const lightPacked = this._packLightData();
    this.gpuBuffers.create('lights', { data: lightPacked.buffer.slice(0), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this._lightDataU32 = new Uint32Array(lightPacked.buffer.slice(0));
    this._spotShadowLights = lightPacked.spotLights;

    this.drawList = drawList;
    this._emissiveCount = emissiveCount;
    this._emissiveTotalArea = totalEmissiveArea;
    this._totalTris = totalTris;
    this._totalInstances = instanceCount;
    this._materialCount = materials.length;
    this._blasNodeTotal = blasNodeOffset;
    this._tlasNodeTotal = tlas.nodeCount;
    this._materials = materials;
    this.sceneBounds = scene.computeBounds();

    this.pathTracer.createBindGroups();
    this.hybrid.createBindGroup();
    this._shadowDirty = true;
    this._resetAccum = true;
    this._sampleIndex = 0;
  }

  /** 每幀重新收集可見燈光（支援執行期新增/移除/切換 castShadow）；sunLight 為首個可投影方向光 */
  _collectLights() {
    const nodes = [];
    this.scene.traverseVisible((o) => {
      if (o instanceof Light) nodes.push(o);
    });
    if (nodes.length > MAX_LIGHTS) {
      throw new Error(`Axima-RT: scene has ${nodes.length} lights; maximum supported is ${MAX_LIGHTS}`);
    }
    this._lightNodes = nodes;
    const directionals = nodes.filter((l) => l.type === 'directional');
    this.sunLight = directionals.find((l) => l.castShadow !== false) || directionals[0] || null;
  }

  _packLightData() {
    const nodes = this._lightNodes || [];
    const count = nodes.length;
    // sunLight 排在最前（lights[0]），其餘保持原順序
    const ordered = [];
    if (this.sunLight && nodes.includes(this.sunLight)) {
      ordered.push(this.sunLight);
      for (const n of nodes) if (n !== this.sunLight) ordered.push(n);
    } else {
      for (const n of nodes) ordered.push(n);
    }
    const total = Math.max(1, count) * 16;
    const buffer = new ArrayBuffer(total * 4);
    const f32 = new Float32Array(buffer);
    const u32 = new Uint32Array(buffer);
    const spotLights = [];
    let nextLayer = 0;
    for (let i = 0; i < count; i++) {
      const node = ordered[i];
      const o = i * 16;
      const e = node.matrixWorld.elements;
      const type = LIGHT_TYPES[node.type];
      u32[o + 3] = type;
      f32[o + 0] = e[12]; f32[o + 1] = e[13]; f32[o + 2] = e[14];
      let dx = -e[8], dy = -e[9], dz = -e[10];
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      f32[o + 4] = dx; f32[o + 5] = dy; f32[o + 6] = dz;
      f32[o + 7] = node.range || 0;
      f32[o + 8] = node.color.x * node.intensity;
      f32[o + 9] = node.color.y * node.intensity;
      f32[o + 10] = node.color.z * node.intensity;
      // color.w = shadowLayer（hybrid spot 陰影貼圖層索引；-1 = 無陰影）
      let shadowLayer = -1;
      if (type === 2 && node.castShadow !== false && node.intensity > 0) {
        const lum = 0.2126 * node.color.x + 0.7152 * node.color.y + 0.0722 * node.color.z;
        if (lum > 0 && nextLayer < SPOT_SHADOW_COUNT) {
          shadowLayer = nextLayer++;
          spotLights.push({ node, layer: shadowLayer });
        }
      }
      f32[o + 11] = shadowLayer;
      let cosOuter = -1, cosInner = 1;
      if (type === 2) {
        const outer = degToRad(node.angle);
        const inner = degToRad(node.angle * (1 - Math.max(node.penumbra, 0.001)));
        cosOuter = Math.cos(outer);
        cosInner = Math.cos(inner);
      }
      f32[o + 12] = cosOuter;
      f32[o + 13] = cosInner;
      f32[o + 14] = node.sourceRadius || 0;
      f32[o + 15] = 1;
    }
    // M21：Light CDF（按功率歸一化之前綴和）寫入 params.z（o+14），取代未用的 sourceRadius 欄位，
    // 供 PT O(log n) 二分選燈（支援至多 MAX_LIGHTS=256 盞）
    {
      let totalPower = 0;
      const pows = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const o = i * 16;
        const r = Math.max(f32[o + 8], 0), g = Math.max(f32[o + 9], 0), b = Math.max(f32[o + 10], 0);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const pw = f32[o + 15] > 0.5 ? Math.max(lum, 0) : 0;
        pows[i] = pw;
        totalPower += pw;
      }
      let cdf = 0;
      for (let i = 0; i < count; i++) {
        cdf += pows[i];
        f32[i * 16 + 14] = totalPower > 0 ? cdf / totalPower : 0;
      }
    }
    return { buffer, count, spotLights };
  }

  // ---------------- 尺寸管理 ----------------

  _autoResize() {
    if (!this.autoResize) return;
    const canvas = this.canvas;
    const cssW = canvas.clientWidth || 0;
    const cssH = canvas.clientHeight || 0;
    if (cssW <= 0 || cssH <= 0) return;
    let desiredW, desiredH;
    if (cssW === canvas.width && cssH === canvas.height) {
      // 屬性驅動（無 CSS 約束）或 1:1：不放大，避免回授迴圈
      desiredW = cssW;
      desiredH = cssH;
    } else {
      const dpr = Math.min((typeof devicePixelRatio !== 'undefined' ? devicePixelRatio : 1) || 1, this.options.maxPixelRatio);
      desiredW = Math.max(1, Math.round(cssW * dpr));
      desiredH = Math.max(1, Math.round(cssH * dpr));
    }
    if (canvas.width !== desiredW || canvas.height !== desiredH) {
      canvas.width = desiredW;
      canvas.height = desiredH;
      this._applySize();
    } else if (!this._sizeReady) {
      this._applySize();
    }
  }

  _applySize() {
    const canvas = this.canvas;
    const scale = this.options.resolutionScale;
    const W = Math.max(1, Math.round(Math.max(1, canvas.width) * scale));
    const H = Math.max(1, Math.round(Math.max(1, canvas.height) * scale));
    this.internalSize = { width: W, height: H };
    if (this.pathTracer) this.pathTracer.createSizeDependentResources(W, H);
    if (this.hybrid) this.hybrid.createSizeDependentResources(W, H);
    if (this.blitter) this.blitter.clearCache();
    this._sizeReady = true;
    this._prevCam = null;
    this._resetAccum = true;
    this._sampleIndex = 0;
    this._shadowDirty = true;
  }

  resize(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('Axima-RT: resize(width, height) requires positive integers');
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.initialized) this._applySize();
    return this;
  }

  // ---------------- 狀態切換 ----------------

  setMode(mode) {
    if (mode !== 'pathtrace' && mode !== 'hybrid') throw new Error(`Axima-RT: unknown render mode "${mode}"`);
    if (this.mode === mode) return this;
    this.mode = mode;
    this._resetAccum = true;
    this._sampleIndex = 0;
    this._shadowDirty = true;
    // P0-A2：切回 hybrid 時重算 IBL（_createIblResources 已與啟動模式解耦，iblPass 在 init 就建好）
    if (mode === 'hybrid') this._iblDirty = true;
    this._prevVP = null; // M18：模式切換後 history 失效
    this.stats.mode = mode;
    return this;
  }

  setScene(scene) {
    if (!(scene instanceof Object3D)) throw new Error('Axima-RT: setScene expects a Scene / Object3D');
    this.scene = scene;
    if (this.initialized) {
      this._uploadScene();
    }
    return this;
  }

  setCamera(camera) {
    if (!(camera instanceof Camera)) throw new Error('Axima-RT: setCamera expects a Camera instance');
    this.camera = camera;
    this._prevCam = null;
    this._resetAccum = true;
    return this;
  }

  markDirty() {
    this._needsSceneUpload = true;
    this._resetAccum = true;
    this._shadowDirty = true;
    return this;
  }

  resetAccumulation() {
    this._resetAccum = true;
    this._sampleIndex = 0;
    this._prevVP = null; // M18：清空 history，下一幀不再重投影
    return this;
  }

  _effectiveExposure() { return this.options.exposure; }
  _tonemapMode() { return this.options.tonemap === 'neutral' ? 1 : 0; }

  // ---------------- Pass 鉤子 ----------------

  addPassHook(stage, fn) {
    if (!this._hooks.has(stage)) throw new Error(`Axima-RT: unknown pass hook stage "${stage}" (valid: ${PASS_STAGES.join(', ')})`);
    if (typeof fn !== 'function') throw new Error('Axima-RT: addPassHook expects a function');
    this._hooks.get(stage).add(fn);
    return this;
  }

  removePassHook(stage, fn) {
    if (!this._hooks.has(stage)) throw new Error(`Axima-RT: unknown pass hook stage "${stage}"`);
    this._hooks.get(stage).delete(fn);
    return this;
  }

  _runHooks(stage, ctx) {
    const set = this._hooks.get(stage);
    if (!set) return;
    for (const fn of set) fn(ctx);
  }

  // ---------------- Uniform 打包 ----------------

  _packCamera() {
    const cam = this.camera;
    if (!cam.parent) cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements;
    const f32 = this._cameraScratch;
    const W = this.internalSize.width, H = this.internalSize.height;
    const aspect = W / H;
    cam.aspect = aspect;
    const tanY = Math.tan(degToRad(cam.fov) / 2);
    f32[0] = e[12]; f32[1] = e[13]; f32[2] = e[14]; f32[3] = tanY;
    f32[4] = e[0]; f32[5] = e[1]; f32[6] = e[2]; f32[7] = aspect;
    f32[8] = e[4]; f32[9] = e[5]; f32[10] = e[6]; f32[11] = cam.near;
    f32[12] = -e[8]; f32[13] = -e[9]; f32[14] = -e[10]; f32[15] = cam.far;
    const aperture = cam.aperture > 0 ? cam.aperture : 0;
    const focus = aperture > 0 ? (cam.focusDistance > 0 ? cam.focusDistance : Math.max(1e-3, Math.hypot(e[12], e[13], e[14]))) : 0;
    f32[16] = aperture; f32[17] = focus; f32[18] = this.time; f32[19] = 0;
    f32[20] = W; f32[21] = H; f32[22] = 1 / W; f32[23] = 1 / H;
    f32[24] = 0; f32[25] = 0; f32[26] = 0; f32[27] = 0;
    f32[28] = 0; f32[29] = 0; f32[30] = 0; f32[31] = 0;
    return f32;
  }

  _packParams(sampleIdx, lightCount, emissiveCount, selectionProb, sunDir, sunAngularDeg, W, H) {
    const f32 = new Float32Array(this._paramsScratch);
    const u32 = new Uint32Array(this._paramsScratch);
    const o = this.options;
    const skyOn = !!o.sky;
    const windOn = !!(o.wind && o.wind.enabled && o.wind.strength > 0);
    const waterOn = !!(o.water && o.water.enabled && o.water.strength > 0);
    const fogCfg = o.fog;
    const fogOn = !!fogCfg && fogCfg.enabled && fogCfg.density > 0;
    const emissiveNEE = emissiveCount > 0 && o.emissiveSampling !== false;
    let flags = 0;
    if (windOn) flags |= FRAME_FLAG.WIND;
    if (skyOn) flags |= FRAME_FLAG.SKY;
    if (skyOn && this._hdriActive) flags |= FRAME_FLAG.HDRI;
    if (this.options.temporalReprojection !== false) flags |= FRAME_FLAG.TEMPORAL;
    if (emissiveNEE) flags |= FRAME_FLAG.EMISSIVE_NEE;
    if (waterOn) flags |= FRAME_FLAG.WATER;
    if (fogOn) flags |= FRAME_FLAG.FOG;
    const sunShadowOn = this.mode === 'hybrid' && !!this.sunLight && this.sunLight.castShadow !== false;
    if (sunShadowOn) flags |= FRAME_FLAG.SUN_SHADOW;
    // M12：IBL 僅 hybrid 有效；PT 即使設了 ibl 選項也不啟用
    const iblOn = this.mode === 'hybrid' && !!o.ibl && o.ibl.enabled && !!this.iblPass;
    if (iblOn) flags |= FRAME_FLAG.IBL;
    u32[0] = sampleIdx >>> 0;
    u32[1] = o.maxBounces >>> 0;
    u32[2] = lightCount >>> 0;
    u32[3] = emissiveCount >>> 0;
    u32[4] = flags >>> 0;
    u32[5] = 0;
    u32[6] = o.rrStartBounce >>> 0;
    u32[7] = 0;
    f32[8] = o.clampIndirect;
    f32[9] = o.clampRadiance;
    f32[10] = o.rrFactor;
    f32[11] = 0;
    f32[12] = sunDir.x; f32[13] = sunDir.y; f32[14] = sunDir.z; f32[15] = sunAngularDeg;
    const sky = skyOn ? o.sky : DEFAULT_SKY;
    f32[16] = sky.rayleigh; f32[17] = sky.mie; f32[18] = sky.mieG; f32[19] = skyOn ? sky.intensity : 0;
    const g = skyOn ? sky.groundColor : [0, 0, 0];
    f32[20] = g[0]; f32[21] = g[1]; f32[22] = g[2]; f32[23] = skyOn ? sky.horizonBlend : 0.08;
    f32[24] = windOn ? o.wind.strength : 0; f32[25] = o.wind.speed; f32[26] = o.wind.turbulence; f32[27] = 0;
    f32[28] = o.water.scale; f32[29] = waterOn ? o.water.strength : 0; f32[30] = waterOn ? this.time : 0; f32[31] = 0;
    f32[32] = W; f32[33] = H; f32[34] = this.canvas.width; f32[35] = this.canvas.height;
    f32[36] = this._emissiveTotalArea || 0; f32[37] = selectionProb; f32[38] = 0; f32[39] = 0;
    for (let i = 40; i < 64; i++) f32[i] = 0;
    // M12：envParams @224 = (specWidth, mipCount, intensity, pad)
    if (iblOn) {
      f32[56] = IBL_SPEC_SIZES[o.ibl.quality][0];
      f32[57] = IBL_MIP_LEVELS;
      f32[58] = o.ibl.intensity;
    }
    if (fogOn) {
      f32[40] = fogCfg.density; f32[41] = fogCfg.heightMin; f32[42] = fogCfg.heightMax; f32[43] = fogCfg.anisotropy;
      f32[44] = fogCfg.albedo[0]; f32[45] = fogCfg.albedo[1]; f32[46] = fogCfg.albedo[2]; f32[47] = 0;
      // M17：fogNoise @240 = (amount, scale, 0, 0)；amount=0 時維持原本均勻解析霧
      if (fogCfg.noise && fogCfg.noise.amount > 0) {
        f32[60] = fogCfg.noise.amount;
        f32[61] = fogCfg.noise.scale;
      }
    }
    // M11 天空雲層／星空（FrameParams skyClouds@192、skyStars@208；關閉時留 0）
    if (skyOn) {
      const clouds = o.sky.clouds;
      if (clouds && clouds.enabled) {
        f32[48] = clouds.coverage; f32[49] = clouds.density; f32[50] = clouds.scale; f32[51] = clouds.speed;
      }
      const stars = o.sky.stars;
      if (stars && stars.enabled) {
        f32[52] = stars.intensity; f32[53] = stars.density; f32[54] = stars.twinkle; f32[55] = 0;
      }
    }
    return f32;
  }

  // ---------------- 每幀渲染 ----------------

  renderFrame(dt = 1 / 60) {
    if (!this.initialized) throw new Error('Axima-RT: renderer not initialized; call await renderer.init() first');
    if (this.lost) throw new Error('Axima-RT: WebGPU device is lost; cannot render');
    const device = this.device;
    // 每幀重置；hybrid encode 會填入實際剔除／繪製的 draw 數，PT 保持 0
    this._culledDraws = 0;
    this._drawnDraws = 0;
    const tCpu0 = typeof performance !== 'undefined' ? performance.now() : 0;

    if (this._needsSceneUpload) {
      this._needsSceneUpload = false;
      this._uploadScene();
    }
    if (this.autoResize) this._autoResize();
    if (!this._sizeReady) throw new Error('Axima-RT: internal render targets are not initialized');
    const W = this.internalSize.width;
    const H = this.internalSize.height;

    this.scene.updateMatrixWorld();
    if (!this.camera.parent) this.camera.updateMatrixWorld();

    // 燈光變更偵測（支援動態時段切換、執行期新增/移除燈光）
    this._collectLights();
    const lp = this._packLightData();
    this._spotShadowLights = lp.spotLights;
    const lpU32 = new Uint32Array(lp.buffer);
    let lightsChanged = !this._lightDataU32 || lpU32.length !== this._lightDataU32.length;
    if (!lightsChanged) {
      for (let i = 0; i < lpU32.length; i++) {
        if (lpU32[i] !== this._lightDataU32[i]) { lightsChanged = true; break; }
      }
    }
    if (lightsChanged) {
      if (!this._lightDataU32 || lpU32.length !== this._lightDataU32.length) {
        if (this._lightDataU32) {
          throw new Error('Axima-RT: light count changed; call renderer.markDirty() to rebuild scene buffers');
        }
        this._lightDataU32 = lpU32.slice();
      } else {
        this._lightDataU32.set(lpU32);
      }
      device.queue.writeBuffer(this.gpuBuffers.get('lights'), 0, lp.buffer);
      this._resetAccum = true;
      this._shadowDirty = true;
      this._iblDirty = true; // 燈光/太陽方向改變 → IBL 需重算
    }
    const lightCount = lp.count;
    const emissiveCount = this._emissiveCount || 0;
    const selectionProb = emissiveCount > 0 ? (lightCount > 0 ? 0.5 : 1.0) : 0.0;

    let sunDir;
    if (this.sunLight) {
      const d = this.sunLight.getDirection(new Vec3());
      sunDir = new Vec3(-d.x, -d.y, -d.z).normalize();
    } else {
      sunDir = new Vec3(0.4, 0.75, 0.35).normalize();
    }
    // 無有效方向光時不挖空太陽盤面（讓 skyRadiance 自身輝光顯示）
    const hasSun = !!(this.sunLight && this.sunLight.intensity > 0);
    const sunAngularDeg = (this.options.sky && hasSun) ? this.options.sky.sunAngularRadius : 0;

    const camF32 = this._packCamera();
    // 比較時排除 index 18（動畫時間；僅影響 wind）避免時間流動使 PT 每幀重置累積
    const camChanged = !this._prevCam || !f32EqualIgnoring(camF32, this._prevCam, 18);
    const temporalOn = this.options.temporalReprojection !== false;
    const temporalActive = temporalOn && this.mode === 'pathtrace';
    if (camChanged) {
      this._prevCam = camF32.slice();
      // M18：PT 開啟 temporal reprojection 時，相機移動不再清空累積（改由 shader 重投影 + 更新權重）
      if (!temporalActive) this._resetAccum = true;
    }
    device.queue.writeBuffer(this.cameraBuffer, 0, camF32);
    // M18：寫入上一幀 view-projection（history UBO）；hasPrev=info.x、camMoved=info.y
    {
      const aspect = W / H;
      this.camera.getProjectionMatrix(aspect, this._histProj);
      this.camera.getViewMatrix(this._histView);
      this._histVP.multiplyMatrices(this._histProj, this._histView);
      const hs = this._histScratch;
      const hasPrev = !!(this._prevVP && temporalActive);
      if (hasPrev) hs.set(this._prevVP, 0); else hs.fill(0, 0, 16);
      hs[16] = hasPrev ? 1 : 0;                     // hasPrev
      hs[17] = camChanged ? 1 : 0;                  // camMoved
      hs[18] = (hasPrev && !camChanged) ? 1 : 0;    // camStatic（同像素精確累積路徑）
      hs[19] = 0;
      hs.fill(0, 20, 32);
      device.queue.writeBuffer(this._historyBuffer, 0, hs);
    }

    const timeChanged = this._lastTime !== undefined && this._lastTime !== this.time;
    const windActive = !!(this.options.wind && this.options.wind.enabled && this.options.wind.strength > 0) && this._hasWindInstances;
    const waterActive = !!(this.options.water && this.options.water.enabled && this.options.water.strength > 0) && this._hasWaterInstances;
    // 風或水波紋隨時間變動且場景確實含風/水實例時，PT 每幀場景狀態不同 → 重置累積避免鬼影
    if (timeChanged && (windActive || waterActive)) this._resetAccum = true;

    const paramsF32 = this._packParams(0, lightCount, emissiveCount, selectionProb, sunDir, sunAngularDeg, W, H);
    if (this.iblPass) {
      const sig = this._iblSignature(paramsF32);
      if (sig !== this._iblSig) { this._iblSig = sig; this._iblDirty = true; }
    }
    const paramsU32 = new Uint32Array(paramsF32.buffer, paramsF32.byteOffset, 64);
    // FrameParams 變更偵測（忽略 sampleIdx[0]、水時間[30]、viewport[32..35]）→ 執行期改 sky／clamp／maxBounces 等立即重置累積
    if (this.mode === 'pathtrace') {
      if (this._prevParams) {
        const prevU32 = new Uint32Array(this._prevParams.buffer);
        let paramsChanged = false;
        for (let i = 1; i < 64; i++) {
          if (i === 30 || (i >= 32 && i <= 35)) continue;
          if (paramsU32[i] !== prevU32[i]) { paramsChanged = true; break; }
        }
        if (paramsChanged) this._resetAccum = true;
      } else {
        this._prevParams = new Float32Array(64);
      }
      this._prevParams.set(paramsF32);
    }
    const sampleIdx = (this.mode === 'pathtrace') ? (this._resetAccum ? 0 : this._sampleIndex) : 0;
    paramsU32[0] = sampleIdx >>> 0;
    device.queue.writeBuffer(this.paramsBuffer, 0, paramsF32);
    this._resetAccum = false;

    const encoder = device.createCommandEncoder({ label: 'Axima-RT:frame' });
    device.pushErrorScope('validation');
    const frame = { sampleIndex: sampleIdx, time: this.time, mode: this.mode, width: W, height: H, frameIndex: this._frameCount, denoiseMix: 0 };
    // M12：天空/燈光變化時才重算 IBL（不每帧）；PT 模式不使用 IBL
    if (this.mode === 'hybrid' && this.iblPass && this._iblDirty) {
      this._encodeIBL(encoder);
      this._iblDirty = false;
    }
    if (this.mode === 'pathtrace') {
      const dn = this.options.denoise;
      const blendSamples = dn && dn.enabled ? Math.max(0, dn.blendSamples | 0) : 0;
      frame.denoiseMix = (dn && dn.enabled && blendSamples > 0) ? clamp(sampleIdx / blendSamples, 0, 1) : 0;
      this.pathTracer.encode(encoder, frame);
    } else {
      if (timeChanged && windActive) this._shadowDirty = true;
      this.hybrid.encode(encoder, frame);
    }
    device.queue.submit([encoder.finish()]);
    // M18：本幀 VP 成為下一幀的 history
    if (temporalActive) {
      if (!this._prevVP) this._prevVP = new Float32Array(16);
      this._prevVP.set(this._histVP.elements);
    } else {
      this._prevVP = null;
    }
    device.popErrorScope().then((err) => {
      if (err) {
        this.lastValidationError = err.message;
        console.error('Axima-RT: WebGPU validation error:', err.message);
      }
    }).catch(() => {});

    if (this.mode === 'pathtrace') this._sampleIndex = sampleIdx + 1;
    this._lastTime = this.time;
    this._frameCount++;

    const tCpu1 = typeof performance !== 'undefined' ? performance.now() : 0;
    const fps = dt > 0 ? 1 / dt : 0;
    this.stats = {
      mode: this.mode,
      frame: this._frameCount,
      samples: this.mode === 'pathtrace' ? this._sampleIndex : 0,
      width: W, height: H,
      canvasWidth: this.canvas.width, canvasHeight: this.canvas.height,
      triangles: this._totalTris || 0,
      instances: this._totalInstances || 0,
      materials: this._materialCount || 0,
      lights: lightCount,
      emissiveTris: emissiveCount,
      drawCalls: this.mode === 'hybrid'
        ? this._drawnDraws
        : (this.drawList.opaque.length + this.drawList.transparent.length),
      culled: this._culledDraws,
      blasNodes: this._blasNodeTotal || 0,
      tlasNodes: this._tlasNodeTotal || 0,
      frameTimeMs: tCpu1 - tCpu0,
      fps: (this.stats.fps || 0) * 0.9 + fps * 0.1,
      spotShadowCount: (this._spotShadowLights || []).length,
    };
    if (typeof this.options.onStats === 'function') this.options.onStats(this.stats);
    return this.stats;
  }

  // ---------------- 迴圈 ----------------

  start() {
    if (!this.initialized) throw new Error('Axima-RT: call await renderer.init() before start()');
    if (this._running) return this;
    this._running = true;
    this._lastRafNow = null;
    const tick = (now) => {
      if (!this._running) return;
      let dt = this._lastRafNow == null ? 1 / 60 : (now - this._lastRafNow) / 1000;
      this._lastRafNow = now;
      dt = clamp(dt, 0, 0.1);
      if (this.animateTime) this.time += dt;
      try {
        if (typeof this.onUpdate === 'function') this.onUpdate(dt, this.time);
        this.renderFrame(dt);
      } catch (err) {
        this._running = false;
        this.lastError = err;
        console.error('Axima-RT: render loop halted due to error:', err);
        return;
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
    return this;
  }

  stop() {
    this._running = false;
    if (this._raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._raf);
    this._raf = 0;
    return this;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.stop();
    this.initialized = false;
    try {
      if (this.pathTracer) this.pathTracer.destroy();
      if (this.hybrid) this.hybrid.destroy();
      if (this.blitter) this.blitter.destroy();
      if (this.gpuBuffers)       this.gpuBuffers.destroyAll();
      this._destroyAtlasTextures();
      this._destroyIblResources();
      this._destroyHdriResources();
      if (this.noiseTexture) this.noiseTexture.destroy();
      if (this.cameraBuffer) this.cameraBuffer.destroy();
      if (this.paramsBuffer) this.paramsBuffer.destroy();
      if (this._historyBuffer) this._historyBuffer.destroy();
    } finally {
      if (this.device) this.device.destroy();
      this.device = null;
    }
  }
}

// 擴充登錄 API 靜態掛載（與 index.js 具名匯出相同函式）
export function attachRegistries(Axima-RTClass, registries) {
  for (const [name, fn] of Object.entries(registries)) {
    if (typeof fn === 'function') Axima-RTClass[name] = fn;
  }
}
