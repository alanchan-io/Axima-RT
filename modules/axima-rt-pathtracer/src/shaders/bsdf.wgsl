// Axima-RT bsdf.wgsl — Surface 建構（Atlas + 程序化 + 舊化 + 法線貼圖 + 微凹凸）與 Uber BSDF
// 依賴全域：materials / atlasAlbedo / atlasNormal / atlasOrm / noiseTex / noiseSampler / camera / params（由 entry 宣告）

// ---------------- 物理天空（Rayleigh + Mie 解析近似） ----------------

fn skyEnabled() -> bool {
  return (params.flags.x & 2u) != 0u;
}

// ---------------- M16 HDRI 環境圖（equirectangular，rgba16float；旗標 bit7） ----------------

fn hdriEnabled() -> bool {
  return (params.flags.x & 128u) != 0u;
}

fn hdriEquirectUV(dirIn: vec3f) -> vec2f {
  let d = safeNormalize(dirIn, vec3f(0.0, 1.0, 0.0));
  let phi = atan2(d.z, d.x);
  let theta = acos(clamp(d.y, -1.0, 1.0));
  return vec2f(phi / TWO_PI + 0.5, theta / PI);
}

fn envHdrRadiance(dir: vec3f) -> vec3f {
  let uv = hdriEquirectUV(dir);
  let c = textureSampleLevel(envHdrTex, envHdrSampler, uv, 0.0).rgb;
  return max(c, vec3f(0.0)) * max(params.skyParams.w, 0.0);
}

// ---------------- M11 天空雲層與星空 ----------------

fn skyHash33(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q = q + vec3f(dot(q, q.yxz + vec3f(33.33)));
  return fract((q.xxy + q.yxx) * q.zyx);
}

// 星空：以方向球面格點產生星點位置與亮度；僅太陽低於地平線時可見
fn skyStarsRadiance(dir: vec3f, sunDir: vec3f) -> vec3f {
  let intensity = max(params.skyStars.x, 0.0);
  let density = max(params.skyStars.y, 0.0);
  let twinkleAmt = clamp(params.skyStars.z, 0.0, 1.0);
  let nightF = 1.0 - smoothstep(-0.15, 0.05, sunDir.y);
  let horizonF = smoothstep(0.0, 0.12, dir.y);
  let fade = nightF * horizonF;
  if (fade <= 0.0 || intensity <= 0.0) {
    return vec3f(0.0);
  }
  let scale = max(density, 1e-3) * 160.0;
  let p = dir * scale;
  let cell = floor(p);
  let f = p - cell;
  let h = skyHash33(cell);
  let present = smoothstep(0.56, 0.76, h.y);
  let starPos = vec3f(0.15) + 0.7 * h.yzx;
  let dist = length(f - starPos);
  let radius = 0.09 + 0.11 * h.z;
  let core = 1.0 - smoothstep(0.0, radius, dist);
  let twinkle = 1.0 + twinkleAmt * sin(camera.lens.z * (1.2 + 2.4 * h.x) + h.y * TWO_PI);
  let mag = 0.3 + 0.7 * h.z * h.z;
  let brightness = present * core * mag * twinkle;
  let tint = mix(vec3f(0.70, 0.82, 1.0), vec3f(1.0, 0.92, 0.80), h.x);
  let stars = tint * max(intensity * brightness * fade, 0.0);
  if (!(stars.r >= 0.0 && stars.g >= 0.0 && stars.b >= 0.0 && stars.r <= 1e20 && stars.g <= 1e20 && stars.b <= 1e20)) {
    return vec3f(0.0);
  }
  return stars;
}

// 4-octave FBM（取 3D 噪聲體積 R 通道低頻 FBM），回傳 [0,1]
fn skyCloudFbm(uv: vec2f, zOff: f32) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var p = vec3f(uv, zOff);
  for (var i = 0; i < 4; i++) {
    sum = sum + amp * textureSampleLevel(noiseTex, noiseSampler, p, 0.0).r;
    p = p * 2.03 + vec3f(13.7, 7.1, 5.3);
    amp = amp * 0.5;
  }
  return clamp(sum * (1.0 / 0.9375), 0.0, 1.0);
}

