// Axima-RT blit.wgsl — 全螢幕輸出：手動雙線性縮放、bloom 合成、曝光、AgX / Khronos Neutral 色調映射、sRGB 編碼
// 組裝順序：common.wgsl + 本檔

@group(0) @binding(0) var<uniform> bp: BlitParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var bloomTex: texture_2d<f32>;
@group(0) @binding(3) var flareTex: texture_2d<f32>;

struct BlitVSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

fn bilinearLoad(tex: texture_2d<f32>, uv: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(tex));
  let x = uv * size - vec2f(0.5);
  let fl = floor(x);
  let f = x - fl;
  let i0 = vec2i(fl);
  let maxI = vec2i(size) - vec2i(1, 1);
  let ia = clamp(i0, vec2i(0, 0), maxI);
  let ib = clamp(i0 + vec2i(1, 0), vec2i(0, 0), maxI);
  let ic = clamp(i0 + vec2i(0, 1), vec2i(0, 0), maxI);
  let id = clamp(i0 + vec2i(1, 1), vec2i(0, 0), maxI);
  let c00 = textureLoad(tex, ia, 0).rgb;
  let c10 = textureLoad(tex, ib, 0).rgb;
  let c01 = textureLoad(tex, ic, 0).rgb;
  let c11 = textureLoad(tex, id, 0).rgb;
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

@vertex
fn vsMain(@builtin(vertex_index) vi: u32) -> BlitVSOut {
  var out: BlitVSOut;
  let uv = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  out.uv = uv;
  out.pos = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  return out;
}

@fragment
fn fsMain(in: BlitVSOut) -> @location(0) vec4f {
  var color = bilinearLoad(srcTex, in.uv);
  let bloomStrength = max(bp.output.z, 0.0);
  if (bloomStrength > 0.0) {
    color = color + max(bilinearLoad(bloomTex, in.uv), vec3f(0.0)) * bloomStrength;
  }
  let flareStrength = max(bp.reserved0.x, 0.0);
  if (flareStrength > 0.0) {
    color = color + bilinearLoad(flareTex, in.uv) * flareStrength;
  }
  color = max(color, vec3f(0.0)) * max(bp.output.x, 0.0);
  color = applyTonemap(color, u32(bp.output.y));
  color = linearToSrgb(color);
  return vec4f(clamp(color, vec3f(0.0), vec3f(1.0)), 1.0);
}
