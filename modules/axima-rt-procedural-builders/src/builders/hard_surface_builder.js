// Axima-RT 硬表面生成器：螺絲、螺絲陣列、拉絲金屬板、玻璃器皿（對應 AGENTS.md §10 builders）

import { Vec3, Quat, Mat4, PRNG } from '../core/math.js';
import { createLathe, createBeveledBox } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh, InstancedMesh } from '../core/scene.js';

// ---------- 參數驗證助手 ----------

function _opts(value, label) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Axima-RT: ${label} expects an options object`);
  return value;
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Axima-RT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`Axima-RT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`Axima-RT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min) {
  if (!Number.isInteger(value) || value < min) throw new Error(`Axima-RT: ${label} must be an integer >= ${min}`);
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`Axima-RT: ${label} must be a boolean`);
  return value;
}

function _optMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`Axima-RT: ${label} must be a Material instance`);
  return value;
}

/** beveledBox 倒角半徑必須嚴格小於最短邊的一半，否則內縮面退化 */
function _bevelRadius(bevel, w, h, d) {
  return Math.min(bevel, 0.45 * 0.5 * Math.min(w, h, d));
}

// ---------- createScrewGeometry ----------

/**
 * 螺絲頭 lathe 剖面（6 點 / 5 段）：底心 → 底緣(R) → 外壁 → 倒角 → 頂面 → 中央凹槽 → 凹槽中心。
 * 剖面方向使 n2 = normalize(dy, -dr) 指向實體外側；三角數 = 8*segments（兩端 r=0 各省一半）。
 */
export function createScrewGeometry(options = {}) {
  const p = _opts(options, 'createScrewGeometry');
  const { headRadius = 0.012, headHeight = 0.006, segments = 20, bevel = 0.0015 } = p;
  const R = _pos(headRadius, 'createScrewGeometry headRadius');
  const H = _pos(headHeight, 'createScrewGeometry headHeight');
  const seg = _int(segments, 'createScrewGeometry segments', 3);
  const b = _nonNeg(bevel, 'createScrewGeometry bevel');
  if (!(b < Math.min(R, H))) {
    throw new Error(`Axima-RT: createScrewGeometry bevel (${b}) must be < min(headRadius, headHeight) (${Math.min(R, H)})`);
  }

  const profile = [[0, 0], [R, 0]];
  if (b > 0) {
    profile.push([R, H - b]);
    profile.push([R - b, H]);
  } else {
    profile.push([R, H]);
  }
  const rimR = R - b;
  profile.push([rimR * 0.52, H]); // 頂面環寬至凹槽緣
  profile.push([0, H * 0.55]); // 凹槽中心（深 0.45*H）

  const geo = createLathe({ profile, segments: seg });
  geo.name = 'screw';
  return geo;
}

// ---------- createScrewArray ----------

/** 螺絲陣列：可選鋁底板（頂面 y=0）+ 鋼製螺絲 InstancedMesh（PRNG(seed) 決定偏轉） */
export function createScrewArray(options = {}) {
  const p = _opts(options, 'createScrewArray');
  const {
    rows = 4, cols = 6, spacing = 0.12,
    headRadius = 0.012, headHeight = 0.006, segments = 20, bevel = 0.0015,
    jitterRotation = 0.25, seed = 1, scaleJitter = 0,
    material = null, baseThickness = 0.02, baseBevel = 0.004, baseMaterial = null,
    withBase = true, margin = null,
  } = p;
  const R = _int(rows, 'createScrewArray rows', 1);
  const C = _int(cols, 'createScrewArray cols', 1);
  const S = _pos(spacing, 'createScrewArray spacing');
  const HR = _pos(headRadius, 'createScrewArray headRadius');
  const HH = _pos(headHeight, 'createScrewArray headHeight');
  const seg = _int(segments, 'createScrewArray segments', 3);
  const bev = _nonNeg(bevel, 'createScrewArray bevel');
  const jitterRot = _nonNeg(jitterRotation, 'createScrewArray jitterRotation');
  const seedVal = _num(seed, 'createScrewArray seed');
  if (!Number.isInteger(seedVal)) throw new Error(`Axima-RT: createScrewArray seed must be an integer (got ${seedVal})`);
  const scaleJ = _nonNeg(scaleJitter, 'createScrewArray scaleJitter');
  const baseT = _pos(baseThickness, 'createScrewArray baseThickness');
  const baseB = _nonNeg(baseBevel, 'createScrewArray baseBevel');
  const useBase = _bool(withBase, 'createScrewArray withBase');
  const mat = _optMaterial(material, 'createScrewArray material') ?? Material.fromPreset('steel');
  const baseMat = _optMaterial(baseMaterial, 'createScrewArray baseMaterial') ?? Material.fromPreset('aluminum');

  if (!(S > 2.2 * HR)) throw new Error(`Axima-RT: createScrewArray spacing (${S}) must be > 2.2 * headRadius (${2.2 * HR})`);
  if (!(bev < Math.min(HR, HH))) throw new Error(`Axima-RT: createScrewArray bevel (${bev}) must be < min(headRadius, headHeight) (${Math.min(HR, HH)})`);
  if (!(scaleJ < 0.5)) throw new Error(`Axima-RT: createScrewArray scaleJitter (${scaleJ}) must be < 0.5`);
  const M = margin === null || margin === undefined ? Math.max(HR * 2.5, S * 0.5) : _nonNeg(margin, 'createScrewArray margin');

  const screwGeo = createScrewGeometry({ headRadius: HR, headHeight: HH, segments: seg, bevel: bev });
  const group = new Group('screw_array');

  if (useBase) {
    const baseW = (C - 1) * S + 2 * M;
    const baseD = (R - 1) * S + 2 * M;
    const base = new Mesh(
      createBeveledBox({ width: baseW, height: baseT, depth: baseD, radius: _bevelRadius(baseB, baseW, baseT, baseD), bevelSegments: 2, pivot: 'bottom' }),
      baseMat,
      { name: 'screw_array_base' },
    );
    base.position.set(0, -baseT, 0); // 頂面落在 y = 0
    group.add(base);
  }

  const im = new InstancedMesh(screwGeo, mat, R * C, { name: 'screw_array_screws' });
  const rng = new PRNG(seedVal);
  const axisY = new Vec3(0, 1, 0);
  const pos = new Vec3();
  const quat = new Quat();
  const scale = new Vec3();
  const m = new Mat4();
  const halfCols = (C - 1) / 2;
  const halfRows = (R - 1) / 2;
  let idx = 0;
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      const yaw = rng.range(-jitterRot, jitterRot);
      const jitter = scaleJ > 0 ? 1 + rng.range(-scaleJ, scaleJ) : 1;
      pos.set((c - halfCols) * S, 0, (r - halfRows) * S);
      quat.setFromAxisAngle(axisY, yaw);
      scale.set(jitter, jitter, jitter);
      m.compose(pos, quat, scale);
      im.setMatrixAt(idx++, m);
    }
  }
  im.computeBounds();
  group.add(im);
  return group;
}

// ---------- createMetalPanel ----------

/** 直立拉絲金屬板：XY 平面、厚度沿 Z 置中；正面 (+Z) 以 rows×cols 網格內縮 margin 配置螺絲 */
export function createMetalPanel(options = {}) {
  const p = _opts(options, 'createMetalPanel');
  const {
    width = 1.0, height = 0.7, thickness = 0.03, bevel = 0.004, bevelSegments = 3,
    rows = 3, cols = 4, margin = 0.06, withScrews = true, material = null, screwMaterial = null,
  } = p;
  const W = _pos(width, 'createMetalPanel width');
  const H = _pos(height, 'createMetalPanel height');
  const T = _pos(thickness, 'createMetalPanel thickness');
  const bev = _nonNeg(bevel, 'createMetalPanel bevel');
  const bevSeg = _int(bevelSegments, 'createMetalPanel bevelSegments', 1);
  const R = _int(rows, 'createMetalPanel rows', 1);
  const C = _int(cols, 'createMetalPanel cols', 1);
  const M = _nonNeg(margin, 'createMetalPanel margin');
  const useScrews = _bool(withScrews, 'createMetalPanel withScrews');
  const mat = _optMaterial(material, 'createMetalPanel material') ?? Material.fromPreset('brushedMetal');
  const screwMat = _optMaterial(screwMaterial, 'createMetalPanel screwMaterial') ?? Material.fromPreset('steel');

  if (!(2 * M < Math.min(W, H))) {
    throw new Error(`Axima-RT: createMetalPanel margin*2 (${2 * M}) must be < min(width, height) (${Math.min(W, H)})`);
  }

  const group = new Group('metal_panel');
  const plate = new Mesh(
    createBeveledBox({ width: W, height: H, depth: T, radius: _bevelRadius(bev, W, H, T), bevelSegments: bevSeg, pivot: 'center' }),
    mat,
    { name: 'metal_panel_plate' },
  );
  group.add(plate);

  if (useScrews) {
    const im = new InstancedMesh(createScrewGeometry(), screwMat, R * C, { name: 'metal_panel_screws' });
    // 繞 X +90°：螺絲局部 +Y 軸 → 世界 +Z（板面外法向）
    const tilt = new Quat().setFromAxisAngle(new Vec3(1, 0, 0), Math.PI / 2);
    const pos = new Vec3();
    const one = new Vec3(1, 1, 1);
    const m = new Mat4();
    const xMin = -W / 2 + M, xMax = W / 2 - M;
    const yMin = -H / 2 + M, yMax = H / 2 - M;
    let idx = 0;
    for (let r = 0; r < R; r++) {
      const y = R === 1 ? 0 : yMin + (r * (yMax - yMin)) / (R - 1);
      for (let c = 0; c < C; c++) {
        const x = C === 1 ? 0 : xMin + (c * (xMax - xMin)) / (C - 1);
        pos.set(x, y, T / 2);
        m.compose(pos, tilt, one);
        im.setMatrixAt(idx++, m);
      }
    }
    im.computeBounds();
    group.add(im);
  }
  return group;
}

// ---------- createGlassware ----------

const GLASSWARE_TINTS = {
  tumbler: { attenuationColor: 0xbfe8f0, attenuationDistance: 0.04 },
  bottle: { attenuationColor: 0x2f8f5a, attenuationDistance: 0.015 },
  vase: { attenuationColor: 0xd9a24a, attenuationDistance: 0.022 },
};

function _tumblerRadius(t, R) {
  // 底部略窄、杯口最寬（微錐形）
  return R * (0.76 + 0.24 * Math.pow(t, 1.6));
}

function _bottleRadius(t, R) {
  if (t <= 0.12) {
    // 瓶底圓角過渡 0.92R → R
    const s = 0.5 - 0.5 * Math.cos(Math.PI * (t / 0.12));
    return R * (0.92 + 0.08 * s);
  }
  if (t <= 0.58) return R;
  if (t < 0.72) {
    // 肩部：0.58→0.72 平滑收至頸部 0.35R
    const s = 0.5 + 0.5 * Math.cos(Math.PI * ((t - 0.58) / 0.14));
    return R * (0.35 + 0.65 * s);
  }
  // 直筒窄頸：高 0.28*height、半徑 0.35R
  return R * 0.35;
}

function _vaseRadius(t, R) {
  if (t <= 0.42) {
    // 足部 0.58R → 腹部最寬 R
    const s = 0.5 - 0.5 * Math.cos(Math.PI * (t / 0.42));
    return R * (0.58 + 0.42 * s);
  }
  if (t <= 0.84) {
    // 收頸至 0.40R
    const s = 0.5 + 0.5 * Math.cos(Math.PI * ((t - 0.42) / 0.42));
    return R * (0.40 + 0.60 * s);
  }
  // 口部微外撇至 0.47R
  const s = 0.5 - 0.5 * Math.cos(Math.PI * ((t - 0.84) / 0.16));
  return R * (0.40 + 0.07 * s);
}

const GLASSWARE_SHAPES = {
  tumbler: {
    radiusFn: _tumblerRadius,
    samples: [0, 0.05, 0.12, 0.22, 0.35, 0.5, 0.65, 0.8, 0.9, 0.96, 1],
  },
  bottle: {
    radiusFn: _bottleRadius,
    samples: [0, 0.05, 0.12, 0.28, 0.45, 0.58, 0.6, 0.62, 0.64, 0.66, 0.68, 0.7, 0.72, 0.8, 0.88, 0.94, 1],
  },
  vase: {
    radiusFn: _vaseRadius,
    samples: [0, 0.04, 0.1, 0.18, 0.27, 0.35, 0.42, 0.49, 0.57, 0.65, 0.73, 0.8, 0.84, 0.88, 0.93, 0.97, 1],
  },
};

/** 由外輪廓半徑函式建構封閉殼剖面：外底心 → 外壁 → 口緣 → 內壁 → 內底心（壁厚 wall，底部厚 wall） */
function _buildVesselProfile(shape, R, H, wall) {
  const { radiusFn, samples } = shape;
  const outer = samples.map((t) => [radiusFn(t, R), t * H]);
  const topR = outer[outer.length - 1][0];
  const profile = [[0, 0]];
  for (const pt of outer) profile.push(pt);
  profile.push([topR - wall, H]); // 口緣：外緣 → 內緣
  const eps = H * 1e-6;
  for (let i = outer.length - 2; i >= 0; i--) {
    const y = outer[i][1];
    if (y > wall + eps) profile.push([outer[i][0] - wall, y]);
  }
  profile.push([radiusFn(wall / H, R) - wall, wall]); // 內底角落
  profile.push([0, wall]); // 內底中心
  return profile;
}

/** 吸收玻璃器皿：tumbler（淡青）/ bottle（深綠）/ vase（琥珀），封閉內外壁 lathe，底部 y=0、口部 y=height */
export function createGlassware(options = {}) {
  const p = _opts(options, 'createGlassware');
  const { type = 'tumbler', height = 0.16, radius = 0.04, wall = 0.004, segments = 48, material = null } = p;
  if (type !== 'tumbler' && type !== 'bottle' && type !== 'vase') {
    throw new Error(`Axima-RT: createGlassware type must be "tumbler", "bottle" or "vase" (got "${String(type)}")`);
  }
  const H = _pos(height, 'createGlassware height');
  const R = _pos(radius, 'createGlassware radius');
  const W = _pos(wall, 'createGlassware wall');
  const seg = _int(segments, 'createGlassware segments', 3);
  const mat = _optMaterial(material, 'createGlassware material');
  if (!(W < R * 0.3)) throw new Error(`Axima-RT: createGlassware wall (${W}) must be < 0.3 * radius (${R * 0.3})`);
  if (!(W < H * 0.5)) throw new Error(`Axima-RT: createGlassware wall (${W}) must be < 0.5 * height (${H * 0.5})`);

  const shape = GLASSWARE_SHAPES[type];
  const profile = _buildVesselProfile(shape, R, H, W);
  const geo = createLathe({ profile, segments: seg });
  geo.name = 'glassware';

  const tint = GLASSWARE_TINTS[type];
  const glassMat = mat ?? Material.fromPreset('glass', {
    thickness: W * 2,
    attenuationColor: tint.attenuationColor,
    attenuationDistance: tint.attenuationDistance,
    roughness: 0.02,
  });
  return new Mesh(geo, glassMat, { name: `glassware_${type}`, castShadow: false });
}