// 回傳 (cloudRGB, alpha)；coverage = skyClouds.x、density = .y、scale = .z、speed = .w
fn skyCloudsLayer(dir: vec3f, sunDir: vec3f) -> vec4f {
  let cov = clamp(params.skyClouds.x, 0.0, 1.0);
  let density = clamp(params.skyClouds.y, 0.0, 2.0);
  let scale = max(params.skyClouds.z, 1e-3);
  let horizonF = smoothstep(0.02, 0.18, dir.y) * smoothstep(0.0, 0.06, cov);
  if (horizonF <= 0.0 || density <= 0.0) {
    return vec4f(0.0);
  }
  let drift = camera.lens.z * params.skyClouds.w;
  let denom = max(dir.y + 0.12, 0.06);
  let uv = dir.xz / denom * scale + vec2f(drift, 0.0);
  // 原始 FBM 分佈集中於 0.45 附近；線性擴張使 coverage 對應實際雲量
  let d = clamp(0.5 + (skyCloudFbm(uv, 0.0) - 0.45) * 1.9, 0.0, 1.0);
  let dSun = clamp(0.5 + (skyCloudFbm(uv + sunDir.xz * 0.06, 0.0) - 0.45) * 1.9, 0.0, 1.0);
  let mask = smoothstep(1.0 - cov - 0.15, 1.0 - cov + 0.25, d);
  let alpha = clamp(mask * horizonF * density, 0.0, 1.0);

  let elev = sunDir.y;
  let dayF = smoothstep(-0.08, 0.25, elev);
  let sunsetF = smoothstep(-0.18, 0.0, elev) * (1.0 - smoothstep(0.02, 0.35, abs(elev)));
  let sunCol = vec3f(1.0, 0.52, 0.26) * (sunsetF * 2.2) + vec3f(1.0, 0.97, 0.92) * (dayF * 1.4);
  let nightCol = vec3f(0.03, 0.04, 0.06) * max(params.skyParams.w, 0.0);
  let shade = clamp(0.5 + (d - dSun) * 2.5 + max(dot(dir, sunDir), 0.0) * 0.25, 0.0, 1.0);
  let cloudLit = sunCol * shade + nightCol;
  let cloudDark = sunCol * 0.25 * shade + nightCol;
  let cloudCol = max(mix(cloudDark, cloudLit, clamp(dayF + 0.15, 0.0, 1.0)), vec3f(0.0));
  if (!(cloudCol.r >= 0.0 && cloudCol.g >= 0.0 && cloudCol.b >= 0.0 && cloudCol.r <= 1e20 && cloudCol.g <= 1e20 && cloudCol.b <= 1e20)) {
    return vec4f(vec3f(0.0), 0.0);
  }
  if (!(alpha >= 0.0 && alpha <= 1.0)) {
    return vec4f(vec3f(0.0), 0.0);
  }
  return vec4f(cloudCol, alpha);
}

fn skyRadiance(dirIn: vec3f) -> vec3f {
  if (!skyEnabled()) {
    return vec3f(0.0);
  }
  if (hdriEnabled()) {
    return envHdrRadiance(dirIn);
  }
  let dir = normalize(dirIn);
  let sunDir = normalize(params.skySun.xyz);
  let rayleigh = params.skyParams.x;
  let mie = params.skyParams.y;
  let mieG = params.skyParams.z;
  let intensity = params.skyParams.w;

  let ground = params.skyGround.rgb;
  let horizonBlend = max(params.skyGround.w, 1e-3);

  // 太陽盤面由 directional light NEE 負責，天空在此排除避免重複計算
  let sunCos = dot(dir, sunDir);
  let sunAngle = max(params.skySun.w, 0.0) * 0.0174532925199433;
  if (sunAngle > 0.0 && sunCos > cos(sunAngle)) {
    return vec3f(0.0);
  }

  let betaR = vec3f(0.058, 0.135, 0.331) * rayleigh;
  let betaM = vec3f(0.21) * mie;
  let sigma = betaR + betaM;

  // 平面平行大氣近似：airmass = 1 / max(elevation + 0.03, 0.02)
  let viewM = 1.0 / max(dir.y + 0.03, 0.02);
  let sunM = 1.0 / max(sunDir.y + 0.03, 0.02);
  let transView = exp(-sigma * viewM);
  let transSun = exp(-sigma * sunM);

  // 相位函數
  let cosTheta = clamp(sunCos, -1.0, 1.0);
  let phaseR = (3.0 / (16.0 * PI)) * (1.0 + cosTheta * cosTheta);
  let g = clamp(mieG, -0.95, 0.95);
  let denom = 1.0 + g * g - 2.0 * g * cosTheta;
  let phaseM = (1.0 - g * g) / (4.0 * PI * pow(max(denom, 1e-4), 1.5));

  let inscatter = (betaR * phaseR + betaM * phaseM) / max(sigma, vec3f(1e-5));
  var sky = inscatter * (vec3f(1.0) - transView) * transSun * intensity * SKY_SCALE;

  // 地平線以下過渡到地面反照近似色
  let below = smoothstep(0.0, horizonBlend, -dir.y);
  let groundRadiance = ground * intensity * (0.35 + 0.65 * max(sunDir.y, 0.0));
  sky = mix(sky, groundRadiance, below);
  sky = max(sky, vec3f(0.0));
  // M11：星空與雲層（參數為 0 時直接跳過，結果與原天空一致）
  if (params.skyStars.x > 0.0 && params.skyStars.y > 0.0) {
    sky = sky + skyStarsRadiance(dir, sunDir);
  }
  if (params.skyClouds.x > 0.0 && params.skyClouds.y > 0.0) {
    let cloud = skyCloudsLayer(dir, sunDir);
    sky = mix(sky, cloud.rgb, cloud.a);
  }
  return max(sky, vec3f(0.0));
}

