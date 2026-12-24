// Axima-RT common.wgsl — 共用結構（與 AGENTS.md §4 對應）、PRNG、採樣、Atlas、色調映射、天空、相機射線
// 注意：所有 GPU 結構欄位顺序、型別、對齊必須與 AGENTS.md §4 及 gpu_buffer.js 完全一致。

const PI: f32 = 3.141592653589793;
const INV_PI: f32 = 0.3183098861837907;
const TWO_PI: f32 = 6.283185307179586;
const EPS: f32 = 1e-6;
const SKY_SCALE: f32 = 40.0;
const ATLAS_MAX_LEVEL: i32 = 7;     // M12：atlas mip 上限（與 texture_atlas.js 的 ATLAS_MAX_MIP_LEVELS 一致）

// ---------------- GPU 結構（storage / uniform） ----------------

struct Vertex {            // 64 bytes
  pos: vec4f,              // xyz, w=1
  normal: vec4f,           // xyz, w=curvature
  tangent: vec4f,          // xyz, w=handedness
  uv: vec4f,               // u, v, 0, 0
};

struct BVHNode {           // 32 bytes
  bmin: vec3f,             // offset 0
  leftFirst: u32,          // offset 12
  bmax: vec3f,             // offset 16
  count: u32,              // offset 28
};

struct Instance {          // 128 bytes
  l2w0: vec4f,             // offset 0
  l2w1: vec4f,             // offset 16
  l2w2: vec4f,             // offset 32
  w2l0: vec4f,             // offset 48
  w2l1: vec4f,             // offset 64
  w2l2: vec4f,             // offset 80
  instMeta: vec4u,             // offset 96: materialId, blasRootNode, flags, seed
  spare: vec4f,            // offset 112
};

struct Material {          // 320 bytes
  baseColor: vec4f,        // 0   rgb, opacity
  emissive: vec4f,         // 16  rgb, strength
  attenuationColor: vec4f, // 32  rgb, attenuationDistance
  sheenColor: vec4f,       // 48  rgb, sheenRoughness
  subsurfaceColor: vec4f,  // 64  rgb, subsurface
  pbr: vec4f,              // 80  metallic, roughness, ior, normalScale
  coat: vec4f,             // 96  clearcoat, clearcoatRoughness, sheen, transmission
  aniso: vec4f,            // 112 anisotropy, anisotropyRotation, thickness, dispersion
  micro: vec4f,            // 128 microBump, proceduralScale, proceduralDetail, proceduralStrength
  weathering: vec4f,       // 144 cavity, edgeWear, edgeWearWidth, bottomWet
  weather2: vec4f,         // 160 wetHeight, scratches, dirt, translucency
  albedoRect: vec4f,       // 176
  normalRect: vec4f,       // 192
  ormRect: vec4f,          // 208
  emissiveRect: vec4f,     // 224
  uvParams: vec4f,         // 240 uvScale.xy, uvOffset.xy
  translucency: vec4f,     // 256 translucencyColor.rgb, roughnessVariation
  flags: vec4u,            // 272 proceduralId, texFlags, flags, seed
  reserved0: vec4f,        // 288
  reserved1: vec4f,        // 304
};

struct Light {             // 64 bytes
  position: vec3f,         // 0
  lightType: u32,          // 12: 0 directional, 1 point, 2 spot
  direction: vec3f,        // 16 光行進方向
  range: f32,              // 28 0=無限
  color: vec4f,            // 32 rgb 已乘強度
  params: vec4f,           // 48 cosOuter, cosInner, sourceRadius, enabled
};

struct EmissiveTri {       // 64 bytes
  p0: vec4f,               // xyz, area
  p1: vec4f,               // xyz, cdf
  p2: vec4f,               // xyz, pad
  emission: vec4f,         // rgb, pad
};

struct CameraUBO {         // 128 bytes
  camPos: vec3f,           // 0
  tanHalfFovY: f32,        // 12
  camRight: vec3f,         // 16
  aspect: f32,             // 28
  camUp: vec3f,            // 32
  near: f32,               // 44
  camForward: vec3f,       // 48
  far: f32,                // 60
  lens: vec4f,             // 64 apertureRadius, focusDistance, time, pad
  resolution: vec4f,       // 80 internalW, internalH, 1/W, 1/H
  reserved0: vec4f,        // 96
  reserved1: vec4f,        // 112
};

