// Axima-RT pathtrace.wgsl — Compute 路徑追蹤：NEE + MIS、Uber BSDF（介電/吸收/色散/薄透射/SSS）、G-Buffer、Ping-Pong 累積
// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + bvh.wgsl + 本檔

@group(0) @binding(0) var<uniform> camera: CameraUBO;
@group(0) @binding(1) var<uniform> params: FrameParams;
@group(0) @binding(2) var<storage, read> vertices: array<Vertex>;
@group(0) @binding(3) var<storage, read> triIndices: array<u32>;
@group(0) @binding(4) var<storage, read> blasNodes: array<BVHNode>;
@group(0) @binding(5) var<storage, read> tlasNodes: array<BVHNode>;
@group(0) @binding(6) var<storage, read> instances: array<Instance>;
@group(0) @binding(7) var<storage, read> materials: array<Material>;
@group(0) @binding(8) var<storage, read> lights: array<Light>;
@group(0) @binding(9) var<storage, read> emissiveTris: array<EmissiveTri>;
@group(0) @binding(10) var accumPrev: texture_2d<f32>;
@group(0) @binding(11) var atlasAlbedo: texture_2d<f32>;
@group(0) @binding(12) var atlasNormal: texture_2d<f32>;
@group(0) @binding(13) var atlasOrm: texture_2d<f32>;
@group(0) @binding(14) var noiseTex: texture_3d<f32>;
@group(0) @binding(15) var noiseSampler: sampler;
@group(0) @binding(16) var accumOut: texture_storage_2d<rgba32float, write>;
@group(0) @binding(17) var gbufNormalDepth: texture_storage_2d<rgba32float, write>;
@group(0) @binding(18) var gbufAlbedo: texture_storage_2d<rgba32float, write>;
// M16：HDRI 環境圖（equirect，rgba16float；skyRadiance 於 hdriEnabled 時取樣）
@group(0) @binding(19) var envHdrTex: texture_2d<f32>;
@group(0) @binding(20) var envHdrSampler: sampler;
// M18：temporal reprojection 歷史（上一幀 view-projection + 資訊；binding 21）
struct HistoryUBO {
  prevViewProj: mat4x4f,
  info: vec4f, // x = hasPrev, y = camMoved, z/w reserved
};
@group(0) @binding(21) var<uniform> history: HistoryUBO;

// ---------------- 相機射線（薄透鏡景深） ----------------

fn cameraRay(pixel: vec2f, jitter: vec2f, u1: f32, u2: f32) -> LensSample {
  let sx = (pixel.x + jitter.x) * camera.resolution.z; // /W
  let sy = (pixel.y + jitter.y) * camera.resolution.w; // /H
  let ndcX = sx * 2.0 - 1.0;
  let ndcY = 1.0 - sy * 2.0;
  let tanY = camera.tanHalfFovY;
  let dir = normalize(
    camera.camRight.xyz * (ndcX * camera.aspect * tanY) +
    camera.camUp.xyz * (ndcY * tanY) +
    camera.camForward.xyz
  );
  let aperture = camera.lens.x;
  if (aperture <= 0.0) {
    return LensSample(camera.camPos.xyz, dir);
  }
  let focusDist = max(camera.lens.y, 1e-4);
  let cosF = max(dot(dir, camera.camForward.xyz), 1e-4);
  let focalPoint = camera.camPos.xyz + dir * (focusDist / cosF);
  let disk = sampleDisk(u1, u2) * aperture;
  let origin = camera.camPos.xyz + camera.camRight.xyz * disk.x + camera.camUp.xyz * disk.y;
  return LensSample(origin, normalize(focalPoint - origin));
}