// 太陽盤面輻射：僅當天空啟用、有首個方向光（lights[0]）且 sunAngularRadiusDeg > 0。
// 天空 skyRadiance 在盤面內回傳 0，此處以 ω = π·sin²A 將方向光換算為盤面 radiance（能量守恆）。
fn sunDiscRadiance(dirIn: vec3f) -> vec3f {
  if (!skyEnabled()) {
    return vec3f(0.0);
  }
  let angDeg = params.skySun.w;
  if (angDeg <= 0.0 || params.info.z == 0u) {
    return vec3f(0.0);
  }
  let l0 = lights[0];
  if (l0.lightType != 0u) {
    return vec3f(0.0);
  }
  let sunDir = safeNormalize(params.skySun.xyz, vec3f(0.0, 1.0, 0.0));
  let dir = safeNormalize(dirIn, sunDir);
  let ang = angDeg * 0.0174532925199433;
  let cosA = cos(ang);
  let c = dot(dir, sunDir);
  if (c <= cosA - 0.0015) {
    return vec3f(0.0);
  }
  let edge = smoothstep(cosA - 0.0015, cosA + 0.0005, c);
  let sinA = max(sin(ang), 1e-4);
  let omega = PI * sinA * sinA;
  return max(l0.color.rgb, vec3f(0.0)) / max(omega, 1e-8) * edge;
}

// ---------------- 介質霧相位函數（Henyey-Greenstein） ----------------

fn phaseHG(cosTheta: f32, gIn: f32) -> f32 {
  let g = clamp(gIn, -0.95, 0.95);
  let d = max(1.0 + g * g - 2.0 * g * cosTheta, 1e-4);
  return (1.0 - g * g) / (4.0 * PI * d * sqrt(d));
}

// 回傳以 +Z 為入射方向的局部座標單位向量（cosθ 分布精確符合 phaseHG）
fn sampleHG(gIn: f32, u1: f32, u2: f32) -> vec3f {
  let g = clamp(gIn, -0.95, 0.95);
  var cosTheta: f32;
  if (abs(g) < 1e-3) {
    cosTheta = 1.0 - 2.0 * u1;
  } else {
    let s = (1.0 - g * g) / max(1.0 - g + 2.0 * g * u1, 1e-5);
    cosTheta = clamp((1.0 + g * g - s * s) / (2.0 * g), -1.0, 1.0);
  }
  let sinT = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let phi = TWO_PI * u2;
  return vec3f(sinT * cos(phi), sinT * sin(phi), cosTheta);
}

struct SurfaceInput {
  matIndex: u32,
  seed: u32,
  pos: vec3f,
  geomN: vec3f,
  tangent: vec4f,
  uv: vec2f,
  curvature: f32,
  V: vec3f,
  waterSurface: bool,
  highDetail: bool,
};

