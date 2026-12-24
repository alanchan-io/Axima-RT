// Axima-RT bvh.wgsl — 平坦堆疊無遞迴 TLAS/BLAS 走訪、Möller–Trumbore、風場射線位移、陰影穿透
// 依賴全域（由 pathtrace.wgsl 宣告）：vertices / triIndices / blasNodes / tlasNodes / instances / materials / emissiveTris / params / camera

struct BlasHit {
  t: f32,
  triId: u32,
  u: f32,
  v: f32,
  hit: bool,
};

struct VertexSample {
  pos: vec3f,
  normal: vec3f,
  tangent: vec4f,
  uv: vec2f,
  curvature: f32,
};

fn makeInvDir(d: vec3f) -> vec3f {
  return vec3f(
    select(1.0 / d.x, 1e30, abs(d.x) < 1e-12),
    select(1.0 / d.y, 1e30, abs(d.y) < 1e-12),
    select(1.0 / d.z, 1e30, abs(d.z) < 1e-12)
  );
}

fn intersectAABB(bmin: vec3f, bmax: vec3f, ro: vec3f, invD: vec3f, tMin: f32, tMax: f32) -> bool {
  let t0 = (bmin - ro) * invD;
  let t1 = (bmax - ro) * invD;
  let tsmall = min(t0, t1);
  let tbig = max(t0, t1);
  let tn = max(max(tsmall.x, tsmall.y), max(tsmall.z, tMin));
  let tf = min(min(tbig.x, tbig.y), min(tbig.z, tMax));
  return tn <= tf;
}

fn intersectTriangle(ro: vec3f, rd: vec3f, v0: vec3f, v1: vec3f, v2: vec3f, tMin: f32, tMax: f32) -> vec4f {
  let e1 = v1 - v0;
  let e2 = v2 - v0;
  let p = cross(rd, e2);
  let det = dot(e1, p);
  if (abs(det) < 1e-12) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
  let invDet = 1.0 / det;
  let tv = ro - v0;
  let u = dot(tv, p) * invDet;
  if (u < 0.0 || u > 1.0) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
  let q = cross(tv, e1);
  let v = dot(rd, q) * invDet;
  if (v < 0.0 || u + v > 1.0) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
  let t = dot(e2, q) * invDet;
  if (t < tMin || t > tMax) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
  return vec4f(t, u, v, 1.0);
}

fn triVertex(triId: u32, corner: u32) -> vec3f {
  let vi = triIndices[triId * 3u + corner];
  return vertices[vi].pos.xyz;
}

fn windOffset(seed: u32, time: f32) -> vec3f {
  let strength = params.wind.x;
  if (strength <= 0.0) {
    return vec3f(0.0);
  }
  let speed = max(params.wind.y, 0.01);
  let turb = params.wind.z;
  let phi = f32(pcgHash(seed * 7919u + 13u) >> 8u) * (1.0 / 16777216.0) * TWO_PI;
  let amp = strength * (0.6 + 0.4 * sin(phi * 5.1 + time * turb));
  let a = sin(time * speed + phi) * amp;
  let b = 0.35 * sin(time * speed * 1.7 + phi * 1.3) * amp;
  let c = cos(time * speed * 0.8 + phi * 0.7) * amp;
  return vec3f(a, b, c);
}

fn traceBlas(rootIndex: u32, roLocal: vec3f, rdLocal: vec3f, invDLocal: vec3f, tMin: f32, tMaxIn: f32) -> BlasHit {
  var hit: BlasHit;
  hit.t = tMaxIn;
  hit.triId = 0u;
  hit.u = 0.0;
  hit.v = 0.0;
  hit.hit = false;
  var stack: array<u32, 64>;
  var sp: i32 = 0;
  stack[0] = rootIndex;
  sp = 1;
  loop {
    if (sp <= 0) {
      break;
    }
    sp = sp - 1;
    let nodeIdx = stack[sp];
    let node = blasNodes[nodeIdx];
    if (!intersectAABB(node.bmin, node.bmax, roLocal, invDLocal, tMin, hit.t)) {
      continue;
    }
    if (node.count > 0u) {
      let first = node.leftFirst;
      for (var i = 0u; i < node.count; i = i + 1u) {
        let triId = first + i;
        let v0 = triVertex(triId, 0u);
        let v1 = triVertex(triId, 1u);
        let v2 = triVertex(triId, 2u);
        let res = intersectTriangle(roLocal, rdLocal, v0, v1, v2, tMin, hit.t);
        if (res.w > 0.5) {
          hit.t = res.x;
          hit.u = res.y;
          hit.v = res.z;
          hit.triId = triId;
          hit.hit = true;
        }
      }
    } else {
      let left = node.leftFirst;
      if (sp < 62) {
        stack[sp] = left;
        sp = sp + 1;
        stack[sp] = left + 1u;
        sp = sp + 1;
      }
    }
  }
  return hit;
}

