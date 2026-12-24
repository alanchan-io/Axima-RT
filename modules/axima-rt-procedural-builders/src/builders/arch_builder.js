// Axima-RT 建築生成器：木構亭、懸浮樓梯、窗框、穿孔牆板（對應 AGENTS.md §10 builders）

import { Vec3, Mat4 } from '../core/math.js';
import { createBeveledBox, createHoledWall, mergeGeometries, transformGeometry } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';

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

/** beveledBox 的倒角半徑必須嚴格小於最短邊的一半，否則內縮面退化；此處明確夾住 */
function _bevelRadius(bevel, w, h, d) {
  return Math.min(bevel, 0.45 * 0.5 * Math.min(w, h, d));
}

// ---------- createPavilion ----------

/**
 * 木構亭：混凝土基座（頂面 y=0）+ 4 柱（y=0..height）+ 柱間木樑（頂面 y=height）
 * + 屋頂板（底面 y=height，四向 overhang 外伸）+ 柱距內木地板條。
 */
export function createPavilion(options = {}) {
  const p = _opts(options, 'createPavilion');
  const {
    width = 3.2, depth = 2.6, height = 2.4, slabThickness = 0.14, roofThickness = 0.16,
    columnSize = 0.18, beamSize = 0.14, columnMargin = 0.2, overhang = 0.4,
    bevel = 0.012, bevelSegments = 3,
    floorMaterial = null, columnMaterial = null, beamMaterial = null, roofMaterial = null,
    floorSegments = 1,
  } = p;
  const W = _pos(width, 'createPavilion width');
  const D = _pos(depth, 'createPavilion depth');
  const H = _pos(height, 'createPavilion height');
  const slabT = _pos(slabThickness, 'createPavilion slabThickness');
  const roofT = _pos(roofThickness, 'createPavilion roofThickness');
  const colS = _pos(columnSize, 'createPavilion columnSize');
  const beamS = _pos(beamSize, 'createPavilion beamSize');
  const colMargin = _nonNeg(columnMargin, 'createPavilion columnMargin');
  const roofOverhang = _nonNeg(overhang, 'createPavilion overhang');
  const bev = _nonNeg(bevel, 'createPavilion bevel');
  const bevSeg = _int(bevelSegments, 'createPavilion bevelSegments', 1);
  const floorBands = _int(floorSegments, 'createPavilion floorSegments', 0);
  const floorMat = _optMaterial(floorMaterial, 'createPavilion floorMaterial');
  const columnMat = _optMaterial(columnMaterial, 'createPavilion columnMaterial');
  const beamMat = _optMaterial(beamMaterial, 'createPavilion beamMaterial');
  const roofMat = _optMaterial(roofMaterial, 'createPavilion roofMaterial');

  const minHalf = Math.min(W, D) / 2;
  if (!(colMargin < minHalf - colS / 2)) {
    throw new Error(`Axima-RT: createPavilion columnMargin (${colMargin}) must be < min(width, depth)/2 - columnSize/2 (${minHalf - colS / 2})`);
  }
  if (!(colMargin + colS < minHalf)) {
    throw new Error(`Axima-RT: createPavilion columnMargin (${colMargin}) + columnSize (${colS}) must be < min(width, depth)/2 (${minHalf})`);
  }
  if (!(beamS < H)) {
    throw new Error(`Axima-RT: createPavilion beamSize (${beamS}) must be < height (${H})`);
  }

  const group = new Group('pavilion');
  const concrete = columnMat ?? Material.fromPreset('concrete');
  const defaultWood = Material.fromPreset('wood');
  const beamWood = beamMat ?? defaultWood;
  const roofWood = roofMat ?? defaultWood;
  const floorWood = floorMat ?? defaultWood;

  // 基座板：pivot bottom 幾何 y∈[0, slabT]，平移至 y∈[-slabT, 0]
  const slab = new Mesh(
    createBeveledBox({ width: W, height: slabT, depth: D, radius: _bevelRadius(bev, W, slabT, D), bevelSegments: bevSeg, pivot: 'bottom' }),
    concrete,
    { name: 'pavilion_slab' },
  );
  slab.position.set(0, -slabT, 0);
  group.add(slab);

  // 四柱：柱心距板緣 columnMargin + columnSize/2
  const colX = W / 2 - colMargin - colS / 2;
  const colZ = D / 2 - colMargin - colS / 2;
  const colRadius = _bevelRadius(bev, colS, H, colS);
  const cornerSigns = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const columnSockets = [];
  for (let i = 0; i < 4; i++) {
    const sx = cornerSigns[i][0];
    const sz = cornerSigns[i][1];
    const col = new Mesh(
      createBeveledBox({ width: colS, height: H, depth: colS, radius: colRadius, bevelSegments: bevSeg, pivot: 'bottom' }),
      concrete,
      { name: `pavilion_column_${i}` },
    );
    col.position.set(sx * colX, 0, sz * colZ);
    group.add(col);
    columnSockets.push({ name: `column_${i}_top`, position: new Vec3(sx * colX, H, sz * colZ) });
  }

  // 木樑：柱間淨距，頂面與柱頂齊平（y = H），屋頂板底面即座落於 y = H
  const innerHalfX = colX - colS / 2;
  const innerHalfZ = colZ - colS / 2;
  const beamY = H - beamS / 2;
  const beamDefs = [
    ['pavilion_beam_front', innerHalfX * 2, beamS, beamS, 0, beamY, colZ],
    ['pavilion_beam_back', innerHalfX * 2, beamS, beamS, 0, beamY, -colZ],
    ['pavilion_beam_left', beamS, beamS, innerHalfZ * 2, -colX, beamY, 0],
    ['pavilion_beam_right', beamS, beamS, innerHalfZ * 2, colX, beamY, 0],
  ];
  for (const [name, bw, bh, bd, bx, by, bz] of beamDefs) {
    const beam = new Mesh(
      createBeveledBox({ width: bw, height: bh, depth: bd, radius: _bevelRadius(bev, bw, bh, bd), bevelSegments: bevSeg, pivot: 'center' }),
      beamWood,
      { name },
    );
    beam.position.set(bx, by, bz);
    group.add(beam);
  }

  // 屋頂板：四向外伸 overhang，底面 y = H、頂面 y = H + roofT
  const roofW = W + 2 * roofOverhang;
  const roofD = D + 2 * roofOverhang;
  const roof = new Mesh(
    createBeveledBox({ width: roofW, height: roofT, depth: roofD, radius: _bevelRadius(bev, roofW, roofT, roofD), bevelSegments: bevSeg, pivot: 'center' }),
    roofWood,
    { name: 'pavilion_roof' },
  );
  roof.position.set(0, H + roofT / 2, 0);
  group.add(roof);

  // 木地板條：鋪在基座頂面（y∈[0, slatT]），X/Z 裁切於柱內側淨距；沿 Z 分成 floorSegments 段
  if (floorBands > 0) {
    const innerW = innerHalfX * 2;
    const innerD = innerHalfZ * 2;
    const jointGap = 0.01;
    const bandDepth = (innerD - (floorBands - 1) * jointGap) / floorBands;
    if (!(bandDepth > 0)) {
      throw new Error(`Axima-RT: createPavilion floorSegments (${floorBands}) too large for the inner depth (${innerD} m)`);
    }
    const slatGap = 0.012;
    const slatCount = Math.max(1, Math.round(innerW / 0.15));
    const slatW = (innerW - (slatCount - 1) * slatGap) / slatCount;
    if (!(slatW > 0)) throw new Error('Axima-RT: createPavilion failed to fit floor slats into the column footprint');
    const slatT = 0.03;
    const slatSegs = 1; // 細小地板條固定 1 段倒角，控制總三角數與建構時間
    const slatRadius = _bevelRadius(bev, slatW, slatT, bandDepth);
    let slatIndex = 0;
    for (let b = 0; b < floorBands; b++) {
      const zc = -innerHalfZ + bandDepth / 2 + b * (bandDepth + jointGap);
      for (let i = 0; i < slatCount; i++) {
        const xc = -innerHalfX + slatW / 2 + i * (slatW + slatGap);
        const slat = new Mesh(
          createBeveledBox({ width: slatW, height: slatT, depth: bandDepth, radius: slatRadius, bevelSegments: slatSegs, pivot: 'center' }),
          floorWood,
          { name: `pavilion_floor_${slatIndex++}` },
        );
        slat.position.set(xc, slatT / 2, zc);
        group.add(slat);
      }
    }
  }

  // 掛點：屋頂頂面中心 + 各柱頂
  group.addSocket('roof_center', new Vec3(0, H + roofT, 0));
  for (const s of columnSockets) group.addSocket(s.name, s.position);

  return group;
}

