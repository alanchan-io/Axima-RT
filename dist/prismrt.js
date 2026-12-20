// PrismRT — 單檔 ESM 打包產物（由 scripts/bundle.mjs 自動生成，請勿手動編輯）
// 內聯全部模組與 WGSL；來源：src/
// modules: 34, shaders: 13

const INLINED_SHADERS = {
  "blit.wgsl": "// PrismRT blit.wgsl — 全螢幕輸出：手動雙線性縮放、bloom 合成、曝光、AgX / Khronos Neutral 色調映射、sRGB 編碼\n// 組裝順序：common.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> bp: BlitParams;\n@group(0) @binding(1) var srcTex: texture_2d<f32>;\n@group(0) @binding(2) var bloomTex: texture_2d<f32>;\n@group(0) @binding(3) var flareTex: texture_2d<f32>;\n\nstruct BlitVSOut {\n  @builtin(position) pos: vec4f,\n  @location(0) uv: vec2f,\n};\n\nfn bilinearLoad(tex: texture_2d<f32>, uv: vec2f) -> vec3f {\n  let size = vec2f(textureDimensions(tex));\n  let x = uv * size - vec2f(0.5);\n  let fl = floor(x);\n  let f = x - fl;\n  let i0 = vec2i(fl);\n  let maxI = vec2i(size) - vec2i(1, 1);\n  let ia = clamp(i0, vec2i(0, 0), maxI);\n  let ib = clamp(i0 + vec2i(1, 0), vec2i(0, 0), maxI);\n  let ic = clamp(i0 + vec2i(0, 1), vec2i(0, 0), maxI);\n  let id = clamp(i0 + vec2i(1, 1), vec2i(0, 0), maxI);\n  let c00 = textureLoad(tex, ia, 0).rgb;\n  let c10 = textureLoad(tex, ib, 0).rgb;\n  let c01 = textureLoad(tex, ic, 0).rgb;\n  let c11 = textureLoad(tex, id, 0).rgb;\n  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);\n}\n\n@vertex\nfn vsMain(@builtin(vertex_index) vi: u32) -> BlitVSOut {\n  var out: BlitVSOut;\n  let uv = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));\n  out.uv = uv;\n  out.pos = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);\n  return out;\n}\n\n@fragment\nfn fsMain(in: BlitVSOut) -> @location(0) vec4f {\n  var color = bilinearLoad(srcTex, in.uv);\n  let bloomStrength = max(bp.output.z, 0.0);\n  if (bloomStrength > 0.0) {\n    color = color + max(bilinearLoad(bloomTex, in.uv), vec3f(0.0)) * bloomStrength;\n  }\n  let flareStrength = max(bp.reserved0.x, 0.0);\n  if (flareStrength > 0.0) {\n    color = color + bilinearLoad(flareTex, in.uv) * flareStrength;\n  }\n  color = max(color, vec3f(0.0)) * max(bp.output.x, 0.0);\n  color = applyTonemap(color, u32(bp.output.y));\n  color = linearToSrgb(color);\n  return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), 1.0);\n}\n",
  "bloom.wgsl": "// PrismRT bloom.wgsl — HDR 亮部擷取（下採樣）與可分離 9-tap 高斯模糊（半解析度）\n// 組裝順序：common.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> bp: BloomParams;\n@group(0) @binding(1) var srcTex: texture_2d<f32>;\n@group(0) @binding(2) var dstOut: texture_storage_2d<rgba16float, write>;\n\nfn bloomLoad(p: vec2i, dims: vec2i) -> vec3f {\n  let q = clamp(p, vec2i(0, 0), dims - vec2i(1, 1));\n  return max(textureLoad(srcTex, q, 0).rgb, vec3f(0.0));\n}\n\nfn bloomBlurTap(pix: vec2i, dir: vec2i, spread: f32, k: i32, dims: vec2i) -> vec3f {\n  let q = pix + dir * i32(round(f32(k) * spread));\n  return bloomLoad(q, dims);\n}\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let srcDims = vec2i(i32(bp.res.x), i32(bp.res.y));\n  let dstDims = vec2i(i32(bp.res.z), i32(bp.res.w));\n  let pix = vec2i(i32(gid.x), i32(gid.y));\n  if (pix.x >= dstDims.x || pix.y >= dstDims.y) {\n    return;\n  }\n  let mode = u32(bp.params.x + 0.5);\n  var col = vec3f(0.0);\n  if (mode == 0u) {\n    // 亮部擷取：2×2 區塊平均 + soft-knee 門檻（knee = 0.5）\n    let threshold = max(bp.params.y, 0.0);\n    let ratioX = max(bp.res.x / max(bp.res.z, 1.0), 1.0);\n    let ratioY = max(bp.res.y / max(bp.res.w, 1.0), 1.0);\n    let base = vec2i(i32(floor(f32(pix.x) * ratioX)), i32(floor(f32(pix.y) * ratioY)));\n    // 2×2 盒式下採樣（相鄰 texel；ratio=2 時完整覆蓋）\n    let c = (bloomLoad(base, srcDims)\n      + bloomLoad(base + vec2i(1, 0), srcDims)\n      + bloomLoad(base + vec2i(0, 1), srcDims)\n      + bloomLoad(base + vec2i(1, 1), srcDims)) * 0.25;\n    let b = max(c.r, max(c.g, c.b));\n    let knee = 0.5;\n    let soft = clamp(b - threshold + knee, 0.0, 2.0 * knee);\n    let contrib = max(soft * soft / (4.0 * knee), b - threshold) / max(b, 1e-4);\n    col = c * max(contrib, 0.0);\n  } else {\n    // 可分離高斯：Pascal 9-tap 權重 [1,8,28,56,70,56,28,8,1]/256\n    let spread = max(bp.params.z, 0.0);\n    let dir = select(vec2i(0, 1), vec2i(1, 0), mode == 1u);\n    let t0 = bloomBlurTap(pix, dir, spread, -4, srcDims);\n    let t1 = bloomBlurTap(pix, dir, spread, -3, srcDims);\n    let t2 = bloomBlurTap(pix, dir, spread, -2, srcDims);\n    let t3 = bloomBlurTap(pix, dir, spread, -1, srcDims);\n    let t4 = bloomLoad(pix, srcDims);\n    let t5 = bloomBlurTap(pix, dir, spread, 1, srcDims);\n    let t6 = bloomBlurTap(pix, dir, spread, 2, srcDims);\n    let t7 = bloomBlurTap(pix, dir, spread, 3, srcDims);\n    let t8 = bloomBlurTap(pix, dir, spread, 4, srcDims);\n    col = (t0 + t8) * 0.00390625\n      + (t1 + t7) * 0.03125\n      + (t2 + t6) * 0.109375\n      + (t3 + t5) * 0.21875\n      + t4 * 0.2734375;\n  }\n  let clean = clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0));\n  textureStore(dstOut, pix, vec4f(clean, 1.0));\n}\n",
  "bsdf.wgsl": "// PrismRT bsdf.wgsl — Surface 建構（Atlas + 程序化 + 舊化 + 法線貼圖 + 微凹凸）與 Uber BSDF\n// 依賴全域：materials / atlasAlbedo / atlasNormal / atlasOrm / noiseTex / noiseSampler / camera / params（由 entry 宣告）\n\n// ---------------- 物理天空（Rayleigh + Mie 解析近似） ----------------\n\nfn skyEnabled() -> bool {\n  return (params.flags.x & 2u) != 0u;\n}\n\n// ---------------- M16 HDRI 環境圖（equirectangular，rgba16float；旗標 bit7） ----------------\n\nfn hdriEnabled() -> bool {\n  return (params.flags.x & 128u) != 0u;\n}\n\nfn hdriEquirectUV(dirIn: vec3f) -> vec2f {\n  let d = safeNormalize(dirIn, vec3f(0.0, 1.0, 0.0));\n  let phi = atan2(d.z, d.x);\n  let theta = acos(clamp(d.y, -1.0, 1.0));\n  return vec2f(phi / TWO_PI + 0.5, theta / PI);\n}\n\nfn envHdrRadiance(dir: vec3f) -> vec3f {\n  let uv = hdriEquirectUV(dir);\n  let c = textureSampleLevel(envHdrTex, envHdrSampler, uv, 0.0).rgb;\n  return max(c, vec3f(0.0)) * max(params.skyParams.w, 0.0);\n}\n\n// ---------------- M11 天空雲層與星空 ----------------\n\nfn skyHash33(p: vec3f) -> vec3f {\n  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));\n  q = q + vec3f(dot(q, q.yxz + vec3f(33.33)));\n  return fract((q.xxy + q.yxx) * q.zyx);\n}\n\n// 星空：以方向球面格點產生星點位置與亮度；僅太陽低於地平線時可見\nfn skyStarsRadiance(dir: vec3f, sunDir: vec3f) -> vec3f {\n  let intensity = max(params.skyStars.x, 0.0);\n  let density = max(params.skyStars.y, 0.0);\n  let twinkleAmt = clamp(params.skyStars.z, 0.0, 1.0);\n  let nightF = 1.0 - smoothstep(-0.15, 0.05, sunDir.y);\n  let horizonF = smoothstep(0.0, 0.12, dir.y);\n  let fade = nightF * horizonF;\n  if (fade <= 0.0 || intensity <= 0.0) {\n    return vec3f(0.0);\n  }\n  let scale = max(density, 1e-3) * 160.0;\n  let p = dir * scale;\n  let cell = floor(p);\n  let f = p - cell;\n  let h = skyHash33(cell);\n  let present = smoothstep(0.56, 0.76, h.y);\n  let starPos = vec3f(0.15) + 0.7 * h.yzx;\n  let dist = length(f - starPos);\n  let radius = 0.09 + 0.11 * h.z;\n  let core = 1.0 - smoothstep(0.0, radius, dist);\n  let twinkle = 1.0 + twinkleAmt * sin(camera.lens.z * (1.2 + 2.4 * h.x) + h.y * TWO_PI);\n  let mag = 0.3 + 0.7 * h.z * h.z;\n  let brightness = present * core * mag * twinkle;\n  let tint = mix(vec3f(0.70, 0.82, 1.0), vec3f(1.0, 0.92, 0.80), h.x);\n  let stars = tint * max(intensity * brightness * fade, 0.0);\n  if (!(stars.r >= 0.0 && stars.g >= 0.0 && stars.b >= 0.0 && stars.r <= 1e20 && stars.g <= 1e20 && stars.b <= 1e20)) {\n    return vec3f(0.0);\n  }\n  return stars;\n}\n\n// 4-octave FBM（取 3D 噪聲體積 R 通道低頻 FBM），回傳 [0,1]\nfn skyCloudFbm(uv: vec2f, zOff: f32) -> f32 {\n  var sum = 0.0;\n  var amp = 0.5;\n  var p = vec3f(uv, zOff);\n  for (var i = 0; i < 4; i++) {\n    sum = sum + amp * textureSampleLevel(noiseTex, noiseSampler, p, 0.0).r;\n    p = p * 2.03 + vec3f(13.7, 7.1, 5.3);\n    amp = amp * 0.5;\n  }\n  return clamp(sum * (1.0 / 0.9375), 0.0, 1.0);\n}\n\n// 回傳 (cloudRGB, alpha)；coverage = skyClouds.x、density = .y、scale = .z、speed = .w\nfn skyCloudsLayer(dir: vec3f, sunDir: vec3f) -> vec4f {\n  let cov = clamp(params.skyClouds.x, 0.0, 1.0);\n  let density = clamp(params.skyClouds.y, 0.0, 2.0);\n  let scale = max(params.skyClouds.z, 1e-3);\n  let horizonF = smoothstep(0.02, 0.18, dir.y) * smoothstep(0.0, 0.06, cov);\n  if (horizonF <= 0.0 || density <= 0.0) {\n    return vec4f(0.0);\n  }\n  let drift = camera.lens.z * params.skyClouds.w;\n  let denom = max(dir.y + 0.12, 0.06);\n  let uv = dir.xz / denom * scale + vec2f(drift, 0.0);\n  // 原始 FBM 分佈集中於 0.45 附近；線性擴張使 coverage 對應實際雲量\n  let d = clamp(0.5 + (skyCloudFbm(uv, 0.0) - 0.45) * 1.9, 0.0, 1.0);\n  let dSun = clamp(0.5 + (skyCloudFbm(uv + sunDir.xz * 0.06, 0.0) - 0.45) * 1.9, 0.0, 1.0);\n  let mask = smoothstep(1.0 - cov - 0.15, 1.0 - cov + 0.25, d);\n  let alpha = clamp(mask * horizonF * density, 0.0, 1.0);\n\n  let elev = sunDir.y;\n  let dayF = smoothstep(-0.08, 0.25, elev);\n  let sunsetF = smoothstep(-0.18, 0.0, elev) * (1.0 - smoothstep(0.02, 0.35, abs(elev)));\n  let sunCol = vec3f(1.0, 0.52, 0.26) * (sunsetF * 2.2) + vec3f(1.0, 0.97, 0.92) * (dayF * 1.4);\n  let nightCol = vec3f(0.03, 0.04, 0.06) * max(params.skyParams.w, 0.0);\n  let shade = clamp(0.5 + (d - dSun) * 2.5 + max(dot(dir, sunDir), 0.0) * 0.25, 0.0, 1.0);\n  let cloudLit = sunCol * shade + nightCol;\n  let cloudDark = sunCol * 0.25 * shade + nightCol;\n  let cloudCol = max(mix(cloudDark, cloudLit, clamp(dayF + 0.15, 0.0, 1.0)), vec3f(0.0));\n  if (!(cloudCol.r >= 0.0 && cloudCol.g >= 0.0 && cloudCol.b >= 0.0 && cloudCol.r <= 1e20 && cloudCol.g <= 1e20 && cloudCol.b <= 1e20)) {\n    return vec4f(vec3f(0.0), 0.0);\n  }\n  if (!(alpha >= 0.0 && alpha <= 1.0)) {\n    return vec4f(vec3f(0.0), 0.0);\n  }\n  return vec4f(cloudCol, alpha);\n}\n\nfn skyRadiance(dirIn: vec3f) -> vec3f {\n  if (!skyEnabled()) {\n    return vec3f(0.0);\n  }\n  if (hdriEnabled()) {\n    return envHdrRadiance(dirIn);\n  }\n  let dir = normalize(dirIn);\n  let sunDir = normalize(params.skySun.xyz);\n  let rayleigh = params.skyParams.x;\n  let mie = params.skyParams.y;\n  let mieG = params.skyParams.z;\n  let intensity = params.skyParams.w;\n\n  let ground = params.skyGround.rgb;\n  let horizonBlend = max(params.skyGround.w, 1e-3);\n\n  // 太陽盤面由 directional light NEE 負責，天空在此排除避免重複計算\n  let sunCos = dot(dir, sunDir);\n  let sunAngle = max(params.skySun.w, 0.0) * 0.0174532925199433;\n  if (sunAngle > 0.0 && sunCos > cos(sunAngle)) {\n    return vec3f(0.0);\n  }\n\n  let betaR = vec3f(0.058, 0.135, 0.331) * rayleigh;\n  let betaM = vec3f(0.21) * mie;\n  let sigma = betaR + betaM;\n\n  // 平面平行大氣近似：airmass = 1 / max(elevation + 0.03, 0.02)\n  let viewM = 1.0 / max(dir.y + 0.03, 0.02);\n  let sunM = 1.0 / max(sunDir.y + 0.03, 0.02);\n  let transView = exp(-sigma * viewM);\n  let transSun = exp(-sigma * sunM);\n\n  // 相位函數\n  let cosTheta = clamp(sunCos, -1.0, 1.0);\n  let phaseR = (3.0 / (16.0 * PI)) * (1.0 + cosTheta * cosTheta);\n  let g = clamp(mieG, -0.95, 0.95);\n  let denom = 1.0 + g * g - 2.0 * g * cosTheta;\n  let phaseM = (1.0 - g * g) / (4.0 * PI * pow(max(denom, 1e-4), 1.5));\n\n  let inscatter = (betaR * phaseR + betaM * phaseM) / max(sigma, vec3f(1e-5));\n  var sky = inscatter * (vec3f(1.0) - transView) * transSun * intensity * SKY_SCALE;\n\n  // 地平線以下過渡到地面反照近似色\n  let below = smoothstep(0.0, horizonBlend, -dir.y);\n  let groundRadiance = ground * intensity * (0.35 + 0.65 * max(sunDir.y, 0.0));\n  sky = mix(sky, groundRadiance, below);\n  sky = max(sky, vec3f(0.0));\n  // M11：星空與雲層（參數為 0 時直接跳過，結果與原天空一致）\n  if (params.skyStars.x > 0.0 && params.skyStars.y > 0.0) {\n    sky = sky + skyStarsRadiance(dir, sunDir);\n  }\n  if (params.skyClouds.x > 0.0 && params.skyClouds.y > 0.0) {\n    let cloud = skyCloudsLayer(dir, sunDir);\n    sky = mix(sky, cloud.rgb, cloud.a);\n  }\n  return max(sky, vec3f(0.0));\n}\n\n// 太陽盤面輻射：僅當天空啟用、有首個方向光（lights[0]）且 sunAngularRadiusDeg > 0。\n// 天空 skyRadiance 在盤面內回傳 0，此處以 ω = π·sin²A 將方向光換算為盤面 radiance（能量守恆）。\nfn sunDiscRadiance(dirIn: vec3f) -> vec3f {\n  if (!skyEnabled()) {\n    return vec3f(0.0);\n  }\n  let angDeg = params.skySun.w;\n  if (angDeg <= 0.0 || params.info.z == 0u) {\n    return vec3f(0.0);\n  }\n  let l0 = lights[0];\n  if (l0.lightType != 0u) {\n    return vec3f(0.0);\n  }\n  let sunDir = safeNormalize(params.skySun.xyz, vec3f(0.0, 1.0, 0.0));\n  let dir = safeNormalize(dirIn, sunDir);\n  let ang = angDeg * 0.0174532925199433;\n  let cosA = cos(ang);\n  let c = dot(dir, sunDir);\n  if (c <= cosA - 0.0015) {\n    return vec3f(0.0);\n  }\n  let edge = smoothstep(cosA - 0.0015, cosA + 0.0005, c);\n  let sinA = max(sin(ang), 1e-4);\n  let omega = PI * sinA * sinA;\n  return max(l0.color.rgb, vec3f(0.0)) / max(omega, 1e-8) * edge;\n}\n\n// ---------------- 介質霧相位函數（Henyey-Greenstein） ----------------\n\nfn phaseHG(cosTheta: f32, gIn: f32) -> f32 {\n  let g = clamp(gIn, -0.95, 0.95);\n  let d = max(1.0 + g * g - 2.0 * g * cosTheta, 1e-4);\n  return (1.0 - g * g) / (4.0 * PI * d * sqrt(d));\n}\n\n// 回傳以 +Z 為入射方向的局部座標單位向量（cosθ 分布精確符合 phaseHG）\nfn sampleHG(gIn: f32, u1: f32, u2: f32) -> vec3f {\n  let g = clamp(gIn, -0.95, 0.95);\n  var cosTheta: f32;\n  if (abs(g) < 1e-3) {\n    cosTheta = 1.0 - 2.0 * u1;\n  } else {\n    let s = (1.0 - g * g) / max(1.0 - g + 2.0 * g * u1, 1e-5);\n    cosTheta = clamp((1.0 + g * g - s * s) / (2.0 * g), -1.0, 1.0);\n  }\n  let sinT = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));\n  let phi = TWO_PI * u2;\n  return vec3f(sinT * cos(phi), sinT * sin(phi), cosTheta);\n}\n\nstruct SurfaceInput {\n  matIndex: u32,\n  seed: u32,\n  pos: vec3f,\n  geomN: vec3f,\n  tangent: vec4f,\n  uv: vec2f,\n  curvature: f32,\n  V: vec3f,\n  waterSurface: bool,\n  highDetail: bool,\n};\n\nstruct BSDFSample {\n  wi: vec3f,\n  weight: vec3f,\n  pdf: f32,\n  ok: bool,\n};\n\nstruct GlassSample {\n  dir: vec3f,\n  weight: vec3f,\n  transmitted: bool,\n  tir: bool,\n};\n\nstruct LobeProbs {\n  diff: f32,\n  spec: f32,\n  coat: f32,\n  sheen: f32,\n  trans: f32,\n};\n\n// ---------------- Surface 建構 ----------------\n\nfn buildSurface(inp: SurfaceInput) -> Surface {\n  let mat = materials[inp.matIndex];\n  let procId = mat.flags.x;\n  let texFlags = mat.flags.y;\n  let seed = select(mat.flags.w, inp.seed, inp.seed != 0u);\n\n  var albedo = mat.baseColor.rgb;\n  var roughness = mat.pbr.y;\n  var metallic = mat.pbr.x;\n  var ao: f32 = 1.0;\n\n  let uv = inp.uv * mat.uvParams.xy + mat.uvParams.zw;\n\n  if ((texFlags & 1u) != 0u) {\n    let a = atlasSample(atlasAlbedo, mat.albedoRect, uv, (texFlags & 16u) != 0u);\n    albedo = albedo * srgbToLinear(a.rgb);\n  }\n  if ((texFlags & 4u) != 0u) {\n    let o = atlasSample(atlasOrm, mat.ormRect, uv, (texFlags & 64u) != 0u);\n    ao = o.r;\n    roughness = roughness * o.g;\n    metallic = metallic * o.b;\n  }\n\n  let gN = safeNormalize(inp.geomN, vec3f(0.0, 1.0, 0.0));\n\n  // 切線正交化並建立 bitangent\n  let rawT = inp.tangent.xyz - gN * dot(inp.tangent.xyz, gN);\n  var Tn = safeNormalize(rawT, vec3f(0.0, 0.0, 0.0));\n  if (dot(Tn, Tn) < 0.5) {\n    let ax = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(gN.x) < 0.9);\n    Tn = normalize(cross(gN, ax));\n  }\n  let handed = select(-1.0, 1.0, inp.tangent.w >= 0.0);\n  let Bn = cross(gN, Tn) * handed;\n\n  var N = gN;\n  if ((texFlags & 2u) != 0u) {\n    let nt = atlasSample(atlasNormal, mat.normalRect, uv, (texFlags & 32u) != 0u).xyz * 2.0 - vec3f(1.0);\n    N = normalize(Tn * (nt.x * mat.pbr.w) + Bn * (nt.y * mat.pbr.w) + gN * max(nt.z, 0.05));\n  }\n\n  // 3D 程序化微紋理\n  let proc = evalProcedural(procId, inp.pos, gN, inp.curvature, seed, mat.micro.y, mat.micro.z, mat.micro.w);\n  albedo = albedo * proc.albedoMul;\n  roughness = roughness + proc.roughnessAdd;\n  ao = ao * proc.ao;\n\n  // 舊化層\n  let wr = applyWeathering(mat, inp.pos, gN, inp.curvature, seed);\n  albedo = albedo * wr.albedoMul;\n  roughness = roughness + wr.roughnessAdd;\n\n  // 粗糙度細微擾動\n  let rv = mat.translucency.w;\n  if (rv > 0.0) {\n    let rn = texNoise(inp.pos * max(mat.micro.y, 0.05) * 2.3).g;\n    roughness = roughness + (rn - 0.5) * rv * 2.0;\n  }\n  roughness = clamp(roughness, 0.015, 1.0);\n\n  // 水面波紋或微凹凸\n  let guideN0 = N;\n  if (inp.waterSurface) {\n    let rn = waterRippleNormal(inp.pos.xz, params.water.z, params.water.x, params.water.y);\n    N = select(-rn, rn, dot(gN, rn) >= 0.0);\n  } else if (inp.highDetail && mat.micro.x > 0.0) {\n    N = microBumpNormal(N, Tn, Bn, inp.pos, mat, seed);\n  }\n\n  // 各向異性方向旋轉\n  let phi = mat.aniso.y;\n  let cp = cos(phi);\n  let sp = sin(phi);\n  let Tr = Tn * cp + Bn * sp;\n  let Br = -Tn * sp + Bn * cp;\n\n  var s: Surface;\n  s.pos = inp.pos;\n  s.geomN = gN;\n  s.guideN = select(-guideN0, guideN0, dot(guideN0, inp.V) >= 0.0);\n  s.N = N;\n  s.T = Tr;\n  s.B = Br;\n  s.V = safeNormalize(inp.V, vec3f(0.0, 1.0, 0.0));\n  s.albedo = max(albedo, vec3f(0.0));\n  s.metallic = clamp(metallic, 0.0, 1.0);\n  s.roughness = roughness;\n  s.ior = mat.pbr.z;\n  s.anisotropy = clamp(mat.aniso.x, -0.95, 0.95);\n  s.clearcoat = clamp(mat.coat.x, 0.0, 1.0);\n  s.clearcoatRoughness = mat.coat.y;\n  s.sheen = clamp(mat.coat.z, 0.0, 1.0);\n  s.sheenRoughness = mat.sheenColor.w;\n  s.sheenColor = mat.sheenColor.rgb;\n  s.transmission = clamp(mat.coat.w, 0.0, 1.0);\n  s.thickness = mat.aniso.z;\n  s.dispersion = mat.aniso.w;\n  s.attenuationColor = mat.attenuationColor.rgb;\n  s.attenuationDistance = mat.attenuationColor.w;\n  s.subsurface = clamp(mat.subsurfaceColor.w, 0.0, 1.0);\n  s.subsurfaceColor = mat.subsurfaceColor.rgb;\n  s.translucency = clamp(mat.weather2.w, 0.0, 1.0);\n  s.translucencyColor = mat.translucency.rgb;\n  var emissive = mat.emissive.rgb * mat.emissive.w;\n  if ((texFlags & 8u) != 0u) {\n    // emissive 貼圖以 sRGB 打包在 albedo atlas（bit3 存在、bit7 tile）\n    let e = srgbToLinear(atlasSample(atlasAlbedo, mat.emissiveRect, uv, (texFlags & 128u) != 0u).rgb);\n    emissive = emissive * max(e, vec3f(0.0));\n  }\n  s.emissive = emissive;\n  s.ao = clamp(ao, 0.0, 1.0);\n  s.materialId = inp.matIndex;\n  s.seed = seed;\n  s.opacity = clamp(mat.baseColor.w, 0.0, 1.0);\n  s.waterSurface = select(0.0, 1.0, inp.waterSurface);\n  return s;\n}\n\n// ---------------- Fresnel / 微面分布 ----------------\n\nfn fresnelSchlickScalar(cosTheta: f32, f0: f32) -> f32 {\n  return f0 + (1.0 - f0) * pow5(clamp(1.0 - cosTheta, 0.0, 1.0));\n}\n\nfn fresnelSchlick(cosTheta: f32, f0: vec3f) -> vec3f {\n  let c = clamp(1.0 - cosTheta, 0.0, 1.0);\n  let c5 = pow5(c);\n  return f0 + (vec3f(1.0) - f0) * c5;\n}\n\nfn fresnelDielectric(cosI: f32, etaI: f32, etaT: f32) -> f32 {\n  let sinI2 = max(0.0, 1.0 - cosI * cosI);\n  let eta = etaI / etaT;\n  let sinT2 = eta * eta * sinI2;\n  if (sinT2 >= 1.0) {\n    return 1.0;\n  }\n  let cosT = sqrt(max(0.0, 1.0 - sinT2));\n  let rs = (etaI * cosI - etaT * cosT) / (etaI * cosI + etaT * cosT);\n  let rp = (etaT * cosI - etaI * cosT) / (etaT * cosI + etaI * cosT);\n  return clamp(0.5 * (rs * rs + rp * rp), 0.0, 1.0);\n}\n\nfn alphaFromRoughness(r: f32) -> f32 {\n  let x = clamp(r, 0.0, 1.0);\n  return max(x * x, 0.0025);\n}\n\nfn anisotropicAlphas(s: Surface) -> vec2f {\n  let a = alphaFromRoughness(s.roughness);\n  let an = clamp(s.anisotropy, -0.95, 0.95);\n  let ax = max(a * (1.0 + an), 0.002);\n  let ay = max(a * (1.0 - an), 0.002);\n  return vec2f(ax, ay);\n}\n\nfn D_GGX(NoH: f32, alpha: f32) -> f32 {\n  let a2 = alpha * alpha;\n  let d = NoH * NoH * (a2 - 1.0) + 1.0;\n  return a2 / (PI * d * d + 1e-9);\n}\n\nfn D_GGX_Aniso(ToH: f32, BoH: f32, NoH: f32, ax: f32, ay: f32) -> f32 {\n  let d = (ToH * ToH) / (ax * ax) + (BoH * BoH) / (ay * ay) + NoH * NoH;\n  return 1.0 / (PI * ax * ay * d * d + 1e-9);\n}\n\nfn V_SmithGGXCorrelated(NoV: f32, NoL: f32, alpha: f32) -> f32 {\n  let a2 = alpha * alpha;\n  let gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);\n  let gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);\n  return 0.5 / max(gv + gl, 1e-6);\n}\n\nfn lambdaGGXAniso(ax: f32, ay: f32, ToX: f32, BoX: f32, NoX: f32) -> f32 {\n  let a2 = ax * ax * ToX * ToX + ay * ay * BoX * BoX;\n  let n2 = max(NoX * NoX, 1e-6);\n  return 0.5 * (-1.0 + sqrt(1.0 + a2 / n2));\n}\n\nfn V_SmithGGXCorrelated_Aniso(NoV: f32, NoL: f32, ToV: f32, BoV: f32, ToL: f32, BoL: f32, ax: f32, ay: f32) -> f32 {\n  let lv = lambdaGGXAniso(ax, ay, ToV, BoV, NoV);\n  let ll = lambdaGGXAniso(ax, ay, ToL, BoL, NoL);\n  return 1.0 / max(1.0 + lv + ll, 1e-6);\n}\n\nfn D_Charlie(r: f32, NoH: f32) -> f32 {\n  let invR = 1.0 / max(r, 0.02);\n  let sin2h = max(1.0 - NoH * NoH, 0.0);\n  return (2.0 + invR) * pow(sin2h, invR * 0.5) / (2.0 * PI);\n}\n\n// 多散射能量補償近似（Turquin 風格）；粗糙金屬掠射角補回單散射損失\nfn energyCompensation(NoV: f32, alpha: f32, f0: vec3f) -> vec3f {\n  let Ess = clamp(1.0 - 0.42 * alpha * (1.0 - clamp(NoV, 0.0, 1.0)), 0.35, 1.0);\n  return vec3f(1.0) + f0 * ((1.0 - Ess) / Ess);\n}\n\nfn f0Of(s: Surface) -> vec3f {\n  return mix(vec3f(0.04), s.albedo, s.metallic);\n}\n\nfn sameSide(s: Surface, wi: vec3f) -> bool {\n  return dot(s.geomN, wi) > 0.0;\n}\n\nfn effectiveShadingN(s: Surface, wi: vec3f) -> vec3f {\n  if (dot(s.N, wi) > 0.0) { return s.N; }\n  return s.geomN;\n}\n\nfn evalTransmission(s: Surface) -> vec3f {\n  let tWeight = s.translucency;\n  let sWeight = s.subsurface * 0.4;\n  if (tWeight <= 0.0 && sWeight <= 0.0) {\n    return vec3f(0.0);\n  }\n  let diffuseAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3 + s.subsurface * 0.4);\n  return diffuseAlbedo * (s.translucencyColor * tWeight + s.subsurfaceColor * sWeight) * INV_PI;\n}\n\n// ---------------- Uber BSDF 評估 ----------------\n\nfn evalOpaqueBsdf(s: Surface, wiIn: vec3f) -> vec3f {\n  let wi = normalize(wiIn);\n  let wo = s.V;\n  let opaqueW = 1.0 - clamp(s.transmission, 0.0, 1.0);\n  if (opaqueW <= 0.0) {\n    return vec3f(0.0);\n  }\n  if (!sameSide(s, wi)) {\n    return evalTransmission(s) * opaqueW;\n  }\n  var Nsh = s.N;\n  var NoL = dot(Nsh, wi);\n  if (NoL <= 0.0) {\n    Nsh = s.geomN;\n    NoL = dot(Nsh, wi);\n    if (NoL <= 0.0) {\n      return vec3f(0.0);\n    }\n  }\n  let NoV = max(dot(Nsh, wo), 1e-4);\n  let H = normalize(wi + wo);\n  let NoH = max(dot(Nsh, H), 0.0);\n  let VoH = max(dot(wo, H), 1e-4);\n\n  let ToH = dot(s.T, H);\n  let BoH = dot(s.B, H);\n  let ToV = dot(s.T, wo);\n  let BoV = dot(s.B, wo);\n  let ToL = dot(s.T, wi);\n  let BoL = dot(s.B, wi);\n\n  let f0 = f0Of(s);\n  let alphas = anisotropicAlphas(s);\n  let ax = alphas.x;\n  let ay = alphas.y;\n  let alphaAvg = sqrt(ax * ay);\n\n  let D = D_GGX_Aniso(ToH, BoH, NoH, ax, ay);\n  let V = V_SmithGGXCorrelated_Aniso(NoV, NoL, ToV, BoV, ToL, BoL, ax, ay);\n  let F = fresnelSchlick(VoH, f0);\n  let ms = energyCompensation(NoV, alphaAvg, f0);\n  let spec = D * V * F * ms;\n\n  let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);\n  let diff = diffAlbedo * INV_PI * (vec3f(1.0) - fresnelSchlick(NoL, f0));\n\n  var result = diff + spec;\n\n  if (s.sheen > 0.0) {\n    let Dc = D_Charlie(s.sheenRoughness, NoH);\n    let Vsh = 1.0 / (4.0 * (NoL + NoV - NoL * NoV) + 1e-4);\n    result = result + s.sheenColor * (s.sheen * Dc * Vsh);\n  }\n\n  if (s.clearcoat > 0.0) {\n    let ac = alphaFromRoughness(s.clearcoatRoughness);\n    let Dc = D_GGX(NoH, ac);\n    let Vc = V_SmithGGXCorrelated(NoV, NoL, ac);\n    let Fc = fresnelSchlickScalar(VoH, 0.04) * s.clearcoat;\n    let coat = Dc * Vc * Fc;\n    let coatAtten = 1.0 - s.clearcoat * fresnelSchlickScalar(NoV, 0.04);\n    result = result * coatAtten + vec3f(coat);\n  }\n\n  return result * opaqueW;\n}\n\nfn lobeProbs(s: Surface) -> LobeProbs {\n  let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);\n  let f0 = f0Of(s);\n  let transFrac = clamp(s.translucency + s.subsurface * 0.4, 0.0, 0.95);\n  let transTint = luminance(mix(vec3f(1.0), s.translucencyColor, 0.5));\n  var wTrans: f32 = 0.0;\n  if (transFrac > 0.0) {\n    wTrans = luminance(diffAlbedo) * transFrac * (0.4 + 0.6 * transTint) + 1e-4;\n  }\n  let wDiff = luminance(diffAlbedo) * (1.0 - transFrac) + 1e-4;\n  let wSpec = luminance(f0) * 1.2 + 0.02;\n  var wCoat: f32 = 0.0;\n  if (s.clearcoat > 0.0) { wCoat = s.clearcoat * 0.4; }\n  var wSheen: f32 = 0.0;\n  if (s.sheen > 0.0) { wSheen = s.sheen * 0.35 * luminance(s.sheenColor) + 1e-4; }\n  let sum = max(wDiff + wTrans + wSpec + wCoat + wSheen, 1e-6);\n  var lp: LobeProbs;\n  lp.diff = wDiff / sum;\n  lp.spec = wSpec / sum;\n  lp.coat = wCoat / sum;\n  lp.sheen = wSheen / sum;\n  lp.trans = wTrans / sum;\n  return lp;\n}\n\nfn opaqueBsdfPdf(s: Surface, wiIn: vec3f) -> f32 {\n  let wi = normalize(wiIn);\n  let lp = lobeProbs(s);\n  if (!sameSide(s, wi)) {\n    let cosT = abs(dot(s.N, wi)) + 1e-5;\n    return lp.trans * cosT * INV_PI;\n  }\n  var Nsh = s.N;\n  var NoL = dot(Nsh, wi);\n  if (NoL <= 0.0) {\n    Nsh = s.geomN;\n    NoL = dot(Nsh, wi);\n    if (NoL <= 0.0) {\n      return 0.0;\n    }\n  }\n  let wo = s.V;\n  let H = normalize(wi + wo);\n  let NoH = max(dot(Nsh, H), 0.0);\n  let VoH = max(dot(wo, H), 1e-4);\n  let alphas = anisotropicAlphas(s);\n  let D = D_GGX_Aniso(dot(s.T, H), dot(s.B, H), NoH, alphas.x, alphas.y);\n  let pdfSpec = D * NoH / max(4.0 * VoH, 1e-5);\n  var pdfCoat: f32 = 0.0;\n  if (s.clearcoat > 0.0) {\n    let ac = alphaFromRoughness(s.clearcoatRoughness);\n    pdfCoat = D_GGX(NoH, ac) * NoH / max(4.0 * VoH, 1e-5);\n  }\n  let pdfCos = NoL * INV_PI;\n  return lp.diff * pdfCos + lp.spec * pdfSpec + lp.coat * pdfCoat + lp.sheen * pdfCos;\n}\n\nfn finalizeOpaqueSample(s: Surface, wi: vec3f) -> BSDFSample {\n  let f = evalOpaqueBsdf(s, wi);\n  let pdf = opaqueBsdfPdf(s, wi);\n  let Nsh = effectiveShadingN(s, wi);\n  let cosL = abs(dot(Nsh, wi));\n  var w = vec3f(0.0);\n  var ok = false;\n  if (pdf > 1e-7 && cosL > 1e-6) {\n    w = f * (cosL / pdf);\n    let m = maxComponent3(w);\n    ok = (m <= 1e12) && (w.x >= 0.0) && (w.y >= 0.0) && (w.z >= 0.0);\n    if (!ok) {\n      w = vec3f(0.0);\n    }\n  }\n  return BSDFSample(wi, w, pdf, ok);\n}\n\nfn sampleOpaqueBsdf(s: Surface, rng: ptr<function, Rng>) -> BSDFSample {\n  let lp = lobeProbs(s);\n  let r = rngFloat(rng);\n  let onb = buildONB(s.N);\n  var acc = lp.diff;\n  if (r < acc) {\n    let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n    return finalizeOpaqueSample(s, safeNormalize(onb * local, s.N));\n  }\n  acc = acc + lp.spec;\n  if (r < acc) {\n    let alphas = anisotropicAlphas(s);\n    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n    let hl = normalize(vec3f(alphas.x * h0.x, alphas.y * h0.y, max(h0.z, 1e-5)));\n    let H = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);\n    let wi = normalize(reflect(-s.V, H));\n    if (dot(wi, s.N) <= 0.0) {\n      return BSDFSample(wi, vec3f(0.0), 0.0, false);\n    }\n    return finalizeOpaqueSample(s, wi);\n  }\n  acc = acc + lp.coat;\n  if (r < acc) {\n    let ac = alphaFromRoughness(s.clearcoatRoughness);\n    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n    let hl = normalize(vec3f(ac * h0.x, ac * h0.y, max(h0.z, 1e-5)));\n    let H = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);\n    let wi = normalize(reflect(-s.V, H));\n    if (dot(wi, s.N) <= 0.0) {\n      return BSDFSample(wi, vec3f(0.0), 0.0, false);\n    }\n    return finalizeOpaqueSample(s, wi);\n  }\n  acc = acc + lp.sheen;\n  if (r < acc) {\n    let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n    return finalizeOpaqueSample(s, safeNormalize(onb * local, s.N));\n  }\n  // 薄片透射瓣（另一側）\n  let local = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n  let wi = safeNormalize(onb * vec3f(local.x, local.y, -local.z), -s.N);\n  return finalizeOpaqueSample(s, wi);\n}\n\n// ---------------- 介電介面（玻璃 / 水 / 晶體） ----------------\n\nfn sampleDielectric(s: Surface, entering: bool, iorEff: f32, rng: ptr<function, Rng>) -> GlassSample {\n  var h = s.N;\n  let alpha = alphaFromRoughness(s.roughness);\n  if (s.roughness > 0.04) {\n    let h0 = sampleCosineHemisphere(rngFloat(rng), rngFloat(rng));\n    let hl = normalize(vec3f(alpha * h0.x, alpha * h0.y, max(h0.z, 1e-4)));\n    h = normalize(s.T * hl.x + s.B * hl.y + s.N * hl.z);\n  }\n  let wo = s.V;\n  let cosI = dot(wo, h);\n  if (cosI <= 1e-5) {\n    let d = normalize(reflect(-wo, s.N));\n    return GlassSample(d, vec3f(1.0), false, false);\n  }\n  let etaI = select(iorEff, 1.0, entering);\n  let etaT = select(1.0, iorEff, entering);\n  let F = fresnelDielectric(cosI, etaI, etaT);\n  let r = rngFloat(rng);\n  if (r < F) {\n    let d = normalize(reflect(-wo, h));\n    // 分支機率已等於 Fresnel 反射率 F → 權重為 1（否則期望值變成 F²）\n    return GlassSample(d, vec3f(1.0), false, false);\n  }\n  let eta = etaI / etaT;\n  let k = 1.0 - eta * eta * (1.0 - cosI * cosI);\n  if (k < 0.0) {\n    let d = normalize(reflect(-wo, h));\n    return GlassSample(d, vec3f(1.0), false, true);\n  }\n  let I = -wo;\n  let d = normalize(eta * I + (eta * cosI - sqrt(k)) * h);\n  return GlassSample(d, vec3f(1.0), true, false);\n}\n\n// Beer-Lambert 介質吸收係數 σ = -ln(attenuationColor) / attenuationDistance\nfn absorptionSigma(attenuationColor: vec3f, attenuationDistance: f32) -> vec3f {\n  if (attenuationDistance <= 0.0) {\n    return vec3f(0.0);\n  }\n  let c = clamp(attenuationColor, vec3f(0.001), vec3f(1.0));\n  return -log(c) / attenuationDistance;\n}\n\nfn beerLambertTransmittance(sigma: vec3f, distance: f32) -> vec3f {\n  return exp(-sigma * max(distance, 0.0));\n}\n",
  "bvh.wgsl": "// PrismRT bvh.wgsl — 平坦堆疊無遞迴 TLAS/BLAS 走訪、Möller–Trumbore、風場射線位移、陰影穿透\n// 依賴全域（由 pathtrace.wgsl 宣告）：vertices / triIndices / blasNodes / tlasNodes / instances / materials / emissiveTris / params / camera\n\nstruct BlasHit {\n  t: f32,\n  triId: u32,\n  u: f32,\n  v: f32,\n  hit: bool,\n};\n\nstruct VertexSample {\n  pos: vec3f,\n  normal: vec3f,\n  tangent: vec4f,\n  uv: vec2f,\n  curvature: f32,\n};\n\nfn makeInvDir(d: vec3f) -> vec3f {\n  return vec3f(\n    select(1.0 / d.x, 1e30, abs(d.x) < 1e-12),\n    select(1.0 / d.y, 1e30, abs(d.y) < 1e-12),\n    select(1.0 / d.z, 1e30, abs(d.z) < 1e-12)\n  );\n}\n\nfn intersectAABB(bmin: vec3f, bmax: vec3f, ro: vec3f, invD: vec3f, tMin: f32, tMax: f32) -> bool {\n  let t0 = (bmin - ro) * invD;\n  let t1 = (bmax - ro) * invD;\n  let tsmall = min(t0, t1);\n  let tbig = max(t0, t1);\n  let tn = max(max(tsmall.x, tsmall.y), max(tsmall.z, tMin));\n  let tf = min(min(tbig.x, tbig.y), min(tbig.z, tMax));\n  return tn <= tf;\n}\n\nfn intersectTriangle(ro: vec3f, rd: vec3f, v0: vec3f, v1: vec3f, v2: vec3f, tMin: f32, tMax: f32) -> vec4f {\n  let e1 = v1 - v0;\n  let e2 = v2 - v0;\n  let p = cross(rd, e2);\n  let det = dot(e1, p);\n  if (abs(det) < 1e-12) {\n    return vec4f(0.0, 0.0, 0.0, 0.0);\n  }\n  let invDet = 1.0 / det;\n  let tv = ro - v0;\n  let u = dot(tv, p) * invDet;\n  if (u < 0.0 || u > 1.0) {\n    return vec4f(0.0, 0.0, 0.0, 0.0);\n  }\n  let q = cross(tv, e1);\n  let v = dot(rd, q) * invDet;\n  if (v < 0.0 || u + v > 1.0) {\n    return vec4f(0.0, 0.0, 0.0, 0.0);\n  }\n  let t = dot(e2, q) * invDet;\n  if (t < tMin || t > tMax) {\n    return vec4f(0.0, 0.0, 0.0, 0.0);\n  }\n  return vec4f(t, u, v, 1.0);\n}\n\nfn triVertex(triId: u32, corner: u32) -> vec3f {\n  let vi = triIndices[triId * 3u + corner];\n  return vertices[vi].pos.xyz;\n}\n\nfn windOffset(seed: u32, time: f32) -> vec3f {\n  let strength = params.wind.x;\n  if (strength <= 0.0) {\n    return vec3f(0.0);\n  }\n  let speed = max(params.wind.y, 0.01);\n  let turb = params.wind.z;\n  let phi = f32(pcgHash(seed * 7919u + 13u) >> 8u) * (1.0 / 16777216.0) * TWO_PI;\n  let amp = strength * (0.6 + 0.4 * sin(phi * 5.1 + time * turb));\n  let a = sin(time * speed + phi) * amp;\n  let b = 0.35 * sin(time * speed * 1.7 + phi * 1.3) * amp;\n  let c = cos(time * speed * 0.8 + phi * 0.7) * amp;\n  return vec3f(a, b, c);\n}\n\nfn traceBlas(rootIndex: u32, roLocal: vec3f, rdLocal: vec3f, invDLocal: vec3f, tMin: f32, tMaxIn: f32) -> BlasHit {\n  var hit: BlasHit;\n  hit.t = tMaxIn;\n  hit.triId = 0u;\n  hit.u = 0.0;\n  hit.v = 0.0;\n  hit.hit = false;\n  var stack: array<u32, 64>;\n  var sp: i32 = 0;\n  stack[0] = rootIndex;\n  sp = 1;\n  loop {\n    if (sp <= 0) {\n      break;\n    }\n    sp = sp - 1;\n    let nodeIdx = stack[sp];\n    let node = blasNodes[nodeIdx];\n    if (!intersectAABB(node.bmin, node.bmax, roLocal, invDLocal, tMin, hit.t)) {\n      continue;\n    }\n    if (node.count > 0u) {\n      let first = node.leftFirst;\n      for (var i = 0u; i < node.count; i = i + 1u) {\n        let triId = first + i;\n        let v0 = triVertex(triId, 0u);\n        let v1 = triVertex(triId, 1u);\n        let v2 = triVertex(triId, 2u);\n        let res = intersectTriangle(roLocal, rdLocal, v0, v1, v2, tMin, hit.t);\n        if (res.w > 0.5) {\n          hit.t = res.x;\n          hit.u = res.y;\n          hit.v = res.z;\n          hit.triId = triId;\n          hit.hit = true;\n        }\n      }\n    } else {\n      let left = node.leftFirst;\n      if (sp < 62) {\n        stack[sp] = left;\n        sp = sp + 1;\n        stack[sp] = left + 1u;\n        sp = sp + 1;\n      }\n    }\n  }\n  return hit;\n}\n\nfn traceClosest(origin: vec3f, dir: vec3f, tMin: f32, tMax: f32, skipInstance: u32) -> HitInfo {\n  var best: HitInfo;\n  best.t = tMax;\n  best.triId = 0u;\n  best.instanceId = 0u;\n  best.u = 0.0;\n  best.v = 0.0;\n  best.hit = false;\n  let invDWorld = makeInvDir(dir);\n  let time = camera.lens.z;\n  var stack: array<u32, 64>;\n  var sp: i32 = 0;\n  stack[0] = 0u;\n  sp = 1;\n  loop {\n    if (sp <= 0) {\n      break;\n    }\n    sp = sp - 1;\n    let nodeIdx = stack[sp];\n    let node = tlasNodes[nodeIdx];\n    if (!intersectAABB(node.bmin, node.bmax, origin, invDWorld, tMin, best.t)) {\n      continue;\n    }\n    if (node.count > 0u) {\n      let first = node.leftFirst;\n      for (var i = 0u; i < node.count; i = i + 1u) {\n        let instId = first + i;\n        if (instId == skipInstance) {\n          continue;\n        }\n        let inst = instances[instId];\n        let flags = inst.instMeta.z;\n        var roL = vec3f(\n          dot(inst.w2l0.xyz, origin) + inst.w2l0.w,\n          dot(inst.w2l1.xyz, origin) + inst.w2l1.w,\n          dot(inst.w2l2.xyz, origin) + inst.w2l2.w\n        );\n        let rdL = vec3f(\n          dot(inst.w2l0.xyz, dir),\n          dot(inst.w2l1.xyz, dir),\n          dot(inst.w2l2.xyz, dir)\n        );\n        if ((flags & 1u) != 0u) {\n          // 世界空間風位移換回 local：roL − W⁻¹·dW（w2l0..2 為 W⁻¹ 的列）\n          let dW = windOffset(inst.instMeta.w, time);\n          roL = roL - vec3f(\n            dot(inst.w2l0.xyz, dW),\n            dot(inst.w2l1.xyz, dW),\n            dot(inst.w2l2.xyz, dW)\n          );\n        }\n        let invDL = makeInvDir(rdL);\n        let bh = traceBlas(inst.instMeta.y, roL, rdL, invDL, tMin, best.t);\n        if (bh.hit && bh.t < best.t) {\n          best.t = bh.t;\n          best.triId = bh.triId;\n          best.instanceId = instId;\n          best.u = bh.u;\n          best.v = bh.v;\n          best.hit = true;\n        }\n      }\n    } else {\n      let left = node.leftFirst;\n      if (sp < 62) {\n        stack[sp] = left;\n        sp = sp + 1;\n        stack[sp] = left + 1u;\n        sp = sp + 1;\n      }\n    }\n  }\n  return best;\n}\n\n// ---------------- 介質霧 slab 穿透率 ----------------\n\n// 介質霧水平 slab：射線段 [0, tMax] 與 y in [misc.y, misc.z] 的交集（x = 進入 t, y = 離開 t；無交集時 y < x）\nfn mediumSlabSpan(o: vec3f, d: vec3f, tMax: f32) -> vec2f {\n  let yMin = params.misc.y;\n  let yMax = params.misc.z;\n  if (abs(d.y) < 1e-6) {\n    if (o.y < yMin || o.y > yMax) {\n      return vec2f(1.0, 0.0);\n    }\n    return vec2f(0.0, max(tMax, 0.0));\n  }\n  let t0 = (yMin - o.y) / d.y;\n  let t1 = (yMax - o.y) / d.y;\n  let ta = max(min(t0, t1), 0.0);\n  let tb = min(max(t0, t1), max(tMax, 0.0));\n  if (tb <= ta) {\n    return vec2f(1.0, 0.0);\n  }\n  return vec2f(ta, tb);\n}\n\n// M17：異質介質霧 — σ(p) = σ_t · (1 − amount + amount · noise(p·scale))（noise 取 3D 體噪聲 R 通道）\nfn fogNoiseAmount() -> f32 {\n  return clamp(params.fogNoise.x, 0.0, 1.0);\n}\n\nfn fogNoiseScale() -> f32 {\n  return max(params.fogNoise.y, 1e-3);\n}\n\nfn fogLocalDensity(p: vec3f) -> f32 {\n  let amt = fogNoiseAmount();\n  if (amt <= 0.0) {\n    return 1.0;\n  }\n  let n = textureSampleLevel(noiseTex, noiseSampler, p * fogNoiseScale(), 0.0).r;\n  return 1.0 - amt + amt * clamp(n, 0.0, 1.0);\n}\n\nfn mediumTransmittance(o: vec3f, d: vec3f, tMax: f32) -> vec3f {\n  if ((params.flags.x & 16u) == 0u || params.misc.x <= 0.0) {\n    return vec3f(1.0);\n  }\n  let span = mediumSlabSpan(o, d, tMax);\n  let slabLen = max(span.y - span.x, 0.0);\n  if (fogNoiseAmount() <= 0.0) {\n    return vec3f(exp(-max(params.misc.x, 0.0) * slabLen));\n  }\n  // M17：固定 12 步中點數值積分（確定性；只用於異質霧，均勻霧仍走解析式）\n  let ds = slabLen / 12.0;\n  var integral = 0.0;\n  for (var i = 0; i < 12; i = i + 1) {\n    let tMid = span.x + (f32(i) + 0.5) * ds;\n    integral += fogLocalDensity(o + d * tMid) * ds;\n  }\n  return vec3f(exp(-max(params.misc.x, 0.0) * integral));\n}\n\n// 陰影射線：回傳穿透率（1=無遮擋；玻璃/薄片依材質部分穿透，最多 16 次穿透事件）\nfn traceShadowCore(origin: vec3f, dir: vec3f, maxDist: f32) -> vec3f {\n  var trans = vec3f(1.0);\n  var tCur: f32 = 1e-5;\n  var skipInst: u32 = 0xFFFFFFFFu;\n  for (var bounce = 0u; bounce < 16u; bounce = bounce + 1u) {\n    let h = traceClosest(origin, dir, tCur, maxDist, skipInst);\n    if (!h.hit) {\n      return trans;\n    }\n    skipInst = 0xFFFFFFFFu;\n    let inst = instances[h.instanceId];\n    let mat = materials[inst.instMeta.x];\n    let tr = clamp(mat.coat.w, 0.0, 1.0);\n    let thin = clamp(mat.weather2.w, 0.0, 1.0);\n    let op = clamp(mat.baseColor.w, 0.0, 1.0);\n    if (tr <= 0.01 && thin <= 0.01) {\n      if (op >= 0.999) {\n        return vec3f(0.0);\n      }\n      // 隨機覆蓋語意：未被不透明層覆蓋的比例 (1 − opacity) 讓光穿透\n      trans = trans * (1.0 - op);\n      if (maxComponent3(trans) < 0.01) {\n        return trans;\n      }\n      tCur = h.t + max(2e-4, h.t * 1e-4);\n      if (tCur >= maxDist) {\n        return trans;\n      }\n      continue;\n    }\n    let block = clamp(1.0 - tr - thin, 0.0, 1.0);\n    let thick = select(0.05, mat.aniso.z, mat.aniso.z > 0.0);\n    let sigma = absorptionSigma(mat.attenuationColor.rgb, mat.attenuationColor.w);\n    let absorb = mix(vec3f(1.0), exp(-sigma * thick), tr);\n    let thinTint = mix(vec3f(1.0), mat.translucency.rgb * mix(vec3f(1.0), mat.baseColor.rgb, 0.5) * 1.4, thin);\n    let glassT = vec3f(1.0 - block) * absorb * thinTint;\n    trans = trans * mix(vec3f(1.0), glassT, op);\n    if (maxComponent3(trans) < 0.01) {\n      return trans;\n    }\n    // 薄片玻璃（thickness > 0）視為單一介面：吸收只算一次，跳過同一實例的背面\n    if (mat.aniso.z > 0.0 && tr > 0.01) {\n      skipInst = h.instanceId;\n    }\n    tCur = h.t + max(2e-4, h.t * 1e-4);\n    if (tCur >= maxDist) {\n      return trans;\n    }\n  }\n  return trans;\n}\n\n// 對外陰影穿透率：幾何穿透率 × 介質霧解析穿透率（見 AGENTS.md §7）\nfn traceShadow(origin: vec3f, dir: vec3f, maxDist: f32) -> vec3f {\n  return traceShadowCore(origin, dir, maxDist) * mediumTransmittance(origin, dir, maxDist);\n}\n\nfn sampleHitVertex(triId: u32, u: f32, v: f32) -> VertexSample {\n  let w = 1.0 - u - v;\n  let ia = triIndices[triId * 3u];\n  let ib = triIndices[triId * 3u + 1u];\n  let ic = triIndices[triId * 3u + 2u];\n  let a = vertices[ia];\n  let b = vertices[ib];\n  let c = vertices[ic];\n  var out: VertexSample;\n  out.pos = a.pos.xyz * w + b.pos.xyz * u + c.pos.xyz * v;\n  out.normal = normalize(a.normal.xyz * w + b.normal.xyz * u + c.normal.xyz * v);\n  let txyz = a.tangent.xyz * w + b.tangent.xyz * u + c.tangent.xyz * v;\n  let tl = length(txyz);\n  let handVal = a.tangent.w * w + b.tangent.w * u + c.tangent.w * v;\n  out.tangent = vec4f(txyz / max(tl, 1e-8), select(-1.0, 1.0, handVal >= 0.0));\n  out.uv = a.uv.xy * w + b.uv.xy * u + c.uv.xy * v;\n  out.curvature = a.normal.w * w + b.normal.w * u + c.normal.w * v;\n  return out;\n}\n\n// 距離自適應射線偏移（1 cm 微距到 1 km 遠景）\nfn rayEps(p: vec3f, t: f32) -> f32 {\n  return max(1e-5, (abs(p.x) + abs(p.y) + abs(p.z) + t) * 2e-6);\n}\n\n// 發光三角形取樣（回傳選中的索引與 pdf，失敗回傳 -1）\nfn sampleEmissiveIndex(u: f32, count: u32) -> i32 {\n  if (count == 0u) {\n    return -1;\n  }\n  var lo: u32 = 0u;\n  var hi: u32 = count - 1u;\n  if (u >= emissiveTris[hi].p1.w) {\n    return i32(hi);\n  }\n  for (var i = 0u; i < 16u; i = i + 1u) {\n    if (lo >= hi) {\n      break;\n    }\n    let mid = (lo + hi) >> 1u;\n    if (emissiveTris[mid].p1.w < u) {\n      lo = mid + 1u;\n    } else {\n      hi = mid;\n    }\n  }\n  return i32(lo);\n}\n",
  "common.wgsl": "// PrismRT common.wgsl — 共用結構（與 AGENTS.md §4 對應）、PRNG、採樣、Atlas、色調映射、天空、相機射線\n// 注意：所有 GPU 結構欄位顺序、型別、對齊必須與 AGENTS.md §4 及 gpu_buffer.js 完全一致。\n\nconst PI: f32 = 3.141592653589793;\nconst INV_PI: f32 = 0.3183098861837907;\nconst TWO_PI: f32 = 6.283185307179586;\nconst EPS: f32 = 1e-6;\nconst SKY_SCALE: f32 = 40.0;\nconst ATLAS_MAX_LEVEL: i32 = 7;     // M12：atlas mip 上限（與 texture_atlas.js 的 ATLAS_MAX_MIP_LEVELS 一致）\n\n// ---------------- GPU 結構（storage / uniform） ----------------\n\nstruct Vertex {            // 64 bytes\n  pos: vec4f,              // xyz, w=1\n  normal: vec4f,           // xyz, w=curvature\n  tangent: vec4f,          // xyz, w=handedness\n  uv: vec4f,               // u, v, 0, 0\n};\n\nstruct BVHNode {           // 32 bytes\n  bmin: vec3f,             // offset 0\n  leftFirst: u32,          // offset 12\n  bmax: vec3f,             // offset 16\n  count: u32,              // offset 28\n};\n\nstruct Instance {          // 128 bytes\n  l2w0: vec4f,             // offset 0\n  l2w1: vec4f,             // offset 16\n  l2w2: vec4f,             // offset 32\n  w2l0: vec4f,             // offset 48\n  w2l1: vec4f,             // offset 64\n  w2l2: vec4f,             // offset 80\n  instMeta: vec4u,             // offset 96: materialId, blasRootNode, flags, seed\n  spare: vec4f,            // offset 112\n};\n\nstruct Material {          // 320 bytes\n  baseColor: vec4f,        // 0   rgb, opacity\n  emissive: vec4f,         // 16  rgb, strength\n  attenuationColor: vec4f, // 32  rgb, attenuationDistance\n  sheenColor: vec4f,       // 48  rgb, sheenRoughness\n  subsurfaceColor: vec4f,  // 64  rgb, subsurface\n  pbr: vec4f,              // 80  metallic, roughness, ior, normalScale\n  coat: vec4f,             // 96  clearcoat, clearcoatRoughness, sheen, transmission\n  aniso: vec4f,            // 112 anisotropy, anisotropyRotation, thickness, dispersion\n  micro: vec4f,            // 128 microBump, proceduralScale, proceduralDetail, proceduralStrength\n  weathering: vec4f,       // 144 cavity, edgeWear, edgeWearWidth, bottomWet\n  weather2: vec4f,         // 160 wetHeight, scratches, dirt, translucency\n  albedoRect: vec4f,       // 176\n  normalRect: vec4f,       // 192\n  ormRect: vec4f,          // 208\n  emissiveRect: vec4f,     // 224\n  uvParams: vec4f,         // 240 uvScale.xy, uvOffset.xy\n  translucency: vec4f,     // 256 translucencyColor.rgb, roughnessVariation\n  flags: vec4u,            // 272 proceduralId, texFlags, flags, seed\n  reserved0: vec4f,        // 288\n  reserved1: vec4f,        // 304\n};\n\nstruct Light {             // 64 bytes\n  position: vec3f,         // 0\n  lightType: u32,          // 12: 0 directional, 1 point, 2 spot\n  direction: vec3f,        // 16 光行進方向\n  range: f32,              // 28 0=無限\n  color: vec4f,            // 32 rgb 已乘強度\n  params: vec4f,           // 48 cosOuter, cosInner, sourceRadius, enabled\n};\n\nstruct EmissiveTri {       // 64 bytes\n  p0: vec4f,               // xyz, area\n  p1: vec4f,               // xyz, cdf\n  p2: vec4f,               // xyz, pad\n  emission: vec4f,         // rgb, pad\n};\n\nstruct CameraUBO {         // 128 bytes\n  camPos: vec3f,           // 0\n  tanHalfFovY: f32,        // 12\n  camRight: vec3f,         // 16\n  aspect: f32,             // 28\n  camUp: vec3f,            // 32\n  near: f32,               // 44\n  camForward: vec3f,       // 48\n  far: f32,                // 60\n  lens: vec4f,             // 64 apertureRadius, focusDistance, time, pad\n  resolution: vec4f,       // 80 internalW, internalH, 1/W, 1/H\n  reserved0: vec4f,        // 96\n  reserved1: vec4f,        // 112\n};\n\nstruct FrameParams {       // 256 bytes\n  info: vec4u,             // 0   sampleIndex, maxBounces, lightCount, emissiveCount\n  flags: vec4u,            // 16  flags, seed, rrStartBounce, pad\n  clamp: vec4f,            // 32  clampIndirect, clampRadiance, rrFactor, pad\n  skySun: vec4f,           // 48  dirToSun.xyz, sunAngularRadiusDeg\n  skyParams: vec4f,        // 64  rayleigh, mie, mieG, intensity\n  skyGround: vec4f,        // 80  groundColor.rgb, horizonBlend\n  wind: vec4f,             // 96  strength, speed, turbulence, pad\n  water: vec4f,            // 112 rippleScale, rippleStrength, time, pad\n  viewport: vec4f,         // 128 internalW, internalH, canvasW, canvasH\n  emissive: vec4f,         // 144 totalArea, selectionProb, pad, pad\n  misc: vec4f,             // 160 fogDensity, fogHeightMin, fogHeightMax, fogAnisotropy\n  fogAlbedo: vec4f,        // 176 fogAlbedoColor.rgb, pad\n  skyClouds: vec4f,        // 192 coverage, density, scale, speed\n  skyStars: vec4f,         // 208 intensity, density, twinkle, pad\n  envParams: vec4f,        // 224 M12 IBL：faceSize, mipCount, intensity, pad\n  fogNoise: vec4f,         // 240 M17 異質霧：noiseAmount, noiseScale, pad, pad\n};\n\nstruct ShadowUBO {         // 64 bytes\n  right: vec3f,            // 0\n  halfExtent: f32,         // 12\n  up: vec3f,               // 16\n  pad0: f32,               // 28\n  dir: vec3f,              // 32 光行進方向\n  near: f32,               // 44\n  origin: vec3f,           // 48\n  far: f32,                // 60\n};\n\nstruct DenoiseParams {     // 64 bytes\n  info: vec4u,             // 0  iteration, iterationCount, stepSize, pad\n  res: vec4f,              // 16 width, height, 1/width, 1/height\n  sigmas: vec4f,           // 32 sigmaNormal, sigmaDepth, sigmaAlbedo, pad\n  mix: vec4f,              // 48 finalMix, pad, pad, pad\n};\n\nstruct BlitParams {        // 64 bytes\n  resolution: vec4f,       // 0  srcW, srcH, dstW, dstH\n  output: vec4f,           // 16 exposure, tonemapMode, bloomStrength (0 = off), pad\n  reserved0: vec4f,        // 32 flareStrength, flareW, flareH, pad\n  reserved1: vec4f,        // 48\n};\n\nstruct BloomParams {       // 64 bytes\n  res: vec4f,              // 0  srcW, srcH, dstW, dstH\n  params: vec4f,           // 16 mode (0 extract, 1 H blur, 2 V blur), threshold, spread, pad\n  reserved0: vec4f,        // 32\n  reserved1: vec4f,        // 48\n};\n\nstruct FlareParams {       // 64 bytes\n  res: vec4f,              // 0  srcW, srcH, dstW, dstH（目標為半解析度）\n  params: vec4f,           // 16 threshold, length, sharpness, halo\n  dir: vec4f,              // 32 rotation(rad), arms, pad, pad\n  color: vec4f,            // 48 tint.rgb, pad\n};\n\nstruct SpotShadowUBO {     // 256 bytes（4×mat4x4f，依 shadowLayer 0..3 索引；不可用 array<mat4x4f,4>）\n  m0: mat4x4f,\n  m1: mat4x4f,\n  m2: mat4x4f,\n  m3: mat4x4f,\n};\n\nstruct SpotLayerUBO {      // 16 bytes\n  layer: vec4u,            // x = 當前 spot 陰影 pass 層索引\n};\n\nstruct SSAOParams {        // 64 bytes\n  res: vec4f,              // 0  width, height, 1/width, 1/height\n  params: vec4f,           // 16 radius, bias, power, intensity\n  reserved0: vec4f,        // 32\n  reserved1: vec4f,        // 48\n};\n\n// ---------------- 執行期結構 ----------------\n\nstruct Rng {\n  state: u32,\n};\n\nstruct HitInfo {\n  t: f32,\n  triId: u32,\n  instanceId: u32,\n  u: f32,\n  v: f32,\n  hit: bool,\n};\n\nstruct ProcSample {\n  albedoMul: vec3f,\n  height: f32,\n  roughnessAdd: f32,\n  ao: f32,\n};\n\nstruct LensSample {\n  origin: vec3f,\n  dir: vec3f,\n};\n\nstruct Surface {\n  pos: vec3f,\n  geomN: vec3f,\n  guideN: vec3f, // 降噪導引法線（含 normal map，不含 microBump／水面波紋）\n  N: vec3f,\n  T: vec3f,\n  B: vec3f,\n  V: vec3f,\n  albedo: vec3f,\n  metallic: f32,\n  roughness: f32,\n  ior: f32,\n  anisotropy: f32,\n  clearcoat: f32,\n  clearcoatRoughness: f32,\n  sheen: f32,\n  sheenRoughness: f32,\n  sheenColor: vec3f,\n  transmission: f32,\n  thickness: f32,\n  dispersion: f32,\n  attenuationColor: vec3f,\n  attenuationDistance: f32,\n  subsurface: f32,\n  subsurfaceColor: vec3f,\n  translucency: f32,\n  translucencyColor: vec3f,\n  emissive: vec3f,\n  ao: f32,\n  materialId: u32,\n  seed: u32,\n  opacity: f32,\n  waterSurface: f32,\n};\n\n// ---------------- 基本工具 ----------------\n\nfn sqr(x: f32) -> f32 { return x * x; }\n\nfn pow5(x: f32) -> f32 {\n  let x2 = x * x;\n  return x2 * x2 * x;\n}\n\nfn luminance(c: vec3f) -> f32 {\n  return dot(c, vec3f(0.2126, 0.7152, 0.0722));\n}\n\nfn safeNormalize(v: vec3f, fallback: vec3f) -> vec3f {\n  let l2 = dot(v, v);\n  if (l2 > 1e-20) {\n    return v * inverseSqrt(l2);\n  }\n  return fallback;\n}\n\nfn srgbToLinear(c: vec3f) -> vec3f {\n  let lo = c / 12.92;\n  let hi = pow((c + vec3f(0.055)) / 1.055, vec3f(2.4));\n  return select(hi, lo, c <= vec3f(0.04045));\n}\n\nfn linearToSrgb(cIn: vec3f) -> vec3f {\n  let c = clamp(cIn, vec3f(0.0), vec3f(1.0));\n  let lo = c * 12.92;\n  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - vec3f(0.055);\n  return select(hi, lo, c <= vec3f(0.0031308));\n}\n\nfn sanitizeColor(c: vec3f) -> vec3f {\n  if (c.r >= 0.0 && c.g >= 0.0 && c.b >= 0.0 && c.r <= 1e20 && c.g <= 1e20 && c.b <= 1e20) {\n    return c;\n  }\n  return vec3f(0.0);\n}\n\nfn sanitizeScalar(x: f32, fallback: f32) -> f32 {\n  if (x >= -1e20 && x <= 1e20) { return x; }\n  return fallback;\n}\n\nfn maxComponent3(v: vec3f) -> f32 {\n  return max(v.x, max(v.y, v.z));\n}\n\n// ---------------- PRNG（PCG） ----------------\n\nfn pcgHash(input: u32) -> u32 {\n  let state = input * 747796405u + 2891336453u;\n  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;\n  return (word >> 22u) ^ word;\n}\n\nfn rngInit(seed: u32) -> Rng {\n  var r = Rng(0u);\n  r.state = pcgHash(seed ^ 0x9e3779b9u);\n  return r;\n}\n\nfn rngNextU32(r: ptr<function, Rng>) -> u32 {\n  let s = (*r).state;\n  (*r).state = s * 747796405u + 2891336453u;\n  let word = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;\n  return (word >> 22u) ^ word;\n}\n\nfn rngFloat(r: ptr<function, Rng>) -> f32 {\n  return f32(rngNextU32(r) >> 8u) * (1.0 / 16777216.0);\n}\n\n// ---------------- 取樣工具 ----------------\n\n// 回傳 mat3x3f 的行向量為 (tangent, bitangent, normal)，乘上區域向量即得世界向量\nfn buildONB(n: vec3f) -> mat3x3f {\n  let s = select(-1.0, 1.0, n.z >= 0.0);\n  let a = -1.0 / (s + n.z);\n  let b = n.x * n.y * a;\n  let t = vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x);\n  let bt = vec3f(b, s + n.y * n.y * a, -n.y);\n  return mat3x3f(t, bt, n);\n}\n\nfn sampleCosineHemisphere(u1: f32, u2: f32) -> vec3f {\n  let r = sqrt(clamp(u1, 0.0, 1.0));\n  let phi = TWO_PI * u2;\n  let x = r * cos(phi);\n  let y = r * sin(phi);\n  let z = sqrt(max(0.0, 1.0 - u1));\n  return vec3f(x, y, z);\n}\n\nfn sampleUniformSphere(u1: f32, u2: f32) -> vec3f {\n  let z = 1.0 - 2.0 * u1;\n  let r = sqrt(max(0.0, 1.0 - z * z));\n  let phi = TWO_PI * u2;\n  return vec3f(r * cos(phi), r * sin(phi), z);\n}\n\nfn sampleUniformCone(u1: f32, u2: f32, cosMax: f32) -> vec3f {\n  let cosTheta = mix(1.0, cosMax, u1);\n  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));\n  let phi = TWO_PI * u2;\n  return vec3f(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);\n}\n\n// Shirley 同心圓盤取樣，回傳單位圓內 (x,y)\nfn sampleDisk(u1: f32, u2: f32) -> vec2f {\n  let a = 2.0 * u1 - 1.0;\n  let b = 2.0 * u2 - 1.0;\n  if (a == 0.0 && b == 0.0) {\n    return vec2f(0.0, 0.0);\n  }\n  var r: f32;\n  var theta: f32;\n  if (abs(a) > abs(b)) {\n    r = a;\n    theta = 0.7853981633974483 * (b / a);\n  } else {\n    r = b;\n    theta = 1.5707963267948966 - 0.7853981633974483 * (a / b);\n  }\n  return vec2f(r * cos(theta), r * sin(theta));\n}\n\nfn powerHeuristic(nf: f32, fg: f32) -> f32 {\n  let a = nf * nf;\n  let b = fg * fg;\n  return a / max(a + b, 1e-20);\n}\n\n// ---------------- Atlas 手動採樣（無 sampler、無跨 tile 滲色） ----------------\n\n/** M12：atlas 手動雙線性採樣；lod 指定 mip 層，rect 座標按級右移（textureLoad，不引 sampler） */\nfn atlasSample(tex: texture_2d<f32>, rect: vec4f, uvIn: vec2f, tile: bool, lod: i32) -> vec4f {\n  let baseDims = vec2f(textureDimensions(tex, 0));\n  let maxLod = i32(floor(log2(max(max(baseDims.x, baseDims.y), 1.0))));\n  let l = clamp(lod, 0, min(ATLAS_MAX_LEVEL, maxLod));\n  let shift = f32(1u << u32(l));\n  // rect 為 level-0 正規化座標；換到 mip 級時以 2^lod 右移，尺寸至少 1 texel\n  let lo = (rect.xy * baseDims) / shift;\n  let hi = (rect.zw * baseDims) / shift;\n  let size = max(hi - lo, vec2f(1.0));\n  var uvf = uvIn;\n  if (tile) {\n    uvf = fract(uvf);\n  } else {\n    uvf = clamp(uvf, vec2f(0.0), vec2f(1.0));\n  }\n  let x = uvf * size - vec2f(0.5);\n  let fl = floor(x);\n  let f = x - fl;\n  let i0 = vec2i(fl);\n  let maxI = max(vec2i(size) - vec2i(1, 1), vec2i(0, 0));\n  let base = vec2i(lo);\n  let i00 = clamp(i0, vec2i(0, 0), maxI);\n  let i10 = clamp(i0 + vec2i(1, 0), vec2i(0, 0), maxI);\n  let i01 = clamp(i0 + vec2i(0, 1), vec2i(0, 0), maxI);\n  let i11 = clamp(i0 + vec2i(1, 1), vec2i(0, 0), maxI);\n  let c00 = textureLoad(tex, base + i00, l);\n  let c10 = textureLoad(tex, base + i10, l);\n  let c01 = textureLoad(tex, base + i01, l);\n  let c11 = textureLoad(tex, base + i11, l);\n  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);\n}\n\n// ---------------- 色調映射 ----------------\n\nfn agxSigmoid(x: vec3f) -> vec3f {\n  let x2 = x * x;\n  let x4 = x2 * x2;\n  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;\n}\n\nfn agxTonemap(colorIn: vec3f) -> vec3f {\n  let inset = mat3x3f(\n    vec3f(0.856627153315983, 0.137318972929847, 0.11189821299995),\n    vec3f(0.0951212405381588, 0.761241990602591, 0.0767994186031903),\n    vec3f(0.0482516061458583, 0.101439036467562, 0.811302368396859)\n  );\n  let outset = mat3x3f(\n    vec3f(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),\n    vec3f(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),\n    vec3f(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405)\n  );\n  let minEv: f32 = -12.47393;\n  let maxEv: f32 = 4.026069;\n  var c = max(colorIn, vec3f(0.0));\n  c = inset * c;\n  c = clamp(log2(max(c, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv));\n  c = (c - vec3f(minEv)) / (maxEv - minEv);\n  c = agxSigmoid(c);\n  c = outset * c;\n  c = pow(max(c, vec3f(0.0)), vec3f(2.2));\n  return c;\n}\n\nfn neutralTonemap(colorIn: vec3f) -> vec3f {\n  var color = max(colorIn, vec3f(0.0));\n  let startCompression: f32 = 0.8 - 0.04;\n  let desaturation: f32 = 0.15;\n  let x = min(color.r, min(color.g, color.b));\n  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);\n  color = color - vec3f(offset);\n  let peak = max(color.r, max(color.g, color.b));\n  if (peak < startCompression) {\n    return color;\n  }\n  let d = 1.0 - startCompression;\n  let newPeak = 1.0 - d * d / (peak + d - startCompression);\n  color = color * (newPeak / peak);\n  let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);\n  return mix(color, vec3f(newPeak), vec3f(g));\n}\n\nfn applyTonemap(color: vec3f, mode: u32) -> vec3f {\n  if (mode == 1u) {\n    return neutralTonemap(color);\n  }\n  return agxTonemap(color);\n}\n",
  "denoise_atrous.wgsl": "// PrismRT denoise_atrous.wgsl — 多 Pass Edge-Stopping À-Trous 小波降噪（Albedo 解調 + 世界法線 / 線性深度 / Albedo 邊緣導引）\n// 組裝順序：common.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> dp: DenoiseParams;\n@group(0) @binding(1) var colorIn: texture_2d<f32>;\n@group(0) @binding(2) var gbufNormalDepth: texture_2d<f32>;\n@group(0) @binding(3) var gbufAlbedo: texture_2d<f32>;\n@group(0) @binding(4) var colorOut: texture_storage_2d<rgba32float, write>;\n@group(0) @binding(5) var rawAccum: texture_2d<f32>;\n\nfn b3Weight(i: i32) -> f32 {\n  let a = abs(i);\n  if (a == 0) { return 6.0 / 16.0; }\n  if (a == 1) { return 4.0 / 16.0; }\n  if (a == 2) { return 1.0 / 16.0; }\n  return 0.0;\n}\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let W = i32(dp.res.x);\n  let H = i32(dp.res.y);\n  let pix = vec2i(gid.xy);\n  if (pix.x >= W || pix.y >= H) {\n    return;\n  }\n\n  let color = textureLoad(colorIn, pix, 0).rgb;\n  let g0 = textureLoad(gbufNormalDepth, pix, 0);\n  let a0 = textureLoad(gbufAlbedo, pix, 0).rgb;\n  let n0 = safeNormalize(g0.xyz, vec3f(0.0, 0.0, 1.0));\n  let d0 = g0.w;\n\n  let lum0 = luminance(a0);\n  let modScale = max(a0, vec3f(0.03));\n  var centerDemod = color / modScale;\n  let centerDemodMax = maxComponent3(centerDemod);\n  centerDemod = clamp(centerDemod, vec3f(0.0), vec3f(1e4));\n\n  let sigmaN = max(dp.sigmas.x, 1.0);\n  let sigmaD = max(dp.sigmas.y, 1e-4);\n  let sigmaA = max(dp.sigmas.z, 1e-4);\n  let step = max(i32(dp.info.z), 1);\n\n  // 亮度邊緣權重尺度：中心 3x3 解調後亮度的局部標準差（跳過天空像素：gbuf 深度 >= 1e5）\n  let lum0demod = luminance(centerDemod);\n  var lumSum: f32 = 0.0;\n  var lumSqSum: f32 = 0.0;\n  var lumCount: f32 = 0.0;\n  for (var oy: i32 = -1; oy <= 1; oy = oy + 1) {\n    for (var ox: i32 = -1; ox <= 1; ox = ox + 1) {\n      let qv = clamp(pix + vec2i(ox, oy), vec2i(0, 0), vec2i(W - 1, H - 1));\n      let gv = textureLoad(gbufNormalDepth, qv, 0);\n      if (gv.w < 1e5) {\n        let av = textureLoad(gbufAlbedo, qv, 0).rgb;\n        let cv = textureLoad(colorIn, qv, 0).rgb;\n        let demodV = clamp(cv / max(av, vec3f(0.03)), vec3f(0.0), vec3f(1e4));\n        let lv = luminance(demodV);\n        lumSum = lumSum + lv;\n        lumSqSum = lumSqSum + lv * lv;\n        lumCount = lumCount + 1.0;\n      }\n    }\n  }\n  var stdLum: f32 = 0.0;\n  if (lumCount > 0.5) {\n    let meanLum = lumSum / lumCount;\n    let varLum = lumSqSum / lumCount - meanLum * meanLum;\n    stdLum = sqrt(max(varLum, 0.0));\n  }\n\n  var sumDemod = vec3f(0.0);\n  var sumW: f32 = 0.0;\n\n  for (var dy: i32 = -2; dy <= 2; dy = dy + 1) {\n    for (var dx: i32 = -2; dx <= 2; dx = dx + 1) {\n      let q = clamp(pix + vec2i(dx * step, dy * step), vec2i(0, 0), vec2i(W - 1, H - 1));\n      let k = b3Weight(dx) * b3Weight(dy);\n\n      let gq = textureLoad(gbufNormalDepth, q, 0);\n      let nq = safeNormalize(gq.xyz, vec3f(0.0, 0.0, 1.0));\n      let dq = gq.w;\n      let aq = textureLoad(gbufAlbedo, q, 0).rgb;\n\n      let cosN = clamp(dot(n0, nq), 0.0, 1.0);\n      let wN = pow(max(cosN, 1e-4), sigmaN);\n\n      // 相對深度差（線性深度；天空 = 1e6）\n      let depthDenom = max(d0, 0.05) * sigmaD + 1e-4;\n      let wD = exp(-abs(d0 - dq) / depthDenom);\n\n      // Albedo 邊緣導引：保留螺絲、磚縫、木紋、葉片輪廓\n      let dA = abs(aq - a0);\n      let maxDA = max(dA.r, max(dA.g, dA.b));\n      let lumDA = abs(luminance(aq) - lum0);\n      let wA = exp(-max(maxDA, lumDA * 1.5) / sigmaA);\n\n      let w = k * wN * wD * wA;\n      if (w > 1e-6) {\n        let cq = textureLoad(colorIn, q, 0).rgb;\n        let modQ = max(aq, vec3f(0.03));\n        let demodQ = clamp(cq / modQ, vec3f(0.0), vec3f(1e4));\n        // 亮度邊緣權重：以局部標準差自適應，保留陰影/光照邊緣同時平滑 Monte Carlo 雜訊\n        var wL: f32 = 1.0;\n        if (d0 < 1e5 && dq < 1e5) {\n          wL = exp(-abs(luminance(demodQ) - lum0demod) / max(1.25 * stdLum, 0.02));\n        }\n        let wFinal = w * wL;\n        if (wFinal > 1e-6) {\n          sumDemod = sumDemod + demodQ * wFinal;\n          sumW = sumW + wFinal;\n        }\n      }\n    }\n  }\n\n  var filteredDemod = centerDemod;\n  if (sumW > 1e-5) {\n    filteredDemod = sumDemod / sumW;\n  }\n  // 防止濾波把亮度異常放大（firefly 擴散防護）\n  let cap = max(centerDemodMax * 4.0, 4.0);\n  filteredDemod = min(filteredDemod, vec3f(cap));\n  filteredDemod = max(filteredDemod, vec3f(0.0));\n\n  let remod = sanitizeColor(filteredDemod * modScale);\n  let mixAmt = clamp(dp.mix.x, 0.0, 1.0);\n  var outColor = remod;\n  if (mixAmt > 0.0) {\n    let raw = textureLoad(rawAccum, pix, 0).rgb;\n    outColor = mix(remod, raw, mixAmt);\n  }\n  textureStore(colorOut, pix, vec4f(sanitizeColor(outColor), 1.0));\n}\n",
  "flare.wgsl": "// PrismRT flare.wgsl — 螢幕空間鏡頭星芒眩光（放射狀光條＋環形光暈，半解析度）\n// 組裝順序：common.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> fp: FlareParams;\n@group(0) @binding(1) var srcTex: texture_2d<f32>;\n@group(0) @binding(2) var dstOut: texture_storage_2d<rgba16float, write>;\n\nconst FLARE_STEPS: i32 = 24;\n\n// 一律 textureLoad；越界 clamp 至來源範圍\nfn flareLoad(p: vec2i, dims: vec2i) -> vec3f {\n  let q = clamp(p, vec2i(0, 0), dims - vec2i(1, 1));\n  return max(textureLoad(srcTex, q, 0).rgb, vec3f(0.0));\n}\n\n// 取亮部方向色： excess / lum · 原色，luma 為 max(r,g,b)\nfn brightColor(c: vec3f, threshold: f32) -> vec3f {\n  let lum = max(c.r, max(c.g, c.b));\n  let excess = max(lum - threshold, 0.0);\n  return c * (excess / max(lum, 1e-4));\n}\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let srcDims = vec2i(i32(fp.res.x), i32(fp.res.y));\n  let dstDims = vec2i(i32(fp.res.z), i32(fp.res.w));\n  let pix = vec2i(i32(gid.x), i32(gid.y));\n  if (pix.x >= dstDims.x || pix.y >= dstDims.y) {\n    return;\n  }\n\n  let threshold = max(fp.params.x, 0.0);\n  let length = clamp(fp.params.y, 0.0, 0.6);\n  let sharpness = fp.params.z;\n  let halo = clamp(fp.params.w, 0.0, 1.0);\n  let rotation = fp.dir.x;\n  var arms = i32(round(fp.dir.y));\n  arms = clamp(arms, 2, 12);\n  if ((arms % 2) != 0) {\n    arms = arms + 1;\n  }\n  let tint = max(fp.color.rgb, vec3f(0.0));\n\n  // 目標 texel → 來源 texel 座標（來源解析度 / 目標半解析度）\n  let ratio = fp.res.xy / max(fp.res.zw, vec2f(1.0));\n  let c = (vec2f(pix) + vec2f(0.5)) * ratio;\n  let maxDim = max(f32(dstDims.x), f32(dstDims.y));\n  let lengthPx = length * maxDim;\n\n  var result = vec3f(0.0);\n\n  // 放射狀星芒：每條臂沿 ±方向各取 FLARE_STEPS 步\n  if (lengthPx > 1.0) {\n    let stepLen = lengthPx / f32(FLARE_STEPS);\n    for (var k: i32 = 0; k < arms; k = k + 1) {\n      let theta = rotation + (f32(k) * PI) / f32(arms);\n      let dir = vec2f(cos(theta), sin(theta));\n      for (var s: i32 = 1; s <= FLARE_STEPS; s = s + 1) {\n        let r = f32(s) * stepLen;\n        let t = r / max(lengthPx, 1.0);\n        let fade = 1.0 - t;\n        let denom = max(1.0 + sharpness * t * 8.0, 1e-3);\n        let w = fade * fade / denom;\n        if (w <= 0.0) {\n          continue;\n        }\n        let offset = dir * r * ratio;\n        let a = flareLoad(vec2i(c + offset), srcDims);\n        let b = flareLoad(vec2i(c - offset), srcDims);\n        result = result + brightColor(a, threshold) * w * tint;\n        result = result + brightColor(b, threshold) * w * tint;\n      }\n    }\n  }\n\n  // 環形光暈：中心周圍 8 方向、半徑 0.02..0.06 · maxDim 的亮部\n  if (halo > 0.0) {\n    for (var d: i32 = 0; d < 8; d = d + 1) {\n      let fd = f32(d);\n      let theta = (fd / 8.0) * TWO_PI;\n      let dir = vec2f(cos(theta), sin(theta));\n      let r = (0.02 + 0.04 * (fd / 8.0)) * maxDim;\n      let s = flareLoad(vec2i(c + dir * r * ratio), srcDims);\n      result = result + brightColor(s, threshold) * halo;\n    }\n  }\n\n  let clean = clamp(sanitizeColor(result), vec3f(0.0), vec3f(60000.0));\n  textureStore(dstOut, pix, vec4f(clean, 1.0));\n}\n",
  "hybrid.wgsl": "// PrismRT hybrid.wgsl — 即時混合光柵模式：深度陰影貼圖 + 前向 PBR（共用 bsdf/procedural）+ HDR 輸出（共用 blit 色調映射）\n// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> camera: CameraUBO;\n@group(0) @binding(1) var<uniform> params: FrameParams;\n@group(0) @binding(2) var<storage, read> materials: array<Material>;\n@group(0) @binding(3) var<storage, read> lights: array<Light>;\n@group(0) @binding(4) var atlasAlbedo: texture_2d<f32>;\n@group(0) @binding(5) var atlasNormal: texture_2d<f32>;\n@group(0) @binding(6) var atlasOrm: texture_2d<f32>;\n@group(0) @binding(7) var noiseTex: texture_3d<f32>;\n@group(0) @binding(8) var noiseSampler: sampler;\n@group(0) @binding(9) var shadowMap: texture_depth_2d;\n@group(0) @binding(10) var shadowSampler: sampler_comparison;\n@group(0) @binding(11) var<uniform> shadow: ShadowUBO;\n@group(0) @binding(12) var<uniform> spotShadow: SpotShadowUBO;\n@group(0) @binding(13) var spotShadowMap: texture_depth_2d_array;\n@group(0) @binding(14) var<uniform> spotLayer: SpotLayerUBO;\n// M12：真 IBL 環境貼圖（unfilterable-float，一律 textureLoad / textureSampleLevel）\n@group(0) @binding(15) var envSpec: texture_2d<f32>;\n@group(0) @binding(16) var envIrr: texture_2d<f32>;\n@group(0) @binding(17) var envSampler: sampler;\n// M16：HDRI 環境圖（equirect，rgba16float；skyRadiance 於 hdriEnabled 時取樣）\n@group(0) @binding(18) var envHdrTex: texture_2d<f32>;\n@group(0) @binding(19) var envHdrSampler: sampler;\n\n// M12：導數必須在 uniform control flow 取得——fsMain 開頭寫入，atlasSampleAuto 僅讀取\nvar<private> gAtlasDdx: vec2f = vec2f(0.0);\nvar<private> gAtlasDdy: vec2f = vec2f(0.0);\n\n/** M12：僅 fragment 可用——由 uv 螢幕導數推導 lod 後呼叫 atlasSample（避免 vertex/compute 使用 dpdx） */\nfn atlasSampleAuto(tex: texture_2d<f32>, rect: vec4f, uvIn: vec2f, tile: bool) -> vec4f {\n  let dims = vec2f(textureDimensions(tex, 0));\n  let sz = max((rect.zw - rect.xy) * dims, vec2f(1.0));\n  let duv = max(length(gAtlasDdx), length(gAtlasDdy)) * max(sz.x, sz.y);\n  let lod = clamp(i32(floor(log2(max(duv, 1e-6)))), 0, ATLAS_MAX_LEVEL);\n  return atlasSample(tex, rect, uvIn, tile, lod);\n}\n\nstruct MainVSIn {\n  @location(0) pos: vec3f,\n  @location(1) nrmCurv: vec4f,\n  @location(2) tan: vec4f,\n  @location(3) uv: vec2f,\n  @location(4) m0: vec4f,\n  @location(5) m1: vec4f,\n  @location(6) m2: vec4f,\n  @location(7) w0: vec4f,\n  @location(8) w1: vec4f,\n  @location(9) w2: vec4f,\n  @location(10) instMeta: vec4u,\n};\n\nstruct MainVSOut {\n  @builtin(position) clip: vec4f,\n  @location(0) worldPos: vec3f,\n  @location(1) worldNormal: vec3f,\n  @location(2) worldTangent: vec4f,\n  @location(3) uv: vec2f,\n  @location(4) curvature: f32,\n  @location(5) @interpolate(flat) matId: u32,\n  @location(6) @interpolate(flat) seed: u32,\n  @location(7) @interpolate(flat) instFlags: u32,\n  @location(8) @interpolate(flat) detSign: f32,\n};\n\nstruct ShadowVSIn {\n  @location(0) pos: vec3f,\n  @location(4) m0: vec4f,\n  @location(5) m1: vec4f,\n  @location(6) m2: vec4f,\n  @location(10) instMeta: vec4u,\n};\n\nfn worldFromInstance(m0: vec4f, m1: vec4f, m2: vec4f, p: vec3f) -> vec3f {\n  return vec3f(\n    dot(m0.xyz, p) + m0.w,\n    dot(m1.xyz, p) + m1.w,\n    dot(m2.xyz, p) + m2.w\n  );\n}\n\n// 與 bvh.wgsl windOffset 相同公式（世界空間葉片搖曳；hybrid 於頂點階段免費位移）\nfn windSway(seed: u32, time: f32) -> vec3f {\n  let strength = params.wind.x;\n  if (strength <= 0.0) {\n    return vec3f(0.0);\n  }\n  let speed = max(params.wind.y, 0.01);\n  let turb = params.wind.z;\n  let phi = f32(pcgHash(seed * 7919u + 13u) >> 8u) * (1.0 / 16777216.0) * TWO_PI;\n  let amp = strength * (0.6 + 0.4 * sin(phi * 5.1 + time * turb));\n  let a = sin(time * speed + phi) * amp;\n  let b = 0.35 * sin(time * speed * 1.7 + phi * 1.3) * amp;\n  let c = cos(time * speed * 0.8 + phi * 0.7) * amp;\n  return vec3f(a, b, c);\n}\n\n@vertex\nfn vsShadow(in: ShadowVSIn) -> @builtin(position) vec4f {\n  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);\n  if ((in.instMeta.z & 1u) != 0u) {\n    wp = wp + windSway(in.instMeta.w, camera.lens.z);\n  }\n  let rel = wp - shadow.origin.xyz;\n  let cx = dot(rel, shadow.right.xyz) / max(shadow.halfExtent, 1e-4);\n  let cy = dot(rel, shadow.up.xyz) / max(shadow.halfExtent, 1e-4);\n  let d = dot(rel, shadow.dir.xyz);\n  let cz = (d - shadow.near) / max(shadow.far - shadow.near, 1e-4);\n  return vec4f(cx, cy, cz, 1.0);\n}\n\n// 依層索引（0..3）取出對應 spot 光源的 view-projection 矩陣\nfn spotShadowMatrix(layer: u32) -> mat4x4f {\n  var m = spotShadow.m0;\n  switch (layer) {\n    case 0u: { m = spotShadow.m0; }\n    case 1u: { m = spotShadow.m1; }\n    case 2u: { m = spotShadow.m2; }\n    case 3u: { m = spotShadow.m3; }\n    default: { m = spotShadow.m0; }\n  }\n  return m;\n}\n\n@vertex\nfn vsSpotShadow(in: ShadowVSIn) -> @builtin(position) vec4f {\n  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);\n  if ((in.instMeta.z & 1u) != 0u) {\n    wp = wp + windSway(in.instMeta.w, camera.lens.z);\n  }\n  let m = spotShadowMatrix(spotLayer.layer.x);\n  return m * vec4f(wp, 1.0);\n}\n\n// SSAO 深度預處理：與 vsMain 相同的頂點位移與相機投影\n@vertex\nfn vsDepth(in: ShadowVSIn) -> @builtin(position) vec4f {\n  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);\n  if ((in.instMeta.z & 1u) != 0u) {\n    wp = wp + windSway(in.instMeta.w, camera.lens.z);\n  }\n  let rel = wp - camera.camPos.xyz;\n  let xv = dot(rel, camera.camRight.xyz);\n  let yv = dot(rel, camera.camUp.xyz);\n  let zv = dot(rel, camera.camForward.xyz);\n  let tanY = camera.tanHalfFovY;\n  let aspect = camera.aspect;\n  let n = camera.near;\n  let f = camera.far;\n  let cx = xv / (aspect * tanY);\n  let cy = yv / tanY;\n  let cz = zv * (f / (f - n)) - (f * n) / (f - n);\n  return vec4f(cx, cy, cz, zv);\n}\n\n@vertex\nfn vsMain(in: MainVSIn) -> MainVSOut {\n  var out: MainVSOut;\n  var wp = worldFromInstance(in.m0, in.m1, in.m2, in.pos);\n  if ((in.instMeta.z & 1u) != 0u) {\n    wp = wp + windSway(in.instMeta.w, camera.lens.z);\n  }\n  // 法線轉換：(M⁻¹)ᵀ n；w0..2 為反矩陣的列，取列的線性組合（見 pathtrace.wgsl 同式）\n  var wn = in.nrmCurv.x * in.w0.xyz + in.nrmCurv.y * in.w1.xyz + in.nrmCurv.z * in.w2.xyz;\n  wn = safeNormalize(wn, vec3f(0.0, 1.0, 0.0));\n  let detL = dot(in.m0.xyz, cross(in.m1.xyz, in.m2.xyz));\n  let detSign = select(-1.0, 1.0, detL >= 0.0);\n  var wt = vec3f(\n    dot(in.m0.xyz, in.tan.xyz),\n    dot(in.m1.xyz, in.tan.xyz),\n    dot(in.m2.xyz, in.tan.xyz)\n  );\n  wt = safeNormalize(wt, vec3f(1.0, 0.0, 0.0));\n\n  // 視空間投影（由 CameraUBO 直接推導，WebGPU clip z ∈ [0,1]）\n  let rel = wp - camera.camPos.xyz;\n  let xv = dot(rel, camera.camRight.xyz);\n  let yv = dot(rel, camera.camUp.xyz);\n  let zv = dot(rel, camera.camForward.xyz);\n  let tanY = camera.tanHalfFovY;\n  let aspect = camera.aspect;\n  let n = camera.near;\n  let f = camera.far;\n  let cx = xv / (aspect * tanY);\n  let cy = yv / tanY;\n  let cz = zv * (f / (f - n)) - (f * n) / (f - n);\n  out.clip = vec4f(cx, cy, cz, zv);\n  out.worldPos = wp;\n  out.worldNormal = wn;\n  out.worldTangent = vec4f(wt, select(-1.0, 1.0, in.tan.w >= 0.0) * detSign);\n  out.uv = in.uv;\n  out.curvature = in.nrmCurv.w;\n  out.matId = in.instMeta.x;\n  out.seed = in.instMeta.w;\n  out.instFlags = in.instMeta.z;\n  out.detSign = detSign;\n  return out;\n}\n\n// 天空背景：全螢幕三角形（由 CameraUBO 反推射線方向，輸出 HDR；天空關閉時為黑）\nstruct SkyVSOut {\n  @builtin(position) clip: vec4f,\n  @location(0) ndc: vec2f,\n};\n\n@vertex\nfn vsSky(@builtin(vertex_index) vi: u32) -> SkyVSOut {\n  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));\n  let p = pts[vi];\n  var out: SkyVSOut;\n  out.clip = vec4f(p, 1.0, 1.0);\n  out.ndc = p;\n  return out;\n}\n\n@fragment\nfn fsSky(in: SkyVSOut) -> @location(0) vec4f {\n  let tanY = camera.tanHalfFovY;\n  let dir = safeNormalize(\n    camera.camRight.xyz * (in.ndc.x * camera.aspect * tanY) +\n    camera.camUp.xyz * (in.ndc.y * tanY) +\n    camera.camForward.xyz,\n    camera.camForward.xyz\n  );\n  var col = vec3f(0.0);\n  if (skyEnabled()) {\n    if (hdriEnabled()) {\n      col = skyRadiance(dir);\n    } else {\n      col = skyRadiance(dir) + sunDiscRadiance(dir);\n    }\n  }\n  return vec4f(sanitizeColor(col), 1.0);\n}\n\nfn shadowCoord(p: vec3f) -> vec3f {\n  let rel = p - shadow.origin.xyz;\n  let cx = dot(rel, shadow.right.xyz) / max(shadow.halfExtent, 1e-4);\n  let cy = dot(rel, shadow.up.xyz) / max(shadow.halfExtent, 1e-4);\n  let d = dot(rel, shadow.dir.xyz);\n  let cz = (d - shadow.near) / max(shadow.far - shadow.near, 1e-4);\n  return vec3f(cx * 0.5 + 0.5, 0.5 - cy * 0.5, cz);\n}\n\n// 3x3 PCF + 法線偏移（以世界空間 texel 尺度推導）+ 斜率尺度偏移（1 cm 微距到大型場景皆避免 shadow acne）\nfn sampleSunShadow(worldPos: vec3f, geomN: vec3f, wi: vec3f) -> f32 {\n  if ((params.flags.x & 32u) == 0u) {\n    return 1.0;\n  }\n  let offN = select(-geomN, geomN, dot(geomN, wi) >= 0.0);\n  let depthRange = max(shadow.far - shadow.near, 1e-3);\n  let texelWorld = 2.0 * shadow.halfExtent / max(f32(textureDimensions(shadowMap).x), 1.0);\n  let normalOffset = texelWorld * 1.5;\n  let sc = shadowCoord(worldPos + offN * normalOffset);\n  if (sc.x < 0.0 || sc.x > 1.0 || sc.y < 0.0 || sc.y > 1.0 || sc.z < 0.0 || sc.z > 1.0) {\n    return 1.0;\n  }\n  let noL = clamp(abs(dot(geomN, wi)), 0.0, 1.0);\n  let bias = texelWorld * (0.5 + 1.5 * (1.0 - noL)) / depthRange;\n  let texel = 1.0 / vec2f(textureDimensions(shadowMap));\n  var sum: f32 = 0.0;\n  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {\n    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {\n      let uv = sc.xy + vec2f(f32(dx), f32(dy)) * texel * 1.15;\n      sum = sum + textureSampleCompareLevel(shadowMap, shadowSampler, uv, sc.z - bias);\n    }\n  }\n  return sum / 9.0;\n}\n\n// spot 透視陰影貼圖：3x3 PCF + 法線偏移 + 斜率偏移\nfn sampleSpotShadow(worldPos: vec3f, geomN: vec3f, wi: vec3f, layer: u32, lightPos: vec3f) -> f32 {\n  let offN = select(-geomN, geomN, dot(geomN, wi) >= 0.0);\n  let dist = distance(lightPos, worldPos);\n  let m = spotShadowMatrix(layer);\n  let clip = m * vec4f(worldPos + offN * clamp(dist * 0.0015, 0.002, 0.05), 1.0);\n  if (clip.w <= 1e-5) {\n    return 1.0;\n  }\n  let ndc = clip.xyz / clip.w;\n  let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);\n  let z = ndc.z;\n  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || z < 0.0 || z > 1.0) {\n    return 1.0;\n  }\n  let noL = clamp(abs(dot(geomN, wi)), 0.0, 1.0);\n  let bias = 0.00035 + 0.0012 * (1.0 - noL);\n  let texel = 1.0 / max(vec2f(textureDimensions(spotShadowMap).xy), vec2f(1.0));\n  var sum: f32 = 0.0;\n  for (var dy: i32 = -1; dy <= 1; dy = dy + 1) {\n    for (var dx: i32 = -1; dx <= 1; dx = dx + 1) {\n      let suv = uv + vec2f(f32(dx), f32(dy)) * texel * 1.2;\n      sum = sum + textureSampleCompareLevel(spotShadowMap, shadowSampler, suv, i32(layer), z - bias);\n    }\n  }\n  return sum / 9.0;\n}\n\n// ---------------- 環境光近似（M12：真 IBL 預濾波 + split-sum BRDF） ----------------\n\n/** 方向 → 等距柱狀 uv（與 ibl_prefilter.wgsl 的映射一致） */\nfn dirToEquirect(dir: vec3f) -> vec2f {\n  let d = safeNormalize(dir, vec3f(0.0, 1.0, 0.0));\n  return vec2f(atan2(d.z, d.x) / TWO_PI + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI);\n}\n\n/** M12：由預濾波 mip 鏈取鏡面環境（mip 0 鏡像、最高 mip 近漫射）；unfilterable 貼圖用 textureSampleLevel */\nfn sampleEnv(R: vec3f, roughness: f32) -> vec3f {\n  let mipCount = max(params.envParams.y, 1.0);\n  let uv = dirToEquirect(R);\n  let lod = clamp(roughness, 0.0, 1.0) * (mipCount - 1.0);\n  let c = textureSampleLevel(envSpec, envSampler, uv, lod);\n  return max(vec3f(c.rgb), vec3f(0.0)) * max(params.envParams.z, 0.0);\n}\n\n/** M12：由低解析 irradiance 貼圖取漫射環境 */\nfn sampleIrradiance(N: vec3f) -> vec3f {\n  let c = textureSampleLevel(envIrr, envSampler, dirToEquirect(N), 0.0);\n  return max(vec3f(c.rgb), vec3f(0.0)) * max(params.envParams.z, 0.0);\n}\n\nfn fresnelSchlickRoughness(cosTheta: f32, f0: vec3f, roughness: f32) -> vec3f {\n  let c = clamp(1.0 - cosTheta, 0.0, 1.0);\n  let c5 = c * c * c * c * c;\n  return f0 + (max(vec3f(1.0 - roughness), f0) - f0) * c5;\n}\n\n// Karis mobile envBRDF 近似（不含 f0）：呼叫端計算 f0 * ab.x + vec3f(ab.y)\nfn envBRDFApprox(roughness: f32, NoV: f32) -> vec2f {\n  let c0 = vec4f(-1.0, -0.0275, -0.572, 0.022);\n  let c1 = vec4f(1.0, 0.0425, 1.04, -0.04);\n  let r = roughness * c0 + c1;\n  let a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;\n  return vec2f(-1.04, 1.04) * a004 + r.zw;\n}\n\n// 舊解析天空多點取樣（flags bit6 = 0 的回退路徑）\nfn skyPrefilterFallback(dir: vec3f, N: vec3f, roughness: f32) -> vec3f {\n  let sharp = skyRadiance(dir);\n  let r = clamp(roughness, 0.0, 1.0);\n  if (r < 0.02) {\n    return sharp;\n  }\n  let d0 = safeNormalize(mix(dir, N, 0.85 * r), N);\n  let d1 = safeNormalize(mix(dir, vec3f(0.0, 1.0, 0.0), 0.35 * r), dir);\n  let d2 = safeNormalize(mix(dir, vec3f(0.0, 1.0, 0.0), 0.75 * r), dir);\n  let soft = skyRadiance(d0) * 0.5 + skyRadiance(d1) * 0.3 + skyRadiance(d2) * 0.2;\n  return mix(sharp, soft, clamp(r * r * 0.9 + r * 0.25, 0.0, 1.0));\n}\n\n// 舊半球漫射近似（5 點取樣，含 skyGround 地平線處理）\nfn skyDiffuseFallback(N: vec3f) -> vec3f {\n  let up = vec3f(0.0, 1.0, 0.0);\n  let refUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(N.y) > 0.95);\n  let t1 = safeNormalize(cross(refUp, N), vec3f(1.0, 0.0, 0.0));\n  let t2 = cross(N, t1);\n  let c = skyRadiance(safeNormalize(N + up * 0.35, up));\n  let a = skyRadiance(safeNormalize(N * 0.75 + t1 * 0.45 + up * 0.3, up));\n  let b = skyRadiance(safeNormalize(N * 0.75 - t1 * 0.45 + up * 0.3, up));\n  let d = skyRadiance(safeNormalize(N * 0.75 + t2 * 0.45 + up * 0.3, up));\n  let e = skyRadiance(safeNormalize(N * 0.75 - t2 * 0.45 + up * 0.3, up));\n  return c * 0.4 + (a + b + d + e) * 0.15;\n}\n\nfn iblEnabled() -> bool {\n  return (params.flags.x & 64u) != 0u;\n}\n\n/** 統一入口：IBL 開時走預濾波環境貼圖，關時回退解析天空 */\nfn skyPrefilter(dir: vec3f, N: vec3f, roughness: f32) -> vec3f {\n  if (iblEnabled()) {\n    return sampleEnv(dir, roughness);\n  }\n  return skyPrefilterFallback(dir, N, roughness);\n}\n\nfn skyDiffuse(N: vec3f) -> vec3f {\n  if (iblEnabled()) {\n    return sampleIrradiance(N);\n  }\n  return skyDiffuseFallback(N);\n}\n\nfn shadeGlassPath(s: Surface) -> vec4f {\n  let V = s.V;\n  let NoV = max(abs(dot(s.N, V)), 1e-4);\n  let f0s = sqr((s.ior - 1.0) / (s.ior + 1.0));\n  let F = fresnelSchlickScalar(NoV, f0s);\n  let R = reflect(-V, s.N);\n  let ab = envBRDFApprox(s.roughness, NoV);\n  let envRough = skyPrefilter(R, s.N, s.roughness);\n  var col = envRough * (vec3f(f0s) * ab.x + vec3f(ab.y));\n  // 第一平行光的鏡面高光\n  if (params.info.z > 0u) {\n    let light = lights[0];\n    if (light.lightType == 0u && light.params.w > 0.5) {\n      let wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));\n      let H = safeNormalize(wi + V, s.N);\n      let NoH = max(dot(s.N, H), 0.0);\n      let NoL = max(dot(s.N, wi), 0.0);\n      let alpha = alphaFromRoughness(s.roughness);\n      let D = D_GGX(NoH, alpha);\n      let Vc = V_SmithGGXCorrelated(NoV, max(NoL, 1e-4), alpha);\n      let Fh = fresnelSchlickScalar(max(dot(V, H), 0.0), f0s);\n      let sh = sampleSunShadow(s.pos, s.geomN, wi) * step(0.0, dot(s.geomN, wi));\n      col = col + vec3f(D * Vc * Fh * NoL) * light.color.rgb * sh;\n    }\n  }\n  // 單介面吸收：tint = exp(-σ·thickness/|cosθt|)，透明通道 bg 貢獻 = through · tint\n  var tint = vec3f(1.0);\n  if (s.attenuationDistance > 0.0) {\n    let thick = select(0.02, s.thickness, s.thickness > 0.0);\n    let sigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);\n    tint = exp(-sigma * thick / max(NoV, 0.05));\n  }\n  let op = clamp(s.opacity, 0.0, 1.0);\n  let through = (1.0 - F) * s.transmission * op;\n  // premultiplied alpha：out = col + bg·(1-alpha)，1-alpha = through·max(tint) 使背景依吸收變暗；\n  // 標準 alpha 混合無法對背景逐通道染色，以 tint 加權補償近似玻璃染色（薄片雙面各混合一次）\n  col = sanitizeColor(col + s.emissive + tint * (through * 0.16));\n  let alpha = clamp(1.0 - through * maxComponent3(tint), 0.0, 1.0);\n  return vec4f(min(col, vec3f(60000.0)), alpha);\n}\n\n@fragment\nfn fsMain(in: MainVSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4f {\n  // M12：在 uniform control flow 取得 uv 導數，供 atlasSampleAuto 推算 mip lod\n  gAtlasDdx = dpdx(in.uv);\n  gAtlasDdy = dpdy(in.uv);\n  var geomN = safeNormalize(in.worldNormal, vec3f(0.0, 1.0, 0.0));\n  // 鏡像（負行列式）實例的纏繞反向，需以 detSign 修正翻面判斷\n  if (isFront != (in.detSign > 0.0)) {\n    geomN = -geomN;\n  }\n  let V = safeNormalize(camera.camPos.xyz - in.worldPos, vec3f(0.0, 1.0, 0.0));\n  let isWater = (in.instFlags & 2u) != 0u;\n  let inp = SurfaceInput(\n    in.matId,\n    in.seed,\n    in.worldPos,\n    geomN,\n    in.worldTangent,\n    in.uv,\n    in.curvature,\n    V,\n    isWater,\n    true\n  );\n  let s = buildSurface(inp);\n\n  if (s.transmission >= 0.5) {\n    return shadeGlassPath(s);\n  }\n\n  var color = s.emissive;\n\n  let nL = params.info.z;\n  for (var i = 0u; i < nL; i = i + 1u) {\n    let light = lights[i];\n    if (light.params.w < 0.5) {\n      continue;\n    }\n    var wi = vec3f(0.0, 1.0, 0.0);\n    var E = vec3f(0.0);\n    var shadowF: f32 = 1.0;\n    if (light.lightType == 0u) {\n      wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));\n      E = light.color.rgb;\n      shadowF = select(1.0, sampleSunShadow(in.worldPos, geomN, wi), i == 0u);\n    } else {\n      let toL = light.position - in.worldPos;\n      let d2 = max(dot(toL, toL), 1e-6);\n      let d = sqrt(d2);\n      wi = toL / d;\n      var atten = 1.0 / d2;\n      if (light.range > 0.0) {\n        let w = clamp(1.0 - d2 / (light.range * light.range), 0.0, 1.0);\n        atten = atten * w * w;\n      }\n      if (light.lightType == 2u) {\n        let dirN = safeNormalize(light.direction, vec3f(0.0, -1.0, 0.0));\n        let cosA = dot(-wi, dirN);\n        atten = atten * smoothstep(light.params.x, light.params.y, cosA);\n        // shadowLayer：-1 = 無陰影；0..3 = 對應陰影貼圖層（floor 使 -1 + 0.5 = -0.5 → -1，避免 i32 截斷成 0）\n        let layer = i32(floor(light.color.w + 0.5));\n        if (layer >= 0) {\n          shadowF = sampleSpotShadow(in.worldPos, geomN, wi, u32(clamp(layer, 0, 3)), light.position);\n        }\n      }\n      E = light.color.rgb * atten;\n    }\n    if (maxComponent3(E) <= 0.0) {\n      continue;\n    }\n    let cosL = abs(dot(effectiveShadingN(s, wi), wi));\n    if (cosL <= 1e-5) {\n      continue;\n    }\n    let f = evalOpaqueBsdf(s, wi);\n    color = color + f * (cosL * shadowF) * E;\n  }\n\n  // 天空環境光近似（預濾波鏡面 + 半球漫射，split-sum BRDF 近似）\n  if (skyEnabled()) {\n    let N = s.N;\n    // 以太陽陰影貼圖近似天空可見度：室內或被遮蔽處（如屋簷下）降低未遮蔽的環境光\n    var skyVis: f32 = 1.0;\n    if (params.info.z > 0u) {\n      let light0 = lights[0];\n      if (light0.lightType == 0u && light0.params.w > 0.5) {\n        let wi0 = safeNormalize(-light0.direction, vec3f(0.0, 1.0, 0.0));\n        skyVis = mix(0.26, 1.0, sampleSunShadow(in.worldPos, geomN, wi0));\n      }\n    }\n    let R = reflect(-V, N);\n    let NoV = max(dot(N, V), 1e-4);\n    let f0 = f0Of(s);\n    let ab = envBRDFApprox(s.roughness, NoV);\n    let specEnv = skyPrefilter(R, N, s.roughness) * (f0 * ab.x + vec3f(ab.y));\n    let diffuseEnv = skyDiffuse(N);\n    let diffAlbedo = mix(s.albedo, s.subsurfaceColor, s.subsurface * 0.3) * (1.0 - s.metallic);\n    let Fenv = fresnelSchlickRoughness(NoV, f0, s.roughness);\n    color = color + (diffAlbedo * (vec3f(1.0) - Fenv) * diffuseEnv + specEnv) * s.ao * skyVis;\n    if (s.clearcoat > 0.0) {\n      let abC = envBRDFApprox(s.clearcoatRoughness, NoV);\n      color = color + skyPrefilter(R, N, s.clearcoatRoughness) * (vec3f(0.04) * abC.x + vec3f(abC.y)) * s.clearcoat * s.ao * skyVis;\n    }\n    if (s.sheen > 0.0) {\n      color = color + s.sheenColor * (s.sheen * diffuseEnv * 0.12 * s.ao * skyVis);\n    }\n  }\n\n  let op = clamp(s.opacity, 0.0, 1.0);\n  color = min(sanitizeColor(color), vec3f(60000.0));\n  if (op < 0.999) {\n    return vec4f(color * op, op);\n  }\n  return vec4f(color, 1.0);\n}\n",
  "hybrid_ao.wgsl": "// PrismRT hybrid_ao.wgsl — 螢幕空間環境光遮蔽（深度重建世界座標與法線、12 樣本半球核）\n// 組裝順序：common.wgsl + 本檔（自行宣告 camera 等 binding）\n\n@group(0) @binding(0) var<uniform> camera: CameraUBO;\n@group(0) @binding(1) var depthTex: texture_depth_2d;\n@group(0) @binding(2) var aoOut: texture_storage_2d<rgba16float, write>;\n@group(0) @binding(3) var<uniform> aoParams: SSAOParams;\n\n// 由 [0,1] 非線性深度還原視空間距離 zv（與 hybrid vsMain 投影互逆）\nfn depthToViewZ(depthIn: f32) -> f32 {\n  let d = clamp(depthIn, 0.0, 1.0);\n  return (camera.near * camera.far) / max(camera.far - d * (camera.far - camera.near), 1e-6);\n}\n\n// 像素座標 + 深度 → 世界座標\nfn worldFromDepth(p: vec2i, depth: f32, W: u32, H: u32) -> vec3f {\n  let zv = depthToViewZ(depth);\n  let ndcX = ((f32(p.x) + 0.5) / max(f32(W), 1.0)) * 2.0 - 1.0;\n  let ndcY = 1.0 - ((f32(p.y) + 0.5) / max(f32(H), 1.0)) * 2.0;\n  let tanY = camera.tanHalfFovY;\n  return camera.camPos.xyz\n    + camera.camRight.xyz * (ndcX * camera.aspect * tanY * zv)\n    + camera.camUp.xyz * (ndcY * tanY * zv)\n    + camera.camForward.xyz * zv;\n}\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let W = u32(aoParams.res.x);\n  let H = u32(aoParams.res.y);\n  if (gid.x >= W || gid.y >= H) {\n    return;\n  }\n  let pix = vec2i(gid.xy);\n  let d = textureLoad(depthTex, pix, 0);\n  if (d >= 1.0) {\n    textureStore(aoOut, pix, vec4f(1.0, 0.0, 0.0, 1.0));\n    return;\n  }\n  let P = worldFromDepth(pix, d, W, H);\n\n  // 由相鄰深度重建世界法線（天空鄰居以 P 代替，差分為零）\n  let xm = max(pix.x - 1, 0);\n  let xp = min(pix.x + 1, i32(W) - 1);\n  let ym = max(pix.y - 1, 0);\n  let yp = min(pix.y + 1, i32(H) - 1);\n  let dm = textureLoad(depthTex, vec2i(xm, pix.y), 0);\n  let dp = textureLoad(depthTex, vec2i(xp, pix.y), 0);\n  let dym = textureLoad(depthTex, vec2i(pix.x, ym), 0);\n  let dyp = textureLoad(depthTex, vec2i(pix.x, yp), 0);\n  let Pxm = select(worldFromDepth(vec2i(xm, pix.y), dm, W, H), P, dm >= 1.0);\n  let Pxp = select(worldFromDepth(vec2i(xp, pix.y), dp, W, H), P, dp >= 1.0);\n  let Pym = select(worldFromDepth(vec2i(pix.x, ym), dym, W, H), P, dym >= 1.0);\n  let Pyp = select(worldFromDepth(vec2i(pix.x, yp), dyp, W, H), P, dyp >= 1.0);\n  let dx = Pxp - Pxm;\n  let dy = Pyp - Pym;\n  let toCam = camera.camPos.xyz - P;\n  var N = safeNormalize(cross(dx, dy), safeNormalize(toCam, camera.camForward.xyz));\n  if (dot(N, toCam) < 0.0) {\n    N = -N;\n  }\n\n  let radius = max(aoParams.params.x, 1e-3);\n  let biasW = max(aoParams.params.y * radius, 1e-4);\n  let power = max(aoParams.params.z, 0.01);\n\n  // 正切基底\n  let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(N.y) > 0.95);\n  let T = safeNormalize(cross(up, N), vec3f(1.0, 0.0, 0.0));\n  let B = cross(N, T);\n\n  // 交錯梯度噪聲旋轉角\n  let phi = fract(52.9829189 * fract(0.06711056 * f32(pix.x) + 0.00583715 * f32(pix.y))) * TWO_PI;\n\n  let fw = f32(W);\n  let fh = f32(H);\n  var occ: f32 = 0.0;\n  for (var i: i32 = 0; i < 12; i = i + 1) {\n    let fi = f32(i) + 0.5;\n    let t = fi / 12.0;\n    let ang = phi + fi * 2.39996323;\n    let sinT = sqrt(t);\n    let cosT = sqrt(max(0.0, 1.0 - t));\n    let dir = (T * cos(ang) + B * sin(ang)) * sinT + N * cosT;\n    let samplePos = P + dir * radius * (0.2 + 0.8 * t);\n    // 投影回螢幕比較深度\n    let rel = samplePos - camera.camPos.xyz;\n    let zvS = dot(rel, camera.camForward.xyz);\n    if (zvS <= camera.near) {\n      continue;\n    }\n    let tanY = camera.tanHalfFovY;\n    let ndcX = dot(rel, camera.camRight.xyz) / max(camera.aspect * tanY * zvS, 1e-6);\n    let ndcY = dot(rel, camera.camUp.xyz) / max(tanY * zvS, 1e-6);\n    // 螢幕像素 y 向下、NDC y 向上，需翻轉 y\n    let uv = vec2f(ndcX * 0.5 + 0.5, 0.5 - ndcY * 0.5);\n    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {\n      continue;\n    }\n    let spix = clamp(vec2i(uv * vec2f(fw, fh)), vec2i(0, 0), vec2i(i32(W) - 1, i32(H) - 1));\n    let sd = textureLoad(depthTex, spix, 0);\n    if (sd >= 1.0) {\n      continue;\n    }\n    let scenePos = worldFromDepth(spix, sd, W, H);\n    let v = scenePos - P;\n    let vd = length(v);\n    if (vd > 1e-5 && vd < radius * 2.5 && dot(v, N) > biasW && dot(v, N) / max(vd, 1e-5) > 0.15) {\n      // = smoothstep(radius*2.5, 0.0, vd)，以顯式 Hermite 多項式避免反向 edge 的未定義行為\n      let occT = clamp(1.0 - vd / (radius * 2.5), 0.0, 1.0);\n      occ = occ + occT * occT * (3.0 - 2.0 * occT);\n    }\n  }\n  var ao = clamp(1.0 - occ / 12.0, 0.0, 1.0);\n  ao = pow(ao, power);\n  textureStore(aoOut, pix, vec4f(ao, 0.0, 0.0, 1.0));\n}\n",
  "hybrid_composite.wgsl": "// PrismRT hybrid_composite.wgsl — 全螢幕 SSAO 合成（HDR 顏色 × AO）\n// 組裝順序：common.wgsl + 本檔\n\n@group(0) @binding(0) var colorIn: texture_2d<f32>;\n@group(0) @binding(1) var aoTex: texture_2d<f32>;\n@group(0) @binding(2) var<uniform> compParams: SSAOParams;\n\n@vertex\nfn vsComposite(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {\n  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));\n  let p = pts[vi];\n  return vec4f(p, 1.0, 1.0);\n}\n\n@fragment\nfn fsComposite(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {\n  let dims = vec2i(compParams.res.xy);\n  let pix = clamp(vec2i(fragCoord.xy), vec2i(0, 0), max(dims - vec2i(1, 1), vec2i(0, 0)));\n  let src = textureLoad(colorIn, pix, 0);\n  let ao = textureLoad(aoTex, pix, 0).r;\n  let k = mix(1.0, ao, clamp(compParams.params.w, 0.0, 1.0));\n  return vec4f(src.rgb * k, src.a);\n}\n",
  "ibl_prefilter.wgsl": "// PrismRT ibl_prefilter.wgsl — M12 真 IBL：等距柱狀環境貼圖（預濾波 specular mip + 低解析 irradiance）\n// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + 本檔（需 skyRadiance / noiseTex / buildONB 等）\n// 依賴全域：params / camera / materials / lights / atlasAlbedo / atlasNormal / atlasOrm / noiseTex / noiseSampler\n// 共用函式只能引用同名全域，binding 編號由本 entry 自行宣告（見 AGENTS.md §5 契約）。\n\n@group(0) @binding(0) var<uniform> params: FrameParams;\n@group(0) @binding(1) var<uniform> camera: CameraUBO;\n// 目前 mip 層的 storage view（每層單獨 bind group，textureStore 不帶 level 參數）\n@group(0) @binding(2) var envSpecOut: texture_storage_2d<rgba16float, write>;\n@group(0) @binding(3) var envIrrOut: texture_storage_2d<rgba16float, write>;\n// 3D 噪聲：skyRadiance 的 M11 雲層 FBM 需要（靜態使用）\n@group(0) @binding(4) var noiseTex: texture_3d<f32>;\n@group(0) @binding(5) var noiseSampler: sampler;\n// (level, levelCount, pad, pad)：逐層 dispatch 以不同 uniform buffer 區分\n@group(0) @binding(6) var<uniform> ibDispatch: vec4u;\n// 以下僅供 bsdf/procedural 的共用函式通過驗證，本 entry 不靜態使用（不進 pipeline layout）\n@group(0) @binding(7) var<storage, read> materials: array<Material>;\n@group(0) @binding(8) var<storage, read> lights: array<Light>;\n@group(0) @binding(9) var atlasAlbedo: texture_2d<f32>;\n@group(0) @binding(10) var atlasNormal: texture_2d<f32>;\n@group(0) @binding(11) var atlasOrm: texture_2d<f32>;\n// M16：HDRI 環境圖（由 bsdf.wgsl 的 skyRadiance → envHdrRadiance 靜態使用；未啟用時綁 1×1 dummy）\n@group(0) @binding(12) var envHdrTex: texture_2d<f32>;\n@group(0) @binding(13) var envHdrSampler: sampler;\n\n// ---------------- 等距柱狀投影 ----------------\n\nfn equirectToDir(uv: vec2f) -> vec3f {\n  let phi = (uv.x - 0.5) * TWO_PI;\n  let theta = clamp(uv.y, 0.0, 1.0) * PI;\n  let s = sin(theta);\n  return vec3f(s * cos(phi), cos(theta), s * sin(phi));\n}\n\n// ---------------- Hammersley / GGX 重要性取樣 ----------------\n\nfn radicalInverseVdC(bitsIn: u32) -> f32 {\n  var bits = bitsIn;\n  bits = (bits << 16u) | (bits >> 16u);\n  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xaaaaaaaau) >> 1u);\n  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xccccccccu) >> 2u);\n  bits = ((bits & 0x0f0f0f0fu) << 4u) | ((bits & 0xf0f0f0f0u) >> 4u);\n  bits = ((bits & 0x00ff00ffu) << 8u) | ((bits & 0xff00ff00u) >> 8u);\n  return f32(bits) * 2.3283064365386963e-10; // 1 / 2^32\n}\n\nfn hammersley(i: u32, n: u32) -> vec2f {\n  return vec2f(f32(i) / f32(n), radicalInverseVdC(i));\n}\n\n/** 回傳切線空間 GGX 微法線（z 為主軸），呼叫端以 buildONB 轉世界 */\nfn importanceSampleGGX(xi: vec2f, roughness: f32) -> vec3f {\n  let a = max(roughness * roughness, 1e-4);\n  let phi = TWO_PI * xi.x;\n  let cosTheta = sqrt((1.0 - xi.y) / (1.0 + (a * a - 1.0) * xi.y));\n  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));\n  return vec3f(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);\n}\n\n// ---------------- compute 8×8×1 entry ----------------\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let level = i32(ibDispatch.x);\n  let levelCount = max(i32(ibDispatch.y), 1);\n\n  if (level >= levelCount) {\n    // irradiance：小尺寸等距柱狀圖，9 點餘弦加權半球積分（cos/pdf 抵消，直接平均 radiance）\n    let dims = vec2u(textureDimensions(envIrrOut));\n    if (gid.x >= dims.x || gid.y >= dims.y) { return; }\n    let uv = (vec2f(gid.xy) + vec2f(0.5)) / vec2f(dims);\n    let N = equirectToDir(uv);\n    let onb = buildONB(N);\n    var acc = vec3f(0.0);\n    for (var i = 0u; i < 9u; i++) {\n      let xi = hammersley(i, 9u);\n      let L = onb * sampleCosineHemisphere(xi.x, xi.y);\n      acc = acc + skyRadiance(safeNormalize(L, N));\n    }\n    let col = acc / 9.0;\n    textureStore(envIrrOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0)), 1.0));\n    return;\n  }\n\n  // specular：mip 0 = 低粗糙度（鏡像天空），最高 mip = 高粗糙度（近漫射）\n  let dims = vec2u(textureDimensions(envSpecOut));\n  if (gid.x >= dims.x || gid.y >= dims.y) { return; }\n  let uv = (vec2f(gid.xy) + vec2f(0.5)) / vec2f(dims);\n  let w = equirectToDir(uv);\n  let roughness = clamp(f32(level) / f32(max(levelCount - 1, 1)), 0.0, 1.0);\n  if (level == 0) {\n    let mirror = skyRadiance(w);\n    textureStore(envSpecOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(mirror), vec3f(0.0), vec3f(60000.0)), 1.0));\n    return;\n  }\n  let onb = buildONB(w);\n  var acc = vec3f(0.0);\n  var weight = 0.0;\n  for (var i = 0u; i < 64u; i++) {\n    let xi = hammersley(i, 64u);\n    let H = safeNormalize(onb * importanceSampleGGX(xi, roughness), w);\n    let L = reflect(-w, H);\n    let NoL = max(dot(w, L), 0.0);\n    if (NoL > 0.0) {\n      acc = acc + skyRadiance(L) * NoL;\n      weight = weight + NoL;\n    }\n  }\n  let col = select(vec3f(0.0), acc / max(weight, 1e-4), weight > 1e-4);\n  textureStore(envSpecOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0)), 1.0));\n}\n",
  "pathtrace.wgsl": "// PrismRT pathtrace.wgsl — Compute 路徑追蹤：NEE + MIS、Uber BSDF（介電/吸收/色散/薄透射/SSS）、G-Buffer、Ping-Pong 累積\n// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + bvh.wgsl + 本檔\n\n@group(0) @binding(0) var<uniform> camera: CameraUBO;\n@group(0) @binding(1) var<uniform> params: FrameParams;\n@group(0) @binding(2) var<storage, read> vertices: array<Vertex>;\n@group(0) @binding(3) var<storage, read> triIndices: array<u32>;\n@group(0) @binding(4) var<storage, read> blasNodes: array<BVHNode>;\n@group(0) @binding(5) var<storage, read> tlasNodes: array<BVHNode>;\n@group(0) @binding(6) var<storage, read> instances: array<Instance>;\n@group(0) @binding(7) var<storage, read> materials: array<Material>;\n@group(0) @binding(8) var<storage, read> lights: array<Light>;\n@group(0) @binding(9) var<storage, read> emissiveTris: array<EmissiveTri>;\n@group(0) @binding(10) var accumPrev: texture_2d<f32>;\n@group(0) @binding(11) var atlasAlbedo: texture_2d<f32>;\n@group(0) @binding(12) var atlasNormal: texture_2d<f32>;\n@group(0) @binding(13) var atlasOrm: texture_2d<f32>;\n@group(0) @binding(14) var noiseTex: texture_3d<f32>;\n@group(0) @binding(15) var noiseSampler: sampler;\n@group(0) @binding(16) var accumOut: texture_storage_2d<rgba32float, write>;\n@group(0) @binding(17) var gbufNormalDepth: texture_storage_2d<rgba32float, write>;\n@group(0) @binding(18) var gbufAlbedo: texture_storage_2d<rgba32float, write>;\n// M16：HDRI 環境圖（equirect，rgba16float；skyRadiance 於 hdriEnabled 時取樣）\n@group(0) @binding(19) var envHdrTex: texture_2d<f32>;\n@group(0) @binding(20) var envHdrSampler: sampler;\n// M18：temporal reprojection 歷史（上一幀 view-projection + 資訊；binding 21）\nstruct HistoryUBO {\n  prevViewProj: mat4x4f,\n  info: vec4f, // x = hasPrev, y = camMoved, z/w reserved\n};\n@group(0) @binding(21) var<uniform> history: HistoryUBO;\n\n// ---------------- 相機射線（薄透鏡景深） ----------------\n\nfn cameraRay(pixel: vec2f, jitter: vec2f, u1: f32, u2: f32) -> LensSample {\n  let sx = (pixel.x + jitter.x) * camera.resolution.z; // /W\n  let sy = (pixel.y + jitter.y) * camera.resolution.w; // /H\n  let ndcX = sx * 2.0 - 1.0;\n  let ndcY = 1.0 - sy * 2.0;\n  let tanY = camera.tanHalfFovY;\n  let dir = normalize(\n    camera.camRight.xyz * (ndcX * camera.aspect * tanY) +\n    camera.camUp.xyz * (ndcY * tanY) +\n    camera.camForward.xyz\n  );\n  let aperture = camera.lens.x;\n  if (aperture <= 0.0) {\n    return LensSample(camera.camPos.xyz, dir);\n  }\n  let focusDist = max(camera.lens.y, 1e-4);\n  let cosF = max(dot(dir, camera.camForward.xyz), 1e-4);\n  let focalPoint = camera.camPos.xyz + dir * (focusDist / cosF);\n  let disk = sampleDisk(u1, u2) * aperture;\n  let origin = camera.camPos.xyz + camera.camRight.xyz * disk.x + camera.camUp.xyz * disk.y;\n  return LensSample(origin, normalize(focalPoint - origin));\n}\n\n// M18：以雙線性（4 次 textureLoad，因 rgba32float 不可 filter）讀取上一幀累積（rgb = 顏色、a = 線性深度）\nfn historyFetch(uv: vec2f) -> vec4f {\n  let dims = vec2i(textureDimensions(accumPrev));\n  let maxI = dims - vec2i(1);\n  let p = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(dims) - vec2f(0.5);\n  let fl = floor(p);\n  let f = p - fl;\n  let i0 = vec2i(fl);\n  let i1 = i0 + vec2i(1);\n  let c00 = textureLoad(accumPrev, clamp(i0, vec2i(0), maxI), 0);\n  let c10 = textureLoad(accumPrev, clamp(vec2i(i1.x, i0.y), vec2i(0), maxI), 0);\n  let c01 = textureLoad(accumPrev, clamp(vec2i(i0.x, i1.y), vec2i(0), maxI), 0);\n  let c11 = textureLoad(accumPrev, clamp(i1, vec2i(0), maxI), 0);\n  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);\n}\n\n\nfn emissionClamp(c: vec3f, maxL: f32) -> vec3f {\n  if (maxL <= 0.0) {\n    return c;\n  }\n  let l = luminance(c);\n  if (l > maxL) {\n    return c * (maxL / l);\n  }\n  return c;\n}\n\n// M21：Light CDF（存在每盞燈 params.z，CPU 預先歸一化前綴和）— O(log n) 二分選燈\nstruct LightPick {\n  idx: u32,\n  norm: f32, // chosenPower / totalPower\n};\n\nfn pickAnalyticLight(uLight: f32) -> LightPick {\n  var out: LightPick;\n  out.idx = 0xFFFFFFFFu;\n  out.norm = 0.0;\n  let nL = params.info.z;\n  if (nL == 0u) {\n    return out;\n  }\n  let totalCdf = lights[nL - 1u].params.z;\n  if (!(totalCdf > 0.0)) {\n    return out;\n  }\n  let u = clamp(uLight, 0.0, 0.999999) * totalCdf;\n  var lo: u32 = 0u;\n  var hi: u32 = nL - 1u;\n  for (var it = 0u; it < 10u; it = it + 1u) {\n    if (lo >= hi) {\n      break;\n    }\n    let mid = (lo + hi) >> 1u;\n    if (lights[mid].params.z > u) {\n      hi = mid;\n    } else {\n      lo = mid + 1u;\n    }\n  }\n  if (lo >= nL) {\n    return out;\n  }\n  let chosen = lights[lo];\n  if (chosen.params.w <= 0.5) {\n    return out;\n  }\n  let prevCdf = select(0.0, lights[lo - 1u].params.z, lo > 0u);\n  let diff = chosen.params.z - prevCdf;\n  if (!(diff > 1e-8)) {\n    return out;\n  }\n  out.idx = lo;\n  out.norm = diff / max(totalCdf, 1e-8);\n  return out;\n}\n\n// 功率加權選燈：P(i) = p_i / totalPower，p_i = luminance(color.rgb)（已含 intensity）；無有效功率回傳 0\nfn sampleAnalyticLights(s: Surface, worldPos: vec3f, uLight: f32, u1: f32, u2: f32) -> vec3f {\n  let nL = params.info.z;\n  if (nL == 0u) {\n    return vec3f(0.0);\n  }\n  let pick = pickAnalyticLight(uLight);\n  if (pick.idx == 0xFFFFFFFFu) {\n    return vec3f(0.0);\n  }\n  let light = lights[pick.idx];\n  var wi = vec3f(0.0, 1.0, 0.0);\n  var E = vec3f(0.0);\n  var maxDist: f32 = 1e9;\n  if (light.lightType == 0u) {\n    let toSun = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));\n    let angDeg = max(params.skySun.w, 0.0);\n    if (angDeg > 0.0) {\n      let cosMax = cos(angDeg * 0.0174532925199433);\n      let local = sampleUniformCone(u1, u2, cosMax);\n      wi = safeNormalize(buildONB(toSun) * local, toSun);\n    } else {\n      wi = toSun;\n    }\n    E = light.color.rgb;\n  } else {\n    let toL = light.position - worldPos;\n    let d2 = max(dot(toL, toL), 1e-6);\n    let d = sqrt(d2);\n    wi = toL / d;\n    var atten = 1.0 / d2;\n    if (light.range > 0.0) {\n      let w = clamp(1.0 - d2 / (light.range * light.range), 0.0, 1.0);\n      atten = atten * w * w;\n    }\n    if (light.lightType == 2u) {\n      let dirN = safeNormalize(light.direction, vec3f(0.0, -1.0, 0.0));\n      let cosA = dot(-wi, dirN);\n      atten = atten * smoothstep(light.params.x, light.params.y, cosA);\n    }\n    E = light.color.rgb * atten;\n    maxDist = d;\n  }\n  if (maxComponent3(E) <= 0.0) {\n    return vec3f(0.0);\n  }\n  let cosL = abs(dot(effectiveShadingN(s, wi), wi));\n  if (cosL <= 1e-5) {\n    return vec3f(0.0);\n  }\n  let f = evalOpaqueBsdf(s, wi);\n  if (maxComponent3(f) <= 0.0) {\n    return vec3f(0.0);\n  }\n  let eps = rayEps(worldPos, 0.0);\n  let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);\n  let sh = traceShadow(worldPos + offN * eps, wi, max(maxDist - eps, 0.0));\n  if (maxComponent3(sh) <= 0.0) {\n    return vec3f(0.0);\n  }\n  return f * (cosL * 1.0) * E * sh * (1.0 / max(pick.norm, 1e-8));\n}\n\n// 介質霧散射事件的解析燈光 NEE：與表面版本相同的功率加權選燈與衰減契約。\n// 方向光視為無限遠固定方向；回傳 phaseHG(cosθ) × E × 穿透率 × (totalPower / chosenPower)。\nfn neeFogLights(rd: vec3f, p: vec3f, uLight: f32, u1: f32, u2: f32, g: f32) -> vec3f {\n  let nL = params.info.z;\n  if (nL == 0u) {\n    return vec3f(0.0);\n  }\n  let pick = pickAnalyticLight(uLight);\n  if (pick.idx == 0xFFFFFFFFu) {\n    return vec3f(0.0);\n  }\n  let light = lights[pick.idx];\n  var wi = vec3f(0.0, 1.0, 0.0);\n  var E = vec3f(0.0);\n  var maxDist: f32 = 1e9;\n  if (light.lightType == 0u) {\n    wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));\n    E = light.color.rgb;\n  } else {\n    let toL = light.position - p;\n    let d2 = max(dot(toL, toL), 1e-6);\n    let d = sqrt(d2);\n    wi = toL / d;\n    var atten = 1.0 / d2;\n    if (light.range > 0.0) {\n      let w = clamp(1.0 - d2 / (light.range * light.range), 0.0, 1.0);\n      atten = atten * w * w;\n    }\n    if (light.lightType == 2u) {\n      let dirN = safeNormalize(light.direction, vec3f(0.0, -1.0, 0.0));\n      let cosA = dot(-wi, dirN);\n      atten = atten * smoothstep(light.params.x, light.params.y, cosA);\n    }\n    E = light.color.rgb * atten;\n    maxDist = d;\n  }\n  if (maxComponent3(E) <= 0.0) {\n    return vec3f(0.0);\n  }\n  let ph = phaseHG(dot(rd, wi), g);\n  if (!(ph >= 0.0) || ph > 1e6) {\n    return vec3f(0.0);\n  }\n  let sh = traceShadow(p + wi * 2e-4, wi, max(maxDist - 2e-4, 0.0));\n  if (maxComponent3(sh) <= 0.0) {\n    return vec3f(0.0);\n  }\n  return vec3f(ph) * E * sh * (1.0 / max(pick.norm, 1e-8));\n}\n\nfn sampleEmissiveNEE(s: Surface, worldPos: vec3f, rng: ptr<function, Rng>) -> vec3f {\n  let count = params.info.w;\n  if (count == 0u) {\n    return vec3f(0.0);\n  }\n  let selProb = params.emissive.y;\n  let totalArea = max(params.emissive.x, 1e-6);\n  let idx = sampleEmissiveIndex(rngFloat(rng), count);\n  if (idx < 0) {\n    return vec3f(0.0);\n  }\n  let tri = emissiveTris[u32(idx)];\n  let p0 = tri.p0.xyz;\n  let p1 = tri.p1.xyz;\n  let p2 = tri.p2.xyz;\n  let r1 = sqrt(rngFloat(rng));\n  let r2 = rngFloat(rng);\n  let b0 = 1.0 - r1;\n  let b1 = r1 * (1.0 - r2);\n  let b2 = r1 * r2;\n  let lp = p0 * b0 + p1 * b1 + p2 * b2;\n  let toL = lp - worldPos;\n  let d2 = max(dot(toL, toL), 1e-10);\n  let d = sqrt(d2);\n  let wi = toL / d;\n  let triN = safeNormalize(cross(p1 - p0, p2 - p0), vec3f(0.0, 1.0, 0.0));\n  let faceN = select(-triN, triN, dot(triN, -wi) >= 0.0);\n  let cosLight = dot(faceN, -wi);\n  if (cosLight <= 1e-4) {\n    return vec3f(0.0);\n  }\n  let cosL = abs(dot(effectiveShadingN(s, wi), wi));\n  if (cosL <= 1e-5) {\n    return vec3f(0.0);\n  }\n  let f = evalOpaqueBsdf(s, wi);\n  if (maxComponent3(f) <= 0.0) {\n    return vec3f(0.0);\n  }\n  let eps = rayEps(worldPos, 0.0);\n  let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);\n  let sh = traceShadow(worldPos + offN * eps, wi, max(d - eps * 2.0, 0.0));\n  if (maxComponent3(sh) <= 0.0) {\n    return vec3f(0.0);\n  }\n  let pdfLightSolid = selProb * d2 / (totalArea * max(cosLight, 1e-4));\n  let pdfBsdf = opaqueBsdfPdf(s, wi);\n  let wMis = powerHeuristic(pdfLightSolid, pdfBsdf);\n  return f * tri.emission.rgb * ((cosL / max(pdfLightSolid, 1e-9)) * sh * wMis);\n}\n\n// 對「被列入 emissiveTris 的實例」在 BSDF 命中時計算 MIS 權重\nfn emissiveHitMisWeightFull(inst: Instance, hit: HitInfo, rayDir: vec3f, prevPdf: f32) -> f32 {\n  if ((inst.instMeta.z & 4u) == 0u || (params.flags.x & 4u) == 0u || params.info.w == 0u) {\n    return 1.0;\n  }\n  let v0 = triVertex(hit.triId, 0u);\n  let v1 = triVertex(hit.triId, 1u);\n  let v2 = triVertex(hit.triId, 2u);\n  let nLocal = cross(v1 - v0, v2 - v0);\n  let detL = dot(inst.l2w0.xyz, cross(inst.l2w1.xyz, inst.l2w2.xyz));\n  // (W⁻¹)ᵀ · nLocal = nLocal.x·w2l0 + nLocal.y·w2l1 + nLocal.z·w2l2（w2l0..2 為反矩陣的列）\n  var nW = nLocal.x * inst.w2l0.xyz + nLocal.y * inst.w2l1.xyz + nLocal.z * inst.w2l2.xyz;\n  nW = safeNormalize(nW, vec3f(0.0, 1.0, 0.0)) * select(-1.0, 1.0, detL >= 0.0);\n  let cosLight = abs(dot(nW, rayDir));\n  if (cosLight <= 1e-5) {\n    return 1.0;\n  }\n  let totalArea = max(params.emissive.x, 1e-6);\n  let pdfLightSolid = params.emissive.y * hit.t * hit.t / (totalArea * cosLight);\n  // BSDF 取樣命中：權重 = p_B² / (p_B² + p_L²)\n  return powerHeuristic(prevPdf, pdfLightSolid);\n}\n\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3u) {\n  let W = u32(params.viewport.x);\n  let H = u32(params.viewport.y);\n  if (gid.x >= W || gid.y >= H) {\n    return;\n  }\n  let pix = vec2i(gid.xy);\n  let px = vec2f(f32(gid.x), f32(gid.y));\n  let sampleIdx = params.info.x;\n  let maxBounces = params.info.y;\n\n  let pidx = gid.x + gid.y * W;\n  var rng = rngInit(pcgHash(pidx * 1973u + 1u) ^ pcgHash(sampleIdx * 9277u + params.flags.y * 26699u + 7u));\n  let rotA = rngFloat(&rng);\n  let rotB = rngFloat(&rng);\n\n  // 亞像素抖動：R2 低差異序列 + 每像素隨機旋轉\n  let g2: f32 = 1.324717957244746;\n  let jx = fract(0.5 + f32(sampleIdx) * (1.0 / g2) + rotA);\n  let jy = fract(0.5 + f32(sampleIdx) * (1.0 / (g2 * g2)) + rotB);\n  let cam = cameraRay(px, vec2f(jx, jy), rngFloat(&rng), rngFloat(&rng));\n  var ro = cam.origin;\n  var rd = cam.dir;\n  let primaryDir = rd;\n\n  var L = vec3f(0.0);\n  var throughput = vec3f(1.0);\n  var inMedium = false;\n  var mediumSigma = vec3f(0.0);\n  var lastSpecular = true;\n  var prevPdf: f32 = 0.0;\n  var depthWritten = false;\n  var skipInst: u32 = 0xFFFFFFFFu;\n  var isFirstInteraction = true;\n  // M18：primary 命中線性深度（寫入 accum alpha 供下一幀重投影；天空 = 1e6）\n  var historyDepth: f32 = 1e6;\n\n  let nLights = params.info.z;\n  let nEmissive = params.info.w;\n  let selProb = params.emissive.y;\n\n  for (var bounce: i32 = 0; bounce < i32(maxBounces); bounce = bounce + 1) {\n    let tMin: f32 = select(1e-6, 0.0, bounce == 0);\n    let hit = traceClosest(ro, rd, tMin, 1e9, skipInst);\n    skipInst = 0xFFFFFFFFu;\n\n    // ---- 介質霧（flag bit4）：slab 內 analog 自由飛行（散射 albedo ω、吸收 1−ω） ----\n    let fogOn = (params.flags.x & 16u) != 0u && params.misc.x > 0.0;\n    if (fogOn) {\n      let tSegMax: f32 = select(1e5, hit.t, hit.hit);\n      let span = mediumSlabSpan(ro, rd, tSegMax);\n      let segLen = max(span.y - span.x, 0.0);\n      if (segLen > 0.0) {\n        let sigmaT = params.misc.x;\n        let fogAlb = clamp(params.fogAlbedo.rgb, vec3f(0.0), vec3f(1.0));\n        if (bounce + 1 < i32(maxBounces)) {\n          if (maxComponent3(fogAlb) <= 0.0) {\n            // ω = 0：純吸收，解析 Beer-Lambert 穿透率（與 analog 自由飛行同期望值、零變異數）\n            throughput = throughput * vec3f(exp(-sigmaT * segLen));\n          } else {\n            let uS = max(rngFloat(&rng), 1e-6);\n            var sFlight: f32 = 1e9;\n            if (fogNoiseAmount() <= 0.0) {\n              sFlight = -log(1.0 - uS) / sigmaT;\n            } else {\n              // M17：異質霧 — 以 16 步中點積分反演光深度（targetTau = −ln(1−uS)）求散射位置\n              let targetTau = -log(1.0 - uS);\n              let dsM = segLen / 16.0;\n              var accTau = 0.0;\n              for (var k = 0; k < 16; k = k + 1) {\n                let tMid = span.x + (f32(k) + 0.5) * dsM;\n                let dTau = sigmaT * fogLocalDensity(ro + rd * tMid) * dsM;\n                if (accTau + dTau >= targetTau) {\n                  let frac = select(0.0, (targetTau - accTau) / max(dTau, 1e-12), dTau > 0.0);\n                  sFlight = f32(k) * dsM + clamp(frac, 0.0, 1.0) * dsM;\n                  break;\n                }\n                accTau = accTau + dTau;\n              }\n            }\n            if (sFlight < segLen) {\n              let tScatter = span.x + sFlight;\n              let pScatter = ro + rd * tScatter;\n              throughput = throughput * fogAlb;\n              if (maxComponent3(throughput) < 1e-5) {\n                break;\n              }\n              let gFog = clamp(params.misc.w, -0.95, 0.95);\n              let localD = sampleHG(gFog, rngFloat(&rng), rngFloat(&rng));\n              let onbFog = buildONB(rd);\n              let newDir = safeNormalize(onbFog * localD, rd);\n              if (nLights > 0u) {\n                let cFog = neeFogLights(rd, pScatter, rngFloat(&rng), rngFloat(&rng), rngFloat(&rng), gFog);\n                L = L + throughput * emissionClamp(cFog, params.clamp.x);\n              }\n              prevPdf = phaseHG(dot(rd, newDir), gFog);\n              lastSpecular = false;\n              ro = pScatter + newDir * max(1e-4, tScatter * 1e-4);\n              rd = newDir;\n              continue;\n            }\n            // 未散射（事件機率 exp(−σ_t·segLen)）：analog 自由飛行已隱含穿透率，不再重複乘上 exp(−σ_t·segLen)\n          }\n        } else {\n          // 最後一次 bounce：不再取散射事件，僅套用 Beer-Lambert 穿透率\n          throughput = throughput * vec3f(exp(-sigmaT * segLen));\n        }\n      }\n    }\n\n    if (!hit.hit) {\n      let skyCol = skyRadiance(rd);\n      if (isFirstInteraction && !depthWritten) {\n        textureStore(gbufNormalDepth, pix, vec4f(0.0, 0.0, 1.0, 1e6));\n        textureStore(gbufAlbedo, pix, vec4f(sanitizeColor(skyCol), 1.0));\n        depthWritten = true;\n      }\n      // 太陽盤面：相機直視（primary 初始 lastSpecular=true）或鏡面彈跳後才加；\n      // 漫反射逃逸與介質霧散射後（lastSpecular=false）僅加 skyRadiance，太陽由各自 NEE 負責避免重複。\n      // M16：HDRI 模式天空已含太陽/環境輻射（skyCol 來自 HDRI），不再另加解析太陽盤面。\n      var skyContribution = skyCol;\n      if (lastSpecular && !hdriEnabled()) {\n        skyContribution = skyContribution + sunDiscRadiance(rd);\n      }\n      L = L + throughput * skyContribution;\n      break;\n    }\n\n    let tHit = hit.t;\n    if (inMedium) {\n      throughput = throughput * beerLambertTransmittance(mediumSigma, tHit);\n    }\n\n    let worldPos = ro + rd * tHit;\n    let inst = instances[hit.instanceId];\n    let instFlags = inst.instMeta.z;\n\n    let vs = sampleHitVertex(hit.triId, hit.u, hit.v);\n    let nL = vs.normal;\n    // 法線轉換：(M⁻¹)ᵀ n；w2l0..2 存的是反矩陣的「列」，故取列的線性組合（等價於列向量乘 Wᵀ）\n    var nW = nL.x * inst.w2l0.xyz + nL.y * inst.w2l1.xyz + nL.z * inst.w2l2.xyz;\n    nW = safeNormalize(nW, vec3f(0.0, 1.0, 0.0));\n    var tW = vec3f(\n      dot(inst.l2w0.xyz, vs.tangent.xyz),\n      dot(inst.l2w1.xyz, vs.tangent.xyz),\n      dot(inst.l2w2.xyz, vs.tangent.xyz)\n    );\n    tW = safeNormalize(tW, vec3f(1.0, 0.0, 0.0));\n    let detL = dot(inst.l2w0.xyz, cross(inst.l2w1.xyz, inst.l2w2.xyz));\n    let handed = select(-1.0, 1.0, detL >= 0.0) * vs.tangent.w;\n    let tangentW = vec4f(tW, handed);\n\n    // 幾何法線面向射線側\n    var gN = nW;\n    if (dot(gN, rd) > 0.0) {\n      gN = -gN;\n    }\n    let V = -rd;\n\n    let inp = SurfaceInput(\n      inst.instMeta.x,\n      inst.instMeta.w,\n      worldPos,\n      gN,\n      tangentW,\n      vs.uv,\n      vs.curvature,\n      V,\n      (instFlags & 2u) != 0u,\n      isFirstInteraction\n    );\n    let s = buildSurface(inp);\n\n    // 隨機覆蓋（opacity < 1）：以機率 opacity 著色，否則射線直穿並維持 primary 狀態\n    let isPrimary = isFirstInteraction;\n    if (s.opacity < 0.999 && bounce + 1 < i32(maxBounces)) {\n      if (rngFloat(&rng) >= s.opacity) {\n        ro = worldPos + rd * max(rayEps(worldPos, tHit) * 2.0, 1e-4);\n        lastSpecular = true;\n        prevPdf = 0.0;\n        continue;\n      }\n    }\n    isFirstInteraction = false;\n\n    let nView = s.guideN;\n    if (isPrimary && !depthWritten) {\n      let d = tHit * max(dot(primaryDir, camera.camForward.xyz), 1e-4);\n      let gAlbedo = sanitizeColor(s.albedo * s.ao);\n      textureStore(gbufNormalDepth, pix, vec4f(sanitizeColor(nView), d));\n      textureStore(gbufAlbedo, pix, vec4f(gAlbedo, clamp(s.roughness, 0.0, 1.0)));\n      historyDepth = d;\n      depthWritten = true;\n    }\n\n    // ---- 發光（含 MIS） ----\n    let emission = s.emissive;\n    if (maxComponent3(emission) > 0.0) {\n      if (isPrimary) {\n        L = L + throughput * emission;\n      } else if (lastSpecular) {\n        L = L + throughput * emission;\n      } else {\n        let wMis = emissiveHitMisWeightFull(inst, hit, rd, prevPdf);\n        L = L + throughput * emission * wMis;\n      }\n    }\n\n    // ---- NEE ----\n    if (nLights > 0u || nEmissive > 0u) {\n      var nee = vec3f(0.0);\n      var chooseEmissive = false;\n      if (nEmissive > 0u && nLights > 0u) {\n        chooseEmissive = rngFloat(&rng) < selProb;\n      } else if (nEmissive > 0u) {\n        chooseEmissive = true;\n      }\n      if (chooseEmissive) {\n        nee = sampleEmissiveNEE(s, worldPos, &rng);\n      } else {\n        let c = sampleAnalyticLights(s, worldPos, rngFloat(&rng), rngFloat(&rng), rngFloat(&rng));\n        nee = c / max(1.0 - selProb, 1e-4);\n      }\n      if (!isPrimary) {\n        nee = emissionClamp(nee, params.clamp.x);\n      }\n      L = L + throughput * nee;\n    }\n\n    if (bounce == i32(maxBounces) - 1) {\n      break;\n    }\n\n    // ---- 取樣下一事件 ----\n    var wi = vec3f(0.0, 1.0, 0.0);\n    var weight = vec3f(0.0);\n    var pdfVal: f32 = 0.0;\n    var isSpecular = false;\n    var ok = true;\n\n    let opaqueW = 1.0 - s.transmission;\n    var doGlass = false;\n    if (s.transmission > 0.0) {\n      let r = rngFloat(&rng);\n      doGlass = r < s.transmission;\n    }\n\n    if (doGlass) {\n      var iorEff = s.ior;\n      var dispWeight = vec3f(1.0);\n      if (s.dispersion > 0.0) {\n        let ch = rngNextU32(&rng) % 3u;\n        var offs: f32 = 0.0;\n        if (ch == 0u) { offs = -0.02 * s.dispersion; dispWeight = vec3f(3.0, 0.0, 0.0); }\n        else if (ch == 1u) { offs = 0.0; dispWeight = vec3f(0.0, 3.0, 0.0); }\n        else { offs = 0.02 * s.dispersion; dispWeight = vec3f(0.0, 0.0, 3.0); }\n        iorEff = max(1.01, s.ior + offs);\n      }\n      let entering = !inMedium;\n      let gs = sampleDielectric(s, entering, iorEff, &rng);\n      wi = gs.dir;\n      weight = gs.weight * dispWeight / max(s.transmission, 1e-4);\n      if (s.thickness > 0.0) {\n        // 薄片玻璃視為單一介面：吸收只套用於穿透（反射不穿越介質），並跳過同一實例的背面\n        if (gs.transmitted) {\n          let sigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);\n          let cosT = max(abs(dot(wi, s.N)), 0.05);\n          weight = weight * beerLambertTransmittance(sigma, s.thickness / cosT);\n          skipInst = hit.instanceId;\n        }\n      } else if (gs.transmitted) {\n        if (entering) {\n          inMedium = true;\n          mediumSigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);\n        } else {\n          inMedium = false;\n          mediumSigma = vec3f(0.0);\n        }\n      }\n      isSpecular = true;\n    } else {\n      let bs = sampleOpaqueBsdf(s, &rng);\n      wi = bs.wi;\n      weight = bs.weight;\n      pdfVal = bs.pdf;\n      if (s.transmission > 0.0) {\n        weight = weight / max(opaqueW, 1e-4);\n      }\n      ok = bs.ok;\n    }\n\n    if (!ok) {\n      break;\n    }\n    let wl = maxComponent3(weight);\n    if (!(wl >= 0.0) || wl > 1e12) {\n      break;\n    }\n    throughput = throughput * weight;\n    if (maxComponent3(throughput) < 1e-5) {\n      break;\n    }\n\n    prevPdf = pdfVal;\n    lastSpecular = isSpecular;\n\n    // Russian roulette\n    if (bounce + 1 >= i32(params.flags.z) && params.clamp.z > 0.0) {\n      let p = clamp(maxComponent3(throughput) * params.clamp.z, 0.05, 0.95);\n      if (rngFloat(&rng) > p) {\n        break;\n      }\n      throughput = throughput / p;\n    }\n\n    let offEps = rayEps(worldPos, tHit);\n    let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);\n    ro = worldPos + offN * offEps;\n    rd = safeNormalize(wi, vec3f(0.0, 1.0, 0.0));\n  }\n\n  var finalColor = L;\n  if (params.clamp.y > 0.0) {\n    finalColor = emissionClamp(finalColor, params.clamp.y);\n  }\n  finalColor = sanitizeColor(finalColor);\n\n  var acc = finalColor;\n  if (sampleIdx > 0u) {\n    var usedHistory = false;\n    if ((params.flags.x & 256u) != 0u && history.info.x > 0.5) {\n      if (history.info.z > 0.5) {\n        // M18：相機靜止——保持原同像素累積（與舊行為逐位元一致）\n        let prev = textureLoad(accumPrev, pix, 0).rgb;\n        acc = mix(prev, finalColor, 1.0 / (f32(sampleIdx) + 1.0));\n        usedHistory = true;\n      } else {\n        // M18：相機移動——以歷史線性深度重建世界點，投影回上一幀 UV 取樣（heuristic adaptive blend）\n        let isSky = historyDepth > 1e5;\n        let rayDir = safeNormalize(primaryDir, camera.camForward.xyz);\n        let cosF = max(dot(rayDir, camera.camForward.xyz), 1e-4);\n        let dist = select(historyDepth / cosF, 10000.0, isSky);\n        let wpos = camera.camPos.xyz + rayDir * dist;\n        let pc = history.prevViewProj * vec4f(wpos, 1.0);\n        if (pc.w > 1e-5) {\n          let ndc = pc.xy / pc.w;\n          let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);\n          if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {\n            let prev4 = historyFetch(uv);\n            let prevDepth = prev4.a;\n            let prevIsSky = prevDepth > 1e5;\n            let depthOk = (isSky && prevIsSky) ||\n              (!isSky && !prevIsSky && abs(prevDepth - historyDepth) <= 0.5 * max(prevDepth, 0.05));\n            if (depthOk) {\n              acc = mix(prev4.rgb, finalColor, 0.12);\n              usedHistory = true;\n            }\n          }\n        }\n      }\n    } else {\n      let prev = textureLoad(accumPrev, pix, 0).rgb;\n      acc = mix(prev, finalColor, 1.0 / (f32(sampleIdx) + 1.0));\n      usedHistory = true;\n    }\n    if (!usedHistory) {\n      acc = finalColor;\n    }\n  }\n  textureStore(accumOut, pix, vec4f(sanitizeColor(acc), clamp(historyDepth, 0.0, 1e6)));\n}\n",
  "procedural.wgsl": "// PrismRT procedural.wgsl — 3D 程序化微紋理（噪聲體積 + Triplanar）、微凹凸、舊化層、水面波紋\n// 需與 entry shader 共用全域：noiseTex / noiseSampler / params（皆由 entry 宣告）\n\nfn texNoise(p: vec3f) -> vec4f {\n  return textureSampleLevel(noiseTex, noiseSampler, p, 0.0);\n}\n\nfn triWeights(n: vec3f) -> vec3f {\n  let w = pow(abs(n) + vec3f(1e-4), vec3f(4.0));\n  return w / max(w.x + w.y + w.z, 1e-6);\n}\n\nfn applyStrength(r: ProcSample, k: f32) -> ProcSample {\n  return ProcSample(\n    mix(vec3f(1.0), r.albedoMul, k),\n    r.height * k,\n    r.roughnessAdd * k,\n    mix(1.0, r.ao, k)\n  );\n}\n\n// ---------------- 各程序化圖案（座標 q = pWorld * proceduralScale） ----------------\n\n// 1 清水模：板縫、對拉螺栓孔、細砂孔洞、色斑\nfn procConcrete(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let n1 = texNoise(q * 0.35).r;\n  let n2 = texNoise(q * 1.4).g;\n  let pore = texNoise(q * 6.0).b;\n  // 板縫：垂直縫（每 1.0 q）、水平縫（每 0.5 q）\n  let dx = abs(fract(q.x + 0.5) - 0.5);\n  let dy = abs(fract(q.y * 2.0 + 0.5) - 0.5) * 0.5;\n  let seam = 1.0 - smoothstep(0.0, 0.012, min(dx, dy));\n  // 對拉螺栓孔：每塊板中央\n  let hx = fract(q.x) - 0.5;\n  let hy = fract(q.y * 2.0) - 0.5;\n  let hr = length(vec2f(hx, hy * 0.5));\n  let hole = 1.0 - smoothstep(0.022, 0.04, hr);\n  let ring = (1.0 - smoothstep(0.04, 0.07, hr)) * smoothstep(0.022, 0.04, hr);\n  let pit = smoothstep(0.74, 0.9, pore) * (0.4 + 0.6 * detail);\n  var mul = 1.0 + (n1 - 0.5) * 0.2 + (n2 - 0.5) * 0.1;\n  mul = mul - seam * 0.22 - hole * 0.5 - ring * 0.08 - pit * 0.22;\n  let height = (n2 - 0.5) * 0.18 + (pore - 0.5) * 0.1 * detail - seam * 0.9 - hole * 1.4 - ring * 0.25 - pit * 0.35;\n  let rough = (n2 - 0.5) * 0.12 + pit * 0.12 + seam * 0.08;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 2 天然木材：年輪、纖維、導管\nfn procWood(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let warp = (texNoise(q * 0.35).r - 0.5) * 1.7 + (texNoise(q * 1.2).g - 0.5) * 0.45;\n  let radial = length(vec2f(q.x, q.z)) * 4.2;\n  let ringPhase = radial + warp;\n  let rings = 0.5 + 0.5 * sin(ringPhase * TWO_PI);\n  let late = smoothstep(0.55, 0.9, rings);\n  let fiber = texNoise(vec3f(q.x * 13.0, q.y * 0.7, q.z * 13.0)).b;\n  let pore = smoothstep(0.8, 0.94, texNoise(vec3f(q.x * 24.0, q.y * 1.1, q.z * 24.0)).b) * detail;\n  let knot = smoothstep(0.82, 0.95, texNoise(q * 0.22 + vec3f(7.3, 1.1, 4.7)).r);\n  let mul = vec3f(0.9 - late * 0.26 + (fiber - 0.5) * 0.32 - pore * 0.18 - knot * 0.2, 0.88 - late * 0.28 + (fiber - 0.5) * 0.3 - pore * 0.16 - knot * 0.22, 0.82 - late * 0.3 + (fiber - 0.5) * 0.28 - pore * 0.14 - knot * 0.24);\n  let height = (fiber - 0.5) * 0.5 - pore * 0.9 - late * 0.12 - knot * 0.4;\n  let rough = late * 0.06 + pore * 0.12;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 3 拉絲金屬：沿 Y 方向的方向性細髮絲紋\nfn procBrushedMetal(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let streakA = texNoise(vec3f(q.x * 1.6, q.y * 0.08, q.z * 1.6)).b;\n  let streakB = texNoise(vec3f(q.x * 4.5, q.y * 0.16, q.z * 4.5)).b;\n  let streakC = texNoise(vec3f(q.x * 12.0, q.y * 0.3, q.z * 12.0)).g * detail;\n  let st = streakA * 0.45 + streakB * 0.35 + streakC * 0.2;\n  let scratch = smoothstep(0.86, 0.97, streakB * streakA * 2.2) * detail;\n  let mul = vec3f(1.0 + (st - 0.5) * 0.12 + scratch * 0.1);\n  let height = (st - 0.5) * 0.7 - scratch * 0.4;\n  let rough = (st - 0.5) * 0.16 - scratch * 0.1;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 4 織布：經緯交織微凹凸（triplanar）\nfn weavePattern(uv: vec2f) -> vec2f {\n  let f = uv * 34.0;\n  let cell = floor(f);\n  let fr = fract(f);\n  let over = step(0.5, fract((cell.x + cell.y) * 0.5));\n  let hWarp = sin(fr.x * PI);\n  let hWeft = sin(fr.y * PI);\n  let gentle = 0.75 + 0.25 * sin((f.x + f.y) * PI * 0.5);\n  let h = mix(hWarp, hWeft, over) * gentle;\n  let tone = mix(0.55 + 0.45 * hWarp, 0.55 + 0.45 * hWeft, over);\n  return vec2f(h, tone);\n}\n\nfn procFabric(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {\n  let w = triWeights(n);\n  let px = weavePattern(p.yz * s);\n  let py = weavePattern(p.xz * s);\n  let pz = weavePattern(p.xy * s);\n  let weave = w.x * px + w.y * py + w.z * pz;\n  let fuzz = texNoise(p * s * 3.5).b;\n  let fuzz2 = texNoise(p * s * 9.0).g * detail;\n  let mul = vec3f(0.84 + weave.y * 0.24 + (fuzz - 0.5) * 0.1);\n  let height = (weave.x - 0.5) * 1.5 + (fuzz - 0.5) * 0.5 + (fuzz2 - 0.5) * 0.25;\n  let rough = (fuzz - 0.5) * 0.1;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 5 石材：色斑、礦脈裂隙、顆粒\nfn procStone(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let n1 = texNoise(q * 0.3).r;\n  let n2 = texNoise(q * 1.1).g;\n  let veinField = abs(texNoise(q * 0.42 + vec3f(3.1, 1.7, 9.2)).g - 0.5);\n  let crack = (1.0 - smoothstep(0.0, 0.028, veinField)) * smoothstep(0.25, 0.55, n1);\n  let grain = texNoise(q * 4.0).b;\n  let speck = smoothstep(0.82, 0.95, texNoise(q * 9.0).b) * detail;\n  let mul = 0.86 + (n1 - 0.5) * 0.32 + (n2 - 0.5) * 0.2 - crack * 0.4 + speck * 0.25;\n  let height = (n2 - 0.5) * 0.7 + (grain - 0.5) * 0.45 * detail - crack * 0.9 + speck * 0.2;\n  let rough = (n2 - 0.5) * 0.14 + crack * 0.1;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 6 柏油：骨料顆粒與膠結料\nfn procAsphalt(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let agg = texNoise(q * 5.5).a;\n  let agg2 = texNoise(q * 11.0).a;\n  let grain = texNoise(q * 9.0).b;\n  let stone = 1.0 - smoothstep(0.15, 0.5, min(agg, agg2 * 1.15));\n  let mul = 0.72 + stone * 0.5 + (grain - 0.5) * 0.22 * detail;\n  let height = stone * 0.9 + (grain - 0.5) * 0.4;\n  let rough = (grain - 0.5) * 0.1 - stone * 0.05;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 7 泥土：土塊、小石\nfn procSoil(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let n1 = texNoise(q * 0.55).r;\n  let clump = texNoise(q * 2.8).g;\n  let peb = texNoise(q * 5.0).a;\n  let fine = texNoise(q * 8.0).b * detail;\n  let stone = 1.0 - smoothstep(0.08, 0.32, peb);\n  let mul = 0.78 + (n1 - 0.5) * 0.36 + (clump - 0.5) * 0.22 + stone * 0.22;\n  let height = (clump - 0.5) * 1.2 + stone * 0.7 + (fine - 0.5) * 0.35;\n  let rough = (clump - 0.5) * 0.08;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 8 苔蘚：蓬鬆簇狀\nfn procMoss(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let n1 = texNoise(q * 1.6).r;\n  let tuft = texNoise(q * 5.5).g;\n  let speck = texNoise(q * 12.0).b * detail;\n  let mul = vec3f(0.78 + tuft * 0.36, 0.86 + tuft * 0.26, 0.74 + n1 * 0.2);\n  let height = (tuft - 0.5) * 1.5 + (speck - 0.5) * 0.6;\n  let rough = (speck - 0.5) * 0.08;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 9 白灰泥：抹刀波紋與細孔\nfn procPlaster(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let trowel = texNoise(vec3f(q.x * 0.7, q.y * 2.6, q.z * 0.7)).g;\n  let n2 = texNoise(q * 1.9).r;\n  let pit = smoothstep(0.86, 0.95, texNoise(q * 7.0).b) * detail;\n  let mul = 0.95 + (trowel - 0.5) * 0.09 + (n2 - 0.5) * 0.06 - pit * 0.12;\n  let height = (trowel - 0.5) * 0.55 + (n2 - 0.5) * 0.28 - pit * 0.5;\n  let rough = (n2 - 0.5) * 0.06;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 10 葉片：逐實例色偏（向陽亮綠／內層深橄欖／3–5% 微黃老葉）＋葉脈\nfn procLeaf(p: vec3f, n: vec3f, s: f32, detail: f32, seed: u32) -> ProcSample {\n  let h1 = fract(f32(seed) * 0.6180339887);\n  let h2 = fract(f32(seed) * 0.7548776662);\n  let h3 = fract(f32(seed) * 0.5698402910);\n  var tint = vec3f(1.0);\n  if (h3 < 0.045) {\n    tint = vec3f(2.1, 1.55, 0.42) * (0.82 + 0.36 * h1);\n  } else if (h1 < 0.45) {\n    tint = mix(vec3f(0.60, 0.68, 0.56), vec3f(0.94, 1.0, 0.84), h2);\n  } else {\n    tint = mix(vec3f(1.0, 1.05, 0.86), vec3f(1.34, 1.24, 0.9), h2);\n  }\n  let q = p * s;\n  let mottle = texNoise(q * 1.6).r;\n  // 世界空間葉脈條紋（沿葉片局部座標未知，以 triplanar 投影條紋近似）\n  let w = triWeights(n);\n  let vx = abs(fract(p.z * s * 3.2) - 0.5);\n  let vy = abs(fract(p.x * s * 3.2) - 0.5);\n  let vz = abs(fract(p.y * s * 3.2) - 0.5);\n  let vein = w.x * (1.0 - smoothstep(0.0, 0.08, vx)) + w.y * (1.0 - smoothstep(0.0, 0.08, vy)) + w.z * (1.0 - smoothstep(0.0, 0.08, vz));\n  let fine = texNoise(q * 6.0).b * detail;\n  let mul = tint * (0.86 + 0.26 * mottle) * (1.0 - vein * 0.12) * (0.96 + 0.08 * fine);\n  let height = (mottle - 0.5) * 0.6 - vein * 0.55 + (fine - 0.5) * 0.25;\n  let rough = (mottle - 0.5) * 0.1 + vein * 0.06;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 11 玻璃微塵與水漬\nfn procGlassMicro(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let dustField = texNoise(q * 4.0).b;\n  let dust = smoothstep(0.7, 0.9, dustField) * (0.4 + 0.6 * detail);\n  let stain = smoothstep(0.5, 0.72, texNoise(q * 0.5).g);\n  let smudge = texNoise(q * 1.4).r;\n  let mul = 1.0 - dust * 0.08 - stain * 0.05;\n  let height = dust * 0.45 + stain * 0.35 * smudge;\n  let rough = dust * 0.28 + stain * 0.2 + (smudge - 0.5) * 0.06;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 12 釉面陶瓷：釉面波紋\nfn procCeramic(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let wave = texNoise(vec3f(q.x * 1.1, q.y * 1.5, q.z * 1.1)).g;\n  let peel = texNoise(q * 9.0).b * detail;\n  let mul = 1.0 + (wave - 0.5) * 0.05;\n  let height = (wave - 0.5) * 0.75 + (peel - 0.5) * 0.3;\n  let rough = (wave - 0.5) * 0.05;\n  return ProcSample(vec3f(mul), height, rough, 1.0);\n}\n\n// 13 玉石：絮狀紋理與色帶\nfn procJade(p: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let n1 = texNoise(q * 0.45).r;\n  let n2 = texNoise(q * 1.3).g;\n  let cloud = smoothstep(0.42, 0.72, texNoise(q * 0.7 + vec3f(4.0, 2.0, 1.0)).r);\n  let fine = texNoise(q * 6.0).b * detail;\n  let mul = vec3f(0.86 + n1 * 0.22, 0.92 + n2 * 0.16, 0.88 + cloud * 0.2) * (0.97 + 0.06 * fine);\n  let height = (n1 - 0.5) * 0.45 + (fine - 0.5) * 0.2;\n  let rough = (n2 - 0.5) * 0.07;\n  return ProcSample(mul, height, rough, 1.0);\n}\n\n// 14 錯縫磚牆：0.5 × 0.19 交錯磚塊、砂漿縫、逐磚色差與高度抖動\nfn procHash12(v: vec2f) -> f32 {\n  var p = fract(vec3f(v.x, v.y, v.x) * 0.1031);\n  p = p + vec3f(dot(p, p.yzx + vec3f(33.33)));\n  return fract((p.x + p.y) * p.z);\n}\n\nfn brickFace(uv: vec2f) -> ProcSample {\n  let bw: f32 = 0.5;\n  let bh: f32 = 0.19;\n  let ny = uv.y / bh;\n  let row = floor(ny);\n  let odd = row - 2.0 * floor(row * 0.5);\n  let nx = uv.x / bw + odd * 0.5;\n  let col = floor(nx);\n  let fx = nx - col;\n  let fy = ny - row;\n  let edge = min(min(fx, 1.0 - fx) * bw, min(fy, 1.0 - fy) * bh);\n  let mortar = 1.0 - smoothstep(0.004, 0.012, edge);\n  let bevel = 1.0 - smoothstep(0.010, 0.032, edge);\n  let h1 = procHash12(vec2f(col + 5.0, row + 11.0));\n  let h2 = procHash12(vec2f(col + 41.0, row - 17.0));\n  let h3 = procHash12(vec2f(col - 29.0, row + 61.0));\n  // 逐磚色調（暖紅棕為主，略帶冷暖差）\n  let tone = 0.86 + 0.26 * h1;\n  let brickMul = vec3f(\n    tone * (0.98 + 0.06 * h2),\n    tone * (0.94 + 0.08 * h2),\n    tone * (0.92 + 0.10 * h3)\n  );\n  let mortarMul = vec3f(0.52, 0.53, 0.55) * (0.82 + 0.3 * h2);\n  let mul = mix(brickMul, mortarMul, mortar);\n  // 磚面微幅高度抖動 + 邊緣倒角；砂漿為凹陷低點\n  let jitter = (h3 - 0.5) * 0.3 + (h2 - 0.5) * 0.12;\n  let faceH = 0.55 + jitter - bevel * 0.35;\n  let height = mix(faceH, -0.8, mortar);\n  let rough = mix((h1 - 0.5) * 0.12, 0.2, mortar);\n  let ao = clamp(mix(1.0, 0.55, mortar) * (1.0 - bevel * 0.25), 0.0, 1.0);\n  return ProcSample(mul, height, rough, ao);\n}\n\nfn procBrick(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let dt = clamp(detail, 0.0, 2.0);\n  let an = abs(n);\n  // 硬式 triplanar 投影：結構化磚紋只取主軸平面，避免混合造成鬼影\n  var cell: ProcSample;\n  if (an.z >= an.x && an.z >= an.y) {\n    cell = brickFace(q.xy);\n  } else if (an.x >= an.y) {\n    cell = brickFace(q.zy);\n  } else {\n    cell = brickFace(q.xz);\n  }\n  let low = texNoise(q * 0.8 + vec3f(2.3, 5.1, 1.7)).r;\n  let grain = texNoise(q * 10.0).b;\n  let grainMul = (0.92 + 0.14 * low) * (0.95 + 0.08 * grain * dt);\n  let mul = cell.albedoMul * grainMul;\n  let height = cell.height + (grain - 0.5) * 0.18 * dt;\n  let rough = cell.roughnessAdd + (low - 0.5) * 0.08;\n  let ao = clamp(cell.ao, 0.0, 1.0);\n  return ProcSample(mul, height, rough, ao);\n}\n\n// 15 和瓦屋頂：沿坡面延伸的圓弧瓦壟 × 0.3 寬、0.42 長的疊瓦階梯\nfn roofTileCell(uv: vec2f) -> ProcSample {\n  let tw: f32 = 0.3;\n  let tl: f32 = 0.42;\n  let nx = uv.x / tw;\n  let ny = uv.y / tl;\n  let col = floor(nx);\n  let row = floor(ny);\n  let ux = nx - col;\n  let vy = ny - row;\n  // 圓弧瓦壟（谷 0、脊 1）與疊瓦階梯（v 順坡遞增，接縫處落階）\n  let hump = 0.5 - 0.5 * cos(TWO_PI * ux);\n  let ridge = pow(max(hump, 0.0), 0.85);\n  let valley = 1.0 - smoothstep(0.0, 0.5, hump);\n  let stepShadow = 1.0 - smoothstep(0.0, 0.26, vy);\n  let lip = smoothstep(0.84, 1.0, vy);\n  let h1 = procHash12(vec2f(col + 13.0, row + 29.0));\n  let h2 = procHash12(vec2f(col - 31.0, row + 7.0));\n  let jitter = (h1 - 0.5) * 0.14;\n  let height = ridge * 1.1 + vy * 0.6 + lip * 0.22 + jitter - stepShadow * 0.5;\n  let shade = (0.78 + 0.24 * ridge) * (1.0 - 0.42 * stepShadow) * (0.94 + 0.12 * h2);\n  let tint = mix(vec3f(0.9, 0.94, 1.0), vec3f(1.0), ridge);\n  let mul = tint * shade;\n  let rough = 0.05 + valley * 0.16 + stepShadow * 0.24 + lip * 0.06 + (h2 - 0.5) * 0.06;\n  let ao = clamp((0.6 + 0.4 * ridge) * (1.0 - 0.42 * stepShadow) * (1.0 - 0.18 * lip), 0.0, 1.0);\n  return ProcSample(mul, height, rough, ao);\n}\n\nfn procRoofTile(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {\n  let q = p * s;\n  let dt = clamp(detail, 0.0, 2.0);\n  let an = abs(n);\n  // 屋頂主導時投影至 XZ，其餘依法線主軸投影至立面，避免多面疊加鬼影\n  var cell: ProcSample;\n  if (an.y >= 0.45 || (an.y >= an.x && an.y >= an.z)) {\n    // 以法線水平分量為下坡方向（法線翻面時取反），瓦壟沿落水線延伸\n    let h = select(-n.xz, n.xz, n.y >= 0.0);\n    let hl = length(h);\n    let dir = select(vec2f(0.0, 1.0), h / max(hl, 1e-6), hl > 1e-4);\n    let side = vec2f(-dir.y, dir.x);\n    cell = roofTileCell(vec2f(dot(q.xz, side), dot(q.xz, dir)));\n  } else if (an.z >= an.x) {\n    // XY 面（法線 Z）：u 沿 X、v 沿 -Y（順坡向下）\n    cell = roofTileCell(vec2f(q.x, -q.y));\n  } else {\n    // ZY 面（法線 X）：u 沿 Z、v 沿 -Y\n    cell = roofTileCell(vec2f(q.z, -q.y));\n  }\n  let grime = texNoise(q * 1.3 + vec3f(7.0, 3.0, 5.0)).g;\n  let fine = texNoise(q * 11.0).b;\n  let dust = (0.92 + 0.14 * grime) * (0.96 + 0.08 * fine * dt);\n  let mul = cell.albedoMul * dust;\n  let height = cell.height + (fine - 0.5) * 0.15 * dt;\n  let rough = cell.roughnessAdd + (grime - 0.5) * 0.06;\n  let ao = clamp(cell.ao, 0.0, 1.0);\n  return ProcSample(mul, height, rough, ao);\n}\n\n// ---------------- 自訂程序化註冊注入區 ----------------\n// __PRISM_CUSTOM_FUNCTIONS__\n\nfn prismProceduralCustom(id: u32, p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample {\n  // __PRISM_CUSTOM_SWITCH__\n  return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0);\n}\n\n// ---------------- 統一評估入口 ----------------\n\nfn evalProcedural(id: u32, p: vec3f, n: vec3f, curv: f32, seed: u32, scale: f32, detail: f32, strength: f32) -> ProcSample {\n  if (id == 0u) {\n    return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0);\n  }\n  if (id >= 64u) {\n    let c = prismProceduralCustom(id, p, n, curv, seed);\n    return applyStrength(c, strength);\n  }\n  let s = max(scale, 1e-4);\n  let d = max(detail, 0.0);\n  switch (id) {\n    case 1u: { return applyStrength(procConcrete(p, s, d), strength); }\n    case 2u: { return applyStrength(procWood(p, s, d), strength); }\n    case 3u: { return applyStrength(procBrushedMetal(p, s, d), strength); }\n    case 4u: { return applyStrength(procFabric(p, n, s, d), strength); }\n    case 5u: { return applyStrength(procStone(p, s, d), strength); }\n    case 6u: { return applyStrength(procAsphalt(p, s, d), strength); }\n    case 7u: { return applyStrength(procSoil(p, s, d), strength); }\n    case 8u: { return applyStrength(procMoss(p, s, d), strength); }\n    case 9u: { return applyStrength(procPlaster(p, s, d), strength); }\n    case 10u: { return applyStrength(procLeaf(p, n, s, d, seed), strength); }\n    case 11u: { return applyStrength(procGlassMicro(p, s, d), strength); }\n    case 12u: { return applyStrength(procCeramic(p, s, d), strength); }\n    case 13u: { return applyStrength(procJade(p, s, d), strength); }\n    case 14u: { return applyStrength(procBrick(p, n, s, d), strength); }\n    case 15u: { return applyStrength(procRoofTile(p, n, s, d), strength); }\n    default: { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }\n  }\n}\n\n// ---------------- 微凹凸：由程序化高度場擾動法線 ----------------\n\nfn microBumpNormal(N: vec3f, T: vec3f, B: vec3f, p: vec3f, mat: Material, seed: u32) -> vec3f {\n  let bump = mat.micro.x;\n  if (bump <= 0.0 || mat.flags.x == 0u) {\n    return N;\n  }\n  let scale = mat.micro.y;\n  let detail = mat.micro.z;\n  let strength = mat.micro.w;\n  let eps: f32 = 0.0015;\n  let id = mat.flags.x;\n  let h0 = evalProcedural(id, p, N, 0.0, seed, scale, detail, strength).height;\n  let ht = evalProcedural(id, p + T * eps, N, 0.0, seed, scale, detail, strength).height;\n  let hb = evalProcedural(id, p + B * eps, N, 0.0, seed, scale, detail, strength).height;\n  let dhdu = (ht - h0) / eps;\n  let dhdv = (hb - h0) / eps;\n  // 限制斜率避免高頻爆走\n  let su = clamp(dhdu * bump, -1.5, 1.5);\n  let sv = clamp(dhdv * bump, -1.5, 1.5);\n  return normalize(N - T * su - B * sv);\n}\n\n// ---------------- 舊化層（Weathering） ----------------\n\nstruct WeatherResult {\n  albedoMul: vec3f,\n  roughnessAdd: f32,\n  heightAdd: f32,\n};\n\nfn applyWeathering(mat: Material, p: vec3f, n: vec3f, curv: f32, seed: u32) -> WeatherResult {\n  var mul = vec3f(1.0);\n  var roughAdd: f32 = 0.0;\n  var heightAdd: f32 = 0.0;\n\n  let cavity = mat.weathering.x;\n  let edgeWear = mat.weathering.y;\n  let edgeWidth = max(mat.weathering.z, 0.0015);\n  let bottomWet = mat.weathering.w;\n  let wetHeight = mat.weather2.x;\n  let scratches = mat.weather2.y;\n  let dirt = mat.weather2.z;\n\n  // 接縫髒污（Cavity / Crevice AO 近似）：凹曲率 + 低頻孔隙噪聲\n  if (cavity > 0.0 || dirt > 0.0) {\n    let d1 = texNoise(p * 2.4 + vec3f(f32(seed) * 0.017)).g;\n    let drip = texNoise(vec3f(p.x * 3.2, p.y * 0.45, p.z * 3.2)).b;\n    let crevice = max(-curv, 0.0) * 1.25 + smoothstep(0.55, 0.82, d1) * 0.55;\n    let cav = clamp(cavity * crevice, 0.0, 0.85);\n    let dirtAmt = clamp(dirt * (0.35 + 0.65 * smoothstep(0.35, 0.75, d1 * 0.6 + drip * 0.5)), 0.0, 0.85);\n    mul = mul * (1.0 - cav * 0.55) * (1.0 - dirtAmt * 0.32);\n    roughAdd = roughAdd + cav * 0.1 + dirtAmt * 0.12;\n    heightAdd = heightAdd + dirtAmt * 0.15;\n  }\n\n  // 稜角磨損（Edge Wear）：凸曲率 + 高頻崩角噪聲\n  if (edgeWear > 0.0) {\n    let chipFreq = 0.6 / edgeWidth;\n    let chip = texNoise(p * chipFreq).b;\n    let edgeMask = smoothstep(0.015, 0.1, curv) * edgeWear * (0.35 + 0.65 * smoothstep(0.35, 0.65, chip));\n    let wearCol = 1.0 + edgeMask * 0.55;\n    mul = mix(mul, mul * vec3f(wearCol), clamp(edgeMask * 1.4, 0.0, 1.0));\n    roughAdd = roughAdd + edgeMask * 0.14;\n    heightAdd = heightAdd - edgeMask * 0.25;\n  }\n\n  // 底部潮濕：低於 wetHeight 的區域變暗、變光滑\n  if (bottomWet > 0.0) {\n    let wet = bottomWet * (1.0 - smoothstep(wetHeight - 0.05, wetHeight + 0.015, p.y));\n    let dampNoise = 0.75 + 0.25 * texNoise(p * 5.0).g;\n    let w = clamp(wet * dampNoise, 0.0, 1.0);\n    mul = mul * (1.0 - w * 0.42);\n    roughAdd = roughAdd - w * 0.38;\n  }\n\n  // 細微表面刮痕\n  if (scratches > 0.0) {\n    let st = texNoise(vec3f(p.x * 52.0, p.y * 2.0, p.z * 52.0)).b * texNoise(p * 7.0 + vec3f(2.0)).g;\n    let sc = smoothstep(0.34, 0.5, st) * scratches;\n    mul = mul * (1.0 + sc * 0.22);\n    roughAdd = roughAdd + sc * 0.22;\n    heightAdd = heightAdd + sc * 0.1;\n  }\n\n  return WeatherResult(mul, roughAdd, heightAdd);\n}\n\n// ---------------- 水面波紋擾動法線 ----------------\n\nfn waterRippleNormal(worldXZ: vec2f, time: f32, scale: f32, strength: f32) -> vec3f {\n  let p = worldXZ * scale;\n  let t = time;\n  var g = vec2f(0.0, 0.0);\n  g = g + vec2f(1.0, 0.35) * cos(dot(p, vec2f(1.0, 0.35)) * 2.1 + t * 1.15) * 0.5;\n  g = g + vec2f(-0.45, 1.0) * cos(dot(p, vec2f(-0.45, 1.0)) * 3.3 + t * 1.5) * 0.32;\n  g = g + vec2f(0.7, -0.8) * cos(dot(p, vec2f(0.7, -0.8)) * 5.7 + t * 2.05) * 0.18;\n  let e: f32 = 0.03;\n  let tt = t * 0.22;\n  let n0 = texNoise(vec3f(p.x, p.y, tt)).b;\n  let nx = texNoise(vec3f(p.x + e, p.y, tt)).b;\n  let ny = texNoise(vec3f(p.x, p.y + e, tt)).b;\n  g = g + vec2f(nx - n0, ny - n0) * (10.0 / e) * 0.06;\n  let st = clamp(strength, 0.0, 1.0);\n  g = g * st;\n  return normalize(vec3f(-g.x, 1.0, -g.y));\n}\n",
};
globalThis.__PRISM_INLINE_SHADERS__ = INLINED_SHADERS;

const __factories = Object.create(null);
function __def(id, factory) { __factories[id] = factory; }

// ---- core/math.js ----
__def("core/math.js", function(__exports, __req) {
// PrismRT 數學函式庫：column-major Mat4、右手座標系（Y 向上、相機看 -Z）

const EPSILON = 1e-6;
const PI = Math.PI;
const TWO_PI = Math.PI * 2;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function clamp(x, min, max) { return x < min ? min : x > max ? max : x; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
function degToRad(d) { return d * DEG2RAD; }
function radToDeg(r) { return r * RAD2DEG; }

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function linearToSrgb(c) {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
/** 0xRRGGBB（sRGB）→ linear RGB 三元組 */
function colorFromHex(hex) {
  const r = ((hex >> 16) & 255) / 255;
  const g = ((hex >> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

class Vec2 {
  constructor(x = 0, y = 0) { this.isVector2 = true; this.x = x; this.y = y; }
  set(x, y) { this.x = x; this.y = y; return this; }
  copy(v) { this.x = v.x; this.y = v.y; return this; }
  clone() { return new Vec2(this.x, this.y); }
  add(v) { this.x += v.x; this.y += v.y; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; return this; }
  scale(s) { this.x *= s; this.y *= s; return this; }
  dot(v) { return this.x * v.x + this.y * v.y; }
  length() { return Math.hypot(this.x, this.y); }
  normalize() { const l = Math.hypot(this.x, this.y) || 1; this.x /= l; this.y /= l; return this; }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y); }
  toArray() { return [this.x, this.y]; }
}

class Vec3 {
  constructor(x = 0, y = 0, z = 0) { this.isVector3 = true; this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vec3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  addVectors(a, b) { this.x = a.x + b.x; this.y = a.y + b.y; this.z = a.z + b.z; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }
  mul(v) { this.x *= v.x; this.y *= v.y; this.z *= v.z; return this; }
  scale(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  negate() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  cross(v) { return this.crossVectors(this, v); }
  crossVectors(a, b) {
    const ax = a.x, ay = a.y, az = a.z, bx = b.x, by = b.y, bz = b.z;
    this.x = ay * bz - az * by; this.y = az * bx - ax * bz; this.z = ax * by - ay * bx;
    return this;
  }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSq()); }
  normalize() { const l = this.length(); if (l > 0) { this.x /= l; this.y /= l; this.z /= l; } return this; }
  setLength(l) { return this.normalize().scale(l); }
  lerp(v, t) { this.x += (v.x - this.x) * t; this.y += (v.y - this.y) * t; this.z += (v.z - this.z) * t; return this; }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
  distanceToSquared(v) { const dx = this.x - v.x, dy = this.y - v.y, dz = this.z - v.z; return dx * dx + dy * dy + dz * dz; }
  applyMat4(m) {
    const e = m.elements, x = this.x, y = this.y, z = this.z;
    const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15] || 1);
    this.x = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
    this.y = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
    this.z = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
    return this;
  }
  transformQuat(q) {
    const x = this.x, y = this.y, z = this.z, qx = q.x, qy = q.y, qz = q.z, qw = q.w;
    const ix = qw * x + qy * z - qz * y;
    const iy = qw * y + qz * x - qx * z;
    const iz = qw * z + qx * y - qy * x;
    const iw = -qx * x - qy * y - qz * z;
    this.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
    this.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
    this.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
    return this;
  }
  angleTo(v) {
    const denom = Math.sqrt(this.lengthSq() * v.lengthSq());
    if (denom === 0) return Math.PI / 2;
    return Math.acos(clamp(this.dot(v) / denom, -1, 1));
  }
  equals(v, eps = EPSILON) {
    return Math.abs(this.x - v.x) <= eps && Math.abs(this.y - v.y) <= eps && Math.abs(this.z - v.z) <= eps;
  }
  fromArray(a, offset = 0) { this.x = a[offset]; this.y = a[offset + 1]; this.z = a[offset + 2]; return this; }
  toArray(a = [], offset = 0) { a[offset] = this.x; a[offset + 1] = this.y; a[offset + 2] = this.z; return a; }
}

class Vec4 {
  constructor(x = 0, y = 0, z = 0, w = 0) { this.isVector4 = true; this.x = x; this.y = y; this.z = z; this.w = w; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; this.w = v.w; return this; }
  clone() { return new Vec4(this.x, this.y, this.z, this.w); }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z + this.w * v.w; }
  toArray() { return [this.x, this.y, this.z, this.w]; }
}

class Quat {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.isQuaternion = true; this.x = x; this.y = y; this.z = z; this.w = w; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  clone() { return new Quat(this.x, this.y, this.z, this.w); }
  identity() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; return this; }
  setFromAxisAngle(axis, angle) {
    const half = angle / 2, s = Math.sin(half);
    this.x = axis.x * s; this.y = axis.y * s; this.z = axis.z * s; this.w = Math.cos(half);
    return this;
  }
  setFromEuler(x, y, z, order = 'XYZ') {
    const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2);
    const s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
    if (order === 'XYZ') {
      this.x = s1 * c2 * c3 + c1 * s2 * s3;
      this.y = c1 * s2 * c3 - s1 * c2 * s3;
      this.z = c1 * c2 * s3 + s1 * s2 * c3;
      this.w = c1 * c2 * c3 - s1 * s2 * s3;
    } else if (order === 'YXZ') {
      this.x = s1 * c2 * c3 + c1 * s2 * s3;
      this.y = c1 * s2 * c3 - s1 * c2 * s3;
      this.z = c1 * c2 * s3 - s1 * s2 * c3;
      this.w = c1 * c2 * c3 + s1 * s2 * s3;
    } else {
      throw new Error(`PrismRT: Quat.setFromEuler unsupported order "${order}"`);
    }
    return this;
  }
  setFromRotationMatrix(m) {
    const te = m.elements;
    const m11 = te[0], m12 = te[4], m13 = te[8];
    const m21 = te[1], m22 = te[5], m23 = te[9];
    const m31 = te[2], m32 = te[6], m33 = te[10];
    const trace = m11 + m22 + m33;
    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1.0);
      this.w = 0.25 / s; this.x = (m32 - m23) * s; this.y = (m13 - m31) * s; this.z = (m21 - m12) * s;
    } else if (m11 > m22 && m11 > m33) {
      const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
      this.w = (m32 - m23) / s; this.x = 0.25 * s; this.y = (m12 + m21) / s; this.z = (m13 + m31) / s;
    } else if (m22 > m33) {
      const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
      this.w = (m13 - m31) / s; this.x = (m12 + m21) / s; this.y = 0.25 * s; this.z = (m23 + m32) / s;
    } else {
      const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
      this.w = (m21 - m12) / s; this.x = (m13 + m31) / s; this.y = (m23 + m32) / s; this.z = 0.25 * s;
    }
    return this;
  }
  multiply(q) { return this.multiplyQuaternions(this, q); }
  premultiply(q) { return this.multiplyQuaternions(q, this); }
  multiplyQuaternions(a, b) {
    const qax = a.x, qay = a.y, qaz = a.z, qaw = a.w;
    const qbx = b.x, qby = b.y, qbz = b.z, qbw = b.w;
    this.x = qax * qbw + qaw * qbx + qay * qbz - qaz * qby;
    this.y = qay * qbw + qaw * qby + qaz * qbx - qax * qbz;
    this.z = qaz * qbw + qaw * qbz + qax * qby - qay * qbx;
    this.w = qaw * qbw - qax * qbx - qay * qby - qaz * qbz;
    return this;
  }
  conjugate() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this; }
  invert() { return this.conjugate(); }
  normalize() {
    const l = Math.hypot(this.x, this.y, this.z, this.w);
    if (l > 0) { this.x /= l; this.y /= l; this.z /= l; this.w /= l; }
    return this;
  }
  slerp(qb, t) {
    if (t === 0) return this;
    if (t === 1) return this.copy(qb);
    const x = this.x, y = this.y, z = this.z, w = this.w;
    let cosHalfTheta = w * qb.w + x * qb.x + y * qb.y + z * qb.z;
    let qbx = qb.x, qby = qb.y, qbz = qb.z, qbw = qb.w;
    if (cosHalfTheta < 0) { cosHalfTheta = -cosHalfTheta; qbx = -qbx; qby = -qby; qbz = -qbz; qbw = -qbw; }
    if (cosHalfTheta >= 1.0) return this;
    const sinHalfTheta = Math.sqrt(1 - cosHalfTheta * cosHalfTheta);
    if (sinHalfTheta < EPSILON) {
      this.x = 0.5 * (x + qbx); this.y = 0.5 * (y + qby); this.z = 0.5 * (z + qbz); this.w = 0.5 * (w + qbw);
      return this;
    }
    const theta = Math.acos(cosHalfTheta);
    const ra = Math.sin((1 - t) * theta) / sinHalfTheta;
    const rb = Math.sin(t * theta) / sinHalfTheta;
    this.x = x * ra + qbx * rb; this.y = y * ra + qby * rb; this.z = z * ra + qbz * rb; this.w = w * ra + qbw * rb;
    return this;
  }
  rotateVec3(v) { return v.clone().transformQuat(this); }
  equals(q, eps = EPSILON) {
    return Math.abs(this.x - q.x) <= eps && Math.abs(this.y - q.y) <= eps && Math.abs(this.z - q.z) <= eps && Math.abs(this.w - q.w) <= eps;
  }
  toArray() { return [this.x, this.y, this.z, this.w]; }
}

class Mat4 {
  constructor(elements) {
    this.elements = new Float32Array(16);
    if (elements) this.elements.set(elements);
    else this.elements[0] = this.elements[5] = this.elements[10] = this.elements[15] = 1;
  }
  identity() {
    const e = this.elements;
    e[0] = 1; e[1] = 0; e[2] = 0; e[3] = 0;
    e[4] = 0; e[5] = 1; e[6] = 0; e[7] = 0;
    e[8] = 0; e[9] = 0; e[10] = 1; e[11] = 0;
    e[12] = 0; e[13] = 0; e[14] = 0; e[15] = 1;
    return this;
  }
  /** 以 row-major 參數設定（與 three.js 相同慣例） */
  set(n11, n12, n13, n14, n21, n22, n23, n24, n31, n32, n33, n34, n41, n42, n43, n44) {
    const e = this.elements;
    e[0] = n11; e[4] = n12; e[8] = n13; e[12] = n14;
    e[1] = n21; e[5] = n22; e[9] = n23; e[13] = n24;
    e[2] = n31; e[6] = n32; e[10] = n33; e[14] = n34;
    e[3] = n41; e[7] = n42; e[11] = n43; e[15] = n44;
    return this;
  }
  copy(m) { this.elements.set(m.elements); return this; }
  clone() { return new Mat4(this.elements); }
  fromArray(a, offset = 0) { for (let i = 0; i < 16; i++) this.elements[i] = a[offset + i]; return this; }
  toArray(a = [], offset = 0) { for (let i = 0; i < 16; i++) a[offset + i] = this.elements[i]; return a; }
  multiply(m) { return this.multiplyMatrices(this, m); }
  premultiply(m) { return this.multiplyMatrices(m, this); }
  multiplyMatrices(a, b) {
    const ae = a.elements, be = b.elements, te = this.elements;
    const a11 = ae[0], a12 = ae[4], a13 = ae[8], a14 = ae[12];
    const a21 = ae[1], a22 = ae[5], a23 = ae[9], a24 = ae[13];
    const a31 = ae[2], a32 = ae[6], a33 = ae[10], a34 = ae[14];
    const a41 = ae[3], a42 = ae[7], a43 = ae[11], a44 = ae[15];
    const b11 = be[0], b12 = be[4], b13 = be[8], b14 = be[12];
    const b21 = be[1], b22 = be[5], b23 = be[9], b24 = be[13];
    const b31 = be[2], b32 = be[6], b33 = be[10], b34 = be[14];
    const b41 = be[3], b42 = be[7], b43 = be[11], b44 = be[15];
    te[0] = a11 * b11 + a12 * b21 + a13 * b31 + a14 * b41;
    te[1] = a21 * b11 + a22 * b21 + a23 * b31 + a24 * b41;
    te[2] = a31 * b11 + a32 * b21 + a33 * b31 + a34 * b41;
    te[3] = a41 * b11 + a42 * b21 + a43 * b31 + a44 * b41;
    te[4] = a11 * b12 + a12 * b22 + a13 * b32 + a14 * b42;
    te[5] = a21 * b12 + a22 * b22 + a23 * b32 + a24 * b42;
    te[6] = a31 * b12 + a32 * b22 + a33 * b32 + a34 * b42;
    te[7] = a41 * b12 + a42 * b22 + a43 * b32 + a44 * b42;
    te[8] = a11 * b13 + a12 * b23 + a13 * b33 + a14 * b43;
    te[9] = a21 * b13 + a22 * b23 + a23 * b33 + a24 * b43;
    te[10] = a31 * b13 + a32 * b23 + a33 * b33 + a34 * b43;
    te[11] = a41 * b13 + a42 * b23 + a43 * b33 + a44 * b43;
    te[12] = a11 * b14 + a12 * b24 + a13 * b34 + a14 * b44;
    te[13] = a21 * b14 + a22 * b24 + a23 * b34 + a24 * b44;
    te[14] = a31 * b14 + a32 * b24 + a33 * b34 + a34 * b44;
    te[15] = a41 * b14 + a42 * b24 + a43 * b34 + a44 * b44;
    return this;
  }
  makeTranslation(x, y, z) {
    this.identity();
    const e = this.elements;
    e[12] = x; e[13] = y; e[14] = z;
    return this;
  }
  makeRotationX(theta) {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1);
  }
  makeRotationY(theta) {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1);
  }
  makeRotationZ(theta) {
    const c = Math.cos(theta), s = Math.sin(theta);
    return this.set(c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  }
  makeRotationAxis(axis, angle) {
    const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    const x = axis.x, y = axis.y, z = axis.z;
    const len = Math.hypot(x, y, z) || 1;
    const ax = x / len, ay = y / len, az = z / len;
    return this.set(
      t * ax * ax + c, t * ax * ay - s * az, t * ax * az + s * ay, 0,
      t * ax * ay + s * az, t * ay * ay + c, t * ay * az - s * ax, 0,
      t * ax * az - s * ay, t * ay * az + s * ax, t * az * az + c, 0,
      0, 0, 0, 1,
    );
  }
  makeScale(x, y, z) {
    this.identity();
    const e = this.elements;
    e[0] = x; e[5] = y; e[10] = z;
    return this;
  }
  compose(position, quaternion, scale) {
    const te = this.elements;
    const x = quaternion.x, y = quaternion.y, z = quaternion.z, w = quaternion.w;
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const sx = scale.x, sy = scale.y, sz = scale.z;
    te[0] = (1 - (yy + zz)) * sx; te[1] = (xy + wz) * sx; te[2] = (xz - wy) * sx; te[3] = 0;
    te[4] = (xy - wz) * sy; te[5] = (1 - (xx + zz)) * sy; te[6] = (yz + wx) * sy; te[7] = 0;
    te[8] = (xz + wy) * sz; te[9] = (yz - wx) * sz; te[10] = (1 - (xx + yy)) * sz; te[11] = 0;
    te[12] = position.x; te[13] = position.y; te[14] = position.z; te[15] = 1;
    return this;
  }
  decompose(position, quaternion, scale) {
    const te = this.elements;
    let sx = Math.hypot(te[0], te[1], te[2]);
    const sy = Math.hypot(te[4], te[5], te[6]);
    const sz = Math.hypot(te[8], te[9], te[10]);
    if (this.determinant() < 0) sx = -sx;
    position.x = te[12]; position.y = te[13]; position.z = te[14];
    const m = _tmpDecompose.copy(this);
    const invSX = sx !== 0 ? 1 / sx : 0, invSY = sy !== 0 ? 1 / sy : 0, invSZ = sz !== 0 ? 1 / sz : 0;
    m.elements[0] *= invSX; m.elements[1] *= invSX; m.elements[2] *= invSX;
    m.elements[4] *= invSY; m.elements[5] *= invSY; m.elements[6] *= invSY;
    m.elements[8] *= invSZ; m.elements[9] *= invSZ; m.elements[10] *= invSZ;
    quaternion.setFromRotationMatrix(m);
    scale.set(sx, sy, sz);
    return this;
  }
  transpose() {
    const e = this.elements;
    let t;
    t = e[1]; e[1] = e[4]; e[4] = t;
    t = e[2]; e[2] = e[8]; e[8] = t;
    t = e[6]; e[6] = e[9]; e[9] = t;
    t = e[3]; e[3] = e[12]; e[12] = t;
    t = e[7]; e[7] = e[13]; e[13] = t;
    t = e[11]; e[11] = e[14]; e[14] = t;
    return this;
  }
  determinant() {
    const e = this.elements;
    const n11 = e[0], n12 = e[4], n13 = e[8], n14 = e[12];
    const n21 = e[1], n22 = e[5], n23 = e[9], n24 = e[13];
    const n31 = e[2], n32 = e[6], n33 = e[10], n34 = e[14];
    const n41 = e[3], n42 = e[7], n43 = e[11], n44 = e[15];
    return (
      n41 * (+n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34) +
      n42 * (+n11 * n23 * n34 - n11 * n24 * n33 + n14 * n21 * n33 - n13 * n21 * n34 + n13 * n24 * n31 - n14 * n23 * n31) +
      n43 * (+n11 * n24 * n32 - n11 * n22 * n34 - n14 * n21 * n32 + n12 * n21 * n34 + n14 * n22 * n31 - n12 * n24 * n31) +
      n44 * (-n13 * n22 * n31 - n11 * n23 * n32 + n11 * n22 * n33 + n13 * n21 * n32 - n12 * n21 * n33 + n12 * n23 * n31)
    );
  }
  invert() {
    const te = this.elements;
    const n11 = te[0], n21 = te[1], n31 = te[2], n41 = te[3];
    const n12 = te[4], n22 = te[5], n32 = te[6], n42 = te[7];
    const n13 = te[8], n23 = te[9], n33 = te[10], n43 = te[11];
    const n14 = te[12], n24 = te[13], n34 = te[14], n44 = te[15];
    const t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44;
    const t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44;
    const t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44;
    const t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34;
    const det = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14;
    if (det === 0 || !Number.isFinite(det)) throw new Error('PrismRT: Mat4.invert() singular matrix');
    const detInv = 1 / det;
    te[0] = t11 * detInv;
    te[1] = (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * detInv;
    te[2] = (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * detInv;
    te[3] = (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * detInv;
    te[4] = t12 * detInv;
    te[5] = (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * detInv;
    te[6] = (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * detInv;
    te[7] = (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * detInv;
    te[8] = t13 * detInv;
    te[9] = (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * detInv;
    te[10] = (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * detInv;
    te[11] = (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * detInv;
    te[12] = t14 * detInv;
    te[13] = (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * detInv;
    te[14] = (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * detInv;
    te[15] = (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * detInv;
    return this;
  }
  /** 透視投影，WebGPU clip z ∈ [0,1]；fovYRad 為弧度 */
  perspective(fovYRad, aspect, near, far) {
    const f = 1 / Math.tan(fovYRad / 2);
    const e = this.elements;
    e.fill(0);
    e[0] = f / aspect;
    e[5] = f;
    e[10] = far / (near - far);
    e[11] = -1;
    e[14] = (far * near) / (near - far);
    return this;
  }
  /** 正交投影（view 空間 z 為負，near/far 為正距離），WebGPU clip z ∈ [0,1] */
  orthographic(left, right, top, bottom, near, far) {
    const e = this.elements;
    e.fill(0);
    e[0] = 2 / (right - left);
    e[5] = 2 / (top - bottom);
    e[10] = 1 / (near - far);
    e[12] = (left + right) / (left - right);
    e[13] = (top + bottom) / (bottom - top);
    e[14] = near / (near - far);
    e[15] = 1;
    return this;
  }
  /** 建立 view matrix（世界 → 相機，相機看 -Z） */
  lookAt(eye, target, up) {
    const zx = eye.x - target.x, zy = eye.y - target.y, zz = eye.z - target.z;
    let l = Math.hypot(zx, zy, zz) || 1;
    const z0x = zx / l, z0y = zy / l, z0z = zz / l;
    let xx = up.y * z0z - up.z * z0y;
    let xy = up.z * z0x - up.x * z0z;
    let xz = up.x * z0y - up.y * z0x;
    l = Math.hypot(xx, xy, xz);
    if (l < 1e-8) {
      // up 與視線平行時退化，換一個參考軸
      xx = up.z * z0y - up.y * z0z; xy = up.x * z0z - up.z * z0x; xz = up.y * z0x - up.x * z0y;
      l = Math.hypot(xx, xy, xz) || 1;
    }
    xx /= l; xy /= l; xz /= l;
    const yx = z0y * xz - z0z * xy, yy = z0z * xx - z0x * xz, yz = z0x * xy - z0y * xx;
    const e = this.elements;
    e[0] = xx; e[1] = yx; e[2] = z0x; e[3] = 0;
    e[4] = xy; e[5] = yy; e[6] = z0y; e[7] = 0;
    e[8] = xz; e[9] = yz; e[10] = z0z; e[11] = 0;
    e[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
    e[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
    e[14] = -(z0x * eye.x + z0y * eye.y + z0z * eye.z);
    e[15] = 1;
    return this;
  }
  transformPoint(v) { return v.clone().applyMat4(this); }
  transformDirection(v) {
    const e = this.elements, x = v.x, y = v.y, z = v.z;
    return new Vec3(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z);
  }
  getTranslation(target = new Vec3()) { const e = this.elements; return target.set(e[12], e[13], e[14]); }
  equalsApprox(m, eps = 1e-5) {
    const a = this.elements, b = m.elements;
    for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > eps) return false;
    return true;
  }
}
const _tmpDecompose = new Mat4();

class AABB {
  constructor(min, max) {
    this.min = min ? min.clone() : new Vec3(Infinity, Infinity, Infinity);
    this.max = max ? max.clone() : new Vec3(-Infinity, -Infinity, -Infinity);
  }
  set(min, max) { this.min.copy(min); this.max.copy(max); return this; }
  copy(b) { this.min.copy(b.min); this.max.copy(b.max); return this; }
  clone() { return new AABB(this.min, this.max); }
  makeEmpty() { this.min.set(Infinity, Infinity, Infinity); this.max.set(-Infinity, -Infinity, -Infinity); return this; }
  isEmpty() { return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z; }
  expandByPoint(p) {
    this.min.x = Math.min(this.min.x, p.x); this.min.y = Math.min(this.min.y, p.y); this.min.z = Math.min(this.min.z, p.z);
    this.max.x = Math.max(this.max.x, p.x); this.max.y = Math.max(this.max.y, p.y); this.max.z = Math.max(this.max.z, p.z);
    return this;
  }
  expandByAABB(b) {
    if (b.isEmpty()) return this;
    this.expandByPoint(b.min); this.expandByPoint(b.max);
    return this;
  }
  grow(margin) {
    this.min.x -= margin; this.min.y -= margin; this.min.z -= margin;
    this.max.x += margin; this.max.y += margin; this.max.z += margin;
    return this;
  }
  getCenter(target = new Vec3()) { return target.set((this.min.x + this.max.x) * 0.5, (this.min.y + this.max.y) * 0.5, (this.min.z + this.max.z) * 0.5); }
  getSize(target = new Vec3()) { return target.set(this.max.x - this.min.x, this.max.y - this.min.y, this.max.z - this.min.z); }
  surfaceArea() {
    if (this.isEmpty()) return 0;
    const dx = this.max.x - this.min.x, dy = this.max.y - this.min.y, dz = this.max.z - this.min.z;
    return 2 * (dx * dy + dy * dz + dz * dx);
  }
  containsPoint(p) {
    return p.x >= this.min.x && p.x <= this.max.x && p.y >= this.min.y && p.y <= this.max.y && p.z >= this.min.z && p.z <= this.max.z;
  }
  intersectsAABB(b) {
    return !(b.min.x > this.max.x || b.max.x < this.min.x || b.min.y > this.max.y || b.max.y < this.min.y || b.min.z > this.max.z || b.max.z < this.min.z);
  }
  /** 回傳進入距離或 null */
  intersectRay(ray, tMin = 0, tMax = Infinity) {
    const o = ray.origin, d = ray.direction;
    let t0 = tMin, t1 = tMax;
    const axes = ['x', 'y', 'z'];
    for (const a of axes) {
      const mn = this.min[a], mx = this.max[a];
      if (Math.abs(d[a]) < 1e-12) {
        if (o[a] < mn || o[a] > mx) return null;
      } else {
        const inv = 1 / d[a];
        let ta = (mn - o[a]) * inv;
        let tb = (mx - o[a]) * inv;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) return null;
      }
    }
    return t0;
  }
  /** 由 8 個角點變換後重建 AABB（保守） */
  transform(m) {
    const { min, max } = this;
    if (this.isEmpty()) return this;
    const xs = [min.x, max.x], ys = [min.y, max.y], zs = [min.z, max.z];
    const out = new AABB();
    const p = new Vec3();
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
      p.set(xs[i], ys[j], zs[k]).applyMat4(m);
      out.expandByPoint(p);
    }
    this.min.copy(out.min); this.max.copy(out.max);
    return this;
  }
}

class Ray {
  constructor(origin = new Vec3(), direction = new Vec3(0, 0, -1)) {
    this.origin = origin;
    this.direction = direction;
  }
  set(origin, direction) { this.origin.copy(origin); this.direction.copy(direction); return this; }
  at(t, target = new Vec3()) { return target.set(this.origin.x + this.direction.x * t, this.origin.y + this.direction.y * t, this.origin.z + this.direction.z * t); }
  clone() { return new Ray(this.origin.clone(), this.direction.clone()); }
}

/** 決定性 PRNG（mulberry32），供場景建構與測試重現 */
class PRNG {
  constructor(seed = 1) { this.state = (seed >>> 0) || 1; }
  nextU32() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }
  next() { return this.nextU32() / 4294967296; }
  range(a, b) { return a + (b - a) * this.next(); }
  int(n) { return Math.floor(this.next() * n) % n; }
  sign() { return this.next() < 0.5 ? -1 : 1; }
  unitVec3() {
    const z = this.range(-1, 1);
    const a = this.range(0, Math.PI * 2);
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    return new Vec3(r * Math.cos(a), z, r * Math.sin(a));
  }
}

/** 依索引面積加權計算平滑頂點法線 */
function computeNormals(positions, indices) {
  const vertexCount = Math.floor(positions.length / 3);
  const normals = new Float32Array(vertexCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const e1x = positions[b] - ax, e1y = positions[b + 1] - ay, e1z = positions[b + 2] - az;
    const e2x = positions[c] - ax, e2y = positions[c + 1] - ay, e2z = positions[c + 2] - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  for (let i = 0; i < vertexCount; i++) {
    const x = normals[i * 3], y = normals[i * 3 + 1], z = normals[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    if (l > 1e-12) { normals[i * 3] = x / l; normals[i * 3 + 1] = y / l; normals[i * 3 + 2] = z / l; }
    else { normals[i * 3] = 0; normals[i * 3 + 1] = 1; normals[i * 3 + 2] = 0; }
  }
  return normals;
}

/** 計算 vec4 切線（xyz + handedness），uv 佈局為每頂點 2 floats */
function computeTangents(positions, normals, uvs, indices) {
  const vertexCount = Math.floor(positions.length / 3);
  const tan1 = new Float32Array(vertexCount * 3);
  const tan2 = new Float32Array(vertexCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const a = ia * 3, b = ib * 3, c = ic * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const e1x = positions[b] - ax, e1y = positions[b + 1] - ay, e1z = positions[b + 2] - az;
    const e2x = positions[c] - ax, e2y = positions[c + 1] - ay, e2z = positions[c + 2] - az;
    const ua = ia * 2, ub = ib * 2, uc = ic * 2;
    const du1 = uvs[ub] - uvs[ua], dv1 = uvs[ub + 1] - uvs[ua + 1];
    const du2 = uvs[uc] - uvs[ua], dv2 = uvs[uc + 1] - uvs[ua + 1];
    const det = du1 * dv2 - du2 * dv1;
    let r = det !== 0 ? 1 / det : 0;
    const sx = (e1x * dv2 - e2x * dv1) * r;
    const sy = (e1y * dv2 - e2y * dv1) * r;
    const sz = (e1z * dv2 - e2z * dv1) * r;
    const tx = (e2x * du1 - e1x * du2) * r;
    const ty = (e2y * du1 - e1y * du2) * r;
    const tz = (e2z * du1 - e1z * du2) * r;
    tan1[a] += sx; tan1[a + 1] += sy; tan1[a + 2] += sz;
    tan1[b] += sx; tan1[b + 1] += sy; tan1[b + 2] += sz;
    tan1[c] += sx; tan1[c + 1] += sy; tan1[c + 2] += sz;
    tan2[a] += tx; tan2[a + 1] += ty; tan2[a + 2] += tz;
    tan2[b] += tx; tan2[b + 1] += ty; tan2[b + 2] += tz;
    tan2[c] += tx; tan2[c + 1] += ty; tan2[c + 2] += tz;
  }
  const out = new Float32Array(vertexCount * 4);
  const n = new Vec3(), t = new Vec3(), b = new Vec3(), c = new Vec3();
  for (let i = 0; i < vertexCount; i++) {
    n.set(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]);
    t.set(tan1[i * 3], tan1[i * 3 + 1], tan1[i * 3 + 2]);
    b.set(tan2[i * 3], tan2[i * 3 + 1], tan2[i * 3 + 2]);
    // Gram-Schmidt：t ⊥ n
    const ndt = n.dot(t);
    c.copy(n).scale(ndt); // c = n*(n·t)
    t.sub(c); // t - n*(n·t)
    const len = t.length();
    if (len < 1e-8) {
      // 退化：挑一個垂直於 n 的任意向量
      const ax = Math.abs(n.x) < 0.9 ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0);
      t.crossVectors(n, ax).normalize();
      out[i * 4] = t.x; out[i * 4 + 1] = t.y; out[i * 4 + 2] = t.z; out[i * 4 + 3] = 1;
      continue;
    }
    t.scale(1 / len);
    const w = new Vec3().crossVectors(n, t).dot(b) < 0 ? -1 : 1;
    out[i * 4] = t.x; out[i * 4 + 1] = t.y; out[i * 4 + 2] = t.z; out[i * 4 + 3] = w;
  }
  return out;
}

/**
 * 離散凸度：+1 表示凸邊、−1 表示凹角、0 平面。
 * 以相鄰頂點方向在切平面法線上的投影平均取負值。
 */
function computeCurvature(positions, normals, indices) {
  const vertexCount = Math.floor(positions.length / 3);
  const acc = new Float32Array(vertexCount);
  const cnt = new Float32Array(vertexCount);
  const accumulate = (i, j) => {
    const ix = positions[i * 3], iy = positions[i * 3 + 1], iz = positions[i * 3 + 2];
    const dx = positions[j * 3] - ix, dy = positions[j * 3 + 1] - iy, dz = positions[j * 3 + 2] - iz;
    const l = Math.hypot(dx, dy, dz);
    if (l < 1e-12) return;
    const d = (dx * normals[i * 3] + dy * normals[i * 3 + 1] + dz * normals[i * 3 + 2]) / l;
    acc[i] -= d;
    cnt[i] += 1;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    accumulate(a, b); accumulate(a, c);
    accumulate(b, a); accumulate(b, c);
    accumulate(c, a); accumulate(c, b);
  }
  const out = new Float32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    out[i] = cnt[i] > 0 ? clamp(acc[i] / cnt[i], -1, 1) : 0;
  }
  return out;
}
__exports["EPSILON"] = EPSILON;
__exports["PI"] = PI;
__exports["TWO_PI"] = TWO_PI;
__exports["DEG2RAD"] = DEG2RAD;
__exports["RAD2DEG"] = RAD2DEG;
__exports["clamp"] = clamp;
__exports["lerp"] = lerp;
__exports["smoothstep"] = smoothstep;
__exports["degToRad"] = degToRad;
__exports["radToDeg"] = radToDeg;
__exports["srgbToLinear"] = srgbToLinear;
__exports["linearToSrgb"] = linearToSrgb;
__exports["colorFromHex"] = colorFromHex;
__exports["Vec2"] = Vec2;
__exports["Vec3"] = Vec3;
__exports["Vec4"] = Vec4;
__exports["Quat"] = Quat;
__exports["Mat4"] = Mat4;
__exports["AABB"] = AABB;
__exports["Ray"] = Ray;
__exports["PRNG"] = PRNG;
__exports["computeNormals"] = computeNormals;
__exports["computeTangents"] = computeTangents;
__exports["computeCurvature"] = computeCurvature;

});

// ---- core/gpu_buffer.js ----
__def("core/gpu_buffer.js", function(__exports, __req) {
// PrismRT GPU 佈局常數與緩衝打包工具（與 AGENTS.md §4 完全對應）

const VERTEX_STRIDE = 64;
const BVH_NODE_STRIDE = 32;
const INSTANCE_STRIDE = 128;
const MATERIAL_STRIDE = 320;
const LIGHT_STRIDE = 64;
const EMISSIVE_TRI_STRIDE = 64;
const CAMERA_UBO_SIZE = 128;
const FRAME_PARAMS_UBO_SIZE = 256;
const SHADOW_UBO_SIZE = 64;
const DENOISE_PARAMS_UBO_SIZE = 64;
const BLIT_PARAMS_UBO_SIZE = 64;
const SPOT_SHADOW_COUNT = 4;
const MAX_SPOT_SHADOWS = SPOT_SHADOW_COUNT;
const SPOT_SHADOW_UBO_SIZE = 256;
const SPOT_LAYER_UBO_SIZE = 16;
const SSAO_PARAMS_UBO_SIZE = 64;
const NOISE_VOLUME_SIZE = 64;
const MAX_LIGHTS = 256; // M21：256 盞（Light CDF 二分選燈，PT O(log n)）
const MAX_EMISSIVE_TRIS = 65536;

const VERTEX_OFFSETS = { pos: 0, normal: 16, tangent: 32, uv: 48 };
const BVH_NODE_OFFSETS = { bmin: 0, leftFirst: 12, bmax: 16, count: 28 };
const INSTANCE_OFFSETS = { l2w0: 0, l2w1: 16, l2w2: 32, w2l0: 48, w2l1: 64, w2l2: 80, meta: 96, spare: 112 };
const MATERIAL_OFFSETS = {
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
const LIGHT_OFFSETS = { position: 0, direction: 16, color: 32, params: 48 };
const EMISSIVE_TRI_OFFSETS = { p0: 0, p1: 16, p2: 32, emission: 48 };
const CAMERA_OFFSETS = {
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
const FRAME_PARAM_OFFSETS = {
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
const SHADOW_UBO_OFFSETS = { right: 0, up: 16, dir: 32, origin: 48 };
const DENOISE_PARAM_OFFSETS = { info: 0, res: 16, sigmas: 32, mix: 48 };
// reserved0 (offset 32) 用作 flare：(flareStrength, flareW, flareH, pad)
const BLIT_PARAM_OFFSETS = { resolution: 0, output: 16, reserved0: 32, reserved1: 48 };
const SSAO_PARAM_OFFSETS = { res: 0, params: 16, reserved0: 32, reserved1: 48 };

// 材質 texFlags / instance flags / frame flags 位元定義
const TEX_FLAG = {
  ALBEDO: 1 << 0,
  NORMAL: 1 << 1,
  ORM: 1 << 2,
  EMISSIVE: 1 << 3,
  ALBEDO_TILE: 1 << 4,
  NORMAL_TILE: 1 << 5,
  ORM_TILE: 1 << 6,
  EMISSIVE_TILE: 1 << 7,
};
const MATERIAL_FLAG = { DOUBLE_SIDED: 1 << 0 };
const INSTANCE_FLAG = { WIND: 1 << 0, WATER: 1 << 1, EMISSIVE_LISTED: 1 << 2 };
const FRAME_FLAG = {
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

function alignTo(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

function assertAlignment(byteLength, alignment, label = 'buffer') {
  if (byteLength % alignment !== 0) {
    throw new Error(`PrismRT: ${label} byteLength ${byteLength} is not aligned to ${alignment}`);
  }
}

function nextPowerOfTwo(value) {
  if (value <= 1) return 1;
  return 2 ** Math.ceil(Math.log2(value));
}

// 可成長的 TypedArray 寫入器：以 byte 為單位追蹤游標，支援 f32/u32 混合（用於 BVHNode 等）
class BufferWriter {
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

function createGPUBuffer(device, { label = 'prism-buffer', data = null, size = null, usage }) {
  let byteLength = size !== null ? size : data ? data.byteLength : 0;
  if (!usage) throw new Error(`PrismRT: createGPUBuffer("${label}") requires usage`);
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

function writeGPUBuffer(device, buffer, byteOffset, data) {
  const src = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  device.queue.writeBuffer(buffer, byteOffset, src, 0, src.byteLength);
}

/**
 * 具名 GPU 緩衝登錄表：replace() 建立新緩衝並 destroy() 舊緩衝。
 * 已提交的 GPU 命令在 WebGPU 規格下仍持有舊緩衝底層配置的參考，destroy() 不會破壞飛行中工作。
 */
class GPUBufferRegistry {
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
    if (!b) throw new Error(`PrismRT: GPU buffer "${key}" not found`);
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
__exports["VERTEX_STRIDE"] = VERTEX_STRIDE;
__exports["BVH_NODE_STRIDE"] = BVH_NODE_STRIDE;
__exports["INSTANCE_STRIDE"] = INSTANCE_STRIDE;
__exports["MATERIAL_STRIDE"] = MATERIAL_STRIDE;
__exports["LIGHT_STRIDE"] = LIGHT_STRIDE;
__exports["EMISSIVE_TRI_STRIDE"] = EMISSIVE_TRI_STRIDE;
__exports["CAMERA_UBO_SIZE"] = CAMERA_UBO_SIZE;
__exports["FRAME_PARAMS_UBO_SIZE"] = FRAME_PARAMS_UBO_SIZE;
__exports["SHADOW_UBO_SIZE"] = SHADOW_UBO_SIZE;
__exports["DENOISE_PARAMS_UBO_SIZE"] = DENOISE_PARAMS_UBO_SIZE;
__exports["BLIT_PARAMS_UBO_SIZE"] = BLIT_PARAMS_UBO_SIZE;
__exports["SPOT_SHADOW_COUNT"] = SPOT_SHADOW_COUNT;
__exports["MAX_SPOT_SHADOWS"] = MAX_SPOT_SHADOWS;
__exports["SPOT_SHADOW_UBO_SIZE"] = SPOT_SHADOW_UBO_SIZE;
__exports["SPOT_LAYER_UBO_SIZE"] = SPOT_LAYER_UBO_SIZE;
__exports["SSAO_PARAMS_UBO_SIZE"] = SSAO_PARAMS_UBO_SIZE;
__exports["NOISE_VOLUME_SIZE"] = NOISE_VOLUME_SIZE;
__exports["MAX_LIGHTS"] = MAX_LIGHTS;
__exports["MAX_EMISSIVE_TRIS"] = MAX_EMISSIVE_TRIS;
__exports["VERTEX_OFFSETS"] = VERTEX_OFFSETS;
__exports["BVH_NODE_OFFSETS"] = BVH_NODE_OFFSETS;
__exports["INSTANCE_OFFSETS"] = INSTANCE_OFFSETS;
__exports["MATERIAL_OFFSETS"] = MATERIAL_OFFSETS;
__exports["LIGHT_OFFSETS"] = LIGHT_OFFSETS;
__exports["EMISSIVE_TRI_OFFSETS"] = EMISSIVE_TRI_OFFSETS;
__exports["CAMERA_OFFSETS"] = CAMERA_OFFSETS;
__exports["FRAME_PARAM_OFFSETS"] = FRAME_PARAM_OFFSETS;
__exports["SHADOW_UBO_OFFSETS"] = SHADOW_UBO_OFFSETS;
__exports["DENOISE_PARAM_OFFSETS"] = DENOISE_PARAM_OFFSETS;
__exports["BLIT_PARAM_OFFSETS"] = BLIT_PARAM_OFFSETS;
__exports["SSAO_PARAM_OFFSETS"] = SSAO_PARAM_OFFSETS;
__exports["TEX_FLAG"] = TEX_FLAG;
__exports["MATERIAL_FLAG"] = MATERIAL_FLAG;
__exports["INSTANCE_FLAG"] = INSTANCE_FLAG;
__exports["FRAME_FLAG"] = FRAME_FLAG;
__exports["alignTo"] = alignTo;
__exports["assertAlignment"] = assertAlignment;
__exports["nextPowerOfTwo"] = nextPowerOfTwo;
__exports["BufferWriter"] = BufferWriter;
__exports["createGPUBuffer"] = createGPUBuffer;
__exports["writeGPUBuffer"] = writeGPUBuffer;
__exports["GPUBufferRegistry"] = GPUBufferRegistry;

});

// ---- core/material.js ----
__def("core/material.js", function(__exports, __req) {
// PrismRT Uber PBR 材質、Preset 登錄表、程序化紋理登錄表（與 AGENTS.md §4.4、§8、§9 對應）

const { Vec2, Vec3, colorFromHex, clamp } = __req("core/math.js");
const { MATERIAL_STRIDE, MATERIAL_OFFSETS, TEX_FLAG, MATERIAL_FLAG } = __req("core/gpu_buffer.js");

// 內建程序化紋理 ID（必須與 procedural.wgsl 一致）
const PROCEDURAL_IDS = Object.freeze({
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

function registerProceduralTexture(name, definition) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`PrismRT: registerProceduralTexture invalid name "${name}" (must be a WGSL-safe identifier)`);
  }
  if (Object.prototype.hasOwnProperty.call(PROCEDURAL_IDS, name)) {
    throw new Error(`PrismRT: registerProceduralTexture cannot override built-in procedural "${name}"`);
  }
  if (!definition || typeof definition.wgsl !== 'string') {
    throw new Error(`PrismRT: registerProceduralTexture("${name}") requires { wgsl }`);
  }
  const fnName = `prismProc_${name}`;
  if (!new RegExp(`fn\\s+${fnName}\\s*\\(`).test(definition.wgsl)) {
    throw new Error(`PrismRT: registerProceduralTexture("${name}") wgsl must define "fn ${fnName}(p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample"`);
  }
  const existing = customProcedurals.get(name);
  const id = existing ? existing.id : nextCustomProceduralId++;
  customProcedurals.set(name, { id, wgsl: definition.wgsl, fnName });
  proceduralVersion++;
  return id;
}

function getProceduralId(name) {
  if (name === undefined || name === null || name === 'none') return 0;
  if (typeof name === 'number') {
    if (Number.isInteger(name) && name >= 0) return name;
    throw new Error(`PrismRT: invalid procedural id ${name}`);
  }
  if (Object.prototype.hasOwnProperty.call(PROCEDURAL_IDS, name)) return PROCEDURAL_IDS[name];
  const entry = customProcedurals.get(name);
  if (!entry) throw new Error(`PrismRT: unknown procedural texture "${name}"`);
  return entry.id;
}

function getCustomProceduralEntries() {
  return [...customProcedurals.values()].map(({ id, wgsl, fnName }) => ({ id, wgsl, fnName }));
}

function getProceduralVersion() { return proceduralVersion; }

function listProceduralTextures() {
  return [...Object.keys(PROCEDURAL_IDS), ...customProcedurals.keys()];
}

// ---------- Preset 登錄 ----------

const materialPresets = new Map();

function registerMaterialPreset(name, definition) {
  if (typeof name !== 'string' || name.length === 0) throw new Error('PrismRT: registerMaterialPreset requires a non-empty name');
  const isFn = typeof definition === 'function';
  const isObj = definition !== null && typeof definition === 'object' && !Array.isArray(definition);
  if (!isFn && !isObj) throw new Error(`PrismRT: registerMaterialPreset("${name}") definition must be an object or factory function`);
  materialPresets.set(name, definition);
  return definition;
}

function getMaterialPreset(name) {
  const def = materialPresets.get(name);
  if (def === undefined) throw new Error(`PrismRT: unknown material preset "${name}"`);
  return def;
}

function hasMaterialPreset(name) { return materialPresets.has(name); }

function listMaterialPresets() { return [...materialPresets.keys()]; }

function resolvePresetParams(name, overrides, seen = new Set()) {
  if (seen.has(name)) throw new Error(`PrismRT: circular material preset inheritance at "${name}"`);
  seen.add(name);
  const def = getMaterialPreset(name);
  let params;
  if (typeof def === 'function') {
    params = def(overrides || {});
    if (!params || typeof params !== 'object') throw new Error(`PrismRT: preset factory "${name}" must return an object`);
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
    if (value.length < 3) throw new Error(`PrismRT: Material ${label} array needs 3 components`);
    return new Vec3(value[0], value[1], value[2]);
  }
  if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) return new Vec3(value.x, value.y, value.z);
  throw new Error(`PrismRT: Material invalid color for ${label}`);
}

function normalizeRect(rect, label) {
  if (!rect) return null;
  if (!Array.isArray(rect) && !ArrayBuffer.isView(rect)) throw new Error(`PrismRT: Material map "${label}" needs { rect: [u0,v0,u1,v1] }`);
  if (rect.length !== 4) throw new Error(`PrismRT: Material map "${label}" rect must have 4 numbers`);
  for (let i = 0; i < 4; i++) if (!Number.isFinite(rect[i])) throw new Error(`PrismRT: Material map "${label}" rect contains non-finite value`);
  return [rect[0], rect[1], rect[2], rect[3]];
}

class Material {
  constructor(params = {}) {
    if (params === null || typeof params !== 'object') throw new Error('PrismRT: Material params must be an object');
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
      if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error(`PrismRT: Material "${this.name}" parameter ${k} must be a finite number`);
      this[k] = val;
    }
    if (this.opacity < 0 || this.opacity > 1) throw new Error(`PrismRT: Material "${this.name}" opacity must be in [0,1]`);
    if (this.roughness < 0 || this.roughness > 1) throw new Error(`PrismRT: Material "${this.name}" roughness must be in [0,1]`);
    if (this.metallic < 0 || this.metallic > 1) throw new Error(`PrismRT: Material "${this.name}" metallic must be in [0,1]`);
    if (this.ior < 1 || this.ior > 4) throw new Error(`PrismRT: Material "${this.name}" ior must be in [1,4]`);
    for (const k of ['clearcoat', 'sheen', 'transmission', 'subsurface', 'translucency', 'anisotropy', 'dispersion']) {
      if (this[k] < 0 || this[k] > 1) throw new Error(`PrismRT: Material "${this.name}" ${k} must be in [0,1]`);
    }

    this.procedural = params.procedural ?? 'none';
    this.proceduralId = getProceduralId(this.procedural);
    this.doubleSided = !!params.doubleSided;
    this.waterSurface = !!params.waterSurface;
    this.castShadow = params.castShadow ?? true;
    this.seed = params.seed ?? 0;
    if (!Number.isInteger(this.seed) || this.seed < 0) throw new Error(`PrismRT: Material "${this.name}" seed must be a non-negative integer`);

    const uvScale = params.uvScale ?? [1, 1];
    const uvOffset = params.uvOffset ?? [0, 0];
    const pair = (arr, label) => {
      if (!arr || typeof arr !== 'object' || arr.length < 2 || !Number.isFinite(arr[0]) || !Number.isFinite(arr[1])) {
        throw new Error(`PrismRT: Material "${this.name}" ${label} must be two finite numbers`);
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
        if (!rect) throw new Error(`PrismRT: Material "${this.name}" map "${key}" requires rect`);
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
      if (!allowed.has(key)) throw new Error(`PrismRT: Material "${this.name}" unknown parameter "${key}"`);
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
function writeMaterialToViews(material, f32, u32, byteOffset, index = 0) {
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
function packMaterialBuffer(materials) {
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
__exports["PROCEDURAL_IDS"] = PROCEDURAL_IDS;
__exports["registerProceduralTexture"] = registerProceduralTexture;
__exports["getProceduralId"] = getProceduralId;
__exports["getCustomProceduralEntries"] = getCustomProceduralEntries;
__exports["getProceduralVersion"] = getProceduralVersion;
__exports["listProceduralTextures"] = listProceduralTextures;
__exports["registerMaterialPreset"] = registerMaterialPreset;
__exports["getMaterialPreset"] = getMaterialPreset;
__exports["hasMaterialPreset"] = hasMaterialPreset;
__exports["listMaterialPresets"] = listMaterialPresets;
__exports["Material"] = Material;
__exports["writeMaterialToViews"] = writeMaterialToViews;
__exports["packMaterialBuffer"] = packMaterialBuffer;

});

// ---- core/scene.js ----
__def("core/scene.js", function(__exports, __req) {
// PrismRT 場景圖：Object3D / Group / Mesh / InstancedMesh / Light / Camera / Scene / Socket 錨定

const { Vec3, Quat, Mat4, AABB, colorFromHex, clamp, degToRad, lerp } = __req("core/math.js");

class Object3D {
  constructor() {
    this.name = '';
    this.parent = null;
    this.children = [];
    this.position = new Vec3();
    this.quaternion = new Quat();
    this.scale = new Vec3(1, 1, 1);
    this.visible = true;
    this.userData = {};
    this.matrix = new Mat4();
    this.matrixWorld = new Mat4();
  }

  add(...objects) {
    for (const o of objects) {
      if (!(o instanceof Object3D)) throw new Error('PrismRT: Object3D.add() expects Object3D instances');
      if (o === this) throw new Error('PrismRT: Object3D.add() cannot add an object to itself');
      if (o.parent) o.parent.remove(o);
      o.parent = this;
      this.children.push(o);
    }
    return this;
  }

  remove(object) {
    const i = this.children.indexOf(object);
    if (i >= 0) {
      this.children.splice(i, 1);
      object.parent = null;
    }
    return this;
  }

  clear() {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    return this;
  }

  getObjectByName(name) {
    if (this.name === name) return this;
    for (const c of this.children) {
      const found = c.getObjectByName(name);
      if (found) return found;
    }
    return undefined;
  }

  traverse(fn) {
    fn(this);
    for (const c of this.children) c.traverse(fn);
  }

  traverseVisible(fn) {
    if (!this.visible) return;
    fn(this);
    for (const c of this.children) c.traverseVisible(fn);
  }

  updateMatrix() {
    this.matrix.compose(this.position, this.quaternion, this.scale);
    return this;
  }

  updateMatrixWorld(parentWorld = null) {
    this.updateMatrix();
    // 允許布林 force 參數（與 three.js 相容）；非矩陣參數一律忽略，預設沿用 parent.matrixWorld
    let pw = parentWorld && typeof parentWorld === 'object' && parentWorld.elements ? parentWorld : null;
    if (!pw && this.parent && this.parent.matrixWorld) pw = this.parent.matrixWorld;
    if (pw) this.matrixWorld.multiplyMatrices(pw, this.matrix);
    else this.matrixWorld.copy(this.matrix);
    for (const c of this.children) c.updateMatrixWorld(this.matrixWorld);
    return this;
  }

  getWorldPosition(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(e[12], e[13], e[14]);
  }

  localToWorld(v) { return v.applyMat4(this.matrixWorld); }

  worldToLocal(v) {
    const inv = new Mat4().copy(this.matrixWorld).invert();
    return v.applyMat4(inv);
  }

  /** 預設：局部 +Z 軸指向 target（Camera / Light 覆寫為 -Z） */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'lookAt up'));
    _rotationFromView(m, this.quaternion, true);
    return this;
  }

  addSocket(name, position = new Vec3(), quaternion = new Quat()) {
    if (!name || typeof name !== 'string') throw new Error('PrismRT: addSocket() requires a name');
    if (this.getSocket(name)) throw new Error(`PrismRT: socket "${name}" already exists on "${this.name}"`);
    const socket = new Object3D();
    socket.name = name;
    socket.userData.socket = true;
    socket.position.copy(position);
    socket.quaternion.copy(quaternion);
    this.add(socket);
    return socket;
  }

  getSocket(name) {
    let found = null;
    this.traverse((o) => {
      if (!found && o.userData.socket && o.name === name) found = o;
    });
    return found;
  }
}

const _rotM = new Mat4();

function _toVec3(v, label = 'value') {
  if (v && v.isVector3) return v;
  if (Array.isArray(v) || ArrayBuffer.isView(v) || (v && typeof v === 'object' && 'x' in v && 'y' in v && 'z' in v)) {
    return new Vec3(v[0] ?? v.x, v[1] ?? v.y, v[2] ?? v.z);
  }
  throw new Error(`PrismRT: ${label} must be a Vec3 or [x,y,z]`);
}

/**
 * 由 lookAt(eye, target, up) 的 view matrix 取出旋轉四元數。
 * flipZ=false：相機風格（-Z 指向 target）；flipZ=true：+Z 指向 target。
 */
function _rotationFromView(viewMatrix, quaternion, flipZ) {
  const e = viewMatrix.elements;
  // V 的旋轉部分是 R^T；轉置回來得到 R（欄位：right, up, back）
  _rotM.identity();
  const r = _rotM.elements;
  r[0] = e[0]; r[1] = e[4]; r[2] = e[8];
  r[4] = e[1]; r[5] = e[5]; r[6] = e[9];
  r[8] = e[2]; r[9] = e[6]; r[10] = e[10];
  if (flipZ) {
    // +Z 指向 target：R' = R · rotY(π) → 第一與第三欄取負
    r[0] = -r[0]; r[1] = -r[1]; r[2] = -r[2];
    r[8] = -r[8]; r[9] = -r[9]; r[10] = -r[10];
  }
  quaternion.setFromRotationMatrix(_rotM).normalize();
}

class Group extends Object3D {
  constructor(name = '') {
    super();
    this.name = name;
  }
}

class Mesh extends Object3D {
  constructor(geometry, material, options = {}) {
    super();
    if (!geometry) throw new Error('PrismRT: Mesh requires a geometry');
    this.geometry = geometry;
    this.material = material;
    this.name = options.name ?? '';
    this.castShadow = options.castShadow ?? true;
    this.wind = options.wind ?? false;
    this.water = options.water ?? false;
  }
}

class InstancedMesh extends Object3D {
  constructor(geometry, material, countOrTransforms, options = {}) {
    super();
    if (!geometry) throw new Error('PrismRT: InstancedMesh requires a geometry');
    this.geometry = geometry;
    this.material = material;
    this.name = options.name ?? '';
    this.castShadow = options.castShadow ?? true;
    this.wind = options.wind ?? false;
    this.water = options.water ?? false;
    this.instanceMatrix = new Float32Array(0);
    this.count = 0;
    this.bounds = null;
    // 可選：逐實例 seed 覆寫（Uint32Array / 數字陣列）；null 時 renderer 使用 (material.seed + i + 1)
    this.instanceSeeds = null;
    if (Array.isArray(countOrTransforms) || ArrayBuffer.isView(countOrTransforms)) {
      const list = countOrTransforms;
      this.count = list.length;
      this.instanceMatrix = new Float32Array(this.count * 16);
      const m = new Mat4();
      for (let i = 0; i < this.count; i++) this.setMatrixAt(i, list[i], m);
    } else if (Number.isInteger(countOrTransforms) && countOrTransforms >= 0) {
      this.count = countOrTransforms;
      this.instanceMatrix = new Float32Array(this.count * 16);
      for (let i = 0; i < this.count; i++) {
        this.instanceMatrix.set(IDENTITY_ELEMENTS, i * 16);
      }
    } else {
      throw new Error('PrismRT: InstancedMesh requires a count or an array of transforms');
    }
  }

  setMatrixAt(index, matrix, scratch = null) {
    if (index < 0 || index >= this.count) throw new Error(`PrismRT: InstancedMesh.setMatrixAt index ${index} out of range [0, ${this.count})`);
    const m = scratch ?? new Mat4();
    if (matrix instanceof Mat4) {
      this.instanceMatrix.set(matrix.elements, index * 16);
    } else if (matrix && typeof matrix === 'object') {
      const p = matrix.position ?? _zeroVec;
      const q = matrix.quaternion ?? _identityQuat;
      const s = matrix.scale ?? _oneVec;
      m.compose(p, q, s);
      this.instanceMatrix.set(m.elements, index * 16);
    } else {
      throw new Error('PrismRT: InstancedMesh.setMatrixAt expects Mat4 or {position, quaternion, scale}');
    }
    return this;
  }

  getMatrixAt(index, target = new Mat4()) {
    if (index < 0 || index >= this.count) throw new Error(`PrismRT: InstancedMesh.getMatrixAt index ${index} out of range [0, ${this.count})`);
    target.elements.set(this.instanceMatrix.subarray(index * 16, index * 16 + 16));
    return target;
  }

  setTransformAt(index, position, quaternion, scale) {
    return this.setMatrixAt(index, { position, quaternion, scale });
  }

  /** 設定逐實例 seed（長度必須等於 count；0 會被視為 1） */
  setSeeds(seeds) {
    if (!seeds || seeds.length !== this.count) throw new Error(`PrismRT: InstancedMesh.setSeeds expects ${this.count} seeds`);
    const out = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const v = seeds[i];
      if (!Number.isInteger(v) || v < 0) throw new Error(`PrismRT: InstancedMesh.setSeeds[${i}] must be a non-negative integer`);
      out[i] = v === 0 ? 1 : v >>> 0;
    }
    this.instanceSeeds = out;
    return this;
  }

  /** 計算所有實例（含自身世界矩陣）的聯集 AABB（世界空間） */
  computeBounds() {
    const geoBounds = this.geometry.computeBounds ? this.geometry.computeBounds() : this.geometry.bounds;
    if (!geoBounds) throw new Error('PrismRT: InstancedMesh.computeBounds geometry has no bounds');
    let root = this;
    while (root.parent) root = root.parent;
    root.updateMatrixWorld();
    const out = new AABB();
    const m = new Mat4();
    const local = new AABB();
    for (let i = 0; i < this.count; i++) {
      m.elements.set(this.instanceMatrix.subarray(i * 16, i * 16 + 16));
      m.premultiply(this.matrixWorld);
      local.copy(geoBounds).transform(m);
      out.expandByAABB(local);
    }
    this.bounds = out;
    return out;
  }
}

const IDENTITY_ELEMENTS = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const _zeroVec = new Vec3(0, 0, 0);
const _oneVec = new Vec3(1, 1, 1);
const _identityQuat = new Quat();

const LIGHT_TYPES = Object.freeze({ directional: 0, point: 1, spot: 2 });

class Light extends Object3D {
  constructor(type = 'point', params = {}) {
    super();
    if (!Object.prototype.hasOwnProperty.call(LIGHT_TYPES, type)) throw new Error(`PrismRT: unknown light type "${type}"`);
    this.type = type;
    this.name = params.name ?? type;
    const colorParam = params.color ?? 0xffffff;
    if (Array.isArray(colorParam) || ArrayBuffer.isView(colorParam)) {
      if (colorParam.length < 3 || !Number.isFinite(colorParam[0]) || !Number.isFinite(colorParam[1]) || !Number.isFinite(colorParam[2]) || colorParam[0] < 0 || colorParam[1] < 0 || colorParam[2] < 0) {
        throw new Error('PrismRT: Light color array must be 3 finite non-negative linear RGB components');
      }
      this.color = new Vec3(colorParam[0], colorParam[1], colorParam[2]);
    } else {
      if (typeof colorParam !== 'number' || !Number.isInteger(colorParam) || colorParam < 0 || colorParam > 0xffffff) {
        throw new Error('PrismRT: Light color must be an sRGB hex integer 0xRRGGBB or a linear [r,g,b] array');
      }
      this.color = new Vec3(...colorFromHex(colorParam));
    }
    this.intensity = params.intensity ?? 1;
    if (typeof this.intensity !== 'number' || !Number.isFinite(this.intensity) || this.intensity < 0) throw new Error('PrismRT: Light intensity must be a finite number >= 0');
    this.range = params.range ?? 0;
    if (typeof this.range !== 'number' || !Number.isFinite(this.range)) throw new Error('PrismRT: Light range must be a finite number');
    this.angle = params.angle ?? 30; // 度，spot 半角
    if (typeof this.angle !== 'number' || !Number.isFinite(this.angle)) throw new Error('PrismRT: Light angle must be a finite number');
    const penumbra = params.penumbra ?? 0.3;
    if (typeof penumbra !== 'number' || !Number.isFinite(penumbra)) throw new Error('PrismRT: Light penumbra must be a finite number');
    this.penumbra = clamp(penumbra, 0, 1);
    this.sourceRadius = params.sourceRadius ?? 0;
    if (typeof this.sourceRadius !== 'number' || !Number.isFinite(this.sourceRadius) || this.sourceRadius < 0) throw new Error('PrismRT: Light sourceRadius must be a finite number >= 0');
    this.castShadow = params.castShadow ?? true;
    if (typeof this.castShadow !== 'boolean') throw new Error('PrismRT: Light castShadow must be a boolean');
    if (type === 'spot' && (this.angle <= 0 || this.angle >= 89.9)) throw new Error('PrismRT: spot light angle must be in (0, 90) degrees');
    if (params.position) {
      if (Array.isArray(params.position)) this.position.set(params.position[0], params.position[1], params.position[2]);
      else this.position.copy(params.position);
    }
    if (params.target) this.lookAt(params.target);
  }

  /** 設定光行進方向（局部 -Z 對齊 dir） */
  setDirection(dir) {
    const d = _toVec3(dir, 'Light.setDirection direction').clone();
    if (d.lengthSq() < 1e-12) throw new Error('PrismRT: Light.setDirection direction is zero');
    d.normalize();
    const m = new Mat4().lookAt(this.position, this.position.clone().add(d), new Vec3(0, 1, 0));
    _rotationFromView(m, this.quaternion, false);
    if (Math.abs(d.y) > 0.999) {
      // 垂直方向時 up 退化，改用 -Z 為 up 重建
      const up = new Vec3(0, 0, d.y > 0 ? -1 : 1);
      const zAxis = d.clone().negate(); // 局部 +Z = -dir
      const xAxis = new Vec3().crossVectors(up, zAxis).normalize();
      const yAxis = new Vec3().crossVectors(zAxis, xAxis);
      const rot = new Mat4().set(
        xAxis.x, yAxis.x, zAxis.x, 0,
        xAxis.y, yAxis.y, zAxis.y, 0,
        xAxis.z, yAxis.z, zAxis.z, 0,
        0, 0, 0, 1,
      );
      this.quaternion.setFromRotationMatrix(rot).normalize();
    }
    return this;
  }

  /** 光線由自身位置指向 target（局部座標系；建議燈光直接掛在 scene 根） */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'Light.lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'Light.lookAt up'));
    _rotationFromView(m, this.quaternion, false);
    return this;
  }

  getDirection(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(-e[8], -e[9], -e[10]).normalize();
  }
}

class Camera extends Object3D {
  constructor(params = {}) {
    super();
    this.fov = params.fov ?? 45;
    this.near = params.near ?? 0.05;
    this.far = params.far ?? 1000;
    this.aspect = params.aspect ?? 1;
    this.aperture = params.aperture ?? 0;
    this.focusDistance = params.focusDistance ?? 0;
    this.autoFocus = params.autoFocus ?? true;
    this.name = params.name ?? 'camera';
    if (!(this.fov > 0 && this.fov < 179)) throw new Error('PrismRT: Camera fov must be in (0, 179) degrees');
    if (!(this.near > 0)) throw new Error('PrismRT: Camera near must be > 0');
    if (!(this.far > this.near)) throw new Error('PrismRT: Camera far must be > near');
    if (params.position) {
      if (Array.isArray(params.position)) this.position.set(params.position[0], params.position[1], params.position[2]);
      else this.position.copy(params.position);
    }
    if (params.target) this.lookAt(params.target);
  }

  setPosition(x, y, z) { this.position.set(x, y, z); return this; }

  /** 相機局部 -Z 指向 target */
  lookAt(target, up = new Vec3(0, 1, 0)) {
    const t = _toVec3(target, 'Camera.lookAt target');
    const m = new Mat4().lookAt(this.position, t, _toVec3(up, 'Camera.lookAt up'));
    _rotationFromView(m, this.quaternion, false);
    return this;
  }

  getWorldDirection(target = new Vec3()) {
    const e = this.matrixWorld.elements;
    return target.set(-e[8], -e[9], -e[10]).normalize();
  }

  getViewMatrix(out = new Mat4()) {
    return out.copy(this.matrixWorld).invert();
  }

  getProjectionMatrix(aspectOverride = null, out = new Mat4()) {
    const aspect = aspectOverride ?? this.aspect;
    return out.perspective(degToRad(this.fov), aspect, this.near, this.far);
  }
}

class Scene extends Object3D {
  constructor() {
    super();
    this.isScene = true;
    this.name = 'scene';
  }

  /** 場景內所有可見 Mesh/InstancedMesh 的世界 AABB */
  computeBounds() {
    this.updateMatrixWorld();
    const out = new AABB();
    const local = new AABB();
    this.traverseVisible((o) => {
      if (o instanceof InstancedMesh) {
        if (o.count === 0) return;
        const b = o.computeBounds();
        out.expandByAABB(b);
      } else if (o instanceof Mesh) {
        const gb = o.geometry.computeBounds ? o.geometry.computeBounds() : o.geometry.bounds;
        if (!gb) return;
        local.copy(gb).transform(o.matrixWorld);
        out.expandByAABB(local);
      }
    });
    return out;
  }
}

/**
 * 將 child 錨定到 socketOwner 的具名 socket。
 * preserveWorld=false（預設）：child 的局部變換重置為 identity，直接繼承 socket 世界變換。
 * preserveWorld=true：維持 child 目前的世界變換。
 */
function attachToSocket(socketOwner, socketName, child, { preserveWorld = false } = {}) {
  if (!(socketOwner instanceof Object3D)) throw new Error('PrismRT: attachToSocket socketOwner must be an Object3D');
  if (!(child instanceof Object3D)) throw new Error('PrismRT: attachToSocket child must be an Object3D');
  const socket = socketOwner.getSocket(socketName);
  if (!socket) throw new Error(`PrismRT: socket "${socketName}" not found on "${socketOwner.name || socketOwner.constructor.name}"`);

  if (preserveWorld) {
    // 先確保 socket 的世界矩陣最新
    let root = socketOwner;
    while (root.parent) root = root.parent;
    root.updateMatrixWorld();
    const childWorld = new Mat4();
    if (child.parent) {
      let croot = child;
      while (croot.parent) croot = croot.parent;
      croot.updateMatrixWorld();
      childWorld.copy(child.matrixWorld);
    } else {
      childWorld.compose(child.position, child.quaternion, child.scale);
    }
    socket.add(child);
    const local = new Mat4().copy(socket.matrixWorld).invert().multiply(childWorld);
    local.decompose(child.position, child.quaternion, child.scale);
  } else {
    socket.add(child);
    child.position.set(0, 0, 0);
    child.quaternion.identity();
    child.scale.set(1, 1, 1);
  }
  return child;
}

/** 線性插值球面座標相機輔助（範例切換視角用） */
function lerpCameraPose(camera, from, to, t) {
  camera.position.set(lerp(from.position[0], to.position[0], t), lerp(from.position[1], to.position[1], t), lerp(from.position[2], to.position[2], t));
  camera.lookAt(new Vec3(lerp(from.target[0], to.target[0], t), lerp(from.target[1], to.target[1], t), lerp(from.target[2], to.target[2], t)));
  return camera;
}
__exports["Object3D"] = Object3D;
__exports["Group"] = Group;
__exports["Mesh"] = Mesh;
__exports["InstancedMesh"] = InstancedMesh;
__exports["LIGHT_TYPES"] = LIGHT_TYPES;
__exports["Light"] = Light;
__exports["Camera"] = Camera;
__exports["Scene"] = Scene;
__exports["attachToSocket"] = attachToSocket;
__exports["lerpCameraPose"] = lerpCameraPose;

});

// ---- core/bvh.js ----
__def("core/bvh.js", function(__exports, __req) {
// CPU BVH（binned SAH）與 TLAS；節點格式與 GPU 相同（AGENTS.md §4.2、§7）

const { AABB, Vec3 } = __req("core/math.js");
const { BVH_NODE_STRIDE, BVH_NODE_OFFSETS } = __req("core/gpu_buffer.js");

const NODE_WORDS = BVH_NODE_STRIDE / 4; // 32 bytes = 8 words
const W_BMIN = BVH_NODE_OFFSETS.bmin / 4; // 0
const W_LF = BVH_NODE_OFFSETS.leftFirst / 4; // 3
const W_BMAX = BVH_NODE_OFFSETS.bmax / 4; // 4
const W_COUNT = BVH_NODE_OFFSETS.count / 4; // 7

const TRAVERSAL_COST = 1;
const PARALLEL_EPS = 1e-12;
const TRI_EPS = 1e-9;
const TLAS_BINS = 12;

/**
 * GPU 走訪堆疊為 `array<u32, 64>`（bvh.wgsl）：最多同時存放 63 個節點。
 * 走訪最壞情況（一路向右）於深度 d 的內部節點彈出後 sp = d，`if (sp < 62)` 才推入子節點，
 * 因此葉節點深度上限為 62。CPU 建樹後回報 maxDepth，renderer 上傳前檢查，超限即大聲 throw。
 */
const GPU_BVH_MAX_DEPTH = 62;

/**
 * 建立節點樹（depth-first 明確堆疊，節點索引先配發左右子再遞迴）。
 * order 會被原地重排成葉節點連續的順序。
 * directLeaf=true 時葉節點改存原始圖元索引（僅當該段原始索引連續，否則繼續切分）。
 */
function buildNodes(primCount, centroids, bounds, order, maxLeafSize, bins, directLeaf) {
  const maxNodes = primCount * 2 - 1;
  let capacity = Math.min(maxNodes, 64);
  let buffer = new ArrayBuffer(capacity * BVH_NODE_STRIDE);
  let f32 = new Float32Array(buffer);
  let u32 = new Uint32Array(buffer);
  let nodeCount = 1; // 根節點固定為 0

  const grow = () => {
    const nextCap = Math.min(maxNodes, capacity * 2);
    if (nextCap <= capacity) throw new Error('PrismRT: BVH node capacity exceeded');
    const next = new ArrayBuffer(nextCap * BVH_NODE_STRIDE);
    new Uint8Array(next).set(new Uint8Array(buffer, 0, nodeCount * BVH_NODE_STRIDE));
    buffer = next;
    f32 = new Float32Array(next);
    u32 = new Uint32Array(next);
    capacity = nextCap;
  };

  // SAH 暫存，整個建置重用
  const binCount = new Int32Array(bins);
  const binMinX = new Float32Array(bins), binMinY = new Float32Array(bins), binMinZ = new Float32Array(bins);
  const binMaxX = new Float32Array(bins), binMaxY = new Float32Array(bins), binMaxZ = new Float32Array(bins);
  const leftArea = new Float32Array(bins), rightArea = new Float32Array(bins);
  const leftCount = new Int32Array(bins), rightCount = new Int32Array(bins);

  const stack = [0, 0, primCount]; // 每組三個：node, start, end

  while (stack.length > 0) {
    const end = stack.pop();
    const start = stack.pop();
    const node = stack.pop();
    const count = end - start;

    // 節點 AABB 與質心 AABB
    let nminX = Infinity, nminY = Infinity, nminZ = Infinity;
    let nmaxX = -Infinity, nmaxY = -Infinity, nmaxZ = -Infinity;
    let cminX = Infinity, cminY = Infinity, cminZ = Infinity;
    let cmaxX = -Infinity, cmaxY = -Infinity, cmaxZ = -Infinity;
    for (let i = start; i < end; i++) {
      const p = order[i];
      const b = p * 6;
      const x0 = bounds[b], y0 = bounds[b + 1], z0 = bounds[b + 2];
      const x1 = bounds[b + 3], y1 = bounds[b + 4], z1 = bounds[b + 5];
      if (x0 < nminX) nminX = x0;
      if (y0 < nminY) nminY = y0;
      if (z0 < nminZ) nminZ = z0;
      if (x1 > nmaxX) nmaxX = x1;
      if (y1 > nmaxY) nmaxY = y1;
      if (z1 > nmaxZ) nmaxZ = z1;
      const c = p * 3;
      const cx = centroids[c], cy = centroids[c + 1], cz = centroids[c + 2];
      if (cx < cminX) cminX = cx;
      if (cx > cmaxX) cmaxX = cx;
      if (cy < cminY) cminY = cy;
      if (cy > cmaxY) cmaxY = cy;
      if (cz < cminZ) cminZ = cz;
      if (cz > cmaxZ) cmaxZ = cz;
    }

    const w = node * NODE_WORDS;
    f32[w + W_BMIN] = nminX;
    f32[w + W_BMIN + 1] = nminY;
    f32[w + W_BMIN + 2] = nminZ;
    f32[w + W_BMAX] = nmaxX;
    f32[w + W_BMAX + 1] = nmaxY;
    f32[w + W_BMAX + 2] = nmaxZ;

    // 葉節點：嚴格遵守 count <= maxLeafSize（AGENTS §7）
    let leaf = count <= maxLeafSize;
    let leafFirst = start;
    if (leaf && directLeaf) {
      if (count === 1) {
        leafFirst = order[start];
      } else {
        let lo = order[start], hi = lo;
        for (let i = start + 1; i < end; i++) {
          const v = order[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        // 只有原始索引連續時 leftFirst..+count 才能直接對應輸入陣列
        if (hi - lo + 1 === count) leafFirst = lo;
        else leaf = false;
      }
    }
    if (leaf) {
      u32[w + W_LF] = leafFirst;
      u32[w + W_COUNT] = count;
      continue;
    }

    // 最佳 SAH 切分：成本 = traversalCost + (LA·NL + RA·NR) / 父表面積
    const sx = nmaxX - nminX, sy = nmaxY - nminY, sz = nmaxZ - nminZ;
    const parentArea = 2 * (sx * sy + sy * sz + sz * sx);
    const invParentArea = parentArea > 0 ? 1 / parentArea : 0;
    let bestCost = Infinity, bestAxis = -1, bestBin = -1;

    for (let axis = 0; axis < 3; axis++) {
      const cMin = axis === 0 ? cminX : axis === 1 ? cminY : cminZ;
      const cMax = axis === 0 ? cmaxX : axis === 1 ? cmaxY : cmaxZ;
      const extent = cMax - cMin;
      if (!(extent > 0)) continue;

      for (let b = 0; b < bins; b++) {
        binCount[b] = 0;
        binMinX[b] = Infinity; binMinY[b] = Infinity; binMinZ[b] = Infinity;
        binMaxX[b] = -Infinity; binMaxY[b] = -Infinity; binMaxZ[b] = -Infinity;
      }
      const scale = bins / extent;
      for (let i = start; i < end; i++) {
        const p = order[i];
        const raw = (centroids[p * 3 + axis] - cMin) * scale;
        const b = raw >= bins ? bins - 1 : raw > 0 ? raw | 0 : 0;
        binCount[b]++;
        const pb = p * 6;
        const x0 = bounds[pb], y0 = bounds[pb + 1], z0 = bounds[pb + 2];
        const x1 = bounds[pb + 3], y1 = bounds[pb + 4], z1 = bounds[pb + 5];
        if (x0 < binMinX[b]) binMinX[b] = x0;
        if (y0 < binMinY[b]) binMinY[b] = y0;
        if (z0 < binMinZ[b]) binMinZ[b] = z0;
        if (x1 > binMaxX[b]) binMaxX[b] = x1;
        if (y1 > binMaxY[b]) binMaxY[b] = y1;
        if (z1 > binMaxZ[b]) binMaxZ[b] = z1;
      }

      // 前綴 bin AABB 聯集
      let lminX = Infinity, lminY = Infinity, lminZ = Infinity;
      let lmaxX = -Infinity, lmaxY = -Infinity, lmaxZ = -Infinity;
      let acc = 0;
      for (let b = 0; b < bins; b++) {
        const bc = binCount[b];
        acc += bc;
        if (bc > 0) {
          if (binMinX[b] < lminX) lminX = binMinX[b];
          if (binMinY[b] < lminY) lminY = binMinY[b];
          if (binMinZ[b] < lminZ) lminZ = binMinZ[b];
          if (binMaxX[b] > lmaxX) lmaxX = binMaxX[b];
          if (binMaxY[b] > lmaxY) lmaxY = binMaxY[b];
          if (binMaxZ[b] > lmaxZ) lmaxZ = binMaxZ[b];
        }
        leftCount[b] = acc;
        if (acc > 0) {
          const ax = lmaxX - lminX, ay = lmaxY - lminY, az = lmaxZ - lminZ;
          leftArea[b] = 2 * (ax * ay + ay * az + az * ax);
        } else {
          leftArea[b] = 0;
        }
      }
      // 後綴 bin AABB 聯集
      let rminX = Infinity, rminY = Infinity, rminZ = Infinity;
      let rmaxX = -Infinity, rmaxY = -Infinity, rmaxZ = -Infinity;
      acc = 0;
      for (let b = bins - 1; b >= 0; b--) {
        const bc = binCount[b];
        acc += bc;
        if (bc > 0) {
          if (binMinX[b] < rminX) rminX = binMinX[b];
          if (binMinY[b] < rminY) rminY = binMinY[b];
          if (binMinZ[b] < rminZ) rminZ = binMinZ[b];
          if (binMaxX[b] > rmaxX) rmaxX = binMaxX[b];
          if (binMaxY[b] > rmaxY) rmaxY = binMaxY[b];
          if (binMaxZ[b] > rmaxZ) rmaxZ = binMaxZ[b];
        }
        rightCount[b] = acc;
        if (acc > 0) {
          const ax = rmaxX - rminX, ay = rmaxY - rminY, az = rmaxZ - rminZ;
          rightArea[b] = 2 * (ax * ay + ay * az + az * ax);
        } else {
          rightArea[b] = 0;
        }
      }
      for (let b = 0; b < bins - 1; b++) {
        const lc = leftCount[b], rc = rightCount[b + 1];
        if (lc === 0 || rc === 0) continue;
        const cost = TRAVERSAL_COST + (leftArea[b] * lc + rightArea[b + 1] * rc) * invParentArea;
        if (cost < bestCost) {
          bestCost = cost;
          bestAxis = axis;
          bestBin = b;
        }
      }
    }

    let mid;
    if (bestAxis < 0) {
      // 退化（質心全同或無有效 bin 切分）：以索引平分
      mid = (start + end) >> 1;
    } else {
      // 依最佳 bin 原地分割 order
      const cMin = bestAxis === 0 ? cminX : bestAxis === 1 ? cminY : cminZ;
      const cMax = bestAxis === 0 ? cmaxX : bestAxis === 1 ? cmaxY : cmaxZ;
      const scale = bins / (cMax - cMin);
      let i = start, j = end - 1;
      while (i <= j) {
        const p = order[i];
        const raw = (centroids[p * 3 + bestAxis] - cMin) * scale;
        const b = raw >= bins ? bins - 1 : raw > 0 ? raw | 0 : 0;
        if (b <= bestBin) {
          i++;
        } else {
          order[i] = order[j];
          order[j] = p;
          j--;
        }
      }
      mid = i;
      if (mid === start || mid === end) mid = (start + end) >> 1;
    }

    if (nodeCount + 2 > capacity) grow();
    const left = nodeCount;
    const right = left + 1;
    nodeCount += 2;
    u32[w + W_LF] = left;
    u32[w + W_COUNT] = 0;
    stack.push(right, mid, end, left, start, mid);
  }

  // 樹深（葉節點深度上限檢查用）：內部節點 leftFirst 為左子、left+1 為右子（見上方配發）
  let maxDepth = 0;
  {
    const stNode = [0];
    const stDepth = [0];
    while (stNode.length > 0) {
      const nd = stNode.pop();
      const dp = stDepth.pop();
      if (dp > maxDepth) maxDepth = dp;
      const wn = nd * NODE_WORDS;
      if (u32[wn + W_COUNT] === 0) {
        const lf = u32[wn + W_LF];
        stNode.push(lf, lf + 1);
        stDepth.push(dp + 1, dp + 1);
      }
    }
  }

  const used = nodeCount * BVH_NODE_STRIDE;
  const out = used === buffer.byteLength ? buffer : buffer.slice(0, used);
  return { buffer: out, nodeCount, maxDepth };
}

function assertArrayLike(value, label) {
  if (!value || typeof value !== 'object' || typeof value.length !== 'number') {
    throw new Error(`PrismRT: BVH.build ${label} must be an array or typed array`);
  }
}

class BVH {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('PrismRT: BVH options must be an object');
    const { maxLeafSize = 4, bins = 12 } = options;
    if (!Number.isInteger(maxLeafSize) || maxLeafSize < 1) {
      throw new Error(`PrismRT: BVH maxLeafSize must be a positive integer (got ${maxLeafSize})`);
    }
    if (!Number.isInteger(bins) || bins < 2) {
      throw new Error(`PrismRT: BVH bins must be an integer >= 2 (got ${bins})`);
    }
    this.maxLeafSize = maxLeafSize;
    this.bins = bins;
    const empty = new ArrayBuffer(0);
    this.nodes = { u32: new Uint32Array(empty), f32: new Float32Array(empty), count: 0 };
    this.nodeCount = 0;
    this.maxDepth = 0;
    this.triOrder = new Uint32Array(0);
    this.bounds = new AABB();
    this._built = false;
    this._v0 = null;
    this._v1 = null;
    this._v2 = null;
    this._stack = new Uint32Array(64);
  }

  build(positions, indices) {
    assertArrayLike(positions, 'positions');
    assertArrayLike(indices, 'indices');
    if (positions.length % 3 !== 0) {
      throw new Error(`PrismRT: BVH.build positions length ${positions.length} is not a multiple of 3`);
    }
    if (indices.length % 3 !== 0) {
      throw new Error(`PrismRT: BVH.build indices length ${indices.length} is not a multiple of 3`);
    }
    const triCount = indices.length / 3;
    if (triCount === 0) throw new Error('PrismRT: BVH.build requires at least one triangle');
    const vertexCount = positions.length / 3;

    for (let i = 0; i < positions.length; i++) {
      if (!Number.isFinite(positions[i])) {
        throw new Error(`PrismRT: BVH.build positions contains non-finite value at index ${i}`);
      }
    }
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (!Number.isInteger(idx) || idx < 0 || idx >= vertexCount) {
        throw new Error(`PrismRT: BVH.build triangle index ${idx} out of range [0, ${vertexCount})`);
      }
    }

    // SoA：頂點座標、質心、AABB（皆以 float32 儲存，與 GPU 精度一致）
    const v0 = new Float32Array(triCount * 3);
    const v1 = new Float32Array(triCount * 3);
    const v2 = new Float32Array(triCount * 3);
    const centroids = new Float32Array(triCount * 3);
    const primBounds = new Float32Array(triCount * 6);
    for (let t = 0; t < triCount; t++) {
      const i0 = indices[t * 3] * 3, i1 = indices[t * 3 + 1] * 3, i2 = indices[t * 3 + 2] * 3;
      const t3 = t * 3;
      v0[t3] = positions[i0]; v0[t3 + 1] = positions[i0 + 1]; v0[t3 + 2] = positions[i0 + 2];
      v1[t3] = positions[i1]; v1[t3 + 1] = positions[i1 + 1]; v1[t3 + 2] = positions[i1 + 2];
      v2[t3] = positions[i2]; v2[t3 + 1] = positions[i2 + 1]; v2[t3 + 2] = positions[i2 + 2];
      const x0 = v0[t3], y0 = v0[t3 + 1], z0 = v0[t3 + 2];
      const x1 = v1[t3], y1 = v1[t3 + 1], z1 = v1[t3 + 2];
      const x2 = v2[t3], y2 = v2[t3 + 1], z2 = v2[t3 + 2];
      centroids[t3] = (x0 + x1 + x2) / 3;
      centroids[t3 + 1] = (y0 + y1 + y2) / 3;
      centroids[t3 + 2] = (z0 + z1 + z2) / 3;
      const b = t * 6;
      primBounds[b] = Math.min(x0, x1, x2);
      primBounds[b + 1] = Math.min(y0, y1, y2);
      primBounds[b + 2] = Math.min(z0, z1, z2);
      primBounds[b + 3] = Math.max(x0, x1, x2);
      primBounds[b + 4] = Math.max(y0, y1, y2);
      primBounds[b + 5] = Math.max(z0, z1, z2);
    }

    const order = new Uint32Array(triCount);
    for (let i = 0; i < triCount; i++) order[i] = i;

    const { buffer, nodeCount, maxDepth } = buildNodes(triCount, centroids, primBounds, order, this.maxLeafSize, this.bins, false);

    this._v0 = v0;
    this._v1 = v1;
    this._v2 = v2;
    this.triOrder = order;
    this.nodeCount = nodeCount;
    this.maxDepth = maxDepth;
    this.nodes = { u32: new Uint32Array(buffer), f32: new Float32Array(buffer), count: nodeCount };
    this.bounds = new AABB(
      new Vec3(this.nodes.f32[0], this.nodes.f32[1], this.nodes.f32[2]),
      new Vec3(this.nodes.f32[4], this.nodes.f32[5], this.nodes.f32[6]),
    );
    this._built = true;
    return this;
  }

  intersect(ray, tMin = 0, tMax = Infinity) {
    if (!this._built) throw new Error('PrismRT: BVH.intersect called before build()');
    if (!ray || typeof ray !== 'object' || !ray.origin || !ray.direction) {
      throw new Error('PrismRT: BVH.intersect requires ray { origin, direction }');
    }
    const o = ray.origin, d = ray.direction;
    const ox = o.x, oy = o.y, oz = o.z;
    const dx = d.x, dy = d.y, dz = d.z;
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz) ||
        !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
      throw new Error('PrismRT: BVH.intersect ray origin/direction must have finite components');
    }
    if (typeof tMin !== 'number' || Number.isNaN(tMin)) throw new Error('PrismRT: BVH.intersect tMin must be a number');
    if (typeof tMax !== 'number' || Number.isNaN(tMax)) throw new Error('PrismRT: BVH.intersect tMax must be a number');
    if (tMax < tMin) return null;

    const px0 = Math.abs(dx) < PARALLEL_EPS;
    const py0 = Math.abs(dy) < PARALLEL_EPS;
    const pz0 = Math.abs(dz) < PARALLEL_EPS;
    const invX = px0 ? 0 : 1 / dx;
    const invY = py0 ? 0 : 1 / dy;
    const invZ = pz0 ? 0 : 1 / dz;

    const u32 = this.nodes.u32, f32 = this.nodes.f32;
    const v0 = this._v0, v1 = this._v1, v2 = this._v2;
    const triOrder = this.triOrder;

    let stack = this._stack;
    let sp = 0;
    stack[sp++] = 0;
    let bestT = tMax, bestTri = -1, bestU = 0, bestV = 0;

    while (sp > 0) {
      const node = stack[--sp];
      const w = node * NODE_WORDS;

      // AABB slab：|d| < 1e-12 的軸單獨檢查原點是否落在區間內
      let t0 = tMin, t1 = bestT;
      {
        const mn = f32[w + W_BMIN], mx = f32[w + W_BMAX];
        if (px0) {
          if (ox < mn || ox > mx) continue;
        } else {
          let ta = (mn - ox) * invX, tb = (mx - ox) * invX;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }
      {
        const mn = f32[w + W_BMIN + 1], mx = f32[w + W_BMAX + 1];
        if (py0) {
          if (oy < mn || oy > mx) continue;
        } else {
          let ta = (mn - oy) * invY, tb = (mx - oy) * invY;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }
      {
        const mn = f32[w + W_BMIN + 2], mx = f32[w + W_BMAX + 2];
        if (pz0) {
          if (oz < mn || oz > mx) continue;
        } else {
          let ta = (mn - oz) * invZ, tb = (mx - oz) * invZ;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
          if (ta > t0) t0 = ta;
          if (tb < t1) t1 = tb;
          if (t0 > t1) continue;
        }
      }

      const lf = u32[w + W_LF];
      const cnt = u32[w + W_COUNT];
      if (cnt > 0) {
        // 葉節點：Möller–Trumbore（雙面、cull 關閉）
        for (let k = lf, ke = lf + cnt; k < ke; k++) {
          const p = triOrder[k];
          const p3 = p * 3;
          const ax = v0[p3], ay = v0[p3 + 1], az = v0[p3 + 2];
          const e1x = v1[p3] - ax, e1y = v1[p3 + 1] - ay, e1z = v1[p3 + 2] - az;
          const e2x = v2[p3] - ax, e2y = v2[p3 + 1] - ay, e2z = v2[p3 + 2] - az;
          const pvx = dy * e2z - dz * e2y;
          const pvy = dz * e2x - dx * e2z;
          const pvz = dx * e2y - dy * e2x;
          const det = e1x * pvx + e1y * pvy + e1z * pvz;
          if (det > -TRI_EPS && det < TRI_EPS) continue;
          const invDet = 1 / det;
          const tx = ox - ax, ty = oy - ay, tz = oz - az;
          const u = (tx * pvx + ty * pvy + tz * pvz) * invDet;
          if (u < 0 || u > 1) continue;
          const qvx = ty * e1z - tz * e1y;
          const qvy = tz * e1x - tx * e1z;
          const qvz = tx * e1y - ty * e1x;
          const v = (dx * qvx + dy * qvy + dz * qvz) * invDet;
          if (v < 0 || u + v > 1) continue;
          const t = (e2x * qvx + e2y * qvy + e2z * qvz) * invDet;
          if (t < tMin || t > bestT) continue;
          // 同 t 時取較小原始三角形索引，與暴力法（依索引順序、嚴格小於）一致
          if (t < bestT || bestTri < 0 || p < bestTri) {
            bestT = t;
            bestTri = p;
            bestU = u;
            bestV = v;
          }
        }
      } else {
        if (sp + 2 > stack.length) {
          const next = new Uint32Array(stack.length * 2);
          next.set(stack);
          stack = next;
          this._stack = next;
        }
        stack[sp++] = lf;
        stack[sp++] = lf + 1;
      }
    }

    if (bestTri < 0) return null;
    return { t: bestT, tri: bestTri, u: bestU, v: bestV };
  }
}

class TLAS {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('PrismRT: TLAS options must be an object');
    const { maxLeafSize = 1 } = options;
    if (!Number.isInteger(maxLeafSize) || maxLeafSize < 1) {
      throw new Error(`PrismRT: TLAS maxLeafSize must be a positive integer (got ${maxLeafSize})`);
    }
    this.maxLeafSize = maxLeafSize;
    const empty = new ArrayBuffer(0);
    this.nodes = { u32: new Uint32Array(empty), f32: new Float32Array(empty), count: 0 };
    this.nodeCount = 0;
    this.maxDepth = 0;
    this.bounds = new AABB();
  }

  build(boxes) {
    if (!Array.isArray(boxes)) throw new Error('PrismRT: TLAS.build boxes must be an array of { min, max }');
    const count = boxes.length;
    if (count === 0) throw new Error('PrismRT: TLAS.build requires at least one box');

    const centroids = new Float32Array(count * 3);
    const primBounds = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const box = boxes[i];
      if (!box || typeof box !== 'object' || !box.min || !box.max) {
        throw new Error(`PrismRT: TLAS.build box ${i} must have { min:[x,y,z], max:[x,y,z] }`);
      }
      const mn = box.min, mx = box.max;
      if (typeof mn.length !== 'number' || mn.length < 3 || typeof mx.length !== 'number' || mx.length < 3) {
        throw new Error(`PrismRT: TLAS.build box ${i} min/max must have 3 components`);
      }
      const x0 = mn[0], y0 = mn[1], z0 = mn[2];
      const x1 = mx[0], y1 = mx[1], z1 = mx[2];
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
          !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1)) {
        throw new Error(`PrismRT: TLAS.build box ${i} contains non-finite value`);
      }
      if (x0 > x1 || y0 > y1 || z0 > z1) {
        throw new Error(`PrismRT: TLAS.build box ${i} has min > max`);
      }
      const b = i * 6;
      primBounds[b] = x0; primBounds[b + 1] = y0; primBounds[b + 2] = z0;
      primBounds[b + 3] = x1; primBounds[b + 4] = y1; primBounds[b + 5] = z1;
      const c = i * 3;
      centroids[c] = (primBounds[b] + primBounds[b + 3]) * 0.5;
      centroids[c + 1] = (primBounds[b + 1] + primBounds[b + 4]) * 0.5;
      centroids[c + 2] = (primBounds[b + 2] + primBounds[b + 5]) * 0.5;
    }

    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;

    // 葉節點 leftFirst 必須指向輸入 boxes 的原始索引，因此 directLeaf=true
    const { buffer, nodeCount, maxDepth } = buildNodes(count, centroids, primBounds, order, this.maxLeafSize, TLAS_BINS, true);

    this.nodeCount = nodeCount;
    this.maxDepth = maxDepth;
    this.nodes = { u32: new Uint32Array(buffer), f32: new Float32Array(buffer), count: nodeCount };
    this.bounds = new AABB(
      new Vec3(this.nodes.f32[0], this.nodes.f32[1], this.nodes.f32[2]),
      new Vec3(this.nodes.f32[4], this.nodes.f32[5], this.nodes.f32[6]),
    );
    return this;
  }
}
__exports["GPU_BVH_MAX_DEPTH"] = GPU_BVH_MAX_DEPTH;
__exports["BVH"] = BVH;
__exports["TLAS"] = TLAS;

});

// ---- core/procedural_noise.js ----
__def("core/procedural_noise.js", function(__exports, __req) {
// PrismRT 可平鋪 3D 噪聲體積（RGBA8）生成：R=低頻 FBM、G=中頻 FBM、B=高頻 ridged、A=Worley F1

const { clamp } = __req("core/math.js");

const INV_U32 = 1 / 4294967296; // uint32 → [0,1)
const WORLEY_CELLS = 8;
const WORLEY_JITTER = 0.8; // 特徵點在 cell 內的抖動幅度（置中於 0.5）
const WORLEY_SCALE = 1.1; // 實測 F1 均值 ≈0.51、最大 ≈1.16；乘 1.1 後僅約 0.3% voxel 飽和於 255

// 低/中/高頻 FBM 設定；period 為 2 的冪，大於 size 時 clamp 至 size 以維持平鋪
const LOW_FBM = { periods: [4, 8, 16, 32], gains: [1, 0.5, 0.25, 0.125], ridged: false };
const MID_FBM = { periods: [8, 16, 32], gains: [1, 0.55, 0.3025], ridged: false };
const HIGH_FBM = { periods: [16, 32], gains: [0.6, 0.4], ridged: true };

// 整數 hash (x,y,z,seed) → uint32：乘法混合 + lowbias32 finalizer
function hash3u(x, y, z, seed) {
  let h = seed ^ Math.imul(x, 0x27d4eb2d);
  h = Math.imul(h ^ Math.imul(y, 0x165667b1), 0x9e3779b1);
  h = Math.imul(h ^ Math.imul(z, 0x85ebca77), 0xc2b2ae3d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

function hash01(x, y, z, seed) {
  return hash3u(x, y, z, seed) * INV_U32;
}

// 任意有限數 seed → uint32（整數取低位，小數部分一併混入；-0 視同 0）
function normalizeSeed(seed) {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new Error(`PrismRT: generateNoiseVolume seed must be a finite number (got ${String(seed)})`);
  }
  const intPart = Math.trunc(seed);
  const lo = intPart >>> 0;
  const hi = Math.floor(intPart / 4294967296) >>> 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  const frac = seed - intPart;
  if (frac !== 0) h = (h + Math.floor(frac * 4294967296)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

// 由主 seed 衍生各通道／octave 的獨立 hash 種子
function deriveSeed(seedU, channel, octave) {
  let h = seedU ^ Math.imul(channel + 1, 0x9e3779b1) ^ Math.imul(octave + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// 週期 value noise：格點座標取模 period、quintic 三線性內插，回傳 [0,1]
function valueNoise3(x, y, z, period, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const tx = quintic(x - ix), ty = quintic(y - iy), tz = quintic(z - iz);
  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const z0 = ((iz % period) + period) % period;
  const x1 = x0 + 1 === period ? 0 : x0 + 1;
  const y1 = y0 + 1 === period ? 0 : y0 + 1;
  const z1 = z0 + 1 === period ? 0 : z0 + 1;
  const c000 = hash01(x0, y0, z0, seed), c100 = hash01(x1, y0, z0, seed);
  const c010 = hash01(x0, y1, z0, seed), c110 = hash01(x1, y1, z0, seed);
  const c001 = hash01(x0, y0, z1, seed), c101 = hash01(x1, y0, z1, seed);
  const c011 = hash01(x0, y1, z1, seed), c111 = hash01(x1, y1, z1, seed);
  const a0 = c000 + (c100 - c000) * tx;
  const a1 = c010 + (c110 - c010) * tx;
  const b0 = c001 + (c101 - c001) * tx;
  const b1 = c011 + (c111 - c011) * tx;
  const u = a0 + (a1 - a0) * ty;
  const v = b0 + (b1 - b0) * ty;
  return u + (v - u) * tz;
}

// 將 FBM 原始值寫入 raw（以 voxel 中心取樣；座標乘上週期即為 lattice 座標）
function fillFBM(raw, size, invSize, spec, channel, seedU) {
  const count = spec.periods.length;
  const periods = new Array(count);
  const gains = spec.gains;
  const seeds = new Array(count);
  for (let o = 0; o < count; o++) {
    periods[o] = spec.periods[o] > size ? size : spec.periods[o];
    seeds[o] = deriveSeed(seedU, channel, o);
  }
  const ridged = spec.ridged;
  let i = 0;
  for (let z = 0; z < size; z++) {
    const nz = (z + 0.5) * invSize;
    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5) * invSize;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5) * invSize;
        let sum = 0;
        for (let o = 0; o < count; o++) {
          const p = periods[o];
          const n = valueNoise3(nx * p, ny * p, nz * p, p, seeds[o]);
          if (ridged) {
            // ridged：1−|2n−1| 形成漣漪脊線，平方銳化脊線並使分佈置中
            const r = 1 - Math.abs(2 * n - 1);
            sum += gains[o] * r * r;
          } else {
            sum += gains[o] * n;
          }
        }
        raw[i++] = sum;
      }
    }
  }
}

// 將 raw 線性拉伸（min→0、max→255）後寫入指定通道
function stretchToChannel(raw, out, channel, total) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < total; i++) {
    const v = raw[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min;
  const scale = range > 0 ? 255 / range : 0;
  for (let i = 0; i < total; i++) {
    out[i * 4 + channel] = Math.round((raw[i] - min) * scale);
  }
}

// 8×8×8 cell 的週期特徵點表（每 cell 一點，抖動 ±0.4 cell）
function buildWorleyFeatures(seedU) {
  const count = WORLEY_CELLS * WORLEY_CELLS * WORLEY_CELLS;
  const fx = new Float64Array(count);
  const fy = new Float64Array(count);
  const fz = new Float64Array(count);
  const sx = deriveSeed(seedU, 3, 0);
  const sy = deriveSeed(seedU, 3, 1);
  const sz = deriveSeed(seedU, 3, 2);
  let i = 0;
  for (let z = 0; z < WORLEY_CELLS; z++) {
    for (let y = 0; y < WORLEY_CELLS; y++) {
      for (let x = 0; x < WORLEY_CELLS; x++) {
        fx[i] = 0.5 + (hash01(x, y, z, sx) - 0.5) * WORLEY_JITTER;
        fy[i] = 0.5 + (hash01(x, y, z, sy) - 0.5) * WORLEY_JITTER;
        fz[i] = 0.5 + (hash01(x, y, z, sz) - 0.5) * WORLEY_JITTER;
        i++;
      }
    }
  }
  return { fx, fy, fz };
}

// Worley F1：掃 3×3×3 鄰近 cell（cell 座標以 & 7 週期環繞），回傳最近特徵點距離（cell 單位）
function worleyF1(px, py, pz, fx, fy, fz) {
  const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
  const lx = px - cx, ly = py - cy, lz = pz - cz;
  let best = Infinity;
  for (let dz = -1; dz <= 1; dz++) {
    const nz = (cz + dz + 8) & 7;
    const zBase = nz << 6;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = (cy + dy + 8) & 7;
      const yBase = zBase | (ny << 3);
      for (let dx = -1; dx <= 1; dx++) {
        const idx = yBase | ((cx + dx + 8) & 7);
        const ddx = dx + fx[idx] - lx;
        const ddy = dy + fy[idx] - ly;
        const ddz = dz + fz[idx] - lz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < best) best = d2;
      }
    }
  }
  return Math.sqrt(best);
}

function fillWorley(out, size, invSize, seedU) {
  const { fx, fy, fz } = buildWorleyFeatures(seedU);
  const cellScale = WORLEY_CELLS * invSize;
  let i = 0;
  for (let z = 0; z < size; z++) {
    const pz = (z + 0.5) * cellScale;
    for (let y = 0; y < size; y++) {
      const py = (y + 0.5) * cellScale;
      for (let x = 0; x < size; x++) {
        const px = (x + 0.5) * cellScale;
        const f1 = worleyF1(px, py, pz, fx, fy, fz);
        out[i * 4 + 3] = Math.round(clamp(f1 * WORLEY_SCALE, 0, 1) * 255);
        i++;
      }
    }
  }
}

/**
 * 生成可平鋪（週期 = size）的 3D 噪聲體積，佈局 index = (z*size + y)*size + x、每 voxel RGBA 4 bytes。
 * R：低頻 FBM（4 octaves，週期 4/8/16/32，gain 0.5）；G：中頻 FBM（3 octaves，週期 8/16/32，gain 0.55）；
 * B：高頻 ridged（週期 16/32，2 octaves，(1−|2n−1|)²）；A：Worley F1（8×8×8 cell，clamp(f1·1.1)·255）。
 */
function generateNoiseVolume(size = 64, seed = 1337) {
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 8 || !Number.isInteger(Math.log2(size))) {
    throw new Error(`PrismRT: generateNoiseVolume size must be a power of two >= 8 (got ${String(size)})`);
  }
  const seedU = normalizeSeed(seed);
  const total = size * size * size;
  const out = new Uint8Array(total * 4);
  const raw = new Float32Array(total);
  const invSize = 1 / size;

  fillFBM(raw, size, invSize, LOW_FBM, 0, seedU);
  stretchToChannel(raw, out, 0, total);

  fillFBM(raw, size, invSize, MID_FBM, 1, seedU);
  stretchToChannel(raw, out, 1, total);

  fillFBM(raw, size, invSize, HIGH_FBM, 2, seedU);
  stretchToChannel(raw, out, 2, total);

  fillWorley(out, size, invSize, seedU);
  return out;
}
__exports["generateNoiseVolume"] = generateNoiseVolume;

});

// ---- renderer/shader_loader.js ----
__def("renderer/shader_loader.js", function(__exports, __req) {
// PrismRT shader_loader.js — WGSL 來源載入（內聯優先，否則 fetch URL）與組裝（含自訂程序化片段注入）

const { getCustomProceduralEntries, getProceduralVersion } = __req("core/material.js");

const SHADER_ENTRIES = Object.freeze(['pathtrace', 'hybrid', 'denoise', 'blit', 'bloom', 'flare', 'ssao', 'composite', 'ibl']);

const ENTRY_FILES = {
  pathtrace: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'bvh.wgsl', 'pathtrace.wgsl'],
  hybrid: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'hybrid.wgsl'],
  // IBL 需 skyRadiance（bsdf.wgsl），而 bsdf 的 buildSurface 依賴 procedural.wgsl，故一併拼接
  ibl: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'ibl_prefilter.wgsl'],
  denoise: ['common.wgsl', 'denoise_atrous.wgsl'],
  blit: ['common.wgsl', 'blit.wgsl'],
  bloom: ['common.wgsl', 'bloom.wgsl'],
  flare: ['common.wgsl', 'flare.wgsl'],
  ssao: ['common.wgsl', 'hybrid_ao.wgsl'],
  composite: ['common.wgsl', 'hybrid_composite.wgsl'],
};
const KNOWN_SHADERS = new Set(Object.values(ENTRY_FILES).flat());

const rawCache = new Map(); // filename -> Promise<string>
// key：含程序化片段的 entry 為 `${entry}:${version}`，其餘固定為 `${entry}`（不含程序化程式碼）
const assembledCache = new Map();

function clearShaderCache() {
  assembledCache.clear();
}

async function loadRaw(name) {
  const inline = typeof globalThis !== 'undefined'
    ? (globalThis.__PRISM_INLINE_SHADERS__ || globalThis.INLINED_SHADERS)
    : undefined;
  if (inline && typeof inline[name] === 'string') {
    return inline[name];
  }
  if (rawCache.has(name)) return rawCache.get(name);
  if (!KNOWN_SHADERS.has(name)) throw new Error(`PrismRT: unknown shader file "${name}"`);
  const promise = (async () => {
    // <prism-dev-fetch>
    // 開發模式（未打包、無內聯表）才以相對 URL 讀取 .wgsl；單檔打包時 scripts/bundle.mjs 會把此區塊換成丟錯
    const url = new URL(`../shaders/${name}`, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`PrismRT: failed to load shader "${name}" from ${url} (HTTP ${res.status})`);
    return res.text();
    // </prism-dev-fetch>
  })();
  rawCache.set(name, promise);
  try {
    return await promise;
  } catch (err) {
    rawCache.delete(name);
    throw err;
  }
}

function injectCustomProcedurals(proceduralSrc) {
  const entries = getCustomProceduralEntries();
  const fnMarker = '// __PRISM_CUSTOM_FUNCTIONS__';
  const switchMarker = '// __PRISM_CUSTOM_SWITCH__';
  if (!proceduralSrc.includes(fnMarker) || !proceduralSrc.includes(switchMarker)) {
    throw new Error('PrismRT: procedural.wgsl missing custom injection markers');
  }
  if (entries.length === 0) {
    return proceduralSrc.replace(fnMarker, '').replace(switchMarker, '');
  }
  const functions = entries.map((e) => `// custom procedural: ${e.fnName} (id ${e.id})\n${e.wgsl}`).join('\n\n');
  const cases = entries.map((e) => `    case ${e.id}u: { return ${e.fnName}(p, n, curv, seed); }`).join('\n');
  const switchCode = `  switch (id) {\n${cases}\n    default: { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }\n  }`;
  return proceduralSrc.replace(fnMarker, functions).replace(switchMarker, switchCode);
}

/**
 * M12：bsdf.wgsl 的 buildSurface 共用 4 參數 atlasSample。
 * atlasSample 已改為 5 參數（末位 lod），故依 entry 改寫呼叫：
 * - compute / ibl：補上 lod = 0；- hybrid fragment：改呼叫 atlasSampleAuto（以 dpdx/dpdy 算 lod）。
 * 以括號深度配對，避免誤傷 `(texFlags & ...)` 內的括號。
 */
function rewriteAtlasCalls(src, auto) {
  const needle = 'atlasSample(';
  let out = '';
  let cursor = 0;
  while (true) {
    const at = src.indexOf(needle, cursor);
    if (at < 0) { out += src.slice(cursor); break; }
    let depth = 0;
    let end = at + needle.length - 1;
    for (; end < src.length; end++) {
      const ch = src[end];
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) break; }
    }
    if (end >= src.length) throw new Error('PrismRT: unbalanced atlasSample call in bsdf.wgsl');
    const args = src.slice(at + needle.length, end);
    out += src.slice(cursor, at);
    out += auto ? `atlasSampleAuto(${args})` : `atlasSample(${args}, 0)`;
    cursor = end + 1;
  }
  return out;
}

/** 載入並組裝指定 entry 的完整 WGSL 字串 */
async function loadShader(entry) {
  if (!ENTRY_FILES[entry]) throw new Error(`PrismRT: unknown shader entry "${entry}"`);
  const files = ENTRY_FILES[entry];
  const key = files.includes('procedural.wgsl') ? `${entry}:${getProceduralVersion()}` : entry;
  if (assembledCache.has(key)) return assembledCache.get(key);
  const promise = (async () => {
    const parts = [];
    for (const file of files) {
      let src = await loadRaw(file);
      if (file === 'procedural.wgsl') src = injectCustomProcedurals(src);
      if (file === 'bsdf.wgsl') {
        // M11 相容修正：CameraUBO 時間在 lens.z（apertureRadius, focusDistance, time, pad）
        src = src.replaceAll('camera.time', 'camera.lens.z');
        src = rewriteAtlasCalls(src, entry === 'hybrid');
      }
      parts.push(`// ===== ${file} =====\n${src}`);
    }
    return parts.join('\n\n');
  })();
  assembledCache.set(key, promise);
  try {
    return await promise;
  } catch (err) {
    assembledCache.delete(key);
    throw err;
  }
}
__exports["SHADER_ENTRIES"] = SHADER_ENTRIES;
__exports["clearShaderCache"] = clearShaderCache;
__exports["loadShader"] = loadShader;

});

// ---- renderer/path_tracer.js ----
__def("renderer/path_tracer.js", function(__exports, __req) {
// PrismRT path_tracer.js — 路徑追蹤 Compute Pass、Ping-Pong 累積、À-Trous 降噪鏈、共用 Blit 輸出 Pass

const { loadShader } = __req("renderer/shader_loader.js");

const computeVisibility = () => GPUShaderStage.COMPUTE;
const fragVisibility = () => GPUShaderStage.FRAGMENT;

// ---------------- 共用輸出 Pass（色調映射 + 縮放） ----------------

class BlitPass {
  constructor(renderer) {
    this.r = renderer;
    this.module = null;
    this.layouts = {};
    this.pipelines = {};
    this.paramsBuffer = null;
    this._bindGroups = new Map(); // key -> GPUBindGroup
    this._paramsScratch = new ArrayBuffer(64);
    this._paramsF32 = new Float32Array(this._paramsScratch); // 重用，避免每幀新建視圖
    this.bloomModule = null;
    this.bloomPipeline = null;
    this.bloomLayout = null;
    this.bloomBuffers = [];
    this.bloomA = null;
    this.bloomB = null;
    this._bloomBlurGroups = [];
    this._bloomExtractGroups = new Map();
    this._bloomScratch = new Float32Array(16);
    this.flareModule = null;
    this.flarePipeline = null;
    this.flareLayout = null;
    this.flareBuffers = [];
    this.flareA = null;
    this._flareGroups = new Map();
    this._flareScratch = new Float32Array(16);
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [code, bloomCode, flareCode] = await Promise.all([loadShader('blit'), loadShader('bloom'), loadShader('flare')]);
    this.module = await r._createModule('blit', code);
    this.bloomModule = await r._createModule('bloom', bloomCode);
    this.flareModule = await r._createModule('flare', flareCode);

    const makeLayout = (sampleType) => device.createBindGroupLayout({
      label: `PrismRT:blitLayout:${sampleType}`,
      entries: [
        { binding: 0, visibility: fragVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragVisibility(), texture: { sampleType, viewDimension: '2d' } },
        { binding: 2, visibility: fragVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 3, visibility: fragVisibility(), texture: { sampleType, viewDimension: '2d' } },
      ],
    });
    this.layouts.unfilterable = makeLayout('unfilterable-float');
    this.layouts.float = makeLayout('float');
    this.paramsBuffer = device.createBuffer({ label: 'PrismRT:blitParams', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    for (const variant of ['unfilterable', 'float']) {
      const layout = device.createPipelineLayout({ label: `PrismRT:blitPipelineLayout:${variant}`, bindGroupLayouts: [this.layouts[variant]] });
      this.pipelines[variant] = device.createRenderPipeline({
        label: `PrismRT:blitPipeline:${variant}`,
        layout,
        vertex: { module: this.module, entryPoint: 'vsMain' },
        fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: r.format }] },
        primitive: { topology: 'triangle-list' },
      });
    }

    this.bloomLayout = device.createBindGroupLayout({
      label: 'PrismRT:bloomLayout',
      entries: [
        { binding: 0, visibility: computeVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: computeVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: computeVisibility(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
      ],
    });
    this.bloomPipeline = device.createComputePipeline({
      label: 'PrismRT:bloomPipeline',
      layout: device.createPipelineLayout({ label: 'PrismRT:bloomPipelineLayout', bindGroupLayouts: [this.bloomLayout] }),
      compute: { module: this.bloomModule, entryPoint: 'main' },
    });
    for (let i = 0; i < 7; i++) {
      this.bloomBuffers.push(device.createBuffer({ label: `PrismRT:bloomParams${i}`, size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    }

    this.flareLayout = device.createBindGroupLayout({
      label: 'PrismRT:flareLayout',
      entries: [
        { binding: 0, visibility: computeVisibility(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: computeVisibility(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: computeVisibility(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
      ],
    });
    this.flarePipeline = device.createComputePipeline({
      label: 'PrismRT:flarePipeline',
      layout: device.createPipelineLayout({ label: 'PrismRT:flarePipelineLayout', bindGroupLayouts: [this.flareLayout] }),
      compute: { module: this.flareModule, entryPoint: 'main' },
    });
    this.flareBuffers.push(device.createBuffer({ label: 'PrismRT:flareParams', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));

    // 半解析度 flare 目標（encode 時依來源尺寸重建）
    const flareTex = device.createTexture({
      label: 'PrismRT:flareA',
      size: [1, 1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.flareA = { texture: flareTex, view: flareTex.createView(), width: 1, height: 1 };
  }

  clearCache() {
    this._bindGroups.clear();
    this._bloomExtractGroups.clear();
    this._flareGroups.clear();
  }

  _getBindGroup(view, variant, bloomView = view, flareView = view) {
    let m = this._bindGroups.get(view);
    if (!m) {
      m = {};
      this._bindGroups.set(view, m);
    }
    const entry = m[variant];
    if (entry && entry.bloomView === bloomView && entry.flareView === flareView) return entry.bg;
    const bg = this.r.device.createBindGroup({
      label: `PrismRT:blitBindGroup:${variant}`,
      layout: this.layouts[variant],
      entries: [
        { binding: 0, resource: { buffer: this.paramsBuffer } },
        { binding: 1, resource: view },
        { binding: 2, resource: bloomView },
        { binding: 3, resource: flareView },
      ],
    });
    m[variant] = { bg, bloomView, flareView };
    return bg;
  }

  _destroyBloomTextures() {
    if (this.bloomA) this.bloomA.texture.destroy();
    if (this.bloomB) this.bloomB.texture.destroy();
    if (this.flareA) this.flareA.texture.destroy();
    this.bloomA = null;
    this.bloomB = null;
    this.flareA = null;
    this._bloomBlurGroups = [];
    this._bloomExtractGroups.clear();
    this._flareGroups.clear();
    this._bindGroups.clear();
  }

  _ensureBloomTextures(srcWidth, srcHeight) {
    const device = this.r.device;
    const bw = Math.max(1, Math.floor(srcWidth / 2));
    const bh = Math.max(1, Math.floor(srcHeight / 2));
    if (this.bloomA && this.bloomA.width === bw && this.bloomA.height === bh) return;
    this._destroyBloomTextures();
    const make = (label) => {
      const texture = device.createTexture({
        label,
        size: [bw, bh, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      return { texture, view: texture.createView(), width: bw, height: bh };
    };
    this.bloomA = make('PrismRT:bloomA');
    this.bloomB = make('PrismRT:bloomB');
    this.flareA = make('PrismRT:flareA');
    const mk = (label, srcView, dstView, bufferIndex) => device.createBindGroup({
      label,
      layout: this.bloomLayout,
      entries: [
        { binding: 0, resource: { buffer: this.bloomBuffers[bufferIndex] } },
        { binding: 1, resource: srcView },
        { binding: 2, resource: dstView },
      ],
    });
    this._bloomBlurGroups = [];
    for (let i = 0; i < 3; i++) {
      this._bloomBlurGroups.push({
        h: mk(`PrismRT:bloomBlurH${i}`, this.bloomA.view, this.bloomB.view, 1 + i * 2),
        v: mk(`PrismRT:bloomBlurV${i}`, this.bloomB.view, this.bloomA.view, 2 + i * 2),
      });
    }
  }

  _writeBloomParams(index, srcW, srcH, dstW, dstH, mode, threshold, spread) {
    const f = this._bloomScratch;
    f[0] = srcW; f[1] = srcH; f[2] = dstW; f[3] = dstH;
    f[4] = mode; f[5] = threshold; f[6] = spread; f[7] = 0;
    for (let i = 8; i < 16; i++) f[i] = 0;
    this.r.device.queue.writeBuffer(this.bloomBuffers[index], 0, this._bloomScratch);
  }

  /**
   * 編碼全螢幕 blit 到 canvas 當前紋理。
   * variant: 'unfilterable'（來源 rgba32float）或 'float'（來源 rgba16float）
   */
  encode(encoder, srcView, { variant = 'unfilterable', exposure = 1, tonemapMode = 0, srcWidth, srcHeight, dstView = null }) {
    const r = this.r;
    const bloomOpt = r.options ? r.options.bloom : null;
    const bloomOn = !!bloomOpt && bloomOpt.enabled !== false && bloomOpt.strength > 0 && srcWidth > 0 && srcHeight > 0;
    const flareOpt = r.options ? r.options.flare : null;
    const flareOn = !!flareOpt && flareOpt.enabled !== false && flareOpt.strength > 0 && srcWidth > 0 && srcHeight > 0;
    let bloomView = srcView;
    let bloomStrength = 0;
    if (bloomOn || flareOn) {
      this._ensureBloomTextures(srcWidth, srcHeight);
    }
    if (bloomOn) {
      const bw = this.bloomA.width, bh = this.bloomA.height;
      this._writeBloomParams(0, srcWidth, srcHeight, bw, bh, 0, bloomOpt.threshold, 1);
      let bg = this._bloomExtractGroups.get(srcView);
      if (!bg) {
        bg = r.device.createBindGroup({
          label: 'PrismRT:bloomExtract',
          layout: this.bloomLayout,
          entries: [
            { binding: 0, resource: { buffer: this.bloomBuffers[0] } },
            { binding: 1, resource: srcView },
            { binding: 2, resource: this.bloomA.view },
          ],
        });
        this._bloomExtractGroups.set(srcView, bg);
      }
      const spreads = [1, 2, 3];
      for (let i = 0; i < 3; i++) {
        this._writeBloomParams(1 + i * 2, bw, bh, bw, bh, 1, 0, spreads[i]);
        this._writeBloomParams(2 + i * 2, bw, bh, bw, bh, 2, 0, spreads[i]);
      }
      const cp = encoder.beginComputePass({ label: 'PrismRT:bloom' });
      cp.setPipeline(this.bloomPipeline);
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
      for (let i = 0; i < 3; i++) {
        cp.setBindGroup(0, this._bloomBlurGroups[i].h);
        cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
        cp.setBindGroup(0, this._bloomBlurGroups[i].v);
        cp.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8), 1);
      }
      cp.end();
      bloomView = this.bloomA.view;
      bloomStrength = bloomOpt.strength;
    }

    // flare：於 bloom 後、blit 前編碼半解析度星芒 compute
    let flareView = srcView;
    let flareStrength = 0;
    const flareW = flareOn ? this.flareA.width : 0;
    const flareH = flareOn ? this.flareA.height : 0;
    if (flareOn) {
      const f = this._flareScratch;
      f[0] = srcWidth; f[1] = srcHeight; f[2] = flareW; f[3] = flareH;
      f[4] = flareOpt.threshold; f[5] = flareOpt.length; f[6] = flareOpt.sharpness; f[7] = flareOpt.halo;
      f[8] = flareOpt.rotation; f[9] = flareOpt.arms; f[10] = 0; f[11] = 0;
      f[12] = flareOpt.tint[0]; f[13] = flareOpt.tint[1]; f[14] = flareOpt.tint[2]; f[15] = 0;
      r.device.queue.writeBuffer(this.flareBuffers[0], 0, this._flareScratch);
      let fg = this._flareGroups.get(srcView);
      if (!fg) {
        fg = r.device.createBindGroup({
          label: 'PrismRT:flare',
          layout: this.flareLayout,
          entries: [
            { binding: 0, resource: { buffer: this.flareBuffers[0] } },
            { binding: 1, resource: srcView },
            { binding: 2, resource: this.flareA.view },
          ],
        });
        this._flareGroups.set(srcView, fg);
      }
      const fp = encoder.beginComputePass({ label: 'PrismRT:flare' });
      fp.setPipeline(this.flarePipeline);
      fp.setBindGroup(0, fg);
      fp.dispatchWorkgroups(Math.ceil(flareW / 8), Math.ceil(flareH / 8), 1);
      fp.end();
      flareView = this.flareA.view;
      flareStrength = flareOpt.strength;
    }

    const canvasTex = r.context.getCurrentTexture();
    const target = dstView ?? canvasTex.createView();
    const dstW = canvasTex.width;
    const dstH = canvasTex.height;
    const f32 = this._paramsF32;
    f32[0] = srcWidth; f32[1] = srcHeight; f32[2] = dstW; f32[3] = dstH;
    f32[4] = exposure; f32[5] = tonemapMode; f32[6] = bloomStrength; f32[7] = 0;
    f32[8] = flareStrength; f32[9] = flareW; f32[10] = flareH; f32[11] = 0;
    for (let i = 12; i < 16; i++) f32[i] = 0;
    r.device.queue.writeBuffer(this.paramsBuffer, 0, this._paramsScratch);
    const pass = encoder.beginRenderPass({
      label: 'PrismRT:blit',
      colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    pass.setPipeline(this.pipelines[variant]);
    pass.setBindGroup(0, this._getBindGroup(srcView, variant, bloomView, flareView));
    pass.draw(3, 1, 0, 0);
    pass.end();
  }

  destroy() {
    if (this.paramsBuffer) this.paramsBuffer.destroy();
    this.paramsBuffer = null;
    for (const b of this.bloomBuffers) b.destroy();
    this.bloomBuffers = [];
    for (const b of this.flareBuffers) b.destroy();
    this.flareBuffers = [];
    this._destroyBloomTextures();
  }
}

// ---------------- 路徑追蹤與降噪 ----------------

const MAX_DENOISE_PASSES = 5;

class PathTracerPass {
  constructor(renderer) {
    this.r = renderer;
    this.ptLayout = null;
    this.denoiseLayout = null;
    this.ptPipeline = null;
    this.denoisePipeline = null;
    this.textures = {}; // key -> { texture, view }
    this.size = { width: 0, height: 0 };
    this.ptBindGroupToA = null;
    this.ptBindGroupToB = null;
    this.dnBuffers = [];
    this.dnScratch = [];
    this.dnBindGroups = new Map(); // `${k}:${srcKey}` -> GPUBindGroup
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [ptCode, dnCode] = await Promise.all([loadShader('pathtrace'), loadShader('denoise')]);
    this.ptModule = await r._createModule('pathtrace', ptCode);
    this.denoiseModule = await r._createModule('denoise', dnCode);

    const vis = computeVisibility();
    this.ptLayout = device.createBindGroupLayout({
      label: 'PrismRT:ptLayout',
      entries: [
        { binding: 0, visibility: vis, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vis, buffer: { type: 'uniform' } },
        ...[2, 3, 4, 5, 6, 7, 8, 9].map((b) => ({ binding: b, visibility: vis, buffer: { type: 'read-only-storage' } })),
        { binding: 10, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 11, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 12, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 13, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 14, visibility: vis, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 15, visibility: vis, sampler: { type: 'filtering' } },
        { binding: 16, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 17, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 18, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        // M16：HDRI 環境圖（equirect rgba16float）+ 線性取樣器（未啟用時綁 1×1 dummy，flag bit7=0）
        { binding: 19, visibility: vis, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 20, visibility: vis, sampler: { type: 'filtering' } },
        // M18：temporal reprojection history（prevViewProj mat4 + info vec4，128B）
        { binding: 21, visibility: vis, buffer: { type: 'uniform' } },
      ],
    });
    this.denoiseLayout = device.createBindGroupLayout({
      label: 'PrismRT:denoiseLayout',
      entries: [
        { binding: 0, visibility: vis, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 2, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 3, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 4, visibility: vis, storageTexture: { access: 'write-only', format: 'rgba32float', viewDimension: '2d' } },
        { binding: 5, visibility: vis, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
      ],
    });

    this.ptPipeline = device.createComputePipeline({
      label: 'PrismRT:pathtrace',
      layout: device.createPipelineLayout({ label: 'PrismRT:ptPipelineLayout', bindGroupLayouts: [this.ptLayout] }),
      compute: { module: this.ptModule, entryPoint: 'main' },
    });
    this.denoisePipeline = device.createComputePipeline({
      label: 'PrismRT:denoise',
      layout: device.createPipelineLayout({ label: 'PrismRT:denoisePipelineLayout', bindGroupLayouts: [this.denoiseLayout] }),
      compute: { module: this.denoiseModule, entryPoint: 'main' },
    });

    for (let k = 0; k < MAX_DENOISE_PASSES; k++) {
      this.dnBuffers.push(device.createBuffer({ label: `PrismRT:denoiseParams${k}`, size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
      this.dnScratch.push(new ArrayBuffer(64));
    }
  }

  _createTexture(label, width, height) {
    return this.r.device.createTexture({
      label,
      size: [width, height],
      format: 'rgba32float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
  }

  /** 依內部解析度建立 Accum / Denoise / G-Buffer 紋理與 PT bind groups */
  createSizeDependentResources(width, height) {
    this.destroyTextures();
    this.size = { width, height };
    const device = this.r.device;
    for (const key of ['accumA', 'accumB', 'denoiseA', 'denoiseB', 'gbufNormalDepth', 'gbufAlbedo']) {
      const texture = this._createTexture(`PrismRT:${key}`, width, height);
      this.textures[key] = { texture, view: texture.createView() };
    }
    this.dnBindGroups.clear();
    this.createBindGroups();
  }

  /** 建立 PT bind groups（場景緩衝或 Atlas 變更後需重建） */
  createBindGroups() {
    if (!this.textures.accumA) return;
    const r = this.r;
    const device = r.device;
    const buf = r.gpuBuffers;
    const common = [
      { binding: 0, resource: { buffer: r.cameraBuffer } },
      { binding: 1, resource: { buffer: r.paramsBuffer } },
      { binding: 2, resource: { buffer: buf.get('vertices') } },
      { binding: 3, resource: { buffer: buf.get('triIndices') } },
      { binding: 4, resource: { buffer: buf.get('blasNodes') } },
      { binding: 5, resource: { buffer: buf.get('tlasNodes') } },
      { binding: 6, resource: { buffer: buf.get('instances') } },
      { binding: 7, resource: { buffer: buf.get('materials') } },
      { binding: 8, resource: { buffer: buf.get('lights') } },
      { binding: 9, resource: { buffer: buf.get('emissiveTris') } },
      { binding: 11, resource: r.atlasViews.albedo },
      { binding: 12, resource: r.atlasViews.normal },
      { binding: 13, resource: r.atlasViews.orm },
      { binding: 14, resource: r.noiseView },
      { binding: 15, resource: r.noiseSampler },
      // M16：HDRI 環境圖（未啟用時為 1×1 dummy；flags bit7 控制是否取樣）
      { binding: 19, resource: r.envHdrView },
      { binding: 20, resource: r.envHdrSampler },
      // M18：temporal reprojection history UBO
      { binding: 21, resource: { buffer: r._historyBuffer } },
    ];
    const make = (label, readView, writeView) => device.createBindGroup({
      label,
      layout: this.ptLayout,
      entries: [
        ...common,
        { binding: 10, resource: readView },
        { binding: 16, resource: writeView },
        { binding: 17, resource: this.textures.gbufNormalDepth.view },
        { binding: 18, resource: this.textures.gbufAlbedo.view },
      ],
    });
    // toA: 讀 accumB、寫 accumA（sampleIndex 偶數時使用）
    this.ptBindGroupToA = make('PrismRT:ptBindGroup:toA', this.textures.accumB.view, this.textures.accumA.view);
    // toB: 讀 accumA、寫 accumB（sampleIndex 奇數時使用）
    this.ptBindGroupToB = make('PrismRT:ptBindGroup:toB', this.textures.accumA.view, this.textures.accumB.view);
    this.dnBindGroups.clear();
  }

  _getDenoiseBindGroup(k, srcKey, srcView, dstView, rawKey) {
    const key = `${k}:${srcKey}:${rawKey}`;
    let bg = this.dnBindGroups.get(key);
    if (!bg) {
      bg = this.r.device.createBindGroup({
        label: `PrismRT:denoiseBindGroup:${key}`,
        layout: this.denoiseLayout,
        entries: [
          { binding: 0, resource: { buffer: this.dnBuffers[k] } },
          { binding: 1, resource: srcView },
          { binding: 2, resource: this.textures.gbufNormalDepth.view },
          { binding: 3, resource: this.textures.gbufAlbedo.view },
          { binding: 4, resource: dstView },
          { binding: 5, resource: this.textures[rawKey].view },
        ],
      });
      // binding 5 = rawAccum（原始累積，供最終 pass 依 finalMix 混合）；中間 pass 時 mix=0 不讀取
      this.dnBindGroups.set(key, bg);
    }
    return bg;
  }

  _writeDenoiseParams(k, iterations, width, height, sigmaNormal, sigmaDepth, sigmaAlbedo, mix) {
    const buf = this.dnScratch[k];
    const u32 = new Uint32Array(buf);
    const f32 = new Float32Array(buf);
    u32[0] = k;
    u32[1] = iterations;
    u32[2] = 1 << k;
    u32[3] = 0;
    f32[4] = width; f32[5] = height; f32[6] = 1 / width; f32[7] = 1 / height;
    f32[8] = sigmaNormal; f32[9] = sigmaDepth; f32[10] = sigmaAlbedo; f32[11] = 0;
    f32[12] = mix; f32[13] = 0; f32[14] = 0; f32[15] = 0;
    this.r.device.queue.writeBuffer(this.dnBuffers[k], 0, buf);
  }

  /**
   * frame: { sampleIndex, denoiseMix }
   * 編碼順序：PT compute →（可選）À-Trous 降噪鏈 → blit 至 canvas
   */
  encode(encoder, frame) {
    const r = this.r;
    const { width: W, height: H } = this.size;
    const sampleIndex = frame.sampleIndex;
    const toA = (sampleIndex % 2) === 0;
    const ctx = { device: r.device, encoder, renderer: r, frame };

    r._runHooks('beforePathtrace', ctx);
    {
      const pass = encoder.beginComputePass({ label: 'PrismRT:pathtrace' });
      pass.setPipeline(this.ptPipeline);
      pass.setBindGroup(0, toA ? this.ptBindGroupToA : this.ptBindGroupToB);
      pass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
      pass.end();
    }
    r._runHooks('afterPathtrace', ctx);

    const curAccumView = toA ? this.textures.accumA.view : this.textures.accumB.view;
    const curAccumKey = toA ? 'accumA' : 'accumB';
    let finalView = curAccumView;

    const dn = r.options.denoise;
    const iterations = dn && dn.enabled ? Math.min(dn.iterations | 0, MAX_DENOISE_PASSES) : 0;
    if (iterations > 0 && frame.denoiseMix < 1) {
      r._runHooks('beforeDenoise', ctx);
      for (let k = 0; k < iterations; k++) {
        const srcView = k === 0 ? curAccumView : ((k % 2) === 1 ? this.textures.denoiseA.view : this.textures.denoiseB.view);
        const srcKey = k === 0 ? curAccumKey : ((k % 2) === 1 ? 'denoiseA' : 'denoiseB');
        const dstView = (k % 2) === 0 ? this.textures.denoiseA.view : this.textures.denoiseB.view;
        const isLast = k === iterations - 1;
        this._writeDenoiseParams(k, iterations, W, H, dn.sigmaNormal, dn.sigmaDepth, dn.sigmaAlbedo, isLast ? frame.denoiseMix : 0);
        const bg = this._getDenoiseBindGroup(k, srcKey, srcView, dstView, curAccumKey);
        const pass = encoder.beginComputePass({ label: `PrismRT:denoise:${k}` });
        pass.setPipeline(this.denoisePipeline);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
        pass.end();
        finalView = dstView;
      }
      r._runHooks('afterDenoise', ctx);
    }

    r._runHooks('beforeBlit', ctx);
    r.blitter.encode(encoder, finalView, {
      variant: 'unfilterable',
      exposure: r._effectiveExposure(),
      tonemapMode: r._tonemapMode(),
      srcWidth: W,
      srcHeight: H,
    });
    r._runHooks('afterBlit', ctx);
  }

  destroyTextures() {
    for (const key of Object.keys(this.textures)) {
      this.textures[key].texture.destroy();
    }
    this.textures = {};
    this.dnBindGroups.clear();
  }

  destroy() {
    this.destroyTextures();
    for (const b of this.dnBuffers) b.destroy();
    this.dnBuffers = [];
  }
}
__exports["BlitPass"] = BlitPass;
__exports["PathTracerPass"] = PathTracerPass;

});

// ---- core/frustum.js ----
__def("core/frustum.js", function(__exports, __req) {
// PrismRT 視錐體剔除：由 view-projection 矩陣取出 6 個正規化平面（Gribb–Hartmann，WebGPU clip z ∈ [0,1]）

const { Mat4, AABB, Vec3 } = __req("core/math.js");

/** 寫入單一平面並以法線長度正規化；退化（長度 0 或非有限）時寫入零平面（保守：不剔除任何物件） */
function _setPlane(planes, o, a, b, c, d) {
  const len = Math.hypot(a, b, c);
  if (Number.isFinite(len) && len > 1e-12) {
    const inv = 1 / len;
    planes[o] = a * inv;
    planes[o + 1] = b * inv;
    planes[o + 2] = c * inv;
    planes[o + 3] = d * inv;
  } else {
    planes[o] = 0;
    planes[o + 1] = 0;
    planes[o + 2] = 0;
    planes[o + 3] = 0;
  }
}

class Frustum {
  /** @param {Mat4} [matrix] 可選：建構時即設定 view-projection 矩陣 */
  constructor(matrix = null) {
    this.planes = new Float32Array(24);
    if (matrix !== null && matrix !== undefined) this.setFromProjectionMatrix(matrix);
  }

  /**
   * 由 column-major view-projection 矩陣取出 6 個平面 (a,b,c,d)，內側為 a·x+b·y+c·z+d ≥ 0。
   * 平面順序：left、right、bottom、top、near、far。
   */
  setFromProjectionMatrix(m) {
    if (!(m instanceof Mat4)) throw new Error('PrismRT: Frustum.setFromProjectionMatrix requires a Mat4');
    const e = m.elements;
    if (!e || e.length !== 16) throw new Error('PrismRT: Frustum.setFromProjectionMatrix matrix elements must have length 16');
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(e[i])) throw new Error(`PrismRT: Frustum.setFromProjectionMatrix matrix element ${i} is not finite`);
    }
    // column-major：row r 的分量為 e[r], e[4+r], e[8+r], e[12+r]
    // clip 內側：−w ≤ x ≤ w、−w ≤ y ≤ w、0 ≤ z ≤ w
    const r3a = e[3], r3b = e[7], r3c = e[11], r3d = e[15];
    const planes = this.planes;
    _setPlane(planes, 0, r3a + e[0], r3b + e[4], r3c + e[8], r3d + e[12]);   // x ≥ −w：w + x
    _setPlane(planes, 4, r3a - e[0], r3b - e[4], r3c - e[8], r3d - e[12]);   // x ≤ w：w − x
    _setPlane(planes, 8, r3a + e[1], r3b + e[5], r3c + e[9], r3d + e[13]);   // y ≥ −w：w + y
    _setPlane(planes, 12, r3a - e[1], r3b - e[5], r3c - e[9], r3d - e[13]);  // y ≤ w：w − y
    _setPlane(planes, 16, e[2], e[6], e[10], e[14]);                         // z ≥ 0：z（近平面）
    _setPlane(planes, 20, r3a - e[2], r3b - e[6], r3c - e[10], r3d - e[14]); // z ≤ w：w − z（遠平面）
    return this;
  }

  /** 保守 AABB 測試：任一平面上 AABB 的正頂點在負側即不相交 */
  intersectsAABB(aabb) {
    if (!(aabb instanceof AABB)) throw new Error('PrismRT: Frustum.intersectsAABB requires an AABB');
    if (aabb.isEmpty()) return false;
    const { min, max } = aabb;
    if (!Number.isFinite(min.x) || !Number.isFinite(min.y) || !Number.isFinite(min.z) ||
        !Number.isFinite(max.x) || !Number.isFinite(max.y) || !Number.isFinite(max.z)) {
      throw new Error('PrismRT: Frustum.intersectsAABB requires finite AABB bounds');
    }
    const p = this.planes;
    for (let o = 0; o < 24; o += 4) {
      const a = p[o], b = p[o + 1], c = p[o + 2], d = p[o + 3];
      const px = a >= 0 ? max.x : min.x;
      const py = b >= 0 ? max.y : min.y;
      const pz = c >= 0 ? max.z : min.z;
      if (a * px + b * py + c * pz + d < 0) return false;
    }
    return true;
  }

  /** 球體測試：任一平面到球心的距離小於 −radius 即不相交 */
  intersectsSphere(center, radius) {
    if (!(center instanceof Vec3)) throw new Error('PrismRT: Frustum.intersectsSphere requires a Vec3 center');
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z)) {
      throw new Error('PrismRT: Frustum.intersectsSphere center must have finite components');
    }
    if (typeof radius !== 'number' || !Number.isFinite(radius) || radius < 0) {
      throw new Error(`PrismRT: Frustum.intersectsSphere radius must be a finite number >= 0 (got ${radius})`);
    }
    const p = this.planes;
    for (let o = 0; o < 24; o += 4) {
      if (p[o] * center.x + p[o + 1] * center.y + p[o + 2] * center.z + p[o + 3] < -radius) return false;
    }
    return true;
  }
}
__exports["Frustum"] = Frustum;

});

// ---- renderer/realtime_hybrid.js ----
__def("renderer/realtime_hybrid.js", function(__exports, __req) {
// PrismRT realtime_hybrid.js — 即時光柵模式：方向光/聚光燈陰影貼圖（PCF）、HDR 前向著色、透明混合、SSAO 降噪與合成、共用 Blit 色調映射

const { loadShader } = __req("renderer/shader_loader.js");
const { Vec3, Mat4, degToRad } = __req("core/math.js");
const { Frustum } = __req("core/frustum.js");
const { SPOT_SHADOW_COUNT, SPOT_SHADOW_UBO_SIZE, SPOT_LAYER_UBO_SIZE, SSAO_PARAMS_UBO_SIZE } = __req("core/gpu_buffer.js");

const SHADOW_FORMAT = 'depth32float';
const HDR_FORMAT = 'rgba16float';
const DEPTH_FORMAT = 'depth24plus';

class HybridPass {
  constructor(renderer) {
    this.r = renderer;
    this.module = null;
    this.ssaoModule = null;
    this.compositeModule = null;
    this.layout = null;
    this.pipelineLayout = null;
    this.shadowPipeline = null;
    this.spotShadowPipeline = null;
    this.depthPrePipeline = null;
    this.skyPipeline = null;
    this.opaquePipeline = null;
    this.transparentPipeline = null;
    this.aoLayout = null;
    this.aoPipelineLayout = null;
    this.aoPipeline = null;
    this.compositeLayout = null;
    this.compositePipelineLayout = null;
    this.compositePipeline = null;
    this.shadowBuffer = null;
    this.shadowScratch = new ArrayBuffer(64);
    this.shadowMapSize = 2048;
    this.shadowTexture = null;
    this.shadowMapView = null;
    this.spotShadowSize = 1024;
    this.spotShadowTexture = null;
    this.spotShadowView = null;
    this.spotShadowLayerViews = [];
    this.spotShadowBuffer = null;
    this.spotLayerBuffers = [];
    this.spotLights = [];
    this.aoParamsBuffer = null;
    this.hdrTexture = null;
    this.hdrView = null;
    this.hdrPostTexture = null;
    this.hdrPostView = null;
    this.msaaColorTexture = null;
    this.msaaColorView = null;
    this.depthTexture = null;
    this.depthView = null;
    this.depthPreTexture = null;
    this.depthPreView = null;
    this.aoTexture = null;
    this.aoView = null;
    this.size = { width: 0, height: 0 };
    this.bindGroup = null;
    this.shadowBindGroup = null;
    this.shadowBindGroups = [];
    this.aoBindGroup = null;
    this.compositeBindGroup = null;
    this.shadowInfo = null;
    // 視錐體剔除（每幀由相機 view-projection 更新）
    this.frustum = new Frustum();
    this._cullProj = new Mat4();
    this._cullView = new Mat4();
    this._cullVP = new Mat4();
  }

  async init() {
    const r = this.r;
    const device = r.device;
    const [code, ssaoCode, compositeCode] = await Promise.all([
      loadShader('hybrid'),
      loadShader('ssao'),
      loadShader('composite'),
    ]);
    this.module = await r._createModule('hybrid', code);
    this.ssaoModule = await r._createModule('ssao', ssaoCode);
    this.compositeModule = await r._createModule('composite', compositeCode);

    const vf = () => GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const fs = () => GPUShaderStage.FRAGMENT;
    const cs = () => GPUShaderStage.COMPUTE;
    this.layout = device.createBindGroupLayout({
      label: 'PrismRT:hybridLayout',
      entries: [
        { binding: 0, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 2, visibility: fs(), buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: fs(), buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 5, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 7, visibility: fs(), texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 8, visibility: fs(), sampler: { type: 'filtering' } },
        { binding: 9, visibility: fs(), texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 10, visibility: fs(), sampler: { type: 'comparison' } },
        { binding: 11, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 12, visibility: vf(), buffer: { type: 'uniform' } },
        { binding: 13, visibility: fs(), texture: { sampleType: 'depth', viewDimension: '2d-array' } },
        // M12：IBL 環境貼圖（unfilterable-float，shader 內以 textureLoad / textureSampleLevel 讀取）
        { binding: 15, visibility: fs(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 16, visibility: fs(), texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } },
        { binding: 17, visibility: fs(), sampler: { type: 'non-filtering' } },
        // M16：HDRI 環境圖（filterable rgba16float）+ filtering sampler
        { binding: 18, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 19, visibility: fs(), sampler: { type: 'filtering' } },
      ],
    });
    this.pipelineLayout = device.createPipelineLayout({ label: 'PrismRT:hybridPipelineLayout', bindGroupLayouts: [this.layout] });
    // 陰影 pass 不可綁定 shadowMap 本身（同一 usage scope 不可同時為 attachment 與 texture binding）
    this.shadowLayout = device.createBindGroupLayout({
      label: 'PrismRT:hybridShadowLayout',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 11, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 12, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 14, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    this.shadowPipelineLayout = device.createPipelineLayout({ label: 'PrismRT:hybridShadowPipelineLayout', bindGroupLayouts: [this.shadowLayout] });

    this.aoLayout = device.createBindGroupLayout({
      label: 'PrismRT:aoLayout',
      entries: [
        { binding: 0, visibility: cs(), buffer: { type: 'uniform' } },
        { binding: 1, visibility: cs(), texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 2, visibility: cs(), storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' } },
        { binding: 3, visibility: cs(), buffer: { type: 'uniform' } },
      ],
    });
    this.aoPipelineLayout = device.createPipelineLayout({ label: 'PrismRT:aoPipelineLayout', bindGroupLayouts: [this.aoLayout] });
    this.compositeLayout = device.createBindGroupLayout({
      label: 'PrismRT:compositeLayout',
      entries: [
        { binding: 0, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 1, visibility: fs(), texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: fs(), buffer: { type: 'uniform' } },
      ],
    });
    this.compositePipelineLayout = device.createPipelineLayout({ label: 'PrismRT:compositePipelineLayout', bindGroupLayouts: [this.compositeLayout] });

    const vertexLayout = {
      arrayStride: 64,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 16, format: 'float32x4' },
        { shaderLocation: 2, offset: 32, format: 'float32x4' },
        { shaderLocation: 3, offset: 48, format: 'float32x2' },
      ],
    };
    const instanceLayout = {
      arrayStride: 128,
      stepMode: 'instance',
      attributes: [
        { shaderLocation: 4, offset: 0, format: 'float32x4' },
        { shaderLocation: 5, offset: 16, format: 'float32x4' },
        { shaderLocation: 6, offset: 32, format: 'float32x4' },
        { shaderLocation: 7, offset: 48, format: 'float32x4' },
        { shaderLocation: 8, offset: 64, format: 'float32x4' },
        { shaderLocation: 9, offset: 80, format: 'float32x4' },
        { shaderLocation: 10, offset: 96, format: 'uint32x4' },
      ],
    };
    this.vertexLayout = vertexLayout;
    this.instanceLayout = instanceLayout;

    const msaa = r.options.msaa;

    this.shadowPipeline = device.createRenderPipeline({
      label: 'PrismRT:shadowPipeline',
      layout: this.shadowPipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsShadow', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 1,
        depthBiasSlopeScale: 1.0,
        depthBiasClamp: 0,
      },
    });

    this.spotShadowPipeline = device.createRenderPipeline({
      label: 'PrismRT:spotShadowPipeline',
      layout: this.shadowPipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsSpotShadow', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 1,
        depthBiasSlopeScale: 1.0,
        depthBiasClamp: 0,
      },
    });

    // SSAO 深度預處理：1× depth32float，與主 pass 相同的頂點位移
    this.depthPrePipeline = device.createRenderPipeline({
      label: 'PrismRT:depthPrePipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsDepth', buffers: [vertexLayout, instanceLayout] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: SHADOW_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
    });

    this.aoPipeline = device.createComputePipeline({
      label: 'PrismRT:aoPipeline',
      layout: this.aoPipelineLayout,
      compute: { module: this.ssaoModule, entryPoint: 'main' },
    });

    this.compositePipeline = device.createRenderPipeline({
      label: 'PrismRT:compositePipeline',
      layout: this.compositePipelineLayout,
      vertex: { module: this.compositeModule, entryPoint: 'vsComposite' },
      fragment: { module: this.compositeModule, entryPoint: 'fsComposite', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });

    this.skyPipeline = device.createRenderPipeline({
      label: 'PrismRT:skyPipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsSky' },
      fragment: { module: this.module, entryPoint: 'fsSky', targets: [{ format: HDR_FORMAT }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: msaa },
    });

    this.opaquePipeline = device.createRenderPipeline({
      label: 'PrismRT:hybridOpaquePipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsMain', buffers: [vertexLayout, instanceLayout] },
      fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: HDR_FORMAT }] },
      // 右手系外向逆時針纏繞；WebGPU 預設 frontFace 'ccw' 已與 NDC（y 向上）一致
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: msaa },
    });

    const premultipliedBlend = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    this.transparentPipeline = device.createRenderPipeline({
      label: 'PrismRT:hybridTransparentPipeline',
      layout: this.pipelineLayout,
      vertex: { module: this.module, entryPoint: 'vsMain', buffers: [vertexLayout, instanceLayout] },
      fragment: { module: this.module, entryPoint: 'fsMain', targets: [{ format: HDR_FORMAT, blend: premultipliedBlend }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'less' },
      multisample: { count: msaa },
    });

    this.shadowBuffer = device.createBuffer({ label: 'PrismRT:shadowUBO', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadowMapSize = r.options.shadowMapSize;
    this.shadowTexture = device.createTexture({
      label: 'PrismRT:shadowMap',
      size: [this.shadowMapSize, this.shadowMapSize],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowMapView = this.shadowTexture.createView();

    this.spotShadowBuffer = device.createBuffer({ label: 'PrismRT:spotShadowUBO', size: SPOT_SHADOW_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.spotLayerBuffers = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.spotLayerBuffers.push(device.createBuffer({
        label: `PrismRT:spotLayerUBO${k}`,
        size: SPOT_LAYER_UBO_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }));
    }
    this.aoParamsBuffer = device.createBuffer({ label: 'PrismRT:aoParamsUBO', size: SSAO_PARAMS_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this.spotShadowSize = r.options.spotShadowMapSize;
    this.spotShadowTexture = device.createTexture({
      label: 'PrismRT:spotShadowMap',
      size: [this.spotShadowSize, this.spotShadowSize, SPOT_SHADOW_COUNT],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.spotShadowView = this.spotShadowTexture.createView({ dimension: '2d-array' });
    this.spotShadowLayerViews = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.spotShadowLayerViews.push(this.spotShadowTexture.createView({ dimension: '2d', baseArrayLayer: k, arrayLayerCount: 1 }));
    }
  }

  /** M12：bind group 快取 key 含 env view（以物件識別比較），IBL 開關或重建時自動更新 */
  _computeEnvBindKey() {
    const r = this.r;
    return [r.envSpecView || r.envDummyView, r.envIrrView || r.envDummyView, r.envSampler,
      r.envHdrView || r.envDummyView, r.envHdrSampler];
  }

  refreshEnvBindGroup() {
    const key = this._computeEnvBindKey();
    const prev = this._envBindKey;
    if (this.bindGroup && prev && prev.length === key.length && key.every((v, i) => v === prev[i])) return;
    this.createBindGroup();
  }

  createBindGroup() {
    const r = this.r;
    const device = r.device;
    this.bindGroup = device.createBindGroup({
      label: 'PrismRT:hybridBindGroup',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: r.cameraBuffer } },
        { binding: 1, resource: { buffer: r.paramsBuffer } },
        { binding: 2, resource: { buffer: r.gpuBuffers.get('materials') } },
        { binding: 3, resource: { buffer: r.gpuBuffers.get('lights') } },
        { binding: 4, resource: r.atlasViews.albedo },
        { binding: 5, resource: r.atlasViews.normal },
        { binding: 6, resource: r.atlasViews.orm },
        { binding: 7, resource: r.noiseView },
        { binding: 8, resource: r.noiseSampler },
        { binding: 9, resource: this.shadowMapView },
        { binding: 10, resource: r.shadowSampler },
        { binding: 11, resource: { buffer: this.shadowBuffer } },
        { binding: 12, resource: { buffer: this.spotShadowBuffer } },
        { binding: 13, resource: this.spotShadowView },
        { binding: 15, resource: r.envSpecView || r.envDummyView },
        { binding: 16, resource: r.envIrrView || r.envDummyView },
        { binding: 17, resource: r.envSampler },
        // M16：HDRI 環境圖（未啟用時為 1×1 dummy）
        { binding: 18, resource: r.envHdrView || r.envDummyView },
        { binding: 19, resource: r.envHdrSampler },
      ],
    });
    this._envBindKey = this._computeEnvBindKey();
    this.shadowBindGroups = [];
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      this.shadowBindGroups.push(device.createBindGroup({
        label: `PrismRT:hybridShadowBindGroup${k}`,
        layout: this.shadowLayout,
        entries: [
          { binding: 0, resource: { buffer: r.cameraBuffer } },
          { binding: 1, resource: { buffer: r.paramsBuffer } },
          { binding: 11, resource: { buffer: this.shadowBuffer } },
          { binding: 12, resource: { buffer: this.spotShadowBuffer } },
          { binding: 14, resource: { buffer: this.spotLayerBuffers[k] } },
        ],
      }));
    }
    this.shadowBindGroup = this.shadowBindGroups[0];
  }

  createSizeDependentResources(width, height) {
    this.destroySizeResources();
    const device = this.r.device;
    const msaa = this.r.options.msaa;
    this.size = { width, height };
    this.hdrTexture = device.createTexture({
      label: 'PrismRT:hdrTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrView = this.hdrTexture.createView();
    this.hdrPostTexture = device.createTexture({
      label: 'PrismRT:hdrPostTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.hdrPostView = this.hdrPostTexture.createView();
    this.depthPreTexture = device.createTexture({
      label: 'PrismRT:depthPrepass',
      size: [width, height],
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.depthPreView = this.depthPreTexture.createView();
    this.aoTexture = device.createTexture({
      label: 'PrismRT:aoTarget',
      size: [width, height],
      format: HDR_FORMAT,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    this.aoView = this.aoTexture.createView();
    if (msaa > 1) {
      this.msaaColorTexture = device.createTexture({
        label: 'PrismRT:msaaColor',
        size: [width, height],
        format: HDR_FORMAT,
        sampleCount: msaa,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.msaaColorView = this.msaaColorTexture.createView();
    }
    this.depthTexture = device.createTexture({
      label: 'PrismRT:hybridDepth',
      size: [width, height],
      format: DEPTH_FORMAT,
      sampleCount: msaa,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();

    this.aoBindGroup = device.createBindGroup({
      label: 'PrismRT:aoBindGroup',
      layout: this.aoLayout,
      entries: [
        { binding: 0, resource: { buffer: this.r.cameraBuffer } },
        { binding: 1, resource: this.depthPreView },
        { binding: 2, resource: this.aoView },
        { binding: 3, resource: { buffer: this.aoParamsBuffer } },
      ],
    });
    this.compositeBindGroup = device.createBindGroup({
      label: 'PrismRT:compositeBindGroup',
      layout: this.compositeLayout,
      entries: [
        { binding: 0, resource: this.hdrView },
        { binding: 1, resource: this.aoView },
        { binding: 2, resource: { buffer: this.aoParamsBuffer } },
      ],
    });
  }

  /** 依場景世界 AABB 與太陽方向擬合正交陰影相機（ShadowUBO），並計算各 spot 透視陰影矩陣（SpotShadowUBO） */
  updateShadowUBO() {
    const r = this.r;
    const sun = r.sunLight;
    const bounds = r.sceneBounds;
    if (!bounds || bounds.isEmpty()) throw new Error('PrismRT: scene bounds empty; cannot fit shadow camera');
    const center = bounds.getCenter();
    const size = bounds.getSize();
    const radius = 0.5 * Math.hypot(size.x, size.y, size.z);
    const windMargin = r.options.wind && r.options.wind.enabled ? Math.max(0, r.options.wind.strength) * 1.4 : 0;
    const halfExtent = Math.max(radius + windMargin, 0.05) * 1.02;

    const dir = sun ? sun.getDirection(new Vec3()) : new Vec3(0, -1, 0);
    dir.normalize();
    const upRef = Math.abs(dir.y) > 0.98 ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0);
    const right = new Vec3().crossVectors(upRef, dir).normalize();
    const up = new Vec3().crossVectors(dir, right).normalize();

    let dmin = Infinity, dmax = -Infinity;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      const cx = center.x + sx * (size.x * 0.5 + windMargin);
      const cy = center.y + sy * (size.y * 0.5 + windMargin);
      const cz = center.z + sz * (size.z * 0.5 + windMargin);
      const d = (cx - center.x) * dir.x + (cy - center.y) * dir.y + (cz - center.z) * dir.z;
      if (d < dmin) dmin = d;
      if (d > dmax) dmax = d;
    }
    const pad = Math.max(0.05, radius * 0.01);
    const near = dmin - pad;
    const far = dmax + pad;

    const f32 = new Float32Array(this.shadowScratch);
    f32[0] = right.x; f32[1] = right.y; f32[2] = right.z; f32[3] = halfExtent;
    f32[4] = up.x; f32[5] = up.y; f32[6] = up.z; f32[7] = 0;
    f32[8] = dir.x; f32[9] = dir.y; f32[10] = dir.z; f32[11] = near;
    f32[12] = center.x; f32[13] = center.y; f32[14] = center.z; f32[15] = far;
    r.device.queue.writeBuffer(this.shadowBuffer, 0, this.shadowScratch);
    this.shadowInfo = { halfExtent, near, far };

    // Spot 陰影：每層一張透視 view-projection（未使用槽位保持 identity）
    const spotScratch = new Float32Array(SPOT_SHADOW_UBO_SIZE / 4);
    for (let k = 0; k < SPOT_SHADOW_COUNT; k++) {
      spotScratch[k * 16 + 0] = 1;
      spotScratch[k * 16 + 5] = 1;
      spotScratch[k * 16 + 10] = 1;
      spotScratch[k * 16 + 15] = 1;
    }
    const spots = r._spotShadowLights || [];
    for (const { node, layer } of spots) {
      const pos = node.getWorldPosition(new Vec3());
      const ldir = node.getDirection(new Vec3());
      const target = new Vec3().addVectors(pos, ldir);
      let spotFar = 0;
      for (const sx of [bounds.min.x, bounds.max.x]) {
        for (const sy of [bounds.min.y, bounds.max.y]) {
          for (const sz of [bounds.min.z, bounds.max.z]) {
            const d = Math.hypot(sx - pos.x, sy - pos.y, sz - pos.z);
            if (d > spotFar) spotFar = d;
          }
        }
      }
      spotFar += 0.05;
      if (node.range > 0) spotFar = Math.min(spotFar, node.range);
      spotFar = Math.max(spotFar, 0.2);
      const spotNear = Math.max(0.04, spotFar * 0.02);
      const proj = new Mat4().perspective(2 * degToRad(node.angle), 1, spotNear, spotFar);
      const view = new Mat4().lookAt(pos, target, new Vec3(0, 1, 0));
      const vp = new Mat4().multiplyMatrices(proj, view);
      spotScratch.set(vp.elements, layer * 16);
      r.device.queue.writeBuffer(this.spotLayerBuffers[layer], 0, new Uint32Array([layer, 0, 0, 0]));
    }
    r.device.queue.writeBuffer(this.spotShadowBuffer, 0, spotScratch);
    this.spotLights = spots.slice();
  }

  _encodeShadowPass(encoder, frame) {
    const r = this.r;
    const ctx = { device: r.device, encoder, renderer: r, frame };
    r._runHooks('beforeShadow', ctx);
    const drawCasters = (pass) => {
      pass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
      pass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
      pass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');
      for (const d of r.drawList.opaque) {
        if (d.castShadow) pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
      for (const d of r.drawList.transparent) {
        if (d.castShadow) pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
    };
    if (r.sunLight && r.sunLight.castShadow !== false) {
      const pass = encoder.beginRenderPass({
        label: 'PrismRT:shadowPass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowMapView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.shadowPipeline);
      pass.setBindGroup(0, this.shadowBindGroup);
      drawCasters(pass);
      pass.end();
    }
    for (const { layer } of this.spotLights || []) {
      const pass = encoder.beginRenderPass({
        label: `PrismRT:spotShadowPass${layer}`,
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.spotShadowLayerViews[layer],
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.spotShadowPipeline);
      pass.setBindGroup(0, this.shadowBindGroups[layer]);
      drawCasters(pass);
      pass.end();
    }
  }

  /** 視錐體剔除：停用、無 boundsWorld 或世界 AABB 與視錐體相交時回傳 true */
  _shouldDraw(draw, cullingEnabled) {
    if (!cullingEnabled || !draw.boundsWorld) return true;
    return this.frustum.intersectsAABB(draw.boundsWorld);
  }

  encode(encoder, frame) {
    const r = this.r;
    const { width: W, height: H } = this.size;
    const msaa = r.options.msaa;
    const ctx = { device: r.device, encoder, renderer: r, frame };
    this.refreshEnvBindGroup(); // M12：env view 變化時重建 bind group

    if (r._shadowDirty) {
      this.updateShadowUBO();
      if ((r.sunLight && r.sunLight.castShadow !== false) || (this.spotLights && this.spotLights.length > 0)) {
        this._encodeShadowPass(encoder, frame);
      }
      r._shadowDirty = false;
    }

    r._runHooks('beforeHybrid', ctx);

    // 視錐體剔除：僅作用於主 pass 與 SSAO 深度預處理（陰影 pass 不剔除）
    const cullingEnabled = r.options.frustumCulling !== false;
    if (cullingEnabled) {
      // 與 _packCamera 相同：aspect = 內部渲染寬高比、view = 相機 matrixWorld 反矩陣、clip = P·V·p
      const aspect = W / H;
      const proj = r.camera.getProjectionMatrix(aspect, this._cullProj);
      const view = r.camera.getViewMatrix(this._cullView);
      this._cullVP.multiplyMatrices(proj, view);
      this.frustum.setFromProjectionMatrix(this._cullVP);
    }
    const opaqueDraws = [];
    let culledOpaque = 0;
    for (const d of r.drawList.opaque) {
      if (this._shouldDraw(d, cullingEnabled)) opaqueDraws.push(d);
      else culledOpaque++;
    }
    const transparentDraws = [];
    let culledTransparent = 0;
    for (const d of r.drawList.transparent) {
      if (this._shouldDraw(d, cullingEnabled)) transparentDraws.push(d);
      else culledTransparent++;
    }
    r._culledDraws = culledOpaque + culledTransparent;
    r._drawnDraws = opaqueDraws.length + transparentDraws.length;

    const ssaoOn = !!r.options.ssao && r.options.ssao.enabled !== false;
    if (ssaoOn) {
      const ao = r.options.ssao;
      const aoF32 = new Float32Array(SSAO_PARAMS_UBO_SIZE / 4);
      aoF32[0] = W; aoF32[1] = H; aoF32[2] = 1 / W; aoF32[3] = 1 / H;
      aoF32[4] = ao.radius; aoF32[5] = ao.bias; aoF32[6] = ao.power; aoF32[7] = ao.intensity;
      r.device.queue.writeBuffer(this.aoParamsBuffer, 0, aoF32);

      // 深度預處理（僅 opaque，1× depth32float）
      const depthPass = encoder.beginRenderPass({
        label: 'PrismRT:hybridDepthPrepass',
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.depthPreView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      depthPass.setPipeline(this.depthPrePipeline);
      depthPass.setBindGroup(0, this.bindGroup);
      depthPass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
      depthPass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
      depthPass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');
      for (const d of opaqueDraws) {
        depthPass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
      depthPass.end();

      // SSAO compute（8×8 workgroup）
      const aoPass = encoder.beginComputePass({ label: 'PrismRT:aoCompute' });
      aoPass.setPipeline(this.aoPipeline);
      aoPass.setBindGroup(0, this.aoBindGroup);
      aoPass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8), 1);
      aoPass.end();
    }

    const colorAttachment = {
      view: msaa > 1 ? this.msaaColorView : this.hdrView,
      loadOp: 'clear',
      storeOp: msaa > 1 ? 'discard' : 'store',
      clearValue: { r: 0, g: 0, b: 0, a: 1 },
    };
    if (msaa > 1) colorAttachment.resolveTarget = this.hdrView;
    const pass = encoder.beginRenderPass({
      label: 'PrismRT:hybridMain',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setBindGroup(0, this.bindGroup);
    pass.setVertexBuffer(0, r.gpuBuffers.get('vertices'));
    pass.setVertexBuffer(1, r.gpuBuffers.get('instances'));
    pass.setIndexBuffer(r.gpuBuffers.get('triIndices'), 'uint32');

    // 先繪製天空背景（不寫深度），幾何隨後覆蓋
    pass.setPipeline(this.skyPipeline);
    pass.draw(3);

    pass.setPipeline(this.opaquePipeline);
    for (const d of opaqueDraws) {
      pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
    }

    if (transparentDraws.length > 0) {
      const camPos = r.camera.getWorldPosition(new Vec3());
      transparentDraws.sort((a, b) => {
        const da = (a.centerWorld.x - camPos.x) ** 2 + (a.centerWorld.y - camPos.y) ** 2 + (a.centerWorld.z - camPos.z) ** 2;
        const db = (b.centerWorld.x - camPos.x) ** 2 + (b.centerWorld.y - camPos.y) ** 2 + (b.centerWorld.z - camPos.z) ** 2;
        return db - da;
      });
      pass.setPipeline(this.transparentPipeline);
      for (const d of transparentDraws) {
        pass.drawIndexed(d.indexCount, d.instanceCount, d.firstIndex, 0, d.firstInstance);
      }
    }
    pass.end();

    if (ssaoOn) {
      const compPass = encoder.beginRenderPass({
        label: 'PrismRT:ssaoComposite',
        colorAttachments: [{
          view: this.hdrPostView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        }],
      });
      compPass.setPipeline(this.compositePipeline);
      compPass.setBindGroup(0, this.compositeBindGroup);
      compPass.draw(3);
      compPass.end();
    }
    r._runHooks('afterHybrid', ctx);

    r._runHooks('beforeBlit', ctx);
    r.blitter.encode(encoder, ssaoOn ? this.hdrPostView : this.hdrView, {
      variant: 'float',
      exposure: r._effectiveExposure(),
      tonemapMode: r._tonemapMode(),
      srcWidth: W,
      srcHeight: H,
    });
    r._runHooks('afterBlit', ctx);
  }

  destroySizeResources() {
    if (this.hdrTexture) this.hdrTexture.destroy();
    if (this.hdrPostTexture) this.hdrPostTexture.destroy();
    if (this.depthPreTexture) this.depthPreTexture.destroy();
    if (this.aoTexture) this.aoTexture.destroy();
    if (this.msaaColorTexture) this.msaaColorTexture.destroy();
    if (this.depthTexture) this.depthTexture.destroy();
    this.hdrTexture = null; this.hdrView = null;
    this.hdrPostTexture = null; this.hdrPostView = null;
    this.depthPreTexture = null; this.depthPreView = null;
    this.aoTexture = null; this.aoView = null;
    this.msaaColorTexture = null; this.msaaColorView = null;
    this.depthTexture = null; this.depthView = null;
    this.aoBindGroup = null;
    this.compositeBindGroup = null;
  }

  destroy() {
    this.destroySizeResources();
    if (this.shadowTexture) this.shadowTexture.destroy();
    if (this.shadowBuffer) this.shadowBuffer.destroy();
    if (this.spotShadowTexture) this.spotShadowTexture.destroy();
    if (this.spotShadowBuffer) this.spotShadowBuffer.destroy();
    for (const b of this.spotLayerBuffers) if (b) b.destroy();
    if (this.aoParamsBuffer) this.aoParamsBuffer.destroy();
    this.shadowTexture = null;
    this.shadowMapView = null;
    this.shadowBuffer = null;
    this.spotShadowTexture = null;
    this.spotShadowView = null;
    this.spotShadowLayerViews = [];
    this.spotShadowBuffer = null;
    this.spotLayerBuffers = [];
    this.aoParamsBuffer = null;
    this.bindGroup = null;
    this.shadowBindGroup = null;
    this.shadowBindGroups = [];
    this.shadowLayout = null;
    this.shadowPipelineLayout = null;
    this.spotLights = [];
  }
}
__exports["HybridPass"] = HybridPass;

});

// ---- importers/hdr_loader.js ----
__def("importers/hdr_loader.js", function(__exports, __req) {
// PrismRT hdr_loader.js — Radiance .hdr（RGBE）解碼與 half-float 轉換（零依賴、純 JS；不依賴 DOM）
// 支援：32-bit_rle_rgbe、新式 scanline RLE、舊式 RLE（1,1,1,E）、平坦 scanline、±Y/±X 方向。
// 輸出 linear RGB Float32Array（已還原 RGBE → 線性輻射度，未套用 EXPOSURE 標頭）。

function _asU8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('PrismRT: parseHDR expects Uint8Array, ArrayBuffer or a typed array');
}

/** RGBE → 線性 RGB 分量（mantissa · 2^(exponent-136)） */
function _rgbeToFloat(r, g, b, e) {
  if (e === 0) return [0, 0, 0];
  const f = Math.pow(2, e - 136);
  return [r * f, g * f, b * f];
}

/**
 * 解碼 Radiance .hdr（RGBE）位元組。
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input
 * @returns {{ width: number, height: number, data: Float32Array, exposure: number }}
 */
function parseHDR(input) {
  const buf = _asU8(input);
  if (buf.length < 12) throw new Error('PrismRT: parseHDR input too short to be a Radiance HDR file');

  let pos = 0;
  const decodeAscii = (start, end) => {
    let s = '';
    for (let i = start; i < end; i++) s += String.fromCharCode(buf[i]);
    return s;
  };
  const readLine = () => {
    const start = pos;
    while (pos < buf.length && buf[pos] !== 0x0a) pos++;
    if (pos >= buf.length) throw new Error('PrismRT: parseHDR truncated header (missing newline)');
    let end = pos;
    if (end > start && buf[end - 1] === 0x0d) end--;
    pos++; // skip '\n'
    return decodeAscii(start, end);
  };

  const signature = readLine();
  if (!/^#\?(RADIANCE|RGBE)/.test(signature)) {
    throw new Error(`PrismRT: parseHDR not a Radiance HDR file (bad signature "${signature.slice(0, 32)}")`);
  }

  let format = null;
  let exposure = 1;
  for (let lines = 0; ; lines++) {
    if (lines > 1024) throw new Error('PrismRT: parseHDR header too long');
    if (pos >= buf.length) throw new Error('PrismRT: parseHDR truncated header');
    const line = readLine();
    if (line === '') break;
    if (line.startsWith('FORMAT=')) {
      format = line.slice(7).trim();
    } else if (line.startsWith('EXPOSURE=')) {
      const v = Number(line.slice(9));
      if (Number.isFinite(v) && v > 0) exposure *= v;
    }
  }
  if (format !== null && format !== '32-bit_rle_rgbe') {
    throw new Error(`PrismRT: parseHDR unsupported FORMAT "${format}" (only 32-bit_rle_rgbe is supported)`);
  }

  const resLine = readLine().trim();
  const m = /^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(resLine);
  if (!m) throw new Error(`PrismRT: parseHDR invalid resolution line "${resLine.slice(0, 64)}"`);
  const flipY = m[1] === '+'; // -Y：頂行先（標準）；+Y：底行先
  const height = Number(m[2]);
  const flipX = m[3] === '-'; // +X：左至右（標準）；-X：右至左
  const width = Number(m[4]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`PrismRT: parseHDR invalid dimensions ${width}x${height}`);
  }
  if (width * height > 0x10000000) {
    throw new Error(`PrismRT: parseHDR dimensions ${width}x${height} exceed 268M pixel limit`);
  }

  const out = new Float32Array(width * height * 3);
  const scan = new Uint8Array(width * 4);

  for (let y = 0; y < height; y++) {
    if (pos + 4 > buf.length) throw new Error(`PrismRT: parseHDR truncated at scanline ${y}`);
    const c0 = buf[pos], c1 = buf[pos + 1], c2 = buf[pos + 2], c3 = buf[pos + 3];
    const isNewRle = width >= 8 && width <= 32767 && c0 === 2 && c1 === 2 && (c2 & 0x80) === 0;

    if (isNewRle) {
      const count = (c2 << 8) | c3;
      if (count !== width) {
        throw new Error(`PrismRT: parseHDR scanline ${y} RLE width ${count} != image width ${width}`);
      }
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          if (pos >= buf.length) throw new Error(`PrismRT: parseHDR truncated RLE data at scanline ${y}`);
          const code = buf[pos++];
          if (code > 128) {
            const run = code - 128;
            if (pos >= buf.length) throw new Error(`PrismRT: parseHDR truncated RLE run at scanline ${y}`);
            const val = buf[pos++];
            if (x + run > width) throw new Error(`PrismRT: parseHDR RLE run overflow at scanline ${y}`);
            for (let k = 0; k < run; k++) scan[(x + k) * 4 + ch] = val;
            x += run;
          } else if (code > 0) {
            if (pos + code > buf.length) throw new Error(`PrismRT: parseHDR truncated RLE literal at scanline ${y}`);
            if (x + code > width) throw new Error(`PrismRT: parseHDR RLE literal overflow at scanline ${y}`);
            for (let k = 0; k < code; k++) scan[(x + k) * 4 + ch] = buf[pos++];
            x += code;
          } else {
            throw new Error(`PrismRT: parseHDR invalid RLE code 0 at scanline ${y}`);
          }
        }
      }
    } else {
      // 平坦 / 舊式 RLE：逐像素讀 4 bytes（1,1,1,E 為舊式重複）
      let x = 0;
      let rshift = 0;
      while (x < width) {
        if (pos + 4 > buf.length) throw new Error(`PrismRT: parseHDR truncated pixel data at scanline ${y}`);
        const r = buf[pos], g = buf[pos + 1], b = buf[pos + 2], e = buf[pos + 3];
        pos += 4;
        if (r === 1 && g === 1 && b === 1) {
          if (x === 0) throw new Error(`PrismRT: parseHDR old-RLE run before any pixel at scanline ${y}`);
          const count = e << rshift;
          rshift += 8;
          if (count <= 0 || x + count > width) {
            throw new Error(`PrismRT: parseHDR old-RLE run overflow at scanline ${y}`);
          }
          const prev = (x - 1) * 4;
          for (let k = 0; k < count; k++, x++) {
            scan[x * 4] = scan[prev]; scan[x * 4 + 1] = scan[prev + 1];
            scan[x * 4 + 2] = scan[prev + 2]; scan[x * 4 + 3] = scan[prev + 3];
          }
        } else {
          rshift = 0;
          scan[x * 4] = r; scan[x * 4 + 1] = g; scan[x * 4 + 2] = b; scan[x * 4 + 3] = e;
          x++;
        }
      }
    }

    const rowOut = flipY ? (height - 1 - y) : y;
    for (let x = 0; x < width; x++) {
      const colOut = flipX ? (width - 1 - x) : x;
      const [lr, lg, lb] = _rgbeToFloat(scan[x * 4], scan[x * 4 + 1], scan[x * 4 + 2], scan[x * 4 + 3]);
      const o = (rowOut * width + colOut) * 3;
      out[o] = lr; out[o + 1] = lg; out[o + 2] = lb;
    }
  }

  return { width, height, data: out, exposure };
}

/**
 * 讀取 Radiance .hdr：可傳 URL 字串（fetch）或直接傳位元組/已解析物件。
 * @param {string|Uint8Array|ArrayBuffer|ArrayBufferView} source
 * @returns {Promise<{ width: number, height: number, data: Float32Array, exposure: number }>}
 */
async function loadHDR(source) {
  if (typeof source === 'string') {
    if (source.length === 0) throw new Error('PrismRT: loadHDR url must be a non-empty string');
    if (typeof fetch !== 'function') throw new Error('PrismRT: loadHDR requires fetch (or pass HDR bytes directly)');
    const res = await fetch(source);
    if (!res.ok) throw new Error(`PrismRT: loadHDR failed to load "${source}" (HTTP ${res.status})`);
    return parseHDR(await res.arrayBuffer());
  }
  if (source && typeof source === 'object' && source.data && Number.isInteger(source.width) && Number.isInteger(source.height)) {
    return source;
  }
  return parseHDR(source);
}

// ---- float32 → IEEE 754 binary16（half） ----

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/** 單一 float32 轉 half float（uint16）；僅供 pixel 資料轉換 */
function floatToHalf(value) {
  _f32[0] = value;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) {
    return (sign | 0x7c00 | (mant ? 0x0200 : 0)) & 0xffff;
  }
  let he = exp - 112; // (exp - 127) + 15
  if (he <= 0) {
    if (he < -10) return sign & 0xffff;
    mant = (mant | 0x800000) >> (1 - he);
    return (sign | (mant >> 13)) & 0xffff;
  }
  if (he >= 0x1f) return (sign | 0x7c00) & 0xffff;
  mant += 0x1000 + ((mant >> 13) & 1);
  if (mant & 0x800000) {
    mant = 0;
    he++;
    if (he >= 0x1f) return (sign | 0x7c00) & 0xffff;
  }
  return (sign | (he << 10) | (mant >> 13)) & 0xffff;
}

/**
 * 將 parseHDR 結果轉成上傳 WebGPU `rgba16float` 紋理用的 Uint16Array（RGBA half，alpha=1）。
 * @param {{ width: number, height: number, data: Float32Array }} hdr
 * @returns {Uint16Array}
 */
function hdrToRGBA16F(hdr) {
  if (!hdr || !Number.isInteger(hdr.width) || !Number.isInteger(hdr.height) || !hdr.data) {
    throw new Error('PrismRT: hdrToRGBA16F expects { width, height, data }');
  }
  const n = hdr.width * hdr.height;
  if (hdr.data.length !== n * 3) {
    throw new Error(`PrismRT: hdrToRGBA16F data length ${hdr.data.length} !== width*height*3 (${n * 3})`);
  }
  const out = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = floatToHalf(hdr.data[i * 3]);
    out[i * 4 + 1] = floatToHalf(hdr.data[i * 3 + 1]);
    out[i * 4 + 2] = floatToHalf(hdr.data[i * 3 + 2]);
    out[i * 4 + 3] = 0x3c00; // 1.0
  }
  return out;
}
__exports["parseHDR"] = parseHDR;
__exports["loadHDR"] = loadHDR;
__exports["floatToHalf"] = floatToHalf;
__exports["hdrToRGBA16F"] = hdrToRGBA16F;

});

// ---- renderer/renderer.js ----
__def("renderer/renderer.js", function(__exports, __req) {
// PrismRT renderer.js — 主控制器：WebGPU Device、Swapchain、場景→GPU 幾何/BVH 上傳、雙模式切換、Pass 鉤子、生命週期

const { Vec2, Vec3, Mat4, Quat, AABB, clamp, colorFromHex, degToRad } = __req("core/math.js");
const { VERTEX_STRIDE, BVH_NODE_STRIDE, INSTANCE_STRIDE, MATERIAL_STRIDE, LIGHT_STRIDE, EMISSIVE_TRI_STRIDE, CAMERA_UBO_SIZE, FRAME_PARAMS_UBO_SIZE, NOISE_VOLUME_SIZE, MAX_LIGHTS, MAX_EMISSIVE_TRIS, SPOT_SHADOW_COUNT, INSTANCE_FLAG, FRAME_FLAG, BufferWriter, GPUBufferRegistry, createGPUBuffer, writeGPUBuffer, alignTo } = __req("core/gpu_buffer.js");
const { Material, packMaterialBuffer } = __req("core/material.js");
const { Object3D, Mesh, InstancedMesh, Light, Camera, Scene, LIGHT_TYPES } = __req("core/scene.js");
const { BVH, TLAS, GPU_BVH_MAX_DEPTH } = __req("core/bvh.js");
const { generateNoiseVolume } = __req("core/procedural_noise.js");
const { BlitPass, PathTracerPass } = __req("renderer/path_tracer.js");
const { HybridPass } = __req("renderer/realtime_hybrid.js");
const { loadShader } = __req("renderer/shader_loader.js");
const { loadHDR, hdrToRGBA16F } = __req("importers/hdr_loader.js");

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
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('PrismRT: sky.clouds must be false, true or an options object');
  const c = { ...SKY_CLOUDS_DEFAULTS, ...value };
  if (typeof c.enabled !== 'boolean') throw new Error('PrismRT: sky.clouds.enabled must be a boolean');
  if (typeof c.coverage !== 'number' || !Number.isFinite(c.coverage) || c.coverage < 0 || c.coverage > 1) {
    throw new Error('PrismRT: sky.clouds.coverage must be a finite number in [0,1]');
  }
  if (typeof c.density !== 'number' || !Number.isFinite(c.density) || c.density < 0) {
    throw new Error('PrismRT: sky.clouds.density must be a finite number >= 0');
  }
  if (typeof c.scale !== 'number' || !Number.isFinite(c.scale) || !(c.scale > 0)) {
    throw new Error('PrismRT: sky.clouds.scale must be a positive finite number');
  }
  if (typeof c.speed !== 'number' || !Number.isFinite(c.speed)) {
    throw new Error('PrismRT: sky.clouds.speed must be a finite number');
  }
  return c;
}

function normalizeSkyStars(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...SKY_STARS_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('PrismRT: sky.stars must be false, true or an options object');
  const s = { ...SKY_STARS_DEFAULTS, ...value };
  if (typeof s.enabled !== 'boolean') throw new Error('PrismRT: sky.stars.enabled must be a boolean');
  if (typeof s.intensity !== 'number' || !Number.isFinite(s.intensity) || s.intensity < 0) {
    throw new Error('PrismRT: sky.stars.intensity must be a finite number >= 0');
  }
  if (typeof s.density !== 'number' || !Number.isFinite(s.density) || s.density < 0) {
    throw new Error('PrismRT: sky.stars.density must be a finite number >= 0');
  }
  if (typeof s.twinkle !== 'number' || !Number.isFinite(s.twinkle) || s.twinkle < 0) {
    throw new Error('PrismRT: sky.stars.twinkle must be a finite number >= 0');
  }
  return s;
}

function normalizeFlare(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...FLARE_DEFAULTS, tint: [...FLARE_DEFAULTS.tint] };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('PrismRT: flare must be false, true or an options object');
  const f = { ...FLARE_DEFAULTS, ...value };
  f.tint = Array.isArray(value.tint) ? [...value.tint] : [...FLARE_DEFAULTS.tint];
  if (typeof f.enabled !== 'boolean') throw new Error('PrismRT: flare.enabled must be a boolean');
  if (typeof f.threshold !== 'number' || !Number.isFinite(f.threshold) || f.threshold < 0) throw new Error('PrismRT: flare.threshold must be a finite number >= 0');
  if (typeof f.strength !== 'number' || !Number.isFinite(f.strength) || f.strength < 0) throw new Error('PrismRT: flare.strength must be a finite number >= 0');
  if (!Number.isInteger(f.arms) || f.arms < 2 || f.arms > 12) throw new Error('PrismRT: flare.arms must be an integer in [2,12]');
  if (typeof f.length !== 'number' || !Number.isFinite(f.length) || f.length <= 0 || f.length > 0.6) throw new Error('PrismRT: flare.length must be a finite number in (0,0.6]');
  if (typeof f.sharpness !== 'number' || !Number.isFinite(f.sharpness)) throw new Error('PrismRT: flare.sharpness must be a finite number');
  if (typeof f.halo !== 'number' || !Number.isFinite(f.halo) || f.halo < 0 || f.halo > 1) throw new Error('PrismRT: flare.halo must be a finite number in [0,1]');
  if (typeof f.rotation !== 'number' || !Number.isFinite(f.rotation)) throw new Error('PrismRT: flare.rotation must be a finite number');
  if (!Array.isArray(f.tint) || f.tint.length !== 3 || !f.tint.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
    throw new Error('PrismRT: flare.tint must be an array of 3 finite non-negative numbers');
  }
  return f;
}

function normalizeIbl(value) {
  if (value === undefined || value === null || value === false) return false;
  if (value === true) return { ...IBL_DEFAULTS };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('PrismRT: ibl must be false, true or an options object');
  const ibl = { ...IBL_DEFAULTS, ...value };
  if (typeof ibl.enabled !== 'boolean') throw new Error('PrismRT: ibl.enabled must be a boolean');
  if (!Object.prototype.hasOwnProperty.call(IBL_SPEC_SIZES, ibl.quality)) throw new Error('PrismRT: ibl.quality must be low, medium or high');
  if (typeof ibl.intensity !== 'number' || !Number.isFinite(ibl.intensity) || ibl.intensity < 0) {
    throw new Error('PrismRT: ibl.intensity must be a finite number >= 0');
  }
  return ibl;
}

function mergeOptions(raw) {
  if (raw === null || typeof raw !== 'object') throw new Error('PrismRT: options must be an object');
  const o = { ...DEFAULT_OPTIONS, ...raw };
  o.denoise = raw.denoise === false ? false : { ...DEFAULT_OPTIONS.denoise, ...(raw.denoise || {}) };
  o.ssao = raw.ssao === false ? false : { ...DEFAULT_OPTIONS.ssao, ...(raw.ssao || {}) };
  o.bloom = raw.bloom === false ? false : { ...DEFAULT_OPTIONS.bloom, ...(raw.bloom || {}) };
  o.flare = normalizeFlare(raw.flare);
  o.ibl = normalizeIbl(raw.ibl);
  const fogRaw = raw.fog === undefined || raw.fog === null || raw.fog === false ? false : (raw.fog === true ? {} : raw.fog);
  if (fogRaw !== false && (typeof fogRaw !== 'object' || Array.isArray(fogRaw))) throw new Error('PrismRT: fog must be false, true or an options object');
  o.fog = fogRaw === false ? false : { enabled: true, density: 0.02, heightMin: 0, heightMax: 4, anisotropy: 0.4, albedo: [1, 1, 1], ...fogRaw };
  if (o.fog !== false) {
    // M17：異質介質霧（3D noise 調變密度）
    const nz = o.fog.noise;
    if (nz === undefined || nz === null || nz === false) {
      o.fog.noise = false;
    } else {
      const n = nz === true ? {} : nz;
      if (typeof n !== 'object' || Array.isArray(n)) throw new Error('PrismRT: fog.noise must be false, true or an options object');
      const noise = { amount: 0.6, scale: 0.15, ...n };
      if (typeof noise.amount !== 'number' || !Number.isFinite(noise.amount) || noise.amount < 0 || noise.amount > 1) {
        throw new Error('PrismRT: fog.noise.amount must be a finite number in [0,1]');
      }
      if (typeof noise.scale !== 'number' || !Number.isFinite(noise.scale) || !(noise.scale > 0)) {
        throw new Error('PrismRT: fog.noise.scale must be a positive finite number');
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
  if (o.mode !== 'pathtrace' && o.mode !== 'hybrid') throw new Error(`PrismRT: unknown render mode "${o.mode}"`);
  if (o.tonemap !== 'agx' && o.tonemap !== 'neutral') throw new Error(`PrismRT: unknown tonemap "${o.tonemap}" (use 'agx' or 'neutral')`);
  if (!(o.exposure > 0) || !Number.isFinite(o.exposure)) throw new Error('PrismRT: exposure must be a positive finite number');
  if (!Number.isInteger(o.maxBounces) || o.maxBounces < 1 || o.maxBounces > 16) throw new Error('PrismRT: maxBounces must be an integer in [1,16]');
  if (!(o.resolutionScale > 0) || o.resolutionScale > 1) throw new Error('PrismRT: resolutionScale must be in (0,1]');
  if (![1, 2, 4].includes(o.msaa)) throw new Error('PrismRT: msaa must be 1, 2 or 4');
  if (typeof o.frustumCulling !== 'boolean') throw new Error('PrismRT: frustumCulling must be a boolean');
  if (typeof o.temporalReprojection !== 'boolean') throw new Error('PrismRT: temporalReprojection must be a boolean');
  if (!Number.isInteger(o.shadowMapSize) || o.shadowMapSize < 64 || o.shadowMapSize > 8192) throw new Error('PrismRT: shadowMapSize must be an integer in [64,8192]');
  if (!Number.isInteger(o.spotShadowMapSize) || o.spotShadowMapSize < 64 || o.spotShadowMapSize > 4096) throw new Error('PrismRT: spotShadowMapSize must be an integer in [64,4096]');
  if (o.denoise) {
    if (!Number.isInteger(o.denoise.iterations) || o.denoise.iterations < 0 || o.denoise.iterations > 5) throw new Error('PrismRT: denoise.iterations must be an integer in [0,5]');
    if (!(o.denoise.sigmaNormal > 0) || !(o.denoise.sigmaDepth > 0) || !(o.denoise.sigmaAlbedo > 0)) throw new Error('PrismRT: denoise sigmas must be positive');
    if (!Number.isInteger(o.denoise.blendSamples) || o.denoise.blendSamples < 0) throw new Error('PrismRT: denoise.blendSamples must be a non-negative integer');
  }
  if (o.ssao) {
    if (typeof o.ssao.enabled !== 'boolean') throw new Error('PrismRT: ssao.enabled must be a boolean');
    if (typeof o.ssao.radius !== 'number' || !Number.isFinite(o.ssao.radius) || !(o.ssao.radius > 0)) throw new Error('PrismRT: ssao.radius must be a positive finite number');
    if (typeof o.ssao.intensity !== 'number' || !Number.isFinite(o.ssao.intensity) || o.ssao.intensity < 0 || o.ssao.intensity > 1) throw new Error('PrismRT: ssao.intensity must be a finite number in [0,1]');
    if (typeof o.ssao.bias !== 'number' || !Number.isFinite(o.ssao.bias) || !(o.ssao.bias >= 0)) throw new Error('PrismRT: ssao.bias must be a finite number >= 0');
    if (typeof o.ssao.power !== 'number' || !Number.isFinite(o.ssao.power) || !(o.ssao.power > 0)) throw new Error('PrismRT: ssao.power must be a positive finite number');
  }
  if (o.bloom) {
    if (typeof o.bloom.enabled !== 'boolean') throw new Error('PrismRT: bloom.enabled must be a boolean');
    if (typeof o.bloom.threshold !== 'number' || !Number.isFinite(o.bloom.threshold) || o.bloom.threshold < 0) throw new Error('PrismRT: bloom.threshold must be a finite number >= 0');
    if (typeof o.bloom.strength !== 'number' || !Number.isFinite(o.bloom.strength) || o.bloom.strength < 0) throw new Error('PrismRT: bloom.strength must be a finite number >= 0');
  }
  if (o.fog !== false) {
    if (typeof o.fog.enabled !== 'boolean') throw new Error('PrismRT: fog.enabled must be a boolean');
    if (typeof o.fog.density !== 'number' || !Number.isFinite(o.fog.density) || o.fog.density < 0) throw new Error('PrismRT: fog.density must be a finite number >= 0');
    if (typeof o.fog.heightMin !== 'number' || !Number.isFinite(o.fog.heightMin)) throw new Error('PrismRT: fog.heightMin must be a finite number');
    if (typeof o.fog.heightMax !== 'number' || !Number.isFinite(o.fog.heightMax)) throw new Error('PrismRT: fog.heightMax must be a finite number');
    if (!(o.fog.heightMin < o.fog.heightMax)) throw new Error('PrismRT: fog.heightMin must be less than fog.heightMax');
    if (typeof o.fog.anisotropy !== 'number' || !Number.isFinite(o.fog.anisotropy) || !(o.fog.anisotropy > -1 && o.fog.anisotropy < 1)) throw new Error('PrismRT: fog.anisotropy must be a finite number in (-1,1)');
    if (!Array.isArray(o.fog.albedo) || o.fog.albedo.length !== 3 || !o.fog.albedo.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error('PrismRT: fog.albedo must be an array of 3 finite numbers in [0,1]');
  }
  if (!(o.wind.strength >= 0) || !(o.wind.speed > 0)) throw new Error('PrismRT: invalid wind options');
  if (!(o.water.scale > 0) || !(o.water.strength >= 0)) throw new Error('PrismRT: invalid water options');
  if (o.sky) {
    if (o.sky.groundColor !== undefined && typeof o.sky.groundColor === 'number') {
      const [r, g, b] = colorFromHex(o.sky.groundColor);
      o.sky = { ...o.sky, groundColor: [r, g, b] };
    }
    if (!Array.isArray(o.sky.groundColor) || o.sky.groundColor.length < 3) throw new Error('PrismRT: sky.groundColor must be hex or [r,g,b] linear');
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
        throw new Error('PrismRT: sky.hdri must be a URL string, { url } or parsed HDR { width, height, data }');
      }
      if (typeof o.sky.intensity !== 'number' || !Number.isFinite(o.sky.intensity) || o.sky.intensity < 0) {
        throw new Error('PrismRT: sky.intensity must be a finite number >= 0');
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

class PrismRT {
  constructor(params = {}) {
    const { canvas, scene, camera = null, ...rawOptions } = params;
    if (!canvas || typeof canvas.getContext !== 'function') throw new Error('PrismRT: constructor requires { canvas } (an HTMLCanvasElement or OffscreenCanvas)');
    if (!scene || !(scene instanceof Object3D)) throw new Error('PrismRT: constructor requires { scene } (a PrismRT Scene)');
    this.canvas = canvas;
    this.scene = scene;
    this.options = mergeOptions(rawOptions);
    if (camera !== null) {
      if (!(camera instanceof Camera)) throw new Error('PrismRT: camera must be a PrismRT Camera instance');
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
      throw new Error('PrismRT: WebGPU is not available (navigator.gpu missing). Use a WebGPU-capable browser such as Chrome/Edge 113+.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('PrismRT: no WebGPU adapter available');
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
        console.error(`PrismRT: WebGPU device lost (${info.reason}): ${info.message}`);
      }
    });
    const context = this.canvas.getContext('webgpu');
    if (!context) throw new Error('PrismRT: failed to obtain a WebGPU canvas context');
    this.context = context;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format: this.format, alphaMode: 'opaque' });
    this._canvasFormat = this.format;

    this.cameraBuffer = device.createBuffer({ label: 'PrismRT:cameraUBO', size: CAMERA_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.paramsBuffer = device.createBuffer({ label: 'PrismRT:frameParamsUBO', size: FRAME_PARAMS_UBO_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // M18：PT temporal reprojection 用：prevViewProj (mat4x4f) + info vec4f
    this._historyBuffer = device.createBuffer({ label: 'PrismRT:historyUBO', size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this._createNoiseResources();
    this._createAtlasResources();
    this.gpuBuffers = new GPUBufferRegistry(device, 'PrismRT');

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
    const module = device.createShaderModule({ label: `PrismRT:${label}`, code });
    const info = await module.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === 'error');
    const errText = errors.map((m) => `  line ${m.lineNum}:${m.linePos}: ${m.message}`).join('\n');
    const scopeErr = await device.popErrorScope();
    if (errors.length > 0) {
      throw new Error(`PrismRT: WGSL compile error in ${label}:\n${errText}`);
    }
    if (scopeErr) {
      throw new Error(`PrismRT: shader module "${label}" failed validation: ${scopeErr.message}`);
    }
    return module;
  }

  _createNoiseResources() {
    const device = this.device;
    const size = NOISE_VOLUME_SIZE;
    const data = generateNoiseVolume(size, 1337);
    this.noiseTexture = device.createTexture({
      label: 'PrismRT:noiseVolume3D',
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
      label: 'PrismRT:noiseSampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      addressModeW: 'repeat',
    });
    this.shadowSampler = device.createSampler({
      label: 'PrismRT:shadowSampler',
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
        label: `PrismRT:atlas:${key}`, size: [width, height], format: 'rgba8unorm',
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
      label: 'PrismRT:hdriDummy', size: [1, 1], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: dummy }, new Uint16Array([0, 0, 0, 0x3c00]),
      { bytesPerRow: 8 }, { width: 1, height: 1 });
    this._hdriTextures.push(dummy);
    this.envHdrView = dummy.createView();
    this.envHdrSampler = device.createSampler({
      label: 'PrismRT:hdriSampler',
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'clamp-to-edge',
    });
    const sky = this.options.sky;
    if (!sky || !sky.hdri) return;
    let hdr = sky.hdri;
    if (typeof hdr === 'string') hdr = await loadHDR(hdr);
    else if (typeof hdr.url === 'string' && !hdr.data) hdr = await loadHDR(hdr.url);
    if (!hdr || !Number.isInteger(hdr.width) || !Number.isInteger(hdr.height) || !hdr.data) {
      throw new Error('PrismRT: sky.hdri must resolve to { width, height, data } (use parseHDR/loadHDR)');
    }
    const rgba16 = hdrToRGBA16F(hdr);
    const tex = device.createTexture({
      label: 'PrismRT:hdriEnv', size: [hdr.width, hdr.height], format: 'rgba16float',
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
      label: 'PrismRT:iblDummy', size: [1, 1], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: dummy }, new Uint8Array([0, 0, 0, 0]),
      { bytesPerRow: 256 }, { width: 1, height: 1, depthOrArrayLayers: 1 });
    this._iblTextures.push(dummy);
    this.envDummyView = dummy.createView();
    this.envSpecView = this.envDummyView;
    this.envIrrView = this.envDummyView;
    this.envSampler = device.createSampler({
      label: 'PrismRT:iblSampler',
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
      label: 'PrismRT:iblEnvSpec', size: [specW, specH], format: 'rgba16float',
      mipLevelCount: IBL_MIP_LEVELS,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    const envIrrTexture = device.createTexture({
      label: 'PrismRT:iblEnvIrr', size: IBL_IRR_SIZE, format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this._iblTextures.push(envSpecTexture, envIrrTexture);
    this.envSpecView = envSpecTexture.createView({ baseMipLevel: 0, mipLevelCount: IBL_MIP_LEVELS });
    this.envIrrView = envIrrTexture.createView();

    const code = await loadShader('ibl');
    const module = await this._createModule('ibl', code);
    const pipeline = device.createComputePipeline({
      label: 'PrismRT:iblPrefilterPipeline',
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });
    const layout = pipeline.getBindGroupLayout(0);
    const levelBuffers = [];
    const bindGroups = [];
    const dispatchSizes = [];
    for (let level = 0; level <= IBL_MIP_LEVELS; level++) {
      const buf = device.createBuffer({
        label: `PrismRT:iblDispatch${level}`, size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buf, 0, new Uint32Array([level, IBL_MIP_LEVELS, 0, 0]));
      levelBuffers.push(buf);
      // storage view 僅單一 mip；最後一層用作 irradiance dispatch（該分支不寫 spec）
      const storageView = envSpecTexture.createView({
        baseMipLevel: Math.min(level, IBL_MIP_LEVELS - 1), mipLevelCount: 1,
      });
      bindGroups.push(device.createBindGroup({
        label: `PrismRT:iblBindGroup${level}`,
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
    const pass = encoder.beginComputePass({ label: 'PrismRT:iblPrefilter' });
    pass.setPipeline(ibl.pipeline);
    for (let level = 0; level < ibl.bindGroups.length; level++) {
      pass.setBindGroup(0, ibl.bindGroups[level]);
      const [w, h] = ibl.dispatchSizes[level];
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8), 1);
    }
    pass.end();
  }

  setAtlases(atlases) {
    if (atlases !== null && typeof atlases !== 'object') throw new Error('PrismRT: setAtlases expects { albedo, normal, orm } TextureAtlas instances');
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
        if (!o.material) throw new Error(`PrismRT: InstancedMesh "${o.name}" has no material`);
        items.push({ kind: 'instanced', node: o, geometry: o.geometry, material: o.material, matId: getMatId(o.material) });
      } else if (o instanceof Mesh) {
        if (!o.material) throw new Error(`PrismRT: Mesh "${o.name}" has no material`);
        items.push({ kind: 'mesh', node: o, geometry: o.geometry, material: o.material, matId: getMatId(o.material) });
      }
    });
    if (items.length === 0) throw new Error('PrismRT: scene has no visible Mesh / InstancedMesh to render');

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
        if (!g || !g.positions || !g.indices) throw new Error('PrismRT: geometry requires positions and indices');
        if (typeof g.ensureAttributes === 'function') g.ensureAttributes();
        const vcount = g.positions.length / 3;
        const bounds = typeof g.computeBounds === 'function' ? g.computeBounds() : g.bounds;
        if (!bounds || bounds.isEmpty()) throw new Error(`PrismRT: geometry "${g.name || ''}" has empty bounds`);
        const bvh = new BVH({ maxLeafSize: 4, bins: 12 });
        bvh.build(g.positions, g.indices);
        // P0-A4：GPU 走訪堆疊固定 64（bvh.wgsl）；樹深超限時靜默丟幾何 → 在此大聲失敗
        if (bvh.maxDepth > GPU_BVH_MAX_DEPTH) {
          throw new Error(`PrismRT: geometry "${g.name || ''}" BVH depth ${bvh.maxDepth} exceeds GPU traversal stack limit ${GPU_BVH_MAX_DEPTH}; split or simplify the mesh`);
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
      if (Math.abs(inv.determinant()) < 1e-14) throw new Error(`PrismRT: singular transform matrix on "${item.node.name || item.kind}"`);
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
          throw new Error(`PrismRT: emissive triangle count exceeds ${MAX_EMISSIVE_TRIS} (attempted ${emissiveTris.length / 16}). Reduce emissive triangle count or construct PrismRT with { emissiveSampling: false }`);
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
      throw new Error(`PrismRT: scene instance BVH depth ${tlas.maxDepth} exceeds GPU traversal stack limit ${GPU_BVH_MAX_DEPTH}; reduce or regroup instances`);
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
      throw new Error(`PrismRT: scene has ${nodes.length} lights; maximum supported is ${MAX_LIGHTS}`);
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
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('PrismRT: resize(width, height) requires positive integers');
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.initialized) this._applySize();
    return this;
  }

  // ---------------- 狀態切換 ----------------

  setMode(mode) {
    if (mode !== 'pathtrace' && mode !== 'hybrid') throw new Error(`PrismRT: unknown render mode "${mode}"`);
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
    if (!(scene instanceof Object3D)) throw new Error('PrismRT: setScene expects a Scene / Object3D');
    this.scene = scene;
    if (this.initialized) {
      this._uploadScene();
    }
    return this;
  }

  setCamera(camera) {
    if (!(camera instanceof Camera)) throw new Error('PrismRT: setCamera expects a Camera instance');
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
    if (!this._hooks.has(stage)) throw new Error(`PrismRT: unknown pass hook stage "${stage}" (valid: ${PASS_STAGES.join(', ')})`);
    if (typeof fn !== 'function') throw new Error('PrismRT: addPassHook expects a function');
    this._hooks.get(stage).add(fn);
    return this;
  }

  removePassHook(stage, fn) {
    if (!this._hooks.has(stage)) throw new Error(`PrismRT: unknown pass hook stage "${stage}"`);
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
    if (!this.initialized) throw new Error('PrismRT: renderer not initialized; call await renderer.init() first');
    if (this.lost) throw new Error('PrismRT: WebGPU device is lost; cannot render');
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
    if (!this._sizeReady) throw new Error('PrismRT: internal render targets are not initialized');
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
          throw new Error('PrismRT: light count changed; call renderer.markDirty() to rebuild scene buffers');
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

    const encoder = device.createCommandEncoder({ label: 'PrismRT:frame' });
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
        console.error('PrismRT: WebGPU validation error:', err.message);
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
    if (!this.initialized) throw new Error('PrismRT: call await renderer.init() before start()');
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
        console.error('PrismRT: render loop halted due to error:', err);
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
function attachRegistries(PrismRTClass, registries) {
  for (const [name, fn] of Object.entries(registries)) {
    if (typeof fn === 'function') PrismRTClass[name] = fn;
  }
}
__exports["PrismRT"] = PrismRT;
__exports["attachRegistries"] = attachRegistries;

});

// ---- core/geometry.js ----
__def("core/geometry.js", function(__exports, __req) {
// PrismRT 幾何核心：Geometry 類別、程序化幾何生成器、幾何工具與登錄表（與 AGENTS.md §10 對應）

const { Vec3, AABB, PRNG, clamp, computeNormals, computeCurvature } = __req("core/math.js");

// ---------- 參數驗證與通用助手 ----------

function _requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min) {
  if (!Number.isInteger(value) || value < min) throw new Error(`PrismRT: ${label} must be an integer >= ${min}`);
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _toF32(data, label) {
  if (data instanceof Float32Array) return data;
  if (ArrayBuffer.isView(data)) {
    if (data instanceof DataView) throw new Error(`PrismRT: ${label} must be a numeric TypedArray`);
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: ${label}[${i}] must be a finite number`);
      out[i] = v;
    }
    return out;
  }
  if (Array.isArray(data)) {
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: ${label}[${i}] must be a finite number`);
      out[i] = v;
    }
    return out;
  }
  throw new Error(`PrismRT: ${label} must be a TypedArray`);
}

function _toU32(data, label) {
  if (data instanceof Uint32Array) return data;
  const convert = (len) => {
    const out = new Uint32Array(len);
    for (let i = 0; i < len; i++) {
      const v = data[i];
      if (!Number.isInteger(v) || v < 0) throw new Error(`PrismRT: ${label}[${i}] must be a non-negative integer`);
      out[i] = v;
    }
    return out;
  };
  if (Array.isArray(data)) return convert(data.length);
  if (ArrayBuffer.isView(data) && !(data instanceof DataView)) return convert(data.length);
  throw new Error(`PrismRT: ${label} must be a TypedArray`);
}

function _checkFinite(arr, label) {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i])) throw new Error(`PrismRT: ${label}[${i}] is not finite`);
  }
}

function _toPoint3(p, label) {
  if (!p || typeof p !== 'object') throw new Error(`PrismRT: ${label} must be a Vec3 or [x, y, z]`);
  let x, y, z;
  if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
    if (p.length < 3) throw new Error(`PrismRT: ${label} must have 3 components`);
    x = p[0]; y = p[1]; z = p[2];
  } else {
    x = p.x; y = p.y; z = p.z;
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`PrismRT: ${label} must have finite numeric x, y, z`);
  }
  return new Vec3(x, y, z);
}

/**
 * 局部切線計算（與 math.computeTangents 相同契約：XYZ + handedness w）。
 * math.js 目前的 Gram-Schmidt 步驟有誤（會把切線投影成法線方向），
 * 故在此以正確的 t - n(n·t) 實作，確保切線恆垂直法線。
 */
function _computeTangents(positions, normals, uvs, indices) {
  const vertexCount = Math.floor(positions.length / 3);
  const tan1 = new Float64Array(vertexCount * 3);
  const tan2 = new Float64Array(vertexCount * 3);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
    const a = ia * 3, b = ib * 3, c = ic * 3;
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2];
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2];
    const ua = ia * 2, ub = ib * 2, uc = ic * 2;
    const du1 = uvs[ub] - uvs[ua], dv1 = uvs[ub + 1] - uvs[ua + 1];
    const du2 = uvs[uc] - uvs[ua], dv2 = uvs[uc + 1] - uvs[ua + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (det === 0 || !Number.isFinite(det)) continue;
    const r = 1 / det;
    const sx = (e1x * dv2 - e2x * dv1) * r, sy = (e1y * dv2 - e2y * dv1) * r, sz = (e1z * dv2 - e2z * dv1) * r;
    const tx = (e2x * du1 - e1x * du2) * r, ty = (e2y * du1 - e1y * du2) * r, tz = (e2z * du1 - e1z * du2) * r;
    tan1[a] += sx; tan1[b] += sx; tan1[c] += sx;
    tan1[a + 1] += sy; tan1[b + 1] += sy; tan1[c + 1] += sy;
    tan1[a + 2] += sz; tan1[b + 2] += sz; tan1[c + 2] += sz;
    tan2[a] += tx; tan2[b] += tx; tan2[c] += tx;
    tan2[a + 1] += ty; tan2[b + 1] += ty; tan2[c + 1] += ty;
    tan2[a + 2] += tz; tan2[b + 2] += tz; tan2[c + 2] += tz;
  }
  const out = new Float32Array(vertexCount * 4);
  for (let i = 0; i < vertexCount; i++) {
    let nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    let nl = Math.hypot(nx, ny, nz);
    if (!(nl > 1e-12)) { nx = 0; ny = 1; nz = 0; nl = 1; }
    nx /= nl; ny /= nl; nz /= nl;
    let tx = tan1[i * 3], ty = tan1[i * 3 + 1], tz = tan1[i * 3 + 2];
    const ndt = nx * tx + ny * ty + nz * tz;
    tx -= nx * ndt; ty -= ny * ndt; tz -= nz * ndt;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-8) {
      let ax = 1, ay = 0, az = 0;
      if (Math.abs(nx) >= 0.9) { ax = 0; ay = 1; az = 0; }
      tx = ny * az - nz * ay; ty = nz * ax - nx * az; tz = nx * ay - ny * ax;
      tl = Math.hypot(tx, ty, tz);
      if (!(tl > 1e-12)) { tx = 0; ty = 0; tz = 1; tl = 1; }
      out[i * 4] = tx / tl; out[i * 4 + 1] = ty / tl; out[i * 4 + 2] = tz / tl; out[i * 4 + 3] = 1;
      continue;
    }
    tx /= tl; ty /= tl; tz /= tl;
    const cx = ny * tz - nz * ty, cy = nz * tx - nx * tz, cz = nx * ty - ny * tx;
    const w = cx * tan2[i * 3] + cy * tan2[i * 3 + 1] + cz * tan2[i * 3 + 2] < 0 ? -1 : 1;
    out[i * 4] = tx; out[i * 4 + 1] = ty; out[i * 4 + 2] = tz; out[i * 4 + 3] = w;
  }
  return out;
}

/** 以頂點法線決定三角形纏繞（使幾何法線 · 頂點法線 > 0）；退化三角形略過 */
function _emitTriangle(indices, P, N, a, b, c) {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const ux = P[b * 3] - ax, uy = P[b * 3 + 1] - ay, uz = P[b * 3 + 2] - az;
  const vx = P[c * 3] - ax, vy = P[c * 3 + 1] - ay, vz = P[c * 3 + 2] - az;
  const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
  if (Math.hypot(gx, gy, gz) <= 1e-16) return;
  const nx = N[a * 3] + N[b * 3] + N[c * 3];
  const ny = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1];
  const nz = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2];
  if (gx * nx + gy * ny + gz * nz < 0) indices.push(a, c, b);
  else indices.push(a, b, c);
}

/** 四邊形 (a,b,c,d) 拆成兩個三角形，各依自身頂點法線決定纏繞；退化三角形略過 */
function _emitQuad(indices, P, N, a, b, c, d) {
  const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
  const bx = P[b * 3] - ax, by = P[b * 3 + 1] - ay, bz = P[b * 3 + 2] - az;
  const cx = P[c * 3] - ax, cy = P[c * 3 + 1] - ay, cz = P[c * 3 + 2] - az;
  const dx = P[d * 3] - ax, dy = P[d * 3 + 1] - ay, dz = P[d * 3 + 2] - az;
  const n1x = by * cz - bz * cy, n1y = bz * cx - bx * cz, n1z = bx * cy - by * cx;
  const n2x = cy * dz - cz * dy, n2y = cz * dx - cx * dz, n2z = cx * dy - cy * dx;
  const nax = N[a * 3], nay = N[a * 3 + 1], naz = N[a * 3 + 2];
  const nbx = N[b * 3], nby = N[b * 3 + 1], nbz = N[b * 3 + 2];
  const ncx = N[c * 3], ncy = N[c * 3 + 1], ncz = N[c * 3 + 2];
  const ndx = N[d * 3], ndy = N[d * 3 + 1], ndz = N[d * 3 + 2];
  if (Math.hypot(n1x, n1y, n1z) > 1e-16) {
    const vx = nax + nbx + ncx, vy = nay + nby + ncy, vz = naz + nbz + ncz;
    if (n1x * vx + n1y * vy + n1z * vz < 0) indices.push(a, c, b); else indices.push(a, b, c);
  }
  if (Math.hypot(n2x, n2y, n2z) > 1e-16) {
    const vx = nax + ncx + ndx, vy = nay + ncy + ndy, vz = naz + ncz + ndz;
    if (n2x * vx + n2y * vy + n2z * vz < 0) indices.push(a, d, c); else indices.push(a, c, d);
  }
}

/** 由 plain arrays 建立完整 Geometry（含切線、曲率、bounds） */
function _finalize(name, P, N, U, I) {
  const positions = new Float32Array(P);
  const normals = new Float32Array(N);
  const uvs = new Float32Array(U);
  const indices = new Uint32Array(I);
  const g = new Geometry({
    positions,
    normals,
    uvs,
    tangents: _computeTangents(positions, normals, uvs, indices),
    curvature: computeCurvature(positions, normals, indices),
    indices,
    name,
  });
  g.computeBounds();
  return g;
}

// ---------- Geometry ----------

class Geometry {
  constructor(params = {}) {
    _requireObject(params, 'Geometry');
    const { positions, normals = null, uvs = null, tangents = null, curvature = null, indices, name = '' } = params;
    if (positions === undefined || positions === null) throw new Error('PrismRT: Geometry requires positions');
    if (indices === undefined || indices === null) throw new Error('PrismRT: Geometry requires indices');
    if (typeof name !== 'string') throw new Error('PrismRT: Geometry name must be a string');
    const pos = _toF32(positions, 'Geometry positions');
    if (pos.length === 0 || pos.length % 3 !== 0) {
      throw new Error(`PrismRT: Geometry positions length ${pos.length} must be a positive multiple of 3`);
    }
    _checkFinite(pos, 'Geometry positions');
    const vertexCount = pos.length / 3;
    const idx = _toU32(indices, 'Geometry indices');
    if (idx.length % 3 !== 0) throw new Error(`PrismRT: Geometry indices length ${idx.length} must be a multiple of 3`);
    for (let i = 0; i < idx.length; i++) {
      if (idx[i] >= vertexCount) throw new Error(`PrismRT: Geometry indices[${i}] = ${idx[i]} out of range [0, ${vertexCount})`);
    }
    let nrm = null;
    if (normals !== null && normals !== undefined) {
      nrm = _toF32(normals, 'Geometry normals');
      if (nrm.length !== pos.length) throw new Error(`PrismRT: Geometry normals length ${nrm.length} must equal positions length ${pos.length}`);
      _checkFinite(nrm, 'Geometry normals');
    }
    let uv;
    if (uvs !== null && uvs !== undefined) {
      uv = _toF32(uvs, 'Geometry uvs');
      if (uv.length !== vertexCount * 2) throw new Error(`PrismRT: Geometry uvs length ${uv.length} must equal 2 * vertexCount (${vertexCount * 2})`);
      _checkFinite(uv, 'Geometry uvs');
    } else {
      uv = new Float32Array(vertexCount * 2);
    }
    let tan = null;
    if (tangents !== null && tangents !== undefined) {
      tan = _toF32(tangents, 'Geometry tangents');
      if (tan.length !== vertexCount * 4) throw new Error(`PrismRT: Geometry tangents length ${tan.length} must equal 4 * vertexCount (${vertexCount * 4})`);
      _checkFinite(tan, 'Geometry tangents');
    }
    let curv;
    if (curvature !== null && curvature !== undefined) {
      curv = _toF32(curvature, 'Geometry curvature');
      if (curv.length !== vertexCount) throw new Error(`PrismRT: Geometry curvature length ${curv.length} must equal vertexCount (${vertexCount})`);
      _checkFinite(curv, 'Geometry curvature');
    } else {
      curv = new Float32Array(vertexCount);
    }
    this.positions = pos;
    this.normals = nrm;
    this.uvs = uv;
    this.tangents = tan;
    this.curvature = curv;
    this.indices = idx;
    this.name = name;
    this.bounds = null;
    this.version = 0;
  }

  get vertexCount() { return this.positions.length / 3; }

  get triangleCount() { return this.indices.length / 3; }

  computeBounds() {
    if (this.bounds) return this.bounds;
    const p = this.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    this.bounds = new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
    return this.bounds;
  }

  /** 以 computeNormals(positions, indices) 重算並回傳 geometry.normals */
  computeNormals() {
    this.normals = computeNormals(this.positions, this.indices);
    return this.normals;
  }

  computeTangents() {
    const vc = this.positions.length / 3;
    if (!this.uvs || this.uvs.length !== vc * 2) throw new Error('PrismRT: Geometry.computeTangents requires uvs with length 2 * vertexCount');
    if (!this.normals || this.normals.length !== vc * 3) this.normals = computeNormals(this.positions, this.indices);
    this.tangents = _computeTangents(this.positions, this.normals, this.uvs, this.indices);
    return this.tangents;
  }

  ensureAttributes() {
    const vc = this.positions.length / 3;
    if (!this.normals || this.normals.length !== vc * 3) this.normals = computeNormals(this.positions, this.indices);
    if (!this.uvs || this.uvs.length !== vc * 2) this.uvs = new Float32Array(vc * 2);
    if (!this.tangents || this.tangents.length !== vc * 4) this.tangents = _computeTangents(this.positions, this.normals, this.uvs, this.indices);
    if (!this.curvature || this.curvature.length !== vc) this.curvature = computeCurvature(this.positions, this.normals, this.indices);
    return this;
  }

  clone() {
    return new Geometry({
      positions: new Float32Array(this.positions),
      normals: this.normals ? new Float32Array(this.normals) : null,
      uvs: new Float32Array(this.uvs),
      tangents: this.tangents ? new Float32Array(this.tangents) : null,
      curvature: new Float32Array(this.curvature),
      indices: new Uint32Array(this.indices),
      name: this.name,
    });
  }
}

// ---------- createBeveledBox ----------

function createBeveledBox(params = {}) {
  _requireObject(params, 'createBeveledBox');
  const { width = 1, height = 1, depth = 1, radius = 0.05, bevelSegments = 3, segments = 1, pivot = 'center' } = params;
  const w = _pos(width, 'createBeveledBox width');
  const h = _pos(height, 'createBeveledBox height');
  const d = _pos(depth, 'createBeveledBox depth');
  const rad = _num(radius, 'createBeveledBox radius');
  const B = _int(bevelSegments, 'createBeveledBox bevelSegments', 1);
  const S = _int(segments, 'createBeveledBox segments', 1);
  if (pivot !== 'center' && pivot !== 'bottom') throw new Error(`PrismRT: createBeveledBox pivot must be "center" or "bottom" (got "${pivot}")`);

  const half = [w / 2, h / 2, d / 2];
  const r = clamp(rad, 0, Math.min(half[0], half[1], half[2]));
  const inner = [half[0] - r, half[1] - r, half[2] - r];
  // 每軸取樣：負倒角區、平面區、正倒角區
  const axisCoords = (ax) => {
    const H = half[ax], IN = inner[ax];
    const vals = [];
    for (let i = 0; i <= B; i++) vals.push(-H + (H - IN) * (i / B));
    for (let i = 1; i <= S; i++) vals.push(-IN + 2 * IN * (i / S));
    for (let i = 1; i <= B; i++) vals.push(IN + (H - IN) * (i / B));
    return vals;
  };
  const coords = [axisCoords(0), axisCoords(1), axisCoords(2)];
  const ns = coords[0].length;
  // u/v 軸對應：±X→(z,y)、±Y→(x,z)、±Z→(x,y)
  const faces = [
    { axis: 0, sign: 1, u: 2, v: 1 },
    { axis: 0, sign: -1, u: 2, v: 1 },
    { axis: 1, sign: 1, u: 0, v: 2 },
    { axis: 1, sign: -1, u: 0, v: 2 },
    { axis: 2, sign: 1, u: 0, v: 1 },
    { axis: 2, sign: -1, u: 0, v: 1 },
  ];
  const P = [], N = [], U = [], I = [];
  const yShift = pivot === 'bottom' ? h / 2 : 0;
  for (const f of faces) {
    const base = P.length / 3;
    const cu = coords[f.u], cv = coords[f.v];
    for (let iu = 0; iu < ns; iu++) {
      for (let iv = 0; iv < ns; iv++) {
        const p = [0, 0, 0];
        p[f.axis] = f.sign * half[f.axis];
        p[f.u] = cu[iu];
        p[f.v] = cv[iv];
        const qx = clamp(p[0], -inner[0], inner[0]);
        const qy = clamp(p[1], -inner[1], inner[1]);
        const qz = clamp(p[2], -inner[2], inner[2]);
        const ox = p[0] - qx, oy = p[1] - qy, oz = p[2] - qz;
        const ol = Math.hypot(ox, oy, oz);
        let nx, ny, nz;
        if (ol < 1e-9) {
          nx = f.axis === 0 ? f.sign : 0;
          ny = f.axis === 1 ? f.sign : 0;
          nz = f.axis === 2 ? f.sign : 0;
        } else {
          nx = ox / ol; ny = oy / ol; nz = oz / ol;
        }
        P.push(qx + nx * r, qy + ny * r + yShift, qz + nz * r);
        N.push(nx, ny, nz);
        U.push((p[f.u] + half[f.u]) / (2 * half[f.u]), (p[f.v] + half[f.v]) / (2 * half[f.v]));
      }
    }
    for (let iu = 0; iu < ns - 1; iu++) {
      for (let iv = 0; iv < ns - 1; iv++) {
        const a = base + iu * ns + iv;
        const b = base + (iu + 1) * ns + iv;
        const c = base + (iu + 1) * ns + iv + 1;
        const e = base + iu * ns + iv + 1;
        _emitQuad(I, P, N, a, b, c, e);
      }
    }
  }
  return _finalize('beveledBox', P, N, U, I);
}

// ---------- createLathe ----------

function createLathe(params = {}) {
  _requireObject(params, 'createLathe');
  const { profile, segments = 48, phiStart = 0, phiLength = Math.PI * 2 } = params;
  if (!Array.isArray(profile) || profile.length < 2) throw new Error('PrismRT: createLathe requires profile [[r, y], ...] with at least 2 points');
  const m = profile.length;
  const pts = [];
  for (let i = 0; i < m; i++) {
    const p = profile[i];
    if (!p || typeof p !== 'object' || p.length < 2) throw new Error(`PrismRT: createLathe profile[${i}] must be [r, y]`);
    const rr = _nonNeg(p[0], `createLathe profile[${i}][0] (r)`);
    const yy = _num(p[1], `createLathe profile[${i}][1] (y)`);
    if (i > 0) {
      const prev = pts[i - 1];
      if (Math.hypot(rr - prev.r, yy - prev.y) < 1e-12) throw new Error(`PrismRT: createLathe profile has a zero-length segment at index ${i}`);
    }
    pts.push({ r: rr, y: yy });
  }
  const seg = _int(segments, 'createLathe segments', 1);
  const start = _num(phiStart, 'createLathe phiStart');
  const length = _num(phiLength, 'createLathe phiLength');
  if (length === 0) throw new Error('PrismRT: createLathe phiLength must be non-zero');

  const cum = new Array(m);
  cum[0] = 0;
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].r - pts[i - 1].r, pts[i].y - pts[i - 1].y);
  const totalLen = cum[m - 1];
  // 2D 徑向截面法線 n2 = normalize(dy, -dr)（profile 前進方向右側）
  const n2 = new Array(m);
  for (let i = 0; i < m; i++) {
    let dr, dy;
    if (i === 0) { dr = pts[1].r - pts[0].r; dy = pts[1].y - pts[0].y; }
    else if (i === m - 1) { dr = pts[m - 1].r - pts[m - 2].r; dy = pts[m - 1].y - pts[m - 2].y; }
    else { dr = pts[i + 1].r - pts[i - 1].r; dy = pts[i + 1].y - pts[i - 1].y; }
    let l = Math.hypot(dr, dy);
    if (l < 1e-12) {
      // 中央差分退化（封閉迴圈端點）：改用相鄰線段的極限
      if (i > 0) { dr = pts[i].r - pts[i - 1].r; dy = pts[i].y - pts[i - 1].y; l = Math.hypot(dr, dy); }
      if (l < 1e-12 && i < m - 1) { dr = pts[i + 1].r - pts[i].r; dy = pts[i + 1].y - pts[i].y; l = Math.hypot(dr, dy); }
    }
    n2[i] = l < 1e-12 ? { x: 0, y: 1 } : { x: dy / l, y: -dr / l };
  }
  const cols = seg + 1;
  const P = [], N = [], U = [], I = [];
  for (let i = 0; i < m; i++) {
    const p = pts[i], nn = n2[i];
    for (let j = 0; j <= seg; j++) {
      const t = j / seg;
      const phi = start + t * length;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      P.push(p.r * sp, p.y, p.r * cp);
      if (p.r <= 1e-12) {
        N.push(0, nn.y >= 0 ? 1 : -1, 0);
      } else {
        N.push(nn.x * sp, nn.y, nn.x * cp);
      }
      U.push(t, cum[i] / totalLen);
    }
  }
  for (let i = 0; i < m - 1; i++) {
    for (let j = 0; j < seg; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  return _finalize('lathe', P, N, U, I);
}

// ---------- createSweep ----------

function _vec3Cross(a, b) {
  return new Vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
}

function _projectPerp(v, axis) {
  const d = v.x * axis.x + v.y * axis.y + v.z * axis.z;
  const x = v.x - axis.x * d, y = v.y - axis.y * d, z = v.z - axis.z * d;
  const l = Math.hypot(x, y, z);
  if (l < 1e-9) return null;
  return new Vec3(x / l, y / l, z / l);
}

function _anyPerp(t) {
  // 與 t 最不平行的座標軸做 cross 取得初始 normal
  const ax = Math.abs(t.x), ay = Math.abs(t.y), az = Math.abs(t.z);
  const axis = ax <= ay && ax <= az ? new Vec3(1, 0, 0) : (ay <= az ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1));
  const n = _vec3Cross(t, axis);
  const l = Math.hypot(n.x, n.y, n.z);
  if (!(l > 1e-9)) throw new Error('PrismRT: createSweep failed to build a perpendicular frame');
  return n.set(n.x / l, n.y / l, n.z / l);
}

function createSweep(params = {}) {
  _requireObject(params, 'createSweep');
  const { path, radius = 0.02, radialSegments = 12, closed = false, capStart = true, capEnd = true } = params;
  const isClosed = _bool(closed, 'createSweep closed');
  const doCapStart = _bool(capStart, 'createSweep capStart');
  const doCapEnd = _bool(capEnd, 'createSweep capEnd');
  const R = _int(radialSegments, 'createSweep radialSegments', 3);
  if (!Array.isArray(path) || path.length < 2) throw new Error('PrismRT: createSweep requires path with at least 2 points');
  const n = path.length;
  if (isClosed && n < 3) throw new Error('PrismRT: createSweep closed path requires at least 3 points');
  const pts = path.map((p, i) => _toPoint3(p, `createSweep path[${i}]`));
  for (let i = 1; i < n; i++) {
    if (pts[i].distanceTo(pts[i - 1]) < 1e-9) throw new Error(`PrismRT: createSweep path contains a duplicate point at index ${i}`);
  }
  if (isClosed && pts[0].distanceTo(pts[n - 1]) < 1e-9) throw new Error('PrismRT: createSweep path first and last points coincide on a closed path');
  let radii;
  if (typeof radius === 'number') {
    const rr = _pos(radius, 'createSweep radius');
    radii = new Array(n).fill(rr);
  } else if (Array.isArray(radius) || (ArrayBuffer.isView(radius) && !(radius instanceof DataView))) {
    if (radius.length !== n) throw new Error(`PrismRT: createSweep radius array length ${radius.length} must equal path length ${n}`);
    radii = new Array(n);
    for (let i = 0; i < n; i++) radii[i] = _pos(radius[i], `createSweep radius[${i}]`);
  } else {
    throw new Error('PrismRT: createSweep radius must be a number or an array of numbers');
  }
  // 路徑切線 T_i（相鄰點差分）
  const tangents = new Array(n);
  for (let i = 0; i < n; i++) {
    let dx, dy, dz;
    if (isClosed) {
      const prev = pts[(i + n - 1) % n], next = pts[(i + 1) % n];
      dx = next.x - prev.x; dy = next.y - prev.y; dz = next.z - prev.z;
    } else if (i === 0) {
      dx = pts[1].x - pts[0].x; dy = pts[1].y - pts[0].y; dz = pts[1].z - pts[0].z;
    } else if (i === n - 1) {
      dx = pts[n - 1].x - pts[n - 2].x; dy = pts[n - 1].y - pts[n - 2].y; dz = pts[n - 1].z - pts[n - 2].z;
    } else {
      dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; dz = pts[i + 1].z - pts[i - 1].z;
    }
    let l = Math.hypot(dx, dy, dz);
    if (l < 1e-9) {
      // 尖角折返（前後點重合）：退回前一段方向，再退回後一段
      const hasPrev = isClosed || i > 0;
      const hasNext = isClosed || i < n - 1;
      if (hasPrev) {
        const p = pts[(i + n - 1) % n];
        dx = pts[i].x - p.x; dy = pts[i].y - p.y; dz = pts[i].z - p.z;
        l = Math.hypot(dx, dy, dz);
      }
      if (l < 1e-9 && hasNext) {
        const q = pts[(i + 1) % n];
        dx = q.x - pts[i].x; dy = q.y - pts[i].y; dz = q.z - pts[i].z;
        l = Math.hypot(dx, dy, dz);
      }
    }
    if (!(l > 1e-12)) throw new Error(`PrismRT: createSweep cannot determine tangent at path index ${i}`);
    tangents[i] = new Vec3(dx / l, dy / l, dz / l);
  }
  // 平行移動框架
  const frames = new Array(n);
  frames[0] = _anyPerp(tangents[0]);
  for (let i = 1; i < n; i++) frames[i] = _projectPerp(frames[i - 1], tangents[i]) || _anyPerp(tangents[i]);
  if (isClosed) {
    // 量測首尾框架扭轉角並沿路徑均勻補償，使封閉管無縫
    const endN = _projectPerp(frames[n - 1], tangents[0]);
    if (endN) {
      const N0 = frames[0];
      const B0 = _vec3Cross(tangents[0], N0);
      const twist = Math.atan2(endN.dot(B0), endN.dot(N0));
      if (Math.abs(twist) > 1e-12) {
        for (let i = 0; i < n; i++) {
          const ang = -twist * (i / n);
          const c = Math.cos(ang), s = Math.sin(ang);
          const Ni = frames[i];
          const Bi = _vec3Cross(tangents[i], Ni);
          frames[i] = new Vec3(c * Ni.x + s * Bi.x, c * Ni.y + s * Bi.y, c * Ni.z + s * Bi.z).normalize();
        }
      }
    }
  }
  const sCum = new Array(n);
  sCum[0] = 0;
  for (let i = 1; i < n; i++) sCum[i] = sCum[i - 1] + pts[i].distanceTo(pts[i - 1]);
  const totalLen = isClosed ? sCum[n - 1] + pts[0].distanceTo(pts[n - 1]) : sCum[n - 1];
  const ringCount = isClosed ? n + 1 : n;
  const cols = R + 1;
  const P = [], N = [], U = [], I = [];
  for (let ri = 0; ri < ringCount; ri++) {
    const fi = ri % n;
    const Pv = pts[fi], T = tangents[fi], Nv = frames[fi];
    const Bv = _vec3Cross(T, Nv);
    const rr = radii[fi];
    const u = isClosed && ri === n ? totalLen : sCum[fi];
    for (let j = 0; j <= R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const c = Math.cos(theta), s = Math.sin(theta);
      const dx = c * Nv.x + s * Bv.x, dy = c * Nv.y + s * Bv.y, dz = c * Nv.z + s * Bv.z;
      P.push(Pv.x + rr * dx, Pv.y + rr * dy, Pv.z + rr * dz);
      N.push(dx, dy, dz);
      U.push(u, j / R);
    }
  }
  for (let ri = 0; ri < ringCount - 1; ri++) {
    for (let j = 0; j < R; j++) {
      const a = ri * cols + j;
      const b = a + 1;
      const c = (ri + 1) * cols + j + 1;
      const d = (ri + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  // 端蓋：中心扇形（法線 ±T、UV 平面），僅非封閉路徑
  const addCap = (idx, sign) => {
    const Pv = pts[idx], T = tangents[idx], Nv = frames[idx];
    const Bv = _vec3Cross(T, Nv);
    const rr = radii[idx];
    const center = P.length / 3;
    P.push(Pv.x, Pv.y, Pv.z);
    N.push(sign * T.x, sign * T.y, sign * T.z);
    U.push(0.5, 0.5);
    const ringStart = P.length / 3;
    for (let j = 0; j < R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const c = Math.cos(theta), s = Math.sin(theta);
      const dx = c * Nv.x + s * Bv.x, dy = c * Nv.y + s * Bv.y, dz = c * Nv.z + s * Bv.z;
      P.push(Pv.x + rr * dx, Pv.y + rr * dy, Pv.z + rr * dz);
      N.push(sign * T.x, sign * T.y, sign * T.z);
      U.push(0.5 + 0.5 * c, 0.5 + 0.5 * s);
    }
    for (let j = 0; j < R; j++) _emitTriangle(I, P, N, center, ringStart + j, ringStart + (j + 1) % R);
  };
  if (!isClosed) {
    if (doCapStart) addCap(0, -1);
    if (doCapEnd) addCap(n - 1, 1);
  }
  return _finalize('sweep', P, N, U, I);
}

// ---------- 2D 多邊形工具與含孔洞三角化（ear clipping + 孔洞橋接） ----------

function _cross2(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function _signedArea2D(pts) {
  let sum = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    sum += p.x * q.y - q.x * p.y;
  }
  return sum * 0.5;
}

/** 驗證 2D 迴圈、清理重複點、確保指定方向（wantCCW=true 為逆時針） */
function _normalizeLoop(points, wantCCW, label) {
  if (!Array.isArray(points)) throw new Error(`PrismRT: ${label} must be an array of [x, y] points`);
  const raw = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let x, y;
    if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
      if (p.length < 2) throw new Error(`PrismRT: ${label}[${i}] must be [x, y]`);
      x = p[0]; y = p[1];
    } else if (p && typeof p === 'object') {
      x = p.x; y = p.y;
    } else {
      throw new Error(`PrismRT: ${label}[${i}] must be [x, y]`);
    }
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`PrismRT: ${label}[${i}] must have finite numeric x, y`);
    }
    raw.push({ x, y });
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const scale = Math.max(maxX - minX, maxY - minY, 1e-12);
  const dupTol = scale * 1e-9;
  const out = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) <= dupTol) continue; // 清理近乎重複的連續點
    out.push(p);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= dupTol) out.pop();
  if (out.length < 3) throw new Error(`PrismRT: ${label} requires at least 3 distinct points`);
  // 非相鄰的重複頂點代表自觸碰（非簡單多邊形），大聲失敗
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y) <= dupTol) {
        throw new Error(`PrismRT: ${label} has a repeated vertex at indices ${i} and ${j} (polygon must be simple)`);
      }
    }
  }
  const area = _signedArea2D(out);
  if (Math.abs(area) <= scale * scale * 1e-12) throw new Error(`PrismRT: ${label} has zero area`);
  if ((area > 0) !== wantCCW) out.reverse();
  return out;
}

/** 移除外輪廓/孔洞中位於前後頂點之間的共線點 */
function _removeCollinear2D(pts, label) {
  let cur = pts;
  let changed = true;
  while (changed && cur.length > 3) {
    changed = false;
    const n = cur.length;
    const keep = new Array(n).fill(true);
    for (let i = 0; i < n; i++) {
      const a = cur[(i + n - 1) % n], b = cur[i], c = cur[(i + 1) % n];
      const abx = b.x - a.x, aby = b.y - a.y, bcx = c.x - b.x, bcy = c.y - b.y;
      const la = Math.hypot(abx, aby), lb = Math.hypot(bcx, bcy);
      if (la === 0 || lb === 0) { keep[i] = false; changed = true; continue; }
      if (Math.abs(abx * bcy - aby * bcx) <= 1e-10 * la * lb && abx * bcx + aby * bcy >= 0) {
        keep[i] = false;
        changed = true;
      }
    }
    if (!changed) break;
    const next = [];
    for (let i = 0; i < n; i++) if (keep[i]) next.push(cur[i]);
    if (next.length < 3) throw new Error(`PrismRT: ${label} collapses to fewer than 3 points after removing collinear points`);
    cur = next;
  }
  return cur;
}

/** 包含邊界的點在三角形內測試（與纏繞方向無關） */
function _pointInTriangleGeneral(ax, ay, bx, by, cx, cy, px, py) {
  const d1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const d2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const d3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function _ringSize(start) {
  let n = 1;
  let p = start.next;
  while (p !== start) { n++; p = p.next; }
  return n;
}

/**
 * 含孔洞多邊形三角化：外輪廓 CCW、孔洞 CW。
 * 流程：清理/去共線 → 每個孔洞取最右頂點向右投射射線找最近外輪廓邊、以可見頂點橋接合併 →
 * ear clipping（只允許嚴格凸耳，且耳三角形內不得有反射/共線頂點）→ 面積守恆驗證。
 * 回傳 { vertices: [{x,y}], triangles: [i0,i1,i2,...] }（全部三角形為 CCW）。
 */
function _triangulatePolygon(outerPts, holePtsList, label) {
  const outer = _removeCollinear2D(_normalizeLoop(outerPts, true, `${label} outer`), `${label} outer`);
  const holes = holePtsList.map((h, i) => _removeCollinear2D(_normalizeLoop(h, false, `${label} hole ${i}`), `${label} hole ${i}`));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const scan = (loop) => {
    for (const p of loop) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
  };
  scan(outer);
  for (const h of holes) scan(h);
  const scale = Math.max(maxX - minX, maxY - minY, 1e-12);
  const areaEps = scale * scale * 1e-13;
  const posTol = scale * 1e-9;
  const samePos = (a, b) => Math.abs(a.x - b.x) <= posTol && Math.abs(a.y - b.y) <= posTol;

  const vertices = [];
  const makeRing = (loop) => {
    let first = null, prev = null;
    for (const p of loop) {
      const node = { x: p.x, y: p.y, id: vertices.length, prev: null, next: null };
      vertices.push({ x: p.x, y: p.y });
      if (!first) first = node;
      if (prev) { prev.next = node; node.prev = prev; }
      prev = node;
    }
    prev.next = first; first.prev = prev;
    return first;
  };
  let ring = makeRing(outer);

  // 對角線是否在頂點 a 的本地內側錐形內（CCW 多邊形）
  const locallyInside = (a, b) => {
    const prevC = _cross2(a.prev.x, a.prev.y, a.x, a.y, a.next.x, a.next.y);
    if (prevC > 0) {
      return _cross2(a.x, a.y, b.x, b.y, a.next.x, a.next.y) <= 0 && _cross2(a.x, a.y, a.prev.x, a.prev.y, b.x, b.y) <= 0;
    }
    return _cross2(a.x, a.y, b.x, b.y, a.prev.x, a.prev.y) > 0 || _cross2(a.x, a.y, a.next.x, a.next.y, b.x, b.y) > 0;
  };

  const findHoleBridge = (hole) => {
    const hx = hole.x, hy = hole.y;
    // 1) 向右射線找最近交點的外輪廓邊
    let bestX = Infinity, cand = null;
    let p = ring;
    do {
      const q = p.next;
      if ((p.y <= hy && q.y > hy) || (q.y <= hy && p.y > hy)) {
        const x = p.x + (hy - p.y) * (q.x - p.x) / (q.y - p.y);
        if (x >= hx - posTol && x < bestX) {
          bestX = x;
          cand = p.x >= q.x ? p : q;
        }
      }
      p = q;
    } while (p !== ring);
    if (!cand) throw new Error(`PrismRT: ${label}: cannot bridge hole at (${hx}, ${hy}); hole must lie inside the outer contour`);
    if (bestX <= hx + posTol) return cand; // 孔洞碰觸外輪廓
    // 2) 三角形 (M, I, cand) 內若有其他頂點，改選與射線夾角最小且本地可見者
    const cx = cand.x, cy = cand.y;
    let best = cand;
    let bestTan = Infinity;
    p = ring;
    do {
      if (p.x >= hx - posTol && p.x <= cx + posTol && Math.abs(p.x - hx) > posTol) {
        if (_pointInTriangleGeneral(hx, hy, bestX, hy, cx, cy, p.x, p.y)) {
          const tan = Math.abs(hy - p.y) / (p.x - hx);
          const better = tan < bestTan - 1e-12 || (Math.abs(tan - bestTan) <= 1e-12 && p.x < best.x);
          if (better && locallyInside(p, hole)) { best = p; bestTan = tan; }
        }
      }
      p = p.next;
    } while (p !== ring);
    return best;
  };

  const splitPolygon = (a, b) => {
    const a2 = { x: a.x, y: a.y, id: vertices.length, prev: null, next: null };
    vertices.push({ x: a.x, y: a.y });
    const b2 = { x: b.x, y: b.y, id: vertices.length, prev: null, next: null };
    vertices.push({ x: b.x, y: b.y });
    const an = a.next, bp = b.prev;
    a.next = b; b.prev = a;
    a2.next = an; an.prev = a2;
    b2.next = a2; a2.prev = b2;
    bp.next = b2; b2.prev = bp;
    return b2;
  };

  if (holes.length > 0) {
    const holeRings = holes.map((h) => {
      const first = makeRing(h);
      let best = first, p = first.next;
      while (p !== first) {
        if (p.x > best.x + posTol || (Math.abs(p.x - best.x) <= posTol && p.y > best.y)) best = p;
        p = p.next;
      }
      return best;
    });
    holeRings.sort((a, b) => (Math.abs(b.x - a.x) <= posTol ? b.y - a.y : b.x - a.x));
    for (const holeRight of holeRings) splitPolygon(findHoleBridge(holeRight), holeRight);
  }

  const triangles = [];
  let remaining = _ringSize(ring);
  const isEar = (a, b, c, relaxed) => {
    const cr = _cross2(a.x, a.y, b.x, b.y, c.x, c.y);
    if (!(cr > areaEps)) return false; // 需嚴格凸
    const x0 = Math.min(a.x, b.x, c.x) - posTol, x1 = Math.max(a.x, b.x, c.x) + posTol;
    const y0 = Math.min(a.y, b.y, c.y) - posTol, y1 = Math.max(a.y, b.y, c.y) + posTol;
    let p = c.next;
    while (p !== a) {
      if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && !samePos(p, a) && !samePos(p, b) && !samePos(p, c)) {
        if (relaxed) {
          const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
          const d2 = (c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x);
          const d3 = (a.x - c.x) * (p.y - c.y) - (a.y - c.y) * (p.x - c.x);
          if (d1 > areaEps && d2 > areaEps && d3 > areaEps && _cross2(p.prev.x, p.prev.y, p.x, p.y, p.next.x, p.next.y) <= 0) return false;
        } else if (_pointInTriangleGeneral(a.x, a.y, b.x, b.y, c.x, c.y, p.x, p.y)) {
          if (_cross2(p.prev.x, p.prev.y, p.x, p.y, p.next.x, p.next.y) <= 0) return false; // 反射或共線頂點阻擋
        }
      }
      p = p.next;
    }
    return true;
  };

  // 救援：移除重複或位於前後節點之間的共線節點；成功時回傳新的存活節點
  const filterRing = (start) => {
    const nodes = [];
    let p = start;
    do { nodes.push(p); p = p.next; } while (p !== start);
    const n = nodes.length;
    if (n <= 3) return null;
    const keep = new Array(n).fill(true);
    let removed = 0;
    const drop = (i) => { if (keep[i]) { keep[i] = false; removed++; } };
    for (let i = 0; i < n; i++) {
      const pr = nodes[(i + n - 1) % n], cur = nodes[i], nx = nodes[(i + 1) % n];
      if (samePos(cur, nx)) { drop(i); continue; }
      const abx = cur.x - pr.x, aby = cur.y - pr.y, bcx = nx.x - cur.x, bcy = nx.y - cur.y;
      const la = Math.hypot(abx, aby), lb = Math.hypot(bcx, bcy);
      if (la > 0 && lb > 0 && Math.abs(abx * bcy - aby * bcx) <= 1e-10 * la * lb && abx * bcx + aby * bcy >= 0) drop(i);
    }
    if (removed === 0 || n - removed < 3) return null;
    let firstKept = null, prevKept = null;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue;
      const node = nodes[i];
      if (!firstKept) firstKept = node;
      if (prevKept) { prevKept.next = node; node.prev = prevKept; }
      prevKept = node;
    }
    prevKept.next = firstKept; firstKept.prev = prevKept;
    return firstKept;
  };

  let ear = ring;
  let clipGuard = 0;
  const maxClip = remaining * remaining * 4 + 1000;
  while (remaining > 3) {
    if (++clipGuard > maxClip) throw new Error(`PrismRT: ${label}: triangulation exceeded ear-clipping limit`);
    let found = false;
    const stop = ear;
    for (let k = 0; k < remaining; k++) {
      const a = ear.prev, b = ear, c = ear.next;
      if (isEar(a, b, c, false)) {
        triangles.push(a.id, b.id, c.id);
        a.next = c; c.prev = a;
        remaining--;
        ear = c.next;
        found = true;
        break;
      }
      ear = ear.next;
      if (ear === stop) break;
    }
    if (found) continue;
    ring = ear;
    // 救援 1：清理重複/共線節點後重試
    const live = filterRing(ear);
    if (live) { ring = live; ear = live; remaining = _ringSize(live); continue; }
    // 救援 2：放寬為僅嚴格內部點阻擋
    let clipped = false;
    let p = ear;
    for (let k = 0; k < remaining; k++) {
      const a = p.prev, b = p, c = p.next;
      if (isEar(a, b, c, true)) {
        triangles.push(a.id, b.id, c.id);
        a.next = c; c.prev = a;
        remaining--;
        ear = c.next;
        clipped = true;
        break;
      }
      p = p.next;
    }
    if (clipped) continue;
    throw new Error(`PrismRT: ${label}: ear clipping failed (polygon may be self-intersecting or holes overlapping)`);
  }
  if (remaining === 3) {
    const a = ear.prev, b = ear, c = ear.next;
    if (_cross2(a.x, a.y, b.x, b.y, c.x, c.y) > areaEps) triangles.push(a.id, b.id, c.id);
  }

  // 面積守恆驗證（同時偵測孔洞在外部/重疊/自交）
  const expected = _signedArea2D(outer) + holes.reduce((s, h) => s + _signedArea2D(h), 0);
  if (!(expected > 0)) throw new Error(`PrismRT: ${label}: invalid polygon area (holes exceed outer contour)`);
  let actual = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const A = vertices[triangles[i]], B = vertices[triangles[i + 1]], C = vertices[triangles[i + 2]];
    const a = _cross2(A.x, A.y, B.x, B.y, C.x, C.y) * 0.5;
    if (!(a > 0)) throw new Error(`PrismRT: ${label}: triangulation produced a non-CCW or zero-area triangle`);
    actual += a;
  }
  const areaTol = Math.max(Math.abs(expected), scale * scale) * 1e-7;
  if (Math.abs(actual - expected) > areaTol) {
    throw new Error(`PrismRT: ${label}: triangulation area mismatch (expected ${expected}, got ${actual}); holes must lie strictly inside the outer contour without overlap`);
  }
  return { vertices, triangles };
}

// ---------- createBeveledExtrude ----------

function _computeLoopMiters(loop, label) {
  const n = loop.length;
  const inward = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = loop[i], q = loop[(i + 1) % n];
    const dx = q.x - p.x, dy = q.y - p.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) throw new Error(`PrismRT: ${label} has a zero-length edge at vertex ${i}`);
    inward[i] = { x: -dy / len, y: dx / len };
  }
  const miters = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = inward[(i + n - 1) % n], next = inward[i];
    let mx = prev.x + next.x, my = prev.y + next.y;
    let ml = Math.hypot(mx, my);
    if (ml < 1e-9) { mx = prev.x; my = prev.y; ml = 1; }
    mx /= ml; my /= ml;
    const d = mx * prev.x + my * prev.y;
    const miterLen = 1 / Math.max(0.4, d);
    miters[i] = { x: mx * miterLen, y: my * miterLen, nx: mx, ny: my };
  }
  return miters;
}

function _loopPerimeter(loop) {
  const n = loop.length;
  const u = new Array(n);
  u[0] = 0;
  for (let i = 1; i < n; i++) u[i] = u[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y);
  return { u, perimeter: u[n - 1] + Math.hypot(loop[0].x - loop[n - 1].x, loop[0].y - loop[n - 1].y) };
}

function _offsetLoop2D(loop, miters, inset) {
  return loop.map((p, i) => ({ x: p.x + miters[i].x * inset, y: p.y + miters[i].y * inset }));
}

function createBeveledExtrude(params = {}) {
  _requireObject(params, 'createBeveledExtrude');
  const { shape, holes = [], depth = 0.02, bevelSize = 0.004, bevelSegments = 2 } = params;
  const D = _pos(depth, 'createBeveledExtrude depth');
  const b = _nonNeg(bevelSize, 'createBeveledExtrude bevelSize');
  const B = _int(bevelSegments, 'createBeveledExtrude bevelSegments', 1);
  if (!(D > 2 * b)) throw new Error(`PrismRT: createBeveledExtrude requires depth (${D}) > 2 * bevelSize (${2 * b})`);
  if (!Array.isArray(holes)) throw new Error('PrismRT: createBeveledExtrude holes must be an array of loops');
  const outerLoop = _normalizeLoop(shape, true, 'createBeveledExtrude shape');
  const holeLoops = holes.map((h, i) => _normalizeLoop(h, false, `createBeveledExtrude holes[${i}]`));
  const loops = [{ pts: outerLoop, miters: _computeLoopMiters(outerLoop, 'createBeveledExtrude shape'), ..._loopPerimeter(outerLoop) }];
  for (let i = 0; i < holeLoops.length; i++) {
    const hl = holeLoops[i];
    loops.push({ pts: hl, miters: _computeLoopMiters(hl, `createBeveledExtrude holes[${i}]`), ..._loopPerimeter(hl) });
  }
  // 倒角剖面環：z 由 0（後蓋邊緣）到 D（前蓋邊緣）
  const rings = [];
  if (b > 0) {
    for (let k = B; k >= 0; k--) {
      const alpha = (k / B) * (Math.PI / 2);
      rings.push({ inset: b * (1 - Math.cos(alpha)), z: b - b * Math.sin(alpha), cos: Math.cos(alpha), sin: -Math.sin(alpha) });
    }
    rings.push({ inset: 0, z: D - b, cos: 1, sin: 0 }); // 牆面前端（同前緣 k=0）
    for (let k = 1; k <= B; k++) {
      const alpha = (k / B) * (Math.PI / 2);
      rings.push({ inset: b * (1 - Math.cos(alpha)), z: D - b + b * Math.sin(alpha), cos: Math.cos(alpha), sin: Math.sin(alpha) });
    }
  } else {
    rings.push({ inset: 0, z: 0, cos: 1, sin: 0 });
    rings.push({ inset: 0, z: D, cos: 1, sin: 0 });
  }
  const P = [], N = [], U = [], I = [];
  for (const lp of loops) {
    const n = lp.pts.length;
    const cols = n + 1;
    const base = P.length / 3;
    for (const R of rings) {
      for (let c = 0; c < cols; c++) {
        const i = c % n;
        const p = lp.pts[i], m = lp.miters[i];
        P.push(p.x + m.x * R.inset, p.y + m.y * R.inset, R.z);
        N.push(-m.nx * R.cos, -m.ny * R.cos, R.sin);
        U.push(c < n ? lp.u[i] : lp.perimeter, R.z);
      }
    }
    for (let r = 0; r < rings.length - 1; r++) {
      for (let c = 0; c < n; c++) {
        const a = base + r * cols + c;
        const bb = a + 1;
        const cc = base + (r + 1) * cols + c + 1;
        const dd = base + (r + 1) * cols + c;
        _emitQuad(I, P, N, a, bb, cc, dd);
      }
    }
  }
  // 蓋面：以內縮 bevelSize 的迴圈（含孔洞）三角化；前蓋 +Z、後蓋 -Z 反向
  const capOuter = _offsetLoop2D(loops[0].pts, loops[0].miters, b);
  const capHoles = [];
  for (let i = 1; i < loops.length; i++) capHoles.push(_offsetLoop2D(loops[i].pts, loops[i].miters, b));
  const tri = _triangulatePolygon(capOuter, capHoles, 'createBeveledExtrude cap');
  const frontBase = P.length / 3;
  for (const v of tri.vertices) { P.push(v.x, v.y, D); N.push(0, 0, 1); U.push(v.x, v.y); }
  for (let i = 0; i < tri.triangles.length; i += 3) I.push(frontBase + tri.triangles[i], frontBase + tri.triangles[i + 1], frontBase + tri.triangles[i + 2]);
  const backBase = P.length / 3;
  for (const v of tri.vertices) { P.push(v.x, v.y, 0); N.push(0, 0, -1); U.push(v.x, v.y); }
  for (let i = 0; i < tri.triangles.length; i += 3) I.push(backBase + tri.triangles[i], backBase + tri.triangles[i + 2], backBase + tri.triangles[i + 1]);
  return _finalize('beveledExtrude', P, N, U, I);
}

// ---------- createHoledWall ----------

function createHoledWall(params = {}) {
  _requireObject(params, 'createHoledWall');
  const { width = 2, height = 2.5, thickness = 0.2, holes = [], bevel = 0.006, bevelSegments = 2 } = params;
  const w = _pos(width, 'createHoledWall width');
  const h = _pos(height, 'createHoledWall height');
  const t = _pos(thickness, 'createHoledWall thickness');
  const bv = _nonNeg(bevel, 'createHoledWall bevel');
  const B = _int(bevelSegments, 'createHoledWall bevelSegments', 1);
  if (!Array.isArray(holes)) throw new Error('PrismRT: createHoledWall holes must be an array');
  const hw = w / 2, hh = h / 2;
  const edgeEps = Math.max(w, h) * 1e-9;
  const holeLoops = [];
  for (let hi = 0; hi < holes.length; hi++) {
    const hole = holes[hi];
    if (!hole || typeof hole !== 'object') throw new Error(`PrismRT: createHoledWall holes[${hi}] must be an object`);
    const cx = hole.x === undefined ? 0 : _num(hole.x, `createHoledWall holes[${hi}].x`);
    const cy = hole.y === undefined ? 0 : _num(hole.y, `createHoledWall holes[${hi}].y`);
    let loop;
    if (hole.shape !== undefined) {
      if (!Array.isArray(hole.shape) || hole.shape.length < 3) throw new Error(`PrismRT: createHoledWall holes[${hi}].shape must be an array with at least 3 points`);
      loop = hole.shape.map((p, k) => {
        let rx, ry;
        if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) { rx = p[0]; ry = p[1]; }
        else if (p && typeof p === 'object') { rx = p.x; ry = p.y; }
        else throw new Error(`PrismRT: createHoledWall holes[${hi}].shape[${k}] must be [x, y]`);
        if (typeof rx !== 'number' || typeof ry !== 'number' || !Number.isFinite(rx) || !Number.isFinite(ry)) {
          throw new Error(`PrismRT: createHoledWall holes[${hi}].shape[${k}] must be finite`);
        }
        return [cx + rx, cy + ry];
      });
    } else if (hole.radius !== undefined) {
      const rad = _pos(hole.radius, `createHoledWall holes[${hi}].radius`);
      loop = [];
      for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        loop.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
      }
    } else if (hole.width !== undefined || hole.height !== undefined) {
      const rw = _pos(hole.width, `createHoledWall holes[${hi}].width`);
      const rh = _pos(hole.height, `createHoledWall holes[${hi}].height`);
      loop = [
        [cx - rw / 2, cy - rh / 2], [cx + rw / 2, cy - rh / 2],
        [cx + rw / 2, cy + rh / 2], [cx - rw / 2, cy + rh / 2],
      ];
    } else {
      throw new Error(`PrismRT: createHoledWall holes[${hi}] must specify radius, width/height, or shape`);
    }
    for (let k = 0; k < loop.length; k++) {
      const px = loop[k][0], py = loop[k][1];
      if (!(px > -hw + edgeEps && px < hw - edgeEps && py > -hh + edgeEps && py < hh - edgeEps)) {
        throw new Error(`PrismRT: createHoledWall holes[${hi}] exceeds wall bounds (point ${k} at (${px}, ${py}); wall ${w}x${h})`);
      }
    }
    holeLoops.push(loop);
  }
  const rect = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const geo = createBeveledExtrude({ shape: rect, holes: holeLoops, depth: t, bevelSize: bv, bevelSegments: B });
  const positions = new Float32Array(geo.positions);
  for (let i = 2; i < positions.length; i += 3) positions[i] -= t / 2;
  const out = new Geometry({ positions, normals: geo.normals, uvs: geo.uvs, tangents: geo.tangents, curvature: geo.curvature, indices: geo.indices, name: 'holedWall' });
  out.computeBounds();
  return out;
}

// ---------- createCylinder ----------

function createCylinder(params = {}) {
  _requireObject(params, 'createCylinder');
  const { radiusTop = 1, radiusBottom = 1, height = 2, radialSegments = 32, heightSegments = 1, capTop = true, capBottom = true } = params;
  const rTop = _nonNeg(radiusTop, 'createCylinder radiusTop');
  const rBot = _nonNeg(radiusBottom, 'createCylinder radiusBottom');
  if (rTop === 0 && rBot === 0) throw new Error('PrismRT: createCylinder radiusTop and radiusBottom cannot both be 0');
  const H = _pos(height, 'createCylinder height');
  const R = _int(radialSegments, 'createCylinder radialSegments', 3);
  const HS = _int(heightSegments, 'createCylinder heightSegments', 1);
  const doTop = _bool(capTop, 'createCylinder capTop');
  const doBottom = _bool(capBottom, 'createCylinder capBottom');
  // 側面法線：剖面斜率 n2 = normalize(dy, -dr)
  const dr = rTop - rBot;
  const nl = Math.hypot(H, dr);
  const n2x = H / nl, n2y = -dr / nl;
  const cols = R + 1;
  const P = [], N = [], U = [], I = [];
  for (let i = 0; i <= HS; i++) {
    const t = i / HS;
    const y = -H / 2 + t * H;
    const r = rBot + (rTop - rBot) * t;
    for (let j = 0; j <= R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const sp = Math.sin(theta), cp = Math.cos(theta);
      P.push(r * sp, y, r * cp);
      if (r <= 1e-12) N.push(0, n2y >= 0 ? 1 : -1, 0);
      else N.push(n2x * sp, n2y, n2x * cp);
      U.push(j / R, t);
    }
  }
  for (let i = 0; i < HS; i++) {
    for (let j = 0; j < R; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j + 1;
      const d = (i + 1) * cols + j;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  // 端蓋：平坦法線 + 中心扇形；半徑為 0 時不生成
  const addCap = (r, y, sign) => {
    if (!(r > 0)) return;
    const center = P.length / 3;
    P.push(0, y, 0);
    N.push(0, sign, 0);
    U.push(0.5, 0.5);
    const ringStart = P.length / 3;
    for (let j = 0; j < R; j++) {
      const theta = (j / R) * Math.PI * 2;
      const sp = Math.sin(theta), cp = Math.cos(theta);
      P.push(r * sp, y, r * cp);
      N.push(0, sign, 0);
      U.push(0.5 + 0.5 * sp, 0.5 + 0.5 * cp);
    }
    for (let j = 0; j < R; j++) _emitTriangle(I, P, N, center, ringStart + j, ringStart + (j + 1) % R);
  };
  if (doBottom) addCap(rBot, -H / 2, -1);
  if (doTop) addCap(rTop, H / 2, 1);
  return _finalize('cylinder', P, N, U, I);
}

// ---------- createSphere ----------

function createSphere(params = {}) {
  _requireObject(params, 'createSphere');
  const { radius = 0.5, widthSegments = 32, heightSegments = 16 } = params;
  const rad = _pos(radius, 'createSphere radius');
  const W = _int(widthSegments, 'createSphere widthSegments', 3);
  const H = _int(heightSegments, 'createSphere heightSegments', 2);
  const cols = W + 1;
  const P = [], N = [], U = [], I = [];
  for (let iy = 0; iy <= H; iy++) {
    const v = iy / H; // 0 = 北極（+Y）、1 = 南極（-Y）
    const phi = Math.PI * v;
    // 極點精確落在軸上，使零面積三角形可被安全略過
    const isPole = iy === 0 || iy === H;
    const sp = isPole ? 0 : Math.sin(phi);
    const cp = iy === 0 ? 1 : (iy === H ? -1 : Math.cos(phi));
    for (let ix = 0; ix <= W; ix++) {
      const u = ix / W;
      const theta = Math.PI * 2 * u;
      const nx = sp * Math.sin(theta), ny = cp, nz = sp * Math.cos(theta);
      P.push(rad * nx, rad * ny, rad * nz);
      N.push(nx, ny, nz);
      U.push(u, 1 - v);
    }
  }
  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = (iy + 1) * cols + ix + 1;
      const d = (iy + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, d);
    }
  }
  return _finalize('sphere', P, N, U, I);
}

// ---------- createTerrain ----------

function createTerrain(params = {}) {
  _requireObject(params, 'createTerrain');
  const { width = 10, depth = 10, widthSegments = 64, depthSegments = 64, heightFunction } = params;
  const w = _pos(width, 'createTerrain width');
  const d = _pos(depth, 'createTerrain depth');
  const WS = _int(widthSegments, 'createTerrain widthSegments', 1);
  const DS = _int(depthSegments, 'createTerrain depthSegments', 1);
  if (typeof heightFunction !== 'function') throw new Error('PrismRT: createTerrain requires heightFunction(x, z)');
  const cols = WS + 1;
  const P = [], N = [], U = [], I = [];
  for (let iz = 0; iz <= DS; iz++) {
    const z = -d / 2 + (iz / DS) * d;
    for (let ix = 0; ix <= WS; ix++) {
      const x = -w / 2 + (ix / WS) * w;
      const y = heightFunction(x, z);
      if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`PrismRT: createTerrain heightFunction returned a non-finite value at (${x}, ${z})`);
      const n = evaluateHeightFieldNormal(heightFunction, x, z);
      P.push(x, y, z);
      N.push(n.x, n.y, n.z);
      U.push(x / w + 0.5, z / d + 0.5);
    }
  }
  for (let iz = 0; iz < DS; iz++) {
    for (let ix = 0; ix < WS; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const e = (iz + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, e);
    }
  }
  return _finalize('terrain', P, N, U, I);
}

// ---------- createPlane ----------

function createPlane(params = {}) {
  _requireObject(params, 'createPlane');
  const { width = 1, depth = 1, widthSegments = 1, depthSegments = 1 } = params;
  const w = _pos(width, 'createPlane width');
  const d = _pos(depth, 'createPlane depth');
  const WS = _int(widthSegments, 'createPlane widthSegments', 1);
  const DS = _int(depthSegments, 'createPlane depthSegments', 1);
  const cols = WS + 1;
  const P = [], N = [], U = [], I = [];
  for (let iz = 0; iz <= DS; iz++) {
    const z = -d / 2 + (iz / DS) * d;
    for (let ix = 0; ix <= WS; ix++) {
      const x = -w / 2 + (ix / WS) * w;
      P.push(x, 0, z);
      N.push(0, 1, 0);
      U.push(x / w + 0.5, z / d + 0.5);
    }
  }
  for (let iz = 0; iz < DS; iz++) {
    for (let ix = 0; ix < WS; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = (iz + 1) * cols + ix + 1;
      const e = (iz + 1) * cols + ix;
      _emitQuad(I, P, N, a, b, c, e);
    }
  }
  return _finalize('plane', P, N, U, I);
}

// ---------- createTube ----------

function createTube(params = {}) {
  _requireObject(params, 'createTube');
  const { path, radius, radialSegments = 12, closed = false } = params;
  const geo = createSweep({ path, radius, radialSegments, closed, capStart: false, capEnd: false });
  geo.name = 'tube';
  return geo;
}

// ---------- 高度場、合併、變換與散佈工具 ----------

function evaluateHeightFieldNormal(heightFn, x, z, eps = 0.01) {
  if (typeof heightFn !== 'function') throw new Error('PrismRT: evaluateHeightFieldNormal requires a heightFn function');
  _num(x, 'evaluateHeightFieldNormal x');
  _num(z, 'evaluateHeightFieldNormal z');
  _pos(eps, 'evaluateHeightFieldNormal eps');
  const evalH = (px, pz) => {
    const h = heightFn(px, pz);
    if (typeof h !== 'number' || !Number.isFinite(h)) throw new Error(`PrismRT: heightFunction returned a non-finite value at (${px}, ${pz})`);
    return h;
  };
  const hxp = evalH(x + eps, z), hxm = evalH(x - eps, z);
  const hzp = evalH(x, z + eps), hzm = evalH(x, z - eps);
  const nx = -(hxp - hxm), ny = 2 * eps, nz = -(hzp - hzm);
  const l = Math.hypot(nx, ny, nz);
  return new Vec3(nx / l, ny / l, nz / l);
}

function mergeGeometries(geometries) {
  if (!Array.isArray(geometries) || geometries.length === 0) throw new Error('PrismRT: mergeGeometries requires a non-empty array of Geometry');
  let totalV = 0, totalI = 0;
  for (let i = 0; i < geometries.length; i++) {
    const g = geometries[i];
    if (!(g instanceof Geometry)) throw new Error(`PrismRT: mergeGeometries element ${i} is not a Geometry`);
    totalV += g.positions.length / 3;
    totalI += g.indices.length;
  }
  const positions = new Float32Array(totalV * 3);
  const normals = new Float32Array(totalV * 3);
  const uvs = new Float32Array(totalV * 2);
  const tangents = new Float32Array(totalV * 4);
  const curvature = new Float32Array(totalV);
  const indices = new Uint32Array(totalI);
  let vOff = 0, iOff = 0;
  for (let gi = 0; gi < geometries.length; gi++) {
    const g = geometries[gi];
    const vc = g.positions.length / 3;
    // 缺屬性時以預設補齊
    const nrm = g.normals && g.normals.length === vc * 3 ? g.normals : computeNormals(g.positions, g.indices);
    const uv = g.uvs && g.uvs.length === vc * 2 ? g.uvs : new Float32Array(vc * 2);
    const tan = g.tangents && g.tangents.length === vc * 4 ? g.tangents : _computeTangents(g.positions, nrm, uv, g.indices);
    const curv = g.curvature && g.curvature.length === vc ? g.curvature : new Float32Array(vc);
    positions.set(g.positions, vOff * 3);
    normals.set(nrm, vOff * 3);
    uvs.set(uv, vOff * 2);
    tangents.set(tan, vOff * 4);
    curvature.set(curv, vOff);
    for (let k = 0; k < g.indices.length; k++) indices[iOff + k] = g.indices[k] + vOff;
    vOff += vc;
    iOff += g.indices.length;
  }
  const out = new Geometry({ positions, normals, uvs, tangents, curvature, indices, name: 'merged' });
  out.computeBounds();
  return out;
}

function transformGeometry(geometry, matrix) {
  if (!(geometry instanceof Geometry)) throw new Error('PrismRT: transformGeometry requires a Geometry');
  if (!matrix || !matrix.elements || matrix.elements.length !== 16 || typeof matrix.clone !== 'function' || typeof matrix.determinant !== 'function') {
    throw new Error('PrismRT: transformGeometry requires a Mat4');
  }
  const e = matrix.elements;
  const det3 = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
  const normInf = Math.max(
    Math.abs(e[0]) + Math.abs(e[1]) + Math.abs(e[2]),
    Math.abs(e[4]) + Math.abs(e[5]) + Math.abs(e[6]),
    Math.abs(e[8]) + Math.abs(e[9]) + Math.abs(e[10]),
  );
  if (!Number.isFinite(det3) || Math.abs(det3) <= Math.pow(Math.max(normInf, 1e-30), 3) * 1e-12) {
    throw new Error('PrismRT: transformGeometry matrix is singular or degenerate');
  }
  let inv;
  try { inv = matrix.clone().invert(); } catch (err) { throw new Error('PrismRT: transformGeometry matrix is not invertible'); }
  const ie = inv.elements;
  for (let k = 0; k < 16; k++) if (!Number.isFinite(ie[k])) throw new Error('PrismRT: transformGeometry matrix inverse is not finite');
  const vc = geometry.positions.length / 3;
  const srcN = geometry.normals && geometry.normals.length === vc * 3 ? geometry.normals : computeNormals(geometry.positions, geometry.indices);
  const srcUv = geometry.uvs && geometry.uvs.length === vc * 2 ? geometry.uvs : new Float32Array(vc * 2);
  const srcT = geometry.tangents && geometry.tangents.length === vc * 4 ? geometry.tangents : _computeTangents(geometry.positions, srcN, srcUv, geometry.indices);
  const srcC = geometry.curvature && geometry.curvature.length === vc ? geometry.curvature : new Float32Array(vc);
  const positions = new Float32Array(vc * 3);
  const normals = new Float32Array(vc * 3);
  const tangents = new Float32Array(vc * 4);
  const wSign = det3 < 0 ? -1 : 1;
  // 法線矩陣 = (M⁻¹)ᵀ 的線性 3x3（column-major inv 的每列 ie[4*i + j]）
  const n00 = ie[0], n01 = ie[1], n02 = ie[2];
  const n10 = ie[4], n11 = ie[5], n12 = ie[6];
  const n20 = ie[8], n21 = ie[9], n22 = ie[10];
  for (let i = 0; i < vc; i++) {
    const px = geometry.positions[i * 3], py = geometry.positions[i * 3 + 1], pz = geometry.positions[i * 3 + 2];
    const w = e[3] * px + e[7] * py + e[11] * pz + e[15];
    if (!Number.isFinite(w) || w === 0) throw new Error('PrismRT: transformGeometry produced a non-finite point (w = 0)');
    const iw = 1 / w;
    const ox = (e[0] * px + e[4] * py + e[8] * pz + e[12]) * iw;
    const oy = (e[1] * px + e[5] * py + e[9] * pz + e[13]) * iw;
    const oz = (e[2] * px + e[6] * py + e[10] * pz + e[14]) * iw;
    if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) throw new Error('PrismRT: transformGeometry produced a non-finite position');
    positions[i * 3] = ox; positions[i * 3 + 1] = oy; positions[i * 3 + 2] = oz;

    const snx = srcN[i * 3], sny = srcN[i * 3 + 1], snz = srcN[i * 3 + 2];
    let tnx = n00 * snx + n01 * sny + n02 * snz;
    let tny = n10 * snx + n11 * sny + n12 * snz;
    let tnz = n20 * snx + n21 * sny + n22 * snz;
    let tnl = Math.hypot(tnx, tny, tnz);
    if (!(tnl > 1e-12)) { tnx = 0; tny = 1; tnz = 0; tnl = 1; }
    tnx /= tnl; tny /= tnl; tnz /= tnl;
    normals[i * 3] = tnx; normals[i * 3 + 1] = tny; normals[i * 3 + 2] = tnz;

    // 切線：以矩陣線性部變換後對 n' 正交化、正規化；det < 0 反轉手性 w
    const stx = srcT[i * 4], sty = srcT[i * 4 + 1], stz = srcT[i * 4 + 2];
    const sw = srcT[i * 4 + 3] < 0 ? -1 : 1;
    let tx = e[0] * stx + e[4] * sty + e[8] * stz;
    let ty = e[1] * stx + e[5] * sty + e[9] * stz;
    let tz = e[2] * stx + e[6] * sty + e[10] * stz;
    const ndt = tnx * tx + tny * ty + tnz * tz;
    tx -= tnx * ndt; ty -= tny * ndt; tz -= tnz * ndt;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-8) {
      let ax = 1, ay = 0, az = 0;
      if (Math.abs(tnx) >= 0.9) { ax = 0; ay = 1; az = 0; }
      tx = tny * az - tnz * ay; ty = tnz * ax - tnx * az; tz = tnx * ay - tny * ax;
      tl = Math.hypot(tx, ty, tz);
      if (!(tl > 1e-12)) { tx = 0; ty = 0; tz = 1; tl = 1; }
    }
    tangents[i * 4] = tx / tl; tangents[i * 4 + 1] = ty / tl; tangents[i * 4 + 2] = tz / tl;
    tangents[i * 4 + 3] = sw * wSign;
  }
  // 鏡像變換（det < 0）反轉三角形纏繞，與法線方向保持一致
  const indices = new Uint32Array(geometry.indices);
  if (wSign < 0) {
    for (let t = 0; t < indices.length; t += 3) { const tmp = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = tmp; }
  }
  const out = new Geometry({
    positions,
    normals,
    uvs: new Float32Array(srcUv),
    tangents,
    curvature: new Float32Array(srcC),
    indices,
    name: geometry.name,
  });
  out.computeBounds();
  return out;
}

/** 空間雜湊網格（cell = minSpacing）：檢查與已保留點距離是否 < minSpacing */
function _makeSpacingGrid(minSpacing) {
  const cell = minSpacing;
  const cellSq = cell * cell;
  const buckets = new Map();
  const key = (cx, cz) => cx + ',' + cz;
  return {
    tooClose(x, z) {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const b = buckets.get(key(cx + dx, cz + dz));
          if (!b) continue;
          for (let i = 0; i < b.length; i += 2) {
            const ddx = b[i] - x, ddz = b[i + 1] - z;
            if (ddx * ddx + ddz * ddz < cellSq) return true;
          }
        }
      }
      return false;
    },
    add(x, z) {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      const k = key(cx, cz);
      let b = buckets.get(k);
      if (!b) { b = []; buckets.set(k, b); }
      b.push(x, z);
    },
  };
}

function filterByMinSpacing(points, minSpacing, getXZ = (p) => [p.position ? p.position.x : p.x, p.position ? p.position.z : p.z]) {
  if (!Array.isArray(points)) throw new Error('PrismRT: filterByMinSpacing points must be an array');
  const ms = _num(minSpacing, 'filterByMinSpacing minSpacing');
  if (typeof getXZ !== 'function') throw new Error('PrismRT: filterByMinSpacing getXZ must be a function');
  if (ms <= 0) return points.slice();
  const grid = _makeSpacingGrid(ms);
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p || typeof p !== 'object') throw new Error(`PrismRT: filterByMinSpacing points[${i}] must be an object`);
    const xz = getXZ(p);
    if (!xz || typeof xz[0] !== 'number' || typeof xz[1] !== 'number' || !Number.isFinite(xz[0]) || !Number.isFinite(xz[1])) {
      throw new Error(`PrismRT: filterByMinSpacing getXZ must return [x, z] finite numbers for points[${i}]`);
    }
    const x = xz[0], z = xz[1];
    if (grid.tooClose(x, z)) continue;
    grid.add(x, z);
    out.push(p);
  }
  return out;
}

function scatterOnHeightField(heightFn, options = {}) {
  if (typeof heightFn !== 'function') throw new Error('PrismRT: scatterOnHeightField requires a heightFn function');
  _requireObject(options, 'scatterOnHeightField');
  const { bounds, count, seed = 1, minSpacing = 0, minNormalY = 0.7 } = options;
  if (!bounds || typeof bounds !== 'object') throw new Error('PrismRT: scatterOnHeightField requires bounds {minX, maxX, minZ, maxZ}');
  const minX = _num(bounds.minX, 'scatterOnHeightField bounds.minX');
  const maxX = _num(bounds.maxX, 'scatterOnHeightField bounds.maxX');
  const minZ = _num(bounds.minZ, 'scatterOnHeightField bounds.minZ');
  const maxZ = _num(bounds.maxZ, 'scatterOnHeightField bounds.maxZ');
  if (!(minX < maxX) || !(minZ < maxZ)) throw new Error('PrismRT: scatterOnHeightField bounds must satisfy minX < maxX and minZ < maxZ');
  const n = _int(count, 'scatterOnHeightField count', 0);
  if (n === 0) return [];
  _num(seed, 'scatterOnHeightField seed');
  const ms = _nonNeg(minSpacing, 'scatterOnHeightField minSpacing');
  const minNY = _num(minNormalY, 'scatterOnHeightField minNormalY');
  const rng = new PRNG(seed);
  const grid = ms > 0 ? _makeSpacingGrid(ms) : null;
  const out = [];
  const maxAttempts = n * 40;
  let attempts = 0;
  while (out.length < n && attempts < maxAttempts) {
    attempts++;
    const x = rng.range(minX, maxX);
    const z = rng.range(minZ, maxZ);
    const nrm = evaluateHeightFieldNormal(heightFn, x, z);
    if (!(nrm.y >= minNY)) continue;
    if (grid && grid.tooClose(x, z)) continue;
    const y = heightFn(x, z);
    if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`PrismRT: scatterOnHeightField heightFn returned a non-finite value at (${x}, ${z})`);
    if (grid) grid.add(x, z);
    out.push({ position: new Vec3(x, y, z), normal: nrm });
  }
  if (out.length < n) {
    throw new Error(`PrismRT: scatterOnHeightField placed only ${out.length}/${n} points after ${maxAttempts} attempts; relax bounds, lower minNormalY (currently ${minNY}), or reduce minSpacing (currently ${ms})`);
  }
  return out;
}

function snapToHeight(points, heightFn, offset = 0) {
  if (!Array.isArray(points)) throw new Error('PrismRT: snapToHeight points must be an array');
  if (typeof heightFn !== 'function') throw new Error('PrismRT: snapToHeight requires a heightFn function');
  const off = _num(offset, 'snapToHeight offset');
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p || typeof p !== 'object' || !p.position || typeof p.position !== 'object') throw new Error(`PrismRT: snapToHeight points[${i}] must have a position Vec3`);
    const pos = p.position;
    if (typeof pos.x !== 'number' || typeof pos.z !== 'number' || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
      throw new Error(`PrismRT: snapToHeight points[${i}].position must have finite x, z`);
    }
    const y = heightFn(pos.x, pos.z);
    if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error(`PrismRT: snapToHeight heightFn returned a non-finite value at (${pos.x}, ${pos.z})`);
    pos.y = y + off;
  }
  return points;
}

// ---------- 幾何生成器登錄表 ----------

const geometryGenerators = new Map();

function registerGeometryGenerator(name, fn) {
  if (typeof name !== 'string' || name.trim().length === 0) throw new Error('PrismRT: registerGeometryGenerator requires a non-empty string name');
  if (typeof fn !== 'function') throw new Error(`PrismRT: registerGeometryGenerator("${name}") requires a function`);
  geometryGenerators.set(name, fn);
  return fn;
}

function getGeometryGenerator(name) {
  const fn = geometryGenerators.get(name);
  if (!fn) throw new Error(`PrismRT: unknown geometry generator "${name}"`);
  return fn;
}

function createGeometry(name, params = {}) {
  const fn = getGeometryGenerator(name);
  const geo = fn(params);
  if (!(geo instanceof Geometry)) throw new Error(`PrismRT: geometry generator "${name}" must return a Geometry instance`);
  return geo;
}

function listGeometryGenerators() {
  return [...geometryGenerators.keys()];
}

registerGeometryGenerator('beveledBox', createBeveledBox);
registerGeometryGenerator('lathe', createLathe);
registerGeometryGenerator('sweep', createSweep);
registerGeometryGenerator('beveledExtrude', createBeveledExtrude);
registerGeometryGenerator('holedWall', createHoledWall);
registerGeometryGenerator('cylinder', createCylinder);
registerGeometryGenerator('sphere', createSphere);
registerGeometryGenerator('terrain', createTerrain);
registerGeometryGenerator('plane', createPlane);
registerGeometryGenerator('tube', createTube);


// ---------- M22：Catmull-Clark 細分曲面（純 CPU） ----------

/**
 * Catmull-Clark 細分（封閉或流形三角網格）。每個原始三角形 → 3 個四邊形（6 個三角形）。
 * 回傳新 Geometry（已 ensureAttributes 補齊 normals / tangents / curvature）。level ∈ [0,4]。
 */
function subdivideCatmullClark(geometry, options = {}) {
  if (!(geometry instanceof Geometry)) throw new Error('PrismRT: subdivideCatmullClark expects a Geometry');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('PrismRT: subdivideCatmullClark options must be an object');
  }
  const level = options.level ?? 1;
  if (!Number.isInteger(level) || level < 0 || level > 4) {
    throw new Error('PrismRT: subdivideCatmullClark level must be an integer in [0,4]');
  }
  let pos = Float32Array.from(geometry.positions);
  let vCount = pos.length / 3;
  let uv = (geometry.uvs && geometry.uvs.length === vCount * 2) ? Float32Array.from(geometry.uvs) : new Float32Array(vCount * 2);
  let idx = Uint32Array.from(geometry.indices);
  const edgeKey = (a, b) => (a < b ? a * 33554432 + b : b * 33554432 + a);

  for (let lv = 0; lv < level; lv++) {
    vCount = pos.length / 3;
    const triCount = idx.length / 3;
    if (triCount === 0) throw new Error('PrismRT: subdivideCatmullClark requires at least one triangle');

    // 1) 面點 + 邊表
    const facePos = new Float32Array(triCount * 3);
    const faceUv = new Float32Array(triCount * 2);
    const edgeMap = new Map();
    for (let f = 0; f < triCount; f++) {
      const i0 = idx[f * 3], i1 = idx[f * 3 + 1], i2 = idx[f * 3 + 2];
      const fx = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
      const fy = (pos[i0 * 3 + 1] + pos[i1 * 3 + 1] + pos[i2 * 3 + 1]) / 3;
      const fz = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
      facePos[f * 3] = fx; facePos[f * 3 + 1] = fy; facePos[f * 3 + 2] = fz;
      const fu = (uv[i0 * 2] + uv[i1 * 2] + uv[i2 * 2]) / 3;
      const fv = (uv[i0 * 2 + 1] + uv[i1 * 2 + 1] + uv[i2 * 2 + 1]) / 3;
      faceUv[f * 2] = fu; faceUv[f * 2 + 1] = fv;
      const cs = [i0, i1, i2];
      for (let c = 0; c < 3; c++) {
        const a = cs[c], b = cs[(c + 1) % 3];
        const k = edgeKey(a, b);
        let e = edgeMap.get(k);
        if (!e) { e = { a: Math.min(a, b), b: Math.max(a, b), fCount: 0, fx: 0, fy: 0, fz: 0, fu: 0, fv: 0 }; edgeMap.set(k, e); }
        e.fCount++; e.fx += fx; e.fy += fy; e.fz += fz; e.fu += fu; e.fv += fv;
      }
    }

    // 2) 頂點鄰接
    const vFaceX = new Float64Array(vCount), vFaceY = new Float64Array(vCount), vFaceZ = new Float64Array(vCount);
    const vFaceCnt = new Int32Array(vCount);
    const vEdgeX = new Float64Array(vCount), vEdgeY = new Float64Array(vCount), vEdgeZ = new Float64Array(vCount);
    const vEdgeCnt = new Int32Array(vCount);
    const vBoundary = new Array(vCount);
    let eCount = 0;
    for (const e of edgeMap.values()) {
      const a = e.a, b = e.b;
      const mx = (pos[a * 3] + pos[b * 3]) * 0.5;
      const my = (pos[a * 3 + 1] + pos[b * 3 + 1]) * 0.5;
      const mz = (pos[a * 3 + 2] + pos[b * 3 + 2]) * 0.5;
      e.mx = mx; e.my = my; e.mz = mz;
      vEdgeX[a] += mx; vEdgeY[a] += my; vEdgeZ[a] += mz; vEdgeCnt[a]++;
      vEdgeX[b] += mx; vEdgeY[b] += my; vEdgeZ[b] += mz; vEdgeCnt[b]++;
      if (e.fCount === 1) {
        if (!vBoundary[a]) vBoundary[a] = [];
        if (!vBoundary[b]) vBoundary[b] = [];
        vBoundary[a].push(b); vBoundary[b].push(a);
      }
      e.pi = vCount + eCount;
      eCount++;
    }
    for (let f = 0; f < triCount; f++) {
      for (let c = 0; c < 3; c++) {
        const v = idx[f * 3 + c];
        vFaceX[v] += facePos[f * 3]; vFaceY[v] += facePos[f * 3 + 1]; vFaceZ[v] += facePos[f * 3 + 2];
        vFaceCnt[v]++;
      }
    }

    // 3) 新頂點位置：原頂點（內點 / 邊界規則）+ 邊點 + 面點
    const total = vCount + eCount + triCount;
    const npos = new Float32Array(total * 3);
    const nuv = new Float32Array(total * 2);
    for (let v = 0; v < vCount; v++) {
      const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
      const bd = vBoundary[v];
      if (bd && bd.length === 2) {
        const n1 = bd[0], n2 = bd[1];
        npos[v * 3] = 0.75 * px + 0.125 * (pos[n1 * 3] + pos[n2 * 3]);
        npos[v * 3 + 1] = 0.75 * py + 0.125 * (pos[n1 * 3 + 1] + pos[n2 * 3 + 1]);
        npos[v * 3 + 2] = 0.75 * pz + 0.125 * (pos[n1 * 3 + 2] + pos[n2 * 3 + 2]);
      } else if (bd && bd.length !== 2) {
        npos[v * 3] = px; npos[v * 3 + 1] = py; npos[v * 3 + 2] = pz;
      } else {
        const n = Math.max(1, vFaceCnt[v]);
        const fx = vFaceCnt[v] > 0 ? vFaceX[v] / vFaceCnt[v] : px;
        const fy = vFaceCnt[v] > 0 ? vFaceY[v] / vFaceCnt[v] : py;
        const fz = vFaceCnt[v] > 0 ? vFaceZ[v] / vFaceCnt[v] : pz;
        const ex = vEdgeCnt[v] > 0 ? vEdgeX[v] / vEdgeCnt[v] : px;
        const ey = vEdgeCnt[v] > 0 ? vEdgeY[v] / vEdgeCnt[v] : py;
        const ez = vEdgeCnt[v] > 0 ? vEdgeZ[v] / vEdgeCnt[v] : pz;
        npos[v * 3] = (fx + 2 * ex + (n - 3) * px) / n;
        npos[v * 3 + 1] = (fy + 2 * ey + (n - 3) * py) / n;
        npos[v * 3 + 2] = (fz + 2 * ez + (n - 3) * pz) / n;
      }
      nuv[v * 2] = uv[v * 2]; nuv[v * 2 + 1] = uv[v * 2 + 1];
    }
    for (const e of edgeMap.values()) {
      const a = e.a, b = e.b, pi = e.pi;
      if (e.fCount === 1) {
        npos[pi * 3] = e.mx; npos[pi * 3 + 1] = e.my; npos[pi * 3 + 2] = e.mz;
        nuv[pi * 2] = (uv[a * 2] + uv[b * 2]) * 0.5;
        nuv[pi * 2 + 1] = (uv[a * 2 + 1] + uv[b * 2 + 1]) * 0.5;
      } else {
        const invF = 1 / e.fCount;
        npos[pi * 3] = (pos[a * 3] + pos[b * 3] + 2 * e.fx * invF) * 0.25;
        npos[pi * 3 + 1] = (pos[a * 3 + 1] + pos[b * 3 + 1] + 2 * e.fy * invF) * 0.25;
        npos[pi * 3 + 2] = (pos[a * 3 + 2] + pos[b * 3 + 2] + 2 * e.fz * invF) * 0.25;
        nuv[pi * 2] = (uv[a * 2] + uv[b * 2] + 2 * e.fu * invF) * 0.25;
        nuv[pi * 2 + 1] = (uv[a * 2 + 1] + uv[b * 2 + 1] + 2 * e.fv * invF) * 0.25;
      }
    }
    for (let f = 0; f < triCount; f++) {
      const fi = vCount + eCount + f;
      npos[fi * 3] = facePos[f * 3]; npos[fi * 3 + 1] = facePos[f * 3 + 1]; npos[fi * 3 + 2] = facePos[f * 3 + 2];
      nuv[fi * 2] = faceUv[f * 2]; nuv[fi * 2 + 1] = faceUv[f * 2 + 1];
    }

    // 4) 新索引：每面 3 個四邊形（各拆 2 三角）
    const nidx = new Uint32Array(triCount * 18);
    let w = 0;
    for (let f = 0; f < triCount; f++) {
      const v0 = idx[f * 3], v1 = idx[f * 3 + 1], v2 = idx[f * 3 + 2];
      const e01 = edgeMap.get(edgeKey(v0, v1)).pi;
      const e12 = edgeMap.get(edgeKey(v1, v2)).pi;
      const e20 = edgeMap.get(edgeKey(v2, v0)).pi;
      const F = vCount + eCount + f;
      nidx[w++] = v0; nidx[w++] = e01; nidx[w++] = F;
      nidx[w++] = v0; nidx[w++] = F; nidx[w++] = e20;
      nidx[w++] = v1; nidx[w++] = e12; nidx[w++] = F;
      nidx[w++] = v1; nidx[w++] = F; nidx[w++] = e01;
      nidx[w++] = v2; nidx[w++] = e20; nidx[w++] = F;
      nidx[w++] = v2; nidx[w++] = F; nidx[w++] = e12;
    }
    pos = npos; uv = nuv; idx = nidx;
  }

  const out = new Geometry({ positions: pos, uvs: uv, indices: idx, name: geometry.name });
  out.ensureAttributes();
  return out;
}
__exports["Geometry"] = Geometry;
__exports["createBeveledBox"] = createBeveledBox;
__exports["createLathe"] = createLathe;
__exports["createSweep"] = createSweep;
__exports["createBeveledExtrude"] = createBeveledExtrude;
__exports["createHoledWall"] = createHoledWall;
__exports["createCylinder"] = createCylinder;
__exports["createSphere"] = createSphere;
__exports["createTerrain"] = createTerrain;
__exports["createPlane"] = createPlane;
__exports["createTube"] = createTube;
__exports["evaluateHeightFieldNormal"] = evaluateHeightFieldNormal;
__exports["mergeGeometries"] = mergeGeometries;
__exports["transformGeometry"] = transformGeometry;
__exports["filterByMinSpacing"] = filterByMinSpacing;
__exports["scatterOnHeightField"] = scatterOnHeightField;
__exports["snapToHeight"] = snapToHeight;
__exports["registerGeometryGenerator"] = registerGeometryGenerator;
__exports["getGeometryGenerator"] = getGeometryGenerator;
__exports["createGeometry"] = createGeometry;
__exports["listGeometryGenerators"] = listGeometryGenerators;
__exports["subdivideCatmullClark"] = subdivideCatmullClark;

});

// ---- core/texture_atlas.js ----
__def("core/texture_atlas.js", function(__exports, __req) {
// PrismRT 紋理圖集：RGBA8 Shelf Packing（純像素資料，不依賴 DOM / canvas）

const { nextPowerOfTwo } = __req("core/gpu_buffer.js");

/** mip 鏈最大層數（level 0..7；與 common.wgsl 的 ATLAS_MAX_LEVEL、renderer 保持一致） */
const ATLAS_MAX_MIP_LEVELS = 8;

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** 2x2 box filter 降採樣（RGBA8；奇數尺寸沿用邊緣像素；回傳新陣列，不改原資料） */
function downsampleImage(image) {
  const { width, height, data } = image;
  const w = Math.max(1, width >> 1);
  const h = Math.max(1, height >> 1);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(y * 2, height - 1);
    const y1 = Math.min(y * 2 + 1, height - 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(x * 2, width - 1);
      const x1 = Math.min(x * 2 + 1, width - 1);
      const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[o + c] = Math.round((data[i00 + c] + data[i10 + c] + data[i01 + c] + data[i11 + c]) * 0.25);
      }
    }
  }
  return { width: w, height: h, data: out };
}

class TextureAtlas {
  /** @param {{maxSize?: number, padding?: number, name?: string}} [options] */
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('PrismRT: TextureAtlas options must be an object');
    }
    const { maxSize = 4096, padding = 2, name = 'atlas', autoDownsample = true } = options;
    if (!isPowerOfTwo(maxSize) || maxSize < 16) {
      throw new Error(`PrismRT: TextureAtlas maxSize ${maxSize} must be a power of two >= 16`);
    }
    if (!Number.isInteger(padding) || padding < 0) {
      throw new Error(`PrismRT: TextureAtlas padding ${padding} must be a non-negative integer`);
    }
    if (typeof name !== 'string') {
      throw new Error('PrismRT: TextureAtlas name must be a string');
    }
    if (typeof autoDownsample !== 'boolean') {
      throw new Error('PrismRT: TextureAtlas autoDownsample must be a boolean');
    }
    this.name = name;
    this.maxSize = maxSize;
    this.padding = padding;
    this.autoDownsample = autoDownsample;
    this._tiles = new Map(); // key -> { key, width, height, data, order }
    this._rects = null;
    this._pixels = null;
    this._built = false;
  }

  get tileCount() { return this._tiles.size; }
  get isBuilt() { return this._built; }
  /** build() 完成後為 { width, height, data, mipLevels: Uint8ClampedArray[] }；未 build 前為 null */
  get pixels() { return this._pixels; }
  /** build() 完成後的 mip 層數（至少 1） */
  get mipLevelCount() { return this._pixels ? this._pixels.mipLevels.length : 0; }

  has(key) { return this._tiles.has(key); }

  add(key, image) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('PrismRT: TextureAtlas.add() key must be a non-empty string');
    }
    if (this._tiles.has(key)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" duplicate tile key "${key}"`);
    }
    if (image === null || typeof image !== 'object' || Array.isArray(image)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" image must be { width, height, data }`);
    }
    const { width, height, data } = image;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" width/height must be positive integers (got ${width}x${height})`);
    }
    if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" data must be Uint8Array or Uint8ClampedArray`);
    }
    const expected = width * height * 4;
    if (data.length !== expected) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" data length ${data.length} !== width*height*4 (${expected})`);
    }
    const pad = this.padding;
    let w = width, h = height, d = data;
    if (w + pad * 2 > this.maxSize || h + pad * 2 > this.maxSize) {
      if (!this.autoDownsample) {
        throw new Error(`PrismRT: TextureAtlas overflow: tile "${key}" ${width}x${height} with padding ${pad} exceeds maxSize ${this.maxSize}`);
      }
      // M19：單張超限貼圖（例如 8K 掃描貼圖）以 2x2 box filter 逐級降採樣至可放入圖集
      while (w + pad * 2 > this.maxSize || h + pad * 2 > this.maxSize) {
        if (w <= 1 && h <= 1) {
          throw new Error(`PrismRT: TextureAtlas overflow: tile "${key}" cannot fit maxSize ${this.maxSize} with padding ${pad}`);
        }
        const ds = downsampleImage({ width: w, height: h, data: d });
        w = ds.width; h = ds.height; d = ds.data;
      }
    }
    this._tiles.set(key, {
      key, width: w, height: h, data: d, order: this._tiles.size,
      sourceWidth: width, sourceHeight: height,
    });
    // 新增 tile 使既有佈局失效，需重新 build()
    this._rects = null;
    this._pixels = null;
    this._built = false;
    return this;
  }

  build() {
    const pad = this.padding;
    const maxSize = this.maxSize;
    // 高度降序 → 寬度降序 → 加入順序
    const sorted = [...this._tiles.values()].sort(
      (a, b) => (b.height - a.height) || (b.width - a.width) || (a.order - b.order),
    );

    const rects = new Map();
    let x = pad, y = pad, shelfHeight = 0;
    let usedW = 0, usedH = 0;
    for (const tile of sorted) {
      if (x + tile.width + pad > maxSize) {
        x = pad;
        y += shelfHeight + pad;
        shelfHeight = 0;
      }
      if (y + tile.height + pad > maxSize) {
        throw new Error(`PrismRT: TextureAtlas overflow: "${this.name}" cannot fit tile "${tile.key}" (${tile.width}x${tile.height}, padding ${pad}) within ${maxSize}x${maxSize}`);
      }
      rects.set(tile.key, { x, y, w: tile.width, h: tile.height });
      x += tile.width + pad;
      if (tile.height > shelfHeight) shelfHeight = tile.height;
      if (x > usedW) usedW = x;
      if (y + shelfHeight + pad > usedH) usedH = y + shelfHeight + pad;
    }

    // 使用量含四周 padding；空 atlas 為 1x1
    const width = Math.max(1, nextPowerOfTwo(usedW));
    const height = Math.max(1, nextPowerOfTwo(usedH));
    if (width > maxSize || height > maxSize) {
      throw new Error(`PrismRT: TextureAtlas overflow: "${this.name}" requires ${width}x${height}, exceeds maxSize ${maxSize}`);
    }
    const data = new Uint8ClampedArray(width * height * 4);
    for (const tile of sorted) {
      const r = rects.get(tile.key);
      const rowBytes = tile.width * 4;
      for (let row = 0; row < tile.height; row++) {
        const srcStart = row * rowBytes;
        const dstStart = ((r.y + row) * width + r.x) * 4;
        data.set(tile.data.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }

    // M12：box downsample 產生 mip 鏈。每級直接由 level-0 取樣，
    // 且先按 uvRect 內缩 1 texel（padding ≥ 2 保證安全邊），永不跨 tile 滲色。
    const mipLevels = [data]; // level 0 即 data（向後相容）
    let prevW = width, prevH = height;
    for (let level = 1; level < ATLAS_MAX_MIP_LEVELS && (prevW > 1 || prevH > 1); level++) {
      const dstW = Math.max(1, width >> level);
      const dstH = Math.max(1, height >> level);
      const scale = 1 << level;
      const out = new Uint8ClampedArray(dstW * dstH * 4);
      for (const tile of sorted) {
        const r = rects.get(tile.key);
        // level-0 的 tile 核心（內缩 1 texel，至少留 1 texel）
        const cx0 = Math.min(r.x + 1, r.x + r.w - 1);
        const cy0 = Math.min(r.y + 1, r.y + r.h - 1);
        const cx1 = Math.max(cx0 + 1, r.x + r.w - 1);
        const cy1 = Math.max(cy0 + 1, r.y + r.h - 1);
        const dx0 = cx0 >> level;
        const dy0 = cy0 >> level;
        const dx1 = Math.min(Math.max(dx0 + 1, Math.ceil(cx1 / scale)), dstW);
        const dy1 = Math.min(Math.max(dy0 + 1, Math.ceil(cy1 / scale)), dstH);
        for (let dy = dy0; dy < dy1; dy++) {
          const sy0 = Math.max(dy * scale, cy0);
          const sy1 = Math.min((dy + 1) * scale, cy1);
          for (let dx = dx0; dx < dx1; dx++) {
            const sx0 = Math.max(dx * scale, cx0);
            const sx1 = Math.min((dx + 1) * scale, cx1);
            let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
            const count = Math.max(1, (sx1 - sx0) * (sy1 - sy0));
            for (let sy = sy0; sy < sy1; sy++) {
              for (let sx = sx0; sx < sx1; sx++) {
                const src = (sy * width + sx) * 4;
                sum0 += data[src]; sum1 += data[src + 1];
                sum2 += data[src + 2]; sum3 += data[src + 3];
              }
            }
            const dst = (dy * dstW + dx) * 4;
            out[dst] = sum0 / count;
            out[dst + 1] = sum1 / count;
            out[dst + 2] = sum2 / count;
            out[dst + 3] = sum3 / count;
          }
        }
      }
      mipLevels.push(out);
      prevW = dstW; prevH = dstH;
    }

    this._rects = rects;
    this._pixels = { width, height, data, mipLevels };
    this._built = true;
    return this;
  }

  getRect(key) {
    const r = this._requireRect(key);
    return { x: r.x, y: r.y, w: r.w, h: r.h };
  }

  uvRect(key) {
    const r = this._requireRect(key);
    const W = this._pixels.width, H = this._pixels.height;
    return [r.x / W, r.y / H, (r.x + r.w) / W, (r.y + r.h) / H];
  }

  _requireRect(key) {
    if (!this._built) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" is not built; call build() first`);
    }
    const r = this._rects.get(key);
    if (!r) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" has no tile "${key}"`);
    }
    return r;
  }
}
__exports["TextureAtlas"] = TextureAtlas;

});

// ---- core/controls.js ----
__def("core/controls.js", function(__exports, __req) {
// PrismRT 軌道控制：只監聽傳入的 canvas 與 keyTarget，不建立任何 DOM

const { Vec3, clamp, degToRad, PI, TWO_PI } = __req("core/math.js");

const PHI_MIN = 0.001;
const PHI_MAX = PI - 0.001;
const CHANGE_EPS = 1e-9;
const SNAP_EPS = 1e-10;
const TRACKED_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const WHEEL_LISTENER_OPTIONS = Object.freeze({ passive: false });
const ALLOWED_OPTIONS = new Set([
  'target', 'minDistance', 'maxDistance', 'enableDamping', 'dampingFactor',
  'rotateSpeed', 'panSpeed', 'zoomSpeed', 'keySpeed', 'autoNear', 'keyTarget', 'onMacroChange',
]);

const _vRight = new Vec3();
const _vUp = new Vec3();
const _vForward = new Vec3();

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function readOptionNumber(options, key, fallback, check, desc) {
  const v = options[key] === undefined ? fallback : options[key];
  if (!isFiniteNumber(v) || !check(v)) throw new Error(`PrismRT: OrbitControls option "${key}" ${desc}`);
  return v;
}

function readOptionBoolean(options, key, fallback) {
  const v = options[key] === undefined ? fallback : options[key];
  if (typeof v !== 'boolean') throw new Error(`PrismRT: OrbitControls option "${key}" must be a boolean`);
  return v;
}

function toTargetVec3(value) {
  if (value instanceof Vec3) {
    if (isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z)) return value.clone();
    throw new Error('PrismRT: OrbitControls option "target" must contain finite numbers');
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    if (value.length >= 3 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]) && isFiniteNumber(value[2])) {
      return new Vec3(value[0], value[1], value[2]);
    }
    throw new Error('PrismRT: OrbitControls option "target" array must contain 3 finite numbers');
  }
  if (value && typeof value === 'object' && isFiniteNumber(value.x) && isFiniteNumber(value.y) && isFiniteNumber(value.z)) {
    return new Vec3(value.x, value.y, value.z);
  }
  throw new Error('PrismRT: OrbitControls option "target" must be a Vec3, [x,y,z], or {x,y,z}');
}

class OrbitControls {
  constructor(camera, canvas, options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('PrismRT: OrbitControls options must be an object');
    }
    for (const key of Object.keys(options)) {
      if (!ALLOWED_OPTIONS.has(key)) throw new Error(`PrismRT: OrbitControls unknown option "${key}"`);
    }

    const minDistance = readOptionNumber(options, 'minDistance', 0.01, (v) => v > 0, 'must be > 0');
    const maxDistance = readOptionNumber(options, 'maxDistance', 500, (v) => v > 0, 'must be > 0');
    if (maxDistance < minDistance) throw new Error('PrismRT: OrbitControls maxDistance must be >= minDistance');
    const enableDamping = readOptionBoolean(options, 'enableDamping', true);
    const dampingFactor = readOptionNumber(options, 'dampingFactor', 0.08, (v) => v >= 0.01 && v <= 1, 'must be in [0.01, 1]');
    const rotateSpeed = readOptionNumber(options, 'rotateSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const panSpeed = readOptionNumber(options, 'panSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const zoomSpeed = readOptionNumber(options, 'zoomSpeed', 1, (v) => v >= 0, 'must be >= 0');
    const keySpeed = readOptionNumber(options, 'keySpeed', 1, (v) => v >= 0, 'must be >= 0');
    const autoNear = readOptionBoolean(options, 'autoNear', true);
    const target = options.target === undefined ? new Vec3() : toTargetVec3(options.target);

    const onMacroChange = options.onMacroChange ?? null;
    if (onMacroChange !== null && typeof onMacroChange !== 'function') {
      throw new Error('PrismRT: OrbitControls option "onMacroChange" must be a function');
    }

    let keyTarget;
    if (options.keyTarget === undefined) keyTarget = typeof window !== 'undefined' ? window : null;
    else keyTarget = options.keyTarget;
    if (keyTarget !== null) {
      const isObjectLike = (typeof keyTarget === 'object' && keyTarget !== null) || typeof keyTarget === 'function';
      if (!isObjectLike || typeof keyTarget.addEventListener !== 'function' || typeof keyTarget.removeEventListener !== 'function') {
        throw new Error('PrismRT: OrbitControls keyTarget must be null or provide addEventListener/removeEventListener');
      }
    }

    if (!camera || typeof camera !== 'object') throw new Error('PrismRT: OrbitControls requires a camera object');
    const cp = camera.position;
    if (!cp || !isFiniteNumber(cp.x) || !isFiniteNumber(cp.y) || !isFiniteNumber(cp.z)) {
      throw new Error('PrismRT: OrbitControls camera.position must have finite x/y/z');
    }
    const cq = camera.quaternion;
    if (!cq || !isFiniteNumber(cq.x) || !isFiniteNumber(cq.y) || !isFiniteNumber(cq.z) || !isFiniteNumber(cq.w)) {
      throw new Error('PrismRT: OrbitControls camera.quaternion must have finite x/y/z/w');
    }
    if (typeof camera.lookAt !== 'function') throw new Error('PrismRT: OrbitControls camera.lookAt must be a function');
    if (!isFiniteNumber(camera.fov) || camera.fov <= 0 || camera.fov >= 180) {
      throw new Error('PrismRT: OrbitControls camera.fov must be in (0, 180) degrees');
    }
    if (!canvas || typeof canvas !== 'object') throw new Error('PrismRT: OrbitControls requires a canvas object');
    if (typeof canvas.addEventListener !== 'function' || typeof canvas.removeEventListener !== 'function') {
      throw new Error('PrismRT: OrbitControls canvas must provide addEventListener/removeEventListener');
    }

    // 初始球面座標：position = target + r*(sinφ sinθ, cosφ, sinφ cosθ)
    const dx = cp.x - target.x, dy = cp.y - target.y, dz = cp.z - target.z;
    const rawRadius = Math.hypot(dx, dy, dz);
    if (!(rawRadius > 0)) throw new Error('PrismRT: OrbitControls camera.position must differ from target');
    const initialRadius = clamp(rawRadius, minDistance, maxDistance);
    const initialPhi = clamp(Math.acos(clamp(dy / rawRadius, -1, 1)), PHI_MIN, PHI_MAX);
    const initialTheta = Math.atan2(dx, dz);

    this.camera = camera;
    this.canvas = canvas;
    this.keyTarget = keyTarget;
    this.enabled = true;

    this.minDistance = minDistance;
    this.maxDistance = maxDistance;
    this.enableDamping = enableDamping;
    this.dampingFactor = dampingFactor;
    this.rotateSpeed = rotateSpeed;
    this.panSpeed = panSpeed;
    this.zoomSpeed = zoomSpeed;
    this.keySpeed = keySpeed;
    this.autoNear = autoNear;
    this.onMacroChange = onMacroChange;

    this.target = target.clone();
    this._desiredTarget = target.clone();
    this._initialTarget = target.clone();
    this._theta = initialTheta;
    this._phi = initialPhi;
    this._radius = initialRadius;
    this._desiredTheta = initialTheta;
    this._desiredPhi = initialPhi;
    this._desiredRadius = initialRadius;
    this._initialTheta = initialTheta;
    this._initialPhi = initialPhi;
    this._initialRadius = initialRadius;

    this._baseNear = isFiniteNumber(camera.near) && camera.near > 0 ? camera.near : 0.05;
    this._lastNear = NaN;
    this._lastMacro = null;

    this._keys = new Set();
    this._pointers = new Map();
    this._pinch = null;
    this._disposed = false;
    this._touchActionSaved = false;
    this._hadTouchAction = false;
    this._prevTouchAction = undefined;

    for (const name of ['_onPointerDown', '_onPointerMove', '_onPointerUp', '_onWheel', '_onContextMenu', '_onKeyDown', '_onKeyUp', '_onBlur']) {
      this[name] = this[name].bind(this);
    }

    if (canvas.style && typeof canvas.style === 'object') {
      this._hadTouchAction = 'touchAction' in canvas.style;
      this._prevTouchAction = canvas.style.touchAction;
      canvas.style.touchAction = 'none';
      this._touchActionSaved = true;
    }

    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('wheel', this._onWheel, WHEEL_LISTENER_OPTIONS);
    canvas.addEventListener('contextmenu', this._onContextMenu);
    if (keyTarget) {
      keyTarget.addEventListener('keydown', this._onKeyDown);
      keyTarget.addEventListener('keyup', this._onKeyUp);
      keyTarget.addEventListener('blur', this._onBlur);
    }
  }

  _rotateBy(dx, dy) {
    const height = Math.max(this.canvas.clientHeight || 1, 1);
    const step = (TWO_PI * this.rotateSpeed) / height;
    this._desiredTheta -= dx * step;
    this._desiredPhi = clamp(this._desiredPhi - dy * step, PHI_MIN, PHI_MAX);
  }

  _panBy(dx, dy) {
    if (dx === 0 && dy === 0) return;
    const cam = this.camera;
    const height = Math.max(this.canvas.clientHeight || 1, 1);
    const scale = (2 * this._radius * Math.tan(degToRad(cam.fov) / 2)) / height;
    const panX = -dx * this.panSpeed * scale;
    const panY = dy * this.panSpeed * scale;
    _vRight.set(1, 0, 0).transformQuat(cam.quaternion);
    _vUp.set(0, 1, 0).transformQuat(cam.quaternion);
    this._desiredTarget.x += _vRight.x * panX + _vUp.x * panY;
    this._desiredTarget.y += _vRight.y * panX + _vUp.y * panY;
    this._desiredTarget.z += _vRight.z * panX + _vUp.z * panY;
  }

  _getPinchState() {
    const it = this._pointers.values();
    const a = it.next().value;
    const b = it.next().value;
    return { dist: Math.hypot(b.x - a.x, b.y - a.y), midX: (a.x + b.x) * 0.5, midY: (a.y + b.y) * 0.5 };
  }

  _onPointerDown(event) {
    if (!this.enabled) return;
    const button = event.button ?? 0;
    if (button !== 0 && button !== 1 && button !== 2) return;
    const id = event.pointerId ?? 0;
    const mode = button === 0 && !event.shiftKey ? 'rotate' : 'pan';
    try {
      if (typeof this.canvas.setPointerCapture === 'function') this.canvas.setPointerCapture(id);
    } catch (_err) {
      // 合成事件或已釋放的指標無法捕獲，忽略即可
    }
    this._pointers.set(id, { x: event.clientX ?? 0, y: event.clientY ?? 0, mode });
    this._pinch = this._pointers.size >= 2 ? this._getPinchState() : null;
  }

  _onPointerMove(event) {
    if (!this.enabled) return;
    const id = event.pointerId ?? 0;
    const p = this._pointers.get(id);
    if (!p) return;
    const x = event.clientX ?? p.x;
    const y = event.clientY ?? p.y;
    const dx = x - p.x, dy = y - p.y;
    p.x = x;
    p.y = y;
    if (this._pointers.size >= 2) {
      const cur = this._getPinchState();
      const prev = this._pinch;
      this._pinch = cur;
      if (!prev) return;
      if (prev.dist > 1e-6 && cur.dist > 1e-6) {
        this._desiredRadius = clamp(this._desiredRadius * (prev.dist / cur.dist), this.minDistance, this.maxDistance);
      }
      this._panBy(cur.midX - prev.midX, cur.midY - prev.midY);
      return;
    }
    if (p.mode === 'rotate') this._rotateBy(dx, dy);
    else this._panBy(dx, dy);
  }

  _onPointerUp(event) {
    const id = event.pointerId ?? 0;
    if (!this._pointers.delete(id)) return;
    try {
      if (typeof this.canvas.releasePointerCapture === 'function') this.canvas.releasePointerCapture(id);
    } catch (_err) {
      // 指標可能已由瀏覽器自動釋放
    }
    this._pinch = this._pointers.size >= 2 ? this._getPinchState() : null;
  }

  _onWheel(event) {
    if (!this.enabled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    const rawDelta = isFiniteNumber(event.deltaY) ? event.deltaY : 0;
    const delta = rawDelta * (event.deltaMode === 1 ? 16 : 1);
    const factor = Math.pow(0.95, -(delta / 100) * this.zoomSpeed);
    this._desiredRadius = clamp(this._desiredRadius * factor, this.minDistance, this.maxDistance);
  }

  _onContextMenu(event) {
    if (!this.enabled) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
  }

  _isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  _onKeyDown(event) {
    if (!this.enabled) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (this._isEditableTarget(event.target)) return;
    const code = event.code;
    if (code === 'KeyR') {
      if (!event.repeat) this.reset();
      return;
    }
    if (TRACKED_KEYS.has(code)) this._keys.add(code);
  }

  _onKeyUp(event) {
    this._keys.delete(event.code);
  }

  _onBlur() {
    this._keys.clear();
  }

  /** 程式化按鍵輸入；keyTarget 為 null 時仍可使用 */
  handleKey(code, pressed) {
    if (typeof code !== 'string') throw new Error('PrismRT: OrbitControls.handleKey requires a string key code');
    if (!pressed) {
      this._keys.delete(code);
      return;
    }
    if (!this.enabled) return;
    if (code === 'KeyR') {
      this.reset();
      return;
    }
    if (TRACKED_KEYS.has(code)) this._keys.add(code);
  }

  _applyCamera() {
    const cam = this.camera;
    const r = this._radius;
    const sinPhi = Math.sin(this._phi);
    cam.position.x = this.target.x + r * sinPhi * Math.sin(this._theta);
    cam.position.y = this.target.y + r * Math.cos(this._phi);
    cam.position.z = this.target.z + r * sinPhi * Math.cos(this._theta);
    cam.lookAt(this.target);

    if (this.autoNear) {
      const newNear = clamp(r * 0.05, 0.0005, this._baseNear);
      const macro = r < 0.05;
      if (newNear !== this._lastNear || macro !== this._lastMacro) {
        this._lastNear = newNear;
        this._lastMacro = macro;
        cam.near = newNear;
        if (this.onMacroChange) this.onMacroChange({ radius: r, near: newNear, macro });
      }
    }
    if (cam.autoFocus && cam.focusDistance !== undefined) cam.focusDistance = r;
  }

  update(dt = 1 / 60) {
    if (!isFiniteNumber(dt)) throw new Error('PrismRT: OrbitControls.update dt must be a finite number');
    if (!this.enabled) return false;
    dt = clamp(dt, 0, 0.1);

    this._desiredPhi = clamp(this._desiredPhi, PHI_MIN, PHI_MAX);
    this._desiredRadius = clamp(this._desiredRadius, this.minDistance, this.maxDistance);

    if (this._keys.size > 0 && dt > 0) {
      let forward = 0, strafe = 0;
      if (this._keys.has('KeyW') || this._keys.has('ArrowUp')) forward += 1;
      if (this._keys.has('KeyS') || this._keys.has('ArrowDown')) forward -= 1;
      if (this._keys.has('KeyD') || this._keys.has('ArrowRight')) strafe += 1;
      if (this._keys.has('KeyA') || this._keys.has('ArrowLeft')) strafe -= 1;
      if (forward !== 0 || strafe !== 0) {
        const q = this.camera.quaternion;
        _vForward.set(0, 0, -1).transformQuat(q);
        _vForward.y = 0;
        if (_vForward.lengthSq() < 1e-10) {
          // 視線接近垂直時改用 up 的 XZ 投影決定水平前方
          _vForward.set(0, 1, 0).transformQuat(q);
          _vForward.y = 0;
        }
        if (_vForward.lengthSq() > 1e-12) _vForward.normalize();
        else _vForward.set(0, 0, -1);
        _vRight.set(-_vForward.z, 0, _vForward.x);
        const mx = _vForward.x * forward + _vRight.x * strafe;
        const mz = _vForward.z * forward + _vRight.z * strafe;
        const len = Math.hypot(mx, mz);
        if (len > 1e-12) {
          const step = (this.keySpeed * 2.5 * this._radius * dt) / Math.max(1, len);
          this._desiredTarget.x += mx * step;
          this._desiredTarget.z += mz * step;
        }
      }
    }

    const k = this.enableDamping ? 1 - Math.pow(1 - this.dampingFactor, dt * 60) : 1;

    let dTheta = this._desiredTheta - this._theta;
    dTheta -= TWO_PI * Math.floor((dTheta + PI) / TWO_PI);
    const dPhi = this._desiredPhi - this._phi;
    const dRadius = this._desiredRadius - this._radius;
    const dtx = this._desiredTarget.x - this.target.x;
    const dty = this._desiredTarget.y - this.target.y;
    const dtz = this._desiredTarget.z - this.target.z;

    const gapPos = Math.abs(dTheta) * this._radius + Math.abs(dPhi) * this._radius + Math.abs(dRadius) + Math.hypot(dtx, dty, dtz);
    const gapRot = Math.abs(dTheta) + Math.abs(dPhi);

    const converged = gapPos <= SNAP_EPS && gapRot <= SNAP_EPS;
    // 無阻尼或下一步變化將低於回報門檻時直接完成收斂，避免無窮微動與重複 callback
    const finish = k >= 1 || (k > 0 && gapPos * k <= CHANGE_EPS && gapRot * k <= CHANGE_EPS);
    if (converged || finish) {
      this._theta = this._desiredTheta;
      this._phi = this._desiredPhi;
      this._radius = this._desiredRadius;
      this.target.copy(this._desiredTarget);
    } else {
      this._theta += dTheta * k;
      this._phi = clamp(this._phi + dPhi * k, PHI_MIN, PHI_MAX);
      this._radius = clamp(this._radius + dRadius * k, this.minDistance, this.maxDistance);
      this.target.x += dtx * k;
      this.target.y += dty * k;
      this.target.z += dtz * k;
    }

    const cam = this.camera;
    const prevX = cam.position.x, prevY = cam.position.y, prevZ = cam.position.z;
    const prevQx = cam.quaternion.x, prevQy = cam.quaternion.y, prevQz = cam.quaternion.z, prevQw = cam.quaternion.w;

    this._applyCamera();

    const posDelta = Math.hypot(cam.position.x - prevX, cam.position.y - prevY, cam.position.z - prevZ);
    const quatDelta = Math.max(
      Math.abs(cam.quaternion.x - prevQx), Math.abs(cam.quaternion.y - prevQy),
      Math.abs(cam.quaternion.z - prevQz), Math.abs(cam.quaternion.w - prevQw),
    );
    return posDelta > CHANGE_EPS || quatDelta > CHANGE_EPS;
  }

  reset(immediate = false) {
    this._desiredTheta = this._initialTheta;
    this._desiredPhi = clamp(this._initialPhi, PHI_MIN, PHI_MAX);
    this._desiredRadius = clamp(this._initialRadius, this.minDistance, this.maxDistance);
    this._desiredTarget.copy(this._initialTarget);
    if (immediate) {
      this._theta = this._desiredTheta;
      this._phi = this._desiredPhi;
      this._radius = this._desiredRadius;
      this.target.copy(this._desiredTarget);
      this._applyCamera();
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const canvas = this.canvas;
    canvas.removeEventListener('pointerdown', this._onPointerDown);
    canvas.removeEventListener('pointermove', this._onPointerMove);
    canvas.removeEventListener('pointerup', this._onPointerUp);
    canvas.removeEventListener('pointercancel', this._onPointerUp);
    canvas.removeEventListener('wheel', this._onWheel, WHEEL_LISTENER_OPTIONS);
    canvas.removeEventListener('contextmenu', this._onContextMenu);
    if (this.keyTarget) {
      this.keyTarget.removeEventListener('keydown', this._onKeyDown);
      this.keyTarget.removeEventListener('keyup', this._onKeyUp);
      this.keyTarget.removeEventListener('blur', this._onBlur);
    }
    this._pointers.clear();
    this._pinch = null;
    this._keys.clear();
    if (this._touchActionSaved) {
      const style = canvas.style;
      if (style) {
        if (this._hadTouchAction) style.touchAction = this._prevTouchAction;
        else delete style.touchAction;
      }
      this._touchActionSaved = false;
    }
  }
}
__exports["OrbitControls"] = OrbitControls;

});

// ---- core/animation.js ----
__def("core/animation.js", function(__exports, __req) {
// PrismRT 關鍵幀動畫：AnimationClip / AnimationMixer（glTF 相容：translation/rotation/scale/weights，LINEAR/STEP/CUBICSPLINE）

const TRACK_TYPES = new Set(['translation', 'rotation', 'scale', 'weights']);
const INTERPOLATIONS = new Set(['LINEAR', 'STEP', 'CUBICSPLINE']);
const TRANSFORM_COMPONENTS = { translation: 3, rotation: 4, scale: 3 };
const TRANSFORM_PROP = { translation: 'position', rotation: 'quaternion', scale: 'scale' };

function _isNumericArray(x) {
  return Array.isArray(x) || (ArrayBuffer.isView(x) && !(x instanceof DataView));
}

function _normalizeQuat(x, y, z, w, out) {
  const len = Math.hypot(x, y, z, w);
  if (Number.isFinite(len) && len > 1e-12) {
    const inv = 1 / len;
    out[0] = x * inv; out[1] = y * inv; out[2] = z * inv; out[3] = w * inv;
  } else if (Number.isFinite(len)) {
    out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 1;
  } else {
    throw new Error('PrismRT: animation rotation produced a non-finite quaternion');
  }
}

// 最短路徑球面線性插值；輸入先正規化，輸出寫入 out 並正規化
function _slerpQuat(ax, ay, az, aw, bx, by, bz, bw, t, out) {
  let al = Math.hypot(ax, ay, az, aw);
  if (al > 1e-12 && Number.isFinite(al)) { ax /= al; ay /= al; az /= al; aw /= al; } else { ax = 0; ay = 0; az = 0; aw = 1; }
  let bl = Math.hypot(bx, by, bz, bw);
  if (bl > 1e-12 && Number.isFinite(bl)) { bx /= bl; by /= bl; bz /= bl; bw /= bl; } else { bx = 0; by = 0; bz = 0; bw = 1; }
  if (t <= 0) { out[0] = ax; out[1] = ay; out[2] = az; out[3] = aw; return; }
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  if (cos > 0.999999) {
    out[0] = ax + (bx - ax) * t; out[1] = ay + (by - ay) * t; out[2] = az + (bz - az) * t; out[3] = aw + (bw - aw) * t;
  } else {
    const theta = Math.acos(cos > 1 ? 1 : cos);
    const sinTheta = Math.sin(theta);
    const ra = Math.sin((1 - t) * theta) / sinTheta;
    const rb = Math.sin(t * theta) / sinTheta;
    out[0] = ax * ra + bx * rb; out[1] = ay * ra + by * rb; out[2] = az * ra + bz * rb; out[3] = aw * ra + bw * rb;
  }
  _normalizeQuat(out[0], out[1], out[2], out[3], out);
}

// 回傳 k 使 times[k] <= t < times[k + 1]（t 需位於 times[0] 與 times[last] 嚴格之間）
function _findSegment(times, t) {
  let lo = 0, hi = times.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

function _normalizeTrack(track, index) {
  if (!track || typeof track !== 'object' || Array.isArray(track)) {
    throw new Error(`PrismRT: animation track ${index} must be an object`);
  }
  const type = track.type;
  if (!TRACK_TYPES.has(type)) {
    throw new Error(`PrismRT: animation track ${index} has invalid type "${type}" (expected translation, rotation, scale or weights)`);
  }
  const target = track.target;
  const targetOk = (target !== null && typeof target === 'object' && !Array.isArray(target)) ||
    (typeof target === 'function') || (typeof target === 'string' && target.length > 0);
  if (!targetOk) {
    throw new Error(`PrismRT: animation track ${index} target must be an object or non-empty string`);
  }
  const interpolation = track.interpolation === undefined ? 'LINEAR' : track.interpolation;
  if (!INTERPOLATIONS.has(interpolation)) {
    throw new Error(`PrismRT: animation track ${index} has invalid interpolation "${interpolation}" (expected LINEAR, STEP or CUBICSPLINE)`);
  }
  const times = track.times;
  const values = track.values;
  if (!_isNumericArray(times)) throw new Error(`PrismRT: animation track ${index} times must be a Float32Array or number[]`);
  if (times.length === 0) throw new Error(`PrismRT: animation track ${index} times must not be empty`);
  if (!_isNumericArray(values)) throw new Error(`PrismRT: animation track ${index} values must be a Float32Array or number[]`);
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new Error(`PrismRT: animation track ${index} times[${i}] must be a finite number`);
    }
    if (i > 0 && !(t > times[i - 1])) {
      throw new Error(`PrismRT: animation track ${index} times must be strictly ascending (times[${i}] = ${t} <= times[${i - 1}] = ${times[i - 1]})`);
    }
  }
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`PrismRT: animation track ${index} values[${i}] must be a finite number`);
    }
  }
  const keyMul = interpolation === 'CUBICSPLINE' ? 3 : 1;
  const normalized = { type, target, times, values, interpolation };
  if (type === 'weights') {
    const perKey = values.length / times.length;
    if (!Number.isInteger(perKey) || perKey <= 0) {
      throw new Error(`PrismRT: animation weights track ${index} values length ${values.length} must equal times.length (${times.length}) × ${keyMul === 3 ? '3 × ' : ''}weightCount`);
    }
    const weightCount = perKey / keyMul;
    if (!Number.isInteger(weightCount) || weightCount <= 0) {
      throw new Error(`PrismRT: animation weights track ${index} values length ${values.length} must equal times.length (${times.length}) × ${keyMul === 3 ? '3 × ' : ''}weightCount`);
    }
    if (track.weightCount !== undefined) {
      if (!Number.isInteger(track.weightCount) || track.weightCount !== weightCount) {
        throw new Error(`PrismRT: animation weights track ${index} weightCount ${track.weightCount} does not match values length ${values.length} (computed ${weightCount})`);
      }
    }
    normalized.weightCount = weightCount;
  } else {
    const components = TRANSFORM_COMPONENTS[type];
    const expected = times.length * components * keyMul;
    if (values.length !== expected) {
      throw new Error(`PrismRT: animation ${type} track ${index} values length ${values.length} must equal times.length (${times.length}) × ${components}${keyMul === 3 ? ' × 3 (CUBICSPLINE)' : ''} = ${expected}`);
    }
    if (type === 'rotation') {
      const stride = components * keyMul;
      const valueOffset = interpolation === 'CUBICSPLINE' ? components : 0;
      for (let k = 0; k < times.length; k++) {
        const o = k * stride + valueOffset;
        if (Math.hypot(values[o], values[o + 1], values[o + 2], values[o + 3]) < 1e-12) {
          throw new Error(`PrismRT: animation rotation track ${index} key ${k} must be a non-zero quaternion`);
        }
      }
    }
  }
  return normalized;
}

class AnimationClip {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('PrismRT: AnimationClip options must be an object');
    }
    const { name = 'clip', duration = 0, tracks = [] } = options;
    if (typeof name !== 'string') throw new Error('PrismRT: AnimationClip name must be a string');
    if (typeof duration !== 'number' || !Number.isFinite(duration)) {
      throw new Error('PrismRT: AnimationClip duration must be a finite number');
    }
    if (!Array.isArray(tracks)) throw new Error('PrismRT: AnimationClip tracks must be an array');
    const normalizedTracks = tracks.map((track, i) => _normalizeTrack(track, i));
    let maxTime = 0;
    for (let i = 0; i < normalizedTracks.length; i++) {
      const ts = normalizedTracks[i].times;
      const last = ts[ts.length - 1];
      if (last > maxTime) maxTime = last;
    }
    this.name = name;
    this.duration = duration > 0 ? duration : maxTime;
    this.tracks = normalizedTracks;
  }
}

const _SAMPLE = new Float64Array(4);

function _sampleTransform(binding, t) {
  const track = binding.track;
  const target = binding.target;
  const type = binding.type;
  const components = binding.components;
  const interpolation = binding.interpolation;
  const times = track.times;
  const values = track.values;
  const n = times.length;
  const out = _SAMPLE;
  if (interpolation === 'CUBICSPLINE') {
    if (t <= times[0]) {
      for (let c = 0; c < components; c++) out[c] = values[components + c];
    } else if (t >= times[n - 1]) {
      for (let c = 0; c < components; c++) out[c] = values[(n - 1) * components * 3 + components + c];
    } else {
      const k = _findSegment(times, t);
      const stride = components * 3;
      const dt = times[k + 1] - times[k];
      const s = (t - times[k]) / dt;
      const s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const o0 = k * stride, o1 = (k + 1) * stride;
      const vt0 = o0 + components, ot0 = o0 + components * 2, it1 = o1, vt1 = o1 + components;
      for (let c = 0; c < components; c++) {
        out[c] = h00 * values[vt0 + c] + h10 * dt * values[ot0 + c] + h01 * values[vt1 + c] + h11 * dt * values[it1 + c];
      }
    }
  } else if (t <= times[0]) {
    for (let c = 0; c < components; c++) out[c] = values[c];
  } else if (t >= times[n - 1]) {
    const o = (n - 1) * components;
    for (let c = 0; c < components; c++) out[c] = values[o + c];
  } else {
    const k = _findSegment(times, t);
    const o0 = k * components;
    if (interpolation === 'STEP') {
      for (let c = 0; c < components; c++) out[c] = values[o0 + c];
    } else {
      const alpha = (t - times[k]) / (times[k + 1] - times[k]);
      if (type === 'rotation') {
        _slerpQuat(values[o0], values[o0 + 1], values[o0 + 2], values[o0 + 3], values[o0 + 4], values[o0 + 5], values[o0 + 6], values[o0 + 7], alpha, out);
      } else {
        const o1 = o0 + components;
        for (let c = 0; c < components; c++) {
          const a = values[o0 + c], b = values[o1 + c];
          out[c] = a + (b - a) * alpha;
        }
      }
    }
  }
  if (type === 'translation') {
    target.position.set(out[0], out[1], out[2]);
  } else if (type === 'scale') {
    target.scale.set(out[0], out[1], out[2]);
  } else {
    _normalizeQuat(out[0], out[1], out[2], out[3], out);
    target.quaternion.set(out[0], out[1], out[2], out[3]);
  }
}

function _sampleWeights(binding, t) {
  const track = binding.track;
  const target = binding.target;
  const interpolation = binding.interpolation;
  const times = track.times;
  const values = track.values;
  const n = times.length;
  const wc = track.weightCount;
  let mw = target.morphWeights;
  if (mw === undefined || mw === null) {
    mw = new Float32Array(wc);
    target.morphWeights = mw;
  }
  if (typeof mw.length !== 'number' || mw.length < wc) {
    const got = mw && typeof mw.length === 'number' ? mw.length : typeof mw;
    throw new Error(`PrismRT: animation weights track requires target.morphWeights length >= ${wc} (got ${got})`);
  }
  if (interpolation === 'CUBICSPLINE') {
    const stride = wc * 3;
    if (t <= times[0]) {
      for (let c = 0; c < wc; c++) mw[c] = values[wc + c];
    } else if (t >= times[n - 1]) {
      const o = (n - 1) * stride + wc;
      for (let c = 0; c < wc; c++) mw[c] = values[o + c];
    } else {
      const k = _findSegment(times, t);
      const dt = times[k + 1] - times[k];
      const s = (t - times[k]) / dt;
      const s2 = s * s, s3 = s2 * s;
      const h00 = 2 * s3 - 3 * s2 + 1;
      const h10 = s3 - 2 * s2 + s;
      const h01 = -2 * s3 + 3 * s2;
      const h11 = s3 - s2;
      const o0 = k * stride, o1 = (k + 1) * stride;
      const vt0 = o0 + wc, ot0 = o0 + wc * 2, it1 = o1, vt1 = o1 + wc;
      for (let c = 0; c < wc; c++) {
        mw[c] = h00 * values[vt0 + c] + h10 * dt * values[ot0 + c] + h01 * values[vt1 + c] + h11 * dt * values[it1 + c];
      }
    }
    return;
  }
  if (t <= times[0]) {
    for (let c = 0; c < wc; c++) mw[c] = values[c];
  } else if (t >= times[n - 1]) {
    const o = (n - 1) * wc;
    for (let c = 0; c < wc; c++) mw[c] = values[o + c];
  } else {
    const k = _findSegment(times, t);
    const o0 = k * wc;
    if (interpolation === 'STEP') {
      for (let c = 0; c < wc; c++) mw[c] = values[o0 + c];
    } else {
      const alpha = (t - times[k]) / (times[k + 1] - times[k]);
      const o1 = o0 + wc;
      for (let c = 0; c < wc; c++) {
        const a = values[o0 + c], b = values[o1 + c];
        mw[c] = a + (b - a) * alpha;
      }
    }
  }
}

class AnimationMixer {
  constructor(root) {
    if (root === null || root === undefined || (typeof root !== 'object' && typeof root !== 'function')) {
      throw new Error('PrismRT: AnimationMixer requires a root object');
    }
    this.root = root;
    this._actions = new Map();
    this._bindings = new Map();
  }

  clipAction(clip) {
    if (!(clip instanceof AnimationClip)) {
      throw new Error('PrismRT: AnimationMixer.clipAction() expects an AnimationClip');
    }
    const cached = this._actions.get(clip);
    if (cached) return cached;
    const bindings = [];
    for (let i = 0; i < clip.tracks.length; i++) {
      const track = clip.tracks[i];
      let target = track.target;
      if (typeof target === 'string') {
        const name = target;
        if (typeof this.root.getObjectByName !== 'function') {
          throw new Error(`PrismRT: animation target not found "${name}" (root.getObjectByName is not a function)`);
        }
        target = this.root.getObjectByName(name);
        if (!target) throw new Error(`PrismRT: animation target not found "${name}"`);
      }
      if (track.type === 'weights') {
        if (target === null || (typeof target !== 'object' && typeof target !== 'function')) {
          throw new Error(`PrismRT: animation weights track ${i} target must be an object with morphWeights`);
        }
      } else {
        const prop = TRANSFORM_PROP[track.type];
        const holder = target[prop];
        if (!holder || typeof holder.set !== 'function') {
          throw new Error(`PrismRT: animation ${track.type} track ${i} target is missing ${prop}.set()`);
        }
      }
      bindings.push({
        track,
        target,
        type: track.type,
        interpolation: track.interpolation,
        components: track.type === 'weights' ? track.weightCount : TRANSFORM_COMPONENTS[track.type],
      });
    }
    const action = {
      clip,
      time: 0,
      timeScale: 1,
      paused: false,
      loop: true,
      enabled: true,
      weight: 1,
      play() { action.enabled = true; action.time = 0; return action; },
      stop() { action.enabled = false; action.time = 0; return action; },
    };
    this._actions.set(clip, action);
    this._bindings.set(action, bindings);
    return action;
  }

  update(dt) {
    if (typeof dt !== 'number' || !Number.isFinite(dt)) {
      throw new Error('PrismRT: AnimationMixer.update() requires a finite number dt');
    }
    let applied = false;
    for (const action of this._actions.values()) {
      if (!action.enabled || action.paused) continue;
      if (typeof action.time !== 'number' || !Number.isFinite(action.time) ||
        typeof action.timeScale !== 'number' || !Number.isFinite(action.timeScale)) {
        throw new Error('PrismRT: animation action time and timeScale must be finite numbers');
      }
      const duration = action.clip.duration;
      action.time += dt * action.timeScale;
      if (!Number.isFinite(action.time)) {
        throw new Error('PrismRT: animation action time must remain finite');
      }
      let t;
      if (duration > 0) {
        if (action.loop) action.time = ((action.time % duration) + duration) % duration;
        else action.time = action.time < 0 ? 0 : action.time > duration ? duration : action.time;
        t = action.time;
      } else {
        // duration <= 0：固定在 t = 0 取樣，避免對 0 取模
        action.time = 0;
        t = 0;
      }
      const bindings = this._bindings.get(action);
      for (let i = 0; i < bindings.length; i++) {
        const binding = bindings[i];
        if (binding.type === 'weights') _sampleWeights(binding, t);
        else _sampleTransform(binding, t);
        applied = true;
      }
    }
    return applied;
  }

  stopAllAction() {
    for (const action of this._actions.values()) action.stop();
    return this;
  }
}
__exports["AnimationClip"] = AnimationClip;
__exports["AnimationMixer"] = AnimationMixer;

});

// ---- core/skinning.js ----
__def("core/skinning.js", function(__exports, __req) {
// PrismRT CPU 蒙皮（Linear Blend Skinning）與 morph target 套用（對應 AGENTS.md §10 skinning.js）

const { Object3D, Mesh } = __req("core/scene.js");
const { Mat4, Vec3, AABB, computeNormals } = __req("core/math.js");

function _isNumericArray(v) {
  return Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
}

function _checkArrayLike(data, label, { length = null, minLength = null } = {}) {
  if (!_isNumericArray(data)) throw new Error(`PrismRT: ${label} must be a Float32Array or numeric array`);
  if (length !== null && data.length !== length) {
    throw new Error(`PrismRT: ${label} length ${data.length} must equal ${length}`);
  }
  if (minLength !== null && data.length < minLength) {
    throw new Error(`PrismRT: ${label} length ${data.length} must be >= ${minLength}`);
  }
  return data;
}

function _validateNumericArray(data, label, opts = {}) {
  _checkArrayLike(data, label, opts);
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`PrismRT: ${label}[${i}] must be a finite number`);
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
  if (!geometry || typeof geometry !== 'object') throw new Error(`PrismRT: ${label} requires a geometry`);
  const positions = geometry.positions;
  if (!_isNumericArray(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error(`PrismRT: ${label} geometry.positions must be a non-empty numeric array with length a multiple of 3`);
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
  if (!Array.isArray(targets)) throw new Error(`PrismRT: ${label} morphTargets must be an array`);
  const out = [];
  for (let k = 0; k < targets.length; k++) {
    const t = targets[k];
    if (!t || typeof t !== 'object') throw new Error(`PrismRT: ${label} morphTargets[${k}] must be an object`);
    const hasPos = t.positions !== undefined && t.positions !== null;
    const hasNrm = t.normals !== undefined && t.normals !== null;
    if (!hasPos && !hasNrm) throw new Error(`PrismRT: ${label} morphTargets[${k}] must provide positions and/or normals`);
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
      throw new Error('PrismRT: geometry.computeNormals() did not produce normals');
    }
    return;
  }
  if (!geometry.indices || !_isNumericArray(geometry.indices) || geometry.indices.length % 3 !== 0) {
    throw new Error('PrismRT: cannot compute geometry normals without valid geometry.indices');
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

class Bone extends Object3D {
  constructor(name = '') {
    super();
    if (typeof name !== 'string') throw new Error('PrismRT: Bone name must be a string');
    this.name = name;
    this.isBone = true;
  }
}

class SkinnedMesh extends Mesh {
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

    if (!Array.isArray(bones)) throw new Error('PrismRT: SkinnedMesh bones must be an array of Bone');
    if (bones.length === 0) throw new Error('PrismRT: SkinnedMesh requires at least one bone');
    for (let i = 0; i < bones.length; i++) {
      if (!(bones[i] instanceof Object3D)) throw new Error(`PrismRT: SkinnedMesh bones[${i}] must be a Bone (Object3D)`);
    }
    const boneCount = bones.length;
    if (inverseBindMatrices === undefined || inverseBindMatrices === null) {
      throw new Error(`PrismRT: SkinnedMesh requires inverseBindMatrices (length >= ${boneCount * 16})`);
    }
    const ibm = _copyFloat32(inverseBindMatrices, 'SkinnedMesh inverseBindMatrices', { minLength: boneCount * 16 });

    const quadCount = vertexCount * 4;
    _checkArrayLike(skinIndices, 'SkinnedMesh skinIndices', { length: quadCount });
    const indicesOut = skinIndices instanceof Uint16Array ? new Uint16Array(quadCount) : new Uint32Array(quadCount);
    for (let i = 0; i < quadCount; i++) {
      const idx = skinIndices[i];
      if (!Number.isInteger(idx) || idx < 0) throw new Error(`PrismRT: SkinnedMesh skinIndices[${i}] must be a non-negative integer`);
      if (idx >= boneCount) throw new Error(`PrismRT: SkinnedMesh skinIndices[${i}] = ${idx} out of range [0, ${boneCount})`);
      indicesOut[i] = idx;
    }

    _validateNumericArray(skinWeights, 'SkinnedMesh skinWeights', { length: quadCount });
    const weightsOut = new Float32Array(quadCount);
    for (let v = 0; v < vertexCount; v++) {
      const o = v * 4;
      let w0 = skinWeights[o], w1 = skinWeights[o + 1], w2 = skinWeights[o + 2], w3 = skinWeights[o + 3];
      if (w0 < 0 || w1 < 0 || w2 < 0 || w3 < 0) {
        throw new Error(`PrismRT: SkinnedMesh skinWeights[${o}..${o + 3}] must be >= 0`);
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
      throw new Error('PrismRT: SkinnedMesh bindMatrixInverse must be a Mat4');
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
    if (!geo || typeof geo !== 'object') throw new Error('PrismRT: SkinnedMesh.updateSkin requires a geometry');
    const positions = geo.positions;
    const rest = this.restPositions;
    if (!_isNumericArray(positions) || !_isNumericArray(rest) || rest.length !== positions.length || positions.length === 0 || positions.length % 3 !== 0) {
      throw new Error('PrismRT: SkinnedMesh.updateSkin geometry.positions no longer matches restPositions');
    }
    const floatCount = positions.length;
    const vertexCount = floatCount / 3;
    const quadCount = vertexCount * 4;

    const bones = this.bones;
    const boneCount = Array.isArray(bones) ? bones.length : 0;
    if (boneCount === 0) throw new Error('PrismRT: SkinnedMesh.updateSkin requires at least one bone');
    if (!(this.bindMatrixInverse instanceof Mat4)) throw new Error('PrismRT: SkinnedMesh.bindMatrixInverse must be a Mat4');
    const ibm = this.inverseBindMatrices;
    if (!_isNumericArray(ibm) || ibm.length < boneCount * 16) {
      throw new Error(`PrismRT: SkinnedMesh.inverseBindMatrices length must be >= ${boneCount * 16}`);
    }
    const indices = this.skinIndices;
    const weights = this.skinWeights;
    if (!_isNumericArray(indices) || indices.length !== quadCount) {
      throw new Error(`PrismRT: SkinnedMesh.skinIndices length must equal ${quadCount}`);
    }
    if (!_isNumericArray(weights) || weights.length !== quadCount) {
      throw new Error(`PrismRT: SkinnedMesh.skinWeights length must equal ${quadCount}`);
    }

    // 預先計算每個關節的 jointMatrix（column-major）
    const jointMats = new Float32Array(boneCount * 16);
    const m = new Mat4();
    const ibmMat = new Mat4();
    for (let k = 0; k < boneCount; k++) {
      const bone = bones[k];
      if (!(bone instanceof Object3D) || !(bone.matrixWorld instanceof Mat4)) {
        throw new Error(`PrismRT: SkinnedMesh bones[${k}] must be a Bone (Object3D)`);
      }
      m.copy(this.bindMatrixInverse).multiply(bone.matrixWorld).multiply(ibmMat.fromArray(ibm, k * 16));
      jointMats.set(m.elements, k * 16);
    }

    // morph：僅收集權重非 0 的 delta
    const morphTargets = this.morphTargets;
    if (!Array.isArray(morphTargets)) throw new Error('PrismRT: SkinnedMesh.morphTargets must be an array');
    const morphWeights = this.morphWeights;
    if (morphWeights !== null && morphWeights !== undefined && !_isNumericArray(morphWeights)) {
      throw new Error('PrismRT: SkinnedMesh.morphWeights must be a Float32Array or numeric array');
    }
    const hasNormals = this.restNormals !== null && this.restNormals !== undefined;
    const restN = hasNormals ? this.restNormals : null;
    if (hasNormals && (!_isNumericArray(restN) || restN.length !== floatCount)) {
      throw new Error('PrismRT: SkinnedMesh.restNormals length does not match restPositions');
    }
    const posDeltas = [];
    const nrmDeltas = [];
    for (let k = 0; k < morphTargets.length; k++) {
      const target = morphTargets[k];
      if (!target || typeof target !== 'object') throw new Error(`PrismRT: SkinnedMesh.morphTargets[${k}] must be an object`);
      let w = 0;
      if (morphWeights !== null && morphWeights !== undefined && k < morphWeights.length) {
        w = morphWeights[k];
        if (typeof w !== 'number' || !Number.isFinite(w)) throw new Error(`PrismRT: SkinnedMesh.morphWeights[${k}] must be a finite number`);
      }
      if (w === 0) continue;
      if (target.positions !== undefined && target.positions !== null) {
        if (!_isNumericArray(target.positions) || target.positions.length !== floatCount) {
          throw new Error(`PrismRT: SkinnedMesh.morphTargets[${k}].positions length must equal ${floatCount}`);
        }
        posDeltas.push({ data: target.positions, weight: w });
      }
      if (hasNormals && target.normals !== undefined && target.normals !== null) {
        if (!_isNumericArray(target.normals) || target.normals.length !== floatCount) {
          throw new Error(`PrismRT: SkinnedMesh.morphTargets[${k}].normals length must equal ${floatCount}`);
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
          throw new Error(`PrismRT: SkinnedMesh skinIndices[${o + j}] = ${jIdx} out of range [0, ${boneCount})`);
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
function applyMorphTargets(mesh) {
  if (!mesh || typeof mesh !== 'object' || !mesh.geometry) {
    throw new Error('PrismRT: applyMorphTargets requires a mesh with geometry');
  }
  const geometry = mesh.geometry;
  const positions = geometry.positions;
  if (!_isNumericArray(positions) || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error('PrismRT: applyMorphTargets geometry.positions must be a non-empty numeric array with length a multiple of 3');
  }
  const floatCount = positions.length;
  const vertexCount = floatCount / 3;
  const targets = mesh.morphTargets;
  if (!Array.isArray(targets)) throw new Error('PrismRT: applyMorphTargets requires mesh.morphTargets to be an array');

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
    throw new Error('PrismRT: applyMorphTargets mesh.restPositions length does not match geometry.positions');
  }
  if (restN !== null && (!(restN instanceof Float32Array) || restN.length !== floatCount)) {
    throw new Error('PrismRT: applyMorphTargets mesh.restNormals length does not match geometry.positions');
  }

  const weightsSrc = mesh.morphWeights;
  if (weightsSrc !== undefined && weightsSrc !== null && !_isNumericArray(weightsSrc)) {
    throw new Error('PrismRT: applyMorphTargets mesh.morphWeights must be a Float32Array or numeric array');
  }
  const weightCount = weightsSrc ? weightsSrc.length : 0;
  const posDeltas = [];
  const nrmDeltas = [];
  for (let k = 0; k < targets.length; k++) {
    const t = targets[k];
    if (!t || typeof t !== 'object') throw new Error(`PrismRT: applyMorphTargets mesh.morphTargets[${k}] must be an object`);
    const hasPos = t.positions !== undefined && t.positions !== null;
    const hasNrm = t.normals !== undefined && t.normals !== null;
    if (!hasPos && !hasNrm) throw new Error(`PrismRT: applyMorphTargets mesh.morphTargets[${k}] must contain positions and/or normals`);
    let w = 0;
    if (k < weightCount) {
      w = weightsSrc[k];
      if (typeof w !== 'number' || !Number.isFinite(w)) throw new Error(`PrismRT: applyMorphTargets mesh.morphWeights[${k}] must be a finite number`);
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
__exports["Bone"] = Bone;
__exports["SkinnedMesh"] = SkinnedMesh;
__exports["applyMorphTargets"] = applyMorphTargets;

});

// ---- core/raycaster.js ----
__def("core/raycaster.js", function(__exports, __req) {
// PrismRT CPU 射線拾取：Raycaster（Mesh / InstancedMesh / SkinnedMesh / Group 遞迴，BVH 快取）

const { Vec3, Ray, Mat4 } = __req("core/math.js");
const { BVH } = __req("core/bvh.js");
const { Object3D, Mesh, InstancedMesh } = __req("core/scene.js");

// geometry → BVH 快取；version／positions／indices 任一變動即重建
const _bvhCache = new WeakMap();

function _readVec3(value, label) {
  let x, y, z;
  if (value instanceof Vec3) {
    x = value.x; y = value.y; z = value.z;
  } else if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length < 3) throw new Error(`PrismRT: ${label} must have 3 components`);
    x = value[0]; y = value[1]; z = value[2];
  } else if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    x = value.x; y = value.y; z = value.z;
  } else {
    throw new Error(`PrismRT: ${label} must be a Vec3 or [x, y, z]`);
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' ||
      !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`PrismRT: ${label} must have finite numeric x, y, z`);
  }
  return new Vec3(x, y, z);
}

function _validateMeshGeometry(geometry, object) {
  const label = object && object.name ? `"${object.name}"` : object ? object.constructor.name : 'Mesh';
  if (!geometry || typeof geometry !== 'object') {
    throw new Error(`PrismRT: Raycaster ${label} has no geometry`);
  }
  const positions = geometry.positions;
  const indices = geometry.indices;
  if (!positions || typeof positions.length !== 'number' || positions.length === 0 || positions.length % 3 !== 0) {
    throw new Error(`PrismRT: Raycaster ${label} geometry.positions must be a non-empty array with length a multiple of 3`);
  }
  if (!indices || typeof indices.length !== 'number' || indices.length % 3 !== 0) {
    throw new Error(`PrismRT: Raycaster ${label} geometry.indices must be an array with length a multiple of 3`);
  }
}

function _getGeometryBVH(geometry) {
  const version = geometry.version ?? 0;
  const positions = geometry.positions;
  const indices = geometry.indices;
  let entry = _bvhCache.get(geometry);
  if (!entry || entry.version !== version || entry.positionsRef !== positions || entry.indicesRef !== indices ||
      entry.positionsLength !== positions.length || entry.indicesLength !== indices.length) {
    const bvh = new BVH({ maxLeafSize: 4 }).build(positions, indices);
    entry = { bvh, version, positionsRef: positions, indicesRef: indices, positionsLength: positions.length, indicesLength: indices.length };
    _bvhCache.set(geometry, entry);
  }
  return entry.bvh;
}

/** local 空間法線：法線屬性存在時以重心座標內插，否則用幾何面法線（退化時回傳零向量） */
function _localNormal(geometry, i0, i1, i2, w0, w1, w2) {
  const positions = geometry.positions;
  const vertexCount = positions.length / 3;
  const normals = geometry.normals;
  const i03 = i0 * 3, i13 = i1 * 3, i23 = i2 * 3;
  if (normals && typeof normals.length === 'number' && normals.length === vertexCount * 3) {
    const nx = w0 * normals[i03] + w1 * normals[i13] + w2 * normals[i23];
    const ny = w0 * normals[i03 + 1] + w1 * normals[i13 + 1] + w2 * normals[i23 + 1];
    const nz = w0 * normals[i03 + 2] + w1 * normals[i13 + 2] + w2 * normals[i23 + 2];
    if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && Math.hypot(nx, ny, nz) > 1e-12) {
      return [nx, ny, nz];
    }
  }
  const ax = positions[i03], ay = positions[i03 + 1], az = positions[i03 + 2];
  const e1x = positions[i13] - ax, e1y = positions[i13 + 1] - ay, e1z = positions[i13 + 2] - az;
  const e2x = positions[i23] - ax, e2y = positions[i23 + 1] - ay, e2z = positions[i23 + 2] - az;
  return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x];
}

/** 以給定 world 矩陣測試單一幾何（Mesh 與 InstancedMesh 實例共用） */
function _intersectGeometry(object, geometry, bvh, worldMatrix, instanceId, raycaster, out) {
  const ray = raycaster.ray;
  const label = object.name || object.constructor.name;
  const det = worldMatrix.determinant();
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    throw new Error(`PrismRT: Raycaster cannot intersect ${label} with a singular world matrix`);
  }
  const invWorld = worldMatrix.clone().invert();
  const localOrigin = invWorld.transformPoint(ray.origin);
  const localDir = invWorld.transformDirection(ray.direction);
  if (!Number.isFinite(localOrigin.x) || !Number.isFinite(localOrigin.y) || !Number.isFinite(localOrigin.z) ||
      !Number.isFinite(localDir.x) || !Number.isFinite(localDir.y) || !Number.isFinite(localDir.z)) {
    throw new Error(`PrismRT: Raycaster ${label} produced a non-finite local ray`);
  }
  // 方向不重新正規化：local ray 參數 t 與世界距離一致
  const hit = bvh.intersect(new Ray(localOrigin, localDir), raycaster.near, raycaster.far);
  if (!hit) return;
  const distance = hit.t;
  if (!(distance >= raycaster.near && distance <= raycaster.far)) return;

  const indices = geometry.indices;
  const tri = hit.tri; // BVH 回傳重排前的原始三角形索引
  const i0 = indices[tri * 3], i1 = indices[tri * 3 + 1], i2 = indices[tri * 3 + 2];
  const w0 = 1 - hit.u - hit.v, w1 = hit.u, w2 = hit.v;

  // 世界法線 = normalize((W⁻¹)ᵀ · n_local)：column-major A = W⁻¹ 時 (Aᵀ n)_x = col0(A)·n、_y = col1(A)·n、_z = col2(A)·n
  const ln = _localNormal(geometry, i0, i1, i2, w0, w1, w2);
  const e = invWorld.elements;
  let nx = e[0] * ln[0] + e[1] * ln[1] + e[2] * ln[2];
  let ny = e[4] * ln[0] + e[5] * ln[1] + e[6] * ln[2];
  let nz = e[8] * ln[0] + e[9] * ln[1] + e[10] * ln[2];
  let nl = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(nl) || nl < 1e-12) {
    nx = 0; ny = 1; nz = 0; nl = 1;
  }
  nx /= nl; ny /= nl; nz /= nl;
  // 雙面命中：法線一律面向射線
  if (nx * ray.direction.x + ny * ray.direction.y + nz * ray.direction.z > 0) {
    nx = -nx; ny = -ny; nz = -nz;
  }

  let uv = null;
  const uvs = geometry.uvs;
  const vertexCount = geometry.positions.length / 3;
  if (uvs && typeof uvs.length === 'number' && uvs.length === vertexCount * 2) {
    uv = [
      w0 * uvs[i0 * 2] + w1 * uvs[i1 * 2] + w2 * uvs[i2 * 2],
      w0 * uvs[i0 * 2 + 1] + w1 * uvs[i1 * 2 + 1] + w2 * uvs[i2 * 2 + 1],
    ];
  }

  out.push({
    distance,
    point: ray.at(distance),
    normal: new Vec3(nx, ny, nz),
    object,
    faceIndex: tri,
    uv,
    instanceId,
  });
}

function _raycastMesh(mesh, raycaster, out) {
  const geometry = mesh.geometry;
  _validateMeshGeometry(geometry, mesh);
  if (geometry.indices.length === 0) return;
  const bvh = _getGeometryBVH(geometry);
  _intersectGeometry(mesh, geometry, bvh, mesh.matrixWorld, null, raycaster, out);
}

function _raycastInstancedMesh(mesh, raycaster, out) {
  const geometry = mesh.geometry;
  _validateMeshGeometry(geometry, mesh);
  if (geometry.indices.length === 0 || mesh.count === 0) return;
  const bvh = _getGeometryBVH(geometry);
  const instanceMatrix = new Mat4();
  const worldMatrix = new Mat4();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, instanceMatrix);
    worldMatrix.multiplyMatrices(mesh.matrixWorld, instanceMatrix);
    _intersectGeometry(mesh, geometry, bvh, worldMatrix, i, raycaster, out);
  }
}

function _visit(node, recursive, visited, raycaster, out) {
  if (visited.has(node)) return;
  visited.add(node);
  if (node.visible === false) return;
  if (node instanceof InstancedMesh) _raycastInstancedMesh(node, raycaster, out);
  else if (node instanceof Mesh) _raycastMesh(node, raycaster, out);
  if (recursive && Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) _visit(node.children[i], true, visited, raycaster, out);
  }
}

/** 自場景根更新世界矩陣，確保祖先 matrixWorld 最新（無 parent 時等同 object.updateMatrixWorld()） */
function _updateWorld(object) {
  let root = object;
  const seen = new Set();
  while (root.parent instanceof Object3D && !seen.has(root.parent)) {
    seen.add(root.parent);
    root = root.parent;
  }
  root.updateMatrixWorld();
}

function _validateRange(rc) {
  if (typeof rc.near !== 'number' || !Number.isFinite(rc.near) || rc.near < 0) {
    throw new Error(`PrismRT: Raycaster.near must be a finite number >= 0 (got ${rc.near})`);
  }
  if (typeof rc.far !== 'number' || Number.isNaN(rc.far) || rc.far < 0) {
    throw new Error(`PrismRT: Raycaster.far must be a number >= 0 or Infinity (got ${rc.far})`);
  }
}

function _validateRay(ray) {
  const o = ray.origin, d = ray.direction;
  if (!Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.z)) {
    throw new Error('PrismRT: Raycaster.ray.origin must have finite components');
  }
  if (!Number.isFinite(d.x) || !Number.isFinite(d.y) || !Number.isFinite(d.z) || Math.hypot(d.x, d.y, d.z) === 0) {
    throw new Error('PrismRT: Raycaster.ray.direction must be a non-zero finite vector');
  }
}

class Raycaster {
  constructor() {
    this.ray = new Ray(new Vec3(), new Vec3(0, 0, -1));
    this.near = 0;
    this.far = Infinity;
  }

  /** origin / direction 接受 Vec3 或 [x,y,z]；direction 不得為零向量並會被正規化 */
  set(origin, direction) {
    const o = _readVec3(origin, 'Raycaster.set origin');
    const d = _readVec3(direction, 'Raycaster.set direction');
    const len = Math.hypot(d.x, d.y, d.z);
    if (!Number.isFinite(len) || len === 0) throw new Error('PrismRT: Raycaster.set direction must be non-zero');
    this.ray.origin.copy(o);
    this.ray.direction.set(d.x / len, d.y / len, d.z / len);
    return this;
  }

  /** coords 為 NDC { x, y }；以相機 view-projection 反矩陣 unproject 近／遠平面點求方向 */
  setFromCamera(coords, camera) {
    if (!coords || typeof coords !== 'object' || typeof coords.x !== 'number' || typeof coords.y !== 'number' ||
        !Number.isFinite(coords.x) || !Number.isFinite(coords.y)) {
      throw new Error('PrismRT: Raycaster.setFromCamera coords must be { x, y } with finite numbers');
    }
    if (!camera || typeof camera !== 'object' || typeof camera.updateMatrixWorld !== 'function' ||
        typeof camera.getViewMatrix !== 'function' || typeof camera.getProjectionMatrix !== 'function') {
      throw new Error('PrismRT: Raycaster.setFromCamera requires a camera with updateMatrixWorld/getViewMatrix/getProjectionMatrix');
    }
    if (camera.parent instanceof Object3D) _updateWorld(camera);
    else camera.updateMatrixWorld();

    const aspect = camera.aspect;
    if (aspect !== undefined && aspect !== null && (typeof aspect !== 'number' || !Number.isFinite(aspect) || aspect <= 0)) {
      throw new Error('PrismRT: Raycaster.setFromCamera camera.aspect must be a finite number > 0');
    }
    const proj = camera.getProjectionMatrix(aspect ?? null);
    const view = camera.getViewMatrix();
    if (!(proj instanceof Mat4) || !(view instanceof Mat4)) {
      throw new Error('PrismRT: Raycaster.setFromCamera camera projection/view must return Mat4');
    }
    const viewProj = new Mat4().multiplyMatrices(proj, view);
    const inv = viewProj.clone().invert();
    const nearPoint = inv.transformPoint(new Vec3(coords.x, coords.y, 0));
    const farPoint = inv.transformPoint(new Vec3(coords.x, coords.y, 1));
    if (!Number.isFinite(nearPoint.x) || !Number.isFinite(nearPoint.y) || !Number.isFinite(nearPoint.z) ||
        !Number.isFinite(farPoint.x) || !Number.isFinite(farPoint.y) || !Number.isFinite(farPoint.z)) {
      throw new Error('PrismRT: Raycaster.setFromCamera unprojected points are non-finite');
    }
    const dir = farPoint.sub(nearPoint);
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (!Number.isFinite(len) || len === 0) throw new Error('PrismRT: Raycaster.setFromCamera degenerate camera ray');

    let origin;
    if (typeof camera.getWorldPosition === 'function') origin = camera.getWorldPosition(new Vec3());
    else if (camera.matrixWorld instanceof Mat4) {
      const m = camera.matrixWorld.elements;
      origin = new Vec3(m[12], m[13], m[14]);
    }
    if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y) || !Number.isFinite(origin.z)) {
      throw new Error('PrismRT: Raycaster.setFromCamera could not determine a finite camera world position');
    }
    this.ray.origin.copy(origin);
    this.ray.direction.set(dir.x / len, dir.y / len, dir.z / len);
    return this;
  }

  /** 對單一物件（含子孫若 recursive）拾取，回傳依 distance 升冪排序的 Hit[] */
  intersectObject(object, recursive = true) {
    if (!(object instanceof Object3D)) throw new Error('PrismRT: Raycaster.intersectObject requires an Object3D');
    if (typeof recursive !== 'boolean') throw new Error('PrismRT: Raycaster.intersectObject recursive must be a boolean');
    _validateRange(this);
    _validateRay(this.ray);
    if (this.far < this.near) return [];
    _updateWorld(object);
    const hits = [];
    _visit(object, recursive, new Set(), this, hits);
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  /** 對多個根物件拾取並合併排序（不重複測試同一節點） */
  intersectObjects(objects, recursive = true) {
    if (!Array.isArray(objects)) throw new Error('PrismRT: Raycaster.intersectObjects requires an array of Object3D');
    if (typeof recursive !== 'boolean') throw new Error('PrismRT: Raycaster.intersectObjects recursive must be a boolean');
    for (let i = 0; i < objects.length; i++) {
      if (!(objects[i] instanceof Object3D)) throw new Error(`PrismRT: Raycaster.intersectObjects element ${i} must be an Object3D`);
    }
    _validateRange(this);
    _validateRay(this.ray);
    const hits = [];
    if (objects.length === 0 || this.far < this.near) return hits;
    for (let i = 0; i < objects.length; i++) _updateWorld(objects[i]);
    const visited = new Set();
    for (let i = 0; i < objects.length; i++) _visit(objects[i], recursive, visited, this, hits);
    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }
}
__exports["Raycaster"] = Raycaster;

});

// ---- core/collision.js ----
__def("core/collision.js", function(__exports, __req) {
// PrismRT 碰撞系統：無外部依賴，複用 Raycaster/BVH；AABB/球體/膠囊重疊、射線 sweep、碰撞解析

const { Vec3, AABB, Ray, Mat4 } = __req("core/math.js");
const { Object3D, Mesh, InstancedMesh } = __req("core/scene.js");
const { Raycaster } = __req("core/raycaster.js");

const EPS = 1e-12;

// ---------- 輸入驗證 ----------

function _vec(value, label) {
  if (value instanceof Vec3) return new Vec3(value.x, value.y, value.z);
  if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length < 3) throw new Error(`PrismRT: ${label} must have 3 components`);
    const x = value[0], y = value[1], z = value[2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`PrismRT: ${label} must have finite components`);
    }
    return new Vec3(x, y, z);
  }
  if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.z)) {
      throw new Error(`PrismRT: ${label} must have finite components`);
    }
    return new Vec3(value.x, value.y, value.z);
  }
  throw new Error(`PrismRT: ${label} must be a Vec3 or [x, y, z]`);
}

function _finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`PrismRT: ${label} must be a finite number`);
  }
  return value;
}

function _radius(value, label) {
  const r = _finite(value, label);
  if (r < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return r;
}

function _box(value, label) {
  let min, max;
  if (value instanceof AABB) { min = value.min; max = value.max; }
  else if (value && value.min && value.max) { min = value.min; max = value.max; }
  else throw new Error(`PrismRT: ${label} must be an AABB or { min, max }`);
  const lo = _vec(min, `${label}.min`);
  const hi = _vec(max, `${label}.max`);
  if (lo.x > hi.x || lo.y > hi.y || lo.z > hi.z) throw new Error(`PrismRT: ${label} has min > max`);
  return { min: lo, max: hi };
}

/** 正規化形狀：{type:'aabb'|'sphere'|'capsule', ...}；省略 type 時以欄位推斷 */
function _shape(value, label) {
  if (!value || typeof value !== 'object') throw new Error(`PrismRT: ${label} must be a shape object`);
  const type = value.type || (value.min && value.max ? 'aabb' : (value.center !== undefined ? 'sphere' : ((value.a !== undefined && value.b !== undefined) ? 'capsule' : null)));
  if (type === 'aabb') {
    const b = _box(value, label);
    return { type, min: b.min, max: b.max };
  }
  if (type === 'sphere') {
    return { type, center: _vec(value.center, `${label}.center`), radius: _radius(value.radius, `${label}.radius`) };
  }
  if (type === 'capsule') {
    return {
      type,
      a: _vec(value.a, `${label}.a`),
      b: _vec(value.b, `${label}.b`),
      radius: _radius(value.radius, `${label}.radius`),
    };
  }
  throw new Error(`PrismRT: ${label} has unknown shape type`);
}

function _asObjects(objects) {
  if (objects instanceof Object3D) return [objects];
  if (Array.isArray(objects)) {
    for (let i = 0; i < objects.length; i++) {
      if (!(objects[i] instanceof Object3D)) {
        throw new Error(`PrismRT: collision objects[${i}] must be an Object3D`);
      }
    }
    return objects;
  }
  throw new Error('PrismRT: collision expects an Object3D or an array of Object3D');
}

// ---------- 幾何工具 ----------

function _closestOnSegment(p, a, b, out) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const denom = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (denom > EPS) {
    t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / denom;
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
  }
  return out.set(a.x + abx * t, a.y + aby * t, a.z + abz * t);
}

/** 兩線段最近距離平方（Ericson, Real-Time Collision Detection） */
function _segmentSegmentDistanceSq(p1, q1, p2, q2) {
  const d1 = new Vec3().subVectors(q1, p1);
  const d2 = new Vec3().subVectors(q2, p2);
  const r = new Vec3().subVectors(p1, p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a <= EPS && e <= EPS) return r.lengthSq();
  if (a <= EPS) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  const c1 = p1.clone().addScaledVector(d1, s);
  const c2 = p2.clone().addScaledVector(d2, t);
  return c1.distanceToSquared(c2);
}

/** 點到 AABB 的距離平方；點在盒內時回傳 0 */
function _pointBoxDistanceSq(p, box) {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return dx * dx + dy * dy + dz * dz;
}

/** 線段與 AABB 的 slab 相交測試 */
function _segmentIntersectsBox(a, b, box) {
  const d = new Vec3().subVectors(b, a);
  let tMin = 0, tMax = 1;
  const axes = ['x', 'y', 'z'];
  for (const axis of axes) {
    const o = a[axis], dir = d[axis];
    if (Math.abs(dir) < EPS) {
      if (o < box.min[axis] || o > box.max[axis]) return false;
      continue;
    }
    let t0 = (box.min[axis] - o) / dir;
    let t1 = (box.max[axis] - o) / dir;
    if (t0 > t1) { const tmp = t0; t0 = t1; t1 = tmp; }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }
  return true;
}

// ---------- 重疊測試 ----------

/** AABB vs AABB */
function aabbOverlap(a, b) {
  const ba = _box(a, 'aabbOverlap a');
  const bb = _box(b, 'aabbOverlap b');
  return new AABB(ba.min, ba.max).intersectsAABB(new AABB(bb.min, bb.max));
}

/** Sphere vs Sphere */
function sphereOverlap(a, b) {
  const sa = _shape(a, 'sphereOverlap a');
  const sb = _shape(b, 'sphereOverlap b');
  if (sa.type !== 'sphere' || sb.type !== 'sphere') {
    throw new Error('PrismRT: sphereOverlap expects two spheres');
  }
  const rr = sa.radius + sb.radius;
  return sa.center.distanceToSquared(sb.center) <= rr * rr;
}

/** Capsule vs Capsule（線段最近距離） */
function capsuleOverlap(a, b) {
  const ca = _shape(a, 'capsuleOverlap a');
  const cb = _shape(b, 'capsuleOverlap b');
  if (ca.type !== 'capsule' || cb.type !== 'capsule') {
    throw new Error('PrismRT: capsuleOverlap expects two capsules');
  }
  const rr = ca.radius + cb.radius;
  return _segmentSegmentDistanceSq(ca.a, ca.b, cb.a, cb.b) <= rr * rr;
}

/** Sphere vs AABB */
function sphereAabbOverlap(sphere, box) {
  const s = _shape(sphere, 'sphereAabbOverlap sphere');
  if (s.type !== 'sphere') throw new Error('PrismRT: sphereAabbOverlap expects a sphere');
  const b = _box(box, 'sphereAabbOverlap box');
  return _pointBoxDistanceSq(s.center, b) <= s.radius * s.radius;
}

/** Capsule vs Sphere */
function capsuleSphereOverlap(capsule, sphere) {
  const c = _shape(capsule, 'capsuleSphereOverlap capsule');
  const s = _shape(sphere, 'capsuleSphereOverlap sphere');
  if (c.type !== 'capsule' || s.type !== 'sphere') {
    throw new Error('PrismRT: capsuleSphereOverlap expects a capsule and a sphere');
  }
  const cp = _closestOnSegment(s.center, c.a, c.b, new Vec3());
  const rr = c.radius + s.radius;
  return cp.distanceToSquared(s.center) <= rr * rr;
}

/**
 * Capsule vs AABB：先做線段 slab 相交，再沿線段取樣檢查點到盒距離。
 * 取樣為保守近似（samples 越大越精確），足以作為碰撞解析的 broadphase。
 */
function capsuleAabbOverlap(capsule, box, samples = 5) {
  const c = _shape(capsule, 'capsuleAabbOverlap capsule');
  if (c.type !== 'capsule') throw new Error('PrismRT: capsuleAabbOverlap expects a capsule');
  const b = _box(box, 'capsuleAabbOverlap box');
  if (_segmentIntersectsBox(c.a, c.b, b)) return true;
  if (!Number.isInteger(samples) || samples < 1) throw new Error('PrismRT: capsuleAabbOverlap samples must be a positive integer');
  const rr = c.radius * c.radius;
  const p = new Vec3();
  const steps = Math.max(1, samples - 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    p.set(c.a.x + (c.b.x - c.a.x) * t, c.a.y + (c.b.y - c.a.y) * t, c.a.z + (c.b.z - c.a.z) * t);
    if (_pointBoxDistanceSq(p, b) <= rr) return true;
  }
  return false;
}

/** 通用派遣：overlap(a, b) 依形狀類型自動選擇 */
function overlap(a, b, options = {}) {
  const sa = _shape(a, 'overlap a');
  const sb = _shape(b, 'overlap b');
  if (sa.type === 'aabb' && sb.type === 'aabb') return aabbOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'sphere') return sphereOverlap(sa, sb);
  if (sa.type === 'capsule' && sb.type === 'capsule') return capsuleOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'aabb') return sphereAabbOverlap(sa, sb);
  if (sa.type === 'aabb' && sb.type === 'sphere') return sphereAabbOverlap(sb, sa);
  if (sa.type === 'capsule' && sb.type === 'sphere') return capsuleSphereOverlap(sa, sb);
  if (sa.type === 'sphere' && sb.type === 'capsule') return capsuleSphereOverlap(sb, sa);
  if (sa.type === 'capsule' && sb.type === 'aabb') return capsuleAabbOverlap(sa, sb, options.samples ?? 5);
  if (sa.type === 'aabb' && sb.type === 'capsule') return capsuleAabbOverlap(sb, sa, options.samples ?? 5);
  throw new Error('PrismRT: overlap received an unsupported shape pair');
}

// ---------- 碰撞世界（AABB proxy，隨 Geometry.version 失效） ----------

// geometry -> { version, positionsRef, indicesRef, positionsLength, box }；版本或資料變動即重算
const _localBoxCache = new WeakMap();

function _geometryLocalBox(geometry) {
  if (!geometry || typeof geometry !== 'object') throw new Error('PrismRT: geometry is required');
  const positions = geometry.positions;
  const indices = geometry.indices;
  if (!positions || positions.length < 3 || positions.length % 3 !== 0) {
    throw new Error('PrismRT: geometry.positions must be a non-empty array with length a multiple of 3');
  }
  const version = geometry.version ?? 0;
  const entry = _localBoxCache.get(geometry);
  if (entry && entry.version === version && entry.positionsRef === positions &&
      entry.indicesRef === indices && entry.positionsLength === positions.length) {
    return entry.box;
  }
  const box = new AABB();
  for (let i = 0; i < positions.length; i += 3) {
    box.expandByPoint(new Vec3(positions[i], positions[i + 1], positions[i + 2]));
  }
  if (box.isEmpty()) throw new Error('PrismRT: geometry.positions produced an empty bounds');
  _localBoxCache.set(geometry, {
    version, positionsRef: positions, indicesRef: indices, positionsLength: positions.length, box,
  });
  return box;
}

/**
 * 由 Scene / Object3D 建立 AABB proxy 集合。
 * Mesh / SkinnedMesh：幾何 local box × matrixWorld（skinned 為 rest-pose 近似）。
 * InstancedMesh：逐實例 local box × (matrixWorld × instanceMatrix)。
 * 每次 update() 重新整理，geometry.version 變動時 _geometryLocalBox 自動重算 local bounds。
 */
class CollisionWorld {
  constructor(objects = [], options = {}) {
    if (options === null || typeof options !== 'object') throw new Error('PrismRT: CollisionWorld options must be an object');
    this.objects = _asObjects(objects);
    this.proxies = [];
    this.version = 0;
    this.update();
  }

  update() {
    const proxies = [];
    const instanceMatrix = new Mat4();
    const worldMatrix = new Mat4();
    const seen = new Set();
    const visit = (object) => {
      if (seen.has(object)) return;
      seen.add(object);
      if (object.visible === false) return;
      if (object instanceof InstancedMesh) {
        const local = _geometryLocalBox(object.geometry);
        for (let i = 0; i < object.count; i++) {
          object.getMatrixAt(i, instanceMatrix);
          worldMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix);
          const box = local.clone().transform(worldMatrix);
          proxies.push({ object, instanceId: i, box });
        }
      } else if (object instanceof Mesh) {
        const local = _geometryLocalBox(object.geometry);
        const box = local.clone().transform(object.matrixWorld);
        proxies.push({ object, instanceId: null, box });
      }
      if (Array.isArray(object.children)) for (const child of object.children) visit(child);
    };
    for (const root of this.objects) {
      let top = root;
      while (top.parent instanceof Object3D) top = top.parent;
      top.updateMatrixWorld();
      visit(root);
    }
    this.proxies = proxies;
    this.version++;
    return this;
  }

  /** 回傳與指定 AABB 重疊的 proxy 列表 */
  query(box, out = []) {
    const b = _box(box, 'CollisionWorld.query box');
    for (const proxy of this.proxies) {
      if (proxy.box.intersectsAABB(new AABB(b.min, b.max))) out.push(proxy);
    }
    return out;
  }

  get count() { return this.proxies.length; }
}

function createCollisionWorld(objects, options = {}) {
  return new CollisionWorld(objects, options);
}

function _asWorld(worldOrObjects) {
  if (worldOrObjects instanceof CollisionWorld) {
    worldOrObjects.update();
    return worldOrObjects;
  }
  return new CollisionWorld(_asObjects(worldOrObjects));
}

// ---------- 射線 sweep ----------

/**
 * 球體沿方向掃掠：以 Raycaster/BVH 精確求交，接觸距離 = hit.distance - radius。
 * radius=0 時等同一般射線拾取。回傳最近命中或 null。
 */
function sweepSphere(origin, direction, radius, objects, options = {}) {
  const o = _vec(origin, 'sweepSphere origin');
  const d = _vec(direction, 'sweepSphere direction');
  const len = d.length();
  if (!(len > EPS)) throw new Error('PrismRT: sweepSphere direction must be non-zero');
  d.scale(1 / len);
  const r = _radius(radius, 'sweepSphere radius');
  if (options === null || typeof options !== 'object') throw new Error('PrismRT: sweepSphere options must be an object');
  const { maxDistance = Infinity, recursive = true, near = 0 } = options;
  if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
    throw new Error('PrismRT: sweepSphere maxDistance must be >= 0 or Infinity');
  }
  if (typeof recursive !== 'boolean') throw new Error('PrismRT: sweepSphere recursive must be a boolean');
  const nearValue = _finite(near, 'sweepSphere near');
  if (nearValue < 0) throw new Error('PrismRT: sweepSphere near must be >= 0');

  const rc = new Raycaster();
  rc.set(o, d);
  rc.near = nearValue;
  rc.far = maxDistance === Infinity ? Infinity : maxDistance + r;
  const hits = rc.intersectObjects(_asObjects(objects), recursive);
  if (hits.length === 0) return null;
  const hit = hits[0];
  const distance = Math.max(0, hit.distance - r);
  if (distance > maxDistance) return null;
  return {
    distance,
    point: new Ray(o, d).at(distance),
    normal: hit.normal,
    object: hit.object,
    faceIndex: hit.faceIndex,
    instanceId: hit.instanceId,
    uv: hit.uv,
  };
}

// ---------- 碰撞解析 ----------

/** 球體推出 AABB；回傳 { position, contacts } */
function resolveSphere(position, radius, worldOrObjects, options = {}) {
  const p = _vec(position, 'resolveSphere position');
  const r = _radius(radius, 'resolveSphere radius');
  if (options === null || typeof options !== 'object') throw new Error('PrismRT: resolveSphere options must be an object');
  const { iterations = 4, skin = 0 } = options;
  if (!Number.isInteger(iterations) || iterations < 0) throw new Error('PrismRT: resolveSphere iterations must be a non-negative integer');
  const skinValue = _finite(skin, 'resolveSphere skin');
  if (skinValue < 0) throw new Error('PrismRT: resolveSphere skin must be >= 0');
  const world = _asWorld(worldOrObjects);
  let contacts = 0;
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (const proxy of world.proxies) {
      const box = proxy.box;
      const cx = Math.max(box.min.x, Math.min(p.x, box.max.x));
      const cy = Math.max(box.min.y, Math.min(p.y, box.max.y));
      const cz = Math.max(box.min.z, Math.min(p.z, box.max.z));
      let dx = p.x - cx, dy = p.y - cy, dz = p.z - cz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq >= r * r) continue;
      if (distSq > EPS) {
        const dist = Math.sqrt(distSq);
        const push = r - dist + skinValue;
        p.x += dx / dist * push;
        p.y += dy / dist * push;
        p.z += dz / dist * push;
      } else {
        // 球心在盒內：沿最淺穿透軸推出
        const cand = [
          { axis: 'x', dist: p.x - box.min.x, target: box.min.x - r - skinValue },
          { axis: 'x', dist: box.max.x - p.x, target: box.max.x + r + skinValue },
          { axis: 'y', dist: p.y - box.min.y, target: box.min.y - r - skinValue },
          { axis: 'y', dist: box.max.y - p.y, target: box.max.y + r + skinValue },
          { axis: 'z', dist: p.z - box.min.z, target: box.min.z - r - skinValue },
          { axis: 'z', dist: box.max.z - p.z, target: box.max.z + r + skinValue },
        ];
        cand.sort((u, v) => u.dist - v.dist);
        p[cand[0].axis] = cand[0].target;
      }
      moved = true;
      contacts++;
    }
    if (!moved) break;
  }
  return { position: p, contacts };
}

/**
 * 膠囊解析：沿線段取樣球體推出後，平均位移套用至兩端點（近似）。
 * 回傳 { a, b, radius, contacts }。
 */
function resolveCapsule(capsule, worldOrObjects, options = {}) {
  const c = _shape(capsule, 'resolveCapsule capsule');
  if (c.type !== 'capsule') throw new Error('PrismRT: resolveCapsule expects a capsule');
  if (options === null || typeof options !== 'object') throw new Error('PrismRT: resolveCapsule options must be an object');
  const { samples = 3, iterations = 4, skin = 0 } = options;
  if (!Number.isInteger(samples) || samples < 2) throw new Error('PrismRT: resolveCapsule samples must be an integer >= 2');
  const world = _asWorld(worldOrObjects);
  const displacement = new Vec3();
  let contacts = 0;
  const steps = samples - 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const point = new Vec3(
      c.a.x + (c.b.x - c.a.x) * t,
      c.a.y + (c.b.y - c.a.y) * t,
      c.a.z + (c.b.z - c.a.z) * t,
    );
    const res = resolveSphere(point, c.radius, world, { iterations, skin });
    displacement.add(new Vec3().subVectors(res.position, point));
    contacts += res.contacts;
  }
  displacement.scale(1 / samples);
  return {
    a: c.a.clone().add(displacement),
    b: c.b.clone().add(displacement),
    radius: c.radius,
    contacts,
  };
}
__exports["aabbOverlap"] = aabbOverlap;
__exports["sphereOverlap"] = sphereOverlap;
__exports["capsuleOverlap"] = capsuleOverlap;
__exports["sphereAabbOverlap"] = sphereAabbOverlap;
__exports["capsuleSphereOverlap"] = capsuleSphereOverlap;
__exports["capsuleAabbOverlap"] = capsuleAabbOverlap;
__exports["overlap"] = overlap;
__exports["CollisionWorld"] = CollisionWorld;
__exports["createCollisionWorld"] = createCollisionWorld;
__exports["sweepSphere"] = sweepSphere;
__exports["resolveSphere"] = resolveSphere;
__exports["resolveCapsule"] = resolveCapsule;

});

// ---- core/blue_noise.js ----
__def("core/blue_noise.js", function(__exports, __req) {
// PrismRT blue_noise.js — 可平鋪藍噪聲抖動表（void-and-cluster，純 CPU、零依賴）

function _kernel(dx, dy, sigma) {
  return Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
}

/**
 * 產生可平鋪的藍噪聲捲積表（單通道，值域 0..255）。以 Ulichney void-and-cluster 產生
 * 低差異均勻分布、無明顯低頻結構的點陣，供抖動 / 抖動序列 / 離線採樣表使用。
 * @param {number} [size=32] 邊長（2 的整數次方，[4,128]）
 * @param {number} [seed=1337] 整數種子（決定性）
 * @returns {Uint8Array} size*size 的 8-bit 藍噪聲表（列優先）
 */
function generateBlueNoiseTile(size = 32, seed = 1337) {
  if (!Number.isInteger(size) || size < 4 || size > 128 || (size & (size - 1)) !== 0) {
    throw new Error('PrismRT: generateBlueNoiseTile size must be a power of two in [4,128]');
  }
  if (!Number.isInteger(seed)) throw new Error('PrismRT: generateBlueNoiseTile seed must be an integer');
  const N = size * size;
  const sigma = Math.max(1.2, size / 16);
  const R = Math.ceil(sigma * 3);
  const offs = [];
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) offs.push([dx, dy, _kernel(dx, dy, sigma)]);
  }
  const mod = (v) => ((v % size) + size) % size;
  const energy = new Float64Array(N);
  const bitmap = new Uint8Array(N);
  const addEnergy = (p, sign) => {
    const x = p % size, y = (p / size) | 0;
    for (let o = 0; o < offs.length; o++) {
      const dx = offs[o][0], dy = offs[o][1];
      energy[mod(y + dy) * size + mod(x + dx)] += sign * offs[o][2];
    }
  };
  let s = (seed >>> 0) || 1;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const initialOnes = Math.max(1, Math.round(N * 0.1));
  let placed = 0;
  while (placed < initialOnes) {
    const p = Math.floor(rnd() * N);
    if (!bitmap[p]) { bitmap[p] = 1; addEnergy(p, 1); placed++; }
  }
  const tightestCluster = () => {
    let p = -1, e = -Infinity;
    for (let i = 0; i < N; i++) if (bitmap[i] && energy[i] > e) { e = energy[i]; p = i; }
    return p;
  };
  const largestVoid = () => {
    let p = -1, e = Infinity;
    for (let i = 0; i < N; i++) if (!bitmap[i] && energy[i] < e) { e = energy[i]; p = i; }
    return p;
  };
  // Phase 0：relax（最密叢集 ↔ 最大空隙交替）
  const relaxLimit = Math.max(32, N * 2);
  for (let iter = 0; iter < relaxLimit; iter++) {
    const c = tightestCluster();
    bitmap[c] = 0; addEnergy(c, -1);
    const v = largestVoid();
    bitmap[v] = 1; addEnergy(v, 1);
    if (v === c) break;
  }
  const rank = new Int32Array(N);
  const snapBitmap = bitmap.slice();
  const snapEnergy = energy.slice();
  let ones = 0;
  for (let i = 0; i < N; i++) if (bitmap[i]) ones++;
  // Phase 1：由密到疏移除 1，逆向排名
  for (let r = ones - 1; r >= 0; r--) {
    const c = tightestCluster();
    bitmap[c] = 0; addEnergy(c, -1);
    rank[c] = r;
  }
  // 還原初始狀態
  bitmap.set(snapBitmap);
  energy.set(snapEnergy);
  // Phase 2/3：由疏到密加入 1，順向排名
  for (let r = ones; r < N; r++) {
    const v = largestVoid();
    bitmap[v] = 1; addEnergy(v, 1);
    rank[v] = r;
  }
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i++) out[i] = Math.min(255, Math.floor((rank[i] * 256) / N));
  return out;
}

/**
 * 產生 RGBA8 藍噪聲貼圖（4 條獨立通道，各用不同衍生種子）。
 * @param {number} [size=32]
 * @param {number} [seed=1337]
 * @returns {Uint8Array} size*size*4
 */
function generateBlueNoiseRGBA(size = 32, seed = 1337) {
  const out = new Uint8Array(size * size * 4);
  for (let c = 0; c < 4; c++) {
    const tile = generateBlueNoiseTile(size, (seed + c * 7919) >>> 0);
    for (let i = 0; i < tile.length; i++) out[i * 4 + c] = tile[i];
  }
  return out;
}
__exports["generateBlueNoiseTile"] = generateBlueNoiseTile;
__exports["generateBlueNoiseRGBA"] = generateBlueNoiseRGBA;

});

// ---- core/water.js ----
__def("core/water.js", function(__exports, __req) {
// PrismRT water.js — 2D FFT 海洋波譜波高場（Phillips spectrum + 逆 FFT，純 CPU、零依賴）

function _fft1(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

function _fft2(re, im, n, inverse) {
  const rowRe = new Float64Array(n), rowIm = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    const base = y * n;
    for (let x = 0; x < n; x++) { rowRe[x] = re[base + x]; rowIm[x] = im[base + x]; }
    _fft1(rowRe, rowIm, inverse);
    for (let x = 0; x < n; x++) { re[base + x] = rowRe[x]; im[base + x] = rowIm[x]; }
  }
  const colRe = new Float64Array(n), colIm = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { colRe[y] = re[y * n + x]; colIm[y] = im[y * n + x]; }
    _fft1(colRe, colIm, inverse);
    for (let y = 0; y < n; y++) { re[y * n + x] = colRe[y]; im[y * n + x] = colIm[y]; }
  }
}

/**
 * 以 Phillips 波譜 + 2D 逆 FFT 產生可平鋪海面波高場（不含 choppiness / 焦散）。
 * @param {object} [options]
 * @param {number} [options.resolution=64] 網格邊長（2 的整數次方，[8,256]）
 * @param {number} [options.worldSize=20] 世界邊長（公尺）
 * @param {number} [options.windSpeed=8] 風速（m/s）
 * @param {number} [options.windDirection=0] 風向（弧度）
 * @param {number} [options.time=0] 時間（秒）
 * @param {number} [options.gravity=9.81] 重力
 * @param {number} [options.seed=1337] 整數種子（決定性）
 * @returns {{ resolution: number, height: Float32Array, min: number, max: number }}
 */
function createOceanWaveField(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('PrismRT: createOceanWaveField options must be an object');
  }
  const {
    resolution = 64, worldSize = 20, windSpeed = 8, windDirection = 0,
    time = 0, gravity = 9.81, seed = 1337,
  } = options;
  if (!Number.isInteger(resolution) || resolution < 8 || resolution > 256 || (resolution & (resolution - 1)) !== 0) {
    throw new Error('PrismRT: createOceanWaveField resolution must be a power of two in [8,256]');
  }
  if (!(worldSize > 0) || !Number.isFinite(worldSize)) throw new Error('PrismRT: createOceanWaveField worldSize must be positive');
  if (!(windSpeed > 0) || !Number.isFinite(windSpeed)) throw new Error('PrismRT: createOceanWaveField windSpeed must be positive');
  if (!Number.isFinite(windDirection) || !Number.isFinite(time) || !(gravity > 0)) {
    throw new Error('PrismRT: createOceanWaveField invalid windDirection/time/gravity');
  }
  const n = resolution;
  const N = n * n;
  const L = windSpeed * windSpeed / gravity;
  const wx = Math.cos(windDirection), wz = Math.sin(windDirection);
  let s = (seed >>> 0) || 1;
  const rnd = () => {
    // Box–Muller gaussian from LCG
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max((s >>> 8) / 16777216, 1e-12);
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const u2 = (s >>> 8) / 16777216;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let m = 0; m < n; m++) {
    for (let k = 0; k < n; k++) {
      const kx = (2 * Math.PI / worldSize) * (k - n / 2);
      const kz = (2 * Math.PI / worldSize) * (m - n / 2);
      const k2 = kx * kx + kz * kz;
      let P = 0;
      if (k2 > 1e-12) {
        const kl = Math.sqrt(k2) * L;
        const dir = (kx * wx + kz * wz) / Math.sqrt(k2);
        P = Math.exp(-1 / (kl * kl)) / (k2 * k2) * dir * dir;
      }
      const amp = Math.sqrt(Math.max(P, 0));
      const idx = m * n + k;
      re[idx] = rnd() * amp;
      im[idx] = rnd() * amp;
    }
  }
  // 演化：h(k,t) = (h0r + i h0i) * e^{iωt}，ω = sqrt(g|k|)
  const outRe = new Float64Array(N), outIm = new Float64Array(N);
  for (let m = 0; m < n; m++) {
    for (let k = 0; k < n; k++) {
      const kx = (2 * Math.PI / worldSize) * (k - n / 2);
      const kz = (2 * Math.PI / worldSize) * (m - n / 2);
      const kLen = Math.sqrt(kx * kx + kz * kz);
      const omega = Math.sqrt(gravity * kLen);
      const c = Math.cos(omega * time), sn = Math.sin(omega * time);
      const idx = m * n + k;
      const ar = re[idx], ai = im[idx];
      outRe[idx] = ar * c - ai * sn;
      outIm[idx] = ar * sn + ai * c;
    }
  }
  _fft2(outRe, outIm, n, true);
  const height = new Float32Array(N);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < N; i++) {
    const h = outRe[i];
    height[i] = h;
    if (h < mn) mn = h;
    if (h > mx) mx = h;
  }
  return { resolution: n, height, min: mn, max: mx };
}
__exports["createOceanWaveField"] = createOceanWaveField;

});

// ---- builders/arch_builder.js ----
__def("builders/arch_builder.js", function(__exports, __req) {
// PrismRT 建築生成器：木構亭、懸浮樓梯、窗框、穿孔牆板（對應 AGENTS.md §10 builders）

const { Vec3, Mat4 } = __req("core/math.js");
const { createBeveledBox, createHoledWall, mergeGeometries, transformGeometry } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh } = __req("core/scene.js");

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min) {
  if (!Number.isInteger(value) || value < min) throw new Error(`PrismRT: ${label} must be an integer >= ${min}`);
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _optMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

/** beveledBox 的倒角半徑必須嚴格小於最短邊的一半，否則內縮面退化；此處明確夾住 */
function _bevelRadius(bevel, w, h, d) {
  return Math.min(bevel, 0.45 * 0.5 * Math.min(w, h, d));
}

// ---------- createPavilion ----------

/**
 * 木構亭：混凝土基座（頂面 y=0）+ 4 柱（y=0..height）+ 柱間木樑（頂面 y=height）
 * + 屋頂板（底面 y=height，四向 overhang 外伸）+ 柱距內木地板條。
 */
function createPavilion(options = {}) {
  const p = _opts(options, 'createPavilion');
  const {
    width = 3.2, depth = 2.6, height = 2.4, slabThickness = 0.14, roofThickness = 0.16,
    columnSize = 0.18, beamSize = 0.14, columnMargin = 0.2, overhang = 0.4,
    bevel = 0.012, bevelSegments = 3,
    floorMaterial = null, columnMaterial = null, beamMaterial = null, roofMaterial = null,
    floorSegments = 1,
  } = p;
  const W = _pos(width, 'createPavilion width');
  const D = _pos(depth, 'createPavilion depth');
  const H = _pos(height, 'createPavilion height');
  const slabT = _pos(slabThickness, 'createPavilion slabThickness');
  const roofT = _pos(roofThickness, 'createPavilion roofThickness');
  const colS = _pos(columnSize, 'createPavilion columnSize');
  const beamS = _pos(beamSize, 'createPavilion beamSize');
  const colMargin = _nonNeg(columnMargin, 'createPavilion columnMargin');
  const roofOverhang = _nonNeg(overhang, 'createPavilion overhang');
  const bev = _nonNeg(bevel, 'createPavilion bevel');
  const bevSeg = _int(bevelSegments, 'createPavilion bevelSegments', 1);
  const floorBands = _int(floorSegments, 'createPavilion floorSegments', 0);
  const floorMat = _optMaterial(floorMaterial, 'createPavilion floorMaterial');
  const columnMat = _optMaterial(columnMaterial, 'createPavilion columnMaterial');
  const beamMat = _optMaterial(beamMaterial, 'createPavilion beamMaterial');
  const roofMat = _optMaterial(roofMaterial, 'createPavilion roofMaterial');

  const minHalf = Math.min(W, D) / 2;
  if (!(colMargin < minHalf - colS / 2)) {
    throw new Error(`PrismRT: createPavilion columnMargin (${colMargin}) must be < min(width, depth)/2 - columnSize/2 (${minHalf - colS / 2})`);
  }
  if (!(colMargin + colS < minHalf)) {
    throw new Error(`PrismRT: createPavilion columnMargin (${colMargin}) + columnSize (${colS}) must be < min(width, depth)/2 (${minHalf})`);
  }
  if (!(beamS < H)) {
    throw new Error(`PrismRT: createPavilion beamSize (${beamS}) must be < height (${H})`);
  }

  const group = new Group('pavilion');
  const concrete = columnMat ?? Material.fromPreset('concrete');
  const defaultWood = Material.fromPreset('wood');
  const beamWood = beamMat ?? defaultWood;
  const roofWood = roofMat ?? defaultWood;
  const floorWood = floorMat ?? defaultWood;

  // 基座板：pivot bottom 幾何 y∈[0, slabT]，平移至 y∈[-slabT, 0]
  const slab = new Mesh(
    createBeveledBox({ width: W, height: slabT, depth: D, radius: _bevelRadius(bev, W, slabT, D), bevelSegments: bevSeg, pivot: 'bottom' }),
    concrete,
    { name: 'pavilion_slab' },
  );
  slab.position.set(0, -slabT, 0);
  group.add(slab);

  // 四柱：柱心距板緣 columnMargin + columnSize/2
  const colX = W / 2 - colMargin - colS / 2;
  const colZ = D / 2 - colMargin - colS / 2;
  const colRadius = _bevelRadius(bev, colS, H, colS);
  const cornerSigns = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const columnSockets = [];
  for (let i = 0; i < 4; i++) {
    const sx = cornerSigns[i][0];
    const sz = cornerSigns[i][1];
    const col = new Mesh(
      createBeveledBox({ width: colS, height: H, depth: colS, radius: colRadius, bevelSegments: bevSeg, pivot: 'bottom' }),
      concrete,
      { name: `pavilion_column_${i}` },
    );
    col.position.set(sx * colX, 0, sz * colZ);
    group.add(col);
    columnSockets.push({ name: `column_${i}_top`, position: new Vec3(sx * colX, H, sz * colZ) });
  }

  // 木樑：柱間淨距，頂面與柱頂齊平（y = H），屋頂板底面即座落於 y = H
  const innerHalfX = colX - colS / 2;
  const innerHalfZ = colZ - colS / 2;
  const beamY = H - beamS / 2;
  const beamDefs = [
    ['pavilion_beam_front', innerHalfX * 2, beamS, beamS, 0, beamY, colZ],
    ['pavilion_beam_back', innerHalfX * 2, beamS, beamS, 0, beamY, -colZ],
    ['pavilion_beam_left', beamS, beamS, innerHalfZ * 2, -colX, beamY, 0],
    ['pavilion_beam_right', beamS, beamS, innerHalfZ * 2, colX, beamY, 0],
  ];
  for (const [name, bw, bh, bd, bx, by, bz] of beamDefs) {
    const beam = new Mesh(
      createBeveledBox({ width: bw, height: bh, depth: bd, radius: _bevelRadius(bev, bw, bh, bd), bevelSegments: bevSeg, pivot: 'center' }),
      beamWood,
      { name },
    );
    beam.position.set(bx, by, bz);
    group.add(beam);
  }

  // 屋頂板：四向外伸 overhang，底面 y = H、頂面 y = H + roofT
  const roofW = W + 2 * roofOverhang;
  const roofD = D + 2 * roofOverhang;
  const roof = new Mesh(
    createBeveledBox({ width: roofW, height: roofT, depth: roofD, radius: _bevelRadius(bev, roofW, roofT, roofD), bevelSegments: bevSeg, pivot: 'center' }),
    roofWood,
    { name: 'pavilion_roof' },
  );
  roof.position.set(0, H + roofT / 2, 0);
  group.add(roof);

  // 木地板條：鋪在基座頂面（y∈[0, slatT]），X/Z 裁切於柱內側淨距；沿 Z 分成 floorSegments 段
  if (floorBands > 0) {
    const innerW = innerHalfX * 2;
    const innerD = innerHalfZ * 2;
    const jointGap = 0.01;
    const bandDepth = (innerD - (floorBands - 1) * jointGap) / floorBands;
    if (!(bandDepth > 0)) {
      throw new Error(`PrismRT: createPavilion floorSegments (${floorBands}) too large for the inner depth (${innerD} m)`);
    }
    const slatGap = 0.012;
    const slatCount = Math.max(1, Math.round(innerW / 0.15));
    const slatW = (innerW - (slatCount - 1) * slatGap) / slatCount;
    if (!(slatW > 0)) throw new Error('PrismRT: createPavilion failed to fit floor slats into the column footprint');
    const slatT = 0.03;
    const slatSegs = 1; // 細小地板條固定 1 段倒角，控制總三角數與建構時間
    const slatRadius = _bevelRadius(bev, slatW, slatT, bandDepth);
    let slatIndex = 0;
    for (let b = 0; b < floorBands; b++) {
      const zc = -innerHalfZ + bandDepth / 2 + b * (bandDepth + jointGap);
      for (let i = 0; i < slatCount; i++) {
        const xc = -innerHalfX + slatW / 2 + i * (slatW + slatGap);
        const slat = new Mesh(
          createBeveledBox({ width: slatW, height: slatT, depth: bandDepth, radius: slatRadius, bevelSegments: slatSegs, pivot: 'center' }),
          floorWood,
          { name: `pavilion_floor_${slatIndex++}` },
        );
        slat.position.set(xc, slatT / 2, zc);
        group.add(slat);
      }
    }
  }

  // 掛點：屋頂頂面中心 + 各柱頂
  group.addSocket('roof_center', new Vec3(0, H + roofT, 0));
  for (const s of columnSockets) group.addSocket(s.name, s.position);

  return group;
}

// ---------- createStaircase ----------

/** 懸浮樓梯：第 i 階頂面 y = (i+1)*rise、z ∈ [i*run, (i+1)*run]，合併為單一 Mesh */
function createStaircase(options = {}) {
  const p = _opts(options, 'createStaircase');
  const {
    steps = 5, width = 1.0, rise = 0.16, run = 0.28, thickness = 0.08,
    bevel = 0.008, bevelSegments = 2, material = null,
  } = p;
  const n = _int(steps, 'createStaircase steps', 1);
  const W = _pos(width, 'createStaircase width');
  const R = _pos(rise, 'createStaircase rise');
  const L = _pos(run, 'createStaircase run');
  const T = _pos(thickness, 'createStaircase thickness');
  const bev = _nonNeg(bevel, 'createStaircase bevel');
  const bevSeg = _int(bevelSegments, 'createStaircase bevelSegments', 1);
  const mat = _optMaterial(material, 'createStaircase material') ?? Material.fromPreset('concrete');

  const radius = _bevelRadius(bev, W, T, L);
  const parts = [];
  const m = new Mat4();
  for (let i = 0; i < n; i++) {
    const box = createBeveledBox({ width: W, height: T, depth: L, radius, bevelSegments: bevSeg, pivot: 'center' });
    m.makeTranslation(0, (i + 1) * R - T / 2, (i + 0.5) * L);
    parts.push(transformGeometry(box, m));
  }
  const merged = mergeGeometries(parts);
  merged.name = 'staircase';
  return new Mesh(merged, mat, { name: 'staircase' });
}

// ---------- createWindowFrame ----------

/** 窗框：XY 平面（X=寬、Y=高、Z=深度置中）；合併外框 + 可選豎向 mullions + 玻璃薄片 */
function createWindowFrame(options = {}) {
  const p = _opts(options, 'createWindowFrame');
  const {
    width = 1.0, height = 1.2, frameWidth = 0.05, frameDepth = 0.08,
    bevel = 0.004, bevelSegments = 2, mullions = 0,
    frameMaterial = null, glassMaterial = null, withGlass = true,
  } = p;
  const W = _pos(width, 'createWindowFrame width');
  const H = _pos(height, 'createWindowFrame height');
  const fw = _pos(frameWidth, 'createWindowFrame frameWidth');
  const fd = _pos(frameDepth, 'createWindowFrame frameDepth');
  const bev = _nonNeg(bevel, 'createWindowFrame bevel');
  const bevSeg = _int(bevelSegments, 'createWindowFrame bevelSegments', 1);
  const mullionCount = _int(mullions, 'createWindowFrame mullions', 0);
  const useGlass = _bool(withGlass, 'createWindowFrame withGlass');
  const frameMat = _optMaterial(frameMaterial, 'createWindowFrame frameMaterial') ?? Material.fromPreset('aluminum');
  const glassMat = _optMaterial(glassMaterial, 'createWindowFrame glassMaterial');

  if (!(W > 2 * fw)) throw new Error(`PrismRT: createWindowFrame width (${W}) must be > 2 * frameWidth (${2 * fw})`);
  if (!(H > 2 * fw)) throw new Error(`PrismRT: createWindowFrame height (${H}) must be > 2 * frameWidth (${2 * fw})`);

  const innerW = W - 2 * fw;
  const innerH = H - 2 * fw;
  const group = new Group('window_frame');

  // 框條：上下橫桿全寬、左右立桿夾在其中（對接不重疊）
  const bars = [
    [0, -H / 2 + fw / 2, W, fw, fd],
    [0, H / 2 - fw / 2, W, fw, fd],
    [-W / 2 + fw / 2, 0, fw, innerH, fd],
    [W / 2 - fw / 2, 0, fw, innerH, fd],
  ];
  for (let k = 1; k <= mullionCount; k++) {
    const xk = -innerW / 2 + (k * innerW) / (mullionCount + 1);
    bars.push([xk, 0, fw, innerH, fd]);
  }
  const parts = [];
  const m = new Mat4();
  for (const [cx, cy, bw, bh, bd] of bars) {
    const box = createBeveledBox({ width: bw, height: bh, depth: bd, radius: _bevelRadius(bev, bw, bh, bd), bevelSegments: bevSeg, pivot: 'center' });
    m.makeTranslation(cx, cy, 0);
    parts.push(transformGeometry(box, m));
  }
  const barsGeo = mergeGeometries(parts);
  barsGeo.name = 'window_frame_bars';
  group.add(new Mesh(barsGeo, frameMat, { name: 'window_frame_bars' }));

  if (useGlass) {
    const paneT = Math.min(0.006, fd * 0.3);
    const paneSegs = Math.min(bevSeg, 2);
    const pane = new Mesh(
      createBeveledBox({ width: innerW, height: innerH, depth: paneT, radius: Math.min(bev, paneT * 0.25), bevelSegments: paneSegs, pivot: 'center' }),
      glassMat ?? Material.fromPreset('glass', { thickness: paneT }),
      { name: 'window_frame_glass', castShadow: false },
    );
    group.add(pane);
  }

  return group;
}

// ---------- createWallPanel ----------

/** 穿孔牆板：包裝 createHoledWall，每個圓孔在 ±Z 兩面建立 hole_<i>_front / hole_<i>_back socket */
function createWallPanel(options = {}) {
  const p = _opts(options, 'createWallPanel');
  const {
    width = 2.0, height = 2.4, thickness = 0.2, holes = [],
    bevel = 0.006, bevelSegments = 2, material = null,
  } = p;
  const W = _pos(width, 'createWallPanel width');
  const H = _pos(height, 'createWallPanel height');
  const T = _pos(thickness, 'createWallPanel thickness');
  const bev = _nonNeg(bevel, 'createWallPanel bevel');
  const bevSeg = _int(bevelSegments, 'createWallPanel bevelSegments', 1);
  if (!Array.isArray(holes)) throw new Error('PrismRT: createWallPanel holes must be an array');
  const mat = _optMaterial(material, 'createWallPanel material') ?? Material.fromPreset('concrete');

  const geo = createHoledWall({ width: W, height: H, thickness: T, holes, bevel: bev, bevelSegments: bevSeg });
  geo.name = 'wall_panel';
  const mesh = new Mesh(geo, mat, { name: 'wall_panel' });

  for (let i = 0; i < holes.length; i++) {
    const hole = holes[i];
    if (!hole || typeof hole !== 'object') continue; // createHoledWall 已先行擲錯，此處僅防禦
    const isCircle = hole.shape === undefined && typeof hole.radius === 'number' && Number.isFinite(hole.radius);
    if (!isCircle) continue;
    const hx = hole.x === undefined ? 0 : hole.x;
    const hy = hole.y === undefined ? 0 : hole.y;
    mesh.addSocket(`hole_${i}_front`, new Vec3(hx, hy, T / 2));
    mesh.addSocket(`hole_${i}_back`, new Vec3(hx, hy, -T / 2));
  }

  return mesh;
}
__exports["createPavilion"] = createPavilion;
__exports["createStaircase"] = createStaircase;
__exports["createWindowFrame"] = createWindowFrame;
__exports["createWallPanel"] = createWallPanel;

});

// ---- builders/hard_surface_builder.js ----
__def("builders/hard_surface_builder.js", function(__exports, __req) {
// PrismRT 硬表面生成器：螺絲、螺絲陣列、拉絲金屬板、玻璃器皿（對應 AGENTS.md §10 builders）

const { Vec3, Quat, Mat4, PRNG } = __req("core/math.js");
const { createLathe, createBeveledBox } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh, InstancedMesh } = __req("core/scene.js");

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min) {
  if (!Number.isInteger(value) || value < min) throw new Error(`PrismRT: ${label} must be an integer >= ${min}`);
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _optMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

/** beveledBox 倒角半徑必須嚴格小於最短邊的一半，否則內縮面退化 */
function _bevelRadius(bevel, w, h, d) {
  return Math.min(bevel, 0.45 * 0.5 * Math.min(w, h, d));
}

// ---------- createScrewGeometry ----------

/**
 * 螺絲頭 lathe 剖面（6 點 / 5 段）：底心 → 底緣(R) → 外壁 → 倒角 → 頂面 → 中央凹槽 → 凹槽中心。
 * 剖面方向使 n2 = normalize(dy, -dr) 指向實體外側；三角數 = 8*segments（兩端 r=0 各省一半）。
 */
function createScrewGeometry(options = {}) {
  const p = _opts(options, 'createScrewGeometry');
  const { headRadius = 0.012, headHeight = 0.006, segments = 20, bevel = 0.0015 } = p;
  const R = _pos(headRadius, 'createScrewGeometry headRadius');
  const H = _pos(headHeight, 'createScrewGeometry headHeight');
  const seg = _int(segments, 'createScrewGeometry segments', 3);
  const b = _nonNeg(bevel, 'createScrewGeometry bevel');
  if (!(b < Math.min(R, H))) {
    throw new Error(`PrismRT: createScrewGeometry bevel (${b}) must be < min(headRadius, headHeight) (${Math.min(R, H)})`);
  }

  const profile = [[0, 0], [R, 0]];
  if (b > 0) {
    profile.push([R, H - b]);
    profile.push([R - b, H]);
  } else {
    profile.push([R, H]);
  }
  const rimR = R - b;
  profile.push([rimR * 0.52, H]); // 頂面環寬至凹槽緣
  profile.push([0, H * 0.55]); // 凹槽中心（深 0.45*H）

  const geo = createLathe({ profile, segments: seg });
  geo.name = 'screw';
  return geo;
}

// ---------- createScrewArray ----------

/** 螺絲陣列：可選鋁底板（頂面 y=0）+ 鋼製螺絲 InstancedMesh（PRNG(seed) 決定偏轉） */
function createScrewArray(options = {}) {
  const p = _opts(options, 'createScrewArray');
  const {
    rows = 4, cols = 6, spacing = 0.12,
    headRadius = 0.012, headHeight = 0.006, segments = 20, bevel = 0.0015,
    jitterRotation = 0.25, seed = 1, scaleJitter = 0,
    material = null, baseThickness = 0.02, baseBevel = 0.004, baseMaterial = null,
    withBase = true, margin = null,
  } = p;
  const R = _int(rows, 'createScrewArray rows', 1);
  const C = _int(cols, 'createScrewArray cols', 1);
  const S = _pos(spacing, 'createScrewArray spacing');
  const HR = _pos(headRadius, 'createScrewArray headRadius');
  const HH = _pos(headHeight, 'createScrewArray headHeight');
  const seg = _int(segments, 'createScrewArray segments', 3);
  const bev = _nonNeg(bevel, 'createScrewArray bevel');
  const jitterRot = _nonNeg(jitterRotation, 'createScrewArray jitterRotation');
  const seedVal = _num(seed, 'createScrewArray seed');
  if (!Number.isInteger(seedVal)) throw new Error(`PrismRT: createScrewArray seed must be an integer (got ${seedVal})`);
  const scaleJ = _nonNeg(scaleJitter, 'createScrewArray scaleJitter');
  const baseT = _pos(baseThickness, 'createScrewArray baseThickness');
  const baseB = _nonNeg(baseBevel, 'createScrewArray baseBevel');
  const useBase = _bool(withBase, 'createScrewArray withBase');
  const mat = _optMaterial(material, 'createScrewArray material') ?? Material.fromPreset('steel');
  const baseMat = _optMaterial(baseMaterial, 'createScrewArray baseMaterial') ?? Material.fromPreset('aluminum');

  if (!(S > 2.2 * HR)) throw new Error(`PrismRT: createScrewArray spacing (${S}) must be > 2.2 * headRadius (${2.2 * HR})`);
  if (!(bev < Math.min(HR, HH))) throw new Error(`PrismRT: createScrewArray bevel (${bev}) must be < min(headRadius, headHeight) (${Math.min(HR, HH)})`);
  if (!(scaleJ < 0.5)) throw new Error(`PrismRT: createScrewArray scaleJitter (${scaleJ}) must be < 0.5`);
  const M = margin === null || margin === undefined ? Math.max(HR * 2.5, S * 0.5) : _nonNeg(margin, 'createScrewArray margin');

  const screwGeo = createScrewGeometry({ headRadius: HR, headHeight: HH, segments: seg, bevel: bev });
  const group = new Group('screw_array');

  if (useBase) {
    const baseW = (C - 1) * S + 2 * M;
    const baseD = (R - 1) * S + 2 * M;
    const base = new Mesh(
      createBeveledBox({ width: baseW, height: baseT, depth: baseD, radius: _bevelRadius(baseB, baseW, baseT, baseD), bevelSegments: 2, pivot: 'bottom' }),
      baseMat,
      { name: 'screw_array_base' },
    );
    base.position.set(0, -baseT, 0); // 頂面落在 y = 0
    group.add(base);
  }

  const im = new InstancedMesh(screwGeo, mat, R * C, { name: 'screw_array_screws' });
  const rng = new PRNG(seedVal);
  const axisY = new Vec3(0, 1, 0);
  const pos = new Vec3();
  const quat = new Quat();
  const scale = new Vec3();
  const m = new Mat4();
  const halfCols = (C - 1) / 2;
  const halfRows = (R - 1) / 2;
  let idx = 0;
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const yaw = rng.range(-jitterRot, jitterRot);
      const jitter = scaleJ > 0 ? 1 + rng.range(-scaleJ, scaleJ) : 1;
      pos.set((c - halfCols) * S, 0, (r - halfRows) * S);
      quat.setFromAxisAngle(axisY, yaw);
      scale.set(jitter, jitter, jitter);
      m.compose(pos, quat, scale);
      im.setMatrixAt(idx++, m);
    }
  }
  im.computeBounds();
  group.add(im);
  return group;
}

// ---------- createMetalPanel ----------

/** 直立拉絲金屬板：XY 平面、厚度沿 Z 置中；正面 (+Z) 以 rows×cols 網格內縮 margin 配置螺絲 */
function createMetalPanel(options = {}) {
  const p = _opts(options, 'createMetalPanel');
  const {
    width = 1.0, height = 0.7, thickness = 0.03, bevel = 0.004, bevelSegments = 3,
    rows = 3, cols = 4, margin = 0.06, withScrews = true, material = null, screwMaterial = null,
  } = p;
  const W = _pos(width, 'createMetalPanel width');
  const H = _pos(height, 'createMetalPanel height');
  const T = _pos(thickness, 'createMetalPanel thickness');
  const bev = _nonNeg(bevel, 'createMetalPanel bevel');
  const bevSeg = _int(bevelSegments, 'createMetalPanel bevelSegments', 1);
  const R = _int(rows, 'createMetalPanel rows', 1);
  const C = _int(cols, 'createMetalPanel cols', 1);
  const M = _nonNeg(margin, 'createMetalPanel margin');
  const useScrews = _bool(withScrews, 'createMetalPanel withScrews');
  const mat = _optMaterial(material, 'createMetalPanel material') ?? Material.fromPreset('brushedMetal');
  const screwMat = _optMaterial(screwMaterial, 'createMetalPanel screwMaterial') ?? Material.fromPreset('steel');

  if (!(2 * M < Math.min(W, H))) {
    throw new Error(`PrismRT: createMetalPanel margin*2 (${2 * M}) must be < min(width, height) (${Math.min(W, H)})`);
  }

  const group = new Group('metal_panel');
  const plate = new Mesh(
    createBeveledBox({ width: W, height: H, depth: T, radius: _bevelRadius(bev, W, H, T), bevelSegments: bevSeg, pivot: 'center' }),
    mat,
    { name: 'metal_panel_plate' },
  );
  group.add(plate);

  if (useScrews) {
    const im = new InstancedMesh(createScrewGeometry(), screwMat, R * C, { name: 'metal_panel_screws' });
    // 繞 X +90°：螺絲局部 +Y 軸 → 世界 +Z（板面外法向）
    const tilt = new Quat().setFromAxisAngle(new Vec3(1, 0, 0), Math.PI / 2);
    const pos = new Vec3();
    const one = new Vec3(1, 1, 1);
    const m = new Mat4();
    const xMin = -W / 2 + M, xMax = W / 2 - M;
    const yMin = -H / 2 + M, yMax = H / 2 - M;
    let idx = 0;
    for (let r = 0; r < R; r++) {
      const y = R === 1 ? 0 : yMin + (r * (yMax - yMin)) / (R - 1);
      for (let c = 0; c < C; c++) {
        const x = C === 1 ? 0 : xMin + (c * (xMax - xMin)) / (C - 1);
        pos.set(x, y, T / 2);
        m.compose(pos, tilt, one);
        im.setMatrixAt(idx++, m);
      }
    }
    im.computeBounds();
    group.add(im);
  }
  return group;
}

// ---------- createGlassware ----------

const GLASSWARE_TINTS = {
  tumbler: { attenuationColor: 0xbfe8f0, attenuationDistance: 0.04 },
  bottle: { attenuationColor: 0x2f8f5a, attenuationDistance: 0.015 },
  vase: { attenuationColor: 0xd9a24a, attenuationDistance: 0.022 },
};

function _tumblerRadius(t, R) {
  // 底部略窄、杯口最寬（微錐形）
  return R * (0.76 + 0.24 * Math.pow(t, 1.6));
}

function _bottleRadius(t, R) {
  if (t <= 0.12) {
    // 瓶底圓角過渡 0.92R → R
    const s = 0.5 - 0.5 * Math.cos(Math.PI * (t / 0.12));
    return R * (0.92 + 0.08 * s);
  }
  if (t <= 0.58) return R;
  if (t < 0.72) {
    // 肩部：0.58→0.72 平滑收至頸部 0.35R
    const s = 0.5 + 0.5 * Math.cos(Math.PI * ((t - 0.58) / 0.14));
    return R * (0.35 + 0.65 * s);
  }
  // 直筒窄頸：高 0.28*height、半徑 0.35R
  return R * 0.35;
}

function _vaseRadius(t, R) {
  if (t <= 0.42) {
    // 足部 0.58R → 腹部最寬 R
    const s = 0.5 - 0.5 * Math.cos(Math.PI * (t / 0.42));
    return R * (0.58 + 0.42 * s);
  }
  if (t <= 0.84) {
    // 收頸至 0.40R
    const s = 0.5 + 0.5 * Math.cos(Math.PI * ((t - 0.42) / 0.42));
    return R * (0.40 + 0.60 * s);
  }
  // 口部微外撇至 0.47R
  const s = 0.5 - 0.5 * Math.cos(Math.PI * ((t - 0.84) / 0.16));
  return R * (0.40 + 0.07 * s);
}

const GLASSWARE_SHAPES = {
  tumbler: {
    radiusFn: _tumblerRadius,
    samples: [0, 0.05, 0.12, 0.22, 0.35, 0.5, 0.65, 0.8, 0.9, 0.96, 1],
  },
  bottle: {
    radiusFn: _bottleRadius,
    samples: [0, 0.05, 0.12, 0.28, 0.45, 0.58, 0.6, 0.62, 0.64, 0.66, 0.68, 0.7, 0.72, 0.8, 0.88, 0.94, 1],
  },
  vase: {
    radiusFn: _vaseRadius,
    samples: [0, 0.04, 0.1, 0.18, 0.27, 0.35, 0.42, 0.49, 0.57, 0.65, 0.73, 0.8, 0.84, 0.88, 0.93, 0.97, 1],
  },
};

/** 由外輪廓半徑函式建構封閉殼剖面：外底心 → 外壁 → 口緣 → 內壁 → 內底心（壁厚 wall，底部厚 wall） */
function _buildVesselProfile(shape, R, H, wall) {
  const { radiusFn, samples } = shape;
  const outer = samples.map((t) => [radiusFn(t, R), t * H]);
  const topR = outer[outer.length - 1][0];
  const profile = [[0, 0]];
  for (const pt of outer) profile.push(pt);
  profile.push([topR - wall, H]); // 口緣：外緣 → 內緣
  const eps = H * 1e-6;
  for (let i = outer.length - 2; i >= 0; i--) {
    const y = outer[i][1];
    if (y > wall + eps) profile.push([outer[i][0] - wall, y]);
  }
  profile.push([radiusFn(wall / H, R) - wall, wall]); // 內底角落
  profile.push([0, wall]); // 內底中心
  return profile;
}

/** 吸收玻璃器皿：tumbler（淡青）/ bottle（深綠）/ vase（琥珀），封閉內外壁 lathe，底部 y=0、口部 y=height */
function createGlassware(options = {}) {
  const p = _opts(options, 'createGlassware');
  const { type = 'tumbler', height = 0.16, radius = 0.04, wall = 0.004, segments = 48, material = null } = p;
  if (type !== 'tumbler' && type !== 'bottle' && type !== 'vase') {
    throw new Error(`PrismRT: createGlassware type must be "tumbler", "bottle" or "vase" (got "${String(type)}")`);
  }
  const H = _pos(height, 'createGlassware height');
  const R = _pos(radius, 'createGlassware radius');
  const W = _pos(wall, 'createGlassware wall');
  const seg = _int(segments, 'createGlassware segments', 3);
  const mat = _optMaterial(material, 'createGlassware material');
  if (!(W < R * 0.3)) throw new Error(`PrismRT: createGlassware wall (${W}) must be < 0.3 * radius (${R * 0.3})`);
  if (!(W < H * 0.5)) throw new Error(`PrismRT: createGlassware wall (${W}) must be < 0.5 * height (${H * 0.5})`);

  const shape = GLASSWARE_SHAPES[type];
  const profile = _buildVesselProfile(shape, R, H, W);
  const geo = createLathe({ profile, segments: seg });
  geo.name = 'glassware';

  const tint = GLASSWARE_TINTS[type];
  const glassMat = mat ?? Material.fromPreset('glass', {
    thickness: W * 2,
    attenuationColor: tint.attenuationColor,
    attenuationDistance: tint.attenuationDistance,
    roughness: 0.02,
  });
  return new Mesh(geo, glassMat, { name: `glassware_${type}`, castShadow: false });
}
__exports["createScrewGeometry"] = createScrewGeometry;
__exports["createScrewArray"] = createScrewArray;
__exports["createMetalPanel"] = createMetalPanel;
__exports["createGlassware"] = createGlassware;

});

// ---- builders/botany_builder.js ----
__def("builders/botany_builder.js", function(__exports, __req) {
// PrismRT 植物建構器：8 三角 3D 葉片、程序化分枝樹（連續主幹 + 葉片/葉柄 GPU instancing）、櫻花樹與葉叢
// 與 AGENTS.md §10 builders → botany_builder.js 對應

const { Vec3, Quat, Mat4, PRNG, computeNormals } = __req("core/math.js");
const { Geometry, createSweep, createCylinder, mergeGeometries } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh, InstancedMesh } = __req("core/scene.js");

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const UP = new Vec3(0, 1, 0);
const MAX_TREE_LEAVES = 20000;
const MAX_SAKURA_BLOSSOMS = 40000;
const MAX_CLUSTER_LEAVES = 5000;
const MAX_BARK_TRIANGLES = 80000;
const PETIOLE_SEGMENTS = 5;
const LEAF_MIN_SCALE = 0.75;
const LEAF_MAX_SCALE = 1.25;
// 主幹單一連續 sweep：下段（根→分叉）8 段 + 上段（主梢）6 段；僅首尾端蓋
const TRUNK_LOWER_SEGMENTS = 8;
const TRUNK_UPPER_SEGMENTS = 6;
const TRUNK_VERTICAL_FRACTION = 0.25;
const TRUNK_TIP_TAPER = 0.55;   // 主梢末端半徑 / 分叉處半徑
const BRANCH_TAPER = 0.55;      // 枝條末端半徑 / 起點半徑
const BRANCH_INSET = 1.0;       // 枝條基部沿母枝方向內縮的母枝半徑倍數（端蓋完全埋入母枝內部）

// ---------- 參數驗證與通用助手 ----------

function _requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`PrismRT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _ratio(value, label) {
  const v = _num(value, label);
  if (v < 0 || v > 1) throw new Error(`PrismRT: ${label} must be in [0, 1]`);
  return v;
}

function _unitInterval(value, label) {
  const v = _num(value, label);
  if (!(v > 0) || v > 1) throw new Error(`PrismRT: ${label} must be in (0, 1]`);
  return v;
}

/** undefined/null → null（呼叫端改用預設材質）；提供值時必須是 Material */
function _optionalMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

/** 接受 Vec3 或 [x, y, z]，回傳正規化後的新 Vec3（零向量大聲失敗） */
function _normalizeDirection(value, label) {
  let x, y, z;
  if (value instanceof Vec3) {
    x = value.x; y = value.y; z = value.z;
  } else if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length !== 3) throw new Error(`PrismRT: ${label} must have exactly 3 components`);
    x = value[0]; y = value[1]; z = value[2];
  } else if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    x = value.x; y = value.y; z = value.z;
  } else {
    throw new Error(`PrismRT: ${label} must be a Vec3 or [x, y, z]`);
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`PrismRT: ${label} must have finite numeric x, y, z`);
  }
  const l = Math.hypot(x, y, z);
  if (!(l > 1e-9)) throw new Error(`PrismRT: ${label} must be non-zero`);
  return new Vec3(x / l, y / l, z / l);
}

// ---------- createLeafGeometry ----------

const LEAF_ROW_T1 = Math.pow(0.5, 4 / 3); // ≈ 0.39685：寬度剖面極大位置（落在葉長 35–45%）
const LEAF_ROW_T2 = 0.74;

/**
 * 3D 葉片幾何（恰好 8 個三角形、9 個頂點）：
 * 葉柄基部在原點、葉長沿 +Y、葉寬沿 ±X、葉面法線大致 +Z。
 * 拓撲：基部列 → 最寬列 → 下段左右兩點 → 共用葉尖（主脈在 x=0，M0→M1→Tip）。
 * V 形折疊：z -= fold·|x|；縱向垂墜：z -= droop·length·(t² + 0.35·t⁴)（葉尖多捲一些）。
 */
function createLeafGeometry(params = {}) {
  _requireObject(params, 'createLeafGeometry');
  const { length = 0.11, width = 0.055, fold = 0.22, droop = 0.18 } = params;
  const L = _pos(length, 'createLeafGeometry length');
  const W = _pos(width, 'createLeafGeometry width');
  const F = _nonNeg(fold, 'createLeafGeometry fold');
  const D = _nonNeg(droop, 'createLeafGeometry droop');

  // 披針形半寬剖面：t=0 窄（0.18 半寬），t=t1 最寬（恰為 1.0），t→1 收尖
  const halfWidth = (t) => 0.5 * W * (0.18 + 0.82 * Math.sin(Math.PI * Math.pow(t, 0.75)));
  const droopZ = (t) => -D * L * (t * t + 0.35 * t * t * t * t);

  const P = [], U = [];
  const pushVertex = (x, t, u) => {
    P.push(x, t * L, -F * Math.abs(x) + droopZ(t));
    U.push(u, t);
  };
  const h0 = halfWidth(0), h1 = halfWidth(LEAF_ROW_T1), h2 = halfWidth(LEAF_ROW_T2);
  // 0..2 基部列（左/主脈/右）、3..5 最寬列、6..7 下段左右、8 共用葉尖
  pushVertex(-h0, 0, 0); pushVertex(0, 0, 0.5); pushVertex(h0, 0, 1);
  pushVertex(-h1, LEAF_ROW_T1, 0); pushVertex(0, LEAF_ROW_T1, 0.5); pushVertex(h1, LEAF_ROW_T1, 1);
  pushVertex(-h2, LEAF_ROW_T2, 0); pushVertex(h2, LEAF_ROW_T2, 1);
  pushVertex(0, 1, 0.5);

  // 全部三角形 XY 投影為正（+Z 纏繞）、無重疊無退化：上半 4 個 + 下半外側 2 個 + 葉尖菱形 2 個
  const indices = new Uint32Array([
    0, 1, 4, 0, 4, 3, // 左半 基部→最寬
    1, 2, 5, 1, 5, 4, // 右半 基部→最寬
    3, 4, 6,          // 左下外側
    4, 5, 7,          // 右下外側
    4, 8, 6,          // 左葉尖
    4, 7, 8,          // 右葉尖
  ]);
  const positions = new Float32Array(P);
  const uvs = new Float32Array(U);
  // 平滑法線（面積加權）；XY 投影正向保證 nz > 0
  const normals = computeNormals(positions, indices);
  const g = new Geometry({ positions, normals, uvs, indices, name: 'leaf' });
  g.ensureAttributes();
  g.computeBounds();
  return g;
}

// ---------- 葉片/葉柄實例化助手 ----------

const _frameMat = new Mat4();

/**
 * 由 +Y 方向 yDir 與參考向量 refHint 建立右手正交基底（X × Y = Z）：
 * Z = normalize(refHint − (refHint·yDir)·yDir)，再繞 yDir 滾轉 roll；X = yDir × Z。
 * 基底寫入 _frameMat 並輸出四元數與（可選）X/Z 軸。
 */
function _makeFrame(yDir, refHint, roll, outQuat, outX, outZ) {
  const d = refHint.x * yDir.x + refHint.y * yDir.y + refHint.z * yDir.z;
  let zx = refHint.x - yDir.x * d;
  let zy = refHint.y - yDir.y * d;
  let zz = refHint.z - yDir.z * d;
  let zl = Math.hypot(zx, zy, zz);
  if (!(zl > 1e-8)) {
    // 退化：取 yDir × 參考軸
    const ax = Math.abs(yDir.y) < 0.9 ? 0 : 1;
    const ay = ax === 0 ? 1 : 0;
    zx = yDir.y * 0 - yDir.z * ay;
    zy = yDir.z * ax - yDir.x * 0;
    zz = yDir.x * ay - yDir.y * ax;
    zl = Math.hypot(zx, zy, zz);
    if (!(zl > 1e-8)) { zx = 0; zy = 0; zz = 1; zl = 1; } // 不會發生於單位 yDir，僅作數值保險
  }
  zx /= zl; zy /= zl; zz /= zl;
  let xx = yDir.y * zz - yDir.z * zy;
  let xy = yDir.z * zx - yDir.x * zz;
  let xz = yDir.x * zy - yDir.y * zx;
  if (roll !== 0) {
    // 繞 Y 軸滾轉：Z' = Z·cos + X·sin、X' = X·cos − Z·sin
    const c = Math.cos(roll), s = Math.sin(roll);
    const nzx = zx * c + xx * s, nzy = zy * c + xy * s, nzz = zz * c + xz * s;
    const nxx = xx * c - zx * s, nxy = xy * c - zy * s, nxz = xz * c - zz * s;
    zx = nzx; zy = nzy; zz = nzz; xx = nxx; xy = nxy; xz = nxz;
  }
  const e = _frameMat.elements;
  e[0] = xx; e[1] = xy; e[2] = xz; e[3] = 0;
  e[4] = yDir.x; e[5] = yDir.y; e[6] = yDir.z; e[7] = 0;
  e[8] = zx; e[9] = zy; e[10] = zz; e[11] = 0;
  e[12] = 0; e[13] = 0; e[14] = 0; e[15] = 1;
  outQuat.setFromRotationMatrix(_frameMat).normalize();
  if (outX) outX.set(xx, xy, xz);
  if (outZ) outZ.set(zx, zy, zz);
}

/** 以 dir 為軸建立垂直正交框（side、up 皆單位向量且垂直 dir） */
function _perpFrame(dir) {
  const ref = Math.abs(dir.y) > 0.92 ? new Vec3(1, 0, 0) : UP;
  const side = new Vec3().crossVectors(ref, dir).normalize();
  const up = new Vec3().crossVectors(dir, side).normalize();
  return { side, up };
}

/** 沿節點折線取樣（u ∈ [0,1]）：位置、單位切線、線性內插半徑 */
function _samplePolyline(node, u) {
  const path = node.path, radii = node.radii;
  const segs = path.length - 1;
  const f = Math.min(Math.max(u, 0), 1) * segs;
  const i = Math.min(Math.floor(f), segs - 1);
  const w = f - i;
  const a = path[i], b = path[i + 1];
  const tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z;
  const tl = Math.hypot(tx, ty, tz);
  return {
    pos: new Vec3(a.x + tx * w, a.y + ty * w, a.z + tz * w),
    dir: new Vec3(tx / tl, ty / tl, tz / tl),
    radius: radii[i] + (radii[i + 1] - radii[i]) * w,
  };
}

// ---------- 逐葉 seed 分類（與 procedural.wgsl procLeaf 一致，f32 精度）----------

// procLeaf：h3 < 0.045 → 黃葉；否則 h1 < 0.45 → 暗橄欖內葉；其餘 → 亮綠外葉。
// 以下門檻在 shader 門檻內側留安全邊際，並避開 fract 0/1 接縫：種子越大，f32 乘積的 ULP 越粗
// （seed≈65536 時約 0.004），常數先轉 f32 或留 double 的實作可能在接縫處翻轉分類。
const SEED_HASH_K1 = 0.6180339887;
const SEED_HASH_K2 = 0.7548776662;
const SEED_HASH_K3 = 0.5698402910;
const YELLOW_H3_MIN = 0.008; // 避開 fract 接縫 0/1
const YELLOW_H3_MAX = 0.030; // shader < 0.045
const SAFE_H3_MIN = 0.06;    // shader 黃葉門檻 0.045 + 邊際
const SAFE_H3_MAX = 0.97;    // 避開 fract 接縫
const INNER_H1_MIN = 0.06;
const INNER_H1_MAX = 0.40;   // shader < 0.45
const BRIGHT_H1_MIN = 0.52;  // shader else（h1 ≥ 0.45）
const BRIGHT_H1_MAX = 0.96;  // 避開 fract 接縫

const _seedPools = { yellow: { list: [], next: 1 }, inner: { list: [], next: 1 }, bright: { list: [], next: 1 } };

function _fractF32(x) {
  const f = Math.fround(x);
  return f - Math.floor(f);
}

/** 與 WGSL 相同的 f32 乘法 + fract：fract(f32(seed) * f32(k)) */
function _seedHash(seed, k) {
  return _fractF32(Math.fround(seed) * Math.fround(k));
}

/** 回傳 'yellow' | 'inner' | 'bright'；落在安全邊際/接縫緩衝區者回 null（不採用） */
function _classifySeed(seed) {
  const h1 = _seedHash(seed, SEED_HASH_K1);
  const h3 = _seedHash(seed, SEED_HASH_K3);
  if (h3 >= YELLOW_H3_MIN && h3 < YELLOW_H3_MAX) return 'yellow';
  if (h3 < SAFE_H3_MIN || h3 > SAFE_H3_MAX) return null;
  if (h1 >= INNER_H1_MIN && h1 < INNER_H1_MAX) return 'inner';
  if (h1 > BRIGHT_H1_MIN && h1 < BRIGHT_H1_MAX) return 'bright';
  return null;
}

/** 自 1 起搜尋並快取各類別唯一 seed；回傳清單（至少 count 個元素，取前 count 個使用） */
function _seedPool(kind, count) {
  const entry = _seedPools[kind];
  while (entry.list.length < count) {
    const seed = entry.next++;
    if (seed > 0x7fffffff) throw new Error(`PrismRT: seed pool "${kind}" exhausted`); // 實務上不可能（≤ 20000 片葉）
    if (_classifySeed(seed) === kind) entry.list.push(seed);
  }
  return entry.list;
}

/**
 * 依曝光分數（高→低）分配葉片 seed：最受光者亮綠、其後內層暗橄欖、最低者黃葉。
 * 同分以原始索引決勝，確保決定性。
 */
function _assignSeeds(leaves, scores, innerRatio, yellowRatio) {
  const n = scores.length;
  const yellowCount = Math.round(n * yellowRatio);
  let innerCount = Math.round(n * innerRatio);
  if (yellowCount + innerCount > n) innerCount = n - yellowCount; // 僅在比例和恰為 1 的四捨五入邊界發生
  const brightCount = n - yellowCount - innerCount;
  const order = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => (scores[b] - scores[a]) || (a - b));
  const brightPool = _seedPool('bright', brightCount);
  const innerPool = _seedPool('inner', innerCount);
  const yellowPool = _seedPool('yellow', yellowCount);
  const seeds = new Array(n);
  for (let r = 0; r < n; r++) {
    const idx = order[r];
    if (r < brightCount) seeds[idx] = brightPool[r];
    else if (r < brightCount + innerCount) seeds[idx] = innerPool[r - brightCount];
    else seeds[idx] = yellowPool[r - brightCount - innerCount];
  }
  leaves.setSeeds(seeds);
  return seeds;
}

const SEED_MOD = 2147483647; // 2^31 - 1（質數）
const SEED_STEP = 1103515245; // 與 SEED_MOD 互質的步進，使相鄰實例 seed 均勻分散

/** 產生 count 個唯一且 ≥ 1 的決定性 seed（mod 質數等差數列；count < SEED_MOD 時保證不重複） */
function _uniqueSeeds(count, salt) {
  const seeds = new Array(count);
  let s = (salt >>> 0) % SEED_MOD;
  for (let i = 0; i < count; i++) {
    s = (s + SEED_STEP) % SEED_MOD;
    seeds[i] = s === 0 ? SEED_MOD : s;
  }
  return seeds;
}

function _defaultBarkMaterial() {
  return Material.fromPreset('wood', { color: 0x5a4634, roughness: 0.85 });
}

function _defaultPetioleMaterial() {
  return Material.fromPreset('wood', { color: 0x4d6b2f, roughness: 0.7, procedural: 'none' });
}

function _defaultSakuraPetioleMaterial() {
  return Material.fromPreset('wood', { color: 0x6a4c3c, roughness: 0.7, procedural: 'none' });
}

function _createPetioleGeometry(petioleRadius, petioleTaper) {
  const geo = createCylinder({
    radiusTop: petioleRadius * petioleTaper,
    radiusBottom: petioleRadius,
    height: 1,
    radialSegments: PETIOLE_SEGMENTS,
    heightSegments: 1,
  });
  geo.name = 'petiole';
  return geo;
}

// ---------- 樹幹/枝條骨架與樹皮 ----------

function _assertBarkBudget(label, levels, branchesPerLevel, radialSegments) {
  let maxBranches = 0, cap = 1;
  for (let d = 1; d <= levels; d++) {
    cap *= (branchesPerLevel + 1);
    maxBranches += cap;
    if (maxBranches > 1e7) break;
  }
  // 主幹單一連續 sweep：(2·(下段+上段)+2)·R 三角；每根枝條 2 段 + 2 端蓋 = 6R 三角
  const trunkTris = (2 * (TRUNK_LOWER_SEGMENTS + TRUNK_UPPER_SEGMENTS) + 2) * radialSegments;
  const maxBarkTris = trunkTris + maxBranches * 6 * radialSegments;
  if (maxBarkTris > MAX_BARK_TRIANGLES) {
    throw new Error(
      `PrismRT: ${label} branching (levels=${levels}, branchesPerLevel=${branchesPerLevel}, radialSegments=${radialSegments}) may produce up to ${maxBarkTris} bark triangles ` +
      `(budget ${MAX_BARK_TRIANGLES}); reduce levels, branchesPerLevel or radialSegments`,
    );
  }
}

/**
 * 生成樹木骨架並縮放至目標高度：
 * - 主幹為單一連續路徑（下段 8 段微彎 + 主梢上段 6 段，共 15 個取樣點），半徑沿路徑由 trunkRadius 平滑單調錐度遞減
 *   （分叉處半徑 = 0.8·trunkRadius·radDecay，主梢末端 = 分叉處 × 0.55）；中途不切段、不加端蓋。
 * - 各級枝條為 2 段折線 sweep，基部沿母枝方向內縮一個母枝半徑（BRANCH_INSET），起點環與端蓋完全埋入母枝內部，
 *   分枝自然穿出母枝表面，接縫不再有外露端蓋或半徑階差。
 * - 最末級枝條收集於 terminalTwigs（levels = 1 時另含主梢上段 node，供葉片附著）。
 */
function _buildSkeleton({ seed, H, trunkR, LV, BPL, lenDecay, radDecay, angle, spread, foliageLift, fixedTrunkChildren = null }) {
  const rng = new PRNG(seed);
  const trunkLen = 0.42 * H; // 主幹下段名義長度（根 → 第一分叉）
  const L1 = 0.28 * H;       // 一級枝名義長度

  // ---- 主幹下段：1/4 前保持垂直使基部環落在 y=0 平面，之後才逐漸傾斜/彎曲 ----
  const leanAngle = rng.range(0.04, 0.10);
  const leanAz = rng.range(0, Math.PI * 2);
  const bendAz = leanAz + rng.range(Math.PI * 0.5, Math.PI * 1.5);
  const leanMax = Math.sin(leanAngle) * trunkLen;
  const curveAmp = rng.range(0.02, 0.05) * trunkLen;
  const lowerPath = [];
  for (let i = 0; i <= TRUNK_LOWER_SEGMENTS; i++) {
    const t = i / TRUNK_LOWER_SEGMENTS;
    const s = Math.max(0, (t - TRUNK_VERTICAL_FRACTION) / (1 - TRUNK_VERTICAL_FRACTION));
    const lateral = leanMax * Math.pow(s, 1.5);
    const bend = curveAmp * Math.sin(Math.PI * s);
    lowerPath.push(new Vec3(
      lateral * Math.cos(leanAz) + bend * Math.cos(bendAz),
      trunkLen * t,
      lateral * Math.sin(leanAz) + bend * Math.sin(bendAz),
    ));
  }
  // 半徑剖面（平滑單調）：根 trunkR → 分叉處 rJunction
  const rJunction = trunkR * 0.8 * radDecay;
  const lowerRadii = new Array(lowerPath.length);
  for (let i = 0; i < lowerPath.length; i++) {
    const t = i / TRUNK_LOWER_SEGMENTS;
    lowerRadii[i] = trunkR + (rJunction - trunkR) * Math.pow(t, 0.92);
  }
  const lowerNode = { depth: 0, az: 0, path: lowerPath, radii: lowerRadii };

  const branchNodes = [];
  const terminalTwigs = [];

  const spawnBranch = (sample, childDepth, az, lenBase) => {
    const theta = angle * rng.range(0.8, 1.2);
    const frame = _perpFrame(sample.dir);
    const scalePerp = Math.sin(theta);
    const ca = Math.cos(az) * scalePerp, sa = Math.sin(az) * scalePerp;
    const pdx = frame.side.x * ca + frame.up.x * sa;
    const pdy = frame.side.y * ca + frame.up.y * sa;
    const pdz = frame.side.z * ca + frame.up.z * sa;
    const cosT = Math.cos(theta);
    // 向光性：越外側越上揚
    const upBias = 0.06 + 0.06 * (childDepth - 1);
    const dir = new Vec3(
      sample.dir.x * cosT + pdx,
      sample.dir.y * cosT + pdy + upBias,
      sample.dir.z * cosT + pdz,
    ).normalize();
    // 第二段略向上彎曲 + 少量隨機
    const dir1 = new Vec3(
      dir.x + rng.range(-0.12, 0.12),
      dir.y + 0.12,
      dir.z + rng.range(-0.12, 0.12),
    ).normalize();
    const len = lenBase * rng.range(0.82, 1.15);
    const rStart = sample.radius * radDecay;
    const rEnd = rStart * BRANCH_TAPER;
    // 基部沿母枝方向內縮一個母枝半徑：rStart < 母枝半徑，起點環與端蓋整個落在母枝木質內部
    const p0 = sample.pos.clone().addScaledVector(sample.dir, -sample.radius * BRANCH_INSET);
    const p1 = p0.clone().addScaledVector(dir, len * 0.5);
    const p2 = p1.clone().addScaledVector(dir1, len * 0.5);
    const node = {
      depth: childDepth,
      az,
      path: [p0, p1, p2],
      radii: [rStart, (rStart + rEnd) * 0.5, rEnd],
    };
    branchNodes.push(node);
    if (childDepth === LV) terminalTwigs.push(node);
    else spawnChildren(node, childDepth, len);
  };

  const spawnChildren = (parent, parentDepth, parentLen) => {
    if (parentDepth >= LV) return;
    const childDepth = parentDepth + 1;
    const n = 2 + rng.int(BPL);
    const azBase = rng.range(0, Math.PI * 2);
    for (let k = 0; k < n; k++) {
      const u = 0.40 + 0.60 * ((k + rng.range(0.25, 0.75)) / n);
      const sample = _samplePolyline(parent, u);
      const az = parent.az + GOLDEN_ANGLE * (k + 1) + rng.range(-0.35, 0.35);
      spawnBranch(sample, childDepth, az, parentLen * lenDecay);
    }
  };

  // ---- 主幹下段子枝（深度 1）：沿中上段依序上升；最後一枝為主梢 ----
  // fixedTrunkChildren（櫻花樹）固定用 BPL+1 個主枝槽位（BPL 根下段主枝 + 主梢），確保四面樹冠均衡
  const n0 = fixedTrunkChildren ?? (2 + rng.int(BPL));
  const azBaseTrunk = rng.range(0, Math.PI * 2);
  for (let k = 0; k < n0 - 1; k++) {
    const u = 0.38 + 0.50 * ((k + rng.range(0.2, 0.8)) / (n0 - 1));
    const sample = _samplePolyline(lowerNode, u);
    const az = azBaseTrunk + (k / n0) * Math.PI * 2 + rng.range(-0.3, 0.3);
    spawnBranch(sample, 1, az, L1);
  }

  // ---- 主梢：延續主幹為同一條連續漸細 sweep 的上段（無獨立端蓋接縫）----
  const topSample = _samplePolyline(lowerNode, 1.0);
  const trunkTop = lowerPath[lowerPath.length - 1];
  const leaderAz = azBaseTrunk + ((n0 - 1) / n0) * Math.PI * 2 + rng.range(-0.3, 0.3);
  const leaderTheta = angle * rng.range(0.8, 1.2);
  let upperNode;
  {
    const frame = _perpFrame(topSample.dir);
    const scalePerp = Math.sin(leaderTheta);
    const ca = Math.cos(leaderAz) * scalePerp, sa = Math.sin(leaderAz) * scalePerp;
    const pdx = frame.side.x * ca + frame.up.x * sa;
    const pdy = frame.side.y * ca + frame.up.y * sa;
    const pdz = frame.side.z * ca + frame.up.z * sa;
    const cosT = Math.cos(leaderTheta);
    const leaderDir = new Vec3(
      topSample.dir.x * cosT + pdx,
      topSample.dir.y * cosT + pdy + 0.38,
      topSample.dir.z * cosT + pdz,
    ).normalize();
    const leaderDir1 = new Vec3(
      leaderDir.x + rng.range(-0.12, 0.12),
      leaderDir.y + 0.12,
      leaderDir.z + rng.range(-0.12, 0.12),
    ).normalize();
    const leaderLen = L1 * rng.range(0.82, 1.15);
    // 上段路徑取樣同一折線：前半 leaderDir、後半 leaderDir1（與舊版主梢中心線一致）
    const upperPath = [trunkTop];
    const halfLen = leaderLen * 0.5;
    for (let j = 1; j <= TRUNK_UPPER_SEGMENTS; j++) {
      const t = j / TRUNK_UPPER_SEGMENTS;
      if (t <= 0.5) {
        upperPath.push(trunkTop.clone().addScaledVector(leaderDir, leaderLen * t));
      } else {
        upperPath.push(trunkTop.clone().addScaledVector(leaderDir, halfLen).addScaledVector(leaderDir1, leaderLen * (t - 0.5)));
      }
    }
    // 上段半徑自 rJunction 連續錐度至 rJunction·TRUNK_TIP_TAPER（與下段末端同值，無階差）
    const upperRadii = new Array(upperPath.length);
    for (let j = 0; j < upperPath.length; j++) {
      const s = j / TRUNK_UPPER_SEGMENTS;
      upperRadii[j] = rJunction * (1 - (1 - TRUNK_TIP_TAPER) * s);
    }
    upperNode = { depth: 1, az: leaderAz, path: upperPath, radii: upperRadii };
    // 主梢上的子枝（深度 2 起），子樹結構與舊版主梢枝相同
    spawnChildren(upperNode, 1, leaderLen);
    if (LV === 1) terminalTwigs.push(upperNode);
  }

  // 合併主幹路徑（下段 + 上段；upperNode.path[0] 與 lowerPath 末端共用同一 Vec3）
  const trunkPath = lowerPath.concat(upperNode.path.slice(1));
  const trunkRadii = lowerRadii.concat(upperNode.radii.slice(1));

  // ---- 骨架縮放：XZ 乘 crownSpread；Y 縮至樹冠頂目標（葉片延伸後總高 ≈ height）----
  let rawMaxY = 0;
  for (let i = 0; i < trunkPath.length; i++) if (trunkPath[i].y > rawMaxY) rawMaxY = trunkPath[i].y;
  for (let i = 0; i < branchNodes.length; i++) {
    const path = branchNodes[i].path;
    for (let j = 0; j < path.length; j++) if (path[j].y > rawMaxY) rawMaxY = path[j].y;
  }
  const barkTopTarget = Math.max(H - foliageLift, 0.9 * H);
  const kY = barkTopTarget / rawMaxY;
  for (let i = 0; i < trunkPath.length; i++) {
    const p = trunkPath[i];
    p.x *= spread; p.y *= kY; p.z *= spread;
  }
  for (let i = 0; i < branchNodes.length; i++) {
    const path = branchNodes[i].path;
    for (let j = 0; j < path.length; j++) {
      const p = path[j];
      p.x *= spread; p.y *= kY; p.z *= spread;
    }
  }
  return { rng, trunkPath, trunkRadii, branchNodes, terminalTwigs, upperNode, kY };
}

/** 主幹（單一 sweep）+ 全部枝條 sweep 合併為單一樹皮幾何 */
function _buildBarkGeometry(trunkPath, trunkRadii, branchNodes, radialSegments) {
  const parts = [createSweep({ path: trunkPath, radius: trunkRadii, radialSegments, closed: false, capStart: true, capEnd: true })];
  for (let i = 0; i < branchNodes.length; i++) {
    const b = branchNodes[i];
    parts.push(createSweep({ path: b.path, radius: b.radii, radialSegments, closed: false, capStart: true, capEnd: true }));
  }
  return mergeGeometries(parts);
}

// ---------- 葉片/花瓣實例化（createTree 與 createSakuraTree 共用）----------

const _treeM = new Mat4();
const _treeMid = new Vec3();
const _treeScale = new Vec3();
const _treeQLeaf = new Quat();
const _treeQPet = new Quat();
const _treeXLeaf = new Vec3();
const _treeZLeaf = new Vec3();
const _treeXPet = new Vec3();
const _treeZPet = new Vec3();

const LEAF_STYLE = Object.freeze({
  uMin: 0.30, uSpan: 0.70,
  dirOut: 0.40, dirUp: 0.32, dirSun: 0.32, dirBranch: 0.22, dirJitter: 0.55,
  upDir: 0.78, upLift: 0.10, upOut: 0.24, upSun: 0.10, upJitter: 0.30,
  nOut: 0.50, nLift: 0.60, nSun: 0.22, nJitter: 0.26,
  roll: 0.45, scaleMin: LEAF_MIN_SCALE, scaleMax: LEAF_MAX_SCALE,
});

const BLOSSOM_STYLE = Object.freeze({
  uMin: 0.25, uSpan: 0.75,
  dirOut: 0.45, dirUp: 0.30, dirSun: 0.26, dirBranch: 0.20, dirJitter: 0.55,
  upDir: 0.75, upLift: 0.10, upOut: 0.26, upSun: 0.10, upJitter: 0.30,
  nOut: 0.52, nLift: 0.58, nSun: 0.20, nJitter: 0.26,
  roll: 0.65, scaleMin: LEAF_MIN_SCALE, scaleMax: LEAF_MAX_SCALE,
});

/**
 * 於節點折線池上依長度加權散佈 count 片葉片/花瓣：每片含葉柄（attach → base）、
 * 葉片矩陣（+Y 沿生長方向、+Z 約朝外/上、隨機滾轉與縮放 0.75–1.25），葉柄與葉片共用 wind 旗標。
 * 回傳 { leaves, petioles, bases, jitters, crownCenter }。
 */
function _placeFoliage(cfg) {
  const { rng, nodes, count, leafGeo, leafMat, petioleGeo, petioleMat, petLen, sunN, style, leafName, petioleName } = cfg;
  const doWind = cfg.wind;
  if (!Array.isArray(nodes) || nodes.length === 0) throw new Error('PrismRT: foliage attachment pool is empty');
  const leaves = new InstancedMesh(leafGeo, leafMat, count, { name: leafName, wind: doWind });
  const petioles = new InstancedMesh(petioleGeo, petioleMat, count, { name: petioleName, wind: doWind });

  // 節點權重：依折線長度加權；樹冠中心 = 節點點雲 AABB 中心
  const cum = new Array(nodes.length);
  let total = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let ni = 0; ni < nodes.length; ni++) {
    const path = nodes[ni].path;
    let len = 0;
    for (let j = 0; j < path.length; j++) {
      const p = path[j];
      if (j > 0) len += p.distanceTo(path[j - 1]);
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
    total += len;
    cum[ni] = total;
  }
  if (!(total > 0)) throw new Error('PrismRT: foliage attachment nodes have zero total length');
  const nNodes = nodes.length;
  const crownCenter = new Vec3((minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5);

  const bases = new Array(count);
  const jitters = new Array(count);
  const out = new Vec3(), dirLeaf = new Vec3(), leafUp = new Vec3(), nRef = new Vec3();
  for (let i = 0; i < count; i++) {
    // 1) 選定節點上的附著點（u 偏向枝條外段）
    const pick = rng.next() * total;
    let lo = 0, hi = nNodes - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < pick) lo = mid + 1; else hi = mid;
    }
    const node = nodes[lo];
    const u = style.uMin + style.uSpan * Math.sqrt(rng.next());
    const s = _samplePolyline(node, u);
    const attach = s.pos;
    out.copy(attach).sub(crownCenter);
    if (out.lengthSq() < 1e-12) out.copy(UP); else out.normalize();

    // 2) 葉柄方向：朝外 + 向上 + 朝太陽 + 沿枝條 + 隨機
    const jit = rng.unitVec3();
    dirLeaf.set(
      out.x * style.dirOut + sunN.x * style.dirSun + s.dir.x * style.dirBranch + jit.x * style.dirJitter,
      out.y * style.dirOut + style.dirUp + sunN.y * style.dirSun + s.dir.y * style.dirBranch + jit.y * style.dirJitter,
      out.z * style.dirOut + sunN.z * style.dirSun + s.dir.z * style.dirBranch + jit.z * style.dirJitter,
    ).normalize();
    const base = attach.clone().addScaledVector(dirLeaf, petLen);

    // 3) 葉片/花瓣朝向：+Y 沿生長方向，+Z（法線）大致朝外/上 + 擾動 + 滾轉
    const jit2 = rng.unitVec3();
    leafUp.set(
      dirLeaf.x * style.upDir + out.x * style.upOut + sunN.x * style.upSun + jit2.x * style.upJitter,
      dirLeaf.y * style.upDir + style.upLift + out.y * style.upOut + sunN.y * style.upSun + jit2.y * style.upJitter,
      dirLeaf.z * style.upDir + out.z * style.upOut + sunN.z * style.upSun + jit2.z * style.upJitter,
    ).normalize();
    const jit3 = rng.unitVec3();
    nRef.set(
      out.x * style.nOut + sunN.x * style.nSun + jit3.x * style.nJitter,
      out.y * style.nOut + style.nLift + sunN.y * style.nSun + jit3.y * style.nJitter,
      out.z * style.nOut + sunN.z * style.nSun + jit3.z * style.nJitter,
    );
    _makeFrame(leafUp, nRef, rng.range(-style.roll, style.roll), _treeQLeaf, _treeXLeaf, _treeZLeaf);
    const sc = rng.range(style.scaleMin, style.scaleMax);
    _treeM.compose(base, _treeQLeaf, _treeScale.set(sc, sc, sc));
    leaves.setMatrixAt(i, _treeM);

    // 4) 葉柄：attach（底）→ base（頂）；X/Z 軸沿用葉片基底，使風擺方向一致
    _makeFrame(dirLeaf, _treeZLeaf, 0, _treeQPet, _treeXPet, _treeZPet);
    _treeMid.addVectors(attach, base).scale(0.5);
    _treeM.compose(_treeMid, _treeQPet, _treeScale.set(1, petLen, 1));
    petioles.setMatrixAt(i, _treeM);

    bases[i] = base;
    jitters[i] = rng.range(-0.3, 0.3);
  }
  return { leaves, petioles, bases, jitters, crownCenter };
}

/**
 * 程序化喬木：主幹為單一連續漸細 sweep（根 → 第一分叉 → 主梢，共 15 環、僅首尾端蓋），
 * 遞迴分枝（levels 層）基部內縮埋入母枝，全部樹皮合併成單一 Mesh('tree_bark')；
 * 葉片 InstancedMesh('tree_leaves') + 葉柄 InstancedMesh('tree_petioles')，每片葉具唯一 seed（逐葉色偏）。
 * leafCount = 0 為枯枝模式：不建立葉片/葉柄（userData.leafMesh = null、petioleMesh = null）。
 * 骨架先以名義尺寸生成，再將 XZ 乘 crownSpread、Y 縮放使樹冠頂（葉片延伸後）落在 height 附近。
 * 回傳 Group('tree')，userData = { leafCount, leafMesh, barkMesh, petioleMesh }。
 */
function createTree(params = {}) {
  _requireObject(params, 'createTree');
  const {
    seed = 1337, height = 2.8, trunkRadius = 0.09, levels = 4, branchesPerLevel = 3,
    branchLengthDecay = 0.72, branchRadiusDecay = 0.62, branchAngle = 0.55,
    leafCount = 5000, leafLength = 0.11, leafWidth = 0.055, leafFold = 0.22, leafDroop = 0.18,
    petioleLength = 0.03, petioleRadius = 0.0018, leafMaterial = null, barkMaterial = null, petioleMaterial = null,
    petioleTaper = 0.6, sunDir = [0.35, 0.85, 0.4], innerLeafRatio = 0.45, yellowLeafRatio = 0.04,
    wind = true, radialSegments = 8, crownSpread = 0.85,
  } = params;

  if (!Number.isInteger(seed)) throw new Error('PrismRT: createTree seed must be an integer');
  const H = _pos(height, 'createTree height');
  const trunkR = _pos(trunkRadius, 'createTree trunkRadius');
  const LV = _int(levels, 'createTree levels', 1);
  const BPL = _int(branchesPerLevel, 'createTree branchesPerLevel', 1);
  const lenDecay = _unitInterval(branchLengthDecay, 'createTree branchLengthDecay');
  const radDecay = _unitInterval(branchRadiusDecay, 'createTree branchRadiusDecay');
  const angle = _pos(branchAngle, 'createTree branchAngle');
  if (angle > 1.25) throw new Error(`PrismRT: createTree branchAngle must be in (0, 1.25] radians (got ${angle})`);
  const nLeaves = _int(leafCount, 'createTree leafCount', 0, MAX_TREE_LEAVES);
  const lLen = _pos(leafLength, 'createTree leafLength');
  const lWid = _pos(leafWidth, 'createTree leafWidth');
  const lFold = _nonNeg(leafFold, 'createTree leafFold');
  const lDroop = _nonNeg(leafDroop, 'createTree leafDroop');
  const petLen = _pos(petioleLength, 'createTree petioleLength');
  const petRad = _pos(petioleRadius, 'createTree petioleRadius');
  const taper = _unitInterval(petioleTaper, 'createTree petioleTaper');
  const innerRatio = _ratio(innerLeafRatio, 'createTree innerLeafRatio');
  const yellowRatio = _ratio(yellowLeafRatio, 'createTree yellowLeafRatio');
  if (innerRatio + yellowRatio > 1 + 1e-12) {
    throw new Error(`PrismRT: createTree innerLeafRatio + yellowLeafRatio must be <= 1 (got ${innerRatio + yellowRatio})`);
  }
  const doWind = _bool(wind, 'createTree wind');
  const R = _int(radialSegments, 'createTree radialSegments', 3);
  const spread = _pos(crownSpread, 'createTree crownSpread');
  const leafMatOpt = _optionalMaterial(leafMaterial, 'createTree leafMaterial');
  const barkMatOpt = _optionalMaterial(barkMaterial, 'createTree barkMaterial');
  const petioleMatOpt = _optionalMaterial(petioleMaterial, 'createTree petioleMaterial');
  const sunN = _normalizeDirection(sunDir, 'createTree sunDir');

  _assertBarkBudget('createTree', LV, BPL, R);

  const leafLift = nLeaves > 0 ? 0.8 * (petLen + lLen) : 0;
  const skel = _buildSkeleton({ seed, H, trunkR, LV, BPL, lenDecay, radDecay, angle, spread, foliageLift: leafLift });
  const barkGeo = _buildBarkGeometry(skel.trunkPath, skel.trunkRadii, skel.branchNodes, R);
  barkGeo.name = 'tree_bark';
  const barkMat = barkMatOpt ?? _defaultBarkMaterial();
  const bark = new Mesh(barkGeo, barkMat, { name: 'tree_bark' });

  const group = new Group('tree');
  if (nLeaves === 0) {
    // 枯枝模式：僅保留樹皮，不建立葉片與葉柄
    group.add(bark);
    group.userData = { leafCount: 0, leafMesh: null, barkMesh: bark, petioleMesh: null };
    return group;
  }

  // ---- 葉片與葉柄 ----
  const leafGeo = createLeafGeometry({ length: lLen, width: lWid, fold: lFold, droop: lDroop });
  const leafMat = leafMatOpt ?? Material.fromPreset('leaf');
  const petioleGeo = _createPetioleGeometry(petRad, taper);
  const petioleMat = petioleMatOpt ?? _defaultPetioleMaterial();
  // 葉柄與葉片共用 wind 旗標與 seed：hybrid 風擺時葉柄頂端與葉基同步位移，不會脫節
  const { leaves, petioles, bases: leafBases, jitters, crownCenter } = _placeFoliage({
    rng: skel.rng, nodes: skel.terminalTwigs, count: nLeaves,
    leafGeo, leafMat, petioleGeo, petioleMat, petLen, wind: doWind, sunN,
    style: LEAF_STYLE, leafName: 'tree_leaves', petioleName: 'tree_petioles',
  });

  // ---- 曝光分數：朝太陽 + 高度 + 距主幹軸半徑 + 隨機擾動 ----
  let minY = Infinity, maxY = -Infinity, maxRadial = 0;
  for (let i = 0; i < nLeaves; i++) {
    const b = leafBases[i];
    if (b.y < minY) minY = b.y;
    if (b.y > maxY) maxY = b.y;
    const rad = Math.hypot(b.x, b.z);
    if (rad > maxRadial) maxRadial = rad;
  }
  const ySpan = maxY - minY;
  const scores = new Array(nLeaves);
  for (let i = 0; i < nLeaves; i++) {
    const b = leafBases[i];
    const rx = b.x - crownCenter.x, ry = b.y - crownCenter.y, rz = b.z - crownCenter.z;
    const rl = Math.hypot(rx, ry, rz);
    const sunAlign = rl > 1e-9 ? (rx * sunN.x + ry * sunN.y + rz * sunN.z) / rl : 0;
    const heightNorm = ySpan > 1e-9 ? (b.y - minY) / ySpan : 0.5;
    const radialNorm = maxRadial > 1e-9 ? Math.hypot(b.x, b.z) / maxRadial : 0.5;
    scores[i] = sunAlign * 0.8 + heightNorm * 0.6 + radialNorm * 1.8 + jitters[i];
  }
  const seeds = _assignSeeds(leaves, scores, innerRatio, yellowRatio);
  petioles.setSeeds(seeds);

  leaves.computeBounds();
  petioles.computeBounds();
  group.add(bark, leaves, petioles);
  group.userData = { leafCount: nLeaves, leafMesh: leaves, barkMesh: bark, petioleMesh: petioles };
  return group;
}

// ---------- createSakuraTree ----------

/**
 * 程序化櫻花樹：稠密分枝（預設 levels=5、branchesPerLevel=3、crownSpread=1.05），
 * 主幹/枝條樹皮合併為 Mesh('sakura_tree_bark')；花瓣沿用 8 三角葉片幾何縮小比例，散佈於整棵樹冠
 * （深度 ≥ 2 的所有枝條依長度加權 + 主梢上段），花瓣柄為 InstancedMesh('sakura_tree_petioles')。
 * 花瓣與花瓣柄共用唯一 seed（≥ 1）與 wind 旗標；回傳 Group('sakura_tree')，
 * userData = { leafCount: blossomCount, blossomCount, leafMesh, barkMesh, petioleMesh }。
 */
function createSakuraTree(params = {}) {
  _requireObject(params, 'createSakuraTree');
  const {
    seed = 7, height = 2.6, trunkRadius = 0.11, levels = 5, branchesPerLevel = 3,
    branchLengthDecay = 0.74, branchRadiusDecay = 0.6, branchAngle = 0.55,
    blossomCount = 7000, blossomLength = 0.055, blossomWidth = 0.048, blossomFold = 0.3, blossomDroop = 0.22,
    petioleLength = 0.02, petioleRadius = 0.0014, leafMaterial = null, barkMaterial = null,
    petioleMaterial = null, petioleTaper = 0.6, sunDir = [0.35, 0.85, 0.4],
    wind = true, radialSegments = 8, crownSpread = 1.05,
  } = params;

  if (!Number.isInteger(seed)) throw new Error('PrismRT: createSakuraTree seed must be an integer');
  const H = _pos(height, 'createSakuraTree height');
  const trunkR = _pos(trunkRadius, 'createSakuraTree trunkRadius');
  const LV = _int(levels, 'createSakuraTree levels', 1);
  const BPL = _int(branchesPerLevel, 'createSakuraTree branchesPerLevel', 1);
  const lenDecay = _unitInterval(branchLengthDecay, 'createSakuraTree branchLengthDecay');
  const radDecay = _unitInterval(branchRadiusDecay, 'createSakuraTree branchRadiusDecay');
  const angle = _pos(branchAngle, 'createSakuraTree branchAngle');
  if (angle > 1.25) throw new Error(`PrismRT: createSakuraTree branchAngle must be in (0, 1.25] radians (got ${angle})`);
  const nBlossoms = _int(blossomCount, 'createSakuraTree blossomCount', 0, MAX_SAKURA_BLOSSOMS);
  const bLen = _pos(blossomLength, 'createSakuraTree blossomLength');
  const bWid = _pos(blossomWidth, 'createSakuraTree blossomWidth');
  const bFold = _nonNeg(blossomFold, 'createSakuraTree blossomFold');
  const bDroop = _nonNeg(blossomDroop, 'createSakuraTree blossomDroop');
  const petLen = _pos(petioleLength, 'createSakuraTree petioleLength');
  const petRad = _pos(petioleRadius, 'createSakuraTree petioleRadius');
  const taper = _unitInterval(petioleTaper, 'createSakuraTree petioleTaper');
  const doWind = _bool(wind, 'createSakuraTree wind');
  const R = _int(radialSegments, 'createSakuraTree radialSegments', 3);
  const spread = _pos(crownSpread, 'createSakuraTree crownSpread');
  const leafMatOpt = _optionalMaterial(leafMaterial, 'createSakuraTree leafMaterial');
  const barkMatOpt = _optionalMaterial(barkMaterial, 'createSakuraTree barkMaterial');
  const petioleMatOpt = _optionalMaterial(petioleMaterial, 'createSakuraTree petioleMaterial');
  const sunN = _normalizeDirection(sunDir, 'createSakuraTree sunDir');
  _assertBarkBudget('createSakuraTree', LV, BPL, R);

  const foliageLift = nBlossoms > 0 ? 0.8 * (petLen + bLen) : 0;
  const skel = _buildSkeleton({ seed, H, trunkR, LV, BPL, lenDecay, radDecay, angle, spread, foliageLift, fixedTrunkChildren: BPL + 1 });
  const barkGeo = _buildBarkGeometry(skel.trunkPath, skel.trunkRadii, skel.branchNodes, R);
  barkGeo.name = 'sakura_tree_bark';
  const barkMat = barkMatOpt ?? _defaultBarkMaterial();
  const bark = new Mesh(barkGeo, barkMat, { name: 'sakura_tree_bark' });

  const group = new Group('sakura_tree');
  if (nBlossoms === 0) {
    group.add(bark);
    group.userData = { leafCount: 0, blossomCount: 0, leafMesh: null, barkMesh: bark, petioleMesh: null };
    return group;
  }

  // 花叢附著池：深度 ≥ 2 的所有枝條（含末梢）＋主梢上段，依枝長加權；levels = 1 無深層枝時退回全部枝條
  const blossomNodes = [];
  for (let i = 0; i < skel.branchNodes.length; i++) {
    if (skel.branchNodes[i].depth >= 2) blossomNodes.push(skel.branchNodes[i]);
  }
  if (blossomNodes.length === 0) {
    for (let i = 0; i < skel.branchNodes.length; i++) blossomNodes.push(skel.branchNodes[i]);
  }
  blossomNodes.push(skel.upperNode);

  const blossomGeo = createLeafGeometry({ length: bLen, width: bWid, fold: bFold, droop: bDroop });
  const blossomMat = leafMatOpt ?? Material.fromPreset('sakura', { procedural: 'none' });
  const petioleGeo = _createPetioleGeometry(petRad, taper);
  const petioleMat = petioleMatOpt ?? _defaultSakuraPetioleMaterial();
  const { leaves: blossoms, petioles } = _placeFoliage({
    rng: skel.rng, nodes: blossomNodes, count: nBlossoms,
    leafGeo: blossomGeo, leafMat: blossomMat, petioleGeo, petioleMat, petLen, wind: doWind, sunN,
    style: BLOSSOM_STYLE, leafName: 'sakura_tree_blossoms', petioleName: 'sakura_tree_petioles',
  });
  // 唯一且 ≥ 1 的逐花 seed（決定性）；花瓣與花瓣柄共用，使風擺/紋理同步
  const seeds = _uniqueSeeds(nBlossoms, seed);
  blossoms.setSeeds(seeds);
  petioles.setSeeds(seeds);

  blossoms.computeBounds();
  petioles.computeBounds();
  group.add(bark, blossoms, petioles);
  group.userData = {
    leafCount: nBlossoms,
    blossomCount: nBlossoms,
    leafMesh: blossoms,
    barkMesh: bark,
    petioleMesh: petioles,
  };
  return group;
}

// ---------- createLeafCluster ----------

const _clusterM = new Mat4();
const _clusterMid = new Vec3();
const _clusterScale = new Vec3();
const _clusterQLeaf = new Quat();
const _clusterQPet = new Quat();
const _clusterXLeaf = new Vec3();
const _clusterZLeaf = new Vec3();
const _clusterXPet = new Vec3();
const _clusterZPet = new Vec3();

/**
 * 葉叢（小灌木/展示測試用）：葉片以 Fibonacci 球面方向 + 抖動分佈於半徑 radius 的球殼，
 * 葉柄由外側附著點朝中心內縮 petioleLength 接至葉基，葉片 +Y 朝外、法線朝外/上混合。
 * 回傳 Group('leaf_cluster')，userData = { leafCount, leafMesh, petioleMesh }。
 */
function createLeafCluster(params = {}) {
  _requireObject(params, 'createLeafCluster');
  const {
    count = 64, radius = 0.25, seed = 99, leafMaterial = null,
    leafLength = 0.11, leafWidth = 0.055, leafFold = 0.22, leafDroop = 0.18,
    petioleLength = 0.03, petioleRadius = 0.0018, petioleMaterial = null, petioleTaper = 0.6,
    wind = true, innerLeafRatio = 0.4, yellowLeafRatio = 0.04, sunDir = [0.35, 0.85, 0.4],
  } = params;

  if (!Number.isInteger(seed)) throw new Error('PrismRT: createLeafCluster seed must be an integer');
  const n = _int(count, 'createLeafCluster count', 0, MAX_CLUSTER_LEAVES);
  const rad = _pos(radius, 'createLeafCluster radius');
  const lLen = _pos(leafLength, 'createLeafCluster leafLength');
  const lWid = _pos(leafWidth, 'createLeafCluster leafWidth');
  const lFold = _nonNeg(leafFold, 'createLeafCluster leafFold');
  const lDroop = _nonNeg(leafDroop, 'createLeafCluster leafDroop');
  const petLen = _pos(petioleLength, 'createLeafCluster petioleLength');
  const petRad = _pos(petioleRadius, 'createLeafCluster petioleRadius');
  const taper = _unitInterval(petioleTaper, 'createLeafCluster petioleTaper');
  const innerRatio = _ratio(innerLeafRatio, 'createLeafCluster innerLeafRatio');
  const yellowRatio = _ratio(yellowLeafRatio, 'createLeafCluster yellowLeafRatio');
  if (innerRatio + yellowRatio > 1 + 1e-12) {
    throw new Error(`PrismRT: createLeafCluster innerLeafRatio + yellowLeafRatio must be <= 1 (got ${innerRatio + yellowRatio})`);
  }
  const doWind = _bool(wind, 'createLeafCluster wind');
  const leafMatOpt = _optionalMaterial(leafMaterial, 'createLeafCluster leafMaterial');
  const petioleMatOpt = _optionalMaterial(petioleMaterial, 'createLeafCluster petioleMaterial');
  const sunN = _normalizeDirection(sunDir, 'createLeafCluster sunDir');

  const rng = new PRNG(seed);
  const leafGeo = createLeafGeometry({ length: lLen, width: lWid, fold: lFold, droop: lDroop });
  const leafMat = leafMatOpt ?? Material.fromPreset('leaf');
  const petioleGeo = _createPetioleGeometry(petRad, taper);
  const petioleMat = petioleMatOpt ?? _defaultPetioleMaterial();
  const leaves = new InstancedMesh(leafGeo, leafMat, n, { name: 'leaf_cluster_leaves', wind: doWind });
  const petioles = new InstancedMesh(petioleGeo, petioleMat, n, { name: 'leaf_cluster_petioles', wind: doWind });

  const scores = new Array(n);
  const dir = new Vec3(), leafUp = new Vec3(), nRef = new Vec3();
  for (let i = 0; i < n; i++) {
    // Fibonacci 球面方向 + 方位/傾角抖動
    const y = 1 - 2 * (i + 0.5) / n;
    const rr = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * GOLDEN_ANGLE + rng.range(-0.25, 0.25);
    dir.set(rr * Math.cos(theta), y, rr * Math.sin(theta));
    dir.addScaledVector(rng.unitVec3(), 0.24).normalize();
    const shell = rad * rng.range(0.78, 1.06);
    const attach = dir.clone().scale(shell);
    // 葉柄朝內：葉基 = 附著點 − dir·petioleLength
    const base = attach.clone().addScaledVector(dir, -petLen);

    const jit = rng.unitVec3();
    leafUp.set(
      dir.x + jit.x * 0.28,
      dir.y + 0.05 + jit.y * 0.28,
      dir.z + jit.z * 0.28,
    ).normalize();
    const jit2 = rng.unitVec3();
    nRef.set(
      dir.x * 0.55 + jit2.x * 0.35,
      dir.y * 0.55 + 0.45 + jit2.y * 0.35,
      dir.z * 0.55 + jit2.z * 0.35,
    );
    _makeFrame(leafUp, nRef, rng.range(-0.7, 0.7), _clusterQLeaf, _clusterXLeaf, _clusterZLeaf);
    const sc = rng.range(LEAF_MIN_SCALE, LEAF_MAX_SCALE);
    _clusterM.compose(base, _clusterQLeaf, _clusterScale.set(sc, sc, sc));
    leaves.setMatrixAt(i, _clusterM);

    // 葉柄：attach（底）→ base（頂），+Y 沿 −dir
    const inward = new Vec3(-dir.x, -dir.y, -dir.z);
    _makeFrame(inward, _clusterZLeaf, 0, _clusterQPet, _clusterXPet, _clusterZPet);
    _clusterMid.addVectors(attach, base).scale(0.5);
    _clusterM.compose(_clusterMid, _clusterQPet, _clusterScale.set(1, petLen, 1));
    petioles.setMatrixAt(i, _clusterM);

    // 曝光分數：朝太陽與上方者亮綠，背光/下方者暗橄欖或黃葉
    scores[i] = (dir.x * sunN.x + dir.y * sunN.y + dir.z * sunN.z) * 1.0 + dir.y * 0.8 + rng.range(-0.25, 0.25);
  }
  const seeds = _assignSeeds(leaves, scores, innerRatio, yellowRatio);
  petioles.setSeeds(seeds);

  leaves.computeBounds();
  petioles.computeBounds();

  const group = new Group('leaf_cluster');
  group.add(leaves, petioles);
  group.userData = { leafCount: n, leafMesh: leaves, petioleMesh: petioles };
  return group;
}
__exports["createLeafGeometry"] = createLeafGeometry;
__exports["createTree"] = createTree;
__exports["createSakuraTree"] = createSakuraTree;
__exports["createLeafCluster"] = createLeafCluster;

});

// ---- builders/env_builder.js ----
__def("builders/env_builder.js", function(__exports, __req) {
// PrismRT 環境類場景建構器：地面、反射水池、石板步道、草叢（純 CPU；與 AGENTS.md §10 builders → env_builder.js 對應）

const { Vec3, Quat, Mat4, PRNG, clamp } = __req("core/math.js");
const { Geometry, createBeveledBox, createPlane, transformGeometry, mergeGeometries, scatterOnHeightField } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh, InstancedMesh } = __req("core/scene.js");

// ---------- 參數驗證與通用助手 ----------

function _requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`PrismRT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

/** PRNG 以位元運算消耗 seed，非整數會被靜默截斷，故要求整數 */
function _seed(value, label) {
  if (!Number.isInteger(value)) throw new Error(`PrismRT: ${label} must be an integer`);
  return value;
}

function _heightFn(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'function') throw new Error(`PrismRT: ${label} must be a function`);
  return value;
}

function _resolveMaterial(value, label, defaultFactory) {
  if (value === undefined || value === null) return defaultFactory();
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

function _checkBevel(bevel, minHalf, label) {
  if (bevel > minHalf) {
    throw new Error(`PrismRT: ${label} bevel ${bevel} does not fit within half-extent ${minHalf}`);
  }
}

/** 接受 [x, z] 或 { x, z }，驗證有限數值 */
function _toXZ(p, label) {
  let x, z;
  if (Array.isArray(p) || (ArrayBuffer.isView(p) && !(p instanceof DataView))) {
    if (p.length < 2) throw new Error(`PrismRT: ${label} must be [x, z]`);
    x = p[0]; z = p[1];
  } else if (p && typeof p === 'object') {
    x = p.x; z = p.z;
  } else {
    throw new Error(`PrismRT: ${label} must be [x, z] or { x, z }`);
  }
  if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z)) {
    throw new Error(`PrismRT: ${label} must have finite numeric x, z`);
  }
  return { x, z };
}

// ---------- createGround ----------

/**
 * 地面板：beveledBox（pivot bottom，幾何 y ∈ [0, thickness]）向下平移 thickness，
 * 使頂面恰好落在 y、底面在 y − thickness。
 */
function createGround(params = {}) {
  _requireObject(params, 'createGround');
  const { width = 16, depth = 16, thickness = 0.12, bevel = 0.01, bevelSegments = 2, material = null, y = 0 } = params;
  const w = _pos(width, 'createGround width');
  const d = _pos(depth, 'createGround depth');
  const t = _pos(thickness, 'createGround thickness');
  const b = _nonNeg(bevel, 'createGround bevel');
  const B = _int(bevelSegments, 'createGround bevelSegments', 1);
  const yy = _num(y, 'createGround y');
  const mat = _resolveMaterial(material, 'createGround material', () => Material.fromPreset('concrete'));
  _checkBevel(b, Math.min(w / 2, d / 2, t / 2), 'createGround');

  const geometry = createBeveledBox({ width: w, height: t, depth: d, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  geometry.name = 'ground';
  const mesh = new Mesh(geometry, mat, { name: 'ground' });
  mesh.position.set(0, yy - t, 0);
  return mesh;
}

// ---------- createReflectingPool ----------

// 水面直接延伸至池沿內壁（水平面與垂直內壁相交，無共面問題）
const POOL_WATER_INSET = 0;

/**
 * 反射水池：Group('reflecting_pool') 內含
 * - pool_rim：四條 beveledBox 池沿合併（外緣 width×depth、內緣 innerW×innerD、頂面 y = rimHeight）
 * - pool_basin：池底平面（y = rimHeight − basinDepth）
 * - pool_water：水面平面（y = rimHeight − waterDrop、water:true、材質 waterSurface=true）
 */
function createReflectingPool(params = {}) {
  _requireObject(params, 'createReflectingPool');
  const {
    width = 3.0, depth = 2.2, rimWidth = 0.14, rimHeight = 0.08, basinDepth = 0.1, waterDrop = 0.025,
    bevel = 0.01, bevelSegments = 3, rimMaterial = null, basinMaterial = null, waterMaterial = null,
  } = params;
  const W = _pos(width, 'createReflectingPool width');
  const D = _pos(depth, 'createReflectingPool depth');
  const rw = _pos(rimWidth, 'createReflectingPool rimWidth');
  const rh = _pos(rimHeight, 'createReflectingPool rimHeight');
  const bd = _nonNeg(basinDepth, 'createReflectingPool basinDepth');
  const drop = _nonNeg(waterDrop, 'createReflectingPool waterDrop');
  const b = _nonNeg(bevel, 'createReflectingPool bevel');
  const B = _int(bevelSegments, 'createReflectingPool bevelSegments', 1);
  if (!(rw * 2 < W)) throw new Error(`PrismRT: createReflectingPool requires rimWidth * 2 < width (got ${rw * 2} vs ${W})`);
  if (!(rw * 2 < D)) throw new Error(`PrismRT: createReflectingPool requires rimWidth * 2 < depth (got ${rw * 2} vs ${D})`);
  if (!(rh > drop)) throw new Error(`PrismRT: createReflectingPool requires rimHeight > waterDrop (got ${rh} vs ${drop})`);
  if (!(bd > drop)) throw new Error(`PrismRT: createReflectingPool requires basinDepth > waterDrop so the water surface stays above the basin (got ${bd} vs ${drop})`);
  const innerW = W - 2 * rw;
  const innerD = D - 2 * rw;
  if (!(innerW > POOL_WATER_INSET)) throw new Error(`PrismRT: createReflectingPool inner width ${innerW} must be > ${POOL_WATER_INSET}`);
  if (!(innerD > POOL_WATER_INSET)) throw new Error(`PrismRT: createReflectingPool inner depth ${innerD} must be > ${POOL_WATER_INSET}`);
  _checkBevel(b, Math.min(W / 2, rw / 2, rh / 2, innerD / 2), 'createReflectingPool');
  const rimMat = _resolveMaterial(rimMaterial, 'createReflectingPool rimMaterial', () => Material.fromPreset('concrete'));
  const basinMat = _resolveMaterial(basinMaterial, 'createReflectingPool basinMaterial', () => Material.fromPreset('slate', { color: 0x2b3238, roughness: 0.35 }));
  const waterMat = _resolveMaterial(waterMaterial, 'createReflectingPool waterMaterial', () => Material.fromPreset('water'));
  // 水面語意由材質旗標驅動（renderer 依此設 WATER flag 並啟用 params.flags bit3）
  waterMat.waterSurface = true;

  // 四條池沿：前後為全寬長條，左右為填滿內側深度的短條（端面貼合、不重疊共面）
  const longRail = createBeveledBox({ width: W, height: rh, depth: rw, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  const sideRail = createBeveledBox({ width: rw, height: rh, depth: innerD, radius: b, bevelSegments: B, segments: 1, pivot: 'bottom' });
  const rimGeometry = mergeGeometries([
    transformGeometry(longRail, new Mat4().makeTranslation(0, 0, (D - rw) / 2)),
    transformGeometry(longRail, new Mat4().makeTranslation(0, 0, -(D - rw) / 2)),
    transformGeometry(sideRail, new Mat4().makeTranslation((W - rw) / 2, 0, 0)),
    transformGeometry(sideRail, new Mat4().makeTranslation(-(W - rw) / 2, 0, 0)),
  ]);
  rimGeometry.name = 'pool_rim';

  const rimMesh = new Mesh(rimGeometry, rimMat, { name: 'pool_rim' });

  const basinGeometry = createPlane({ width: innerW, depth: innerD });
  basinGeometry.name = 'pool_basin';
  const basinMesh = new Mesh(basinGeometry, basinMat, { name: 'pool_basin' });
  basinMesh.position.set(0, rh - bd, 0);

  const waterGeometry = createPlane({ width: innerW - POOL_WATER_INSET, depth: innerD - POOL_WATER_INSET });
  waterGeometry.name = 'pool_water';
  const waterMesh = new Mesh(waterGeometry, waterMat, { name: 'pool_water', water: true, castShadow: false });
  waterMesh.position.set(0, rh - drop, 0);

  const group = new Group('reflecting_pool');
  group.add(rimMesh, basinMesh, waterMesh);
  return group;
}

// ---------- createStonePath ----------

const STONE_PATH_MAX_SLABS = 2000;
const STONE_PATH_TILT_MAX = 0.02; // 弧度，約 1.15°，每塊石板繞局部 X/Z 的微傾

/**
 * 折線踏石步道：沿路徑弧長等距放置石板（中心自 slabLength/2 起、間隔 slabLength+gap），
 * 局部 +Z 對齊路徑切線，加入決定性抖動（側移、yaw、各軸 0.9..1.1 縮放、微傾）。
 * 回傳 Group('stone_path')，內含單一 InstancedMesh('stone_path_slabs')。
 */
function createStonePath(params = {}) {
  _requireObject(params, 'createStonePath');
  const {
    path = [[-2, 0], [0, 0.2], [2, 0]],
    slabWidth = 0.62, slabLength = 0.46, thickness = 0.04, gap = 0.07,
    jitter = 0.03, rotJitter = 0.1, bevel = 0.01, bevelSegments = 2,
    seed = 7, heightFn = null, material = null,
  } = params;
  const sw = _pos(slabWidth, 'createStonePath slabWidth');
  const sl = _pos(slabLength, 'createStonePath slabLength');
  const t = _pos(thickness, 'createStonePath thickness');
  const g = _pos(gap, 'createStonePath gap');
  const jit = _nonNeg(jitter, 'createStonePath jitter');
  const rotJit = _nonNeg(rotJitter, 'createStonePath rotJitter');
  const b = _nonNeg(bevel, 'createStonePath bevel');
  const B = _int(bevelSegments, 'createStonePath bevelSegments', 1);
  const sd = _seed(seed, 'createStonePath seed');
  const hFn = _heightFn(heightFn, 'createStonePath heightFn');
  const mat = _resolveMaterial(material, 'createStonePath material', () => Material.fromPreset('slate'));
  _checkBevel(b, Math.min(sw / 2, sl / 2, t / 2), 'createStonePath');

  if (!Array.isArray(path) || path.length < 2) throw new Error('PrismRT: createStonePath requires path with at least 2 points');
  const pts = path.map((p, i) => _toXZ(p, `createStonePath path[${i}]`));
  const n = pts.length;
  const segLen = new Array(n - 1);
  const cum = new Array(n);
  cum[0] = 0;
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z;
    const len = Math.hypot(dx, dz);
    if (!(len > 1e-9)) throw new Error(`PrismRT: createStonePath path has a zero-length segment at index ${i}`);
    segLen[i] = len;
    cum[i + 1] = cum[i] + len;
  }
  const totalLen = cum[n - 1];
  const lenEps = 1e-9 * Math.max(1, totalLen, sl);
  if (totalLen + lenEps < sl) throw new Error(`PrismRT: createStonePath path length ${totalLen} is shorter than slabLength ${sl}`);
  const step = sl + g;
  const usable = Math.max(0, totalLen - sl);
  const count = Math.floor(usable / step + 1e-9) + 1;
  if (count > STONE_PATH_MAX_SLABS) {
    throw new Error(`PrismRT: createStonePath would place ${count} slabs (max ${STONE_PATH_MAX_SLABS}); lengthen slabs/gap or shorten the path`);
  }

  // 石板幾何採預設 center pivot：原點位於板厚中心，故 y = 地面高 + thickness·scaleY/2
  const geometry = createBeveledBox({ width: sw, height: t, depth: sl, radius: b, bevelSegments: B, segments: 1 });
  geometry.name = 'stone_path_slab';
  const inst = new InstancedMesh(geometry, mat, count, { name: 'stone_path_slabs' });

  const rng = new PRNG(sd);
  const axisY = new Vec3(0, 1, 0);
  const position = new Vec3();
  const scale = new Vec3();
  const qYaw = new Quat();
  const qTilt = new Quat();
  const scratch = new Mat4();
  let seg = 0; // 弧長 s 單調遞增，段索引只需前進
  for (let k = 0; k < count; k++) {
    const s = sl / 2 + k * step;
    while (seg < n - 2 && s > cum[seg + 1]) seg++;
    const tSeg = clamp((s - cum[seg]) / segLen[seg], 0, 1);
    const p0 = pts[seg], p1 = pts[seg + 1];
    const tx = (p1.x - p0.x) / segLen[seg], tz = (p1.z - p0.z) / segLen[seg];
    const px = p0.x + (p1.x - p0.x) * tSeg;
    const pz = p0.z + (p1.z - p0.z) * tSeg;
    const lateral = rng.range(-jit, jit);
    const x = px - tz * lateral;
    const z = pz + tx * lateral;
    const yaw = Math.atan2(tx, tz) + rng.range(-rotJit, rotJit);
    const sx = rng.range(0.9, 1.1);
    const sy = rng.range(0.9, 1.1);
    const sz = rng.range(0.9, 1.1);
    const tiltX = rng.range(-STONE_PATH_TILT_MAX, STONE_PATH_TILT_MAX);
    const tiltZ = rng.range(-STONE_PATH_TILT_MAX, STONE_PATH_TILT_MAX);
    const baseY = hFn ? hFn(x, z) : 0;
    if (typeof baseY !== 'number' || !Number.isFinite(baseY)) {
      throw new Error(`PrismRT: createStonePath heightFn returned a non-finite value at (${x}, ${z})`);
    }
    qYaw.setFromAxisAngle(axisY, yaw);
    qTilt.setFromEuler(tiltX, 0, tiltZ, 'XYZ');
    const q = qYaw.multiply(qTilt).normalize();
    position.set(x, baseY + t * sy / 2, z);
    scale.set(sx, sy, sz);
    inst.setMatrixAt(k, { position, quaternion: q, scale }, scratch);
  }
  inst.computeBounds();

  const group = new Group('stone_path');
  group.add(inst);
  return group;
}

// ---------- createGrassPatch ----------

const GRASS_MAX_COUNT = 20000;
// 葉片剖面（比例相對於 bladeHeight / bladeWidth）：中段高度 0.6、寬度 0.7、前彎 0.2；葉尖前彎 0.48
const BLADE_MID_HEIGHT = 0.6;
const BLADE_MID_WIDTH = 0.7;
const BLADE_MID_BEND = 0.2;
const BLADE_TIP_BEND = 0.48;
const BLADE_NORMAL_RADIAL = 0.35; // 法線徑向偏置；其餘朝 +Y，讓草叢近似接受天空/地面漫射

/**
 * 單叢草幾何：3 片葉片繞 Y 旋轉 0°/120°/240°，每片 2 個三角形（下段 base→mid、上段 mid→tip），
 * 共 6 三角形；局部 +Z 為向外前彎方向，形成略向外傾的葉形。
 */
function _createGrassTuftGeometry(bladeHeight, bladeWidth) {
  const h = bladeHeight, w = bladeWidth;
  const midY = h * BLADE_MID_HEIGHT;
  const midZ = h * BLADE_MID_BEND;
  const tipZ = h * BLADE_TIP_BEND;
  const hw = w * 0.5;
  const mw = w * BLADE_MID_WIDTH * 0.5;
  const positions = [], normals = [], uvs = [], indices = [];
  for (let blade = 0; blade < 3; blade++) {
    const phi = (blade * Math.PI * 2) / 3;
    const c = Math.cos(phi), s = Math.sin(phi);
    // 局部 (x 寬度, y 高度, z 前彎) → 繞 Y 旋轉 phi；UV：u 沿寬 0..1、v 沿高 0..1
    const local = [
      [-hw, 0, 0, 0, 0],                        // baseL
      [hw, 0, 0, 1, 0],                         // baseR
      [0, midY, midZ, 0.5, BLADE_MID_HEIGHT],   // midCentre（下段三角形頂點）
      [-mw, midY, midZ, 0, BLADE_MID_HEIGHT],   // midL
      [mw, midY, midZ, 1, BLADE_MID_HEIGHT],    // midR
      [0, h, tipZ, 0.5, 1],                     // tip
    ];
    const base = positions.length / 3;
    for (let i = 0; i < local.length; i++) {
      const lx = local[i][0], ly = local[i][1], lz = local[i][2];
      const x = lx * c + lz * s;
      const z = -lx * s + lz * c;
      positions.push(x, ly, z);
      let rx = x, rz = z;
      const rl = Math.hypot(rx, rz);
      if (rl > 1e-9) { rx /= rl; rz /= rl; } else { rx = s; rz = c; }
      const nx = rx * BLADE_NORMAL_RADIAL, ny = 1, nz = rz * BLADE_NORMAL_RADIAL;
      const nl = Math.hypot(nx, ny, nz);
      normals.push(nx / nl, ny / nl, nz / nl);
      uvs.push(local[i][3], local[i][4]);
    }
    // 纏繞使幾何法線朝上後方（+Y、−Z 局部），與朝上的著色法線一致
    indices.push(base, base + 2, base + 1, base + 3, base + 5, base + 4);
  }
  const geometry = new Geometry({ positions, normals, uvs, indices, name: 'grass_tuft' });
  geometry.ensureAttributes(); // 由 UV/法線補算切線與曲率
  geometry.computeBounds();
  return geometry;
}

/**
 * 草叢：在 bounds 內以 scatterOnHeightField 散佈 count 叢草，每叢隨機 yaw、scaleY 0.6..1.3、
 * 水平縮放 0.8..1.2，底部貼合高度場。回傳 InstancedMesh('grass_patch', { wind })。
 */
function createGrassPatch(params = {}) {
  _requireObject(params, 'createGrassPatch');
  const {
    bounds = { minX: -3, maxX: 3, minZ: -3, maxZ: 3 },
    count = 2000, seed = 11, bladeHeight = 0.14, bladeWidth = 0.012,
    heightFn = null, material = null, minSpacing = 0.0, wind = true,
  } = params;
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds)) {
    throw new Error('PrismRT: createGrassPatch bounds must be an object { minX, maxX, minZ, maxZ }');
  }
  const minX = _num(bounds.minX, 'createGrassPatch bounds.minX');
  const maxX = _num(bounds.maxX, 'createGrassPatch bounds.maxX');
  const minZ = _num(bounds.minZ, 'createGrassPatch bounds.minZ');
  const maxZ = _num(bounds.maxZ, 'createGrassPatch bounds.maxZ');
  if (!(minX < maxX)) throw new Error(`PrismRT: createGrassPatch bounds must satisfy minX < maxX (got ${minX} vs ${maxX})`);
  if (!(minZ < maxZ)) throw new Error(`PrismRT: createGrassPatch bounds must satisfy minZ < maxZ (got ${minZ} vs ${maxZ})`);
  const n = _int(count, 'createGrassPatch count', 0, GRASS_MAX_COUNT);
  const sd = _seed(seed, 'createGrassPatch seed');
  const bh = _pos(bladeHeight, 'createGrassPatch bladeHeight');
  const bw = _pos(bladeWidth, 'createGrassPatch bladeWidth');
  const hFn = _heightFn(heightFn, 'createGrassPatch heightFn');
  const ms = _nonNeg(minSpacing, 'createGrassPatch minSpacing');
  const useWind = _bool(wind, 'createGrassPatch wind');
  const mat = _resolveMaterial(material, 'createGrassPatch material', () => Material.fromPreset('leaf', {
    color: 0x7fae4a, procedural: 'none', translucency: 0.55, translucencyColor: 0x9bd05a,
    subsurface: 0.15, roughness: 0.7, normalScale: 0.6,
  }));

  const fieldFn = hFn ?? ((x, z) => 0);
  // minSpacing = 0 時 scatterOnHeightField 不啟用間距網格（見 geometry.js），可支撐預設 2000 叢
  const points = scatterOnHeightField(fieldFn, {
    bounds: { minX, maxX, minZ, maxZ },
    count: n, seed: sd, minSpacing: ms, minNormalY: 0.001,
  });

  const geometry = _createGrassTuftGeometry(bh, bw);
  const mesh = new InstancedMesh(geometry, mat, points.length, { name: 'grass_patch', wind: useWind });
  const rng = new PRNG(sd);
  const axisY = new Vec3(0, 1, 0);
  const q = new Quat();
  const scale = new Vec3();
  const scratch = new Mat4();
  for (let i = 0; i < points.length; i++) {
    const p = points[i].position;
    q.setFromAxisAngle(axisY, rng.range(0, Math.PI * 2));
    const sy = rng.range(0.6, 1.3);
    const sxz = rng.range(0.8, 1.2);
    scale.set(sxz, sy, sxz);
    mesh.setMatrixAt(i, { position: p, quaternion: q, scale }, scratch);
  }
  mesh.computeBounds();
  return mesh;
}
__exports["createGround"] = createGround;
__exports["createReflectingPool"] = createReflectingPool;
__exports["createStonePath"] = createStonePath;
__exports["createGrassPatch"] = createGrassPatch;

});

// ---- builders/east_asian_builder.js ----
__def("builders/east_asian_builder.js", function(__exports, __req) {
// PrismRT 東方建築建構器：寶塔、本堂、鳥居、朱紅拱橋、石燈籠、紙燈籠（純 CPU；與 AGENTS.md §10 builders → east_asian_builder.js 對應）

const { Vec3, Mat4 } = __req("core/math.js");
const { Geometry, createBeveledBox, createCylinder, createSphere, createSweep, createLathe, transformGeometry, mergeGeometries } = __req("core/geometry.js");
const { Material, hasMaterialPreset } = __req("core/material.js");
const { Group, Mesh } = __req("core/scene.js");

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`PrismRT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _hexColor(value, label) {
  const v = _num(value, label);
  if (!Number.isInteger(v) || v < 0 || v > 0xffffff) throw new Error(`PrismRT: ${label} must be an integer color in [0, 0xffffff]`);
  return v;
}

function _materialOverrides(value, allowedKeys, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} must be an object mapping material roles to Material instances`);
  const out = {};
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`PrismRT: ${label} unknown material role "${key}" (allowed: ${allowedKeys.join(', ')})`);
    const m = value[key];
    if (m === null || m === undefined) continue;
    if (!(m instanceof Material)) throw new Error(`PrismRT: ${label}.${key} must be a Material instance`);
    out[key] = m;
  }
  return out;
}

/** 優先使用具名 preset；不存在時退回最接近的既有 preset（兩者皆無則大聲失敗） */
function _preset(name, overrides, fallbackName = null) {
  if (hasMaterialPreset(name)) return Material.fromPreset(name, overrides);
  if (fallbackName && hasMaterialPreset(fallbackName)) return Material.fromPreset(fallbackName, overrides);
  return Material.fromPreset(name, overrides);
}

const ROLE_PRESETS = {
  vermilion: ['vermilion', 'lacqueredWood'], // 朱漆：漆木為最接近的既有 preset
  darkWood: ['darkWood', 'walnut'],
  plaster: ['plaster', 'limestone'],
  roof: ['roofTile', 'stone'], // 瓦：屋瓦 preset 缺時退回石材
  gold: ['gold', 'brass'],
  bronze: ['bronze', 'brass'],
  stone: ['stone', 'granite'],
};

function _materialSet(overrides, roles) {
  const out = {};
  for (const role of roles) {
    const [name, fallback] = ROLE_PRESETS[role] ?? ['default', 'default'];
    out[role] = overrides[role] ?? _preset(name, undefined, fallback);
  }
  return out;
}

/** 發光材質：emissive preset 不存在時以一般 Material 建立，避免在舊版本執行期出錯 */
function _emissive(color, strength, name) {
  const params = { name, color, emissive: color, emissiveStrength: strength, roughness: 0.6, castShadow: false };
  if (hasMaterialPreset('emissive')) return _preset('emissive', params);
  return new Material(params);
}

// ---------- 幾何助手 ----------

function _moved(geo, x, y, z) {
  return transformGeometry(geo, new Mat4().makeTranslation(x, y, z));
}

function _quad(I, a, b, c, d) {
  I.push(a, b, c, a, c, d);
}

/** 12 三角的簡易盒（每面獨立頂點，computeNormals 得平面法線）；格柵/欄杆/斗拱用 */
function _box(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const faces = [
    [[x, -y, -z], [x, y, -z], [x, y, z], [x, -y, z]],       // +X
    [[-x, -y, z], [-x, y, z], [-x, y, -z], [-x, -y, -z]],   // -X
    [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]],       // +Y
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]],   // -Y
    [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]],       // +Z
    [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]],   // -Z
  ];
  const P = [], U = [], I = [];
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const f of faces) {
    const base = P.length / 3;
    for (let k = 0; k < 4; k++) {
      P.push(f[k][0], f[k][1], f[k][2]);
      U.push(uv[k][0], uv[k][1]);
    }
    _quad(I, base, base + 1, base + 2, base + 3);
  }
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'box' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 底面對齊 baseY 的簡易盒 */
function _boxAt(w, h, d, x, baseY, z) {
  return _moved(_box(w, h, d), x, baseY + h / 2, z);
}

function _cylAt(radius, height, x, yCenter, z, radialSegments = 10) {
  const geo = createCylinder({ radiusTop: radius, radiusBottom: radius, height, radialSegments, heightSegments: 1 });
  return _moved(geo, x, yCenter, z);
}

/** 矩形截面梁：沿折線路徑掃出（笠木、扶手、正脊用），端點封蓋 */
function _rectBeam(path, halfA, halfB) {
  const pts = path.map((p) => (p instanceof Vec3 ? p : new Vec3(p.x, p.y, p.z)));
  if (pts.length < 2) throw new Error('PrismRT: _rectBeam requires at least 2 path points');
  const n = pts.length;
  const tangents = [];
  for (let i = 0; i < n; i++) {
    let dx, dy, dz;
    if (i === 0) { dx = pts[1].x - pts[0].x; dy = pts[1].y - pts[0].y; dz = pts[1].z - pts[0].z; }
    else if (i === n - 1) { dx = pts[i].x - pts[i - 1].x; dy = pts[i].y - pts[i - 1].y; dz = pts[i].z - pts[i - 1].z; }
    else { dx = pts[i + 1].x - pts[i - 1].x; dy = pts[i + 1].y - pts[i - 1].y; dz = pts[i + 1].z - pts[i - 1].z; }
    const l = Math.hypot(dx, dy, dz);
    if (!(l > 1e-12)) throw new Error(`PrismRT: _rectBeam degenerate tangent at ${i}`);
    tangents.push(new Vec3(dx / l, dy / l, dz / l));
  }
  const t0 = tangents[0];
  const ref = Math.abs(t0.y) < 0.9 ? new Vec3(0, 1, 0) : new Vec3(0, 0, 1);
  let n0 = new Vec3(
    t0.y * ref.z - t0.z * ref.y,
    t0.z * ref.x - t0.x * ref.z,
    t0.x * ref.y - t0.y * ref.x,
  );
  n0 = n0.normalize();
  const frames = [n0];
  for (let i = 1; i < n; i++) {
    const t = tangents[i];
    const prev = frames[i - 1];
    const d = prev.x * t.x + prev.y * t.y + prev.z * t.z;
    const proj = new Vec3(prev.x - d * t.x, prev.y - d * t.y, prev.z - d * t.z);
    frames.push(proj.length() > 1e-8 ? proj.normalize() : n0.clone());
  }
  const P = [], U = [], I = [];
  const ring = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], t = tangents[i], nv = frames[i];
    const b = new Vec3(t.y * nv.z - t.z * nv.y, t.z * nv.x - t.x * nv.z, t.x * nv.y - t.y * nv.x);
    const corners = [
      [p.x + nv.x * halfA + b.x * halfB, p.y + nv.y * halfA + b.y * halfB, p.z + nv.z * halfA + b.z * halfB],
      [p.x + nv.x * halfA - b.x * halfB, p.y + nv.y * halfA - b.y * halfB, p.z + nv.z * halfA - b.z * halfB],
      [p.x - nv.x * halfA - b.x * halfB, p.y - nv.y * halfA - b.y * halfB, p.z - nv.z * halfA - b.z * halfB],
      [p.x - nv.x * halfA + b.x * halfB, p.y - nv.y * halfA + b.y * halfB, p.z - nv.z * halfA + b.z * halfB],
    ];
    const base = P.length / 3;
    for (let k = 0; k < 4; k++) {
      P.push(corners[k][0], corners[k][1], corners[k][2]);
      U.push(i / (n - 1), k / 4);
    }
    ring.push(base);
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      _quad(I, ring[i] + k, ring[i + 1] + k, ring[i + 1] + k2, ring[i] + k2);
    }
  }
  _quad(I, ring[0], ring[0] + 1, ring[0] + 2, ring[0] + 3);
  _quad(I, ring[n - 1] + 3, ring[n - 1] + 2, ring[n - 1] + 1, ring[n - 1]);
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'rectBeam' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 屋面高度：凹曲坡面 + 四角起翹；style='hip' 四坡攢尖、'gable' 入母屋 */
function _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style) {
  let s;
  if (style === 'gable') {
    const gableStart = 0.52;
    const au = Math.abs(u);
    const hip = au <= gableStart ? 0 : (au - gableStart) / (1 - gableStart);
    s = Math.max(Math.abs(v), hip);
  } else {
    s = Math.max(Math.abs(u), Math.abs(v));
  }
  s = Math.min(1, Math.max(0, s));
  const curvePower = 1 + 3.4 * eaveCurve; // eaveCurve 真實作用於頂點：>0 時坡面下凹
  const slope = eaveY + (ridgeY - eaveY) * Math.pow(1 - s, curvePower);
  const corner = Math.pow(Math.abs(u * v), 2) * Math.pow(s, 3); // 僅四角起翹
  return slope + eaveLift * corner;
}

/** 真實網格屋面：上表面 + 下表面（厚 roofThickness）+ 四周側壁 */
function _roofGeometry({ halfX, halfZ, eaveY, ridgeY, thickness, eaveLift, eaveCurve, segments, style }) {
  const n = segments;
  const rows = n + 1;
  const layerSize = rows * rows;
  const P = [], U = [], I = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i <= n; i++) {
      const u = -1 + (2 * i) / n;
      for (let j = 0; j <= n; j++) {
        const v = -1 + (2 * j) / n;
        const y = _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style);
        P.push(u * halfX, y - layer * thickness, v * halfZ);
        U.push((u + 1) / 2, (v + 1) / 2);
      }
    }
  }
  const top = (i, j) => i * rows + j;
  const bot = (i, j) => layerSize + i * rows + j;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      _quad(I, top(i, j), top(i, j + 1), top(i + 1, j + 1), top(i + 1, j));       // 上表面 +Y
      _quad(I, bot(i, j), bot(i + 1, j), bot(i + 1, j + 1), bot(i, j + 1));       // 下表面 -Y
    }
  }
  for (let i = 0; i < n; i++) _quad(I, top(i, 0), top(i + 1, 0), bot(i + 1, 0), bot(i, 0));       // -Z
  for (let j = 0; j < n; j++) _quad(I, top(n, j), top(n, j + 1), bot(n, j + 1), bot(n, j));       // +X
  for (let i = n; i > 0; i--) _quad(I, top(i, n), top(i - 1, n), bot(i - 1, n), bot(i, n));       // +Z
  for (let j = n; j > 0; j--) _quad(I, top(0, j), top(0, j - 1), bot(0, j - 1), bot(0, j));       // -X
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'roof' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

/** 瓦壟、屋脊與檐口滾邊：皆為沿真實屋面高度取樣的 sweep */
function _roofDetails({ halfX, halfZ, eaveY, ridgeY, eaveLift, eaveCurve, style, ribCount, ribRadius }) {
  const lift = (u, v) => _roofHeight(u, v, eaveY, ridgeY, eaveLift, eaveCurve, style) + ribRadius * 0.7;
  const at = (u, v) => new Vec3(u * halfX, lift(u, v), v * halfZ);
  const parts = [];
  const ribSteps = 5;

  // 四面斜坡的放射狀瓦壟
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [du, dv] of dirs) {
    for (let k = 0; k < ribCount; k++) {
      const f = -0.86 + (1.72 * (k + 0.5)) / ribCount;
      const path = [];
      for (let s = 0; s <= ribSteps; s++) {
        const t = 0.08 + (0.9 * s) / ribSteps;
        path.push(du !== 0 ? at(du * t, f * t) : at(f * t, dv * t));
      }
      parts.push(createSweep({ path, radius: ribRadius, radialSegments: 4, capStart: false, capEnd: false }));
    }
  }

  // 屋脊 / 垂脊
  const ridgeRadius = ribRadius * 2.1;
  if (style === 'gable') {
    const start = -0.52;
    const path = [];
    for (let i = 0; i <= 6; i++) path.push(at(start + (1.04 * i) / 6, 0));
    parts.push(createSweep({ path, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rp = [];
        for (let i = 0; i <= 5; i++) {
          const t = i / 5;
          rp.push(at(sx * (0.52 + 0.48 * t), sz * t));
        }
        parts.push(createSweep({ path: rp, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
  } else {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rp = [];
        for (let i = 0; i <= 5; i++) {
          const t = i / 5;
          rp.push(at(sx * t, sz * t));
        }
        parts.push(createSweep({ path: rp, radius: ridgeRadius, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
  }

  // 檐口滾邊
  const edgeSteps = 8;
  for (let side = 0; side < 4; side++) {
    const ep = [];
    for (let i = 0; i <= edgeSteps; i++) {
      const t = -1 + (2 * i) / edgeSteps;
      if (side === 0) ep.push(at(t, -1));
      else if (side === 1) ep.push(at(1, t));
      else if (side === 2) ep.push(at(-t, 1));
      else ep.push(at(-1, -t));
    }
    parts.push(createSweep({ path: ep, radius: ribRadius * 1.35, radialSegments: 5, capStart: false, capEnd: false }));
  }
  return parts;
}

/** 拱橋橋面：分段薄板（上/下表面 + 兩側 + 兩端），真實跟隨拱形 */
function _archDeck(span, width, rise, segments, thickness) {
  const rows = segments + 1;
  const layerSize = rows * 2;
  const P = [], U = [], I = [];
  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i < rows; i++) {
      const t = i / segments;
      const x = (t - 0.5) * span;
      const y = rise * (1 - Math.pow(2 * t - 1, 2)) - layer * thickness;
      for (let j = 0; j < 2; j++) {
        P.push(x, y, (j - 0.5) * width);
        U.push(t, j);
      }
    }
  }
  const top = (i, j) => i * 2 + j;
  const bot = (i, j) => layerSize + i * 2 + j;
  for (let i = 0; i < segments; i++) {
    _quad(I, top(i, 0), top(i, 1), top(i + 1, 1), top(i + 1, 0));
    _quad(I, bot(i, 0), bot(i + 1, 0), bot(i + 1, 1), bot(i, 1));
    _quad(I, top(i, 0), top(i + 1, 0), bot(i + 1, 0), bot(i, 0));
    _quad(I, top(i, 1), bot(i, 1), bot(i + 1, 1), top(i + 1, 1));
  }
  _quad(I, top(0, 0), bot(0, 0), bot(0, 1), top(0, 1));
  _quad(I, top(segments, 1), bot(segments, 1), bot(segments, 0), top(segments, 0));
  const g = new Geometry({ positions: P, uvs: U, indices: I, name: 'archDeck' });
  g.computeNormals();
  g.computeBounds();
  return g;
}

// ---------- createPagoda ----------

/**
 * 五重塔：石基座 + 逐層柱壁窗欄杆 + 曲線起翹屋頂 + 斗拱 + 懸燈 + 相輪。
 * 每層寬度依 taper 收分，高度按 tierHeight/baseTierHeight 累加，相輪計入 spireTop。
 */
function createPagoda(options = {}) {
  const p = _opts(options, 'createPagoda');
  const {
    tiers = 5, baseWidth = 4.2, tierHeight = 2.3, baseTierHeight = 2.9,
    taper = 0.86, roofOverhang = 0.95, roofThickness = 0.14,
    eaveLift = 0.34, eaveCurve = 0.22, columnRadius = 0.11,
    railing = true, brackets = true, lanterns = true, spireHeight = 4.6,
    core = true, materials,
  } = p;

  const T = _int(tiers, 'createPagoda tiers', 1, 24);
  const BW = _pos(baseWidth, 'createPagoda baseWidth');
  const TH = _pos(tierHeight, 'createPagoda tierHeight');
  const BTH = _pos(baseTierHeight, 'createPagoda baseTierHeight');
  const TP = _num(taper, 'createPagoda taper');
  if (!(TP > 0 && TP <= 1)) throw new Error('PrismRT: createPagoda taper must be in (0, 1]');
  const OV = _nonNeg(roofOverhang, 'createPagoda roofOverhang');
  const RT = _pos(roofThickness, 'createPagoda roofThickness');
  const LIFT = _nonNeg(eaveLift, 'createPagoda eaveLift');
  const CURVE = _nonNeg(eaveCurve, 'createPagoda eaveCurve');
  const CR = _pos(columnRadius, 'createPagoda columnRadius');
  const SH = _pos(spireHeight, 'createPagoda spireHeight');
  const hasRailing = _bool(railing, 'createPagoda railing');
  const hasBrackets = _bool(brackets, 'createPagoda brackets');
  const hasLanterns = _bool(lanterns, 'createPagoda lanterns');
  const hasCore = _bool(core, 'createPagoda core');
  const overrides = _materialOverrides(materials, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone', 'lantern'], 'createPagoda materials');
  const mats = _materialSet(overrides, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone']);
  const lanternMat = overrides.lantern ?? _emissive(0xffb060, 3, 'pagoda_lantern');
  if (!(BW / 2 > CR * 2)) throw new Error('PrismRT: createPagoda baseWidth is too small for columnRadius');

  const group = new Group('pagoda');

  // 石基座（頂面 y=0）
  const baseW = BW * 1.12;
  const baseGeo = mergeGeometries([
    _moved(createBeveledBox({ width: baseW, height: 0.42, depth: baseW, radius: 0.03, bevelSegments: 2, pivot: 'bottom' }), 0, -0.42, 0),
    _moved(createBeveledBox({ width: baseW * 0.9, height: 0.18, depth: baseW * 0.9, radius: 0.02, bevelSegments: 2, pivot: 'bottom' }), 0, -0.18, 0),
  ]);
  baseGeo.name = 'pagoda_base';
  group.add(new Mesh(baseGeo, mats.stone, { name: 'pagoda_base' }));

  const lanternProfile = [
    [0, -0.11], [0.055, -0.11], [0.075, -0.08], [0.085, 0], [0.075, 0.08], [0.055, 0.11], [0, 0.11],
  ];
  const lanternGeo = createLathe({ profile: lanternProfile, segments: 10 });

  let floorY = 0;
  let topY = 0;
  for (let i = 0; i < T; i++) {
    const idx = i + 1;
    const w = BW * Math.pow(TP, i);
    const th = i === 0 ? BTH : TH;
    const half = w / 2;
    const roofBaseY = floorY + th;
    const roofRise = Math.max(0.5, w * 0.32);
    const ridgeY = roofBaseY + roofRise;
    topY = ridgeY;

    const tier = new Group(`pagoda_tier_${idx}`);
    const inset = CR * 1.6;
    const cx = half - inset;
    const cz = half - inset;
    const colMidY = floorY + th / 2;

    // 朱紅柱：四角 + 四邊中柱
    const colParts = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) colParts.push(_cylAt(CR, th, sx * cx, colMidY, sz * cz));
      colParts.push(_cylAt(CR, th, sx * cx, colMidY, 0));
      colParts.push(_cylAt(CR, th, 0, colMidY, sx * cz));
    }
    const colsGeo = mergeGeometries(colParts);
    colsGeo.name = `pagoda_tier_${idx}_columns`;
    tier.add(new Mesh(colsGeo, mats.vermilion, { name: `pagoda_tier_${idx}_columns` }));

    // 白灰泥壁（底層正面留門洞）
    const wallH = th * 0.74;
    const wallBase = floorY + 0.06;
    const wallParts = [];
    if (i === 0) {
      const door = w * 0.22;
      const side = (w - 2 * inset - door) / 2;
      const zFace = cz - inset * 0.35;
      for (const sz of [-1, 1]) {
        wallParts.push(_boxAt(side, wallH, 0.07, -(door + side) / 2, wallBase, sz * zFace));
        wallParts.push(_boxAt(side, wallH, 0.07, (door + side) / 2, wallBase, sz * zFace));
      }
    } else {
      for (const sz of [-1, 1]) wallParts.push(_boxAt(w - 2 * inset, wallH, 0.07, 0, wallBase, sz * (cz - inset * 0.35)));
    }
    for (const sx of [-1, 1]) wallParts.push(_boxAt(0.07, wallH, w - 2 * inset, sx * (cx - inset * 0.35), wallBase, 0));
    const wallsGeo = mergeGeometries(wallParts);
    wallsGeo.name = `pagoda_tier_${idx}_walls`;
    tier.add(new Mesh(wallsGeo, mats.plaster, { name: `pagoda_tier_${idx}_walls` }));

    // 深木格柵窗：四面各二窗，每窗框 + 三直欞 + 二橫欞
    const winParts = [];
    const winW = w * 0.18;
    const winH = th * 0.34;
    const winY = floorY + th * 0.46;
    const bar = Math.max(0.018, CR * 0.22);
    const addWindow = (x, z, alongX) => {
      const bw = alongX ? winW : bar;
      const bd = alongX ? bar : winW;
      winParts.push(_moved(_box(bw, bar, bd), x, winY + winH / 2, z));
      winParts.push(_moved(_box(bw, bar, bd), x, winY - winH / 2, z));
      winParts.push(_moved(_box(bw, winH, bd), x, winY, z));
      for (let k = 0; k < 3; k++) {
        const off = ((k + 1) / 4 - 0.5) * winW;
        winParts.push(alongX
          ? _moved(_box(bar, winH, bar), x + off, winY, z)
          : _moved(_box(bar, winH, bar), x, winY, z + off));
      }
      for (let k = 0; k < 2; k++) {
        const off = ((k + 1) / 3 - 0.5) * winH;
        winParts.push(alongX
          ? _moved(_box(winW, bar, bar), x, winY + off, z)
          : _moved(_box(bar, bar, winW), x, winY + off, z));
      }
    };
    for (const sx of [-1, 1]) {
      const xFace = sx * (cx + CR * 0.4);
      for (const k of [-1, 1]) addWindow(xFace, k * w * 0.26, false);
      for (const k of [-1, 1]) addWindow(k * w * 0.26, sx * (cz + CR * 0.4), true);
    }
    const windowsGeo = mergeGeometries(winParts);
    windowsGeo.name = `pagoda_tier_${idx}_windows`;
    tier.add(new Mesh(windowsGeo, mats.darkWood, { name: `pagoda_tier_${idx}_windows` }));

    // 陽台欄杆
    if (hasRailing) {
      const railParts = [];
      const rY = roofBaseY - 0.04;
      const reach = half + OV * 0.55;
      const postH = 0.34;
      for (let side = 0; side < 4; side++) {
        const alongX = side < 2;
        const fixed = side % 2 === 0 ? -reach : reach;
        for (let k = 0; k <= 5; k++) {
          const t = -reach + (2 * reach * k) / 5;
          railParts.push(alongX
            ? _boxAt(0.05, postH, 0.05, t, rY, fixed)
            : _boxAt(0.05, postH, 0.05, fixed, rY, t));
        }
        for (const hh of [0.12, 0.3]) {
          railParts.push(alongX
            ? _moved(_box(2 * reach, 0.04, 0.05), 0, rY + hh, fixed)
            : _moved(_box(0.05, 0.04, 2 * reach), fixed, rY + hh, 0));
        }
      }
      const railGeo = mergeGeometries(railParts);
      railGeo.name = `pagoda_tier_${idx}_railing`;
      tier.add(new Mesh(railGeo, mats.vermilion, { name: `pagoda_tier_${idx}_railing` }));
    }

    // 檐下斗拱
    if (hasBrackets) {
      const bracketParts = [];
      const by = roofBaseY - 0.16;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const bxx = sx * cx, bzz = sz * cz;
          bracketParts.push(_boxAt(CR * 3.4, 0.055, CR * 1.3, bxx, by, bzz));
          bracketParts.push(_boxAt(CR * 1.3, 0.055, CR * 3.4, bxx, by + 0.06, bzz));
          bracketParts.push(_boxAt(CR * 2.6, 0.05, CR * 2.6, bxx, by + 0.12, bzz));
        }
      }
      for (const sx of [-1, 1]) {
        bracketParts.push(_boxAt(CR * 3.0, 0.05, CR * 1.2, sx * cx, by, 0));
        bracketParts.push(_boxAt(CR * 1.2, 0.05, CR * 3.0, 0, by, sx * cz));
      }
      const bracketGeo = mergeGeometries(bracketParts);
      bracketGeo.name = `pagoda_tier_${idx}_brackets`;
      tier.add(new Mesh(bracketGeo, mats.darkWood, { name: `pagoda_tier_${idx}_brackets` }));
    }

    // 曲線起翹屋頂：凹曲屋面 + 瓦壟 + 垂脊 + 檐口
    const roofArgs = {
      halfX: half + OV, halfZ: half + OV, eaveY: roofBaseY, ridgeY,
      thickness: RT, eaveLift: LIFT, eaveCurve: CURVE, segments: 14, style: 'hip',
    };
    const roofGeo = mergeGeometries([
      _roofGeometry(roofArgs),
      ..._roofDetails({ ...roofArgs, ribCount: 7, ribRadius: 0.03 }),
    ]);
    roofGeo.name = `pagoda_roof_${idx}`;
    tier.add(new Mesh(roofGeo, mats.roof, { name: `pagoda_roof_${idx}` }));

    // 四角懸掛紙燈籠
    if (hasLanterns) {
      const lParts = [];
      const reach = half + OV * 0.5;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          lParts.push(_moved(lanternGeo, sx * reach, roofBaseY - 0.42, sz * reach));
        }
      }
      const lGeo = mergeGeometries(lParts);
      lGeo.name = `pagoda_lantern_${idx}`;
      tier.add(new Mesh(lGeo, lanternMat, { name: `pagoda_lantern_${idx}`, castShadow: false }));
    }

    group.add(tier);
    floorY = roofBaseY + roofRise * 0.62;
  }

  // 相輪：lathe 九輪 + 寶珠
  const spireProfile = [[0, 0], [0.17, 0.02], [0.17, 0.06], [0, 0.09]];
  for (let k = 0; k < 9; k++) {
    const y0 = 0.13 + k * (SH * 0.082);
    const r = 0.34 * (1 - (0.6 * k) / 9);
    spireProfile.push([0, y0], [r, y0 + 0.012], [r, y0 + 0.032], [0, y0 + 0.05]);
  }
  spireProfile.push([0, SH * 0.75], [0.12, SH * 0.84], [0.19, SH * 0.9], [0.16, SH * 0.95], [0.08, SH * 0.99], [0, SH]);
  const spire = new Group('pagoda_spire');
  const spireGeo = _moved(createLathe({ profile: spireProfile, segments: 16 }), 0, topY, 0);
  spireGeo.name = 'pagoda_spire_rings';
  spire.add(new Mesh(spireGeo, mats.gold, { name: 'pagoda_spire_rings' }));
  group.add(spire);

  if (hasCore) {
    const coreGeo = _cylAt(CR * 0.7, topY, 0, topY / 2, 0, 8);
    coreGeo.name = 'pagoda_core';
    group.add(new Mesh(coreGeo, mats.darkWood, { name: 'pagoda_core' }));
  }

  group.userData = { tiers: T, tierHeight: TH, topY, spireTop: topY + SH };
  return group;
}

// ---------- createTempleHall ----------

/** 本堂／大殿：柱列、白壁格栅、入母屋風曲線大屋頂、正脊鬼瓦、石階、檐下斗拱。 */
function createTempleHall(options = {}) {
  const p = _opts(options, 'createTempleHall');
  const {
    width = 10, depth = 6.5, height = 4.2, roofHeight = 2.7, roofOverhang = 1.1,
    eaveLift = 0.32, eaveCurve = 0.25, columns = 6, wallPanels = true,
    steps = 4, ridgeOrnaments = true, materials,
  } = p;

  const W = _pos(width, 'createTempleHall width');
  const D = _pos(depth, 'createTempleHall depth');
  const H = _pos(height, 'createTempleHall height');
  const RH = _pos(roofHeight, 'createTempleHall roofHeight');
  const OV = _nonNeg(roofOverhang, 'createTempleHall roofOverhang');
  const LIFT = _nonNeg(eaveLift, 'createTempleHall eaveLift');
  const CURVE = _nonNeg(eaveCurve, 'createTempleHall eaveCurve');
  const C = _int(columns, 'createTempleHall columns', 2, 24);
  const S = _int(steps, 'createTempleHall steps', 0, 24);
  const walls = _bool(wallPanels, 'createTempleHall wallPanels');
  const ornaments = _bool(ridgeOrnaments, 'createTempleHall ridgeOrnaments');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone'], 'createTempleHall materials'),
    ['vermilion', 'darkWood', 'plaster', 'roof', 'gold', 'stone'],
  );
  if (!(W / 2 > 0.5)) throw new Error('PrismRT: createTempleHall width is too small');
  if (!(D / 2 > 0.5)) throw new Error('PrismRT: createTempleHall depth is too small');

  const group = new Group('temple_hall');

  // 石臺基（頂面 y=0）
  const baseGeo = mergeGeometries([
    _moved(createBeveledBox({ width: W + 0.9, height: 0.4, depth: D + 0.9, radius: 0.04, bevelSegments: 2, pivot: 'bottom' }), 0, -0.4, 0),
    _moved(createBeveledBox({ width: W + 0.5, height: 0.14, depth: D + 0.5, radius: 0.02, bevelSegments: 2, pivot: 'bottom' }), 0, -0.14, 0),
  ]);
  baseGeo.name = 'temple_base';
  group.add(new Mesh(baseGeo, mats.stone, { name: 'temple_base' }));

  const body = new Group('hall_body');
  const colR = Math.min(0.17, W / (C * 6));
  const marginX = W / 2 - colR - 0.18;
  const marginZ = D / 2 - colR - 0.18;
  const colParts = [];
  for (let k = 0; k < C; k++) {
    const x = -marginX + (2 * marginX * k) / (C - 1);
    colParts.push(_cylAt(colR, H, x, H / 2, -marginZ, 12));
    colParts.push(_cylAt(colR, H, x, H / 2, marginZ, 12));
  }
  const colGeo = mergeGeometries(colParts);
  colGeo.name = 'hall_columns';
  body.add(new Mesh(colGeo, mats.vermilion, { name: 'hall_columns' }));

  if (walls) {
    const wallParts = [];
    const wallH = H * 0.8;
    const doorW = W * 0.2;
    const wallBase = 0.04;
    for (const sz of [-1, 1]) {
      if (sz > 0) {
        const side = (W - doorW) / 2;
        for (const sx of [-1, 1]) wallParts.push(_boxAt(side, wallH, 0.09, sx * (doorW + side) / 2, wallBase, sz * (marginZ - 0.06)));
      } else {
        wallParts.push(_boxAt(W - 0.4, wallH, 0.09, 0, wallBase, sz * (marginZ - 0.06)));
      }
    }
    for (const sx of [-1, 1]) wallParts.push(_boxAt(0.09, wallH, D - 0.4, sx * (marginX - 0.06), wallBase, 0));
    const wallGeo = mergeGeometries(wallParts);
    wallGeo.name = 'hall_walls';
    body.add(new Mesh(wallGeo, mats.plaster, { name: 'hall_walls' }));

    const lattice = [];
    const bar = 0.03;
    const addPanel = (x, z, alongX, pw, ph, cy) => {
      const bw = alongX ? pw : bar, bd = alongX ? bar : pw;
      lattice.push(_moved(_box(bw, bar, bd), x, cy + ph / 2, z));
      lattice.push(_moved(_box(bw, bar, bd), x, cy - ph / 2, z));
      for (let k = 0; k < 4; k++) {
        lattice.push(alongX
          ? _moved(_box(bar, ph, bar), x + ((k + 1) / 5 - 0.5) * pw, cy, z)
          : _moved(_box(bar, ph, bar), x, cy, z + ((k + 1) / 5 - 0.5) * pw));
      }
      for (let k = 0; k < 3; k++) {
        lattice.push(alongX
          ? _moved(_box(pw, bar, bar), x, cy + ((k + 1) / 4 - 0.5) * ph, z)
          : _moved(_box(bar, bar, pw), x, cy + ((k + 1) / 4 - 0.5) * ph, z));
      }
    };
    for (const sz of [-1, 1]) {
      const z = sz * (marginZ + 0.02);
      const panelCenter = (doorW + (W - doorW) / 2) / 2;
      for (const sx of [-1, 1]) addPanel(sx * panelCenter, z, true, (W - doorW) * 0.4, H * 0.5, H * 0.46);
    }
    for (const sx of [-1, 1]) {
      for (const k of [-1, 1]) addPanel(sx * (marginX + 0.02), k * D * 0.23, false, D * 0.3, H * 0.5, H * 0.46);
    }
    const latticeGeo = mergeGeometries(lattice);
    latticeGeo.name = 'hall_lattice';
    body.add(new Mesh(latticeGeo, mats.darkWood, { name: 'hall_lattice' }));
  }

  // 額枋與斗拱
  const beamParts = [];
  for (const sz of [-1, 1]) beamParts.push(_moved(_box(2 * marginX + 0.3, 0.16, 0.2), 0, H - 0.08, sz * marginZ));
  for (const sx of [-1, 1]) beamParts.push(_moved(_box(0.2, 0.16, 2 * marginZ + 0.3), sx * marginX, H - 0.08, 0));
  for (let k = 0; k < C; k++) {
    const x = -marginX + (2 * marginX * k) / (C - 1);
    for (const sz of [-1, 1]) beamParts.push(_boxAt(0.42, 0.09, 0.16, x, H + 0.08, sz * marginZ));
  }
  const beamGeo = mergeGeometries(beamParts);
  beamGeo.name = 'hall_beams';
  body.add(new Mesh(beamGeo, mats.vermilion, { name: 'hall_beams' }));
  group.add(body);

  // 入母屋風曲線大屋頂
  const roofArgs = {
    halfX: W / 2 + OV, halfZ: D / 2 + OV, eaveY: H, ridgeY: H + RH,
    thickness: Math.max(0.12, RH * 0.055), eaveLift: LIFT, eaveCurve: CURVE, segments: 16, style: 'gable',
  };
  const roofGeo = mergeGeometries([
    _roofGeometry(roofArgs),
    ..._roofDetails({ ...roofArgs, ribCount: 9, ribRadius: 0.042 }),
  ]);
  roofGeo.name = 'roof';
  group.add(new Mesh(roofGeo, mats.roof, { name: 'roof' }));

  if (ornaments) {
    const ridgePath = [
      new Vec3(-roofArgs.halfX * 0.52, H + RH + 0.06, 0),
      new Vec3(0, H + RH + 0.06, 0),
      new Vec3(roofArgs.halfX * 0.52, H + RH + 0.06, 0),
    ];
    const ridgeGeo = _rectBeam(ridgePath, 0.11, 0.13);
    ridgeGeo.name = 'ridge_main';
    group.add(new Mesh(ridgeGeo, mats.roof, { name: 'ridge_main' }));

    const oniProfile = [[0, 0], [0.12, 0.01], [0.16, 0.08], [0.1, 0.18], [0.05, 0.24], [0, 0.26]];
    for (const sx of [-1, 1]) {
      const oniGeo = _moved(createLathe({ profile: oniProfile, segments: 8 }), sx * roofArgs.halfX * 0.52, H + RH + 0.04, 0);
      oniGeo.name = `ridge_onigawara_${sx < 0 ? 0 : 1}`;
      group.add(new Mesh(oniGeo, mats.gold, { name: `ridge_onigawara_${sx < 0 ? 0 : 1}` }));
    }
  }

  // 正面石階
  if (S > 0) {
    const stepParts = [];
    const stepW = Math.min(2.4, W * 0.32);
    const stepH = 0.15, stepD = 0.36;
    for (let i = 0; i < S; i++) {
      const topY = -0.03 - i * stepH;
      stepParts.push(_boxAt(stepW, stepH, stepD, 0, topY - stepH, D / 2 + OV + 0.18 + i * stepD * 0.82));
    }
    const stepGeo = mergeGeometries(stepParts);
    stepGeo.name = 'steps';
    group.add(new Mesh(stepGeo, mats.stone, { name: 'steps' }));
  }

  group.userData = { width: W, depth: D, height: H, roofTop: H + RH };
  return group;
}

// ---------- createToriiGate ----------

/** 朱紅鳥居：微內傾兩柱、貫、上緣微翹的笠木／島木、額束。 */
function createToriiGate(options = {}) {
  const p = _opts(options, 'createToriiGate');
  const { width = 3.4, height = 3.4, pillarRadius = 0.17, topBeam = 0.34, materials } = p;
  const W = _pos(width, 'createToriiGate width');
  const H = _pos(height, 'createToriiGate height');
  const R = _pos(pillarRadius, 'createToriiGate pillarRadius');
  const TB = _pos(topBeam, 'createToriiGate topBeam');
  if (!(R < W / 2)) throw new Error('PrismRT: createToriiGate pillarRadius must be < width/2');
  if (!(TB < H / 2)) throw new Error('PrismRT: createToriiGate topBeam must be < height/2');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood'], 'createToriiGate materials'),
    ['vermilion', 'darkWood'],
  );

  const group = new Group('torii');
  for (const sx of [-1, 1]) {
    const x0 = sx * W / 2;
    const pillar = createSweep({
      path: [
        new Vec3(x0, 0, 0),
        new Vec3(x0 * 0.99, H * 0.5, 0),
        new Vec3(x0 * 0.965, H, 0),
      ],
      radius: R,
      radialSegments: 12,
      capStart: true,
      capEnd: true,
    });
    pillar.name = `torii_pillar_${sx < 0 ? 0 : 1}`;
    group.add(new Mesh(pillar, mats.vermilion, { name: `torii_pillar_${sx < 0 ? 0 : 1}` }));
  }

  const nuki = _moved(_box(W + 0.5, TB * 0.5, TB * 0.7), 0, H * 0.68, 0);
  nuki.name = 'torii_nuki';
  group.add(new Mesh(nuki, mats.vermilion, { name: 'torii_nuki' }));

  const lift = TB * 0.6;
  const capPath = (yOffset, scale) => [
    new Vec3(-W / 2 - 0.55 * scale, H + lift * scale + yOffset, 0),
    new Vec3(-W / 2 - 0.28 * scale, H + lift * 0.55 * scale + yOffset, 0),
    new Vec3(-W / 2, H + 0.02 + yOffset, 0),
    new Vec3(0, H + 0.06 + yOffset, 0),
    new Vec3(W / 2, H + 0.02 + yOffset, 0),
    new Vec3(W / 2 + 0.28 * scale, H + lift * 0.55 * scale + yOffset, 0),
    new Vec3(W / 2 + 0.55 * scale, H + lift * scale + yOffset, 0),
  ];
  const kasagi = _rectBeam(capPath(0, 1), TB * 0.38, TB * 0.5);
  kasagi.name = 'torii_kasagi';
  group.add(new Mesh(kasagi, mats.vermilion, { name: 'torii_kasagi' }));

  const shimaki = _rectBeam(capPath(-TB * 0.52, 0.94), TB * 0.26, TB * 0.4);
  shimaki.name = 'torii_shimaki';
  group.add(new Mesh(shimaki, mats.vermilion, { name: 'torii_shimaki' }));

  const gaku = _moved(_box(TB * 0.6, H * 0.12, TB * 0.42), 0, H * 0.85, 0);
  gaku.name = 'torii_gakuzuka';
  group.add(new Mesh(gaku, mats.darkWood, { name: 'torii_gakuzuka' }));
  return group;
}

// ---------- createRedBridge ----------

/** 朱紅拱橋：拱形橋面、兩側扶手 sweep、立柱與寶珠、兩端石橋墩。 */
function createRedBridge(options = {}) {
  const p = _opts(options, 'createRedBridge');
  const {
    span = 6, width = 1.7, rise = 1.15, segments = 28,
    railHeight = 0.85, railPosts = 9, deckThickness = 0.08, materials,
  } = p;
  const SP = _pos(span, 'createRedBridge span');
  const W = _pos(width, 'createRedBridge width');
  const RISE = _pos(rise, 'createRedBridge rise');
  const SEG = _int(segments, 'createRedBridge segments', 4, 256);
  const RH = _pos(railHeight, 'createRedBridge railHeight');
  const RP = _int(railPosts, 'createRedBridge railPosts', 2, 64);
  const DT = _pos(deckThickness, 'createRedBridge deckThickness');
  const mats = _materialSet(
    _materialOverrides(materials, ['vermilion', 'darkWood', 'stone'], 'createRedBridge materials'),
    ['vermilion', 'darkWood', 'stone'],
  );
  if (!(DT < RISE)) throw new Error('PrismRT: createRedBridge deckThickness must be < rise');

  const group = new Group('red_bridge');
  const archY = (t) => RISE * (1 - Math.pow(2 * t - 1, 2));

  const deckGeo = _archDeck(SP, W, RISE, SEG, DT);
  deckGeo.name = 'bridge_deck';
  group.add(new Mesh(deckGeo, mats.darkWood, { name: 'bridge_deck' }));

  const railPathSteps = Math.max(SEG, 24);
  for (const sz of [-1, 1]) {
    const z = sz * (W / 2 - 0.04);
    const railPath = [];
    for (let i = 0; i <= railPathSteps; i++) {
      const t = i / railPathSteps;
      railPath.push(new Vec3((t - 0.5) * SP, archY(t) + RH, z));
    }
    const railGeo = _rectBeam(railPath, 0.055, 0.055);
    railGeo.name = `bridge_rail_${sz < 0 ? 0 : 1}`;
    group.add(new Mesh(railGeo, mats.vermilion, { name: `bridge_rail_${sz < 0 ? 0 : 1}` }));

    const postParts = [];
    for (let i = 0; i < RP; i++) {
      const t = i / (RP - 1);
      const x = (t - 0.5) * SP;
      const base = archY(t) + DT * 0.4;
      const h = archY(t) + RH - base;
      postParts.push(_boxAt(0.075, h, 0.075, x, base, z));
      postParts.push(_moved(createSphere({ radius: 0.055, widthSegments: 8, heightSegments: 5 }), x, archY(t) + RH + 0.05, z));
    }
    const postGeo = mergeGeometries(postParts);
    postGeo.name = `bridge_posts_${sz < 0 ? 0 : 1}`;
    group.add(new Mesh(postGeo, mats.vermilion, { name: `bridge_posts_${sz < 0 ? 0 : 1}` }));
  }

  for (const sx of [-1, 1]) {
    const pierGeo = _moved(
      createBeveledBox({ width: 0.52, height: 0.72, depth: W + 0.28, radius: 0.03, bevelSegments: 2, pivot: 'bottom' }),
      sx * SP / 2, -0.72, 0,
    );
    pierGeo.name = `bridge_pier_${sx < 0 ? 0 : 1}`;
    group.add(new Mesh(pierGeo, mats.stone, { name: `bridge_pier_${sx < 0 ? 0 : 1}` }));
  }

  group.userData = { span: SP, width: W, rise: RISE };
  return group;
}

// ---------- createStoneLantern ----------

/** 石燈籠：lathe 基座／竿／中台／笠／寶珠，火袋四面開窗並可發光。 */
function createStoneLantern(options = {}) {
  const p = _opts(options, 'createStoneLantern');
  const { height = 1.5, baseWidth = 0.62, lightColor = 0xffc880, lightStrength = 0, material } = p;
  const H = _pos(height, 'createStoneLantern height');
  const BW = _pos(baseWidth, 'createStoneLantern baseWidth');
  const LC = _hexColor(lightColor, 'createStoneLantern lightColor');
  const LS = _nonNeg(lightStrength, 'createStoneLantern lightStrength');
  let stoneMat;
  if (material === undefined || material === null) stoneMat = _preset('granite', undefined, 'stone');
  else if (material instanceof Material) stoneMat = material;
  else throw new Error('PrismRT: createStoneLantern material must be a Material instance');

  const group = new Group('stone_lantern');
  const addLathe = (name, profile, segments, phiStart = 0) => {
    const geo = createLathe({ profile, segments, phiStart });
    geo.name = name;
    group.add(new Mesh(geo, stoneMat, { name }));
  };

  // 基座
  addLathe('lantern_base', [
    [0, 0], [BW * 0.5, 0], [BW * 0.52, H * 0.03], [BW * 0.42, H * 0.09], [BW * 0.34, H * 0.12], [0, H * 0.12],
  ], 4, Math.PI / 4);
  // 竿
  addLathe('lantern_pole', [
    [0, H * 0.12], [BW * 0.11, H * 0.12], [BW * 0.095, H * 0.4], [BW * 0.13, H * 0.42], [0, H * 0.42],
  ], 12);
  // 中台
  addLathe('lantern_middle', [
    [0, H * 0.42], [BW * 0.26, H * 0.42], [BW * 0.29, H * 0.45], [BW * 0.24, H * 0.5], [0, H * 0.5],
  ], 4, Math.PI / 4);

  // 火袋：上下 lathe 環 + 四角柱，四面留空為窗
  const fireParts = [
    createLathe({ profile: [[0, H * 0.5], [BW * 0.27, H * 0.5], [BW * 0.27, H * 0.525], [0, H * 0.525]], segments: 4, phiStart: Math.PI / 4 }),
    createLathe({ profile: [[0, H * 0.695], [BW * 0.27, H * 0.695], [BW * 0.27, H * 0.72], [0, H * 0.72]], segments: 4, phiStart: Math.PI / 4 }),
  ];
  const postH = H * 0.17;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      fireParts.push(_boxAt(BW * 0.075, postH, BW * 0.075, sx * BW * 0.21, H * 0.525, sz * BW * 0.21));
    }
  }
  const fireGeo = mergeGeometries(fireParts);
  fireGeo.name = 'lantern_firebox';
  group.add(new Mesh(fireGeo, stoneMat, { name: 'lantern_firebox' }));

  // 發光內芯：lightStrength > 0 才發光，否則 emissiveStrength = 0
  const lightMat = _emissive(LC, LS, 'lantern_firebox_light');
  const lightGeo = _moved(_box(BW * 0.34, H * 0.14, BW * 0.34), 0, H * 0.61, 0);
  lightGeo.name = 'lantern_firebox_light';
  group.add(new Mesh(lightGeo, lightMat, { name: 'lantern_firebox_light', castShadow: false }));

  // 笠（傘蓋）
  addLathe('lantern_roof', [
    [0, H * 0.72], [BW * 0.34, H * 0.72], [BW * 0.5, H * 0.78], [BW * 0.46, H * 0.83],
    [BW * 0.28, H * 0.88], [BW * 0.06, H * 0.9], [0, H * 0.9],
  ], 4, Math.PI / 4);
  // 寶珠
  addLathe('lantern_finial', [
    [0, H * 0.9], [BW * 0.08, H * 0.92], [BW * 0.1, H * 0.96], [BW * 0.06, H * 0.99], [0, H],
  ], 12);
  return group;
}

// ---------- createPaperLantern ----------

/** 紙燈籠：略鼓筒形 lathe + 竹骨環，發光色 × strength。 */
function createPaperLantern(options = {}) {
  const p = _opts(options, 'createPaperLantern');
  const { radius = 0.14, height = 0.36, color = 0xff5a3c, strength = 6, ribs = 12 } = p;
  const R = _pos(radius, 'createPaperLantern radius');
  const H = _pos(height, 'createPaperLantern height');
  const C = _hexColor(color, 'createPaperLantern color');
  const S = _nonNeg(strength, 'createPaperLantern strength');
  const RIBS = _int(ribs, 'createPaperLantern ribs', 3, 64);

  const profile = [
    [0, -H / 2], [R * 0.55, -H / 2], [R * 0.8, -H * 0.42], [R, -H * 0.2],
    [R * 1.05, 0], [R, H * 0.2], [R * 0.8, H * 0.42], [R * 0.55, H / 2], [0, H / 2],
  ];
  const parts = [createLathe({ profile, segments: 20 })];

  // 竹骨環：位置沿筒形半徑取樣，閉合 sweep
  const ringRadiusAt = (y) => {
    const a = Math.abs(y) / (H / 2);
    return R * (1.05 - 0.5 * Math.pow(a, 2));
  };
  const ringSegments = 16;
  for (let i = 1; i <= RIBS; i++) {
    const y = -H / 2 + (H * i) / (RIBS + 1);
    const rr = ringRadiusAt(y) + 0.003;
    const path = [];
    for (let j = 0; j < ringSegments; j++) {
      const theta = (2 * Math.PI * j) / ringSegments;
      path.push(new Vec3(rr * Math.sin(theta), y, rr * Math.cos(theta)));
    }
    parts.push(createSweep({ path, radius: 0.005, radialSegments: 5, closed: true }));
  }
  const geo = mergeGeometries(parts);
  geo.name = 'paper_lantern';
  const mat = _emissive(C, S, 'paper_lantern');
  return new Mesh(geo, mat, { name: 'paper_lantern', castShadow: false });
}
__exports["createPagoda"] = createPagoda;
__exports["createTempleHall"] = createTempleHall;
__exports["createToriiGate"] = createToriiGate;
__exports["createRedBridge"] = createRedBridge;
__exports["createStoneLantern"] = createStoneLantern;
__exports["createPaperLantern"] = createPaperLantern;

});

// ---- builders/city_builder.js ----
__def("builders/city_builder.js", function(__exports, __req) {
// PrismRT 都市場景建構器：格構塔、樓宇、路燈（純 CPU；與 AGENTS.md §10 builders → city_builder.js 對應）

const { Vec3, Mat4, clamp } = __req("core/math.js");
const { Geometry, createBeveledBox, createCylinder, createSphere, createSweep, createLathe, transformGeometry, mergeGeometries } = __req("core/geometry.js");
const { Material, hasMaterialPreset } = __req("core/material.js");
const { Group, Mesh } = __req("core/scene.js");

// ---------- 參數驗證與通用助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`PrismRT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _optMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

/** 驗證 materials 角色覆寫表；未知角色大聲失敗，null/undefined 值視為未提供 */
function _materialOverrides(value, allowedKeys, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} must be an object mapping material roles to Material instances`);
  const out = {};
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`PrismRT: ${label} unknown material role "${key}" (allowed: ${allowedKeys.join(', ')})`);
    const m = value[key];
    if (m === null || m === undefined) continue;
    if (!(m instanceof Material)) throw new Error(`PrismRT: ${label}.${key} must be a Material instance`);
    out[key] = m;
  }
  return out;
}

/** 優先使用具名 preset；若該 preset 尚未註冊，退回等義的既有 preset 參數（兩者皆無則大聲失敗） */
function _preset(name, overrides, fallbackName = null, fallbackOverrides = null) {
  if (hasMaterialPreset(name)) return Material.fromPreset(name, overrides);
  if (fallbackName && hasMaterialPreset(fallbackName)) return Material.fromPreset(fallbackName, { ...fallbackOverrides, ...overrides });
  return Material.fromPreset(name, overrides);
}

/** 以平移矩陣轉換幾何（回傳新 Geometry） */
function _moved(geo, x, y, z) {
  return transformGeometry(geo, new Mat4().makeTranslation(x, y, z));
}

/** 垂直圓柱（中心位於 yCenter），可選端蓋 */
function _cylinderAt(radiusTop, radiusBottom, height, x, yCenter, z, radialSegments = 16, capTop = true, capBottom = true) {
  const geo = createCylinder({ radiusTop, radiusBottom, height, radialSegments, heightSegments: 1, capTop, capBottom });
  return _moved(geo, x, yCenter, z);
}

/** 底面對齊 baseY 的倒角盒（bevel 自動夾在尺寸內） */
function _boxAt(width, height, depth, x, baseY, z, bevel = 0.02, bevelSegments = 2) {
  const r = Math.min(bevel, 0.4 * 0.5 * Math.min(width, height, depth));
  const geo = createBeveledBox({ width, height, depth, radius: r, bevelSegments, segments: 1, pivot: 'bottom' });
  return _moved(geo, x, baseY, z);
}

// ---------- createLatticeTower ----------

const TOWER_BANDS = 8;
const TOWER_CORNERS = [[1, 1], [1, -1], [-1, -1], [-1, 1]];

/** 格構塔半寬輪廓：u∈[0,1] 由 baseHalf 凹曲收縮至 topHalf（skytree 較直、tokyo 較彎） */
function _towerHalfWidth(u, baseHalf, topHalf, style) {
  const exponent = style === 'skytree' ? 1.28 : 1.7;
  return topHalf + (baseHalf - topHalf) * Math.pow(1 - u, exponent);
}

function _towerLegRadius(u, legRadius) {
  return legRadius * (1 - 0.42 * u);
}

function _towerBraceRadius(u, braceRadius) {
  return braceRadius * (1 - 0.3 * u);
}

function _towerRingRadius(u, braceRadius) {
  return braceRadius * 1.15 * (1 - 0.2 * u);
}

/** 觀景台半徑：隨該高度塔寬縮放，且略突出格構角點 */
function _towerDeckRadius(u, baseHalf, topHalf, style, deckRadius) {
  const baseWidth = baseHalf * 2;
  const wU = _towerHalfWidth(u, baseHalf, topHalf, style);
  const widthRatio = (2 * wU) / baseWidth;
  return wU * 0.85 + deckRadius * widthRatio;
}

/**
 * 格構塔（東京鐵塔 / 晴空塔風格）：
 * - 4 條漸縮主腿沿凹曲輪廓 sweep（紅白或鋼白分段），每段水平環樑 + 四面 X 斜撐
 * - 內部核心筒（圓柱 + 檢修環）
 * - deckFloors 指定之觀景台（tokyo：多層圓盤 + 玻璃窗帶 + 欄杆；skytree：扁球觀景艙 + 玻璃帶）
 * - 頂部天線桅杆（多段漸縮 + 接環 + 平台/橫臂 + 尖端）
 * 子物件：tower_band_<b>、tower_core、tower_deck_<i>（含 _body/_glass）、tower_antenna。
 */
function createLatticeTower(options = {}) {
  const p = _opts(options, 'createLatticeTower');
  const {
    height = 36, baseWidth = 7.5, topWidth = 1.8, segments = 16, legRadius = 0.22, braceRadius = 0.055,
    style = 'tokyo', deckFloors = [0.36, 0.62], deckRadius = 2.2, antennaHeight = 6, materials = null,
  } = p;
  const H = _pos(height, 'createLatticeTower height');
  const baseW = _pos(baseWidth, 'createLatticeTower baseWidth');
  const topW = _pos(topWidth, 'createLatticeTower topWidth');
  if (!(topW <= baseW)) throw new Error(`PrismRT: createLatticeTower topWidth (${topW}) must be <= baseWidth (${baseW})`);
  const segs = _int(segments, 'createLatticeTower segments', 2, 128);
  const legR = _pos(legRadius, 'createLatticeTower legRadius');
  const braceR = _pos(braceRadius, 'createLatticeTower braceRadius');
  if (!(legR < baseW * 0.5)) throw new Error(`PrismRT: createLatticeTower legRadius (${legR}) must be < baseWidth / 2 (${baseW * 0.5})`);
  if (style !== 'tokyo' && style !== 'skytree') throw new Error(`PrismRT: createLatticeTower style must be "tokyo" or "skytree" (got "${style}")`);
  const dr = _pos(deckRadius, 'createLatticeTower deckRadius');
  const antH = _nonNeg(antennaHeight, 'createLatticeTower antennaHeight');
  if (!Array.isArray(deckFloors)) throw new Error('PrismRT: createLatticeTower deckFloors must be an array of height fractions in (0, 1)');
  const deckFractions = [];
  for (let i = 0; i < deckFloors.length; i++) {
    const f = _num(deckFloors[i], `createLatticeTower deckFloors[${i}]`);
    if (!(f > 0 && f < 1)) throw new Error(`PrismRT: createLatticeTower deckFloors[${i}] must be in (0, 1) (got ${f})`);
    if (i > 0 && !(f > deckFractions[i - 1])) throw new Error('PrismRT: createLatticeTower deckFloors must be strictly increasing');
    deckFractions.push(f);
  }
  const matsIn = _materialOverrides(materials, ['red', 'white', 'deck', 'steel', 'glassBand', 'antenna', 'core'], 'createLatticeTower materials');

  const redMat = matsIn.red ?? _preset('vermilion', {}, 'carPaint', { name: 'vermilion', color: 0xc23b22, metallic: 0, roughness: 0.42, clearcoat: 0.25 });
  const whiteMat = matsIn.white ?? _preset('plaster', {}, null);
  const steelMat = matsIn.steel ?? Material.fromPreset('steel', { name: 'tower_steel', color: 0xc3c7cb, roughness: 0.34 });
  const deckMat = matsIn.deck ?? Material.fromPreset('brushedMetal', { name: 'tower_deck', color: 0xd2d4d6, roughness: 0.42, metallic: 0.6 });
  const glassMat = matsIn.glassBand ?? Material.fromPreset('glass', {
    name: 'tower_glass_band', color: 0xbcd8e6, roughness: 0.1, transmission: 0.82, thickness: 0.02,
    attenuationColor: 0x4a7f96, attenuationDistance: 1.6, doubleSided: false,
  });
  const antennaMat = matsIn.antenna ?? Material.fromPreset('steel', { name: 'tower_antenna', color: 0xdadcdf, roughness: 0.36 });
  const coreMat = matsIn.core ?? Material.fromPreset('concrete', { name: 'tower_core', color: 0x8d8b86, roughness: 0.72 });

  const bandMatFor = (b) => {
    if (style === 'tokyo') return b % 2 === 0 ? redMat : whiteMat;
    return b % 3 === 2 ? whiteMat : steelMat;
  };

  const baseHalf = baseW / 2;
  const topHalf = topW / 2;
  const hw = (u) => _towerHalfWidth(u, baseHalf, topHalf, style);
  const group = new Group('lattice_tower');

  // ----- 格構本體：依 8 個高度帶分桶，每帶合併為單一 Mesh（紅白/鋼白交替） -----
  const bandGeos = [];
  for (let b = 0; b < TOWER_BANDS; b++) bandGeos.push([]);

  // 主腿：每帶 4 條漸縮 sweep（相鄰帶重疊一小段避免接縫）
  const legSub = 4;
  const uOverlap = 0.04 / TOWER_BANDS;
  const bandThickY = H / TOWER_BANDS;
  const curveExp = style === 'skytree' ? 1.28 : 1.7;
  const baseSlope = ((baseHalf - topHalf) * curveExp) / H; // 基部輪廓斜率 |dx/dy|
  const legStartY = Math.min(bandThickY * 0.5, legR * baseSlope * 1.05 + 0.01);
  for (let b = 0; b < TOWER_BANDS; b++) {
    const u0 = b / TOWER_BANDS;
    const u1 = (b + 1) / TOWER_BANDS;
    const lo = b === 0 ? legStartY / H : u0 - uOverlap;
    const hi = b === TOWER_BANDS - 1 ? 1 : u1 + uOverlap;
    for (let ci = 0; ci < 4; ci++) {
      const cx = TOWER_CORNERS[ci][0], cz = TOWER_CORNERS[ci][1];
      const path = [];
      const radii = [];
      for (let i = 0; i <= legSub; i++) {
        const u = lo + (hi - lo) * (i / legSub);
        const w = hw(u);
        path.push(new Vec3(cx * w, u * H, cz * w));
        radii.push(_towerLegRadius(u, legR));
      }
      bandGeos[b].push(createSweep({ path, radius: radii, radialSegments: 10, capStart: true, capEnd: true }));
    }
  }
  // 基腳：4 個混凝土墩座（併入 band 0）
  const footingW = Math.min(Math.max(legR * 5, 0.4), baseW * 0.4);
  const footingH = Math.min(0.6, Math.max(0.15, H * 0.015));
  for (let ci = 0; ci < 4; ci++) {
    bandGeos[0].push(_boxAt(footingW, footingH, footingW, TOWER_CORNERS[ci][0] * baseHalf, 0, TOWER_CORNERS[ci][1] * baseHalf, Math.min(0.06, footingW * 0.12), 2));
  }
  // 每節點水平環樑：4 面各一（端點埋入主腿，免端蓋）；底部環抬高自身半徑使管底恰貼 y=0
  for (let k = 0; k <= segs; k++) {
    const u = k / segs;
    const w = hw(u);
    const rr = _towerRingRadius(u, braceR);
    const y = k === 0 ? rr : u * H;
    const b = Math.min(TOWER_BANDS - 1, Math.floor(u * TOWER_BANDS + 1e-9));
    for (let ci = 0; ci < 4; ci++) {
      const c0 = TOWER_CORNERS[ci], c1 = TOWER_CORNERS[(ci + 1) % 4];
      const a = new Vec3(c0[0] * w, y, c0[1] * w);
      const e = new Vec3(c1[0] * w, y, c1[1] * w);
      bandGeos[b].push(createSweep({ path: [a, e], radius: rr, radialSegments: 6, capStart: false, capEnd: false }));
    }
  }
  // 每節段四面 X 斜撐（依節段中點歸屬高度帶）
  for (let k = 0; k < segs; k++) {
    const r0 = _towerBraceRadius(k / segs, braceR);
    const r1 = _towerBraceRadius((k + 1) / segs, braceR);
    // 最底節段的下端點抬高 r0，避免斜撐管截面突出地面以下
    const y0 = k === 0 ? r0 : (k / segs) * H;
    const u0 = y0 / H;
    const u1 = (k + 1) / segs;
    const y1 = u1 * H;
    const w0 = hw(u0), w1 = hw(u1);
    const b = Math.min(TOWER_BANDS - 1, Math.floor((k + 0.5) * TOWER_BANDS / segs));
    for (let ci = 0; ci < 4; ci++) {
      const c0 = TOWER_CORNERS[ci], c1 = TOWER_CORNERS[(ci + 1) % 4];
      const l0 = new Vec3(c0[0] * w0, y0, c0[1] * w0);
      const l1 = new Vec3(c1[0] * w0, y0, c1[1] * w0);
      const uA = new Vec3(c0[0] * w1, y1, c0[1] * w1);
      const uB = new Vec3(c1[0] * w1, y1, c1[1] * w1);
      bandGeos[b].push(createSweep({ path: [l0, uB], radius: [r0, r1], radialSegments: 6, capStart: false, capEnd: false }));
      bandGeos[b].push(createSweep({ path: [l1, uA], radius: [r0, r1], radialSegments: 6, capStart: false, capEnd: false }));
    }
  }
  for (let b = 0; b < TOWER_BANDS; b++) {
    const geo = mergeGeometries(bandGeos[b]);
    if (b === 0) {
      // 保證塔基不低於 y=0（極矮胖比例時斜撐管截面可能微幅下探）
      let clamped = false;
      for (let i = 1; i < geo.positions.length; i += 3) {
        if (geo.positions[i] < 0) { geo.positions[i] = 0; clamped = true; }
      }
      if (clamped) { geo.bounds = null; geo.computeBounds(); }
    }
    geo.name = `tower_band_${b}`;
    group.add(new Mesh(geo, bandMatFor(b), { name: `tower_band_${b}` }));
  }

  // ----- 核心筒（漸縮圓柱 + 三道檢修環） -----
  const coreR = Math.min(topHalf * 0.58, baseHalf * 0.2);
  const coreH = H * 0.98;
  const coreGeos = [_cylinderAt(coreR, coreR * 1.35, coreH, 0, coreH / 2, 0, 16, true, true)];
  for (const frac of [0.25, 0.5, 0.75]) {
    const y = frac * coreH;
    const rHere = coreR * (1.35 - 0.35 * frac);
    coreGeos.push(_cylinderAt(rHere * 1.24, rHere * 1.24, Math.min(0.18, H * 0.008), 0, y, 0, 16, true, true));
  }
  const coreGeo = mergeGeometries(coreGeos);
  coreGeo.name = 'tower_core';
  group.add(new Mesh(coreGeo, coreMat, { name: 'tower_core' }));

  // ----- 觀景台 / 觀景艙 -----
  const deckHeights = [];
  const maxDiscH = clamp(H * 0.032, 0.4, 1.25);
  const railH = clamp(H * 0.012, 0.28, 0.55);
  const railT = Math.max(0.018, braceR * 0.55);
  for (let i = 0; i < deckFractions.length; i++) {
    const u = deckFractions[i];
    const yD = u * H;
    deckHeights.push(yD);
    const R = _towerDeckRadius(u, baseHalf, topHalf, style, dr);
    const deckGroup = new Group(`tower_deck_${i}`);

    if (style === 'tokyo') {
      const dh = Math.min(maxDiscH, yD * 0.8, (H - yD) * 0.8);
      const bodyGeos = [
        // 下方支撐頸 + 底盤
        _cylinderAt(R * 0.8, R * 0.86, dh * 0.22, 0, yD - dh * 0.36, 0, 24, true, true),
        _cylinderAt(R * 0.96, R * 0.96, dh * 0.08, 0, yD - dh * 0.29, 0, 24, true, true),
        // 主樓層 + 上層退台 + 屋簷板 + 頂帽
        _cylinderAt(R, R, dh * 0.5, 0, yD, 0, 24, true, true),
        _cylinderAt(R * 0.62, R * 0.68, dh * 0.32, 0, yD + dh * 0.42, 0, 24, true, true),
        _cylinderAt(R * 1.06, R * 1.08, dh * 0.12, 0, yD + dh * 0.65, 0, 24, true, true),
        _cylinderAt(R * 0.32, R * 0.38, dh * 0.2, 0, yD + dh * 0.81, 0, 20, true, true),
      ];
      // 屋頂欄杆：兩道閉合環 + 16 立柱
      const roofTop = yD + dh * 0.71;
      const railR = R * 1.03;
      const ringPts = (y) => {
        const pts = [];
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          pts.push(new Vec3(railR * Math.cos(a), y, railR * Math.sin(a)));
        }
        return pts;
      };
      bodyGeos.push(createSweep({ path: ringPts(roofTop + railH * 0.55), radius: railT, radialSegments: 6, closed: true, capStart: false, capEnd: false }));
      bodyGeos.push(createSweep({ path: ringPts(roofTop + railH), radius: railT, radialSegments: 6, closed: true, capStart: false, capEnd: false }));
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        bodyGeos.push(_cylinderAt(railT, railT, railH, railR * Math.cos(a), roofTop + railH / 2 - 0.01, railR * Math.sin(a), 5, true, false));
      }
      const bodyGeo = mergeGeometries(bodyGeos);
      bodyGeo.name = `tower_deck_${i}_body`;
      deckGroup.add(new Mesh(bodyGeo, deckMat, { name: `tower_deck_${i}_body` }));
      // 玻璃窗帶（略突出主樓層外壁）
      const glassGeo = _cylinderAt(R * 1.014, R * 1.014, dh * 0.28, 0, yD, 0, 24, true, true);
      glassGeo.name = `tower_deck_${i}_glass`;
      deckGroup.add(new Mesh(glassGeo, glassMat, { name: `tower_deck_${i}_glass`, castShadow: false }));
    } else {
      // skytree：扁球觀景艙 + 玻璃腰帶 + 頂帽 + 底部承接環
      const podR = Math.min(R * 0.95, yD * 1.2);
      const halfH = podR * 0.4;
      const capH = Math.max(0.1, podR * 0.07);
      const collarH = Math.max(0.25, podR * 0.32);
      const sphere = createSphere({ radius: podR, widthSegments: 28, heightSegments: 14 });
      const sphereGeo = transformGeometry(sphere, new Mat4().makeTranslation(0, yD, 0).multiply(new Mat4().makeScale(1, 0.4, 1)));
      const bodyGeos = [
        sphereGeo,
        _cylinderAt(podR * 0.42, podR * 0.5, capH, 0, yD + halfH - capH * 0.5, 0, 20, true, true),
        _cylinderAt(podR * 0.56, podR * 0.46, collarH, 0, yD - halfH - collarH * 0.5 + podR * 0.05, 0, 20, true, true),
      ];
      const bodyGeo = mergeGeometries(bodyGeos);
      bodyGeo.name = `tower_deck_${i}_body`;
      deckGroup.add(new Mesh(bodyGeo, deckMat, { name: `tower_deck_${i}_body` }));
      const bandR = podR * 1.012;
      const glassGeo = _cylinderAt(bandR, bandR, halfH * 0.74, 0, yD, 0, 28, true, true);
      glassGeo.name = `tower_deck_${i}_glass`;
      deckGroup.add(new Mesh(glassGeo, glassMat, { name: `tower_deck_${i}_glass`, castShadow: false }));
    }
    group.add(deckGroup);
  }

  // ----- 天線桅杆 -----
  if (antH > 0) {
    const eff = antH * (style === 'skytree' ? 1.65 : 1.0);
    const yBase = H;
    const yTop = H + eff;
    const yA = yBase + eff * 0.34;
    const yB = yBase + eff * 0.66;
    const yC = yBase + eff * 0.88;
    const mastR = Math.max(0.06, topW * 0.09);
    const collarH = Math.max(0.05, Math.min(0.16, eff * 0.02));
    const aGeos = [
      _cylinderAt(mastR * 1.05, mastR * 1.55, yA - yBase, 0, (yBase + yA) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 1.35, mastR * 1.35, collarH, 0, yA, 0, 16, true, true),
      _cylinderAt(mastR * 0.62, mastR * 1.0, yB - yA, 0, (yA + yB) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 0.86, mastR * 0.86, collarH * 0.85, 0, yB, 0, 16, true, true),
      _cylinderAt(mastR * 0.3, mastR * 0.58, yC - yB, 0, (yB + yC) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 0.6, mastR * 0.6, collarH * 0.7, 0, yC, 0, 16, true, true),
      // 尖端錐體（頂點恰在 yTop）
      _cylinderAt(0, mastR * 0.28, yTop - yC, 0, (yC + yTop) / 2, 0, 10, false, true),
    ];
    const bar = (len, y, angle) => {
      const c = Math.cos(angle), s = Math.sin(angle);
      return createSweep({ path: [new Vec3(-len * c, y, -len * s), new Vec3(len * c, y, len * s)], radius: mastR * 0.14, radialSegments: 6, capStart: true, capEnd: true });
    };
    if (style === 'tokyo') {
      aGeos.push(_cylinderAt(mastR * 2.1, mastR * 2.1, Math.max(0.07, eff * 0.012), 0, yB, 0, 16, true, true));
      aGeos.push(bar(mastR * 2.6, yBase + eff * 0.46, 0), bar(mastR * 2.6, yBase + eff * 0.46, Math.PI / 2));
      aGeos.push(bar(mastR * 2.0, yBase + eff * 0.57, 0), bar(mastR * 2.0, yBase + eff * 0.57, Math.PI / 2));
      aGeos.push(bar(mastR * 1.4, yBase + eff * 0.76, 0), bar(mastR * 1.4, yBase + eff * 0.76, Math.PI / 2));
    } else {
      const platY = yBase + eff * 0.64;
      aGeos.push(_cylinderAt(mastR * 3.0, mastR * 3.0, Math.max(0.07, eff * 0.012), 0, platY, 0, 20, true, true));
      aGeos.push(_cylinderAt(mastR * 1.9, mastR * 1.9, Math.max(0.06, eff * 0.01), 0, yBase + eff * 0.8, 0, 20, true, true));
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        const len = mastR * 2.9;
        aGeos.push(createSweep({ path: [new Vec3(0, platY, 0), new Vec3(len * Math.cos(a), platY, len * Math.sin(a))], radius: mastR * 0.12, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
    const antennaGeo = mergeGeometries(aGeos);
    antennaGeo.name = 'tower_antenna';
    group.add(new Mesh(antennaGeo, antennaMat, { name: 'tower_antenna' }));
  }

  group.userData = { height: H, segments: segs, deckHeights };
  return group;
}

// ---------- createBuildingBlock ----------

const BUILDING_STYLES = ['office', 'apartment', 'shop'];
const WINDOW_FACES = [
  { nx: 0, nz: 1, rx: 1, rz: 0, lenKey: 'w' },
  { nx: 0, nz: -1, rx: -1, rz: 0, lenKey: 'w' },
  { nx: 1, nz: 0, rx: 0, rz: -1, lenKey: 'd' },
  { nx: -1, nz: 0, rx: 0, rz: 1, lenKey: 'd' },
];

/** 追加一面朝外窗格四邊形（right × up = normal 確保纏繞正確） */
function _pushWindowQuad(P, N, U, I, cx, cy, cz, rx, rz, nx, nz, halfW, halfH) {
  const base = P.length / 3;
  // corners: (u=-,v=-), (u=+,v=-), (u=+,v=+), (u=-,v=+)
  const sx = halfW * rx, sz = halfW * rz;
  P.push(cx - sx, cy - halfH, cz - sz);
  P.push(cx + sx, cy - halfH, cz + sz);
  P.push(cx + sx, cy + halfH, cz + sz);
  P.push(cx - sx, cy + halfH, cz - sz);
  for (let k = 0; k < 4; k++) N.push(nx, 0, nz);
  U.push(0, 0, 1, 0, 1, 1, 0, 1);
  I.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * 樓宇街區塊：
 * - building_body：倒角主體盒（pivot bottom，y∈[0,height]）
 * - building_ledges：基座、每層線腳、頂部簷口（薄板外凸 ledge）
 * - building_windows：四面逐層逐開間外貼窗格（合併單一幾何；預設深色玻璃）
 * - building_roof_details：女兒牆（parapet）+ style 對應設備（rooftop=false 時省略）
 */
function createBuildingBlock(options = {}) {
  const p = _opts(options, 'createBuildingBlock');
  const {
    width = 8, depth = 8, height = 22, floors = 8, floorHeight = null, style = 'office',
    facadeMaterial = null, windowMaterial = null, ledge = 0.12, parapet = 0.5,
    rooftop = true, windowMargin = 0.18, windowHeight = 0.55,
  } = p;
  const W = _pos(width, 'createBuildingBlock width');
  const D = _pos(depth, 'createBuildingBlock depth');
  const hIn = _pos(height, 'createBuildingBlock height');
  const F = _int(floors, 'createBuildingBlock floors', 1, 200);
  if (style !== 'office' && style !== 'apartment' && style !== 'shop') {
    throw new Error(`PrismRT: createBuildingBlock style must be one of ${BUILDING_STYLES.join(', ')} (got "${style}")`);
  }
  // floorHeight 可選：提供時總高 = floors × floorHeight；未提供則均分 height
  let floorH;
  let H;
  if (floorHeight === null || floorHeight === undefined) {
    floorH = hIn / F;
    H = hIn;
  } else {
    floorH = _pos(floorHeight, 'createBuildingBlock floorHeight');
    H = floorH * F;
  }
  const l = _nonNeg(ledge, 'createBuildingBlock ledge');
  if (!(l < Math.min(W, D) * 0.45)) throw new Error(`PrismRT: createBuildingBlock ledge (${l}) must be < 0.45 * min(width, depth) (${Math.min(W, D) * 0.45})`);
  const par = _nonNeg(parapet, 'createBuildingBlock parapet');
  const useRoof = _bool(rooftop, 'createBuildingBlock rooftop');
  const wm = _num(windowMargin, 'createBuildingBlock windowMargin');
  if (!(wm >= 0 && wm < 0.45)) throw new Error(`PrismRT: createBuildingBlock windowMargin (${wm}) must be in [0, 0.45)`);
  const wh = _num(windowHeight, 'createBuildingBlock windowHeight');
  if (!(wh > 0 && wh <= 0.95)) throw new Error(`PrismRT: createBuildingBlock windowHeight (${wh}) must be in (0, 0.95]`);
  const facMatIn = _optMaterial(facadeMaterial, 'createBuildingBlock facadeMaterial');
  const winMatIn = _optMaterial(windowMaterial, 'createBuildingBlock windowMaterial');

  const facMat = facMatIn ?? (style === 'office'
    ? Material.fromPreset('concrete', { name: 'building_facade', color: 0x9e9d98, roughness: 0.8 })
    : style === 'apartment'
      ? Material.fromPreset('plaster', { name: 'building_facade', color: 0xe4dfd4, roughness: 0.88 })
      : _preset('brick', { name: 'building_facade' }, 'plaster', { name: 'building_facade', color: 0x8d5241, roughness: 0.86 }));
  const winMat = winMatIn ?? Material.fromPreset('glass', {
    name: 'building_window', color: 0x16202b, roughness: 0.07, metallic: 0.15,
    transmission: 0, thickness: 0, clearcoat: 0.9, clearcoatRoughness: 0.05,
    procedural: 'none', microBump: 0, scratches: 0, dirt: 0.04, doubleSided: false, castShadow: false,
  });

  const group = new Group('building');

  // ----- 主體 -----
  const bodyBevel = Math.min(0.035, 0.08 * Math.min(W, D, H));
  const bodyGeo = createBeveledBox({ width: W, height: H, depth: D, radius: bodyBevel, bevelSegments: 2, segments: 1, pivot: 'bottom' });
  bodyGeo.name = 'building_body';
  group.add(new Mesh(bodyGeo, facMat, { name: 'building_body' }));

  // ----- 層間線腳 / 基座 / 簷口 -----
  if (l > 0) {
    const lGeos = [];
    const bandH = clamp(floorH * 0.045, 0.05, 0.16);
    const addBand = (yCenter, hBand, grow) => {
      const bw = W + 2 * grow;
      const bd = D + 2 * grow;
      const rb = Math.min(0.025, grow * 0.4);
      const g = createBeveledBox({ width: bw, height: hBand, depth: bd, radius: rb, bevelSegments: 1, segments: 1, pivot: 'bottom' });
      lGeos.push(_moved(g, 0, yCenter - hBand / 2, 0));
    };
    const plinthH = Math.min(bandH * 1.6, floorH * 0.1, H * 0.05);
    addBand(plinthH / 2, plinthH, l * 1.35);
    for (let f = 1; f < F; f++) addBand(f * floorH, bandH, l);
    addBand(H - bandH / 2, bandH, l * 1.25);
    const ledgeGeo = mergeGeometries(lGeos);
    ledgeGeo.name = 'building_ledges';
    group.add(new Mesh(ledgeGeo, facMat, { name: 'building_ledges' }));
  }

  // ----- 窗格（四面、逐層逐開間） -----
  const P = [], N = [], U = [], I = [];
  const winH = wh * floorH;
  const winOffset = 0.02;
  const targetBay = style === 'shop' ? 2.1 : style === 'apartment' ? 2.2 : 1.9;
  for (const face of WINDOW_FACES) {
    const len = face.lenKey === 'w' ? W : D;
    const edgeMargin = Math.min(clamp(len * 0.055, 0.15, 0.8), len * 0.2);
    const usable = Math.max(len - 2 * edgeMargin, len * 0.2);
    const bayCount = Math.max(1, Math.round(usable / targetBay));
    const bayW = usable / bayCount;
    const winW = bayW * (1 - 2 * wm);
    const nx = face.nx, nz = face.nz;
    const offX = nx * (W / 2 + winOffset);
    const offZ = nz * (D / 2 + winOffset);
    for (let f = 0; f < F; f++) {
      const yc = f * floorH + floorH * 0.5;
      for (let b = 0; b < bayCount; b++) {
        const u = -usable / 2 + (b + 0.5) * bayW;
        _pushWindowQuad(P, N, U, I, offX + face.rx * u, yc, offZ + face.rz * u, face.rx, face.rz, nx, nz, winW / 2, winH / 2);
      }
    }
  }
  const winGeo = new Geometry({ positions: P, normals: N, uvs: U, indices: I, name: 'building_windows' });
  winGeo.ensureAttributes();
  winGeo.computeBounds();
  group.add(new Mesh(winGeo, winMat, { name: 'building_windows', castShadow: false }));

  // ----- 屋頂女兒牆與設備 -----
  if (useRoof) {
    const rGeos = [];
    const wallT = Math.min(clamp(Math.min(W, D) * 0.03, 0.1, 0.25), Math.min(W, D) * 0.25);
    if (par > 0) {
      const wallBevel = Math.min(0.02, wallT * 0.2);
      // 前後牆全寬、左右牆夾在兩者之間（角點不重疊）
      rGeos.push(_boxAt(W, par, wallT, 0, H, D / 2 - wallT / 2, wallBevel, 1));
      rGeos.push(_boxAt(W, par, wallT, 0, H, -(D / 2 - wallT / 2), wallBevel, 1));
      rGeos.push(_boxAt(wallT, par, D - 2 * wallT, W / 2 - wallT / 2, H, 0, wallBevel, 1));
      rGeos.push(_boxAt(wallT, par, D - 2 * wallT, -(W / 2 - wallT / 2), H, 0, wallBevel, 1));
    }
    const innerW = Math.max(W - 2 * wallT - 0.2, W * 0.3);
    const innerD = Math.max(D - 2 * wallT - 0.2, D * 0.3);
    if (style === 'office') {
      const hvacH = clamp(H * 0.05, 0.5, 1.3);
      rGeos.push(_boxAt(innerW * 0.34, hvacH, innerD * 0.28, -innerW * 0.2, H, innerD * 0.16, 0.025, 2));
      rGeos.push(_boxAt(innerW * 0.26, hvacH * 0.8, innerD * 0.24, innerW * 0.22, H, -innerD * 0.18, 0.025, 2));
      const ventR = Math.min(innerW * 0.08, 0.45);
      const ventH = hvacH * 0.7;
      rGeos.push(_cylinderAt(ventR, ventR, ventH, innerW * 0.28, H + ventH / 2, innerD * 0.24, 14, true, true));
    } else if (style === 'apartment') {
      const baseHt = Math.min(0.25, Math.max(0.05, H * 0.02));
      const tankR = Math.min(innerW * 0.15, innerD * 0.15, 1.1);
      const tankH = clamp(H * 0.11, 0.8, 2.2);
      const tx = innerW * 0.18, tz = -innerD * 0.14;
      rGeos.push(_boxAt(innerW * 0.36, baseHt, innerD * 0.36, tx, H, tz, 0.02, 1));
      rGeos.push(_cylinderAt(tankR, tankR, tankH, tx, H + baseHt + tankH / 2, tz, 16, true, true));
      const bulkH = clamp(H * 0.1, 0.7, 2.4);
      rGeos.push(_boxAt(innerW * 0.3, bulkH, innerD * 0.3, -innerW * 0.22, H, innerD * 0.14, 0.025, 2));
    } else {
      const acH = clamp(H * 0.04, 0.4, 0.9);
      rGeos.push(_boxAt(innerW * 0.26, acH, innerD * 0.22, -innerW * 0.25, H, -innerD * 0.16, 0.025, 2));
      // 屋頂招牌板（立於前側女兒牆上）
      const signW = innerW * 0.55;
      const signH = clamp(H * 0.055, 0.6, 1.3);
      const signD = Math.max(0.02, Math.min(wallT * 0.6, D * 0.25, 0.18));
      const signZ = D / 2 - Math.max(wallT, signD) / 2;
      rGeos.push(_boxAt(signW, signH, signD, 0, H + par, signZ, 0.02, 1));
    }
    const roofGeo = mergeGeometries(rGeos);
    roofGeo.name = 'building_roof_details';
    group.add(new Mesh(roofGeo, facMat, { name: 'building_roof_details' }));
  }

  group.userData = { width: W, depth: D, height: H, floors: F };
  return group;
}

// ---------- createStreetLamp ----------

/**
 * 路燈：裝飾底座 + 漸細燈桿（單一 lathe）、弧形燈臂（sweep，可選雙臂鏡像 + 支撐撐桿）、
 * 燈頭外殼（扁圓柱 + 下緣環）與下方發光透鏡（扁球）。headColor 預設為 sRGB hex 或線性 [r,g,b]。
 * 子物件：lamp_pole、lamp_arm_<i>、lamp_head_<i>、lamp_head_lens_<i>；userData.arms 為燈頭發光面中心。
 */
function createStreetLamp(options = {}) {
  const p = _opts(options, 'createStreetLamp');
  const {
    height = 6.2, armLength = 1.5, doubleArm = true, poleRadius = 0.07,
    headColor = 0xfff2dc, headStrength = 40, materials = null,
  } = p;
  const H = _pos(height, 'createStreetLamp height');
  const AL = _pos(armLength, 'createStreetLamp armLength');
  const dbl = _bool(doubleArm, 'createStreetLamp doubleArm');
  const pr = _pos(poleRadius, 'createStreetLamp poleRadius');
  if (typeof headColor === 'number') {
    if (!Number.isInteger(headColor) || headColor < 0 || headColor > 0xffffff) {
      throw new Error('PrismRT: createStreetLamp headColor must be a hex integer 0x000000..0xffffff or a linear [r,g,b] array');
    }
  } else if (Array.isArray(headColor) || (ArrayBuffer.isView(headColor) && !(headColor instanceof DataView))) {
    if (headColor.length < 3) throw new Error('PrismRT: createStreetLamp headColor array needs 3 components');
    for (let i = 0; i < 3; i++) {
      const c = headColor[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) throw new Error('PrismRT: createStreetLamp headColor components must be finite numbers >= 0');
    }
  } else {
    throw new Error('PrismRT: createStreetLamp headColor must be a hex integer or linear [r,g,b] array');
  }
  const hs = _nonNeg(headStrength, 'createStreetLamp headStrength');
  const matsIn = _materialOverrides(materials, ['pole', 'arm', 'housing', 'lens'], 'createStreetLamp materials');

  const poleMat = matsIn.pole ?? Material.fromPreset('steel', { name: 'lamp_pole', color: 0x33383e, roughness: 0.46, metallic: 0.85 });
  const armMat = matsIn.arm ?? poleMat;
  const housingMat = matsIn.housing ?? Material.fromPreset('steel', { name: 'lamp_housing', color: 0x24272b, roughness: 0.5, metallic: 0.8 });
  const lensMat = matsIn.lens ?? Material.fromPreset('emissive', { name: 'lamp_lens', color: 0x000000, emissive: headColor, emissiveStrength: hs, roughness: 0.42, castShadow: false });

  // 垂直佈局：燈桿頂 yTop → 弧形燈臂抬升 armRise 到臂端 → 燈頭外殼頂面恰在 y=height
  const armRise = Math.min(clamp(H * 0.09, 0.3, 0.9), H * 0.35);
  const headAllowance = Math.min(0.12, H * 0.06);
  const yTop = H - armRise - headAllowance;
  const baseH = Math.min(0.72, H * 0.12, yTop * 0.5);
  const headRadius = clamp(AL * 0.13, 0.12, 0.42);
  const housingH = clamp(headRadius * 0.7, 0.09, 0.24);

  // 燈桿 + 裝飾底座：單一 lathe（底部平底 → 多層線腳 → 漸細桿身 → 平頂）
  const poleProfile = [
    [0, 0],
    [pr * 3.1, 0],
    [pr * 3.1, baseH * 0.14],
    [pr * 2.8, baseH * 0.18],
    [pr * 2.35, baseH * 0.26],
    [pr * 2.1, baseH * 0.58],
    [pr * 1.65, baseH * 0.68],
    [pr * 1.42, baseH * 0.86],
    [pr * 1.12, baseH],
    [pr * 0.98, baseH + (yTop - baseH) * 0.04],
    [pr * 0.66, yTop],
    [0, yTop],
  ];
  const poleGeo = createLathe({ profile: poleProfile, segments: 16 });
  poleGeo.name = 'lamp_pole';
  const group = new Group('street_lamp');
  group.add(new Mesh(poleGeo, poleMat, { name: 'lamp_pole' }));

  const armSigns = dbl ? [1, -1] : [1];
  const arms = [];
  for (let i = 0; i < armSigns.length; i++) {
    const sign = armSigns[i];
    // 天鵝頸弧形燈臂：自桿頂垂直向上出發，平滑彎向外側、臂端水平
    const armSamples = 8;
    const armPts = [];
    const armRadii = [];
    for (let k = 0; k <= armSamples; k++) {
      const s = k / armSamples;
      const ang = s * Math.PI * 0.5;
      armPts.push(new Vec3(sign * AL * (1 - Math.cos(ang)), yTop + armRise * Math.sin(ang), 0));
      armRadii.push(pr * (0.8 - 0.4 * s));
    }
    // 支撐撐桿：由桿身斜上接到燈臂中段（二次貝茲取樣）
    const sB = 0.68;
    const angB = sB * Math.PI * 0.5;
    const bx = sign * AL * (1 - Math.cos(angB));
    const by = yTop + armRise * Math.sin(angB);
    const S = new Vec3(0, yTop - armRise * 0.8, 0);
    const C = new Vec3(sign * AL * 0.38, yTop - armRise * 0.05, 0);
    const E = new Vec3(bx, by, 0);
    const bracePts = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const w0 = (1 - t) * (1 - t), w1 = 2 * (1 - t) * t, w2 = t * t;
      bracePts.push(new Vec3(w0 * S.x + w1 * C.x + w2 * E.x, w0 * S.y + w1 * C.y + w2 * E.y, 0));
    }
    const armGeo = mergeGeometries([
      createSweep({ path: armPts, radius: armRadii, radialSegments: 8, capStart: true, capEnd: true }),
      createSweep({ path: bracePts, radius: pr * 0.38, radialSegments: 6, capStart: true, capEnd: true }),
    ]);
    armGeo.name = `lamp_arm_${i}`;
    group.add(new Mesh(armGeo, armMat, { name: `lamp_arm_${i}` }));

    // 燈頭：外殼（扁圓柱 + 下緣環）與下方發光透鏡
    const hx = sign * AL;
    const housingGeo = mergeGeometries([
      _cylinderAt(headRadius, headRadius * 1.08, housingH, hx, H - housingH / 2, 0, 16, true, true),
      _cylinderAt(headRadius * 1.14, headRadius * 1.14, housingH * 0.24, hx, H - housingH * 0.86, 0, 16, true, true),
    ]);
    housingGeo.name = `lamp_head_${i}`;
    group.add(new Mesh(housingGeo, housingMat, { name: `lamp_head_${i}` }));

    const lensR = headRadius * 0.86;
    const lensHalf = lensR * 0.55;
    const lensSphere = createSphere({ radius: lensR, widthSegments: 16, heightSegments: 8 });
    const lensGeo = transformGeometry(lensSphere, new Mat4().makeTranslation(hx, H - housingH + lensHalf * 0.2, 0).multiply(new Mat4().makeScale(1, 0.55, 1)));
    lensGeo.name = `lamp_head_lens_${i}`;
    group.add(new Mesh(lensGeo, lensMat, { name: `lamp_head_lens_${i}`, castShadow: false }));

    arms.push(new Vec3(hx, H - housingH, 0));
  }

  group.userData = { height: H, arms };
  return group;
}
__exports["createLatticeTower"] = createLatticeTower;
__exports["createBuildingBlock"] = createBuildingBlock;
__exports["createStreetLamp"] = createStreetLamp;

});

// ---- builders/landscape_builder.js ----
__def("builders/landscape_builder.js", function(__exports, __req) {
// PrismRT 自然地形生成器：成層火山山體（純 CPU；與 AGENTS.md §10 builders → landscape_builder.js 對應）

const { PRNG, computeNormals } = __req("core/math.js");
const { Geometry } = __req("core/geometry.js");

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _int(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`PrismRT: ${label} must be an integer in [${min}, ${max}]`);
  return value;
}

function _range(value, label, min, max) {
  const v = _num(value, label);
  if (v < min || v > max) throw new Error(`PrismRT: ${label} must be in [${min}, ${max}] (got ${v})`);
  return v;
}

// 山脊角向諧波次數（低頻：2..9 道波；權重 1/k^1.5 正規化至 [-1,1]）
const RIDGE_HARMONICS = [2, 3, 4, 5, 6, 7, 8, 9];

/**
 * 成層火山山體（富士山型）：
 * 徑向網格 t∈[0,1]（r = t/rings），角度 a∈[0,2π)。高度：
 *   h(t) = height * ((1-t)^1.7 + shoulder * sin(πt) * 0.25)
 *          − (t < craterRadius 時) craterDepth * height * (1 − t/craterRadius)^1.5
 *          + ridgeNoise * height * 4t(1−t) * Σ (1/k^1.5)·sin(k·a + phase_k) / Σ(1/k^1.5)
 * 山頂（t=0）為單一頂點；最外環 t=1 貼 y=0 並以底部中心扇形封閉（封閉流形、法線朝外）。
 * UV：u = a/2π、v = t。回傳 Geometry（name 'mountain'）。
 */
function createMountain(options = {}) {
  const p = _opts(options, 'createMountain');
  const {
    radius = 60, height = 26, radialSegments = 96, rings = 48,
    craterRadius = 0.07, craterDepth = 0.05, ridgeNoise = 0.06, seed = 1, shoulder = 0.32,
  } = p;
  const R = _pos(radius, 'createMountain radius');
  const H = _pos(height, 'createMountain height');
  const N = _int(radialSegments, 'createMountain radialSegments', 3, 1024);
  const NR = _int(rings, 'createMountain rings', 2, 512);
  const crR = _range(craterRadius, 'createMountain craterRadius', 0, 0.5);
  const crD = _range(craterDepth, 'createMountain craterDepth', 0, 0.5);
  const rn = _range(ridgeNoise, 'createMountain ridgeNoise', 0, 0.25);
  if (!Number.isInteger(seed)) throw new Error('PrismRT: createMountain seed must be an integer');
  const sh = _range(shoulder, 'createMountain shoulder', 0, 1);

  // 決定性角向山脊諧波（PRNG(seed) 產生相位）
  const rng = new PRNG(seed);
  const harmonics = [];
  let weightSum = 0;
  for (let i = 0; i < RIDGE_HARMONICS.length; i++) {
    const k = RIDGE_HARMONICS[i];
    const w = 1 / Math.pow(k, 1.5);
    harmonics.push({ k, phase: rng.range(0, Math.PI * 2), w });
    weightSum += w;
  }
  for (let i = 0; i < harmonics.length; i++) harmonics[i].w /= weightSum;

  const heightAt = (t, a) => {
    let y = H * (Math.pow(1 - t, 1.7) + sh * Math.sin(Math.PI * t) * 0.25);
    if (crR > 0 && t < crR) {
      const q = 1 - t / crR;
      y -= crD * H * Math.pow(q, 1.5);
    }
    if (rn > 0) {
      let ridge = 0;
      for (let i = 0; i < harmonics.length; i++) {
        ridge += harmonics[i].w * Math.sin(harmonics[i].k * a + harmonics[i].phase);
      }
      y += rn * H * t * (1 - t) * 4 * ridge;
    }
    return y;
  };

  const vertexCount = 2 + N * NR;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const ringStart = (r) => 1 + (r - 1) * N;

  // 山頂（t=0）：單一頂點（外法線朝上）
  positions[0] = 0;
  positions[1] = Math.max(0, heightAt(0, 0));
  positions[2] = 0;
  uvs[0] = 0.5;
  uvs[1] = 0;

  // 同心環 r=1..NR（每環 N 個頂點，角度 0..2π 不重複接縫）
  for (let r = 1; r <= NR; r++) {
    const t = r / NR;
    const ringR = R * t;
    const isBase = r === NR;
    for (let j = 0; j < N; j++) {
      const a = (j / N) * Math.PI * 2;
      const idx = ringStart(r) + j;
      const y = isBase ? 0 : Math.max(0, heightAt(t, a));
      positions[idx * 3] = ringR * Math.cos(a);
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = ringR * Math.sin(a);
      uvs[idx * 2] = j / N;
      uvs[idx * 2 + 1] = t;
    }
  }
  // 底部中心：封閉底面
  const bottomCenter = 1 + N * NR;
  positions[bottomCenter * 3] = 0;
  positions[bottomCenter * 3 + 1] = 0;
  positions[bottomCenter * 3 + 2] = 0;
  uvs[bottomCenter * 2] = 0.5;
  uvs[bottomCenter * 2 + 1] = 1;

  // 索引：山頂扇形 N + 側面環帶 (NR-1)·N·2 + 底扇形 N = 2·N·NR 三角形
  const indices = new Uint32Array(2 * N * NR * 3);
  let ii = 0;
  const firstRing = ringStart(1);
  for (let j = 0; j < N; j++) {
    const j1 = (j + 1) % N;
    indices[ii++] = 0;
    indices[ii++] = firstRing + j1;
    indices[ii++] = firstRing + j;
  }
  for (let r = 1; r < NR; r++) {
    const ra = ringStart(r);
    const rb = ringStart(r + 1);
    for (let j = 0; j < N; j++) {
      const j1 = (j + 1) % N;
      const a = ra + j, b = ra + j1, c = rb + j1, d = rb + j;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = d;
    }
  }
  const baseRing = ringStart(NR);
  for (let j = 0; j < N; j++) {
    const j1 = (j + 1) % N;
    indices[ii++] = bottomCenter;
    indices[ii++] = baseRing + j;
    indices[ii++] = baseRing + j1;
  }

  const geo = new Geometry({ positions, uvs, indices, name: 'mountain' });
  geo.normals = computeNormals(geo.positions, geo.indices);
  // 底環與底面共用頂點（保持封閉流形）；面積加權的 computeNormals 會讓大面積底面把山腳法線
  // 拉向正下方。此處將底環法線改為「略微上傾的徑向外側倒角法線」，使最低側面環帶與底面扇形
  // 的纏繞方向都與頂點法線一致。
  const baseTilt = 0.12;
  const baseNorm = Math.hypot(1, baseTilt);
  for (let j = 0; j < N; j++) {
    const a = (j / N) * Math.PI * 2;
    const idx = baseRing + j;
    geo.normals[idx * 3] = Math.cos(a) / baseNorm;
    geo.normals[idx * 3 + 1] = baseTilt / baseNorm;
    geo.normals[idx * 3 + 2] = Math.sin(a) / baseNorm;
  }
  geo.ensureAttributes(); // 保留法線；由法線/UV 補算切線與曲率
  geo.computeBounds();
  return geo;
}
__exports["createMountain"] = createMountain;

});

// ---- importers/obj_loader.js ----
__def("importers/obj_loader.js", function(__exports, __req) {
// PrismRT Wavefront OBJ / MTL 載入器（契約見 AGENTS.md §10、API.md §11）

const { clamp, computeNormals } = __req("core/math.js");
const { Geometry } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh } = __req("core/scene.js");
const { TextureAtlas } = __req("core/texture_atlas.js");

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
// 無 map_ 前綴但屬於貼圖參照的 MTL 指令（小寫比對）
const TEXTURE_MAP_DIRECTIVES = new Set(['bump', 'bumpmap', 'disp', 'decal', 'refl', 'norm', 'normalmap', 'displacement', 'reflmap']);
// 支援的 MTL 貼圖指令（小寫）→ textureRequest kind
const SUPPORTED_MAP_KINDS = Object.freeze({
  map_kd: 'albedo',
  map_ke: 'emissive',
  map_bump: 'normal',
  bump: 'normal',
  map_ns: 'roughness',
  map_pr: 'roughness',
});
const TEXTURE_KINDS = ['albedo', 'emissive', 'normal', 'roughness'];
const MIME_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
});

function _stripBOM(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 產出邏輯行：去除 # 註解與空行、合併行尾 \ 續行；lineNo 為起始物理行（1 起算） */
function* _logicalLines(rawText) {
  const text = _stripBOM(rawText);
  const rawLines = text.split(/\r\n|\n|\r/);
  let pendingText = '';
  let pendingLine = 0;
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];
    const hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    line = line.trim();
    if (line.length === 0) continue; // 空行與純註解不中斷續行
    if (line.endsWith('\\')) {
      const part = line.slice(0, -1).trim();
      if (pendingLine === 0) pendingLine = i + 1;
      if (part.length > 0) pendingText = pendingText.length > 0 ? `${pendingText} ${part}` : part;
      continue;
    }
    if (pendingLine !== 0) {
      yield { text: pendingText.length > 0 ? `${pendingText} ${line}` : line, lineNo: pendingLine };
      pendingText = '';
      pendingLine = 0;
    } else {
      yield { text: line, lineNo: i + 1 };
    }
  }
  if (pendingLine !== 0 && pendingText.length > 0) yield { text: pendingText, lineNo: pendingLine };
}

function _splitLine(line) {
  const tokens = line.split(/\s+/);
  const keyword = tokens[0];
  return { keyword, args: tokens.slice(1), rest: line.slice(keyword.length).trim() };
}

function _parseNumber(token, what) {
  if (typeof token !== 'string' || !NUMBER_RE.test(token)) throw new Error(`PrismRT: ${what}: "${token}" is not a valid number`);
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`PrismRT: ${what}: "${token}" is not a finite number`);
  return value;
}

function _joinMtlText(mtlText, label) {
  if (typeof mtlText === 'string') return mtlText;
  if (Array.isArray(mtlText)) {
    for (let i = 0; i < mtlText.length; i++) {
      if (typeof mtlText[i] !== 'string') throw new Error(`PrismRT: ${label} mtlText[${i}] must be a string`);
    }
    return mtlText.join('\n');
  }
  throw new Error(`PrismRT: ${label} mtlText must be a string or an array of strings`);
}

// ---------- MTL ----------

function _mtlNumber(args, directive, matName, lineNo) {
  if (args.length < 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a numeric argument`);
  return _parseNumber(args[0], `MTL line ${lineNo} (material "${matName}") ${directive}`);
}

function _mtlColor(args, directive, matName, lineNo) {
  if (args.length < 3) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires 3 numbers (r g b)`);
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = _parseNumber(args[i], `MTL line ${lineNo} (material "${matName}") ${directive}`);
    if (v < 0) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} components must be >= 0 (got ${v})`);
    out[i] = Math.fround(v); // 與 GPU f32 材質緩衝一致
  }
  return out;
}

/** 解析貼圖指令參數：略過 -選項 與其後連續數值參數（-s 1 1 1、-o u v w、-bm f…），取最後一個非選項 token 作為路徑 */
function _parseMapPath(rest, directive, matName, lineNo) {
  const tokens = rest.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a texture path`);
  }
  const remaining = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.startsWith('-')) {
      i++;
      while (i < tokens.length && NUMBER_RE.test(tokens[i])) i++;
      continue;
    }
    remaining.push(tok);
    i++;
  }
  if (remaining.length === 0) {
    throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a texture path (only options found)`);
  }
  return remaining[remaining.length - 1];
}

/**
 * 解析 MTL 文字為 Material Map。
 * 支援：newmtl、Kd、Ks、Ns、d、Pr、Pm、Ke、Ni、illum；
 * 貼圖：map_Kd（albedo）、map_Ke（emissive）、map_Bump/bump（normal）、map_Ns/map_Pr（roughness）；
 * 其餘 map_* 與未知指令記入 warnings。
 * textures：Map<materialName, { albedo?, emissive?, normal?, roughness? }>（路徑字串）。
 */
function parseMTL(text) {
  if (typeof text !== 'string') throw new Error('PrismRT: parseMTL requires text to be a string');
  const materials = new Map();
  const textures = new Map();
  const warnings = [];
  const unknownWarned = new Set();
  const mapWarned = new Set();
  let current = null;

  const finishMaterial = () => {
    if (!current) return;
    const m = current;
    current = null;
    if (m.textures) textures.set(m.name, m.textures);
    else textures.delete(m.name); // 同名材質重新定義且無貼圖時覆寫舊項目
    const overrides = { name: m.name };
    if (m.kd) overrides.baseColor = m.kd; // Kd 直接視為 linear RGB
    if (m.pr !== undefined) overrides.roughness = m.pr; // Pr 優先於 Ns
    else if (m.ns !== undefined) overrides.roughness = clamp(Math.sqrt(Math.sqrt(2 / (m.ns + 2))), 0.03, 1);
    if (m.pm !== undefined) overrides.metallic = m.pm;
    if (m.opacity !== undefined) overrides.opacity = m.opacity;
    if (m.ke) {
      const maxKe = Math.max(m.ke[0], m.ke[1], m.ke[2]);
      if (maxKe > 0) {
        // 正規化拆分：shader 最終發光 = emissive × emissiveStrength，需等於 Ke
        overrides.emissive = [m.ke[0] / maxKe, m.ke[1] / maxKe, m.ke[2] / maxKe];
        overrides.emissiveStrength = maxKe;
      } else {
        overrides.emissive = [0, 0, 0];
        overrides.emissiveStrength = 1;
      }
    }
    if (m.ni !== undefined) overrides.ior = m.ni;
    if (m.clearcoat !== undefined) overrides.clearcoat = m.clearcoat;
    materials.set(m.name, Material.fromPreset('default', overrides));
  };

  for (const { text: line, lineNo } of _logicalLines(text)) {
    const { keyword, args, rest } = _splitLine(line);
    if (keyword === 'newmtl') {
      finishMaterial();
      if (!rest) throw new Error(`PrismRT: MTL line ${lineNo}: newmtl requires a material name`);
      current = { name: rest };
      continue;
    }
    if (!current) throw new Error(`PrismRT: MTL line ${lineNo}: directive "${keyword}" appears before any newmtl`);
    const matName = current.name;
    switch (keyword) {
      case 'Kd':
        current.kd = _mtlColor(args, 'Kd', matName, lineNo);
        break;
      case 'Ks': {
        const ks = _mtlColor(args, 'Ks', matName, lineNo);
        const lum = 0.2126 * ks[0] + 0.7152 * ks[1] + 0.0722 * ks[2];
        current.clearcoat = lum > 0.05 ? clamp(lum, 0, 1) : 0;
        break;
      }
      case 'Ns': {
        const ns = _mtlNumber(args, 'Ns', matName, lineNo);
        if (ns < 0) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Ns must be >= 0 (got ${ns})`);
        current.ns = ns;
        break;
      }
      case 'Pr': {
        const pr = _mtlNumber(args, 'Pr', matName, lineNo);
        if (pr < 0 || pr > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Pr must be in [0, 1] (got ${pr})`);
        current.pr = pr;
        break;
      }
      case 'Pm': {
        const pm = _mtlNumber(args, 'Pm', matName, lineNo);
        if (pm < 0 || pm > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Pm must be in [0, 1] (got ${pm})`);
        current.pm = pm;
        break;
      }
      case 'd': {
        const tok = args[0] === '-halo' ? args[1] : args[0];
        if (tok === undefined) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): d requires a numeric argument`);
        const opacity = _parseNumber(tok, `MTL line ${lineNo} (material "${matName}") d`);
        if (opacity < 0 || opacity > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): d (opacity) must be in [0, 1] (got ${opacity})`);
        current.opacity = opacity;
        break;
      }
      case 'Ke':
        current.ke = _mtlColor(args, 'Ke', matName, lineNo);
        break;
      case 'Ni': {
        const ni = _mtlNumber(args, 'Ni', matName, lineNo);
        if (ni < 1 || ni > 4) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Ni (ior) must be in [1, 4] (got ${ni})`);
        current.ni = ni;
        break;
      }
      case 'illum':
        break; // 接受但不使用
      default: {
        const lower = keyword.toLowerCase();
        const texKind = Object.prototype.hasOwnProperty.call(SUPPORTED_MAP_KINDS, lower) ? SUPPORTED_MAP_KINDS[lower] : null;
        if (texKind) {
          const path = _parseMapPath(rest, keyword, matName, lineNo);
          if (!current.textures) current.textures = {};
          current.textures[texKind] = path;
        } else if (lower.startsWith('map_') || TEXTURE_MAP_DIRECTIVES.has(lower)) {
          const key = `${matName}\u0000${keyword}`;
          if (!mapWarned.has(key)) {
            mapWarned.add(key);
            warnings.push(`unsupported MTL texture map "${keyword}" in material "${matName}" (ignored)`);
          }
        } else if (!unknownWarned.has(keyword)) {
          unknownWarned.add(keyword);
          warnings.push(`MTL: unknown directive "${keyword}" ignored`);
        }
        break;
      }
    }
  }
  finishMaterial();
  return { materials, warnings, textures };
}

// ---------- OBJ ----------

/**
 * 解析 Wavefront OBJ 文字。
 * 每個（object/group + material）組合成為 root 下的一個 Mesh；材質取自 mtlText 的 MTL 庫。
 */
function parseOBJ(text, options = {}) {
  if (typeof text !== 'string') throw new Error('PrismRT: parseOBJ requires text to be a string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('PrismRT: parseOBJ options must be an object');
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('PrismRT: parseOBJ flipV must be a boolean');
  const rootName = options.name ?? 'obj_root';
  if (typeof rootName !== 'string') throw new Error('PrismRT: parseOBJ name must be a string');

  const warnings = [];
  let materials = [];
  let mtlLibrary = null;
  let mtlTextures = null;
  const mtlText = options.mtlText;
  if (mtlText !== undefined && mtlText !== null) {
    const parsedMtl = parseMTL(_joinMtlText(mtlText, 'parseOBJ'));
    mtlLibrary = parsedMtl.materials;
    mtlTextures = parsedMtl.textures;
    materials = [...parsedMtl.materials.values()];
    warnings.push(...parsedMtl.warnings);
  }

  const positions = [];
  const texcoords = [];
  const normals = [];
  const root = new Group(rootName);
  let currentGroup = 'default';
  let currentMaterialName = null;
  let smoothingOff = false;
  let faceCounter = 0;
  const buckets = new Map();
  const usedMtlMaterials = new Set();
  const unsupportedObjWarned = new Set();
  const missingMaterialWarned = new Set();
  let defaultMaterial = null;

  const getDefaultMaterial = () => {
    if (!defaultMaterial) defaultMaterial = Material.fromPreset('default');
    return defaultMaterial;
  };
  const resolveMaterial = (matName) => {
    if (matName === null) return getDefaultMaterial();
    if (mtlLibrary && mtlLibrary.has(matName)) {
      const material = mtlLibrary.get(matName);
      usedMtlMaterials.add(material);
      return material;
    }
    if (!missingMaterialWarned.has(matName)) {
      missingMaterialWarned.add(matName);
      warnings.push(`OBJ: usemtl "${matName}" not found in the parsed MTL library; using default material`);
    }
    return getDefaultMaterial();
  };

  const resolveIndex = (str, count, kind, token, lineNo) => {
    if (!/^[+-]?\d+$/.test(str)) throw new Error(`PrismRT: OBJ line ${lineNo}: invalid ${kind} index "${str}" in face vertex "${token}"`);
    const n = parseInt(str, 10);
    if (n === 0) throw new Error(`PrismRT: OBJ line ${lineNo}: ${kind} index 0 is invalid (OBJ indices are 1-based) in face vertex "${token}"`);
    const idx = n > 0 ? n - 1 : count + n;
    if (idx < 0 || idx >= count) {
      throw new Error(`PrismRT: OBJ line ${lineNo}: ${kind} index ${n} out of range (${count} defined) in face vertex "${token}"`);
    }
    return idx;
  };

  for (const { text: line, lineNo } of _logicalLines(text)) {
    const { keyword, args, rest } = _splitLine(line);
    switch (keyword) {
      case 'v': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: v requires at least 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: vertex x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: vertex y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: vertex z`);
        positions.push(x, y, z);
        break;
      }
      case 'vt': {
        if (args.length < 1) throw new Error(`PrismRT: OBJ line ${lineNo}: vt requires at least 1 number (u [v] [w])`);
        const u = _parseNumber(args[0], `OBJ line ${lineNo}: texcoord u`);
        const v = args.length >= 2 ? _parseNumber(args[1], `OBJ line ${lineNo}: texcoord v`) : 0;
        texcoords.push(u, v);
        break;
      }
      case 'vn': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: vn requires 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: normal x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: normal y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: normal z`);
        const len = Math.hypot(x, y, z);
        if (!(len > 1e-12)) throw new Error(`PrismRT: OBJ line ${lineNo}: vn vector (${args[0]} ${args[1]} ${args[2]}) has zero length and cannot be normalized`);
        normals.push(x / len, y / len, z / len);
        break;
      }
      case 'f': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: face requires at least 3 vertices (got ${args.length})`);
        const corners = new Array(args.length);
        for (let i = 0; i < args.length; i++) {
          const token = args[i];
          const parts = token.split('/');
          if (parts.length > 3 || parts[0] === '') throw new Error(`PrismRT: OBJ line ${lineNo}: invalid face vertex "${token}"`);
          const v = resolveIndex(parts[0], positions.length / 3, 'vertex', token, lineNo);
          let vt = -1;
          if (parts.length >= 2 && parts[1] !== '') vt = resolveIndex(parts[1], texcoords.length / 2, 'texcoord', token, lineNo);
          let vn = -1;
          if (parts.length === 3 && parts[2] !== '') vn = resolveIndex(parts[2], normals.length / 3, 'normal', token, lineNo);
          corners[i] = { v, vt, vn };
        }
        const bucketKey = `${currentGroup}\u0000${currentMaterialName ?? ''}`;
        let bucket = buckets.get(bucketKey);
        if (!bucket) {
          bucket = { groupName: currentGroup, materialName: currentMaterialName, vertexMap: new Map(), P: [], U: [], N: [], A: [], I: [], hasMissingNormal: false };
          buckets.set(bucketKey, bucket);
        }
        faceCounter++;
        const indices = new Array(corners.length);
        for (let i = 0; i < corners.length; i++) {
          const c = corners[i];
          // 缺 vn 且 s off：以面為單位去重，讓 computeNormals 得到平面法線
          const flat = c.vn < 0 && smoothingOff;
          const key = flat ? `${c.v}/${c.vt}/f${faceCounter}` : `${c.v}/${c.vt}/${c.vn}`; // 以 (v, vt, vn) 去重
          let vi = bucket.vertexMap.get(key);
          if (vi === undefined) {
            vi = bucket.P.length / 3;
            bucket.vertexMap.set(key, vi);
            bucket.P.push(positions[c.v * 3], positions[c.v * 3 + 1], positions[c.v * 3 + 2]);
            if (c.vt >= 0) {
              const tv = texcoords[c.vt * 2 + 1];
              bucket.U.push(texcoords[c.vt * 2], flipV ? 1 - tv : tv);
            } else {
              bucket.U.push(0, 0);
            }
            if (c.vn >= 0) {
              bucket.N.push(normals[c.vn * 3], normals[c.vn * 3 + 1], normals[c.vn * 3 + 2]);
              bucket.A.push(1);
            } else {
              bucket.hasMissingNormal = true;
              bucket.N.push(0, 0, 0);
              bucket.A.push(0);
            }
          }
          indices[i] = vi;
        }
        // 多邊形以 v0 為中心做 fan 三角化
        for (let i = 1; i < indices.length - 1; i++) bucket.I.push(indices[0], indices[i], indices[i + 1]);
        break;
      }
      case 'o':
      case 'g': {
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: "${keyword}" requires a name`);
        currentGroup = rest;
        break;
      }
      case 'usemtl': {
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: usemtl requires a material name`);
        currentMaterialName = rest;
        break;
      }
      case 'mtllib': {
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: mtllib requires a file name`);
        // 檔案載入由 loadOBJ 負責；parseOBJ 使用外部傳入的 mtlText
        break;
      }
      case 's': {
        const group = args[0];
        smoothingOff = group === undefined || group === 'off' || group === '0';
        break;
      }
      case 'l':
      case 'p': {
        if (!unsupportedObjWarned.has(keyword)) {
          unsupportedObjWarned.add(keyword);
          warnings.push(`OBJ: unsupported directive "${keyword}" (${keyword === 'l' ? 'line' : 'point'} elements) ignored`);
        }
        break;
      }
      default: {
        if (!unsupportedObjWarned.has(keyword)) {
          unsupportedObjWarned.add(keyword);
          warnings.push(`OBJ: unknown directive "${keyword}" ignored`);
        }
        break;
      }
    }
  }

  for (const bucket of buckets.values()) {
    const pos = new Float32Array(bucket.P);
    const uvs = new Float32Array(bucket.U);
    const indices = new Uint32Array(bucket.I);
    const nrm = new Float32Array(bucket.N);
    if (bucket.hasMissingNormal) {
      // 逐頂點補齊：保留作者法線，只為缺 vn 的頂點計算
      const computed = computeNormals(pos, indices);
      for (let i = 0; i < bucket.A.length; i++) {
        if (bucket.A[i] === 0) {
          nrm[i * 3] = computed[i * 3];
          nrm[i * 3 + 1] = computed[i * 3 + 1];
          nrm[i * 3 + 2] = computed[i * 3 + 2];
        }
      }
    }
    const geometry = new Geometry({ positions: pos, normals: nrm, uvs, indices, name: bucket.groupName });
    geometry.ensureAttributes(); // tangents、curvature
    geometry.computeBounds();
    root.add(new Mesh(geometry, resolveMaterial(bucket.materialName), { name: bucket.groupName }));
  }

  // 僅對實際被 OBJ 使用的材質發出貼圖請求（material 為 materials 陣列中的同一實例）
  const textureRequests = [];
  if (mtlTextures) {
    for (const material of usedMtlMaterials) {
      const entry = mtlTextures.get(material.name);
      if (!entry) continue;
      for (const kind of TEXTURE_KINDS) {
        if (entry[kind] !== undefined) textureRequests.push({ material, kind, path: entry[kind] });
      }
    }
  }

  root.userData.warnings = warnings;
  root.userData.materials = materials;
  root.userData.textureRequests = textureRequests;
  return { root, materials, warnings, textureRequests };
}

// ---------- loadOBJ ----------

function _resolveUrl(value, base, label) {
  try {
    return new URL(value, base).href;
  } catch (err) {
    throw new Error(`PrismRT: ${label}: invalid URL "${value}"`);
  }
}

function _isFailedResponse(res) {
  if (!res) return true;
  if (res.ok === false) return true;
  if (res.ok === undefined && typeof res.status === 'number' && res.status >= 400) return true;
  return false;
}

async function _fetchText(resolvedUrl, label) {
  let res;
  try {
    res = await fetch(resolvedUrl);
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`PrismRT: ${label}: fetch "${resolvedUrl}" failed (${reason})`);
  }
  if (_isFailedResponse(res)) {
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    const statusText = res && typeof res.statusText === 'string' && res.statusText ? ` ${res.statusText}` : '';
    throw new Error(`PrismRT: ${label}: fetch "${resolvedUrl}" failed (HTTP ${status}${statusText})`);
  }
  let body;
  try {
    body = await res.text();
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`PrismRT: ${label}: reading response from "${resolvedUrl}" failed (${reason})`);
  }
  if (typeof body !== 'string') throw new Error(`PrismRT: ${label}: response from "${resolvedUrl}" is not text`);
  return body;
}

function _collectMtllibs(objText) {
  const names = [];
  for (const { text: line } of _logicalLines(objText)) {
    const { keyword, args } = _splitLine(line);
    if (keyword !== 'mtllib') continue;
    for (const n of args) if (!names.includes(n)) names.push(n);
  }
  return names;
}

function _collectMtlMaterialNames(text) {
  const names = [];
  for (const { text: line } of _logicalLines(text)) {
    const { keyword, rest } = _splitLine(line);
    if (keyword === 'newmtl' && rest) names.push(rest);
  }
  return names;
}

function _safeResolveUrl(value, base) {
  if (!base) return value;
  try {
    return new URL(value, base).href;
  } catch (err) {
    return value; // 無法解析時保留原始路徑，交由後續載入器處理
  }
}

function _errorReason(err) {
  return err && err.message ? err.message : String(err);
}

function _mimeFromPath(path) {
  const clean = String(path).split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return '';
  return MIME_BY_EXTENSION[clean.slice(dot + 1).toLowerCase()] ?? '';
}

function _sniffImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  return '';
}

/** 瀏覽器預設解碼器（與 glb_loader 相同模式）；所有瀏覽器 API 皆於函式內以 typeof 防護 */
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

function _validateDecodedImage(decoded, label) {
  if (!decoded || typeof decoded !== 'object') {
    throw new Error(`PrismRT: ${label} must resolve to { width, height, data }`);
  }
  const { width, height, data } = decoded;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`PrismRT: ${label} returned invalid dimensions (${width}x${height})`);
  }
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new Error(`PrismRT: ${label} data must be a Uint8Array or Uint8ClampedArray`);
  }
  if (data.length !== width * height * 4) {
    throw new Error(`PrismRT: ${label} data length ${data.length} must equal width*height*4 (${width * height * 4})`);
  }
  return { width, height, data };
}

/** roughness 灰階圖 → ORM tile（R=255 無 AO、G=亮度、B=0 無金屬、A=255） */
function _roughnessImageToOrm(image) {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height * 4);
  const pixels = width * height;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const lum = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
    out[o] = 255;
    out[o + 1] = lum < 0 ? 0 : lum > 255 ? 255 : lum;
    out[o + 2] = 0;
    out[o + 3] = 255;
  }
  return { width, height, data: out };
}

/** 取得單一貼圖請求的 RGBA 像素；失敗時記錄 warning 並回傳 null */
async function _obtainTextureImage(request, resolvedPath, decodeImage, loadTexture, warnings) {
  const { path, kind } = request;
  if (loadTexture) {
    let raw;
    try {
      raw = await loadTexture(path, kind);
    } catch (err) {
      warnings.push(`OBJ texture load failed: ${path} (${_errorReason(err)}); skipped`);
      return null;
    }
    return _validateDecodedImage(raw, `loadTexture("${path}")`);
  }
  const hasDefaultDecoder = typeof createImageBitmap !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
  if (typeof fetch !== 'function' || (!decodeImage && !hasDefaultDecoder)) {
    warnings.push(`OBJ texture skipped (no decoder): ${path}`);
    return null;
  }
  let res;
  try {
    res = await fetch(resolvedPath);
  } catch (err) {
    warnings.push(`OBJ texture fetch failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  if (_isFailedResponse(res) || !res || typeof res.arrayBuffer !== 'function') {
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    warnings.push(`OBJ texture fetch failed: ${path} (HTTP ${status}); skipped`);
    return null;
  }
  let ab;
  try {
    ab = await res.arrayBuffer();
  } catch (err) {
    warnings.push(`OBJ texture fetch failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  let bytes;
  if (ab instanceof ArrayBuffer) bytes = new Uint8Array(ab);
  else if (ArrayBuffer.isView(ab)) bytes = new Uint8Array(ab.buffer, ab.byteOffset, ab.byteLength);
  else {
    warnings.push(`OBJ texture fetch failed: ${path} (response body is not binary); skipped`);
    return null;
  }
  if (bytes.length === 0) {
    warnings.push(`OBJ texture decode failed: ${path} (empty image data); skipped`);
    return null;
  }
  let headerMime = '';
  if (res.headers && typeof res.headers.get === 'function') {
    const ct = res.headers.get('content-type');
    if (typeof ct === 'string') headerMime = ct.split(';')[0].trim().toLowerCase();
  }
  if (headerMime === 'image/jpg') headerMime = 'image/jpeg';
  let mime = headerMime.startsWith('image/') ? headerMime : '';
  if (!mime) mime = _mimeFromPath(resolvedPath);
  if (!mime) mime = _sniffImageMime(bytes);
  if (!mime) mime = headerMime || 'application/octet-stream';
  let decoded;
  try {
    decoded = decodeImage ? await decodeImage(bytes, mime) : await _defaultDecodeImage(bytes, mime);
  } catch (err) {
    warnings.push(`OBJ texture decode failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  return _validateDecodedImage(decoded, `decodeImage("${path}")`);
}

/**
 * 依 textureRequests 取得像素並打包進三張 TextureAtlas（albedo 含 baseColor+emissive、normal、orm）。
 * 回傳 { albedo, normal, orm }（未使用的為 null）或 null（無任何成功貼圖）。
 */
async function _loadObjTextures(requests, { decodeImage, loadTexture, baseForRequest, warnings }) {
  if (requests.length === 0) return null;
  const atlases = { albedo: null, normal: null, orm: null };
  const getAtlas = (role) => {
    if (!atlases[role]) atlases[role] = new TextureAtlas({ maxSize: 4096, padding: 2, name: `obj_${role}` });
    return atlases[role];
  };
  const pending = [];
  const decodedCache = new Map(); // 成功解碼的原始 RGBA，依 (kind, 來源) 快取避免重複載入
  let any = false;

  for (const request of requests) {
    const { material, kind, path } = request;
    const resolvedPath = baseForRequest(request);
    const cacheKey = loadTexture ? `load\u0000${kind}\u0000${path}` : `fetch\u0000${resolvedPath}`;
    let image = decodedCache.get(cacheKey);
    if (!image) {
      image = await _obtainTextureImage(request, resolvedPath, decodeImage, loadTexture, warnings);
      if (!image) continue;
      decodedCache.set(cacheKey, image);
    }
    let role;
    let tileKey;
    let mapKey;
    let tileImage = image;
    if (kind === 'albedo') {
      role = 'albedo'; tileKey = `albedo:${path}`; mapKey = 'albedo';
    } else if (kind === 'emissive') {
      role = 'albedo'; tileKey = `emissive:${path}`; mapKey = 'emissive';
    } else if (kind === 'normal') {
      role = 'normal'; tileKey = `normal:${path}`; mapKey = 'normal';
    } else if (kind === 'roughness') {
      role = 'orm'; tileKey = `orm:${path}`; mapKey = 'orm';
      tileImage = _roughnessImageToOrm(image);
    } else {
      throw new Error(`PrismRT: internal error: unknown OBJ texture kind "${kind}"`);
    }
    const atlas = getAtlas(role);
    if (!atlas.has(tileKey)) atlas.add(tileKey, tileImage);
    pending.push({ material, mapKey, role, tileKey });
    any = true;
  }

  if (!any) return null;
  for (const role of ['albedo', 'normal', 'orm']) {
    if (atlases[role] && atlases[role].tileCount > 0) {
      atlases[role].build();
    } else {
      atlases[role] = null;
    }
  }
  for (const entry of pending) {
    entry.material.maps[entry.mapKey] = { rect: atlases[entry.role].uvRect(entry.tileKey), tile: true };
  }
  return atlases;
}

/**
 * 由 URL 載入 OBJ，並視情況抓取 mtllib（或使用 opts.mtlText / opts.mtlUrl）。
 * MTL 抓取失敗僅記錄 warning 並繼續；OBJ 本身抓取失敗則 throw。
 * 貼圖：opts.loadTexture 優先，否則 fetch + decodeImage（預設 createImageBitmap + OffscreenCanvas）；
 * 無解碼器或個別貼圖失敗時記錄 warning 並跳過該貼圖。
 */
async function loadOBJ(url, options = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) throw new Error('PrismRT: loadOBJ requires a non-empty url string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('PrismRT: loadOBJ options must be an object');
  const mtlUrl = options.mtlUrl;
  if (mtlUrl !== undefined && mtlUrl !== null && (typeof mtlUrl !== 'string' || mtlUrl.trim().length === 0)) {
    throw new Error('PrismRT: loadOBJ mtlUrl must be a non-empty string');
  }
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('PrismRT: loadOBJ flipV must be a boolean');
  const name = options.name ?? 'obj_root';
  if (typeof name !== 'string') throw new Error('PrismRT: loadOBJ name must be a string');
  const decodeImage = options.decodeImage === undefined || options.decodeImage === null ? null : options.decodeImage;
  if (decodeImage !== null && typeof decodeImage !== 'function') throw new Error('PrismRT: loadOBJ decodeImage must be a function');
  const loadTexture = options.loadTexture === undefined || options.loadTexture === null ? null : options.loadTexture;
  if (loadTexture !== null && typeof loadTexture !== 'function') throw new Error('PrismRT: loadOBJ loadTexture must be a function');
  if (typeof fetch !== 'function') throw new Error('PrismRT: loadOBJ requires global fetch');

  const rawUrl = url.trim();
  const locationHref = globalThis.location && typeof globalThis.location.href === 'string' && globalThis.location.href.length > 0
    ? globalThis.location.href
    : 'http://localhost/';
  const objUrl = _resolveUrl(rawUrl, locationHref, 'loadOBJ url');
  const objText = await _fetchText(objUrl, `loadOBJ "${rawUrl}"`);

  // MTL 來源（依優先順序）：inline mtlText，或抓取 mtllib / mtlUrl；每筆記錄其所在 URL 供貼圖相對路徑解析
  const mtlSources = [];
  if (options.mtlText !== undefined && options.mtlText !== null) {
    const inlineBase = mtlUrl !== undefined && mtlUrl !== null ? _safeResolveUrl(mtlUrl.trim(), objUrl) : objUrl;
    mtlSources.push({ text: _joinMtlText(options.mtlText, 'loadOBJ'), baseUrl: inlineBase });
  }
  const fetchWarnings = [];
  if (mtlSources.length === 0) {
    let mtlNames = _collectMtllibs(objText);
    if (mtlUrl !== undefined && mtlUrl !== null) {
      const replacement = mtlUrl.trim();
      mtlNames = mtlNames.length > 0 ? [replacement, ...mtlNames.slice(1)] : [replacement];
    }
    for (const mtlName of mtlNames) {
      let resolved;
      try {
        resolved = _resolveUrl(mtlName, objUrl, `loadOBJ mtllib "${mtlName}"`);
      } catch (err) {
        fetchWarnings.push(`${err.message}; continuing without it`);
        continue;
      }
      let res;
      try {
        res = await fetch(resolved);
      } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        fetchWarnings.push(`loadOBJ: failed to fetch mtllib "${mtlName}" from "${resolved}" (${reason}); continuing without it`);
        continue;
      }
      if (_isFailedResponse(res)) {
        const status = res && typeof res.status === 'number' ? res.status : 'unknown';
        fetchWarnings.push(`loadOBJ: failed to fetch mtllib "${mtlName}" from "${resolved}" (HTTP ${status}); continuing without it`);
        continue;
      }
      let body;
      try {
        body = await res.text();
      } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        fetchWarnings.push(`loadOBJ: failed to read mtllib "${mtlName}" from "${resolved}" (${reason}); continuing without it`);
        continue;
      }
      if (typeof body !== 'string') {
        fetchWarnings.push(`loadOBJ: failed to read mtllib "${mtlName}" from "${resolved}" (response body is not text); continuing without it`);
        continue;
      }
      mtlSources.push({ text: body, baseUrl: resolved });
    }
  }
  const mtlSource = mtlSources.length > 0 ? mtlSources.map((s) => s.text).join('\n') : undefined;

  const parsed = parseOBJ(objText, { mtlText: mtlSource, flipV, name });
  const warnings = fetchWarnings.concat(parsed.warnings);
  parsed.root.userData.warnings = warnings;
  parsed.root.userData.materials = parsed.materials;
  parsed.root.userData.textureRequests = parsed.textureRequests;

  if (parsed.textureRequests.length > 0) {
    // 材質 → 所屬 MTL 所在 URL（同名材質後定義者覆寫，與 parseMTL 的 Map 行為一致）
    const materialBaseUrls = new Map();
    for (const source of mtlSources) {
      for (const matName of _collectMtlMaterialNames(source.text)) materialBaseUrls.set(matName, source.baseUrl);
    }
    const defaultBase = mtlSources.length === 1 ? mtlSources[0].baseUrl : objUrl;
    const baseForRequest = (request) => {
      const base = materialBaseUrls.get(request.material.name) ?? defaultBase;
      return _safeResolveUrl(request.path, base);
    };
    const atlases = await _loadObjTextures(parsed.textureRequests, { decodeImage, loadTexture, baseForRequest, warnings });
    parsed.root.userData.warnings = warnings;
    parsed.root.userData.prismAtlases = atlases;
  } else {
    parsed.root.userData.prismAtlases = null;
  }
  return parsed.root;
}
__exports["parseMTL"] = parseMTL;
__exports["parseOBJ"] = parseOBJ;
__exports["loadOBJ"] = loadOBJ;

});

// ---- importers/glb_loader.js ----
__def("importers/glb_loader.js", function(__exports, __req) {
// PrismRT glTF 2.0 二進位（GLB）載入器：純 CPU 解析、影像解碼可注入（契約見 AGENTS.md §10、§12）

const { Mat4, Vec3, radToDeg, computeNormals, computeCurvature } = __req("core/math.js");
const { Geometry } = __req("core/geometry.js");
const { Material } = __req("core/material.js");
const { Group, Mesh, Light } = __req("core/scene.js");
const { TextureAtlas } = __req("core/texture_atlas.js");
const { AnimationClip } = __req("core/animation.js");
const { Bone, SkinnedMesh } = __req("core/skinning.js");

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

// ---------- KTX2 ----------

function _ktx2View(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('PrismRT: readKtx2 requires an ArrayBuffer or Uint8Array');
}

function _readU64(dv, offset, label) {
  const lo = dv.getUint32(offset, true);
  const hi = dv.getUint32(offset + 4, true);
  if (hi > 0x1fffff) throw new Error(`PrismRT: invalid KTX2 ${label} (out of range)`);
  const value = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(value)) throw new Error(`PrismRT: invalid KTX2 ${label} (out of range)`);
  return value;
}

/**
 * 解析 KTX2 容器標頭與 level 0 索引。
 * vkFormat 37/43（RGBA8 UNORM/SRGB）且 supercompression 0 時，data 為 level 0 緊密排列的 RGBA8 像素（width*height*4）；
 * 其餘格式 data 為 null（由呼叫端委派 decodeKtx2 hook 或警告跳過）；可解碼但 level 資料不足時 error 為原因字串。
 * @param {ArrayBuffer|ArrayBufferView} bytes
 * @returns {{width:number, height:number, vkFormat:number, supercompression:number, levelCount:number, levelByteOffset:number, levelByteLength:number, data:Uint8Array|null, error:string|null}}
 */
function readKtx2(bytes) {
  const u8 = _ktx2View(bytes);
  if (u8.length < 12) throw new Error(`PrismRT: invalid KTX2 data: ${u8.length} bytes is shorter than the 12-byte identifier`);
  if (!_isKtx2(u8)) throw new Error('PrismRT: invalid KTX2 identifier');
  if (u8.length < KTX2_HEADER_BYTES) {
    throw new Error(`PrismRT: invalid KTX2 data: ${u8.length} bytes is shorter than the ${KTX2_HEADER_BYTES}-byte header`);
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const vkFormat = dv.getUint32(12, true);
  const width = dv.getUint32(20, true);
  const height = dv.getUint32(24, true);
  const levelCountRaw = dv.getUint32(40, true);
  const supercompression = dv.getUint32(44, true);
  if (width === 0 || height === 0) throw new Error(`PrismRT: invalid KTX2 dimensions ${width}x${height}`);
  // 規格：levelCount 為 0 時視為僅 level 0
  const levelCount = levelCountRaw === 0 ? 1 : levelCountRaw;
  if (levelCount > 64) throw new Error(`PrismRT: invalid KTX2 levelCount ${levelCountRaw}`);
  const levelIndexBytes = levelCount * KTX2_LEVEL_ENTRY_BYTES;
  if (KTX2_HEADER_BYTES + levelIndexBytes > u8.length) {
    throw new Error(`PrismRT: invalid KTX2 data: level index (${levelIndexBytes} bytes at offset ${KTX2_HEADER_BYTES}) exceeds file length ${u8.length}`);
  }
  const levelByteOffset = _readU64(dv, KTX2_HEADER_BYTES, 'level 0 byteOffset');
  const levelByteLength = _readU64(dv, KTX2_HEADER_BYTES + 8, 'level 0 byteLength');
  if (levelByteOffset + levelByteLength > u8.length) {
    throw new Error(`PrismRT: invalid KTX2 data: level 0 range [${levelByteOffset}, ${levelByteOffset + levelByteLength}) exceeds file length ${u8.length}`);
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
  if (!_isPlainObject(options)) throw new Error('PrismRT: parseGLB options must be an object');
  const { decodeImage, decodeKtx2, atlasMaxSize = 4096, baseUrl = null } = options;
  if (decodeImage !== undefined && decodeImage !== null && typeof decodeImage !== 'function') {
    throw new Error('PrismRT: parseGLB decodeImage must be a function');
  }
  if (decodeKtx2 !== undefined && decodeKtx2 !== null && typeof decodeKtx2 !== 'function') {
    throw new Error('PrismRT: parseGLB decodeKtx2 must be a function');
  }
  if (!Number.isInteger(atlasMaxSize) || atlasMaxSize < 16 || (atlasMaxSize & (atlasMaxSize - 1)) !== 0) {
    throw new Error(`PrismRT: parseGLB atlasMaxSize must be a power of two >= 16 (got ${atlasMaxSize})`);
  }
  if (baseUrl !== null && typeof baseUrl !== 'string') throw new Error('PrismRT: parseGLB baseUrl must be a string');
  return { decodeImage: decodeImage ?? null, decodeKtx2: decodeKtx2 ?? null, atlasMaxSize, baseUrl };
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
    if (SUPPORTED_EXTENSIONS.has(ext)) return;
    if (ext === 'KHR_draco_mesh_compression') return ctx.warn(WARN.draco);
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
  if (!_isPlainObject(sparse)) throw new Error(`PrismRT: accessor ${accessorIndex} sparse must be an object`);
  if (!Number.isInteger(sparse.count) || sparse.count < 0) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.count must be a non-negative integer`);
  }
  const sparseCount = sparse.count;
  const indices = sparse.indices;
  const values = sparse.values;
  if (!_isPlainObject(indices)) throw new Error(`PrismRT: accessor ${accessorIndex} sparse.indices must be an object`);
  if (!_isPlainObject(values)) throw new Error(`PrismRT: accessor ${accessorIndex} sparse.values must be an object`);
  const idxComp = COMPONENT_TYPES[indices.componentType];
  if (!idxComp || (indices.componentType !== 5121 && indices.componentType !== 5123 && indices.componentType !== 5125)) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.indices.componentType must be UNSIGNED_BYTE/SHORT/INT`);
  }
  if (!Number.isInteger(indices.bufferView) || indices.bufferView < 0 || indices.bufferView >= ctx.bufferViews.length) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.indices.bufferView out of range [0, ${ctx.bufferViews.length})`);
  }
  if (!Number.isInteger(values.bufferView) || values.bufferView < 0 || values.bufferView >= ctx.bufferViews.length) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.values.bufferView out of range [0, ${ctx.bufferViews.length})`);
  }
  const idxByteOffset = indices.byteOffset ?? 0;
  const valByteOffset = values.byteOffset ?? 0;
  if (!Number.isInteger(idxByteOffset) || idxByteOffset < 0) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.indices.byteOffset must be a non-negative integer`);
  }
  if (!Number.isInteger(valByteOffset) || valByteOffset < 0) {
    throw new Error(`PrismRT: accessor ${accessorIndex} sparse.values.byteOffset must be a non-negative integer`);
  }
  const idxLayout = _bufferViewLayout(ctx, indices.bufferView);
  const valLayout = _bufferViewLayout(ctx, values.bufferView);
  if (idxLayout.byteStride !== null && idxLayout.byteStride < idxComp.size) {
    throw new Error(`PrismRT: bufferView ${idxLayout.index} byteStride is smaller than sparse index size ${idxComp.size}`);
  }
  if (valLayout.byteStride !== null && valLayout.byteStride < elemSize) {
    throw new Error(`PrismRT: bufferView ${valLayout.index} byteStride is smaller than sparse element size ${elemSize}`);
  }
  const idxStride = idxLayout.byteStride ?? idxComp.size;
  const valStride = valLayout.byteStride ?? elemSize;
  if (sparseCount > 0) {
    const idxNeeded = idxByteOffset + (sparseCount - 1) * idxStride + idxComp.size;
    if (idxNeeded > idxLayout.byteLength) {
      throw new Error(`PrismRT: accessor ${accessorIndex} sparse indices need ${idxNeeded} bytes but bufferView ${idxLayout.index} has ${idxLayout.byteLength}`);
    }
    const valNeeded = valByteOffset + (sparseCount - 1) * valStride + elemSize;
    if (valNeeded > valLayout.byteLength) {
      throw new Error(`PrismRT: accessor ${accessorIndex} sparse values need ${valNeeded} bytes but bufferView ${valLayout.index} has ${valLayout.byteLength}`);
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
      throw new Error(`PrismRT: accessor ${accessorIndex} sparse index ${idx} at ${s} is out of range [0, ${count})`);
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
    throw new Error(`PrismRT: accessor index ${accessorIndex} out of range [0, ${ctx.accessors.length})`);
  }
  const acc = ctx.accessors[accessorIndex];
  if (!_isPlainObject(acc)) throw new Error(`PrismRT: accessor ${accessorIndex} must be an object`);
  const hasSparse = acc.sparse !== undefined && acc.sparse !== null;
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
  let out;
  if (acc.bufferView === undefined) {
    // 無 bufferView 的 accessor 依規格初始化為 0
    out = useFloat ? new Float32Array(total) : new comp.ArrayCtor(total);
  } else {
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
    if (!_isPlainObject(acc.sparse)) throw new Error(`PrismRT: accessor ${accessorIndex} sparse must be an object`);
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
    throw new Error(`PrismRT: ${label} must resolve to { width, height, data } for image ${imageIndex}`);
  }
  const { width, height, data } = decoded;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`PrismRT: ${label} returned invalid dimensions (${width}x${height}) for image ${imageIndex}`);
  }
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new Error(`PrismRT: ${label} data for image ${imageIndex} must be a Uint8Array or Uint8ClampedArray`);
  }
  if (data.length !== width * height * 4) {
    throw new Error(`PrismRT: ${label} data length ${data.length} for image ${imageIndex} must equal width*height*4 (${width * height * 4})`);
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
    if (tex.extensions.KHR_texture_basisu !== undefined && !_isPlainObject(tex.extensions.KHR_texture_basisu)) {
      throw new Error(`PrismRT: texture ${texIndex} KHR_texture_basisu must be an object`);
    }
    if (tex.extensions.EXT_texture_webp !== undefined && !_isPlainObject(tex.extensions.EXT_texture_webp)) {
      throw new Error(`PrismRT: texture ${texIndex} EXT_texture_webp must be an object`);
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

/**
 * KHR_texture_transform → affine UV 參數。
 * 規格：matrix = T * R * S；uv' = (matrix * vec3(uv,1)).xy
 * 展開（column-major GLSL mat3）：u' = cos*r*sx*u - sin*r*sy*v + ox；v' = sin*r*sx*u + cos*r*sy*v + oy
 * 以 matrix=[c*sx, -s*sy, s*sx, c*sy]（列優先 2x2）+ offset 保存，供 renderer 直接套用。
 */
function _parseTextureTransform(texInfo, label) {
  const ext = texInfo.extensions.KHR_texture_transform;
  if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${label} KHR_texture_transform must be an object`);
  const offset = _numberArray(ext.offset, 2, [0, 0], `${label} KHR_texture_transform offset`);
  const scale = _numberArray(ext.scale, 2, [1, 1], `${label} KHR_texture_transform scale`);
  const rotation = _finite(ext.rotation, 0, `${label} KHR_texture_transform rotation`);
  const texCoord = ext.texCoord ?? texInfo.texCoord ?? 0;
  if (!Number.isInteger(texCoord) || texCoord < 0) {
    throw new Error(`PrismRT: ${label} KHR_texture_transform.texCoord must be a non-negative integer`);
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
  if (!_isPlainObject(texInfo)) throw new Error(`PrismRT: ${label} must be a textureInfo object`);
  const texCoord = texInfo.texCoord ?? 0;
  if (!Number.isInteger(texCoord) || texCoord < 0) throw new Error(`PrismRT: ${label} texCoord must be a non-negative integer`);
  let transform = null;
  if (texInfo.extensions !== undefined) {
    if (!_isPlainObject(texInfo.extensions)) throw new Error(`PrismRT: ${label} extensions must be an object`);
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
    throw new Error(`PrismRT: ${label} texture index ${texIndex} is invalid or out of range [0, ${ctx.textures.length})`);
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
  if (!_isPlainObject(gm)) throw new Error(`PrismRT: material ${index} must be an object`);
  const name = (typeof gm.name === 'string' && gm.name.length > 0) ? gm.name : `material_${index}`;
  const pbr = gm.pbrMetallicRoughness === undefined ? {} : gm.pbrMetallicRoughness;
  if (!_isPlainObject(pbr)) throw new Error(`PrismRT: material "${name}" pbrMetallicRoughness must be an object`);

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
    if (!_isPlainObject(gm.extensions)) throw new Error(`PrismRT: material "${name}" extensions must be an object`);
    for (const key of Object.keys(gm.extensions)) {
      const ext = gm.extensions[key];
      const extLabel = `material "${name}" ${key}`;
      if (key === 'KHR_materials_emissive_strength') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        if (ext.emissiveStrength !== undefined) {
          emissiveStrength = _finite(ext.emissiveStrength, 1, `material "${name}" emissiveStrength`);
          if (emissiveStrength < 0) throw new Error(`PrismRT: material "${name}" emissiveStrength must be >= 0`);
          matParams.emissiveStrength = emissiveStrength;
        }
      } else if (key === 'KHR_materials_transmission') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        const t = _finite(ext.transmissionFactor, 0, `${extLabel} transmissionFactor`);
        if (t < 0 || t > 1) throw new Error(`PrismRT: ${extLabel} transmissionFactor must be in [0,1]`);
        matParams.transmission = t;
      } else if (key === 'KHR_materials_volume') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        if (ext.thicknessFactor !== undefined) {
          const th = _finite(ext.thicknessFactor, 0, `${extLabel} thicknessFactor`);
          if (th < 0) throw new Error(`PrismRT: ${extLabel} thicknessFactor must be >= 0`);
          matParams.thickness = th;
        }
        if (ext.attenuationColor !== undefined) {
          const c = _numberArray(ext.attenuationColor, 3, [1, 1, 1], `${extLabel} attenuationColor`);
          for (let k = 0; k < 3; k++) {
            if (c[k] < 0 || c[k] > 1) throw new Error(`PrismRT: ${extLabel} attenuationColor[${k}] must be in [0,1]`);
          }
          matParams.attenuationColor = c;
        }
        if (ext.attenuationDistance !== undefined) {
          const d = _finite(ext.attenuationDistance, 0, `${extLabel} attenuationDistance`);
          if (d < 0) throw new Error(`PrismRT: ${extLabel} attenuationDistance must be >= 0`);
          matParams.attenuationDistance = d;
        }
      } else if (key === 'KHR_materials_ior') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        const ior = _finite(ext.ior, 1.5, `${extLabel} ior`);
        if (ior < 1 || ior > 4) throw new Error(`PrismRT: ${extLabel} ior must be in [1,4]`);
        matParams.ior = ior;
      } else if (key === 'KHR_materials_clearcoat') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        const cf = _finite(ext.clearcoatFactor, 0, `${extLabel} clearcoatFactor`);
        const crf = _finite(ext.clearcoatRoughnessFactor, 0, `${extLabel} clearcoatRoughnessFactor`);
        if (cf < 0 || cf > 1) throw new Error(`PrismRT: ${extLabel} clearcoatFactor must be in [0,1]`);
        if (crf < 0 || crf > 1) throw new Error(`PrismRT: ${extLabel} clearcoatRoughnessFactor must be in [0,1]`);
        matParams.clearcoat = cf;
        matParams.clearcoatRoughness = crf;
      } else if (key === 'KHR_materials_sheen') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        const sc = _numberArray(ext.sheenColorFactor, 3, [0, 0, 0], `${extLabel} sheenColorFactor`);
        for (let k = 0; k < 3; k++) {
          if (sc[k] < 0 || sc[k] > 1) throw new Error(`PrismRT: ${extLabel} sheenColorFactor[${k}] must be in [0,1]`);
        }
        const sr = _finite(ext.sheenRoughnessFactor, 0, `${extLabel} sheenRoughnessFactor`);
        if (sr < 0 || sr > 1) throw new Error(`PrismRT: ${extLabel} sheenRoughnessFactor must be in [0,1]`);
        matParams.sheenColor = sc;
        matParams.sheen = (sc[0] > 0 || sc[1] > 0 || sc[2] > 0) ? 1 : 0;
        matParams.sheenRoughness = sr;
      } else if (key === 'KHR_materials_unlit') {
        if (!_isPlainObject(ext)) throw new Error(`PrismRT: ${extLabel} must be an object`);
        unlit = true;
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
  if (prim.targets !== undefined && !Array.isArray(prim.targets)) {
    throw new Error(`PrismRT: ${label} targets must be an array`);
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

  // Morph targets：POSITION/NORMAL delta（與 base 同頂點數）
  const morphTargets = [];
  if (prim.targets !== undefined) {
    for (let ti = 0; ti < prim.targets.length; ti++) {
      const targetDef = prim.targets[ti];
      if (!_isPlainObject(targetDef)) throw new Error(`PrismRT: ${label} target ${ti} must be an object`);
      const morph = {};
      if (targetDef.POSITION !== undefined) {
        const pRes = _readAccessor(ctx, targetDef.POSITION);
        if (pRes.type !== 'VEC3' || pRes.componentType !== 5126 || pRes.normalized) {
          throw new Error(`PrismRT: ${label} target ${ti} POSITION accessor must be non-normalized VEC3 FLOAT`);
        }
        if (pRes.count !== vertexCount) {
          throw new Error(`PrismRT: ${label} target ${ti} POSITION count ${pRes.count} does not match POSITION count ${vertexCount}`);
        }
        for (let i = 0; i < pRes.data.length; i++) {
          if (!Number.isFinite(pRes.data[i])) throw new Error(`PrismRT: ${label} target ${ti} POSITION contains non-finite values`);
        }
        morph.positions = pRes.data;
      }
      if (targetDef.NORMAL !== undefined) {
        const nRes = _readAccessor(ctx, targetDef.NORMAL);
        if (nRes.type !== 'VEC3' || nRes.componentType !== 5126 || nRes.normalized) {
          throw new Error(`PrismRT: ${label} target ${ti} NORMAL accessor must be non-normalized VEC3 FLOAT`);
        }
        if (nRes.count !== vertexCount) {
          throw new Error(`PrismRT: ${label} target ${ti} NORMAL count ${nRes.count} does not match POSITION count ${vertexCount}`);
        }
        for (let i = 0; i < nRes.data.length; i++) {
          if (!Number.isFinite(nRes.data[i])) throw new Error(`PrismRT: ${label} target ${ti} NORMAL contains non-finite values`);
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

// ---------- 蒙皮 / Morph / 燈光 / 動畫 ----------

/** 解析 json.skins[]：驗證 joints 節點索引並讀取 inverseBindMatrices（缺省時每關節 identity） */
function _parseSkinDefs(ctx) {
  const defs = [];
  for (let i = 0; i < ctx.skins.length; i++) {
    const skin = ctx.skins[i];
    if (!_isPlainObject(skin)) throw new Error(`PrismRT: skin ${i} must be an object`);
    const name = (typeof skin.name === 'string' && skin.name.length > 0) ? skin.name : `skin_${i}`;
    const joints = skin.joints;
    if (!Array.isArray(joints) || joints.length === 0) throw new Error(`PrismRT: skin ${i} joints must be a non-empty array`);
    for (let k = 0; k < joints.length; k++) {
      const j = joints[k];
      if (!Number.isInteger(j) || j < 0 || j >= ctx.nodes.length) {
        throw new Error(`PrismRT: skin ${i} joint ${k} node index ${j} out of range [0, ${ctx.nodes.length})`);
      }
    }
    if (skin.skeleton !== undefined) {
      if (!Number.isInteger(skin.skeleton) || skin.skeleton < 0 || skin.skeleton >= ctx.nodes.length) {
        throw new Error(`PrismRT: skin ${i} skeleton node index ${skin.skeleton} out of range [0, ${ctx.nodes.length})`);
      }
    }
    const ibm = new Float32Array(joints.length * 16);
    if (skin.inverseBindMatrices !== undefined) {
      const res = _readAccessor(ctx, skin.inverseBindMatrices);
      if (res.type !== 'MAT4' || res.componentType !== 5126 || res.normalized) {
        throw new Error(`PrismRT: skin ${i} inverseBindMatrices accessor must be non-normalized MAT4 FLOAT (got ${res.type} componentType ${res.componentType})`);
      }
      if (res.count < joints.length) {
        throw new Error(`PrismRT: skin ${i} inverseBindMatrices count ${res.count} is smaller than joint count ${joints.length}`);
      }
      for (let k = 0; k < joints.length * 16; k++) {
        if (!Number.isFinite(res.data[k])) throw new Error(`PrismRT: skin ${i} inverseBindMatrices contains non-finite values`);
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
  if (jRes.type !== 'VEC4') throw new Error(`PrismRT: ${label} JOINTS_0 accessor must be VEC4 (got ${jRes.type})`);
  if (jRes.componentType !== 5121 && jRes.componentType !== 5123) {
    throw new Error(`PrismRT: ${label} JOINTS_0 accessor must be UNSIGNED_BYTE or UNSIGNED_SHORT (got componentType ${jRes.componentType})`);
  }
  if (jRes.normalized) throw new Error(`PrismRT: ${label} JOINTS_0 accessor must not be normalized`);
  if (jRes.count !== vertexCount) {
    throw new Error(`PrismRT: ${label} JOINTS_0 count ${jRes.count} does not match POSITION count ${vertexCount}`);
  }
  const wRes = _readAccessor(ctx, attributes.WEIGHTS_0);
  if (wRes.type !== 'VEC4') throw new Error(`PrismRT: ${label} WEIGHTS_0 accessor must be VEC4 (got ${wRes.type})`);
  const wComp = wRes.componentType;
  const wValid = wComp === 5126 || ((wComp === 5121 || wComp === 5123) && wRes.normalized);
  if (!wValid) {
    throw new Error(`PrismRT: ${label} WEIGHTS_0 accessor must be FLOAT or normalized UNSIGNED_BYTE/UNSIGNED_SHORT (got componentType ${wComp})`);
  }
  if (wRes.count !== vertexCount) {
    throw new Error(`PrismRT: ${label} WEIGHTS_0 count ${wRes.count} does not match POSITION count ${vertexCount}`);
  }
  const jointCount = skin.joints.length;
  const quadCount = vertexCount * 4;
  const skinIndices = new Uint32Array(quadCount);
  for (let i = 0; i < quadCount; i++) {
    const v = jRes.data[i];
    if (!Number.isInteger(v) || v < 0 || v >= jointCount) {
      throw new Error(`PrismRT: ${label} JOINTS_0 index ${v} at vertex ${Math.floor(i / 4)} is out of range [0, ${jointCount})`);
    }
    skinIndices[i] = v;
  }
  const skinWeights = new Float32Array(quadCount);
  for (let i = 0; i < quadCount; i++) {
    const w = wRes.data[i];
    if (typeof w !== 'number' || !Number.isFinite(w)) {
      throw new Error(`PrismRT: ${label} WEIGHTS_0 contains non-finite values`);
    }
    if (w < 0) throw new Error(`PrismRT: ${label} WEIGHTS_0 weight ${w} at vertex ${Math.floor(i / 4)} must be >= 0`);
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
    throw new Error(`PrismRT: node ${nodeIndex} (mesh ${meshIndex}) morph weights must be an array of numbers`);
  }
  if (raw.length !== targetCount) {
    throw new Error(`PrismRT: node ${nodeIndex} (mesh ${meshIndex}) morph weights length ${raw.length} does not match morph target count ${targetCount}`);
  }
  const out = new Float32Array(targetCount);
  for (let i = 0; i < targetCount; i++) {
    const w = raw[i];
    if (typeof w !== 'number' || !Number.isFinite(w)) {
      throw new Error(`PrismRT: node ${nodeIndex} (mesh ${meshIndex}) morph weights[${i}] must be a finite number`);
    }
    out[i] = w;
  }
  return out;
}

/** 解析 json.extensions.KHR_lights_punctual.lights[] 為 PrismRT Light 參數 */
function _parseLightDefs(ctx) {
  const json = ctx.json;
  if (json.extensions === undefined || json.extensions.KHR_lights_punctual === undefined) return [];
  const ext = json.extensions.KHR_lights_punctual;
  if (!_isPlainObject(ext)) throw new Error('PrismRT: KHR_lights_punctual must be an object');
  const list = ext.lights === undefined ? [] : ext.lights;
  if (!Array.isArray(list)) throw new Error('PrismRT: KHR_lights_punctual.lights must be an array');
  const defs = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i];
    if (!_isPlainObject(l)) throw new Error(`PrismRT: KHR_lights_punctual light ${i} must be an object`);
    const label = `KHR_lights_punctual light ${i}`;
    const type = l.type;
    if (type !== 'directional' && type !== 'point' && type !== 'spot') {
      throw new Error(`PrismRT: ${label} has unsupported type "${type}"`);
    }
    const color = _numberArray(l.color, 3, [1, 1, 1], `${label} color`);
    for (let c = 0; c < 3; c++) {
      if (color[c] < 0) throw new Error(`PrismRT: ${label} color[${c}] must be >= 0`);
    }
    const intensity = _finite(l.intensity, 1, `${label} intensity`);
    if (intensity < 0) throw new Error(`PrismRT: ${label} intensity must be >= 0`);
    let range = 0;
    if (l.range !== undefined) {
      range = _finite(l.range, 0, `${label} range`);
      if (range < 0) throw new Error(`PrismRT: ${label} range must be >= 0`);
    }
    let angle = 30;
    let penumbra = 0;
    if (type === 'spot') {
      const spot = l.spot === undefined ? {} : l.spot;
      if (!_isPlainObject(spot)) throw new Error(`PrismRT: ${label} spot must be an object`);
      const inner = _finite(spot.innerConeAngle, 0, `${label} spot.innerConeAngle`);
      const outer = _finite(spot.outerConeAngle, Math.PI / 4, `${label} spot.outerConeAngle`);
      if (!(outer > 0)) throw new Error(`PrismRT: ${label} spot.outerConeAngle must be > 0`);
      if (inner < 0 || inner >= outer) throw new Error(`PrismRT: ${label} spot.innerConeAngle must be >= 0 and < outerConeAngle`);
      if (outer > Math.PI / 2 + 1e-6) throw new Error(`PrismRT: ${label} spot.outerConeAngle must be <= π/2`);
      angle = radToDeg(outer);
      if (angle > MAX_SPOT_ANGLE_DEG) {
        ctx.warn(`${label} spot.outerConeAngle ${angle.toFixed(2)}° exceeds PrismRT limit ${MAX_SPOT_ANGLE_DEG}°; clamped`);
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
  if (!_isPlainObject(ext)) throw new Error(`PrismRT: node ${nodeIndex} KHR_lights_punctual must be an object`);
  const lightIndex = ext.light;
  if (!Number.isInteger(lightIndex) || lightIndex < 0 || lightIndex >= lightDefs.length) {
    throw new Error(`PrismRT: node ${nodeIndex} KHR_lights_punctual.light index ${lightIndex} out of range [0, ${lightDefs.length})`);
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
      throw new Error(`PrismRT: node index ${nodeIndex} out of range [0, ${nodes.length})`);
    }
    // cycle 偵測優先於共享判斷：建構中就再次引用代表真的有環
    if (visiting.has(nodeIndex)) throw new Error(`PrismRT: node hierarchy contains a cycle at node ${nodeIndex}`);
    if (builtObjects.has(nodeIndex)) {
      // 共享節點：TRS 源自同一 node 定義故一致；場景圖僅容許單一父節點，故複製一份保留 TRS
      return _cloneHierarchyObject(builtObjects.get(nodeIndex));
    }
    visiting.add(nodeIndex);
    const node = nodes[nodeIndex];
    if (!_isPlainObject(node)) throw new Error(`PrismRT: node ${nodeIndex} must be an object`);
    const nodeName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : `node_${nodeIndex}`;

    // 節點擴充：KHR_lights_punctual（其餘為警告）
    let lightIndex = null;
    if (node.extensions !== undefined) {
      if (!_isPlainObject(node.extensions)) throw new Error(`PrismRT: node ${nodeIndex} extensions must be an object`);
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
      if (!Array.isArray(node.children)) throw new Error(`PrismRT: node ${nodeIndex} children must be an array`);
      childList = node.children;
    }

    // 蒙皮引用
    let skinIndex = -1;
    if (node.skin !== undefined) {
      if (!Number.isInteger(node.skin) || node.skin < 0 || node.skin >= skinDefs.length) {
        throw new Error(`PrismRT: node ${nodeIndex} skin index ${node.skin} out of range [0, ${skinDefs.length})`);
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
        throw new Error(`PrismRT: node ${nodeIndex} mesh index ${node.mesh} out of range [0, ${meshes.length})`);
      }
      const mesh = meshes[node.mesh];
      if (!_isPlainObject(mesh)) throw new Error(`PrismRT: mesh ${node.mesh} must be an object`);
      if (!Array.isArray(mesh.primitives)) throw new Error(`PrismRT: mesh ${node.mesh} primitives must be an array`);
      hasMesh = true;
      const meshName = (typeof mesh.name === 'string' && mesh.name.length > 0) ? mesh.name : `mesh_${node.mesh}`;
      baseName = (typeof node.name === 'string' && node.name.length > 0) ? node.name : meshName;
      prims = mesh.primitives;
      for (let p = 0; p < prims.length; p++) {
        const prim = prims[p];
        if (!_isPlainObject(prim)) throw new Error(`PrismRT: mesh ${node.mesh} primitive ${p} must be an object`);
        const geometryName = prims.length > 1 ? `${meshName}_primitive_${p}` : meshName;
        const builtPrim = _buildPrimitiveGeometry(ctx, node.mesh, p, prim, geometryName);
        if (!builtPrim) continue;
        const { geometry, morphTargets, vertexCount } = builtPrim;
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
      if (object === null) throw new Error('PrismRT: internal error: child node built without a hierarchy parent');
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
        throw new Error(`PrismRT: skin "${skin.name}" joint node ${j} could not be created as Bone`);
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
    if (!_isPlainObject(anim)) throw new Error(`PrismRT: animation ${ai} must be an object`);
    if (anim.name !== undefined && typeof anim.name !== 'string') throw new Error(`PrismRT: animation ${ai} name must be a string`);
    const clipName = (typeof anim.name === 'string' && anim.name.length > 0) ? anim.name : `animation_${ai}`;
    const channels = anim.channels === undefined ? [] : anim.channels;
    const samplers = anim.samplers === undefined ? [] : anim.samplers;
    if (!Array.isArray(channels)) throw new Error(`PrismRT: animation ${ai} channels must be an array`);
    if (!Array.isArray(samplers)) throw new Error(`PrismRT: animation ${ai} samplers must be an array`);

    const parsedSamplers = [];
    let maxTime = 0;
    for (let si = 0; si < samplers.length; si++) {
      const s = samplers[si];
      if (!_isPlainObject(s)) throw new Error(`PrismRT: animation ${ai} sampler ${si} must be an object`);
      if (s.input === undefined) throw new Error(`PrismRT: animation ${ai} sampler ${si} is missing input accessor`);
      if (s.output === undefined) throw new Error(`PrismRT: animation ${ai} sampler ${si} is missing output accessor`);
      const inRes = _readAccessor(ctx, s.input);
      if (inRes.type !== 'SCALAR' || inRes.componentType !== 5126 || inRes.normalized) {
        throw new Error(`PrismRT: animation ${ai} sampler ${si} input accessor must be SCALAR FLOAT (got ${inRes.type} componentType ${inRes.componentType})`);
      }
      if (inRes.count === 0) throw new Error(`PrismRT: animation ${ai} sampler ${si} input accessor has zero keyframes`);
      const times = inRes.data;
      for (let k = 0; k < times.length; k++) {
        const t = times[k];
        if (!Number.isFinite(t)) throw new Error(`PrismRT: animation ${ai} sampler ${si} input time[${k}] must be a finite number`);
        if (t > maxTime) maxTime = t;
      }
      const outRes = _readAccessor(ctx, s.output);
      if (outRes.componentType !== 5126 || outRes.normalized) {
        throw new Error(`PrismRT: animation ${ai} sampler ${si} output accessor must be FLOAT (got componentType ${outRes.componentType})`);
      }
      for (let k = 0; k < outRes.data.length; k++) {
        if (!Number.isFinite(outRes.data[k])) throw new Error(`PrismRT: animation ${ai} sampler ${si} output contains non-finite values`);
      }
      const interpolation = s.interpolation === undefined ? 'LINEAR' : s.interpolation;
      if (typeof interpolation !== 'string') throw new Error(`PrismRT: animation ${ai} sampler ${si} interpolation must be a string`);
      parsedSamplers.push({ times, values: outRes.data, count: outRes.count, type: outRes.type, interpolation });
    }

    const tracks = [];
    for (let ci = 0; ci < channels.length; ci++) {
      const ch = channels[ci];
      if (!_isPlainObject(ch)) throw new Error(`PrismRT: animation ${ai} channel ${ci} must be an object`);
      if (!Number.isInteger(ch.sampler) || ch.sampler < 0 || ch.sampler >= parsedSamplers.length) {
        throw new Error(`PrismRT: animation ${ai} channel ${ci} sampler index ${ch.sampler} out of range [0, ${parsedSamplers.length})`);
      }
      const sampler = parsedSamplers[ch.sampler];
      const target = ch.target;
      if (!_isPlainObject(target) || target.node === undefined || target.node === null) {
        ctx.warn(`Animation "${clipName}" channel ${ci} has no target node; skipped`);
        continue;
      }
      if (!Number.isInteger(target.node) || target.node < 0 || target.node >= ctx.nodes.length) {
        throw new Error(`PrismRT: animation ${ai} channel ${ci} target node ${target.node} out of range [0, ${ctx.nodes.length})`);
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
          throw new Error(`PrismRT: animation ${ai} channel ${ci} weights output accessor must be SCALAR (got ${sampler.type})`);
        }
        if (sampler.values.length % keyCount !== 0) {
          throw new Error(`PrismRT: animation ${ai} channel ${ci} weights output count ${sampler.values.length} is not a multiple of input key count ${keyCount}`);
        }
        const perKey = sampler.values.length / keyCount;
        if (perKey % keyMul !== 0) {
          throw new Error(`PrismRT: animation ${ai} channel ${ci} weights output count ${sampler.values.length} cannot be split into ${keyCount} keys of ${keyMul === 3 ? '3 × ' : ''}weightCount`);
        }
        const weightCount = perKey / keyMul;
        if (weightCount <= 0) throw new Error(`PrismRT: animation ${ai} channel ${ci} weights track has zero weights per key`);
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
          throw new Error(`PrismRT: animation ${ai} channel ${ci} ${path} output accessor must be ${expectedType} (got ${sampler.type})`);
        }
        const expectedCount = keyCount * keyMul;
        if (sampler.count !== expectedCount) {
          throw new Error(`PrismRT: animation ${ai} channel ${ci} ${path} output count ${sampler.count} does not match expected ${expectedCount} (${keyCount} keys${keyMul === 3 ? ' × 3 (CUBICSPLINE)' : ''})`);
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
async function parseGLB(arrayBuffer, options = {}) {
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
async function loadGLB(url, options = {}) {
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
  parsed.root.userData.animations = parsed.animations;
  parsed.root.userData.skins = parsed.skins;
  parsed.root.userData.lights = parsed.lights;
  return parsed.root;
}
__exports["readKtx2"] = readKtx2;
__exports["parseGLB"] = parseGLB;
__exports["loadGLB"] = loadGLB;

});

// ---- importers/image_loader.js ----
__def("importers/image_loader.js", function(__exports, __req) {
// PrismRT image_loader.js — 貼圖解碼與圖集載入（開發模式 fetch 相對 URL；單檔模式由 __PRISM_INLINE_ASSETS__ 轉 data: URI）
// 雙模式共用同一份場景程式碼：loadImagePixels('assets/wood.png') / loadTextureInto(atlas, key, src)

/**
 * 解析資產 URL：若打包器注入內聯資產表（globalThis.__PRISM_INLINE_ASSETS__）且命中，回傳 data: URI；否則原樣回傳。
 * @param {string} source
 * @returns {string}
 */
function resolveAssetURL(source) {
  if (typeof source !== 'string') return source;
  const map = typeof globalThis !== 'undefined' ? globalThis.__PRISM_INLINE_ASSETS__ : undefined;
  if (map && typeof map === 'object' && typeof map[source] === 'string') return map[source];
  return source;
}

async function _decodeImageToPixels(bytes, mimeType) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    throw new Error('PrismRT: loadImagePixels requires createImageBitmap + OffscreenCanvas to decode images');
  }
  const blob = new Blob([bytes], { type: mimeType || 'image/png' });
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new Error(`PrismRT: loadImagePixels failed to decode image (${mimeType || 'unknown'}): ${err && err.message ? err.message : err}`);
  }
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: img.width, height: img.height, data: new Uint8Array(img.data) };
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}

/**
 * 解碼圖片為 RGBA8 像素 { width, height, data: Uint8Array }（可直接餵給 TextureAtlas.add）。
 * @param {string|Blob|ArrayBuffer|ArrayBufferView} source URL/data URI 字串，或 Blob / 位元組
 * @param {{ mimeType?: string }} [options]
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
async function loadImagePixels(source, options = {}) {
  const mime = options && typeof options.mimeType === 'string' ? options.mimeType : '';
  if (typeof source === 'string') {
    if (source.length === 0) throw new Error('PrismRT: loadImagePixels source must be a non-empty string');
    const url = resolveAssetURL(source);
    if (typeof fetch !== 'function') throw new Error('PrismRT: loadImagePixels requires fetch (or pass image bytes)');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`PrismRT: loadImagePixels failed to load "${source}" (HTTP ${res.status})`);
    const buf = await res.arrayBuffer();
    const type = mime || (res.headers && res.headers.get && res.headers.get('content-type')) || 'image/png';
    return _decodeImageToPixels(new Uint8Array(buf), type);
  }
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return _decodeImageToPixels(new Uint8Array(await source.arrayBuffer()), mime || source.type || 'image/png');
  }
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    const u8 = source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    return _decodeImageToPixels(u8, mime || 'image/png');
  }
  throw new Error('PrismRT: loadImagePixels expects URL/data URI, Blob, ArrayBuffer or Uint8Array');
}

/**
 * 解碼並把貼圖加入 TextureAtlas（key 重複會由 atlas 丟錯）。
 * @param {import('../core/texture_atlas.js').TextureAtlas} atlas
 * @param {string} key
 * @param {string|Blob|ArrayBuffer|ArrayBufferView} source
 * @param {{ mimeType?: string }} [options]
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
async function loadTextureInto(atlas, key, source, options = {}) {
  if (!atlas || typeof atlas.add !== 'function') throw new Error('PrismRT: loadTextureInto expects a TextureAtlas');
  if (typeof key !== 'string' || key.length === 0) throw new Error('PrismRT: loadTextureInto key must be a non-empty string');
  const image = await loadImagePixels(source, options);
  atlas.add(key, image);
  return image;
}
__exports["resolveAssetURL"] = resolveAssetURL;
__exports["loadImagePixels"] = loadImagePixels;
__exports["loadTextureInto"] = loadTextureInto;

});

// ---- exporters/glb_exporter.js ----
__def("exporters/glb_exporter.js", function(__exports, __req) {
// PrismRT GLB 2.0 匯出器：場景圖 → 單一二進位 glTF（契約見 AGENTS.md §10 exporters、§12）

const { computeNormals } = __req("core/math.js");
const { Object3D, Mesh, InstancedMesh, Light } = __req("core/scene.js");
const { AnimationClip } = __req("core/animation.js");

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
    throw new Error(`PrismRT: exportGLB ${label} must be a finite number`);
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
  throw new Error(`PrismRT: exportGLB ${label} must be a Vec3 or [x, y, z]`);
}

function _normalizeQuat(x, y, z, w, label) {
  const len = Math.hypot(x, y, z, w);
  if (!Number.isFinite(len) || !(len > 1e-12)) {
    throw new Error(`PrismRT: exportGLB ${label} quaternion has zero or non-finite length`);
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
  if (!p || !q || !s) throw new Error(`PrismRT: exportGLB ${label} is missing position/quaternion/scale`);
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
  if (!geometry || typeof geometry !== 'object') throw new Error(`PrismRT: exportGLB ${label} has no geometry`);
  const rawPositions = geometry.positions;
  if (!_isNumericArray(rawPositions) || rawPositions.length === 0 || rawPositions.length % 3 !== 0) {
    throw new Error(`PrismRT: exportGLB ${label} geometry.positions must be a non-empty numeric array with length a multiple of 3`);
  }
  const positions = new Float32Array(rawPositions.length);
  for (let i = 0; i < rawPositions.length; i++) {
    const v = rawPositions[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: exportGLB ${label} geometry.positions[${i}] must be a finite number`);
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
      throw new Error(`PrismRT: exportGLB ${label} has no indices and vertexCount ${vertexCount} is not a multiple of 3`);
    }
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) indices[i] = i;
  } else {
    if (!_isNumericArray(rawIndices)) throw new Error(`PrismRT: exportGLB ${label} geometry.indices must be a Float32Array or numeric array`);
    if (rawIndices.length === 0 || rawIndices.length % 3 !== 0) {
      throw new Error(`PrismRT: exportGLB ${label} geometry.indices length ${rawIndices.length} must be a non-zero multiple of 3`);
    }
    indices = new Uint32Array(rawIndices.length);
    for (let i = 0; i < rawIndices.length; i++) {
      const v = rawIndices[i];
      if (!Number.isInteger(v) || v < 0 || v >= vertexCount) {
        throw new Error(`PrismRT: exportGLB ${label} geometry.indices[${i}] = ${v} is out of range [0, ${vertexCount})`);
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
      throw new Error(`PrismRT: exportGLB ${label} geometry.normals must have length ${vertexCount * 3} (vertexCount * 3)`);
    }
    normals = new Float32Array(rawNormals.length);
    for (let i = 0; i < rawNormals.length; i++) {
      const v = rawNormals[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: exportGLB ${label} geometry.normals[${i}] must be a finite number`);
      normals[i] = v;
    }
  }

  let uvs;
  const rawUvs = geometry.uvs;
  if (rawUvs === undefined || rawUvs === null) {
    uvs = new Float32Array(vertexCount * 2);
  } else {
    if (!_isNumericArray(rawUvs) || rawUvs.length !== vertexCount * 2) {
      throw new Error(`PrismRT: exportGLB ${label} geometry.uvs must have length ${vertexCount * 2} (vertexCount * 2)`);
    }
    uvs = new Float32Array(rawUvs.length);
    for (let i = 0; i < rawUvs.length; i++) {
      const v = rawUvs[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: exportGLB ${label} geometry.uvs[${i}] must be a finite number`);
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
function exportGLB(root, options = {}) {
  if (!(root instanceof Object3D)) throw new Error('PrismRT: exportGLB root must be an Object3D');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('PrismRT: exportGLB options must be an object');
  }
  const animations = options.animations === undefined ? [] : options.animations;
  if (!Array.isArray(animations)) throw new Error('PrismRT: exportGLB animations must be an array of AnimationClip');
  for (let i = 0; i < animations.length; i++) {
    if (!(animations[i] instanceof AnimationClip)) {
      throw new Error(`PrismRT: exportGLB animations[${i}] must be an AnimationClip`);
    }
  }
  const includeMaterials = options.includeMaterials === undefined ? true : options.includeMaterials;
  if (typeof includeMaterials !== 'boolean') throw new Error('PrismRT: exportGLB includeMaterials must be a boolean');

  const json = {
    asset: { version: '2.0', generator: 'PrismRT' },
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
    if (typeof material !== 'object') throw new Error('PrismRT: exportGLB material must be a Material instance');
    const name = typeof material.name === 'string' && material.name.length > 0 ? material.name : `material_${json.materials.length}`;
    const label = `material "${name}"`;
    const baseColor = _readVec3(material.baseColor, `${label} baseColor`);
    const emissive = _readVec3(material.emissive, `${label} emissive`);
    const opacity = _finiteNumber(material.opacity, `${label} opacity`);
    const metallic = _finiteNumber(material.metallic, `${label} metallic`);
    const roughness = _finiteNumber(material.roughness, `${label} roughness`);
    if (typeof material.doubleSided !== 'boolean') throw new Error(`PrismRT: exportGLB ${label} doubleSided must be a boolean`);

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
      // PrismRT attenuationDistance <= 0 表示無吸收；glTF 預設 Infinity（省略即無吸收）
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
        if (!target || typeof target !== 'object') throw new Error(`PrismRT: exportGLB ${label} morphTargets[${t}] is invalid`);
        const tgt = {};
        if (target.positions !== undefined && target.positions !== null) {
          if (target.positions.length !== data.vertexCount * 3) {
            throw new Error(`PrismRT: exportGLB ${label} morphTargets[${t}].positions length ${target.positions.length} does not match vertexCount ${data.vertexCount}`);
          }
          const delta = target.positions instanceof Float32Array ? target.positions : Float32Array.from(target.positions);
          tgt.POSITION = addAccessor(delta, COMPONENT_FLOAT, 'VEC3', data.vertexCount);
        }
        if (target.normals !== undefined && target.normals !== null) {
          if (target.normals.length !== data.vertexCount * 3) {
            throw new Error(`PrismRT: exportGLB ${label} morphTargets[${t}].normals length ${target.normals.length} does not match vertexCount ${data.vertexCount}`);
          }
          const deltaN = target.normals instanceof Float32Array ? target.normals : Float32Array.from(target.normals);
          tgt.NORMAL = addAccessor(deltaN, COMPONENT_FLOAT, 'VEC3', data.vertexCount);
        }
        if (Object.keys(tgt).length === 0) throw new Error(`PrismRT: exportGLB ${label} morphTargets[${t}] has neither positions nor normals`);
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
      if (!(child instanceof Object3D)) throw new Error(`PrismRT: exportGLB ${_objectLabel(obj)} has a child that is not an Object3D`);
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
      if (!(outer > 0) || outer > Math.PI / 2) throw new Error(`PrismRT: exportGLB ${label} angle must be in (0, 90] degrees`);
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
    if (!Number.isInteger(obj.count) || obj.count < 0) throw new Error('PrismRT: exportGLB InstancedMesh count must be a non-negative integer');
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
          if (!Number.isFinite(e[k])) throw new Error(`PrismRT: exportGLB InstancedMesh "${nm}" instance ${i} matrix contains a non-finite value`);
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
        if (!(c instanceof Object3D)) throw new Error(`PrismRT: exportGLB ${_objectLabel(obj)} has a child that is not an Object3D`);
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
      if (!Array.isArray(clip.tracks)) throw new Error(`PrismRT: exportGLB animation "${clipName}" tracks must be an array`);
      const samplers = [];
      const channels = [];
      for (let ti = 0; ti < clip.tracks.length; ti++) {
        const track = clip.tracks[ti];
        const where = `animation "${clipName}" track ${ti}`;
        if (!track || typeof track !== 'object' || Array.isArray(track)) throw new Error(`PrismRT: exportGLB ${where} must be an object`);
        const type = track.type;
        if (type !== 'translation' && type !== 'rotation' && type !== 'scale' && type !== 'weights') {
          throw new Error(`PrismRT: exportGLB ${where} has invalid type "${type}"`);
        }
        const interpolation = track.interpolation === undefined ? 'LINEAR' : track.interpolation;
        if (interpolation !== 'LINEAR' && interpolation !== 'STEP' && interpolation !== 'CUBICSPLINE') {
          throw new Error(`PrismRT: exportGLB ${where} has invalid interpolation "${interpolation}"`);
        }
        let targetObj = track.target;
        if (typeof targetObj === 'string') {
          targetObj = typeof root.getObjectByName === 'function' ? root.getObjectByName(targetObj) : undefined;
        }
        if (!(targetObj instanceof Object3D)) {
          throw new Error(`PrismRT: exportGLB animation target not found (${where})`);
        }
        const nodeIndex = nodeIndexByObject.get(targetObj);
        if (nodeIndex === undefined) {
          const targetName = typeof targetObj.name === 'string' && targetObj.name.length > 0 ? `"${targetObj.name}"` : where;
          throw new Error(`PrismRT: exportGLB animation target not found ${targetName}`);
        }
        const times = track.times;
        const values = track.values;
        if (!_isNumericArray(times) || times.length === 0) throw new Error(`PrismRT: exportGLB ${where} times must be a non-empty Float32Array or number[]`);
        if (!_isNumericArray(values)) throw new Error(`PrismRT: exportGLB ${where} values must be a Float32Array or number[]`);
        const timeData = new Float32Array(times.length);
        for (let k = 0; k < times.length; k++) {
          const t = times[k];
          if (typeof t !== 'number' || !Number.isFinite(t)) throw new Error(`PrismRT: exportGLB ${where} times[${k}] must be a finite number`);
          if (k > 0 && !(t > times[k - 1])) throw new Error(`PrismRT: exportGLB ${where} times must be strictly ascending`);
          timeData[k] = t;
        }
        const keyMul = interpolation === 'CUBICSPLINE' ? 3 : 1;
        let outputType;
        let outputCount;
        if (type === 'weights') {
          const perKey = values.length / times.length;
          const weightCount = perKey / keyMul;
          if (!Number.isInteger(weightCount) || weightCount <= 0) {
            throw new Error(`PrismRT: exportGLB ${where} values length ${values.length} is invalid for weights (must be times.length × ${keyMul === 3 ? '3 × ' : ''}weightCount)`);
          }
          outputType = 'SCALAR';
          outputCount = values.length; // 每個 key 的 weightCount 個純量（CUBICSPLINE 為 3 × weightCount）
        } else {
          const components = type === 'rotation' ? 4 : 3;
          const expected = times.length * components * keyMul;
          if (values.length !== expected) {
            throw new Error(`PrismRT: exportGLB ${where} values length ${values.length} must equal ${expected}`);
          }
          outputType = components === 4 ? 'VEC4' : 'VEC3';
          outputCount = times.length * keyMul; // 每 key 一個向量（CUBICSPLINE 每 key 為 inTangent/value/outTangent 三個向量）
        }
        const valueData = new Float32Array(values.length);
        for (let k = 0; k < values.length; k++) {
          const v = values[k];
          if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`PrismRT: exportGLB ${where} values[${k}] must be a finite number`);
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
__exports["exportGLB"] = exportGLB;

});

// ---- core/lod.js ----
__def("core/lod.js", function(__exports, __req) {
// PrismRT LOD：依相機距離選級 + M10 視錐剔除；純 CPU、零 npm 依賴、不碰渲染器

const { Vec3, AABB } = __req("core/math.js");
const { Geometry } = __req("core/geometry.js");

// ---------- 驗證助手 ----------

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _toVec3(v, label) {
  if (v instanceof Vec3 || (v && v.isVector3)) return v;
  if (Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView))) {
    if (v.length < 3) throw new Error(`PrismRT: ${label} must have 3 components`);
    const x = v[0], y = v[1], z = v[2];
    _num(x, `${label}[0]`); _num(y, `${label}[1]`); _num(z, `${label}[2]`);
    return new Vec3(x, y, z);
  }
  if (v && typeof v === 'object') {
    _num(v.x, `${label}.x`); _num(v.y, `${label}.y`); _num(v.z, `${label}.z`);
    return new Vec3(v.x, v.y, v.z);
  }
  throw new Error(`PrismRT: ${label} must be a Vec3, [x, y, z] or { x, y, z }`);
}

/** 直接由 positions 計 AABB：不依賴 geometry.bounds 快取，version 變動即能重算 */
function _computeBounds(geometry, label) {
  const p = geometry.positions;
  if (!p || p.length === 0 || p.length % 3 !== 0) throw new Error(`PrismRT: ${label} geometry has invalid positions`);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`PrismRT: ${label} geometry positions[${i}] is not finite`);
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return new AABB(new Vec3(minX, minY, minZ), new Vec3(maxX, maxY, maxZ));
}

// ---------- LODLevel ----------

class LODLevel {
  constructor(params = {}) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('PrismRT: LODLevel expects an options object');
    const { geometry, distance = 0, name = '' } = params;
    if (!(geometry instanceof Geometry)) throw new Error('PrismRT: LODLevel requires a Geometry');
    if (typeof name !== 'string') throw new Error('PrismRT: LODLevel name must be a string');
    this.geometry = geometry;
    this.name = name;
    // distance = 切換至此關卡的最小相機距離（升序排列）
    this.distance = _nonNeg(distance, 'LODLevel distance');
    this._cache = { version: -1, positionsRef: null, indicesRef: null, positionsLength: -1, indicesLength: -1, bounds: null };
  }

  get version() { return this.geometry.version ?? 0; }

  get triangleCount() { return this.geometry.triangleCount; }

  /** 快取 AABB；version／陣列參考／長度任一變動即重算（對應 Geometry.version 失效契約） */
  getBounds() {
    const g = this.geometry;
    const version = this.version;
    const p = g.positions, idx = g.indices;
    const c = this._cache;
    if (!c.bounds || c.version !== version || c.positionsRef !== p || c.indicesRef !== idx ||
        c.positionsLength !== p.length || c.indicesLength !== idx.length) {
      c.bounds = _computeBounds(g, 'LODLevel');
      c.version = version;
      c.positionsRef = p;
      c.indicesRef = idx;
      c.positionsLength = p.length;
      c.indicesLength = idx.length;
    }
    return c.bounds;
  }
}

// ---------- LODGroup ----------

const _scratchPos = new Vec3();

class LODGroup {
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('PrismRT: LODGroup expects an options object');
    const { name = '', position = new Vec3(), object = null, levels = [] } = options;
    if (typeof name !== 'string') throw new Error('PrismRT: LODGroup name must be a string');
    if (object !== null && (typeof object !== 'object' ||
        (typeof object.getWorldPosition !== 'function' && !object.position))) {
      throw new Error('PrismRT: LODGroup object must be Object3D-like (getWorldPosition or position)');
    }
    if (!Array.isArray(levels)) throw new Error('PrismRT: LODGroup levels must be an array');
    this.name = name;
    this.position = _toVec3(position, 'LODGroup position').clone();
    this.object = object;
    this.visible = true;
    this.levels = [];
    this._worldBounds = null;
    this._worldKey = '';
    for (const l of levels) this.addLevel(l);
  }

  addLevel(level) {
    const out = level instanceof LODLevel ? level : new LODLevel(level);
    this.levels.push(out);
    this.levels.sort((a, b) => a.distance - b.distance); // 穩定排序：距離升序、同距離維持加入順序
    this._worldBounds = null;
    return out;
  }

  clearLevels() { this.levels.length = 0; this._worldBounds = null; return this; }

  setPosition(p) { this.position.copy(_toVec3(p, 'LODGroup position')); this._worldBounds = null; return this; }

  getWorldPosition(target = new Vec3()) {
    if (this.object && typeof this.object.getWorldPosition === 'function') return this.object.getWorldPosition(target);
    if (this.object && this.object.position) return target.copy(_toVec3(this.object.position, 'LODGroup object.position'));
    return target.copy(this.position);
  }

  distanceTo(cameraPosition) {
    return this.getWorldPosition(_scratchPos).distanceTo(_toVec3(cameraPosition, 'LODGroup cameraPosition'));
  }

  /** 所有關卡本地 AABB 聯集（保守剔除用） */
  getBounds(target = new AABB()) {
    target.makeEmpty();
    for (const l of this.levels) target.expandByAABB(l.getBounds());
    return target;
  }

  /** 世界 AABB；以關卡 version 簽章 + 世界矩陣／位置失效快取 */
  getWorldBounds(target = new AABB()) {
    const obj = this.object;
    const matrix = obj && obj.matrixWorld && obj.matrixWorld.elements ? obj.matrixWorld : null;
    let key = `${this.position.x},${this.position.y},${this.position.z}|${this.levels.length}|`;
    for (const l of this.levels) key += `${l.version},`;
    if (matrix) {
      for (let i = 0; i < 16; i++) key += `${matrix.elements[i]},`;
    } else {
      const p = this.getWorldPosition(_scratchPos);
      key += `${p.x},${p.y},${p.z}`;
    }
    if (this._worldBounds && this._worldKey === key) return this._worldBounds;
    const local = this.getBounds(new AABB());
    const out = new AABB();
    if (matrix) {
      out.copy(local).transform(matrix);
    } else {
      const p = this.getWorldPosition(_scratchPos);
      out.min.copy(local.min).add(p);
      out.max.copy(local.max).add(p);
    }
    this._worldBounds = out;
    this._worldKey = key;
    return out;
  }

  /** 距離升序選級：取最後一個 distance <= d 的關卡；全大於 d 時取第一關（最精細） */
  select(cameraPosition) {
    if (this.levels.length === 0) throw new Error('PrismRT: LODGroup.select requires at least one level');
    const d = this.distanceTo(cameraPosition);
    let chosen = this.levels[0];
    for (let i = 0; i < this.levels.length; i++) {
      if (this.levels[i].distance <= d) chosen = this.levels[i];
      else break;
    }
    return chosen;
  }

  /**
   * 每幀呼叫：回傳 { level, index, distance, culled, visible }。
   * 傳入 M10 Frustum 時以世界 AABB 做視錐剔除。
   */
  update(cameraPosition, frustum = null) {
    const level = this.select(cameraPosition);
    const distance = this.distanceTo(cameraPosition);
    let culled = false;
    if (frustum !== null) {
      if (typeof frustum.intersectsAABB !== 'function') throw new Error('PrismRT: LODGroup.update frustum must be a Frustum');
      culled = !frustum.intersectsAABB(this.getWorldBounds());
    }
    return { level, index: this.levels.indexOf(level), distance, culled, visible: this.visible && !culled };
  }

  /** duck-typing 套用至 mesh-like 物件（不依賴 scene.js）：設定 geometry 與 visible */
  applyTo(mesh, cameraPosition, frustum = null) {
    if (!mesh || typeof mesh !== 'object') throw new Error('PrismRT: LODGroup.applyTo requires a mesh-like object');
    const r = this.update(cameraPosition, frustum);
    mesh.geometry = r.level.geometry;
    mesh.visible = r.visible;
    return r;
  }
}

// ---------- LOD 登錄表（與 registerGeometryGenerator 風格一致） ----------

const lodFactories = new Map();

function registerLOD(name, factory) {
  if (typeof name !== 'string' || name.trim().length === 0) throw new Error('PrismRT: registerLOD requires a non-empty string name');
  if (typeof factory !== 'function') throw new Error(`PrismRT: registerLOD("${name}") requires a function`);
  lodFactories.set(name, factory);
  return factory;
}

function getLOD(name) {
  const factory = lodFactories.get(name);
  if (!factory) throw new Error(`PrismRT: unknown LOD factory "${name}"`);
  return factory;
}

function createLOD(name, options = {}) {
  const factory = getLOD(name);
  const group = factory(options);
  if (!(group instanceof LODGroup)) throw new Error(`PrismRT: LOD factory "${name}" must return a LODGroup`);
  return group;
}

function listLODs() {
  return [...lodFactories.keys()];
}
__exports["LODLevel"] = LODLevel;
__exports["LODGroup"] = LODGroup;
__exports["registerLOD"] = registerLOD;
__exports["getLOD"] = getLOD;
__exports["createLOD"] = createLOD;
__exports["listLODs"] = listLODs;

});

// ---- index.js ----
__def("index.js", function(__exports, __req) {
// PrismRT 唯一公開入口：統一匯出核心、Builders、Loaders、Controls、渲染器與擴充登錄函式

const __r0 = __req("core/math.js"); for (const __k in __r0) { if (__k !== 'default') __exports[__k] = __r0[__k]; }
const __r1 = __req("core/gpu_buffer.js"); for (const __k in __r1) { if (__k !== 'default') __exports[__k] = __r1[__k]; }
const __r2 = __req("core/scene.js"); for (const __k in __r2) { if (__k !== 'default') __exports[__k] = __r2[__k]; }
const __r3 = __req("core/geometry.js"); for (const __k in __r3) { if (__k !== 'default') __exports[__k] = __r3[__k]; }
const __r4 = __req("core/material.js"); for (const __k in __r4) { if (__k !== 'default') __exports[__k] = __r4[__k]; }
const __r5 = __req("core/texture_atlas.js"); for (const __k in __r5) { if (__k !== 'default') __exports[__k] = __r5[__k]; }
const __r6 = __req("core/bvh.js"); for (const __k in __r6) { if (__k !== 'default') __exports[__k] = __r6[__k]; }
const __r7 = __req("core/procedural_noise.js"); for (const __k in __r7) { if (__k !== 'default') __exports[__k] = __r7[__k]; }
const __r8 = __req("core/controls.js"); for (const __k in __r8) { if (__k !== 'default') __exports[__k] = __r8[__k]; }
const __r9 = __req("core/animation.js"); for (const __k in __r9) { if (__k !== 'default') __exports[__k] = __r9[__k]; }
const __r10 = __req("core/skinning.js"); for (const __k in __r10) { if (__k !== 'default') __exports[__k] = __r10[__k]; }
const __r11 = __req("core/raycaster.js"); for (const __k in __r11) { if (__k !== 'default') __exports[__k] = __r11[__k]; }
const __r12 = __req("core/frustum.js"); for (const __k in __r12) { if (__k !== 'default') __exports[__k] = __r12[__k]; }
const __r13 = __req("core/collision.js"); for (const __k in __r13) { if (__k !== 'default') __exports[__k] = __r13[__k]; }
{ const __r28 = __req("core/lod.js"); __exports["LODLevel"] = __r28["LODLevel"]; __exports["LODGroup"] = __r28["LODGroup"]; __exports["registerLOD"] = __r28["registerLOD"]; __exports["getLOD"] = __r28["getLOD"]; __exports["createLOD"] = __r28["createLOD"]; __exports["listLODs"] = __r28["listLODs"]; }
const __r14 = __req("core/blue_noise.js"); for (const __k in __r14) { if (__k !== 'default') __exports[__k] = __r14[__k]; }
const __r15 = __req("core/water.js"); for (const __k in __r15) { if (__k !== 'default') __exports[__k] = __r15[__k]; }

const __r16 = __req("builders/arch_builder.js"); for (const __k in __r16) { if (__k !== 'default') __exports[__k] = __r16[__k]; }
const __r17 = __req("builders/hard_surface_builder.js"); for (const __k in __r17) { if (__k !== 'default') __exports[__k] = __r17[__k]; }
const __r18 = __req("builders/botany_builder.js"); for (const __k in __r18) { if (__k !== 'default') __exports[__k] = __r18[__k]; }
const __r19 = __req("builders/env_builder.js"); for (const __k in __r19) { if (__k !== 'default') __exports[__k] = __r19[__k]; }
const __r20 = __req("builders/east_asian_builder.js"); for (const __k in __r20) { if (__k !== 'default') __exports[__k] = __r20[__k]; }
const __r21 = __req("builders/city_builder.js"); for (const __k in __r21) { if (__k !== 'default') __exports[__k] = __r21[__k]; }
const __r22 = __req("builders/landscape_builder.js"); for (const __k in __r22) { if (__k !== 'default') __exports[__k] = __r22[__k]; }
const __r23 = __req("importers/obj_loader.js"); for (const __k in __r23) { if (__k !== 'default') __exports[__k] = __r23[__k]; }
const __r24 = __req("importers/glb_loader.js"); for (const __k in __r24) { if (__k !== 'default') __exports[__k] = __r24[__k]; }
const __r25 = __req("importers/hdr_loader.js"); for (const __k in __r25) { if (__k !== 'default') __exports[__k] = __r25[__k]; }
const __r26 = __req("importers/image_loader.js"); for (const __k in __r26) { if (__k !== 'default') __exports[__k] = __r26[__k]; }
const __r27 = __req("exporters/glb_exporter.js"); for (const __k in __r27) { if (__k !== 'default') __exports[__k] = __r27[__k]; }

const { PrismRT } = __req("renderer/renderer.js");
const { registerMaterialPreset, registerProceduralTexture } = __req("core/material.js");
const { registerGeometryGenerator } = __req("core/geometry.js");

PrismRT.registerMaterialPreset = registerMaterialPreset;
PrismRT.registerProceduralTexture = registerProceduralTexture;
PrismRT.registerGeometryGenerator = registerGeometryGenerator;
__exports["PrismRT"] = PrismRT;

});

const __cache = Object.create(null);
function __load(id) {
  const cached = __cache[id];
  if (cached) return cached;
  const factory = __factories[id];
  if (!factory) throw new Error("PrismRT bundle: missing module " + id);
  const exports = {};
  __cache[id] = exports;
  factory(exports, __load);
  return exports;
}
const __entry = __load("index.js");

export const AABB = __entry["AABB"];
export const AnimationClip = __entry["AnimationClip"];
export const AnimationMixer = __entry["AnimationMixer"];
export const BLIT_PARAMS_UBO_SIZE = __entry["BLIT_PARAMS_UBO_SIZE"];
export const BLIT_PARAM_OFFSETS = __entry["BLIT_PARAM_OFFSETS"];
export const BVH = __entry["BVH"];
export const BVH_NODE_OFFSETS = __entry["BVH_NODE_OFFSETS"];
export const BVH_NODE_STRIDE = __entry["BVH_NODE_STRIDE"];
export const Bone = __entry["Bone"];
export const BufferWriter = __entry["BufferWriter"];
export const CAMERA_OFFSETS = __entry["CAMERA_OFFSETS"];
export const CAMERA_UBO_SIZE = __entry["CAMERA_UBO_SIZE"];
export const Camera = __entry["Camera"];
export const CollisionWorld = __entry["CollisionWorld"];
export const DEG2RAD = __entry["DEG2RAD"];
export const DENOISE_PARAMS_UBO_SIZE = __entry["DENOISE_PARAMS_UBO_SIZE"];
export const DENOISE_PARAM_OFFSETS = __entry["DENOISE_PARAM_OFFSETS"];
export const EMISSIVE_TRI_OFFSETS = __entry["EMISSIVE_TRI_OFFSETS"];
export const EMISSIVE_TRI_STRIDE = __entry["EMISSIVE_TRI_STRIDE"];
export const EPSILON = __entry["EPSILON"];
export const FRAME_FLAG = __entry["FRAME_FLAG"];
export const FRAME_PARAMS_UBO_SIZE = __entry["FRAME_PARAMS_UBO_SIZE"];
export const FRAME_PARAM_OFFSETS = __entry["FRAME_PARAM_OFFSETS"];
export const Frustum = __entry["Frustum"];
export const GPUBufferRegistry = __entry["GPUBufferRegistry"];
export const GPU_BVH_MAX_DEPTH = __entry["GPU_BVH_MAX_DEPTH"];
export const Geometry = __entry["Geometry"];
export const Group = __entry["Group"];
export const INSTANCE_FLAG = __entry["INSTANCE_FLAG"];
export const INSTANCE_OFFSETS = __entry["INSTANCE_OFFSETS"];
export const INSTANCE_STRIDE = __entry["INSTANCE_STRIDE"];
export const InstancedMesh = __entry["InstancedMesh"];
export const LIGHT_OFFSETS = __entry["LIGHT_OFFSETS"];
export const LIGHT_STRIDE = __entry["LIGHT_STRIDE"];
export const LIGHT_TYPES = __entry["LIGHT_TYPES"];
export const LODGroup = __entry["LODGroup"];
export const LODLevel = __entry["LODLevel"];
export const Light = __entry["Light"];
export const MATERIAL_FLAG = __entry["MATERIAL_FLAG"];
export const MATERIAL_OFFSETS = __entry["MATERIAL_OFFSETS"];
export const MATERIAL_STRIDE = __entry["MATERIAL_STRIDE"];
export const MAX_EMISSIVE_TRIS = __entry["MAX_EMISSIVE_TRIS"];
export const MAX_LIGHTS = __entry["MAX_LIGHTS"];
export const MAX_SPOT_SHADOWS = __entry["MAX_SPOT_SHADOWS"];
export const Mat4 = __entry["Mat4"];
export const Material = __entry["Material"];
export const Mesh = __entry["Mesh"];
export const NOISE_VOLUME_SIZE = __entry["NOISE_VOLUME_SIZE"];
export const Object3D = __entry["Object3D"];
export const OrbitControls = __entry["OrbitControls"];
export const PI = __entry["PI"];
export const PRNG = __entry["PRNG"];
export const PROCEDURAL_IDS = __entry["PROCEDURAL_IDS"];
export const PrismRT = __entry["PrismRT"];
export const Quat = __entry["Quat"];
export const RAD2DEG = __entry["RAD2DEG"];
export const Ray = __entry["Ray"];
export const Raycaster = __entry["Raycaster"];
export const SHADOW_UBO_OFFSETS = __entry["SHADOW_UBO_OFFSETS"];
export const SHADOW_UBO_SIZE = __entry["SHADOW_UBO_SIZE"];
export const SPOT_LAYER_UBO_SIZE = __entry["SPOT_LAYER_UBO_SIZE"];
export const SPOT_SHADOW_COUNT = __entry["SPOT_SHADOW_COUNT"];
export const SPOT_SHADOW_UBO_SIZE = __entry["SPOT_SHADOW_UBO_SIZE"];
export const SSAO_PARAMS_UBO_SIZE = __entry["SSAO_PARAMS_UBO_SIZE"];
export const SSAO_PARAM_OFFSETS = __entry["SSAO_PARAM_OFFSETS"];
export const Scene = __entry["Scene"];
export const SkinnedMesh = __entry["SkinnedMesh"];
export const TEX_FLAG = __entry["TEX_FLAG"];
export const TLAS = __entry["TLAS"];
export const TWO_PI = __entry["TWO_PI"];
export const TextureAtlas = __entry["TextureAtlas"];
export const VERTEX_OFFSETS = __entry["VERTEX_OFFSETS"];
export const VERTEX_STRIDE = __entry["VERTEX_STRIDE"];
export const Vec2 = __entry["Vec2"];
export const Vec3 = __entry["Vec3"];
export const Vec4 = __entry["Vec4"];
export const aabbOverlap = __entry["aabbOverlap"];
export const alignTo = __entry["alignTo"];
export const applyMorphTargets = __entry["applyMorphTargets"];
export const assertAlignment = __entry["assertAlignment"];
export const attachToSocket = __entry["attachToSocket"];
export const capsuleAabbOverlap = __entry["capsuleAabbOverlap"];
export const capsuleOverlap = __entry["capsuleOverlap"];
export const capsuleSphereOverlap = __entry["capsuleSphereOverlap"];
export const clamp = __entry["clamp"];
export const colorFromHex = __entry["colorFromHex"];
export const computeCurvature = __entry["computeCurvature"];
export const computeNormals = __entry["computeNormals"];
export const computeTangents = __entry["computeTangents"];
export const createBeveledBox = __entry["createBeveledBox"];
export const createBeveledExtrude = __entry["createBeveledExtrude"];
export const createBuildingBlock = __entry["createBuildingBlock"];
export const createCollisionWorld = __entry["createCollisionWorld"];
export const createCylinder = __entry["createCylinder"];
export const createGPUBuffer = __entry["createGPUBuffer"];
export const createGeometry = __entry["createGeometry"];
export const createGlassware = __entry["createGlassware"];
export const createGrassPatch = __entry["createGrassPatch"];
export const createGround = __entry["createGround"];
export const createHoledWall = __entry["createHoledWall"];
export const createLOD = __entry["createLOD"];
export const createLathe = __entry["createLathe"];
export const createLatticeTower = __entry["createLatticeTower"];
export const createLeafCluster = __entry["createLeafCluster"];
export const createLeafGeometry = __entry["createLeafGeometry"];
export const createMetalPanel = __entry["createMetalPanel"];
export const createMountain = __entry["createMountain"];
export const createOceanWaveField = __entry["createOceanWaveField"];
export const createPagoda = __entry["createPagoda"];
export const createPaperLantern = __entry["createPaperLantern"];
export const createPavilion = __entry["createPavilion"];
export const createPlane = __entry["createPlane"];
export const createRedBridge = __entry["createRedBridge"];
export const createReflectingPool = __entry["createReflectingPool"];
export const createSakuraTree = __entry["createSakuraTree"];
export const createScrewArray = __entry["createScrewArray"];
export const createScrewGeometry = __entry["createScrewGeometry"];
export const createSphere = __entry["createSphere"];
export const createStaircase = __entry["createStaircase"];
export const createStoneLantern = __entry["createStoneLantern"];
export const createStonePath = __entry["createStonePath"];
export const createStreetLamp = __entry["createStreetLamp"];
export const createSweep = __entry["createSweep"];
export const createTempleHall = __entry["createTempleHall"];
export const createTerrain = __entry["createTerrain"];
export const createToriiGate = __entry["createToriiGate"];
export const createTree = __entry["createTree"];
export const createTube = __entry["createTube"];
export const createWallPanel = __entry["createWallPanel"];
export const createWindowFrame = __entry["createWindowFrame"];
export const degToRad = __entry["degToRad"];
export const evaluateHeightFieldNormal = __entry["evaluateHeightFieldNormal"];
export const exportGLB = __entry["exportGLB"];
export const filterByMinSpacing = __entry["filterByMinSpacing"];
export const floatToHalf = __entry["floatToHalf"];
export const generateBlueNoiseRGBA = __entry["generateBlueNoiseRGBA"];
export const generateBlueNoiseTile = __entry["generateBlueNoiseTile"];
export const generateNoiseVolume = __entry["generateNoiseVolume"];
export const getCustomProceduralEntries = __entry["getCustomProceduralEntries"];
export const getGeometryGenerator = __entry["getGeometryGenerator"];
export const getLOD = __entry["getLOD"];
export const getMaterialPreset = __entry["getMaterialPreset"];
export const getProceduralId = __entry["getProceduralId"];
export const getProceduralVersion = __entry["getProceduralVersion"];
export const hasMaterialPreset = __entry["hasMaterialPreset"];
export const hdrToRGBA16F = __entry["hdrToRGBA16F"];
export const lerp = __entry["lerp"];
export const lerpCameraPose = __entry["lerpCameraPose"];
export const linearToSrgb = __entry["linearToSrgb"];
export const listGeometryGenerators = __entry["listGeometryGenerators"];
export const listLODs = __entry["listLODs"];
export const listMaterialPresets = __entry["listMaterialPresets"];
export const listProceduralTextures = __entry["listProceduralTextures"];
export const loadGLB = __entry["loadGLB"];
export const loadHDR = __entry["loadHDR"];
export const loadImagePixels = __entry["loadImagePixels"];
export const loadOBJ = __entry["loadOBJ"];
export const loadTextureInto = __entry["loadTextureInto"];
export const mergeGeometries = __entry["mergeGeometries"];
export const nextPowerOfTwo = __entry["nextPowerOfTwo"];
export const overlap = __entry["overlap"];
export const packMaterialBuffer = __entry["packMaterialBuffer"];
export const parseGLB = __entry["parseGLB"];
export const parseHDR = __entry["parseHDR"];
export const parseMTL = __entry["parseMTL"];
export const parseOBJ = __entry["parseOBJ"];
export const radToDeg = __entry["radToDeg"];
export const readKtx2 = __entry["readKtx2"];
export const registerGeometryGenerator = __entry["registerGeometryGenerator"];
export const registerLOD = __entry["registerLOD"];
export const registerMaterialPreset = __entry["registerMaterialPreset"];
export const registerProceduralTexture = __entry["registerProceduralTexture"];
export const resolveAssetURL = __entry["resolveAssetURL"];
export const resolveCapsule = __entry["resolveCapsule"];
export const resolveSphere = __entry["resolveSphere"];
export const scatterOnHeightField = __entry["scatterOnHeightField"];
export const smoothstep = __entry["smoothstep"];
export const snapToHeight = __entry["snapToHeight"];
export const sphereAabbOverlap = __entry["sphereAabbOverlap"];
export const sphereOverlap = __entry["sphereOverlap"];
export const srgbToLinear = __entry["srgbToLinear"];
export const subdivideCatmullClark = __entry["subdivideCatmullClark"];
export const sweepSphere = __entry["sweepSphere"];
export const transformGeometry = __entry["transformGeometry"];
export const writeGPUBuffer = __entry["writeGPUBuffer"];
export const writeMaterialToViews = __entry["writeMaterialToViews"];
