// PrismRT hybrid.wgsl — 即時混合光柵模式：深度陰影貼圖 + 前向 PBR（共用 bsdf/procedural）+ HDR 輸出（共用 blit 色調映射）
// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + 本檔

@group(0) @binding(0) var<uniform> camera: CameraUBO;
@group(0) @binding(1) var<uniform> params: FrameParams;
@group(0) @binding(2) var<storage, read> materials: array<Material>;
@group(0) @binding(3) var<storage, read> lights: array<Light>;
@group(0) @binding(4) var atlasAlbedo: texture_2d<f32>;
@group(0) @binding(5) var atlasNormal: texture_2d<f32>;
@group(0) @binding(6) var atlasOrm: texture_2d<f32>;
@group(0) @binding(7) var noiseTex: texture_3d<f32>;
@group(0) @binding(8) var noiseSampler: sampler;
@group(0) @binding(9) var shadowMap: texture_depth_2d;
@group(0) @binding(10) var shadowSampler: sampler_comparison;
@group(0) @binding(11) var<uniform> shadow: ShadowUBO;
@group(0) @binding(12) var<uniform> spotShadow: SpotShadowUBO;
@group(0) @binding(13) var spotShadowMap: texture_depth_2d_array;
@group(0) @binding(14) var<uniform> spotLayer: SpotLayerUBO;
// M12：真 IBL 環境貼圖（unfilterable-float，一律 textureLoad / textureSampleLevel）
@group(0) @binding(15) var envSpec: texture_2d<f32>;
@group(0) @binding(16) var envIrr: texture_2d<f32>;
@group(0) @binding(17) var envSampler: sampler;
// M16：HDRI 環境圖（equirect，rgba16float；skyRadiance 於 hdriEnabled 時取樣）
@group(0) @binding(18) var envHdrTex: texture_2d<f32>;
@group(0) @binding(19) var envHdrSampler: sampler;

// M12：導數必須在 uniform control flow 取得——fsMain 開頭寫入，atlasSampleAuto 僅讀取
var<private> gAtlasDdx: vec2f = vec2f(0.0);
var<private> gAtlasDdy: vec2f = vec2f(0.0);

/** M12：僅 fragment 可用——由 uv 螢幕導數推導 lod 後呼叫 atlasSample（避免 vertex/compute 使用 dpdx） */
fn atlasSampleAuto(tex: texture_2d<f32>, rect: vec4f, uvIn: vec2f, tile: bool) -> vec4f {
  let dims = vec2f(textureDimensions(tex, 0));
  let sz = max((rect.zw - rect.xy) * dims, vec2f(1.0));
  let duv = max(length(gAtlasDdx), length(gAtlasDdy)) * max(sz.x, sz.y);
  let lod = clamp(i32(floor(log2(max(duv, 1e-6)))), 0, ATLAS_MAX_LEVEL);
  return atlasSample(tex, rect, uvIn, tile, lod);
}

struct MainVSIn {
  @location(0) pos: vec3f,
  @location(1) nrmCurv: vec4f,
  @location(2) tan: vec4f,
  @location(3) uv: vec2f,
  @location(4) m0: vec4f,
  @location(5) m1: vec4f,
  @location(6) m2: vec4f,
  @location(7) w0: vec4f,
  @location(8) w1: vec4f,
  @location(9) w2: vec4f,
  @location(10) instMeta: vec4u,
};

struct MainVSOut {
  @builtin(position) clip: vec4f,
  @location(0) worldPos: vec3f,
  @location(1) worldNormal: vec3f,
  @location(2) worldTangent: vec4f,
  @location(3) uv: vec2f,
  @location(4) curvature: f32,
  @location(5) @interpolate(flat) matId: u32,
  @location(6) @interpolate(flat) seed: u32,
  @location(7) @interpolate(flat) instFlags: u32,
  @location(8) @interpolate(flat) detSign: f32,
};

struct ShadowVSIn {
  @location(0) pos: vec3f,
  @location(4) m0: vec4f,
  @location(5) m1: vec4f,
  @location(6) m2: vec4f,
  @location(10) instMeta: vec4u,
};

fn worldFromInstance(m0: vec4f, m1: vec4f, m2: vec4f, p: vec3f) -> vec3f {
  return vec3f(
    dot(m0.xyz, p) + m0.w,
    dot(m1.xyz, p) + m1.w,
    dot(m2.xyz, p) + m2.w
  );
}

