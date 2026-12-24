// Axima-RT procedural.wgsl — 3D 程序化微紋理（噪聲體積 + Triplanar）、微凹凸、舊化層、水面波紋
// 需與 entry shader 共用全域：noiseTex / noiseSampler / params（皆由 entry 宣告）

fn texNoise(p: vec3f) -> vec4f {
  return textureSampleLevel(noiseTex, noiseSampler, p, 0.0);
}

fn triWeights(n: vec3f) -> vec3f {
  let w = pow(abs(n) + vec3f(1e-4), vec3f(4.0));
  return w / max(w.x + w.y + w.z, 1e-6);
}

fn applyStrength(r: ProcSample, k: f32) -> ProcSample {
  return ProcSample(
    mix(vec3f(1.0), r.albedoMul, k),
    r.height * k,
    r.roughnessAdd * k,
    mix(1.0, r.ao, k)
  );
}

// ---------------- 各程序化圖案（座標 q = pWorld * proceduralScale） ----------------

// 1 清水模：板縫、對拉螺栓孔、細砂孔洞、色斑
fn procConcrete(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let n1 = texNoise(q * 0.35).r;
  let n2 = texNoise(q * 1.4).g;
  let pore = texNoise(q * 6.0).b;
  // 板縫：垂直縫（每 1.0 q）、水平縫（每 0.5 q）
  let dx = abs(fract(q.x + 0.5) - 0.5);
  let dy = abs(fract(q.y * 2.0 + 0.5) - 0.5) * 0.5;
  let seam = 1.0 - smoothstep(0.0, 0.012, min(dx, dy));
  // 對拉螺栓孔：每塊板中央
  let hx = fract(q.x) - 0.5;
  let hy = fract(q.y * 2.0) - 0.5;
  let hr = length(vec2f(hx, hy * 0.5));
  let hole = 1.0 - smoothstep(0.022, 0.04, hr);
  let ring = (1.0 - smoothstep(0.04, 0.07, hr)) * smoothstep(0.022, 0.04, hr);
  let pit = smoothstep(0.74, 0.9, pore) * (0.4 + 0.6 * detail);
  var mul = 1.0 + (n1 - 0.5) * 0.2 + (n2 - 0.5) * 0.1;
  mul = mul - seam * 0.22 - hole * 0.5 - ring * 0.08 - pit * 0.22;
  let height = (n2 - 0.5) * 0.18 + (pore - 0.5) * 0.1 * detail - seam * 0.9 - hole * 1.4 - ring * 0.25 - pit * 0.35;
  let rough = (n2 - 0.5) * 0.12 + pit * 0.12 + seam * 0.08;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 2 天然木材：年輪、纖維、導管
fn procWood(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let warp = (texNoise(q * 0.35).r - 0.5) * 1.7 + (texNoise(q * 1.2).g - 0.5) * 0.45;
  let radial = length(vec2f(q.x, q.z)) * 4.2;
  let ringPhase = radial + warp;
  let rings = 0.5 + 0.5 * sin(ringPhase * TWO_PI);
  let late = smoothstep(0.55, 0.9, rings);
  let fiber = texNoise(vec3f(q.x * 13.0, q.y * 0.7, q.z * 13.0)).b;
  let pore = smoothstep(0.8, 0.94, texNoise(vec3f(q.x * 24.0, q.y * 1.1, q.z * 24.0)).b) * detail;
  let knot = smoothstep(0.82, 0.95, texNoise(q * 0.22 + vec3f(7.3, 1.1, 4.7)).r);
  let mul = vec3f(0.9 - late * 0.26 + (fiber - 0.5) * 0.32 - pore * 0.18 - knot * 0.2, 0.88 - late * 0.28 + (fiber - 0.5) * 0.3 - pore * 0.16 - knot * 0.22, 0.82 - late * 0.3 + (fiber - 0.5) * 0.28 - pore * 0.14 - knot * 0.24);
  let height = (fiber - 0.5) * 0.5 - pore * 0.9 - late * 0.12 - knot * 0.4;
  let rough = late * 0.06 + pore * 0.12;
  return ProcSample(mul, height, rough, 1.0);
}

// 3 拉絲金屬：沿 Y 方向的方向性細髮絲紋
fn procBrushedMetal(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let streakA = texNoise(vec3f(q.x * 1.6, q.y * 0.08, q.z * 1.6)).b;
  let streakB = texNoise(vec3f(q.x * 4.5, q.y * 0.16, q.z * 4.5)).b;
  let streakC = texNoise(vec3f(q.x * 12.0, q.y * 0.3, q.z * 12.0)).g * detail;
  let st = streakA * 0.45 + streakB * 0.35 + streakC * 0.2;
  let scratch = smoothstep(0.86, 0.97, streakB * streakA * 2.2) * detail;
  let mul = vec3f(1.0 + (st - 0.5) * 0.12 + scratch * 0.1);
  let height = (st - 0.5) * 0.7 - scratch * 0.4;
  let rough = (st - 0.5) * 0.16 - scratch * 0.1;
  return ProcSample(mul, height, rough, 1.0);
}

// 4 織布：經緯交織微凹凸（triplanar）
fn weavePattern(uv: vec2f) -> vec2f {
  let f = uv * 34.0;
  let cell = floor(f);
  let fr = fract(f);
  let over = step(0.5, fract((cell.x + cell.y) * 0.5));
  let hWarp = sin(fr.x * PI);
  let hWeft = sin(fr.y * PI);
  let gentle = 0.75 + 0.25 * sin((f.x + f.y) * PI * 0.5);
  let h = mix(hWarp, hWeft, over) * gentle;
  let tone = mix(0.55 + 0.45 * hWarp, 0.55 + 0.45 * hWeft, over);
  return vec2f(h, tone);
}

fn procFabric(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {
  let w = triWeights(n);
  let px = weavePattern(p.yz * s);
  let py = weavePattern(p.xz * s);
  let pz = weavePattern(p.xy * s);
  let weave = w.x * px + w.y * py + w.z * pz;
  let fuzz = texNoise(p * s * 3.5).b;
  let fuzz2 = texNoise(p * s * 9.0).g * detail;
  let mul = vec3f(0.84 + weave.y * 0.24 + (fuzz - 0.5) * 0.1);
  let height = (weave.x - 0.5) * 1.5 + (fuzz - 0.5) * 0.5 + (fuzz2 - 0.5) * 0.25;
  let rough = (fuzz - 0.5) * 0.1;
  return ProcSample(mul, height, rough, 1.0);
}

// 5 石材：色斑、礦脈裂隙、顆粒
fn procStone(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let n1 = texNoise(q * 0.3).r;
  let n2 = texNoise(q * 1.1).g;
  let veinField = abs(texNoise(q * 0.42 + vec3f(3.1, 1.7, 9.2)).g - 0.5);
  let crack = (1.0 - smoothstep(0.0, 0.028, veinField)) * smoothstep(0.25, 0.55, n1);
  let grain = texNoise(q * 4.0).b;
  let speck = smoothstep(0.82, 0.95, texNoise(q * 9.0).b) * detail;
  let mul = 0.86 + (n1 - 0.5) * 0.32 + (n2 - 0.5) * 0.2 - crack * 0.4 + speck * 0.25;
  let height = (n2 - 0.5) * 0.7 + (grain - 0.5) * 0.45 * detail - crack * 0.9 + speck * 0.2;
  let rough = (n2 - 0.5) * 0.14 + crack * 0.1;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 6 柏油：骨料顆粒與膠結料
fn procAsphalt(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let agg = texNoise(q * 5.5).a;
  let agg2 = texNoise(q * 11.0).a;
  let grain = texNoise(q * 9.0).b;
  let stone = 1.0 - smoothstep(0.15, 0.5, min(agg, agg2 * 1.15));
  let mul = 0.72 + stone * 0.5 + (grain - 0.5) * 0.22 * detail;
  let height = stone * 0.9 + (grain - 0.5) * 0.4;
  let rough = (grain - 0.5) * 0.1 - stone * 0.05;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 7 泥土：土塊、小石
fn procSoil(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let n1 = texNoise(q * 0.55).r;
  let clump = texNoise(q * 2.8).g;
  let peb = texNoise(q * 5.0).a;
  let fine = texNoise(q * 8.0).b * detail;
  let stone = 1.0 - smoothstep(0.08, 0.32, peb);
  let mul = 0.78 + (n1 - 0.5) * 0.36 + (clump - 0.5) * 0.22 + stone * 0.22;
  let height = (clump - 0.5) * 1.2 + stone * 0.7 + (fine - 0.5) * 0.35;
  let rough = (clump - 0.5) * 0.08;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 8 苔蘚：蓬鬆簇狀
fn procMoss(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let n1 = texNoise(q * 1.6).r;
  let tuft = texNoise(q * 5.5).g;
  let speck = texNoise(q * 12.0).b * detail;
  let mul = vec3f(0.78 + tuft * 0.36, 0.86 + tuft * 0.26, 0.74 + n1 * 0.2);
  let height = (tuft - 0.5) * 1.5 + (speck - 0.5) * 0.6;
  let rough = (speck - 0.5) * 0.08;
  return ProcSample(mul, height, rough, 1.0);
}

// 9 白灰泥：抹刀波紋與細孔
fn procPlaster(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let trowel = texNoise(vec3f(q.x * 0.7, q.y * 2.6, q.z * 0.7)).g;
  let n2 = texNoise(q * 1.9).r;
  let pit = smoothstep(0.86, 0.95, texNoise(q * 7.0).b) * detail;
  let mul = 0.95 + (trowel - 0.5) * 0.09 + (n2 - 0.5) * 0.06 - pit * 0.12;
  let height = (trowel - 0.5) * 0.55 + (n2 - 0.5) * 0.28 - pit * 0.5;
  let rough = (n2 - 0.5) * 0.06;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 10 葉片：逐實例色偏（向陽亮綠／內層深橄欖／3–5% 微黃老葉）＋葉脈
fn procLeaf(p: vec3f, n: vec3f, s: f32, detail: f32, seed: u32) -> ProcSample {
  let h1 = fract(f32(seed) * 0.6180339887);
  let h2 = fract(f32(seed) * 0.7548776662);
  let h3 = fract(f32(seed) * 0.5698402910);
  var tint = vec3f(1.0);
  if (h3 < 0.045) {
    tint = vec3f(2.1, 1.55, 0.42) * (0.82 + 0.36 * h1);
  } else if (h1 < 0.45) {
    tint = mix(vec3f(0.60, 0.68, 0.56), vec3f(0.94, 1.0, 0.84), h2);
  } else {
    tint = mix(vec3f(1.0, 1.05, 0.86), vec3f(1.34, 1.24, 0.9), h2);
  }
  let q = p * s;
  let mottle = texNoise(q * 1.6).r;
  // 世界空間葉脈條紋（沿葉片局部座標未知，以 triplanar 投影條紋近似）
  let w = triWeights(n);
  let vx = abs(fract(p.z * s * 3.2) - 0.5);
  let vy = abs(fract(p.x * s * 3.2) - 0.5);
  let vz = abs(fract(p.y * s * 3.2) - 0.5);
  let vein = w.x * (1.0 - smoothstep(0.0, 0.08, vx)) + w.y * (1.0 - smoothstep(0.0, 0.08, vy)) + w.z * (1.0 - smoothstep(0.0, 0.08, vz));
  let fine = texNoise(q * 6.0).b * detail;
  let mul = tint * (0.86 + 0.26 * mottle) * (1.0 - vein * 0.12) * (0.96 + 0.08 * fine);
  let height = (mottle - 0.5) * 0.6 - vein * 0.55 + (fine - 0.5) * 0.25;
  let rough = (mottle - 0.5) * 0.1 + vein * 0.06;
  return ProcSample(mul, height, rough, 1.0);
}

// 11 玻璃微塵與水漬
fn procGlassMicro(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let dustField = texNoise(q * 4.0).b;
  let dust = smoothstep(0.7, 0.9, dustField) * (0.4 + 0.6 * detail);
  let stain = smoothstep(0.5, 0.72, texNoise(q * 0.5).g);
  let smudge = texNoise(q * 1.4).r;
  let mul = 1.0 - dust * 0.08 - stain * 0.05;
  let height = dust * 0.45 + stain * 0.35 * smudge;
  let rough = dust * 0.28 + stain * 0.2 + (smudge - 0.5) * 0.06;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 12 釉面陶瓷：釉面波紋
fn procCeramic(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let wave = texNoise(vec3f(q.x * 1.1, q.y * 1.5, q.z * 1.1)).g;
  let peel = texNoise(q * 9.0).b * detail;
  let mul = 1.0 + (wave - 0.5) * 0.05;
  let height = (wave - 0.5) * 0.75 + (peel - 0.5) * 0.3;
  let rough = (wave - 0.5) * 0.05;
  return ProcSample(vec3f(mul), height, rough, 1.0);
}

// 13 玉石：絮狀紋理與色帶
fn procJade(p: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let n1 = texNoise(q * 0.45).r;
  let n2 = texNoise(q * 1.3).g;
  let cloud = smoothstep(0.42, 0.72, texNoise(q * 0.7 + vec3f(4.0, 2.0, 1.0)).r);
  let fine = texNoise(q * 6.0).b * detail;
  let mul = vec3f(0.86 + n1 * 0.22, 0.92 + n2 * 0.16, 0.88 + cloud * 0.2) * (0.97 + 0.06 * fine);
  let height = (n1 - 0.5) * 0.45 + (fine - 0.5) * 0.2;
  let rough = (n2 - 0.5) * 0.07;
  return ProcSample(mul, height, rough, 1.0);
}

// 14 錯縫磚牆：0.5 × 0.19 交錯磚塊、砂漿縫、逐磚色差與高度抖動
fn procHash12(v: vec2f) -> f32 {
  var p = fract(vec3f(v.x, v.y, v.x) * 0.1031);
  p = p + vec3f(dot(p, p.yzx + vec3f(33.33)));
  return fract((p.x + p.y) * p.z);
}

fn brickFace(uv: vec2f) -> ProcSample {
  let bw: f32 = 0.5;
  let bh: f32 = 0.19;
  let ny = uv.y / bh;
  let row = floor(ny);
  let odd = row - 2.0 * floor(row * 0.5);
  let nx = uv.x / bw + odd * 0.5;
  let col = floor(nx);
  let fx = nx - col;
  let fy = ny - row;
  let edge = min(min(fx, 1.0 - fx) * bw, min(fy, 1.0 - fy) * bh);
  let mortar = 1.0 - smoothstep(0.004, 0.012, edge);
  let bevel = 1.0 - smoothstep(0.010, 0.032, edge);
  let h1 = procHash12(vec2f(col + 5.0, row + 11.0));
  let h2 = procHash12(vec2f(col + 41.0, row - 17.0));
  let h3 = procHash12(vec2f(col - 29.0, row + 61.0));
  // 逐磚色調（暖紅棕為主，略帶冷暖差）
  let tone = 0.86 + 0.26 * h1;
  let brickMul = vec3f(
    tone * (0.98 + 0.06 * h2),
    tone * (0.94 + 0.08 * h2),
    tone * (0.92 + 0.10 * h3)
  );
  let mortarMul = vec3f(0.52, 0.53, 0.55) * (0.82 + 0.3 * h2);
  let mul = mix(brickMul, mortarMul, mortar);
  // 磚面微幅高度抖動 + 邊緣倒角；砂漿為凹陷低點
  let jitter = (h3 - 0.5) * 0.3 + (h2 - 0.5) * 0.12;
  let faceH = 0.55 + jitter - bevel * 0.35;
  let height = mix(faceH, -0.8, mortar);
  let rough = mix((h1 - 0.5) * 0.12, 0.2, mortar);
  let ao = clamp(mix(1.0, 0.55, mortar) * (1.0 - bevel * 0.25), 0.0, 1.0);
  return ProcSample(mul, height, rough, ao);
}

fn procBrick(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let dt = clamp(detail, 0.0, 2.0);
  let an = abs(n);
  // 硬式 triplanar 投影：結構化磚紋只取主軸平面，避免混合造成鬼影
  var cell: ProcSample;
  if (an.z >= an.x && an.z >= an.y) {
    cell = brickFace(q.xy);
  } else if (an.x >= an.y) {
    cell = brickFace(q.zy);
  } else {
    cell = brickFace(q.xz);
  }
  let low = texNoise(q * 0.8 + vec3f(2.3, 5.1, 1.7)).r;
  let grain = texNoise(q * 10.0).b;
  let grainMul = (0.92 + 0.14 * low) * (0.95 + 0.08 * grain * dt);
  let mul = cell.albedoMul * grainMul;
  let height = cell.height + (grain - 0.5) * 0.18 * dt;
  let rough = cell.roughnessAdd + (low - 0.5) * 0.08;
  let ao = clamp(cell.ao, 0.0, 1.0);
  return ProcSample(mul, height, rough, ao);
}

// 15 和瓦屋頂：沿坡面延伸的圓弧瓦壟 × 0.3 寬、0.42 長的疊瓦階梯
fn roofTileCell(uv: vec2f) -> ProcSample {
  let tw: f32 = 0.3;
  let tl: f32 = 0.42;
  let nx = uv.x / tw;
  let ny = uv.y / tl;
  let col = floor(nx);
  let row = floor(ny);
  let ux = nx - col;
  let vy = ny - row;
  // 圓弧瓦壟（谷 0、脊 1）與疊瓦階梯（v 順坡遞增，接縫處落階）
  let hump = 0.5 - 0.5 * cos(TWO_PI * ux);
  let ridge = pow(max(hump, 0.0), 0.85);
  let valley = 1.0 - smoothstep(0.0, 0.5, hump);
  let stepShadow = 1.0 - smoothstep(0.0, 0.26, vy);
  let lip = smoothstep(0.84, 1.0, vy);
  let h1 = procHash12(vec2f(col + 13.0, row + 29.0));
  let h2 = procHash12(vec2f(col - 31.0, row + 7.0));
  let jitter = (h1 - 0.5) * 0.14;
  let height = ridge * 1.1 + vy * 0.6 + lip * 0.22 + jitter - stepShadow * 0.5;
  let shade = (0.78 + 0.24 * ridge) * (1.0 - 0.42 * stepShadow) * (0.94 + 0.12 * h2);
  let tint = mix(vec3f(0.9, 0.94, 1.0), vec3f(1.0), ridge);
  let mul = tint * shade;
  let rough = 0.05 + valley * 0.16 + stepShadow * 0.24 + lip * 0.06 + (h2 - 0.5) * 0.06;
  let ao = clamp((0.6 + 0.4 * ridge) * (1.0 - 0.42 * stepShadow) * (1.0 - 0.18 * lip), 0.0, 1.0);
  return ProcSample(mul, height, rough, ao);
}

fn procRoofTile(p: vec3f, n: vec3f, s: f32, detail: f32) -> ProcSample {
  let q = p * s;
  let dt = clamp(detail, 0.0, 2.0);
  let an = abs(n);
  // 屋頂主導時投影至 XZ，其餘依法線主軸投影至立面，避免多面疊加鬼影
  var cell: ProcSample;
  if (an.y >= 0.45 || (an.y >= an.x && an.y >= an.z)) {
    // 以法線水平分量為下坡方向（法線翻面時取反），瓦壟沿落水線延伸
    let h = select(-n.xz, n.xz, n.y >= 0.0);
    let hl = length(h);
    let dir = select(vec2f(0.0, 1.0), h / max(hl, 1e-6), hl > 1e-4);
    let side = vec2f(-dir.y, dir.x);
    cell = roofTileCell(vec2f(dot(q.xz, side), dot(q.xz, dir)));
  } else if (an.z >= an.x) {
    // XY 面（法線 Z）：u 沿 X、v 沿 -Y（順坡向下）
    cell = roofTileCell(vec2f(q.x, -q.y));
  } else {
    // ZY 面（法線 X）：u 沿 Z、v 沿 -Y
    cell = roofTileCell(vec2f(q.z, -q.y));
  }
  let grime = texNoise(q * 1.3 + vec3f(7.0, 3.0, 5.0)).g;
  let fine = texNoise(q * 11.0).b;
  let dust = (0.92 + 0.14 * grime) * (0.96 + 0.08 * fine * dt);
  let mul = cell.albedoMul * dust;
  let height = cell.height + (fine - 0.5) * 0.15 * dt;
  let rough = cell.roughnessAdd + (grime - 0.5) * 0.06;
  let ao = clamp(cell.ao, 0.0, 1.0);
  return ProcSample(mul, height, rough, ao);
}

// ---------------- 自訂程序化註冊注入區 ----------------
// __PRISM_CUSTOM_FUNCTIONS__

fn prismProceduralCustom(id: u32, p: vec3f, n: vec3f, curv: f32, seed: u32) -> ProcSample {
  // __PRISM_CUSTOM_SWITCH__
  return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0);
}

// ---------------- 統一評估入口 ----------------

fn evalProcedural(id: u32, p: vec3f, n: vec3f, curv: f32, seed: u32, scale: f32, detail: f32, strength: f32) -> ProcSample {
  if (id == 0u) {
    return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0);
  }
  if (id >= 64u) {
    let c = prismProceduralCustom(id, p, n, curv, seed);
    return applyStrength(c, strength);
  }
  let s = max(scale, 1e-4);
  let d = max(detail, 0.0);
  switch (id) {
    case 1u: { return applyStrength(procConcrete(p, s, d), strength); }
    case 2u: { return applyStrength(procWood(p, s, d), strength); }
    case 3u: { return applyStrength(procBrushedMetal(p, s, d), strength); }
    case 4u: { return applyStrength(procFabric(p, n, s, d), strength); }
    case 5u: { return applyStrength(procStone(p, s, d), strength); }
    case 6u: { return applyStrength(procAsphalt(p, s, d), strength); }
    case 7u: { return applyStrength(procSoil(p, s, d), strength); }
    case 8u: { return applyStrength(procMoss(p, s, d), strength); }
    case 9u: { return applyStrength(procPlaster(p, s, d), strength); }
    case 10u: { return applyStrength(procLeaf(p, n, s, d, seed), strength); }
    case 11u: { return applyStrength(procGlassMicro(p, s, d), strength); }
    case 12u: { return applyStrength(procCeramic(p, s, d), strength); }
    case 13u: { return applyStrength(procJade(p, s, d), strength); }
    case 14u: { return applyStrength(procBrick(p, n, s, d), strength); }
    case 15u: { return applyStrength(procRoofTile(p, n, s, d), strength); }
    default: { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }
  }
}

// ---------------- 微凹凸：由程序化高度場擾動法線 ----------------

fn microBumpNormal(N: vec3f, T: vec3f, B: vec3f, p: vec3f, mat: Material, seed: u32) -> vec3f {
  let bump = mat.micro.x;
  if (bump <= 0.0 || mat.flags.x == 0u) {
    return N;
  }
  let scale = mat.micro.y;
  let detail = mat.micro.z;
  let strength = mat.micro.w;
  let eps: f32 = 0.0015;
  let id = mat.flags.x;
  let h0 = evalProcedural(id, p, N, 0.0, seed, scale, detail, strength).height;
  let ht = evalProcedural(id, p + T * eps, N, 0.0, seed, scale, detail, strength).height;
  let hb = evalProcedural(id, p + B * eps, N, 0.0, seed, scale, detail, strength).height;
  let dhdu = (ht - h0) / eps;
  let dhdv = (hb - h0) / eps;
  // 限制斜率避免高頻爆走
  let su = clamp(dhdu * bump, -1.5, 1.5);
  let sv = clamp(dhdv * bump, -1.5, 1.5);
  return normalize(N - T * su - B * sv);
}

// ---------------- 舊化層（Weathering） ----------------

struct WeatherResult {
  albedoMul: vec3f,
  roughnessAdd: f32,
  heightAdd: f32,
};

fn applyWeathering(mat: Material, p: vec3f, n: vec3f, curv: f32, seed: u32) -> WeatherResult {
  var mul = vec3f(1.0);
  var roughAdd: f32 = 0.0;
  var heightAdd: f32 = 0.0;

  let cavity = mat.weathering.x;
  let edgeWear = mat.weathering.y;
  let edgeWidth = max(mat.weathering.z, 0.0015);
  let bottomWet = mat.weathering.w;
  let wetHeight = mat.weather2.x;
  let scratches = mat.weather2.y;
  let dirt = mat.weather2.z;

  // 接縫髒污（Cavity / Crevice AO 近似）：凹曲率 + 低頻孔隙噪聲
  if (cavity > 0.0 || dirt > 0.0) {
    let d1 = texNoise(p * 2.4 + vec3f(f32(seed) * 0.017)).g;
    let drip = texNoise(vec3f(p.x * 3.2, p.y * 0.45, p.z * 3.2)).b;
    let crevice = max(-curv, 0.0) * 1.25 + smoothstep(0.55, 0.82, d1) * 0.55;
    let cav = clamp(cavity * crevice, 0.0, 0.85);
    let dirtAmt = clamp(dirt * (0.35 + 0.65 * smoothstep(0.35, 0.75, d1 * 0.6 + drip * 0.5)), 0.0, 0.85);
    mul = mul * (1.0 - cav * 0.55) * (1.0 - dirtAmt * 0.32);
    roughAdd = roughAdd + cav * 0.1 + dirtAmt * 0.12;
    heightAdd = heightAdd + dirtAmt * 0.15;
  }

  // 稜角磨損（Edge Wear）：凸曲率 + 高頻崩角噪聲
  if (edgeWear > 0.0) {
    let chipFreq = 0.6 / edgeWidth;
    let chip = texNoise(p * chipFreq).b;
    let edgeMask = smoothstep(0.015, 0.1, curv) * edgeWear * (0.35 + 0.65 * smoothstep(0.35, 0.65, chip));
    let wearCol = 1.0 + edgeMask * 0.55;
    mul = mix(mul, mul * vec3f(wearCol), clamp(edgeMask * 1.4, 0.0, 1.0));
    roughAdd = roughAdd + edgeMask * 0.14;
    heightAdd = heightAdd - edgeMask * 0.25;
  }

  // 底部潮濕：低於 wetHeight 的區域變暗、變光滑
  if (bottomWet > 0.0) {
    let wet = bottomWet * (1.0 - smoothstep(wetHeight - 0.05, wetHeight + 0.015, p.y));
    let dampNoise = 0.75 + 0.25 * texNoise(p * 5.0).g;
    let w = clamp(wet * dampNoise, 0.0, 1.0);
    mul = mul * (1.0 - w * 0.42);
    roughAdd = roughAdd - w * 0.38;
  }

  // 細微表面刮痕
  if (scratches > 0.0) {
    let st = texNoise(vec3f(p.x * 52.0, p.y * 2.0, p.z * 52.0)).b * texNoise(p * 7.0 + vec3f(2.0)).g;
    let sc = smoothstep(0.34, 0.5, st) * scratches;
    mul = mul * (1.0 + sc * 0.22);
    roughAdd = roughAdd + sc * 0.22;
    heightAdd = heightAdd + sc * 0.1;
  }

  return WeatherResult(mul, roughAdd, heightAdd);
}

// ---------------- 水面波紋擾動法線 ----------------

fn waterRippleNormal(worldXZ: vec2f, time: f32, scale: f32, strength: f32) -> vec3f {
  let p = worldXZ * scale;
  let t = time;
  var g = vec2f(0.0, 0.0);
  g = g + vec2f(1.0, 0.35) * cos(dot(p, vec2f(1.0, 0.35)) * 2.1 + t * 1.15) * 0.5;
  g = g + vec2f(-0.45, 1.0) * cos(dot(p, vec2f(-0.45, 1.0)) * 3.3 + t * 1.5) * 0.32;
  g = g + vec2f(0.7, -0.8) * cos(dot(p, vec2f(0.7, -0.8)) * 5.7 + t * 2.05) * 0.18;
  let e: f32 = 0.03;
  let tt = t * 0.22;
  let n0 = texNoise(vec3f(p.x, p.y, tt)).b;
  let nx = texNoise(vec3f(p.x + e, p.y, tt)).b;
  let ny = texNoise(vec3f(p.x, p.y + e, tt)).b;
  g = g + vec2f(nx - n0, ny - n0) * (10.0 / e) * 0.06;
  let st = clamp(strength, 0.0, 1.0);
  g = g * st;
  return normalize(vec3f(-g.x, 1.0, -g.y));
}
