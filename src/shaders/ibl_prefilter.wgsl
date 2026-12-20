// PrismRT ibl_prefilter.wgsl — M12 真 IBL：等距柱狀環境貼圖（預濾波 specular mip + 低解析 irradiance）
// 組裝順序：common.wgsl + procedural.wgsl + bsdf.wgsl + 本檔（需 skyRadiance / noiseTex / buildONB 等）
// 依賴全域：params / camera / materials / lights / atlasAlbedo / atlasNormal / atlasOrm / noiseTex / noiseSampler
// 共用函式只能引用同名全域，binding 編號由本 entry 自行宣告（見 AGENTS.md §5 契約）。

@group(0) @binding(0) var<uniform> params: FrameParams;
@group(0) @binding(1) var<uniform> camera: CameraUBO;
// 目前 mip 層的 storage view（每層單獨 bind group，textureStore 不帶 level 參數）
@group(0) @binding(2) var envSpecOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var envIrrOut: texture_storage_2d<rgba16float, write>;
// 3D 噪聲：skyRadiance 的 M11 雲層 FBM 需要（靜態使用）
@group(0) @binding(4) var noiseTex: texture_3d<f32>;
@group(0) @binding(5) var noiseSampler: sampler;
// (level, levelCount, pad, pad)：逐層 dispatch 以不同 uniform buffer 區分
@group(0) @binding(6) var<uniform> ibDispatch: vec4u;
// 以下僅供 bsdf/procedural 的共用函式通過驗證，本 entry 不靜態使用（不進 pipeline layout）
@group(0) @binding(7) var<storage, read> materials: array<Material>;
@group(0) @binding(8) var<storage, read> lights: array<Light>;
@group(0) @binding(9) var atlasAlbedo: texture_2d<f32>;
@group(0) @binding(10) var atlasNormal: texture_2d<f32>;
@group(0) @binding(11) var atlasOrm: texture_2d<f32>;
// M16：HDRI 環境圖（由 bsdf.wgsl 的 skyRadiance → envHdrRadiance 靜態使用；未啟用時綁 1×1 dummy）
@group(0) @binding(12) var envHdrTex: texture_2d<f32>;
@group(0) @binding(13) var envHdrSampler: sampler;

// ---------------- 等距柱狀投影 ----------------

fn equirectToDir(uv: vec2f) -> vec3f {
  let phi = (uv.x - 0.5) * TWO_PI;
  let theta = clamp(uv.y, 0.0, 1.0) * PI;
  let s = sin(theta);
  return vec3f(s * cos(phi), cos(theta), s * sin(phi));
}

// ---------------- Hammersley / GGX 重要性取樣 ----------------

fn radicalInverseVdC(bitsIn: u32) -> f32 {
  var bits = bitsIn;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xaaaaaaaau) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xccccccccu) >> 2u);
  bits = ((bits & 0x0f0f0f0fu) << 4u) | ((bits & 0xf0f0f0f0u) >> 4u);
  bits = ((bits & 0x00ff00ffu) << 8u) | ((bits & 0xff00ff00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10; // 1 / 2^32
}

fn hammersley(i: u32, n: u32) -> vec2f {
  return vec2f(f32(i) / f32(n), radicalInverseVdC(i));
}

/** 回傳切線空間 GGX 微法線（z 為主軸），呼叫端以 buildONB 轉世界 */
fn importanceSampleGGX(xi: vec2f, roughness: f32) -> vec3f {
  let a = max(roughness * roughness, 1e-4);
  let phi = TWO_PI * xi.x;
  let cosTheta = sqrt((1.0 - xi.y) / (1.0 + (a * a - 1.0) * xi.y));
  let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  return vec3f(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);
}

// ---------------- compute 8×8×1 entry ----------------

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let level = i32(ibDispatch.x);
  let levelCount = max(i32(ibDispatch.y), 1);

  if (level >= levelCount) {
    // irradiance：小尺寸等距柱狀圖，9 點餘弦加權半球積分（cos/pdf 抵消，直接平均 radiance）
    let dims = vec2u(textureDimensions(envIrrOut));
    if (gid.x >= dims.x || gid.y >= dims.y) { return; }
    let uv = (vec2f(gid.xy) + vec2f(0.5)) / vec2f(dims);
    let N = equirectToDir(uv);
    let onb = buildONB(N);
    var acc = vec3f(0.0);
    for (var i = 0u; i < 9u; i++) {
      let xi = hammersley(i, 9u);
      let L = onb * sampleCosineHemisphere(xi.x, xi.y);
      acc = acc + skyRadiance(safeNormalize(L, N));
    }
    let col = acc / 9.0;
    textureStore(envIrrOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0)), 1.0));
    return;
  }

  // specular：mip 0 = 低粗糙度（鏡像天空），最高 mip = 高粗糙度（近漫射）
  let dims = vec2u(textureDimensions(envSpecOut));
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let uv = (vec2f(gid.xy) + vec2f(0.5)) / vec2f(dims);
  let w = equirectToDir(uv);
  let roughness = clamp(f32(level) / f32(max(levelCount - 1, 1)), 0.0, 1.0);
  if (level == 0) {
    let mirror = skyRadiance(w);
    textureStore(envSpecOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(mirror), vec3f(0.0), vec3f(60000.0)), 1.0));
    return;
  }
  let onb = buildONB(w);
  var acc = vec3f(0.0);
  var weight = 0.0;
  for (var i = 0u; i < 64u; i++) {
    let xi = hammersley(i, 64u);
    let H = safeNormalize(onb * importanceSampleGGX(xi, roughness), w);
    let L = reflect(-w, H);
    let NoL = max(dot(w, L), 0.0);
    if (NoL > 0.0) {
      acc = acc + skyRadiance(L) * NoL;
      weight = weight + NoL;
    }
  }
  let col = select(vec3f(0.0), acc / max(weight, 1e-4), weight > 1e-4);
  textureStore(envSpecOut, vec2i(gid.xy), vec4f(clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0)), 1.0));
}