// 與 bvh.wgsl windOffset 相同公式（世界空間葉片搖曳；hybrid 於頂點階段免費位移）
fn windSway(seed: u32, time: f32) -> vec3f {
  let strength = params.wind.x;
  if (strength <= 0.0) {
    return vec3f(0.0);
  }
  let speed = max(params.wind.y, 0.01);
  let turb = params.wind.z;
  let phi = f32(pcgHash(seed * 7919u + 13u) >> 8u) * (1.0 / 16777216.0) * TWO_PI;
  let amp = strength * (0.6 + 0.4 * sin(phi * 5.1 + time * turb));
  let a = sin(time * speed + phi) * amp;
  let b = 0.35 * sin(time * speed * 1.7 + phi * 1.3) * amp;
  let c = cos(time * speed * 0.8 + phi * 0.7) * amp;
  return vec3f(a, b, c);
}

@vertex
fn vsShadow(in: ShadowVSIn) -> @builtin(position) vec4f {
  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);
  if ((in.instMeta.z & 1u) != 0u) {
    wp = wp + windSway(in.instMeta.w, camera.lens.z);
  }
  let rel = wp - shadow.origin.xyz;
  let cx = dot(rel, shadow.right.xyz) / max(shadow.halfExtent, 1e-4);
  let cy = dot(rel, shadow.up.xyz) / max(shadow.halfExtent, 1e-4);
  let d = dot(rel, shadow.dir.xyz);
  let cz = (d - shadow.near) / max(shadow.far - shadow.near, 1e-4);
  return vec4f(cx, cy, cz, 1.0);
}

// 依層索引（0..3）取出對應 spot 光源的 view-projection 矩陣
fn spotShadowMatrix(layer: u32) -> mat4x4f {
  var m = spotShadow.m0;
  switch (layer) {
    case 0u: { m = spotShadow.m0; }
    case 1u: { m = spotShadow.m1; }
    case 2u: { m = spotShadow.m2; }
    case 3u: { m = spotShadow.m3; }
    default: { m = spotShadow.m0; }
  }
  return m;
}

@vertex
fn vsSpotShadow(in: ShadowVSIn) -> @builtin(position) vec4f {
  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);
  if ((in.instMeta.z & 1u) != 0u) {
    wp = wp + windSway(in.instMeta.w, camera.lens.z);
  }
  let m = spotShadowMatrix(spotLayer.layer.x);
  return m * vec4f(wp, 1.0);
}

// SSAO 深度預處理：與 vsMain 相同的頂點位移與相機投影
@vertex
fn vsDepth(in: ShadowVSIn) -> @builtin(position) vec4f {
  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);
  if ((in.instMeta.z & 1u) != 0u) {
    wp = wp + windSway(in.instMeta.w, camera.lens.z);
  }
  let rel = wp - camera.camPos.xyz;
  let xv = dot(rel, camera.camRight.xyz);
  let yv = dot(rel, camera.camUp.xyz);
  let zv = dot(rel, camera.camForward.xyz);
  let tanY = camera.tanHalfFovY;
  let aspect = camera.aspect;
  let n = camera.near;
  let f = camera.far;
  let cx = xv / (aspect * tanY);
  let cy = yv / tanY;
  let cz = zv * (f / (f - n)) - (f * n) / (f - n);
  return vec4f(cx, cy, cz, zv);
}

@vertex
fn vsMain(in: MainVSIn) -> MainVSOut {
  var out: MainVSOut;
  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);
  if ((in.instMeta.z & 1u) != 0u) {
    wp = wp + windSway(in.instMeta.w, camera.lens.z);
  }
  // 法線轉換：(M⁻¹)ᵀ n；w0..2 為反矩陣的列，取列的線性組合（見 pathtrace.wgsl 同式）
  var wn = in.nrmCurv.x * in.w0.xyz + in.nrmCurv.y * in.w1.xyz + in.nrmCurv.z * in.w2.xyz;
  wn = safeNormalize(wn, vec3f(0.0, 1.0, 0.0));
  let detL = dot(in.m0.xyz, cross(in.m1.xyz, in.m2.xyz));
  let detSign = select(-1.0, 1.0, detL >= 0.0);
  var wt = vec3f(
    dot(in.m0.xyz, in.tan.xyz),
    dot(in.m1.xyz, in.tan.xyz),
    dot(in.m2.xyz, in.tan.xyz)
  );
  wt = safeNormalize(wt, vec3f(1.0, 0.0, 0.0));

  // 視空間投影（由 CameraUBO 直接推導，WebGPU clip z ∈ [0,1]）
  let rel = wp - camera.camPos.xyz;
  let xv = dot(rel, camera.camRight.xyz);
  let yv = dot(rel, camera.camUp.xyz);
  let zv = dot(rel, camera.camForward.xyz);
  let tanY = camera.tanHalfFovY;
  let aspect = camera.aspect;
  let n = camera.near;
  let f = camera.far;
  let cx = xv / (aspect * tanY);
  let cy = yv / tanY;
  let cz = zv * (f / (f - n)) - (f * n) / (f - n);
  out.clip = vec4f(cx, cy, cz, zv);
  out.worldPos = wp;
  out.worldNormal = wn;
  out.worldTangent = vec4f(wt, select(-1.0, 1.0, in.tan.w >= 0.0) * detSign);
  out.uv = in.uv;
  out.curvature = in.nrmCurv.w;
  out.matId = in.instMeta.x;
  out.seed = in.instMeta.w;
  out.instFlags = in.instMeta.z;
  out.detSign = detSign;
  return out;
}