struct FrameParams {       // 256 bytes
  info: vec4u,             // 0   sampleIndex, maxBounces, lightCount, emissiveCount
  flags: vec4u,            // 16  flags, seed, rrStartBounce, pad
  clamp: vec4f,            // 32  clampIndirect, clampRadiance, rrFactor, pad
  skySun: vec4f,           // 48  dirToSun.xyz, sunAngularRadiusDeg
  skyParams: vec4f,        // 64  rayleigh, mie, mieG, intensity
  skyGround: vec4f,        // 80  groundColor.rgb, horizonBlend
  wind: vec4f,             // 96  strength, speed, turbulence, pad
  water: vec4f,            // 112 rippleScale, rippleStrength, time, pad
  viewport: vec4f,         // 128 internalW, internalH, canvasW, canvasH
  emissive: vec4f,         // 144 totalArea, selectionProb, pad, pad
  misc: vec4f,             // 160 fogDensity, fogHeightMin, fogHeightMax, fogAnisotropy
  fogAlbedo: vec4f,        // 176 fogAlbedoColor.rgb, pad
  skyClouds: vec4f,        // 192 coverage, density, scale, speed
  skyStars: vec4f,         // 208 intensity, density, twinkle, pad
  envParams: vec4f,        // 224 M12 IBL：faceSize, mipCount, intensity, pad
  fogNoise: vec4f,         // 240 M17 異質霧：noiseAmount, noiseScale, pad, pad
};

struct ShadowUBO {         // 64 bytes
  right: vec3f,            // 0
  halfExtent: f32,         // 12
  up: vec3f,               // 16
  pad0: f32,               // 28
  dir: vec3f,              // 32 光行進方向
  near: f32,               // 44
  origin: vec3f,           // 48
  far: f32,                // 60
};

struct DenoiseParams {     // 64 bytes
  info: vec4u,             // 0  iteration, iterationCount, stepSize, pad
  res: vec4f,              // 16 width, height, 1/width, 1/height
  sigmas: vec4f,           // 32 sigmaNormal, sigmaDepth, sigmaAlbedo, pad
  mix: vec4f,              // 48 finalMix, pad, pad, pad
};

struct BlitParams {        // 64 bytes
  resolution: vec4f,       // 0  srcW, srcH, dstW, dstH
  output: vec4f,           // 16 exposure, tonemapMode, bloomStrength (0 = off), pad
  reserved0: vec4f,        // 32 flareStrength, flareW, flareH, pad
  reserved1: vec4f,        // 48
};

struct BloomParams {       // 64 bytes
  res: vec4f,              // 0  srcW, srcH, dstW, dstH
  params: vec4f,           // 16 mode (0 extract, 1 H blur, 2 V blur), threshold, spread, pad
  reserved0: vec4f,        // 32
  reserved1: vec4f,        // 48
};

struct FlareParams {       // 64 bytes
  res: vec4f,              // 0  srcW, srcH, dstW, dstH（目標為半解析度）
  params: vec4f,           // 16 threshold, length, sharpness, halo
  dir: vec4f,              // 32 rotation(rad), arms, pad, pad
  color: vec4f,            // 48 tint.rgb, pad
};

struct SpotShadowUBO {     // 256 bytes（4×mat4x4f，依 shadowLayer 0..3 索引；不可用 array<mat4x4f,4>）
  m0: mat4x4f,
  m1: mat4x4f,
  m2: mat4x4f,
  m3: mat4x4f,
};

struct SpotLayerUBO {      // 16 bytes
  layer: vec4u,            // x = 當前 spot 陰影 pass 層索引
};

struct SSAOParams {        // 64 bytes
  res: vec4f,              // 0  width, height, 1/width, 1/height
  params: vec4f,           // 16 radius, bias, power, intensity
  reserved0: vec4f,        // 32
  reserved1: vec4f,        // 48
};

// ---------------- 執行期結構 ----------------

struct Rng {
  state: u32,
};

struct HitInfo {
  t: f32,
  triId: u32,
  instanceId: u32,
  u: f32,
  v: f32,
  hit: bool,
};

struct ProcSample {
  albedoMul: vec3f,
  height: f32,
  roughnessAdd: f32,
  ao: f32,
};

struct LensSample {
  origin: vec3f,
  dir: vec3f,
};