fn traceClosest(origin: vec3f, dir: vec3f, tMin: f32, tMax: f32, skipInstance: u32) -> HitInfo {
  var best: HitInfo;
  best.t = tMax;
  best.triId = 0u;
  best.instanceId = 0u;
  best.u = 0.0;
  best.v = 0.0;
  best.hit = false;
  let invDWorld = makeInvDir(dir);
  let time = camera.lens.z;
  var stack: array<u32, 64>;
  var sp: i32 = 0;
  stack[0] = 0u;
  sp = 1;
  loop {
    if (sp <= 0) {
      break;
    }
    sp = sp - 1;
    let nodeIdx = stack[sp];
    let node = tlasNodes[nodeIdx];
    if (!intersectAABB(node.bmin, node.bmax, origin, invDWorld, tMin, best.t)) {
      continue;
    }
    if (node.count > 0u) {
      let first = node.leftFirst;
      for (var i = 0u; i < node.count; i = i + 1u) {
        let instId = first + i;
        if (instId == skipInstance) {
          continue;
        }
        let inst = instances[instId];
        let flags = inst.instMeta.z;
        var roL = vec3f(
          dot(inst.w2l0.xyz, origin) + inst.w2l0.w,
          dot(inst.w2l1.xyz, origin) + inst.w2l1.w,
          dot(inst.w2l2.xyz, origin) + inst.w2l2.w
        );
        let rdL = vec3f(
          dot(inst.w2l0.xyz, dir),
          dot(inst.w2l1.xyz, dir),
          dot(inst.w2l2.xyz, dir)
        );
        if ((flags & 1u) != 0u) {
          // 世界空間風位移換回 local：roL − W⁻¹·dW（w2l0..2 為 W⁻¹ 的列）
          let dW = windOffset(inst.instMeta.w, time);
          roL = roL - vec3f(
            dot(inst.w2l0.xyz, dW),
            dot(inst.w2l1.xyz, dW),
            dot(inst.w2l2.xyz, dW)
          );
        }
        let invDL = makeInvDir(rdL);
        let bh = traceBlas(inst.instMeta.y, roL, rdL, invDL, tMin, best.t);
        if (bh.hit && bh.t < best.t) {
          best.t = bh.t;
          best.triId = bh.triId;
          best.instanceId = instId;
          best.u = bh.u;
          best.v = bh.v;
          best.hit = true;
        }
      }
    } else {
      let left = node.leftFirst;
      if (sp < 62) {
        stack[sp] = left;
        sp = sp + 1;
        stack[sp] = left + 1u;
        sp = sp + 1;
      }
    }
  }
  return best;
}

// ---------------- 介質霧 slab 穿透率 ----------------

// 介質霧水平 slab：射線段 [0, tMax] 與 y in [misc.y, misc.z] 的交集（x = 進入 t, y = 離開 t；無交集時 y < x）
fn mediumSlabSpan(o: vec3f, d: vec3f, tMax: f32) -> vec2f {
  let yMin = params.misc.y;
  let yMax = params.misc.z;
  if (abs(d.y) < 1e-6) {
    if (o.y < yMin || o.y > yMax) {
      return vec2f(1.0, 0.0);
    }
    return vec2f(0.0, max(tMax, 0.0));
  }
  let t0 = (yMin - o.y) / d.y;
  let t1 = (yMax - o.y) / d.y;
  let ta = max(min(t0, t1), 0.0);
  let tb = min(max(t0, t1), max(tMax, 0.0));
  if (tb <= ta) {
    return vec2f(1.0, 0.0);
  }
  return vec2f(ta, tb);
}

// M17：異質介質霧 — σ(p) = σ_t · (1 − amount + amount · noise(p·scale))（noise 取 3D 體噪聲 R 通道）
fn fogNoiseAmount() -> f32 {
  return clamp(params.fogNoise.x, 0.0, 1.0);
}

fn fogNoiseScale() -> f32 {
  return max(params.fogNoise.y, 1e-3);
}

fn fogLocalDensity(p: vec3f) -> f32 {
  let amt = fogNoiseAmount();
  if (amt <= 0.0) {
    return 1.0;
  }
  let n = textureSampleLevel(noiseTex, noiseSampler, p * fogNoiseScale(), 0.0).r;
  return 1.0 - amt + amt * clamp(n, 0.0, 1.0);
}

fn mediumTransmittance(o: vec3f, d: vec3f, tMax: f32) -> vec3f {
  if ((params.flags.x & 16u) == 0u || params.misc.x <= 0.0) {
    return vec3f(1.0);
  }
  let span = mediumSlabSpan(o, d, tMax);
  let slabLen = max(span.y - span.x, 0.0);
  if (fogNoiseAmount() <= 0.0) {
    return vec3f(exp(-max(params.misc.x, 0.0) * slabLen));
  }
  // M17：固定 12 步中點數值積分（確定性；只用於異質霧，均勻霧仍走解析式）
  let ds = slabLen / 12.0;
  var integral = 0.0;
  for (var i = 0; i < 12; i = i + 1) {
    let tMid = span.x + (f32(i) + 0.5) * ds;
    integral += fogLocalDensity(o + d * tMid) * ds;
  }
  return vec3f(exp(-max(params.misc.x, 0.0) * integral));
}