// 天空背景：全螢幕三角形（由 CameraUBO 反推射線方向，輸出 HDR；天空關閉時為黑）
struct SkyVSOut {
  @builtin(position) clip: vec4f,
  @location(0) ndc: vec2f,
};

@vertex
fn vsSky(@builtin(vertex_index) vi: u32) -> SkyVSOut {
  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = pts[vi];
  var out: SkyVSOut;
  out.clip = vec4f(p, 1.0, 1.0);
  out.ndc = p;
  return out;
}

@fragment
fn fsSky(in: SkyVSOut) -> @location(0) vec4f {
  let tanY = camera.tanHalfFovY;
  let dir = safeNormalize(
    camera.camRight.xyz * (in.ndc.x * camera.aspect * tanY) +
    camera.camUp.xyz * (in.ndc.y * tanY) +
    camera.camForward.xyz,
    camera.camForward.xyz
  );
  var col = vec3f(0.0);
  if (skyEnabled()) {
    if (hdriEnabled()) {
      col = skyRadiance(dir);
    } else {
      col = skyRadiance(dir) + sunDiscRadiance(dir);
    }
  }
  return vec4f(sanitizeColor(col), 1.0);
}

fn shadowCoord(p: vec3f) -> vec3f {
  let rel = p - shadow.origin.xyz;
  let cx = dot(rel, shadow.right.xyz) / max(shadow.halfExtent, 1e-4);
  let cy = dot(rel, shadow.up.xyz) / max(shadow.halfExtent, 1e-4);
  let d = dot(rel, shadow.dir.xyz);
  let cz = (d - shadow.near) / max(shadow.far - shadow.near, 1e-4);
  return vec3f(cx * 0.5 + 0.5, 0.5 - cy * 0.5, cz);
}

// 3x3 PCF + 法線偏移（以世界空間 texel 尺度推導）+ 斜率尺度偏移（1 cm 微距到大型場景皆避免 shadow acne）
fn sampleSunShadow(worldPos: vec3f, geomN: vec3f, wi: vec3f) -> f32 {
  if ((params.flags.x & 32u) == 0u) {
    return 1.0;
  }
  let offN = select(-geomN, geomN, dot(geomN, wi) >= 0.0);
  let depthRange = max(shadow.far - shadow.near, 1e-3);
  let texelWorld = 2.0 * shadow.halfExtent / max(f32(textureDimensions(shadowMap).x), 1.0);
  let normalOffset = texelWorld * 1.5;
  let sc = shadowCoord(worldPos + offN * normalOffset);
  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) {
    return 1.0;
  }
  let noL = clamp(abs(dot(geomN, wi)), 0.0, 1.0);
  let bias = texelWorld * (0.5 + 1.5 * (1.0 - noL)) / depthRange;
  let texel = 1.0 / vec2f(textureDimensions(shadowMap));
  var sum: f32 = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let uv = sc.xy + vec2f(f32(dx), f32(dy)) * texel * 1.15;
      sum = sum + textureSampleCompareLevel(shadowMap, shadowSampler, uv, sc.z - bias);
    }
  }
  return sum / 9.0;
}