// ---------- createStaircase ----------

/** 懸浮樓梯：第 i 階頂面 y = (i+1)*rise、z ∈ [i*run, (i+1)*run]，合併為單一 Mesh */
export function createStaircase(options = {}) {
  const p = _opts(options, 'createStaircase');
  const {
    steps = 5, width = 1.0, rise = 0.16, run = 0.28, thickness = 0.08,
    bevel = 0.008, bevelSegments = 2, material = null,
  } = p;
  const n = _int(steps, 'createStaircase steps', 1);
  const W = _pos(width, 'createStaircase width');
  const R = _pos(rise, 'createStaircase rise');
  const L = _pos(run, 'createStaircase run');
  const T = _pos(thickness, 'createStaircase thickness');
  const bev = _nonNeg(bevel, 'createStaircase bevel');
  const bevSeg = _int(bevelSegments, 'createStaircase bevelSegments', 1);
  const mat = _optMaterial(material, 'createStaircase material') ?? Material.fromPreset('concrete');

  const radius = _bevelRadius(bev, W, T, L);
  const parts = [];
  const m = new Mat4();
  for (let i = 0; i < n; i++) {
    const box = createBeveledBox({ width: W, height: T, depth: L, radius, bevelSegments: bevSeg, pivot: 'center' });
    m.makeTranslation(0, (i + 1) * R - T / 2, (i + 0.5) * L);
    parts.push(transformGeometry(box, m));
  }
  const merged = mergeGeometries(parts);
  merged.name = 'staircase';
  return new Mesh(merged, mat, { name: 'staircase' });
}

