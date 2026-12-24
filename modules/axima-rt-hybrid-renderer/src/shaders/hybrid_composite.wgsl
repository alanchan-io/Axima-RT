// Axima-RT hybrid_composite.wgsl — 全螢幕 SSAO 合成（HDR 顏色 × AO）
// 組裝順序：common.wgsl + 本檔

@group(0) @binding(0) var colorIn: texture_2d<f32>;
@group(0) @binding(1) var aoTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> compParams: SSAOParams;

@vertex
fn vsComposite(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = pts[vi];
  return vec4f(p, 1.0, 1.0);
}

@fragment
fn fsComposite(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
  let dims = vec2i(compParams.res.xy);
  let pix = clamp(vec2i(fragCoord.xy), vec2i(0, 0), max(dims - vec2i(1, 1), vec2i(0, 0)));
  let src = textureLoad(colorIn, pix, 0);
  let ao = textureLoad(aoTex, pix, 0).r;
  let k = mix(1.0, ao, clamp(compParams.params.w, 0.0, 1.0));
  return vec4f(src.rgb * k, src.a);
}