// spot 透視陰影貼圖：3x3 PCF + 法線偏移 + 斜率偏移
fn sampleSpotShadow(worldPos: vec3f, geomN: vec3f, wi: vec3f, layer: u32, lightPos: vec3f) -> f32 {
  let offN = select(-geomN, geomN, dot(geomN, wi) >= 0.0);
  let dist = distance(lightPos, worldPos);
  let m = spotShadowMatrix(layer);
  let clip = m * vec4f(worldPos + offN * clamp(dist * 0.0015, 0.002, 0.05), 1.0);
  if (clip.w <= 1e-5) {
    return 1.0;
  }
  let ndc = clip.xyz / clip.w;
  let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  let z = ndc.z;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || z < 0.0 || z > 1.0) {
    return 1.0;
  }
  let noL = clamp(abs(dot(geomN, wi)), 0.0, 1.0);
  let bias = 0.00035 + 0.0012 * (1.0 - noL);
  let texel = 1.0 / max(vec2f(textureDimensions(spotShadowMap).xy), vec2f(1.0));
  var sum: f32 = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {
    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {
      let suv = uv + vec2f(f32(dx), f32(dy)) * texel * 1.2;
      sum = sum + textureSampleCompareLevel(spotShadowMap, shadowSampler, suv, i32(layer), z - bias);
    }
  }
  return sum / 9.0;
}

// ---------------- 環境光近似（M12：真 IBL 預濾波 + split-sum BRDF） ----------------

/** 方向 → 等距柱狀 uv（與 ibl_prefilter.wgsl 的映射一致） */
fn dirToEquirect(dir: vec3f) -> vec2f {
  let d = safeNormalize(dir, vec3f(0.0, 1.0, 0.0));
  return vec2f(atan2(d.z, d.x) / TWO_PI + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);
}

/** M12：由預濾波 mip 鏈取鏡面環境（mip 0 鏡像、最高 mip 近漫射）；unfilterable 貼圖用 textureSampleLevel */
fn sampleEnv(R: vec3f, roughness: f32) -> vec3f {
  let mipCount = max(params.envParams.y, 1.0);
  let uv = dirToEquirect(R);
  let lod = clamp(roughness, 0.0, 1.0) * (mipCount - 1.0);
  let c = textureSampleLevel(envSpec, envSampler, uv, lod);
  return max(vec3f(c.rgb), vec3f(0.0)) * max(params.envParams.z, 0.0);
}

/** M12：由低解析 irradiance 貼圖取漫射環境 */
fn sampleIrradiance(N: vec3f) -> vec3f {
  let c = textureSampleLevel(envIrr, envSampler, dirToEquirect(N), 0.0);
  return max(vec3f(c.rgb), vec3f(0.0)) * max(params.envParams.z, 0.0);
}

fn fresnelSchlickRoughness(cosTheta: f32, f0: vec3f, roughness: f32) -> vec3f {
  let c = clamp(1.0 - cosTheta, 0.0, 1.0);
  let c5 = c * c * c * c * c;
  return f0 + (max(vec3f(1.0 - roughness), f0) - f0) * c5;
}

// Karis mobile envBRDF 近似（不含 f0）：呼叫端計算 f0 * ab.x + vec3f(ab.y)
fn envBRDFApprox(roughness: f32, NoV: f32) -> vec2f {
  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022);
  let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);
  let r = roughness * c0 + c1;
  let a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
  return vec2f(-1.04, 1.04) * a004 + r.zw;
}

// 舊解析天空多點取樣（flags bit6 = 0 的回退路徑）
fn skyPrefilterFallback(dir: vec3f, N: vec3f, roughness: f32) -> vec3f {
  let sharp = skyRadiance(dir);
  let r = clamp(roughness, 0.0, 1.0);
  if (r < 0.02) {
    return sharp;
  }
  let d0 = safeNormalize(mix(dir, N, 0.85 * r), N);
  let d1 = safeNormalize(mix(dir, vec3f(0.0, 1.0, 0.0), 0.35 * r), dir);
  let d2 = safeNormalize(mix(dir, vec3f(0.0, 1.0, 0.0), 0.75 * r), dir);
  let soft = skyRadiance(d0) * 0.5 + skyRadiance(d1) * 0.3 + skyRadiance(d2) * 0.2;
  return mix(sharp, soft, clamp(r * r * 0.9 + r * 0.25, 0.0, 1.0));
}