struct BSDFSample {
  wi: vec3f,
  weight: vec3f,
  pdf: f32,
  ok: bool,
};

struct GlassSample {
  dir: vec3f,
  weight: vec3f,
  transmitted: bool,
  tir: bool,
};

struct LobeProbs {
  diff: f32,
  spec: f32,
  coat: f32,
  sheen: f32,
  trans: f32,
};

// ---------------- Surface 建構 ----------------

fn buildSurface(inp: SurfaceInput) -> Surface {
  let mat = materials[inp.matIndex];
  let procId = mat.flags.x;
  let texFlags = mat.flags.y;
  let seed = select(mat.flags.w, inp.seed, inp.seed != 0u);

  var albedo = mat.baseColor.rgb;
  var roughness = mat.pbr.y;
  var metallic = mat.pbr.x;
  var ao: f32 = 1.0;

  let uv = inp.uv * mat.uvParams.xy + mat.uvParams.zw;

  if ((texFlags & 1u) != 0u) {
    let a = atlasSample(atlasAlbedo, mat.albedoRect, uv, (texFlags & 16u) != 0u);
    albedo = albedo * srgbToLinear(a.rgb);
  }
  if ((texFlags & 4u) != 0u) {
    let o = atlasSample(atlasOrm, mat.ormRect, uv, (texFlags & 64u) != 0u);
    ao = o.r;
    roughness = roughness * o.g;
    metallic = metallic * o.b;
  }

  let gN = safeNormalize(inp.geomN, vec3f(0.0, 1.0, 0.0));

  // 切線正交化並建立 bitangent
  let rawT = inp.tangent.xyz - gN * dot(inp.tangent.xyz, gN);
  var Tn = safeNormalize(rawT, vec3f(0.0, 0.0, 0.0));
  if (dot(Tn, Tn) < 0.5) {
    let ax = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(gN.x) < 0.9);
    Tn = normalize(cross(gN, ax));
  }
  let handed = select(-1.0, 1.0, inp.tangent.w >= 0.0);
  let Bn = cross(gN, Tn) * handed;

  var N = gN;
  if ((texFlags & 2u) != 0u) {
    let nt = atlasSample(atlasNormal, mat.normalRect, uv, (texFlags & 32u) != 0u).xyz * 2.0 - vec3f(1.0);
    N = normalize(Tn * (nt.x * mat.pbr.w) + Bn * (nt.y * mat.pbr.w) + gN * max(nt.z, 0.05));
  }

  // 3D 程序化微紋理
  let proc = evalProcedural(procId, inp.pos, gN, inp.curvature, seed, mat.micro.y, mat.micro.z, mat.micro.w);
  albedo = albedo * proc.albedoMul;
  roughness = roughness + proc.roughnessAdd;
  ao = ao * proc.ao;

  // 舊化層
  let wr = applyWeathering(mat, inp.pos, gN, inp.curvature, seed);
  albedo = albedo * wr.albedoMul;
  roughness = roughness + wr.roughnessAdd;

  // 粗糙度細微擾動
  let rv = mat.translucency.w;
  if (rv > 0.0) {
    let rn = texNoise(inp.pos * max(mat.micro.y, 0.05) * 2.3).g;
    roughness = roughness + (rn - 0.5) * rv * 2.0;
  }
  roughness = clamp(roughness, 0.015, 1.0);

  // 水面波紋或微凹凸
  let guideN0 = N;
  if (inp.waterSurface) {
    let rn = waterRippleNormal(inp.pos.xz, params.water.z, params.water.x, params.water.y);
    N = select(-rn, rn, dot(gN, rn) >= 0.0);
  } else if (inp.highDetail && mat.micro.x > 0.0) {
    N = microBumpNormal(N, Tn, Bn, inp.pos, mat, seed);
  }

  // 各向異性方向旋轉
  let phi = mat.aniso.y;
  let cp = cos(phi);
  let sp = sin(phi);
  let Tr = Tn * cp + Bn * sp;
  let Br = -Tn * sp + Bn * cp;

  var s: Surface;
  s.pos = inp.pos;
  s.geomN = gN;
  s.guideN = select(-guideN0, guideN0, dot(guideN0, inp.V) >= 0.0);
  s.N = N;
  s.T = Tr;
  s.B = Br;
  s.V = safeNormalize(inp.V, vec3f(0.0, 1.0, 0.0));
  s.albedo = max(albedo, vec3f(0.0));
  s.metallic = clamp(metallic, 0.0, 1.0);
  s.roughness = roughness;
  s.ior = mat.pbr.z;
  s.anisotropy = clamp(mat.aniso.x, -0.95, 0.95);
  s.clearcoat = clamp(mat.coat.x, 0.0, 1.0);
  s.clearcoatRoughness = mat.coat.y;
  s.sheen = clamp(mat.coat.z, 0.0, 1.0);
  s.sheenRoughness = mat.sheenColor.w;
  s.sheenColor = mat.sheenColor.rgb;
  s.transmission = clamp(mat.coat.w, 0.0, 1.0);
  s.thickness = mat.aniso.z;
  s.dispersion = mat.aniso.w;
  s.attenuationColor = mat.attenuationColor.rgb;
  s.attenuationDistance = mat.attenuationColor.w;
  s.subsurface = clamp(mat.subsurfaceColor.w, 0.0, 1.0);
  s.subsurfaceColor = mat.subsurfaceColor.rgb;
  s.translucency = clamp(mat.weather2.w, 0.0, 1.0);
  s.translucencyColor = mat.translucency.rgb;
  var emissive = mat.emissive.rgb * mat.emissive.w;
  if ((texFlags & 8u) != 0u) {
    // emissive 貼圖以 sRGB 打包在 albedo atlas（bit3 存在、bit7 tile）
    let e = srgbToLinear(atlasSample(atlasAlbedo, mat.emissiveRect, uv, (texFlags & 128u) != 0u).rgb);
    emissive = emissive * max(e, vec3f(0.0));
  }
  s.emissive = emissive;
  s.ao = clamp(ao, 0.0, 1.0);
  s.materialId = inp.matIndex;
  s.seed = seed;
  s.opacity = clamp(mat.baseColor.w, 0.0, 1.0);
  s.waterSurface = select(0.0, 1.0, inp.waterSurface);
  return s;
}

