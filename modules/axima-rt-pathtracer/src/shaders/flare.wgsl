// Axima-RT flare.wgsl — 螢幕空間鏡頭星芒眩光（放射狀光條＋環形光暈，半解析度）
// 組裝順序：common.wgsl + 本檔

@group(0) @binding(0) var<uniform> fp: FlareParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var dstOut: texture_storage_2d<rgba16float, write>;

const FLARE_STEPS: i32 = 24;

// 一律 textureLoad；越界 clamp 至來源範圍
fn flareLoad(p: vec2i, dims: vec2i) -> vec3f {
  let q = clamp(p, vec2i(0, 0), dims - vec2i(1, 1));
  return max(textureLoad(srcTex, q, 0).rgb, vec3f(0.0));
}

// 取亮部方向色： excess / lum · 原色，luma 為 max(r,g,b)
fn brightColor(c: vec3f, threshold: f32) -> vec3f {
  let lum = max(c.r, max(c.g, c.b));
  let excess = max(lum - threshold, 0.0);
  return c * (excess / max(lum, 1e-4));
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let srcDims = vec2i(i32(fp.res.x), i32(fp.res.y));
  let dstDims = vec2i(i32(fp.res.z), i32(fp.res.w));
  let pix = vec2i(i32(gid.x), i32(gid.y));
  if (pix.x >= dstDims.x || pix.y >= dstDims.y) {
    return;
  }

  let threshold = max(fp.params.x, 0.0);
  let length = clamp(fp.params.y, 0.0, 0.6);
  let sharpness = fp.params.z;
  let halo = clamp(fp.params.w, 0.0, 1.0);
  let rotation = fp.dir.x;
  var arms = i32(round(fp.dir.y));
  arms = clamp(arms, 2, 12);
  if ((arms % 2) != 0) {
    arms = arms + 1;
  }
  let tint = max(fp.color.rgb, vec3f(0.0));

  // 目標 texel → 來源 texel 座標（來源解析度 / 目標半解析度）
  let ratio = fp.res.xy / max(fp.res.zw, vec2f(1.0));
  let c = (vec2f(pix) + vec2f(0.5)) * ratio;
  let maxDim = max(f32(dstDims.x), f32(dstDims.y));
  let lengthPx = length * maxDim;

  var result = vec3f(0.0);

  // 放射狀星芒：每條臂沿 ±方向各取 FLARE_STEPS 步
  if (lengthPx > 1.0) {
    let stepLen = lengthPx / f32(FLARE_STEPS);
    for (var k: i32 = 0; k < arms; k = k + 1) {
      let theta = rotation + (f32(k) * PI) / f32(arms);
      let dir = vec2f(cos(theta), sin(theta));
      for (var s: i32 = 1; s <= FLARE_STEPS; s = s + 1) {
        let r = f32(s) * stepLen;
        let t = r / max(lengthPx, 1.0);
        let fade = 1.0 - t;
        let denom = max(1.0 + sharpness * t * 8.0, 1e-3);
        let w = fade * fade / denom;
        if (w <= 0.0) {
          continue;
        }
        let offset = dir * r * ratio;
        let a = flareLoad(vec2i(c + offset), srcDims);
        let b = flareLoad(vec2i(c - offset), srcDims);
        result = result + brightColor(a, threshold) * w * tint;
        result = result + brightColor(b, threshold) * w * tint;
      }
    }
  }

  // 環形光暈：中心周圍 8 方向、半徑 0.02..0.06 · maxDim 的亮部
  if (halo > 0.0) {
    for (var d: i32 = 0; d < 8; d = d + 1) {
      let fd = f32(d);
      let theta = (fd / 8.0) * TWO_PI;
      let dir = vec2f(cos(theta), sin(theta));
      let r = (0.02 + 0.04 * (fd / 8.0)) * maxDim;
      let s = flareLoad(vec2i(c + dir * r * ratio), srcDims);
      result = result + brightColor(s, threshold) * halo;
    }
  }

  let clean = clamp(sanitizeColor(result), vec3f(0.0), vec3f(60000.0));
  textureStore(dstOut, pix, vec4f(clean, 1.0));
}
