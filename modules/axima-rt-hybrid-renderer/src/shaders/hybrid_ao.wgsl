// Axima-RT hybrid_ao.wgsl — 螢幕空間環境光遮蔽（深度重建世界座標與法線、12 樣本半球核）
// 組裝順序：common.wgsl + 本檔（自行宣告 camera 等 binding）

@group(0) @binding(0) var<uniform> camera: CameraUBO;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var aoOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> aoParams: SSAOParams;

// 由 [0,1] 非線性深度還原視空間距離 zv（與 hybrid vsMain 投影互逆）
fn depthToViewZ(depthIn: f32) -> f32 {
  let d = clamp(depthIn, 0.0, 1.0);
  return (camera.near * camera.far) / max(camera.far - d * (camera.far - camera.near), 1e-6);
}

// 像素座標 + 深度 → 世界座標
fn worldFromDepth(p: vec2i, depth: f32, W: u32, H: u32) -> vec3f {
  let zv = depthToViewZ(depth);
  let ndcX = ((f32(p.x) + 0.5) / max(f32(W), 1.0)) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(p.y) + 0.5) / max(f32(H), 1.0)) * 2.0;
  let tanY = camera.tanHalfFovY;
  return camera.camPos.xyz
    + camera.camRight.xyz * (ndcX * camera.aspect * tanY * zv)
    + camera.camUp.xyz * (ndcY * tanY * zv)
    + camera.camForward.xyz * zv;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(aoParams.res.x);
  let H = u32(aoParams.res.y);
  if (gid.x >= W || gid.y >= H) {
    return;
  }
  let pix = vec2i(gid.xy);
  let d = textureLoad(depthTex, pix, 0);
  if (d >= 1.0) {
    textureStore(aoOut, pix, vec4f(1.0, 0.0, 0.0, 1.0));
    return;
  }
  let P = worldFromDepth(pix, d, W, H);

  // 由相鄰深度重建世界法線（天空鄰居以 P 代替，差分為零）
  let xm = max(pix.x - 1, 0);
  let xp = min(pix.x + 1, i32(W) - 1);
  let ym = max(pix.y - 1, 0);
  let yp = min(pix.y + 1, i32(H) - 1);
  let dm = textureLoad(depthTex, vec2i(xm, pix.y), 0);
  let dp = textureLoad(depthTex, vec2i(xp, pix.y), 0);
  let dym = textureLoad(depthTex, vec2i(pix.x, ym), 0);
  let dyp = textureLoad(depthTex, vec2i(pix.x, yp), 0);
  let Pxm = select(worldFromDepth(vec2i(xm, pix.y), dm, W, H), P, dm >= 1.0);
  let Pxp = select(worldFromDepth(vec2i(xp, pix.y), dp, W, H), P, dp >= 1.0);
  let Pym = select(worldFromDepth(vec2i(pix.x, ym), dym, W, H), P, dym >= 1.0);
  let Pyp = select(worldFromDepth(vec2i(pix.x, yp), dyp, W, H), P, dyp >= 1.0);
  let dx = Pxp - Pxm;
  let dy = Pyp - Pym;
  let toCam = camera.camPos.xyz - P;
  var N = safeNormalize(cross(dx, dy), safeNormalize(toCam, camera.camForward.xyz));
  if (dot(N, toCam) < 0.0) {
    N = -N;
  }

  let radius = max(aoParams.params.x, 1e-3);
  let biasW = max(aoParams.params.y * radius, 1e-4);
  let power = max(aoParams.params.z, 0.01);

  // 正切基底
  let up = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(N.y) > 0.95);
  let T = safeNormalize(cross(up, N), vec3f(1.0, 0.0, 0.0));
  let B = cross(N, T);

  // 交錯梯度噪聲旋轉角
  let phi = fract(52.9829189 * fract(0.06711056 * f32(pix.x) + 0.00583715 * f32(pix.y))) * TWO_PI;

  let fw = f32(W);
  let fh = f32(H);
  var occ: f32 = 0.0;
  for (var i: i32 = 0; i < 12; i = i + 1) {
    let fi = f32(i) + 0.5;
    let t = fi / 12.0;
    let ang = phi + fi * 2.39996323;
    let sinT = sqrt(t);
    let cosT = sqrt(max(0.0, 1.0 - t));
    let dir = (T * cos(ang) + B * sin(ang)) * sinT + N * cosT;
    let samplePos = P + dir * radius * (0.2 + 0.8 * t);
    // 投影回螢幕比較深度
    let rel = samplePos - camera.camPos.xyz;
    let zvS = dot(rel, camera.camForward.xyz);
    if (zvS <= camera.near) {
      continue;
    }
    let tanY = camera.tanHalfFovY;
    let ndcX = dot(rel, camera.camRight.xyz) / max(camera.aspect * tanY * zvS, 1e-6);
    let ndcY = dot(rel, camera.camUp.xyz) / max(tanY * zvS, 1e-6);
    // 螢幕像素 y 向下、NDC y 向上，需翻轉 y
    let uv = vec2f(ndcX * 0.5 + 0.5, 0.5 - ndcY * 0.5);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      continue;
    }
    let spix = clamp(vec2i(uv * vec2f(fw, fh)), vec2i(0, 0), vec2i(i32(W) - 1, i32(H) - 1));
    let sd = textureLoad(depthTex, spix, 0);
    if (sd >= 1.0) {
      continue;
    }
    let scenePos = worldFromDepth(spix, sd, W, H);
    let v = scenePos - P;
    let vd = length(v);
    if (vd > 1e-5 && vd < radius * 2.5 && dot(v, N) > biasW && dot(v, N) / max(vd, 1e-5) > 0.15) {
      // = smoothstep(radius*2.5, 0.0, vd)，以顯式 Hermite 多項式避免反向 edge 的未定義行為
      let occT = clamp(1.0 - vd / (radius * 2.5), 0.0, 1.0);
      occ = occ + occT * occT * (3.0 - 2.0 * occT);
    }
  }
  var ao = clamp(1.0 - occ / 12.0, 0.0, 1.0);
  ao = pow(ao, power);
  textureStore(aoOut, pix, vec4f(ao, 0.0, 0.0, 1.0));
}