// ---------------- Fresnel / 微面分布 ----------------

fn fresnelSchlickScalar(cosTheta: f32, f0: f32) -> f32 {
  return f0 + (1.0 - f0) * pow5(clamp(1.0 - cosTheta, 0.0, 1.0));
}

fn fresnelSchlick(cosTheta: f32, f0: vec3f) -> vec3f {
  let c = clamp(1.0 - cosTheta, 0.0, 1.0);
  let c5 = pow5(c);
  return f0 + (vec3f(1.0) - f0) * c5;
}

fn fresnelDielectric(cosI: f32, etaI: f32, etaT: f32) -> f32 {
  let sinI2 = max(0.0, 1.0 - cosI * cosI);
  let eta = etaI / etaT;
  let sinT2 = eta * eta * sinI2;
  if (sinT2 >= 1.0) {
    return 1.0;
  }
  let cosT = sqrt(max(0.0, 1.0 - sinT2));
  let rs = (etaI * cosI - etaT * cosT) / (etaI * cosI + etaT * cosT);
  let rp = (etaT * cosI - etaI * cosT) / (etaT * cosI + etaI * cosT);
  return clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);
}

fn alphaFromRoughness(r: f32) -> f32 {
  let x = clamp(r, 0.0, 1.0);
  return max(x * x, 0.0025);
}

fn anisotropicAlphas(s: Surface) -> vec2f {
  let a = alphaFromRoughness(s.roughness);
  let an = clamp(s.anisotropy, -0.95, 0.95);
  let ax = max(a * (1.0 + an), 0.002);
  let ay = max(a * (1.0 - an), 0.002);
  return vec2f(ax, ay);
}

fn D_GGX(NoH: f32, alpha: f32) -> f32 {
  let a2 = alpha * alpha;
  let d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-9);
}

fn D_GGX_Aniso(ToH: f32, BoH: f32, NoH: f32, ax: f32, ay: f32) -> f32 {
  let d = (ToH * ToH) / (ax * ax) + (BoH * BoH) / (ay * ay) + NoH * NoH;
  return 1.0 / (PI * ax * ay * d * d + 1e-9);
}

fn V_SmithGGXCorrelated(NoV: f32, NoL: f32, alpha: f32) -> f32 {
  let a2 = alpha * alpha;
  let gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
  let gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
  return 0.5 / max(gv + gl, 1e-6);
}