// 舊半球漫射近似（5 點取樣，含 skyGround 地平線處理）
fn skyDiffuseFallback(N: vec3f) -> vec3f {
  let up = vec3f(0.0, 1.0, 0.0);
  let refUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(N.y) > 0.95);
  let t1 = safeNormalize(cross(refUp, N), vec3f(1.0, 0.0, 0.0));
  let t2 = cross(N, t1);
  let c = skyRadiance(safeNormalize(N + up * 0.35, up));
  let a = skyRadiance(safeNormalize(N * 0.75 + t1 * 0.45 + up * 0.3, up));
  let b = skyRadiance(safeNormalize(N * 0.75 - t1 * 0.45 + up * 0.3, up));
  let d = skyRadiance(safeNormalize(N * 0.75 + t2 * 0.45 + up * 0.3, up));
  let e = skyRadiance(safeNormalize(N * 0.75 - t2 * 0.45 + up * 0.3, up));
  return c * 0.4 + (a + b + d + e) * 0.15;
}

fn iblEnabled() -> bool {
  return (params.flags.x & 64u) != 0u;
}

/** 統一入口：IBL 開時走預濾波環境貼圖，關時回退解析天空 */
fn skyPrefilter(dir: vec3f, N: vec3f, roughness: f32) -> vec3f {
  if (iblEnabled()) {
    return sampleEnv(dir, roughness);
  }
  return skyPrefilterFallback(dir, N, roughness);
}

fn skyDiffuse(N: vec3f) -> vec3f {
  if (iblEnabled()) {
    return sampleIrradiance(N);
  }
  return skyDiffuseFallback(N);
}

fn shadeGlassPath(s: Surface) -> vec4f {
  let V = s.V;
  let NoV = max(abs(dot(s.N, V)), 1e-4);
  let f0s = sqr((s.ior - 1.0) / (s.ior + 1.0));
  let F = fresnelSchlickScalar(NoV, f0s);
  let R = reflect(-V, s.N);
  let ab = envBRDFApprox(s.roughness, NoV);
  let envRough = skyPrefilter(R, s.N, s.roughness);
  var col = envRough * (vec3f(f0s) * ab.x + vec3f(ab.y));
  // 第一平行光的鏡面高光
  if (params.info.z > 0u) {
    let light = lights[0];
    if (light.lightType == 0u && light.params.w > 0.5) {
      let wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));
      let H = safeNormalize(wi + V, s.N);
      let NoH = max(dot(s.N, H), 0.0);
      let NoL = max(dot(s.N, wi), 0.0);
      let alpha = alphaFromRoughness(s.roughness);
      let D = D_GGX(NoH, alpha);
      let Vc = V_SmithGGXCorrelated(NoV, max(NoL, 1e-4), alpha);
      let Fh = fresnelSchlickScalar(max(dot(V, H), 0.0), f0s);
      let sh = sampleSunShadow(s.pos, s.geomN, wi) * step(0.0, dot(s.geomN, wi));
      col = col + vec3f(D * Vc * Fh * NoL) * light.color.rgb * sh;
    }
  }
  // 單介面吸收：tint = exp(-σ·thickness/|cosθt|)，透明通道 bg 貢獻 = through · tint
  var tint = vec3f(1.0);
  if (s.attenuationDistance > 0.0) {
    let thick = select(0.02, s.thickness, s.thickness > 0.0);
    let sigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);
    tint = exp(-sigma * thick / max(NoV, 0.05));
  }
  let op = clamp(s.opacity, 0.0, 1.0);
  let through = (1.0 - F) * s.transmission * op;
  // premultiplied alpha：out = col + bg·(1-alpha)，1-alpha = through·max(tint) 使背景依吸收變暗；
  // 標準 alpha 混合無法對背景逐通道染色，以 tint 加權補償近似玻璃染色（薄片雙面各混合一次）
  col = sanitizeColor(col + s.emissive + tint * (through * 0.16));
  let alpha = clamp(1.0 - through * maxComponent3(tint), 0.0, 1.0);
  return vec4f(min(col, vec3f(60000.0)), alpha);
}

