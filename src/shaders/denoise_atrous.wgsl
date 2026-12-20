// PrismRT denoise_atrous.wgsl — 多 Pass Edge-Stopping À-Trous 小波降噪（Albedo 解調 + 世界法線 / 線性深度 / Albedo 邊緣導引）
// 組裝順序：common.wgsl + 本檔

@group(0) @binding(0) var<uniform> dp: DenoiseParams;
@group(0) @binding(1) var colorIn: texture_2d<f32>;
@group(0) @binding(2) var gbufNormalDepth: texture_2d<f32>;
@group(0) @binding(3) var gbufAlbedo: texture_2d<f32>;
@group(0) @binding(4) var colorOut: texture_storage_2d<rgba32float, write>;
@group(0) @binding(5) var rawAccum: texture_2d<f32>;

fn b3Weight(i: i32) -> f32 {
  let a = abs(i);
  if (a == 0) { return 6.0 / 16.0; }
  if (a == 1) { return 4.0 / 16.0; }
  if (a == 2) { return 1.0 / 16.0; }
  return 0.0;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = i32(dp.res.x);
  let H = i32(dp.res.y);
  let pix = vec2i(gid.xy);
  if (pix.x >= W || pix.y >= H) {
    return;
  }

  let color = textureLoad(colorIn, pix, 0).rgb;
  let g0 = textureLoad(gbufNormalDepth, pix, 0);
  let a0 = textureLoad(gbufAlbedo, pix, 0).rgb;
  let n0 = safeNormalize(g0.xyz, vec3f(0.0, 0.0, 1.0));
  let d0 = g0.w;

  let lum0 = luminance(a0);
  let modScale = max(a0, vec3f(0.03));
  var centerDemod = color / modScale;
  let centerDemodMax = maxComponent3(centerDemod);
  centerDemod = clamp(centerDemod, vec3f(0.0), vec3f(1e4));

  let sigmaN = max(dp.sigmas.x, 1.0);
  let sigmaD = max(dp.sigmas.y, 1e-4);
  let sigmaA = max(dp.sigmas.z, 1e-4);
  let step = max(i32(dp.info.z), 1);

  var sumDemod = vec3f(0.0);
  var sumW: f32 = 0.0;

  for (var dy: i32 = -2; dy <= 2; dy = dy + 1) {
    for (var dx: i32 = -2; dx <= 2; dx = dx + 1) {
      let q = clamp(pix + vec2i(dx * step, dy * step), vec2i(0, 0), vec2i(W - 1, H - 1));
      let k = b3Weight(dx) * b3Weight(dy);

      let gq = textureLoad(gbufNormalDepth, q, 0);
      let nq = safeNormalize(gq.xyz, vec3f(0.0, 0.0, 1.0));
      let dq = gq.w;
      let aq = textureLoad(gbufAlbedo, q, 0).rgb;

      let cosN = clamp(dot(n0, nq), 0.0, 1.0);
      let wN = pow(max(cosN, 1e-4), sigmaN);

      // 相對深度差（線性深度；天空 = 1e6）
      let depthDenom = max(d0, 0.05) * sigmaD + 1e-4;
      let wD = exp(-abs(d0 - dq) / depthDenom);

      // Albedo 邊緣導引：保留螺絲、磚縫、木紋、葉片輪廓
      let dA = abs(aq - a0);
      let maxDA = max(dA.r, max(dA.g, dA.b));
      let lumDA = abs(luminance(aq) - lum0);
      let wA = exp(-max(maxDA, lumDA * 1.5) / sigmaA);

      let w = k * wN * wD * wA;
      if (w > 1e-6) {
        let cq = textureLoad(colorIn, q, 0).rgb;
        let modQ = max(aq, vec3f(0.03));
        let demodQ = clamp(cq / modQ, vec3f(0.0), vec3f(1e4));
        sumDemod = sumDemod + demodQ * w;
        sumW = sumW + w;
      }
    }
  }

  var filteredDemod = centerDemod;
  if (sumW > 1e-5) {
    filteredDemod = sumDemod / sumW;
  }
  // 防止濾波把亮度異常放大（firefly 擴散防護）
  let cap = max(centerDemodMax * 4.0, 4.0);
  filteredDemod = min(filteredDemod, vec3f(cap));
  filteredDemod = max(filteredDemod, vec3f(0.0));

  let remod = sanitizeColor(filteredDemod * modScale);
  let mixAmt = clamp(dp.mix.x, 0.0, 1.0);
  var outColor = remod;
  if (mixAmt > 0.0) {
    let raw = textureLoad(rawAccum, pix, 0).rgb;
    outColor = mix(remod, raw, mixAmt);
  }
  textureStore(colorOut, pix, vec4f(sanitizeColor(outColor), 1.0));
}