fn lambdaGGXAniso(ax: f32, ay: f32, ToX: f32, BoX: f32, NoX: f32) -> f32 {
  let a2 = ax * ax * ToX * ToX + ay * ay * BoX * BoX;
  let n2 = max(NoX * NoX, 1e-6);
  return 0.5 * (-1.0 + sqrt(1.0 + a2 / n2));
}

fn V_SmithGGXCorrelated_Aniso(NoV: f32, NoL: f32, ToV: f32, BoV: f32, ToL: f32, BoL: f32, ax: f32, ay: f32) -> f32 {
  let lv = lambdaGGXAniso(ax, ay, ToV, BoV, NoV);
  let ll = lambdaGGXAniso(ax, ay, ToL, BoL, NoL);
  return 1.0 / max(1.0 + lv + ll, 1e-6);
}

fn D_Charlie(r: f32, NoH: f32) -> f32 {
  let invR = 1.0 / max(r, 0.02);
  let sin2h = max(1.0 - NoH * NoH, 0.0);
  return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI);
}

// 多散射能量補償近似（Turquin 風格）；粗糙金屬掠射角補回單散射損失
fn energyCompensation(NoV: f32, alpha: f32, f0: vec3f) -> vec3f {
  let Ess = clamp(1.0 - 0.42 * alpha * (1.0 - clamp(NoV, 0.0, 1.0)), 0.35, 1.0);
  return vec3f(1.0) + f0 * ((1.0 - Ess) / Ess);
}

fn f0Of(s: Surface) -> vec3f {
  return mix(vec3f(0.04), s.albedo, s.metallic);
}

fn sameSide(s: Surface, wi: vec3f) -> bool {
  return dot(s.geomN, wi) > 0.0;
}

fn effectiveShadingN(s: Surface, wi: vec3f) -> vec3f {
  if (dot(s.N, wi) > 0.0) { return s.N; }
  return s.geomN;
}

fn evalTransmission(s: Surface) -> vec3f {
  let tWeight = s.translucency;
  let sWeight = s.subsurface * 0.4;
  if (tWeight <= 0.0 && sWeight <= 0.0) {
    return vec3f(0.0);
  }
  let diffuseAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3 + s.subsurface * 0.4);
  return diffuseAlbedo * (s.translucencyColor * tWeight + s.subsurfaceColor * sWeight) * INV_PI;
}

// ---------------- Uber BSDF 評估 ----------------

fn evalOpaqueBsdf(s: Surface, wiIn: vec3f) -> vec3f {
  let wi = normalize(wiIn);
  let wo = s.V;
  let opaqueW = 1.0 - clamp(s.transmission, 0.0, 1.0);
  if (opaqueW <= 0.0) {
    return vec3f(0.0);
  }
  if (!sameSide(s, wi)) {
    return evalTransmission(s) * opaqueW;
  }
  var Nsh = s.N;
  var NoL = dot(Nsh, wi);
  if (NoL <= 0.0) {
    Nsh = s.geomN;
    NoL = dot(Nsh, wi);
    if (NoL <= 0.0) {
      return vec3f(0.0);
    }
  }
  let NoV = max(dot(Nsh, wo), 1e-4);
  let H = normalize(wi + wo);
  let NoH = max(dot(Nsh, H), 0.0);
  let VoH = max(dot(wo, H), 1e-4);

  let ToH = dot(s.T, H);
  let BoH = dot(s.B, H);
  let ToV = dot(s.T, wo);
  let BoV = dot(s.B, wo);
  let ToL = dot(s.T, wi);
  let BoL = dot(s.B, wi);

  let f0 = f0Of(s);
  let alphas = anisotropicAlphas(s);
  let ax = alphas.x;
  let ay = alphas.y;
  let alphaAvg = sqrt(ax * ay);

  let D = D_GGX_Aniso(ToH, BoH, NoH, ax, ay);
  let V = V_SmithGGXCorrelated_Aniso(NoV, NoL, ToV, BoV, ToL, BoL, ax, ay);
  let F = fresnelSchlick(VoH, f0);
  let ms = energyCompensation(NoV, alphaAvg, f0);
  let spec = D * V * F * ms;

  let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);
  let diff = diffAlbedo * INV_PI * (vec3f(1.0) - fresnelSchlick(NoL, f0));

  var result = diff + spec;

  if (s.sheen > 0.0) {
    let Dc = D_Charlie(s.sheenRoughness, NoH);
    let Vsh = 1.0 / (4.0 * (NoL + NoV - NoL * NoV) + 1e-4);
    result = result + s.sheenColor * (s.sheen * Dc * Vsh);
  }

  if (s.clearcoat > 0.0) {
    let ac = alphaFromRoughness(s.clearcoatRoughness);
    let Dc = D_GGX(NoH, ac);
    let Vc = V_SmithGGXCorrelated(NoV, NoL, ac);
    let Fc = fresnelSchlickScalar(VoH, 0.04) * s.clearcoat;
    let coat = Dc * Vc * Fc;
    let coatAtten = 1.0 - s.clearcoat * fresnelSchlickScalar(NoV, 0.04);
    result = result * coatAtten + vec3f(coat);
  }

  return result * opaqueW;
}

