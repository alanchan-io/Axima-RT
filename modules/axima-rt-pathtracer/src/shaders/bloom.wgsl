// Axima-RT bloom.wgsl — HDR 亮部擷取（下採樣）與可分離 9-tap 高斯模糊（半解析度）
// 組裝順序：common.wgsl + 本檔

@group(0) @binding(0) var<uniform> bp: BloomParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var dstOut: texture_storage_2d<rgba16float, write>;

fn bloomLoad(p: vec2i, dims: vec2i) -> vec3f {
  let q = clamp(p, vec2i(0, 0), dims - vec2i(1, 1));
  return max(textureLoad(srcTex, q, 0).rgb, vec3f(0.0));
}

fn bloomBlurTap(pix: vec2i, dir: vec2i, spread: f32, k: i32, dims: vec2i) -> vec3f {
  let q = pix + dir * i32(round(f32(k) * spread));
  return bloomLoad(q, dims);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let srcDims = vec2i(i32(bp.res.x), i32(bp.res.y));
  let dstDims = vec2i(i32(bp.res.z), i32(bp.res.w));
  let pix = vec2i(i32(gid.x), i32(gid.y));
  if (pix.x >= dstDims.x || pix.y >= dstDims.y) {
    return;
  }
  let mode = u32(bp.params.x + 0.5);
  var col = vec3f(0.0);
  if (mode == 0u) {
    // 亮部擷取：2×2 區塊平均 + soft-knee 門檻（knee = 0.5）
    let threshold = max(bp.params.y, 0.0);
    let ratioX = max(bp.res.x / max(bp.res.z, 1.0), 1.0);
    let ratioY = max(bp.res.y / max(bp.res.w, 1.0), 1.0);
    let base = vec2i(i32(floor(f32(pix.x) * ratioX)), i32(floor(f32(pix.y) * ratioY)));
    // 2×2 盒式下採樣（相鄰 texel；ratio=2 時完整覆蓋）
    let c = (bloomLoad(base, srcDims)
      + bloomLoad(base + vec2i(1, 0), srcDims)
      + bloomLoad(base + vec2i(0, 1), srcDims)
      + bloomLoad(base + vec2i(1, 1), srcDims)) * 0.25;
    let b = max(c.r, max(c.g, c.b));
    let knee = 0.5;
    let soft = clamp(b - threshold + knee, 0.0, 2.0 * knee);
    let contrib = max(soft * soft / (4.0 * knee), b - threshold) / max(b, 1e-4);
    col = c * max(contrib, 0.0);
  } else {
    // 可分離高斯：Pascal 9-tap 權重 [1,8,28,56,70,56,28,8,1]/256
    let spread = max(bp.params.z, 0.0);
    let dir = select(vec2i(0, 1), vec2i(1, 0), mode == 1u);
    let t0 = bloomBlurTap(pix, dir, spread, -4, srcDims);
    let t1 = bloomBlurTap(pix, dir, spread, -3, srcDims);
    let t2 = bloomBlurTap(pix, dir, spread, -2, srcDims);
    let t3 = bloomBlurTap(pix, dir, spread, -1, srcDims);
    let t4 = bloomLoad(pix, srcDims);
    let t5 = bloomBlurTap(pix, dir, spread, 1, srcDims);
    let t6 = bloomBlurTap(pix, dir, spread, 2, srcDims);
    let t7 = bloomBlurTap(pix, dir, spread, 3, srcDims);
    let t8 = bloomBlurTap(pix, dir, spread, 4, srcDims);
    col = (t0 + t8) * 0.00390625
      + (t1 + t7) * 0.03125
      + (t2 + t6) * 0.109375
      + (t3 + t5) * 0.21875
      + t4 * 0.2734375;
  }
  let clean = clamp(sanitizeColor(col), vec3f(0.0), vec3f(60000.0));
  textureStore(dstOut, pix, vec4f(clean, 1.0));
}