// M18：以雙線性（4 次 textureLoad，因 rgba32float 不可 filter）讀取上一幀累積（rgb = 顏色、a = 線性深度）
fn historyFetch(uv: vec2f) -> vec4f {
  let dims = vec2i(textureDimensions(accumPrev));
  let maxI = dims - vec2i(1);
  let p = clamp(uv, vec2f(0.0), vec2f(1.0)) * vec2f(dims) - vec2f(0.5);
  let fl = floor(p);
  let f = p - fl;
  let i0 = vec2i(fl);
  let i1 = i0 + vec2i(1);
  let c00 = textureLoad(accumPrev, clamp(i0, vec2i(0), maxI), 0);
  let c10 = textureLoad(accumPrev, clamp(vec2i(i1.x, i0.y), vec2i(0), maxI), 0);
  let c01 = textureLoad(accumPrev, clamp(vec2i(i0.x, i1.y), vec2i(0), maxI), 0);
  let c11 = textureLoad(accumPrev, clamp(i1, vec2i(0), maxI), 0);
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}


fn emissionClamp(c: vec3f, maxL: f32) -> vec3f {
  if (maxL <= 0.0) {
    return c;
  }
  let l = luminance(c);
  if (l > maxL) {
    return c * (maxL / l);
  }
  return c;
}

// 功率加權選燈：P(i) = p_i / totalPower，p_i = luminance(color.rgb)（已含 intensity）；無有效功率回傳 0
fn sampleAnalyticLights(s: Surface, worldPos: vec3f, uLight: f32, u1: f32, u2: f32) -> vec3f {
  let nL = min(params.info.z, 64u);
  if (nL == 0u) {
    return vec3f(0.0);
  }
  var totalPower: f32 = 0.0;
  for (var i0: u32 = 0u; i0 < nL; i0 = i0 + 1u) {
    let lc0 = lights[i0];
    if (lc0.params.w > 0.5) {
      let pw0 = max(luminance(max(lc0.color.rgb, vec3f(0.0))), 0.0);
      totalPower = totalPower + pw0;
    }
  }
  if (totalPower <= 1e-8) {
    return vec3f(0.0);
  }
  let pickTarget = clamp(uLight, 0.0, 0.999999) * totalPower;
  var chosenIdx: u32 = 0xFFFFFFFFu;
  var chosenPower: f32 = 0.0;
  var acc: f32 = 0.0;
  for (var i1: u32 = 0u; i1 < nL; i1 = i1 + 1u) {
    let lc1 = lights[i1];
    if (lc1.params.w <= 0.5) {
      continue;
    }
    let pw1 = max(luminance(max(lc1.color.rgb, vec3f(0.0))), 0.0);
    if (pw1 <= 0.0) {
      continue;
    }
    acc = acc + pw1;
    if (pickTarget < acc) {
      chosenIdx = i1;
      chosenPower = pw1;
      break;
    }
  }
  if (chosenIdx == 0xFFFFFFFFu) {
    return vec3f(0.0);
  }
  let light = lights[chosenIdx];
  var wi = vec3f(0.0, 1.0, 0.0);
  var E = vec3f(0.0);
  var maxDist: f32 = 1e9;
  if (light.lightType == 0u) {
    let toSun = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));
    let angDeg = max(params.skySun.w, 0.0);
    if (angDeg > 0.0) {
      let cosMax = cos(angDeg * 0.0174532925199433);
      let local = sampleUniformCone(u1, u2, cosMax);
      wi = safeNormalize(buildONB(toSun) * local, toSun);
    } else {
      wi = toSun;
    }
    E = light.color.rgb;
  } else {
    let toL = light.position - worldPos;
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
    }
    E = light.color.rgb * atten;
    maxDist = d;
  }
  if (maxComponent3(E) <= 0.0) {
    return vec3f(0.0);
  }
  let cosL = abs(dot(effectiveShadingN(s, wi), wi));
  if (cosL <= 1e-5) {
    return vec3f(0.0);
  }
  let f = evalOpaqueBsdf(s, wi);
  if (maxComponent3(f) <= 0.0) {
    return vec3f(0.0);
  }
  let eps = rayEps(worldPos, 0.0);
  let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);
  let sh = traceShadow(worldPos + offN * eps, wi, max(maxDist - eps, 0.0));
  if (maxComponent3(sh) <= 0.0) {
    return vec3f(0.0);
  }
  return f * (cosL * 1.0) * E * sh * (totalPower / max(chosenPower, 1e-8));
}