// ---------- createWindowFrame ----------

/** 窗框：XY 平面（X=寬、Y=高、Z=深度置中）；合併外框 + 可選豎向 mullions + 玻璃薄片 */
export function createWindowFrame(options = {}) {
  const p = _opts(options, 'createWindowFrame');
  const {
    width = 1.0, height = 1.2, frameWidth = 0.05, frameDepth = 0.08,
    bevel = 0.004, bevelSegments = 2, mullions = 0,
    frameMaterial = null, glassMaterial = null, withGlass = true,
  } = p;
  const W = _pos(width, 'createWindowFrame width');
  const H = _pos(height, 'createWindowFrame height');
  const fw = _pos(frameWidth, 'createWindowFrame frameWidth');
  const fd = _pos(frameDepth, 'createWindowFrame frameDepth');
  const bev = _nonNeg(bevel, 'createWindowFrame bevel');
  const bevSeg = _int(bevelSegments, 'createWindowFrame bevelSegments', 1);
  const mullionCount = _int(mullions, 'createWindowFrame mullions', 0);
  const useGlass = _bool(withGlass, 'createWindowFrame withGlass');
  const frameMat = _optMaterial(frameMaterial, 'createWindowFrame frameMaterial') ?? Material.fromPreset('aluminum');
  const glassMat = _optMaterial(glassMaterial, 'createWindowFrame glassMaterial');

  if (!(W > 2 * fw)) throw new Error(`Axima-RT: createWindowFrame width (${W}) must be > 2 * frameWidth (${2 * fw})`);
  if (!(H > 2 * fw)) throw new Error(`Axima-RT: createWindowFrame height (${H}) must be > 2 * frameWidth (${2 * fw})`);

  const innerW = W - 2 * fw;
  const innerH = H - 2 * fw;
  const group = new Group('window_frame');

  // 框條：上下橫桿全寬、左右立桿夾在其中（對接不重疊）
  const bars = [
    [0, -H / 2 + fw / 2, W, fw, fd],
    [0, H / 2 - fw / 2, W, fw, fd],
    [-W / 2 + fw / 2, 0, fw, innerH, fd],
    [W / 2 - fw / 2, 0, fw, innerH, fd],
  ];
  for (let k = 1; k <= mullionCount; k++) {
    const xk = -innerW / 2 + (k * innerW) / (mullionCount + 1);
    bars.push([xk, 0, fw, innerH, fd]);
  }
  const parts = [];
  const m = new Mat4();
  for (const [cx, cy, bw, bh, bd] of bars) {
    const box = createBeveledBox({ width: bw, height: bh, depth: bd, radius: _bevelRadius(bev, bw, bh, bd), bevelSegments: bevSeg, pivot: 'center' });
    m.makeTranslation(cx, cy, 0);
    parts.push(transformGeometry(box, m));
  }
  const barsGeo = mergeGeometries(parts);
  barsGeo.name = 'window_frame_bars';
  group.add(new Mesh(barsGeo, frameMat, { name: 'window_frame_bars' }));

  if (useGlass) {
    const paneT = Math.min(0.006, fd * 0.3);
    const paneSegs = Math.min(bevSeg, 2);
    const pane = new Mesh(
      createBeveledBox({ width: innerW, height: innerH, depth: paneT, radius: Math.min(bev, paneT * 0.25), bevelSegments: paneSegs, pivot: 'center' }),
      glassMat ?? Material.fromPreset('glass', { thickness: paneT }),
      { name: 'window_frame_glass', castShadow: false },
    );
    group.add(pane);
  }

  return group;
}