fn lobeProbs(s: Surface) -> LobeProbs {
  let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);
  let f0 = f0Of(s);
  let transFrac = clamp(s.translucency + s.subsurface * 0.4, 0.0, 0.95);
  let transTint = luminance(mix(vec3f(1.0), s.translucencyColor, 0.5));
  var wTrans: f32 = 0.0;
  if (transFrac > 0.0) {
    wTrans = luminance(diffAlbedo) * transFrac * (0.4 + 0.6 * transTint) + 1e-4;
  }
  let wDiff = luminance(diffAlbedo) * (1.0 - transFrac) + 1e-4;
  let wSpec = luminance(f0) * 1.2 + 0.02;
  var wCoat: f32 = 0.0;
  if (s.clearcoat > 0.0) { wCoat = s.clearcoat * 0.4; }
  var wSheen: f32 = 0.0;
  if (s.sheen > 0.0) { wSheen = s.sheen * 0.35 * luminance(s.sheenColor) + 1e-4; }
  let sum = max(wDiff + wTrans + wSpec + wCoat + wSheen, 1e-6);
  var lp: LobeProbs;
  lp.diff = wDiff / sum;
  lp.spec = wSpec / sum;
  lp.coat = wCoat / sum;
  lp.sheen = wSheen / sum;
  lp.trans = wTrans / sum;
  return lp;
}

fn opaqueBsdfPdf(s: Surface, wiIn: vec3f) -> f32 {
  let wi = normalize(wiIn);
  let lp = lobeProbs(s);
  if (!sameSide(s, wi)) {
    let cosT = abs(dot(s.N, wi)) + 1e-5;
    return lp.trans * cosT * INV_PI;
  }
  var Nsh = s.N;
  var NoL = dot(Nsh, wi);
  if (NoL <= 0.0) {
    Nsh = s.geomN;
    NoL = dot(Nsh, wi);
    if (NoL <= 0.0) {
      return 0.0;
    }
  }
  let wo = s.V;
  let H = normalize(wi + wo);
  let NoH = max(dot(Nsh, H), 0.0);
  let VoH = max(dot(wo, H), 1e-4);
  let alphas = anisotropicAlphas(s);
  let D = D_GGX_Aniso(dot(s.T, H), dot(s.B, H), NoH, alphas.x, alphas.y);
  let pdfSpec = D * NoH / max(4.0 * VoH, 1e-5);
  var pdfCoat: f32 = 0.0;
  if (s.clearcoat > 0.0) {
    let ac = alphaFromRoughness(s.clearcoatRoughness);
    pdfCoat = D_GGX(NoH, ac) * NoH / max(4.0 * VoH, 1e-5);
  }
  let pdfCos = NoL * INV_PI;
  return lp.diff * pdfCos + lp.spec * pdfSpec + lp.coat * pdfCoat + lp.sheen * pdfCos;
}

fn finalizeOpaqueSample(s: Surface, wi: vec3f) -> BSDFSample {
  let f = evalOpaqueBsdf(s, wi);
  let pdf = opaqueBsdfPdf(s, wi);
  let Nsh = effectiveShadingN(s, wi);
  let cosL = abs(dot(Nsh, wi));
  var w = vec3f(0.0);
  var ok = false;
  if (pdf > 1e-7 && cosL > 1e-6) {
    w = f * (cosL / pdf);
    let m = maxComponent3(w);
    ok = (m <= 1e12) && (w.x >= 0.0) && (w.y >= 0.0) && (w.z >= 0.0);
    if (!ok) {
      w = vec3f(0.0);
    }
  }
  return BSDFSample(wi, w, pdf, ok);
}