// 陰影射線：回傳穿透率（1=無遮擋；玻璃/薄片依材質部分穿透，最多 16 次穿透事件）
fn traceShadowCore(origin: vec3f, dir: vec3f, maxDist: f32) -> vec3f {
  var trans = vec3f(1.0);
  var tCur: f32 = 1e-5;
  var skipInst: u32 = 0xFFFFFFFFu;
  for (var bounce = 0u; bounce < 16u; bounce = bounce + 1u) {
    let h = traceClosest(origin, dir, tCur, maxDist, skipInst);
    if (!h.hit) {
      return trans;
    }
    skipInst = 0xFFFFFFFFu;
    let inst = instances[h.instanceId];
    let mat = materials[inst.instMeta.x];
    let tr = clamp(mat.coat.w, 0.0, 1.0);
    let thin = clamp(mat.weather2.w, 0.0, 1.0);
    let op = clamp(mat.baseColor.w, 0.0, 1.0);
    if (tr <= 0.01 && thin <= 0.01) {
      if (op >= 0.999) {
        return vec3f(0.0);
      }
      // 隨機覆蓋語意：未被不透明層覆蓋的比例 (1 − opacity) 讓光穿透
      trans = trans * (1.0 - op);
      if (maxComponent3(trans) < 0.01) {
        return trans;
      }
      tCur = h.t + max(2e-4, h.t * 1e-4);
      if (tCur >= maxDist) {
        return trans;
      }
      continue;
    }
    let block = clamp(1.0 - tr - thin, 0.0, 1.0);
    let thick = select(0.05, mat.aniso.z, mat.aniso.z > 0.0);
    let sigma = absorptionSigma(mat.attenuationColor.rgb, mat.attenuationColor.w);
    let absorb = mix(vec3f(1.0), exp(-sigma * thick), tr);
    let thinTint = mix(vec3f(1.0), mat.translucency.rgb * mix(vec3f(1.0), mat.baseColor.rgb, 0.5) * 1.4, thin);
    let glassT = vec3f(1.0 - block) * absorb * thinTint;
    trans = trans * mix(vec3f(1.0), glassT, op);
    if (maxComponent3(trans) < 0.01) {
      return trans;
    }
    // 薄片玻璃（thickness > 0）視為單一介面：吸收只算一次，跳過同一實例的背面
    if (mat.aniso.z > 0.0 && tr > 0.01) {
      skipInst = h.instanceId;
    }
    tCur = h.t + max(2e-4, h.t * 1e-4);
    if (tCur >= maxDist) {
      return trans;
    }
  }
  return trans;
}

// 對外陰影穿透率：幾何穿透率 × 介質霧解析穿透率（見 AGENTS.md §7）
fn traceShadow(origin: vec3f, dir: vec3f, maxDist: f32) -> vec3f {
  return traceShadowCore(origin, dir, maxDist) * mediumTransmittance(origin, dir, maxDist);
}

fn sampleHitVertex(triId: u32, u: f32, v: f32) -> VertexSample {
  let w = 1.0 - u - v;
  let ia = triIndices[triId * 3u];
  let ib = triIndices[triId * 3u + 1u];
  let ic = triIndices[triId * 3u + 2u];
  let a = vertices[ia];
  let b = vertices[ib];
  let c = vertices[ic];
  var out: VertexSample;
  out.pos = a.pos.xyz * w + b.pos.xyz * u + c.pos.xyz * v;
  out.normal = normalize(a.normal.xyz * w + b.normal.xyz * u + c.normal.xyz * v);
  let txyz = a.tangent.xyz * w + b.tangent.xyz * u + c.tangent.xyz * v;
  let tl = length(txyz);
  let handVal = a.tangent.w * w + b.tangent.w * u + c.tangent.w * v;
  out.tangent = vec4f(txyz / max(tl, 1e-8), select(-1.0, 1.0, handVal >= 0.0));
  out.uv = a.uv.xy * w + b.uv.xy * u + c.uv.xy * v;
  out.curvature = a.normal.w * w + b.normal.w * u + c.normal.w * v;
  return out;
}

// 距離自適應射線偏移（1 cm 微距到 1 km 遠景）
fn rayEps(p: vec3f, t: f32) -> f32 {
  return max(1e-5, (abs(p.x) + abs(p.y) + abs(p.z) + t) * 2e-6);
}

// 發光三角形取樣（回傳選中的索引與 pdf，失敗回傳 -1）
fn sampleEmissiveIndex(u: f32, count: u32) -> i32 {
  if (count == 0u) {
    return -1;
  }
  var lo: u32 = 0u;
  var hi: u32 = count - 1u;
  if (u >= emissiveTris[hi].p1.w) {
    return i32(hi);
  }
  for (var i = 0u; i < 16u; i = i + 1u) {
    if (lo >= hi) {
      break;
    }
    let mid = (lo + hi) >> 1u;
    if (emissiveTris[mid].p1.w < u) {
      lo = mid + 1u;
    } else {
      hi = mid;
    }
  }
  return i32(lo);
}