struct Surface {
  pos: vec3f,
  geomN: vec3f,
  guideN: vec3f, // 降噪導引法線（含 normal map，不含 microBump／水面波紋）
  N: vec3f,
  T: vec3f,
  B: vec3f,
  V: vec3f,
  albedo: vec3f,
  metallic: f32,
  roughness: f32,
  ior: f32,
  anisotropy: f32,
  clearcoat: f32,
  clearcoatRoughness: f32,
  sheen: f32,
  sheenRoughness: f32,
  sheenColor: vec3f,
  transmission: f32,
  thickness: f32,
  dispersion: f32,
  attenuationColor: vec3f,
  attenuationDistance: f32,
  subsurface: f32,
  subsurfaceColor: vec3f,
  translucency: f32,
  translucencyColor: vec3f,
  emissive: vec3f,
  ao: f32,
  materialId: u32,
  seed: u32,
  opacity: f32,
  waterSurface: f32,
};

// ---------------- 基本工具 ----------------

fn sqr(x: f32) -> f32 { return x * x; }

fn pow5(x: f32) -> f32 {
  let x2 = x * x;
  return x2 * x2 * x;
}

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn safeNormalize(v: vec3f, fallback: vec3f) -> vec3f {
  let l2 = dot(v, v);
  if (l2 > 1e-20) {
    return v * inverseSqrt(l2);
  }
  return fallback;
}

fn srgbToLinear(c: vec3f) -> vec3f {
  let lo = c / 12.92;
  let hi = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));
  return select(hi, lo, c <= vec3f(0.04045));
}

fn linearToSrgb(cIn: vec3f) -> vec3f {
  let c = clamp(cIn, vec3f(0.0), vec3f(1.0));
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - vec3f(0.055);
  return select(hi, lo, c <= vec3f(0.0031308));
}

fn sanitizeColor(c: vec3f) -> vec3f {
  if (c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0 && c.r <= 1e20 && c.g <= 1e20 && c.b <= 1e20) {
    return c;
  }
  return vec3f(0.0);
}

fn sanitizeScalar(x: f32, fallback: f32) -> f32 {
  if (x >= -1e20 && x <= 1e20) { return x; }
  return fallback;
}

fn maxComponent3(v: vec3f) -> f32 {
  return max(v.x, max(v.y, v.z));
}

// ---------------- PRNG（PCG） ----------------

fn pcgHash(input: u32) -> u32 {
  let state = input * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

fn rngInit(seed: u32) -> Rng {
  var r = Rng(0u);
  r.state = pcgHash(seed ^ 0x9e3779b9u);
  return r;
}

fn rngNextU32(r: ptr<function, Rng>) -> u32 {
  let s = (*r).state;
  (*r).state = s * 747796405u + 2891336453u;
  let word = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (word >> 22u) ^ word;
}

fn rngFloat(r: ptr<function, Rng>) -> f32 {
  return f32(rngNextU32(r) >> 8u) * (1.0 / 16777216.0);
}

// ---------------- 取樣工具 ----------------

// 回傳 mat3x3f 的行向量為 (tangent, bitangent, normal)，乘上區域向量即得世界向量
fn buildONB(n: vec3f) -> mat3x3f {
  let s = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  let t = vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x);
  let bt = vec3f(b, s + n.y * n.y * a, -n.y);
  return mat3x3f(t, bt, n);
}

fn sampleCosineHemisphere(u1: f32, u2: f32) -> vec3f {
  let r = sqrt(clamp(u1, 0.0, 1.0));
  let phi = TWO_PI * u2;
  let x = r * cos(phi);
  let y = r * sin(phi);
  let z = sqrt(max(0.0, 1.0 - u1));
  return vec3f(x, y, z);
}

fn sampleUniformSphere(u1: f32, u2: f32) -> vec3f {
  let z = 1.0 - 2.0 * u1;
  let r = sqrt(max(0.0, 1.0 - z * z));
  let phi = TWO_PI * u2;
  return vec3f(r * cos(phi), r * sin(phi), z);
}

fn sampleUniformCone(u1: f32, u2: f32, cosMax: f32) -> vec3f {
  let cosTheta = mix(1.0, cosMax, u1);
  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  let phi = TWO_PI * u2;
  return vec3f(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);
}