// 介質霧散射事件的解析燈光 NEE：與表面版本相同的功率加權選燈與衰減契約。
// 方向光視為無限遠固定方向；回傳 phaseHG(cosθ) × E × 穿透率 × (totalPower / chosenPower)。
fn neeFogLights(rd: vec3f, p: vec3f, uLight: f32, u1: f32, u2: f32, g: f32) -> vec3f {
  let nL = min(params.info.z, 64u);
  if (nL == 0u) {
    return vec3f(0.0);
  }
  var totalPower: f32 = 0.0;
  for (var j0: u32 = 0u; j0 < nL; j0 = j0 + 1u) {
    let lc0 = lights[j0];
    if (lc0.params.w > 0.5) {
      let pw0 = max(luminance(max(lc0.color.rgb, vec3f(0.0))), 0.0);
      totalPower = totalPower + pw0;
    }
  }
  if (totalPower <= 1e-8) {
    return vec3f(0.0);
  }
  let pickTarget = clamp(uLight, 0.0, 0.999999) * totalPower;
  var chosenIdx: u32 = 0xFFFFFFFFu;
  var chosenPower: f32 = 0.0;
  var acc: f32 = 0.0;
  for (var j1: u32 = 0u; j1 < nL; j1 = j1 + 1u) {
    let lc1 = lights[j1];
    if (lc1.params.w <= 0.5) {
      continue;
    }
    let pw1 = max(luminance(max(lc1.color.rgb, vec3f(0.0))), 0.0);
    if (pw1 <= 0.0) {
      continue;
    }
    acc = acc + pw1;
    if (pickTarget < acc) {
      chosenIdx = j1;
      chosenPower = pw1;
      break;
    }
  }
  if (chosenIdx == 0xFFFFFFFFu) {
    return vec3f(0.0);
  }
  let light = lights[chosenIdx];
  var wi = vec3f(0.0, 1.0, 0.0);
  var E = vec3f(0.0);
  var maxDist: f32 = 1e9;
  if (light.lightType == 0u) {
    wi = safeNormalize(-light.direction, vec3f(0.0, 1.0, 0.0));
    E = light.color.rgb;
  } else {
    let toL = light.position - p;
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
    }
    E = light.color.rgb * atten;
    maxDist = d;
  }
  if (maxComponent3(E) <= 0.0) {
    return vec3f(0.0);
  }
  let ph = phaseHG(dot(rd, wi), g);
  if (!(ph >= 0.0) || ph > 1e6) {
    return vec3f(0.0);
  }
  let sh = traceShadow(p + wi * 2e-4, wi, max(maxDist - 2e-4, 0.0));
  if (maxComponent3(sh) <= 0.0) {
    return vec3f(0.0);
  }
  return vec3f(ph) * E * sh * (totalPower / max(chosenPower, 1e-8));
}