@fragment
fn fsMain(in: MainVSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {
  // M12：在 uniform control flow 取得 uv 導數，供 atlasSampleAuto 推算 mip lod
  gAtlasDdx = dpdx(in.uv);
  gAtlasDdy = dpdy(in.uv);
  var geomN = safeNormalize(in.worldNormal, vec3f(0.0, 1.0, 0.0));
  // 鏡像（負行列式）實例的纏繞反向，需以 detSign 修正翻面判斷
  if (isFront != (in.detSign > 0.0)) {
    geomN = -geomN;
  }
  let V = safeNormalize(camera.camPos.xyz - in.worldPos, vec3f(0.0, 1.0, 0.0));
  let isWater = (in.instFlags & 2u) != 0u;
  let inp = SurfaceInput(
    in.matId,
    in.seed,
    in.worldPos,
    geomN,
    in.worldTangent,
    in.uv,
    in.curvature,
    V,
    isWater,
    true
  );
  let s = buildSurface(inp);

  if (s.transmission >= 0.5) {
    return shadeGlassPath(s);
  }

  var color = s.emissive;

  let nL = min(params.info.z, 64u);
  for (var i = 0u; i < nL; i = i + 1u) {
    let light = lights[i];
    if (light.params.w < 0.5) {
      continue;
    }
    var wi = vec3f(0.0, 1.0, 0.0);
    var E = vec3f(0.0);
    var shadowF: f32 = 1.0;
    if (light.lightType == 0u) {
      wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));
      E = light.color.rgb;
      shadowF = select(1.0, sampleSunShadow(in.worldPos, geomN, wi), i == 0u);
    } else {
      let toL = light.position - in.worldPos;
      let d2 = max(dot(toL, toL), 1e-6);
      let d = sqrt(d2);
      wi = toL / d;
      var atten = 1.0 / d2;
      if (light.range > 0.0) {
        let w = clamp(1.0 - d2 / (light.range * light.range), 0.0, 1.0);
        atten = atten * w * w;
      }
      if (light.lightType == 2u) {
        let dirN = safeNormalize(light.direction, vec3f(0.0, -1.0, 0.0));
        let cosA = dot(-wi, dirN);
        atten = atten * smoothstep(light.params.x, light.params.y, cosA);
        // shadowLayer：-1 = 無陰影；0..3 = 對應陰影貼圖層（floor 使 -1 + 0.5 = -0.5 → -1，避免 i32 截斷成 0）
        let layer = i32(floor(light.color.w + 0.5));
        if (layer >= 0) {
          shadowF = sampleSpotShadow(in.worldPos, geomN, wi, u32(clamp(layer, 0, 3)), light.position);
        }
      }
      E = light.color.rgb * atten;
    }
    if (maxComponent3(E) <= 0.0) {
      continue;
    }
    let cosL = abs(dot(effectiveShadingN(s, wi), wi));
    if (cosL <= 1e-5) {
      continue;
    }
    let f = evalOpaqueBsdf(s, wi);
    color = color + f * (cosL * shadowF) * E;
  }

  // 天空環境光近似（預濾波鏡面 + 半球漫射，split-sum BRDF 近似）
  if (skyEnabled()) {
    let N = s.N;
    // 以太陽陰影貼圖近似天空可見度：室內或被遮蔽處（如屋簷下）降低未遮蔽的環境光
    var skyVis: f32 = 1.0;
    if (params.info.z > 0u) {
      let light0 = lights[0];
      if (light0.lightType == 0u && light0.params.w > 0.5) {
        let wi0 = safeNormalize(-light0.direction, vec3f(0.0, 1.0, 0.0));
        skyVis = mix(0.26, 1.0, sampleSunShadow(in.worldPos, geomN, wi0));
      }
    }
    let R = reflect(-V, N);
    let NoV = max(dot(N, V), 1e-4);
    let f0 = f0Of(s);
    let ab = envBRDFApprox(s.roughness, NoV);
    let specEnv = skyPrefilter(R, N, s.roughness) * (f0 * ab.x + vec3f(ab.y));
    let diffuseEnv = skyDiffuse(N);
    let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);
    let Fenv = fresnelSchlickRoughness(NoV, f0, s.roughness);
    color = color + (diffAlbedo * (vec3f(1.0) - Fenv) * diffuseEnv + specEnv) * s.ao * skyVis;
    if (s.clearcoat > 0.0) {
      let abC = envBRDFApprox(s.clearcoatRoughness, NoV);
      color = color + skyPrefilter(R, N, s.clearcoatRoughness) * (vec3f(0.04) * abC.x + vec3f(abC.y)) * s.clearcoat * s.ao * skyVis;
    }
    if (s.sheen > 0.0) {
      color = color + s.sheenColor * (s.sheen * diffuseEnv * 0.12 * s.ao * skyVis);
    }
  }

  let op = clamp(s.opacity, 0.0, 1.0);
  color = min(sanitizeColor(color), vec3f(60000.0));
  if (op < 0.999) {
    return vec4f(color * op, op);
  }
  return vec4f(color, 1.0);
}