// Shirley 同心圓盤取樣，回傳單位圓內 (x,y)
fn sampleDisk(u1: f32, u2: f32) -> vec2f {
  let a = 2.0 * u1 - 1.0;
  let b = 2.0 * u2 - 1.0;
  if (a == 0.0 && b == 0.0) {
    return vec2f(0.0, 0.0);
  }
  var r: f32;
  var theta: f32;
  if (abs(a) > abs(b)) {
    r = a;
    theta = 0.7853981633974483 * (b / a);
  } else {
    r = b;
    theta = 1.5707963267948966 - 0.7853981633974483 * (a / b);
  }
  return vec2f(r * cos(theta), r * sin(theta));
}

fn powerHeuristic(nf: f32, fg: f32) -> f32 {
  let a = nf * nf;
  let b = fg * fg;
  return a / max(a + b, 1e-20);
}

// ---------------- Atlas 手動採樣（無 sampler、無跨 tile 滲色） ----------------

/** M12：atlas 手動雙線性採樣；lod 指定 mip 層，rect 座標按級右移（textureLoad，不引 sampler） */
fn atlasSample(tex: texture_2d<f32>, rect: vec4f, uvIn: vec2f, tile: bool, lod: i32) -> vec4f {
  let baseDims = vec2f(textureDimensions(tex, 0));
  let maxLod = i32(floor(log2(max(max(baseDims.x, baseDims.y), 1.0))));
  let l = clamp(lod, 0, min(ATLAS_MAX_LEVEL, maxLod));
  let shift = f32(1u << u32(l));
  // rect 為 level-0 正規化座標；換到 mip 級時以 2^lod 右移，尺寸至少 1 texel
  let lo = (rect.xy * baseDims) / shift;
  let hi = (rect.zw * baseDims) / shift;
  let size = max(hi - lo, vec2f(1.0));
  var uvf = uvIn;
  if (tile) {
    uvf = fract(uvf);
  } else {
    uvf = clamp(uvf, vec2f(0.0), vec2f(1.0));
  }
  let x = uvf * size - vec2f(0.5);
  let fl = floor(x);
  let f = x - fl;
  let i0 = vec2i(fl);
  let maxI = max(vec2i(size) - vec2i(1, 1), vec2i(0, 0));
  let base = vec2i(lo);
  let i00 = clamp(i0, vec2i(0, 0), maxI);
  let i10 = clamp(i0 + vec2i(1, 0), vec2i(0, 0), maxI);
  let i01 = clamp(i0 + vec2i(0, 1), vec2i(0, 0), maxI);
  let i11 = clamp(i0 + vec2i(1, 1), vec2i(0, 0), maxI);
  let c00 = textureLoad(tex, base + i00, l);
  let c10 = textureLoad(tex, base + i10, l);
  let c01 = textureLoad(tex, base + i01, l);
  let c11 = textureLoad(tex, base + i11, l);
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

// ---------------- 色調映射 ----------------

fn agxSigmoid(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

fn agxTonemap(colorIn: vec3f) -> vec3f {
  let inset = mat3x3f(
    vec3f(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3f(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
    vec3f(0.0482516061458583, 0.101439036467562, 0.811302368396859)
  );
  let outset = mat3x3f(
    vec3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
    vec3f(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
    vec3f(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405)
  );
  let minEv: f32 = -12.47393;
  let maxEv: f32 = 4.026069;
  var c = max(colorIn, vec3f(0.0));
  c = inset * c;
  c = clamp(log2(max(c, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv));
  c = (c - vec3f(minEv)) / (maxEv - minEv);
  c = agxSigmoid(c);
  c = outset * c;
  c = pow(max(c, vec3f(0.0)), vec3f(2.2));
  return c;
}

fn neutralTonemap(colorIn: vec3f) -> vec3f {
  var color = max(colorIn, vec3f(0.0));
  let startCompression: f32 = 0.8 - 0.04;
  let desaturation: f32 = 0.15;
  let x = min(color.r, min(color.g, color.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  color = color - vec3f(offset);
  let peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) {
    return color;
  }
  let d = 1.0 - startCompression;
  let newPeak = 1.0 - d * d / (peak + d - startCompression);
  color = color * (newPeak / peak);
  let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3f(newPeak), vec3f(g));
}

fn applyTonemap(color: vec3f, mode: u32) -> vec3f {
  if (mode == 1u) {
    return neutralTonemap(color);
  }
  return agxTonemap(color);
}