fn sampleEmissiveNEE(s: Surface, worldPos: vec3f, rng: ptr<function, Rng>) -> vec3f {
  let count = params.info.w;
  if (count == 0u) {
    return vec3f(0.0);
  }
  let selProb = params.emissive.y;
  let totalArea = max(params.emissive.x, 1e-6);
  let idx = sampleEmissiveIndex(rngFloat(rng), count);
  if (idx < 0) {
    return vec3f(0.0);
  }
  let tri = emissiveTris[u32(idx)];
  let p0 = tri.p0.xyz;
  let p1 = tri.p1.xyz;
  let p2 = tri.p2.xyz;
  let r1 = sqrt(rngFloat(rng));
  let r2 = rngFloat(rng);
  let b0 = 1.0 - r1;
  let b1 = r1 * (1.0 - r2);
  let b2 = r1 * r2;
  let lp = p0 * b0 + p1 * b1 + p2 * b2;
  let toL = lp - worldPos;
  let d2 = max(dot(toL, toL), 1e-10);
  let d = sqrt(d2);
  let wi = toL / d;
  let triN = safeNormalize(cross(p1 - p0, p2 - p0), vec3f(0.0, 1.0, 0.0));
  let faceN = select(-triN, triN, dot(triN, -wi) >= 0.0);
  let cosLight = dot(faceN, -wi);
  if (cosLight <= 1e-4) {
    return vec3f(0.0);
  }
  let cosL = abs(dot(effectiveShadingN(s, wi), wi));
  if (cosL <= 1e-5) {
    return vec3f(0.0);
  }
  let f = evalOpaqueBsdf(s, wi);
  if (maxComponent3(f) <= 0.0) {
    return vec3f(0.0);
  }
  let eps = rayEps(worldPos, 0.0);
  let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);
  let sh = traceShadow(worldPos + offN * eps, wi, max(d - eps * 2.0, 0.0));
  if (maxComponent3(sh) <= 0.0) {
    return vec3f(0.0);
  }
  let pdfLightSolid = selProb * d2 / (totalArea * max(cosLight, 1e-4));
  let pdfBsdf = opaqueBsdfPdf(s, wi);
  let wMis = powerHeuristic(pdfLightSolid, pdfBsdf);
  return f * tri.emission.rgb * ((cosL / max(pdfLightSolid, 1e-9)) * sh * wMis);
}