// ---------- createWallPanel ----------

/** 穿孔牆板：包裝 createHoledWall，每個圓孔在 ±Z 兩面建立 hole_<i>_front / hole_<i>_back socket */
export function createWallPanel(options = {}) {
  const p = _opts(options, 'createWallPanel');
  const {
    width = 2.0, height = 2.4, thickness = 0.2, holes = [],
    bevel = 0.006, bevelSegments = 2, material = null,
  } = p;
  const W = _pos(width, 'createWallPanel width');
  const H = _pos(height, 'createWallPanel height');
  const T = _pos(thickness, 'createWallPanel thickness');
  const bev = _nonNeg(bevel, 'createWallPanel bevel');
  const bevSeg = _int(bevelSegments, 'createWallPanel bevelSegments', 1);
  if (!Array.isArray(holes)) throw new Error('Axima-RT: createWallPanel holes must be an array');
  const mat = _optMaterial(material, 'createWallPanel material') ?? Material.fromPreset('concrete');

  const geo = createHoledWall({ width: W, height: H, thickness: T, holes, bevel: bev, bevelSegments: bevSeg });
  geo.name = 'wall_panel';
  const mesh = new Mesh(geo, mat, { name: 'wall_panel' });

  for (let i = 0; i < holes.length; i++) {
    const hole = holes[i];
    if (!hole || typeof hole !== 'object') continue; // createHoledWall 已先行擲錯，此處僅防禦
    const isCircle = hole.shape === undefined && typeof hole.radius === 'number' && Number.isFinite(hole.radius);
    if (!isCircle) continue;
    const hx = hole.x === undefined ? 0 : hole.x;
    const hy = hole.y === undefined ? 0 : hole.y;
    mesh.addSocket(`hole_${i}_front`, new Vec3(hx, hy, T / 2));
    mesh.addSocket(`hole_${i}_back`, new Vec3(hx, hy, -T / 2));
  }

  return mesh;
}