fn sampleOpaqueBsdf(s: Surface, rng: ptr<function, Rng>) -> BSDFSample {
  let lp = lobeProbs(s);
  let r = rngFloat(rng);
  let onb = buildONB(s.N);
  var acc = lp.diff;
  if (r < acc) {
    let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
    return finalizeOpaqueSample(s, safeNormalize(onb * local, s.N));
  }
  acc = acc + lp.spec;
  if (r < acc) {
    let alphas = anisotropicAlphas(s);
    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
    let hl = normalize(vec3f(alphas.x * h0.x, alphas.y * h0.y, max(h0.z, 1e-5)));
    let H = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);
    let wi = normalize(reflect(-s.V, H));
    if (dot(wi, s.N) <= 0.0) {
      return BSDFSample(wi, vec3f(0.0), 0.0, false);
    }
    return finalizeOpaqueSample(s, wi);
  }
  acc = acc + lp.coat;
  if (r < acc) {
    let ac = alphaFromRoughness(s.clearcoatRoughness);
    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
    let hl = normalize(vec3f(ac * h0.x, ac * h0.y, max(h0.z, 1e-5)));
    let H = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);
    let wi = normalize(reflect(-s.V, H));
    if (dot(wi, s.N) <= 0.0) {
      return BSDFSample(wi, vec3f(0.0), 0.0, false);
    }
    return finalizeOpaqueSample(s, wi);
  }
  acc = acc + lp.sheen;
  if (r < acc) {
    let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
    return finalizeOpaqueSample(s, safeNormalize(onb * local, s.N));
  }
  // 薄片透射瓣（另一側）
  let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
  let wi = safeNormalize(onb * vec3f(local.x, local.y, -local.z), -s.N);
  return finalizeOpaqueSample(s, wi);
}

// ---------------- 介電介面（玻璃 / 水 / 晶體） ----------------

fn sampleDielectric(s: Surface, entering: bool, iorEff: f32, rng: ptr<function, Rng>) -> GlassSample {
  var h = s.N;
  let alpha = alphaFromRoughness(s.roughness);
  if (s.roughness > 0.04) {
    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));
    let hl = normalize(vec3f(alpha * h0.x, alpha * h0.y, max(h0.z, 1e-4)));
    h = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);
  }
  let wo = s.V;
  let cosI = dot(wo, h);
  if (cosI <= 1e-5) {
    let d = normalize(reflect(-wo, s.N));
    return GlassSample(d, vec3f(1.0), false, false);
  }
  let etaI = select(iorEff, 1.0, entering);
  let etaT = select(1.0, iorEff, entering);
  let F = fresnelDielectric(cosI, etaI, etaT);
  let r = rngFloat(rng);
  if (r < F) {
    let d = normalize(reflect(-wo, h));
    // 分支機率已等於 Fresnel 反射率 F → 權重為 1（否則期望值變成 F²）
    return GlassSample(d, vec3f(1.0), false, false);
  }
  let eta = etaI / etaT;
  let k = 1.0 - eta * eta * (1.0 - cosI * cosI);
  if (k < 0.0) {
    let d = normalize(reflect(-wo, h));
    return GlassSample(d, vec3f(1.0), false, true);
  }
  let I = -wo;
  let d = normalize(eta * I + (eta * cosI - sqrt(k)) * h);
  return GlassSample(d, vec3f(1.0), true, false);
}

// Beer-Lambert 介質吸收係數 σ = -ln(attenuationColor) / attenuationDistance
fn absorptionSigma(attenuationColor: vec3f, attenuationDistance: f32) -> vec3f {
  if (attenuationDistance <= 0.0) {
    return vec3f(0.0);
  }
  let c = clamp(attenuationColor, vec3f(0.001), vec3f(1.0));
  return -log(c) / attenuationDistance;
}

fn beerLambertTransmittance(sigma: vec3f, distance: f32) -> vec3f {
  return exp(-sigma * max(distance, 0.0));
}