// 對「被列入 emissiveTris 的實例」在 BSDF 命中時計算 MIS 權重
fn emissiveHitMisWeightFull(inst: Instance, hit: HitInfo, rayDir: vec3f, prevPdf: f32) -> f32 {
  if ((inst.instMeta.z & 4u) == 0u || (params.flags.x & 4u) == 0u || params.info.w == 0u) {
    return 1.0;
  }
  let v0 = triVertex(hit.triId, 0u);
  let v1 = triVertex(hit.triId, 1u);
  let v2 = triVertex(hit.triId, 2u);
  let nLocal = cross(v1 - v0, v2 - v0);
  let detL = dot(inst.l2w0.xyz, cross(inst.l2w1.xyz, inst.l2w2.xyz));
  // (W⁻¹)ᵀ · nLocal = nLocal.x·w2l0 + nLocal.y·w2l1 + nLocal.z·w2l2（w2l0..2 為反矩陣的列）
  var nW = nLocal.x * inst.w2l0.xyz + nLocal.y * inst.w2l1.xyz + nLocal.z * inst.w2l2.xyz;
  nW = safeNormalize(nW, vec3f(0.0, 1.0, 0.0)) * select(-1.0, 1.0, detL >= 0.0);
  let cosLight = abs(dot(nW, rayDir));
  if (cosLight <= 1e-5) {
    return 1.0;
  }
  let totalArea = max(params.emissive.x, 1e-6);
  let pdfLightSolid = params.emissive.y * hit.t * hit.t / (totalArea * cosLight);
  // BSDF 取樣命中：權重 = p_B² / (p_B² + p_L²)
  return powerHeuristic(prevPdf, pdfLightSolid);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(params.viewport.x);
  let H = u32(params.viewport.y);
  if (gid.x >= W || gid.y >= H) {
    return;
  }
  let pix = vec2i(gid.xy);
  let px = vec2f(f32(gid.x), f32(gid.y));
  let sampleIdx = params.info.x;
  let maxBounces = params.info.y;

  let pidx = gid.x + gid.y * W;
  var rng = rngInit(pcgHash(pidx * 1973u + 1u) ^ pcgHash(sampleIdx * 9277u + params.flags.y * 26699u + 7u));
  let rotA = rngFloat(&rng);
  let rotB = rngFloat(&rng);

  // 亞像素抖動：R2 低差異序列 + 每像素隨機旋轉
  let g2: f32 = 1.324717957244746;
  let jx = fract(0.5 + f32(sampleIdx) * (1.0 / g2) + rotA);
  let jy = fract(0.5 + f32(sampleIdx) * (1.0 / (g2 * g2)) + rotB);
  let cam = cameraRay(px, vec2f(jx, jy), rngFloat(&rng), rngFloat(&rng));
  var ro = cam.origin;
  var rd = cam.dir;
  let primaryDir = rd;

  var L = vec3f(0.0);
  var throughput = vec3f(1.0);
  var inMedium = false;
  var mediumSigma = vec3f(0.0);
  var lastSpecular = true;
  var prevPdf: f32 = 0.0;
  var depthWritten = false;
  var skipInst: u32 = 0xFFFFFFFFu;
  var isFirstInteraction = true;
  // M18：primary 命中線性深度（寫入 accum alpha 供下一幀重投影；天空 = 1e6）
  var historyDepth: f32 = 1e6;

  let nLights = params.info.z;
  let nEmissive = params.info.w;
  let selProb = params.emissive.y;

  for (var bounce: i32 = 0; bounce < i32(maxBounces); bounce = bounce + 1) {
    let tMin: f32 = select(1e-6, 0.0, bounce == 0);
    let hit = traceClosest(ro, rd, tMin, 1e9, skipInst);
    skipInst = 0xFFFFFFFFu;

    // ---- 介質霧（flag bit4）：slab 內 analog 自由飛行（散射 albedo ω、吸收 1−ω） ----
    let fogOn = (params.flags.x & 16u) != 0u && params.misc.x > 0.0;
    if (fogOn) {
      let tSegMax: f32 = select(1e5, hit.t, hit.hit);
      let span = mediumSlabSpan(ro, rd, tSegMax);
      let segLen = max(span.y - span.x, 0.0);
      if (segLen > 0.0) {
        let sigmaT = params.misc.x;
        let fogAlb = clamp(params.fogAlbedo.rgb, vec3f(0.0), vec3f(1.0));
        if (bounce + 1 < i32(maxBounces)) {
          if (maxComponent3(fogAlb) <= 0.0) {
            // ω = 0：純吸收，解析 Beer-Lambert 穿透率（與 analog 自由飛行同期望值、零變異數）
            throughput = throughput * vec3f(exp(-sigmaT * segLen));
          } else {
            let uS = max(rngFloat(&rng), 1e-6);
            var sFlight: f32 = 1e9;
            if (fogNoiseAmount() <= 0.0) {
              sFlight = -log(1.0 - uS) / sigmaT;
            } else {
              // M17：異質霧 — 以 16 步中點積分反演光深度（targetTau = −ln(1−uS)）求散射位置
              let targetTau = -log(1.0 - uS);
              let dsM = segLen / 16.0;
              var accTau = 0.0;
              for (var k = 0; k < 16; k = k + 1) {
                let tMid = span.x + (f32(k) + 0.5) * dsM;
                let dTau = sigmaT * fogLocalDensity(ro + rd * tMid) * dsM;
                if (accTau + dTau >= targetTau) {
                  let frac = select(0.0, (targetTau - accTau) / max(dTau, 1e-12), dTau > 0.0);
                  sFlight = f32(k) * dsM + clamp(frac, 0.0, 1.0) * dsM;
                  break;
                }
                accTau = accTau + dTau;
              }
            }
            if (sFlight < segLen) {
              let tScatter = span.x + sFlight;
              let pScatter = ro + rd * tScatter;
              throughput = throughput * fogAlb;
              if (maxComponent3(throughput) < 1e-5) {
                break;
              }
              let gFog = clamp(params.misc.w, -0.95, 0.95);
              let localD = sampleHG(gFog, rngFloat(&rng), rngFloat(&rng));
              let onbFog = buildONB(rd);
              let newDir = safeNormalize(onbFog * localD, rd);
              if (nLights > 0u) {
                let cFog = neeFogLights(rd, pScatter, rngFloat(&rng), rngFloat(&rng), rngFloat(&rng), gFog);
                L = L + throughput * emissionClamp(cFog, params.clamp.x);
              }
              prevPdf = phaseHG(dot(rd, newDir), gFog);
              lastSpecular = false;
              ro = pScatter + newDir * max(1e-4, tScatter * 1e-4);
              rd = newDir;
              continue;
            }
            // 未散射（事件機率 exp(−σ_t·segLen)）：analog 自由飛行已隱含穿透率，不再重複乘上 exp(−σ_t·segLen)
          }
        } else {
          // 最後一次 bounce：不再取散射事件，僅套用 Beer-Lambert 穿透率
          throughput = throughput * vec3f(exp(-sigmaT * segLen));
        }
      }
    }

    if (!hit.hit) {
      let skyCol = skyRadiance(rd);
      if (isFirstInteraction && !depthWritten) {
        textureStore(gbufNormalDepth, pix, vec4f(0.0, 0.0, 1.0, 1e6));
        textureStore(gbufAlbedo, pix, vec4f(sanitizeColor(skyCol), 1.0));
        depthWritten = true;
      }
      // 太陽盤面：相機直視（primary 初始 lastSpecular=true）或鏡面彈跳後才加；
      // 漫反射逃逸與介質霧散射後（lastSpecular=false）僅加 skyRadiance，太陽由各自 NEE 負責避免重複。
      // M16：HDRI 模式天空已含太陽/環境輻射（skyCol 來自 HDRI），不再另加解析太陽盤面。
      var skyContribution = skyCol;
      if (lastSpecular && !hdriEnabled()) {
        skyContribution = skyContribution + sunDiscRadiance(rd);
      }
      L = L + throughput * skyContribution;
      break;
    }

    let tHit = hit.t;
    if (inMedium) {
      throughput = throughput * beerLambertTransmittance(mediumSigma, tHit);
    }

    let worldPos = ro + rd * tHit;
    let inst = instances[hit.instanceId];
    let instFlags = inst.instMeta.z;

    let vs = sampleHitVertex(hit.triId, hit.u, hit.v);
    let nL = vs.normal;
    // 法線轉換：(M⁻¹)ᵀ n；w2l0..2 存的是反矩陣的「列」，故取列的線性組合（等價於列向量乘 Wᵀ）
    var nW = nL.x * inst.w2l0.xyz + nL.y * inst.w2l1.xyz + nL.z * inst.w2l2.xyz;
    nW = safeNormalize(nW, vec3f(0.0, 1.0, 0.0));
    var tW = vec3f(
      dot(inst.l2w0.xyz, vs.tangent.xyz),
      dot(inst.l2w1.xyz, vs.tangent.xyz),
      dot(inst.l2w2.xyz, vs.tangent.xyz)
    );
    tW = safeNormalize(tW, vec3f(1.0, 0.0, 0.0));
    let detL = dot(inst.l2w0.xyz, cross(inst.l2w1.xyz, inst.l2w2.xyz));
    let handed = select(-1.0, 1.0, detL >= 0.0) * vs.tangent.w;
    let tangentW = vec4f(tW, handed);

    // 幾何法線面向射線側
    var gN = nW;
    if (dot(gN, rd) > 0.0) {
      gN = -gN;
    }
    let V = -rd;

    let inp = SurfaceInput(
      inst.instMeta.x,
      inst.instMeta.w,
      worldPos,
      gN,
      tangentW,
      vs.uv,
      vs.curvature,
      V,
      (instFlags & 2u) != 0u,
      isFirstInteraction
    );
    let s = buildSurface(inp);

    // 隨機覆蓋（opacity < 1）：以機率 opacity 著色，否則射線直穿並維持 primary 狀態
    let isPrimary = isFirstInteraction;
    if (s.opacity < 0.999 && bounce + 1 < i32(maxBounces)) {
      if (rngFloat(&rng) >= s.opacity) {
        ro = worldPos + rd * max(rayEps(worldPos, tHit) * 2.0, 1e-4);
        lastSpecular = true;
        prevPdf = 0.0;
        continue;
      }
    }
    isFirstInteraction = false;

    let nView = s.guideN;
    if (isPrimary && !depthWritten) {
      let d = tHit * max(dot(primaryDir, camera.camForward.xyz), 1e-4);
      let gAlbedo = sanitizeColor(s.albedo * s.ao);
      textureStore(gbufNormalDepth, pix, vec4f(sanitizeColor(nView), d));
      textureStore(gbufAlbedo, pix, vec4f(gAlbedo, clamp(s.roughness, 0.0, 1.0)));
      historyDepth = d;
      depthWritten = true;
    }

    // ---- 發光（含 MIS） ----
    let emission = s.emissive;
    if (maxComponent3(emission) > 0.0) {
      if (isPrimary) {
        L = L + throughput * emission;
      } else if (lastSpecular) {
        L = L + throughput * emission;
      } else {
        let wMis = emissiveHitMisWeightFull(inst, hit, rd, prevPdf);
        L = L + throughput * emission * wMis;
      }
    }

    // ---- NEE ----
    if (nLights > 0u || nEmissive > 0u) {
      var nee = vec3f(0.0);
      var chooseEmissive = false;
      if (nEmissive > 0u && nLights > 0u) {
        chooseEmissive = rngFloat(&rng) < selProb;
      } else if (nEmissive > 0u) {
        chooseEmissive = true;
      }
      if (chooseEmissive) {
        nee = sampleEmissiveNEE(s, worldPos, &rng);
      } else {
        let c = sampleAnalyticLights(s, worldPos, rngFloat(&rng), rngFloat(&rng), rngFloat(&rng));
        nee = c / max(1.0 - selProb, 1e-4);
      }
      if (!isPrimary) {
        nee = emissionClamp(nee, params.clamp.x);
      }
      L = L + throughput * nee;
    }

    if (bounce == i32(maxBounces) - 1) {
      break;
    }

    // ---- 取樣下一事件 ----
    var wi = vec3f(0.0, 1.0, 0.0);
    var weight = vec3f(0.0);
    var pdfVal: f32 = 0.0;
    var isSpecular = false;
    var ok = true;

    let opaqueW = 1.0 - s.transmission;
    var doGlass = false;
    if (s.transmission > 0.0) {
      let r = rngFloat(&rng);
      doGlass = r < s.transmission;
    }

    if (doGlass) {
      var iorEff = s.ior;
      var dispWeight = vec3f(1.0);
      if (s.dispersion > 0.0) {
        let ch = rngNextU32(&rng) % 3u;
        var offs: f32 = 0.0;
        if (ch == 0u) { offs = -0.02 * s.dispersion; dispWeight = vec3f(3.0, 0.0, 0.0); }
        else if (ch == 1u) { offs = 0.0; dispWeight = vec3f(0.0, 3.0, 0.0); }
        else { offs = 0.02 * s.dispersion; dispWeight = vec3f(0.0, 0.0, 3.0); }
        iorEff = max(1.01, s.ior + offs);
      }
      let entering = !inMedium;
      let gs = sampleDielectric(s, entering, iorEff, &rng);
      wi = gs.dir;
      weight = gs.weight * dispWeight / max(s.transmission, 1e-4);
      if (s.thickness > 0.0) {
        // 薄片玻璃視為單一介面：吸收只套用於穿透（反射不穿越介質），並跳過同一實例的背面
        if (gs.transmitted) {
          let sigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);
          let cosT = max(abs(dot(wi, s.N)), 0.05);
          weight = weight * beerLambertTransmittance(sigma, s.thickness / cosT);
          skipInst = hit.instanceId;
        }
      } else if (gs.transmitted) {
        if (entering) {
          inMedium = true;
          mediumSigma = absorptionSigma(s.attenuationColor, s.attenuationDistance);
        } else {
          inMedium = false;
          mediumSigma = vec3f(0.0);
        }
      }
      isSpecular = true;
    } else {
      let bs = sampleOpaqueBsdf(s, &rng);
      wi = bs.wi;
      weight = bs.weight;
      pdfVal = bs.pdf;
      if (s.transmission > 0.0) {
        weight = weight / max(opaqueW, 1e-4);
      }
      ok = bs.ok;
    }

    if (!ok) {
      break;
    }
    let wl = maxComponent3(weight);
    if (!(wl >= 0.0) || wl > 1e12) {
      break;
    }
    throughput = throughput * weight;
    if (maxComponent3(throughput) < 1e-5) {
      break;
    }

    prevPdf = pdfVal;
    lastSpecular = isSpecular;

    // Russian roulette
    if (bounce + 1 >= i32(params.flags.z) && params.clamp.z > 0.0) {
      let p = clamp(maxComponent3(throughput) * params.clamp.z, 0.05, 0.95);
      if (rngFloat(&rng) > p) {
        break;
      }
      throughput = throughput / p;
    }

    let offEps = rayEps(worldPos, tHit);
    let offN = select(-s.geomN, s.geomN, dot(s.geomN, wi) >= 0.0);
    ro = worldPos + offN * offEps;
    rd = safeNormalize(wi, vec3f(0.0, 1.0, 0.0));
  }

  var finalColor = L;
  if (params.clamp.y > 0.0) {
    finalColor = emissionClamp(finalColor, params.clamp.y);
  }
  finalColor = sanitizeColor(finalColor);

  var acc = finalColor;
  if (sampleIdx > 0u) {
    var usedHistory = false;
    if ((params.flags.x & 256u) != 0u && history.info.x > 0.5) {
      if (history.info.z > 0.5) {
        // M18：相機靜止——保持原同像素累積（與舊行為逐位元一致）
        let prev = textureLoad(accumPrev, pix, 0).rgb;
        acc = mix(prev, finalColor, 1.0 / (f32(sampleIdx) + 1.0));
        usedHistory = true;
      } else {
        // M18：相機移動——以歷史線性深度重建世界點，投影回上一幀 UV 取樣（heuristic adaptive blend）
        let isSky = historyDepth > 1e5;
        let rayDir = safeNormalize(primaryDir, camera.camForward.xyz);
        let cosF = max(dot(rayDir, camera.camForward.xyz), 1e-4);
        let dist = select(historyDepth / cosF, 10000.0, isSky);
        let wpos = camera.camPos.xyz + rayDir * dist;
        let pc = history.prevViewProj * vec4f(wpos, 1.0);
        if (pc.w > 1e-5) {
          let ndc = pc.xy / pc.w;
          let uv = vec2f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
          if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            let prev4 = historyFetch(uv);
            let prevDepth = prev4.a;
            let prevIsSky = prevDepth > 1e5;
            let depthOk = (isSky && prevIsSky) ||
              (!isSky && !prevIsSky && abs(prevDepth - historyDepth) <= 0.5 * max(prevDepth, 0.05));
            if (depthOk) {
              acc = mix(prev4.rgb, finalColor, 0.12);
              usedHistory = true;
            }
          }
        }
      }
    } else {
      let prev = textureLoad(accumPrev, pix, 0).rgb;
      acc = mix(prev, finalColor, 1.0 / (f32(sampleIdx) + 1.0));
      usedHistory = true;
    }
    if (!usedHistory) {
      acc = finalColor;
    }
  }
  textureStore(accumOut, pix, vec4f(sanitizeColor(acc), clamp(historyDepth, 0.0, 1e6)));
}
