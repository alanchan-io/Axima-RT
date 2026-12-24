// Axima-RT 都市場景建構器：格構塔、樓宇、路燈（純 CPU；與 AGENTS.md §10 builders → city_builder.js 對應）

import { Vec3, Mat4, clamp } from '../core/math.js';
import { Geometry, createBeveledBox, createCylinder, createSphere, createSweep, createLathe, transformGeometry, mergeGeometries } from '../core/geometry.js';
import { Material, hasMaterialPreset } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';

// ---------- 參數驗證與通用助手 ----------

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

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`Axima-RT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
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

/** 驗證 materials 角色覆寫表；未知角色大聲失敗，null/undefined 值視為未提供 */
function _materialOverrides(value, allowedKeys, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`Axima-RT: ${label} must be an object mapping material roles to Material instances`);
  const out = {};
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`Axima-RT: ${label} unknown material role "${key}" (allowed: ${allowedKeys.join(', ')})`);
    const m = value[key];
    if (m === null || m === undefined) continue;
    if (!(m instanceof Material)) throw new Error(`Axima-RT: ${label}.${key} must be a Material instance`);
    out[key] = m;
  }
  return out;
}

/** 優先使用具名 preset；若該 preset 尚未註冊，退回等義的既有 preset 參數（兩者皆無則大聲失敗） */
function _preset(name, overrides, fallbackName = null, fallbackOverrides = null) {
  if (hasMaterialPreset(name)) return Material.fromPreset(name, overrides);
  if (fallbackName && hasMaterialPreset(fallbackName)) return Material.fromPreset(fallbackName, { ...fallbackOverrides, ...overrides });
  return Material.fromPreset(name, overrides);
}

/** 以平移矩陣轉換幾何（回傳新 Geometry） */
function _moved(geo, x, y, z) {
  return transformGeometry(geo, new Mat4().makeTranslation(x, y, z));
}

/** 垂直圓柱（中心位於 yCenter），可選端蓋 */
function _cylinderAt(radiusTop, radiusBottom, height, x, yCenter, z, radialSegments = 16, capTop = true, capBottom = true) {
  const geo = createCylinder({ radiusTop, radiusBottom, height, radialSegments, heightSegments: 1, capTop, capBottom });
  return _moved(geo, x, yCenter, z);
}

/** 底面對齊 baseY 的倒角盒（bevel 自動夾在尺寸內） */
function _boxAt(width, height, depth, x, baseY, z, bevel = 0.02, bevelSegments = 2) {
  const r = Math.min(bevel, 0.4 * 0.5 * Math.min(width, height, depth));
  const geo = createBeveledBox({ width, height, depth, radius: r, bevelSegments, segments: 1, pivot: 'bottom' });
  return _moved(geo, x, baseY, z);
}

// ---------- createLatticeTower ----------

const TOWER_BANDS = 8;
const TOWER_CORNERS = [[1, 1], [1, -1], [-1, -1], [-1, 1]];

/** 格構塔半寬輪廓：u∈[0,1] 由 baseHalf 凹曲收縮至 topHalf（skytree 較直、tokyo 較彎） */
function _towerHalfWidth(u, baseHalf, topHalf, style) {
  const exponent = style === 'skytree' ? 1.28 : 1.7;
  return topHalf + (baseHalf - topHalf) * Math.pow(1 - u, exponent);
}

function _towerLegRadius(u, legRadius) {
  return legRadius * (1 - 0.42 * u);
}

function _towerBraceRadius(u, braceRadius) {
  return braceRadius * (1 - 0.3 * u);
}

function _towerRingRadius(u, braceRadius) {
  return braceRadius * 1.15 * (1 - 0.2 * u);
}

/** 觀景台半徑：隨該高度塔寬縮放，且略突出格構角點 */
function _towerDeckRadius(u, baseHalf, topHalf, style, deckRadius) {
  const baseWidth = baseHalf * 2;
  const wU = _towerHalfWidth(u, baseHalf, topHalf, style);
  const widthRatio = (2 * wU) / baseWidth;
  return wU * 0.85 + deckRadius * widthRatio;
}

/**
 * 格構塔（東京鐵塔 / 晴空塔風格）：
 * - 4 條漸縮主腿沿凹曲輪廓 sweep（紅白或鋼白分段），每段水平環樑 + 四面 X 斜撐
 * - 內部核心筒（圓柱 + 檢修環）
 * - deckFloors 指定之觀景台（tokyo：多層圓盤 + 玻璃窗帶 + 欄杆；skytree：扁球觀景艙 + 玻璃帶）
 * - 頂部天線桅杆（多段漸縮 + 接環 + 平台/橫臂 + 尖端）
 * 子物件：tower_band_<b>、tower_core、tower_deck_<i>（含 _body/_glass）、tower_antenna。
 */
export function createLatticeTower(options = {}) {
  const p = _opts(options, 'createLatticeTower');
  const {
    height = 36, baseWidth = 7.5, topWidth = 1.8, segments = 16, legRadius = 0.22, braceRadius = 0.055,
    style = 'tokyo', deckFloors = [0.36, 0.62], deckRadius = 2.2, antennaHeight = 6, materials = null,
  } = p;
  const H = _pos(height, 'createLatticeTower height');
  const baseW = _pos(baseWidth, 'createLatticeTower baseWidth');
  const topW = _pos(topWidth, 'createLatticeTower topWidth');
  if (!(topW <= baseW)) throw new Error(`Axima-RT: createLatticeTower topWidth (${topW}) must be <= baseWidth (${baseW})`);
  const segs = _int(segments, 'createLatticeTower segments', 2, 128);
  const legR = _pos(legRadius, 'createLatticeTower legRadius');
  const braceR = _pos(braceRadius, 'createLatticeTower braceRadius');
  if (!(legR < baseW * 0.5)) throw new Error(`Axima-RT: createLatticeTower legRadius (${legR}) must be < baseWidth / 2 (${baseW * 0.5})`);
  if (style !== 'tokyo' && style !== 'skytree') throw new Error(`Axima-RT: createLatticeTower style must be "tokyo" or "skytree" (got "${style}")`);
  const dr = _pos(deckRadius, 'createLatticeTower deckRadius');
  const antH = _nonNeg(antennaHeight, 'createLatticeTower antennaHeight');
  if (!Array.isArray(deckFloors)) throw new Error('Axima-RT: createLatticeTower deckFloors must be an array of height fractions in (0, 1)');
  const deckFractions = [];
  for (let i = 0; i < deckFloors.length; i++) {
    const f = _num(deckFloors[i], `createLatticeTower deckFloors[${i}]`);
    if (!(f > 0 && f < 1)) throw new Error(`Axima-RT: createLatticeTower deckFloors[${i}] must be in (0, 1) (got ${f})`);
    if (i > 0 && !(f > deckFractions[i - 1])) throw new Error('Axima-RT: createLatticeTower deckFloors must be strictly increasing');
    deckFractions.push(f);
  }
  const matsIn = _materialOverrides(materials, ['red', 'white', 'deck', 'steel', 'glassBand', 'antenna', 'core'], 'createLatticeTower materials');

  const redMat = matsIn.red ?? _preset('vermilion', {}, 'carPaint', { name: 'vermilion', color: 0xc23b22, metallic: 0, roughness: 0.42, clearcoat: 0.25 });
  const whiteMat = matsIn.white ?? _preset('plaster', {}, null);
  const steelMat = matsIn.steel ?? Material.fromPreset('steel', { name: 'tower_steel', color: 0xc3c7cb, roughness: 0.34 });
  const deckMat = matsIn.deck ?? Material.fromPreset('brushedMetal', { name: 'tower_deck', color: 0xd2d4d6, roughness: 0.42, metallic: 0.6 });
  const glassMat = matsIn.glassBand ?? Material.fromPreset('glass', {
    name: 'tower_glass_band', color: 0xbcd8e6, roughness: 0.1, transmission: 0.82, thickness: 0.02,
    attenuationColor: 0x4a7f96, attenuationDistance: 1.6, doubleSided: false,
  });
  const antennaMat = matsIn.antenna ?? Material.fromPreset('steel', { name: 'tower_antenna', color: 0xdadcdf, roughness: 0.36 });
  const coreMat = matsIn.core ?? Material.fromPreset('concrete', { name: 'tower_core', color: 0x8d8b86, roughness: 0.72 });

  const bandMatFor = (b) => {
    if (style === 'tokyo') return b % 2 === 0 ? redMat : whiteMat;
    return b % 3 === 2 ? whiteMat : steelMat;
  };

  const baseHalf = baseW / 2;
  const topHalf = topW / 2;
  const hw = (u) => _towerHalfWidth(u, baseHalf, topHalf, style);
  const group = new Group('lattice_tower');

  // ----- 格構本體：依 8 個高度帶分桶，每帶合併為單一 Mesh（紅白/鋼白交替） -----
  const bandGeos = [];
  for (let b = 0; b < TOWER_BANDS; b++) bandGeos.push([]);

  // 主腿：每帶 4 條漸縮 sweep（相鄰帶重疊一小段避免接縫）
  const legSub = 4;
  const uOverlap = 0.04 / TOWER_BANDS;
  const bandThickY = H / TOWER_BANDS;
  const curveExp = style === 'skytree' ? 1.28 : 1.7;
  const baseSlope = ((baseHalf - topHalf) * curveExp) / H; // 基部輪廓斜率 |dx/dy|
  const legStartY = Math.min(bandThickY * 0.5, legR * baseSlope * 1.05 + 0.01);
  for (let b = 0; b < TOWER_BANDS; b++) {
    const u0 = b / TOWER_BANDS;
    const u1 = (b + 1) / TOWER_BANDS;
    const lo = b === 0 ? legStartY / H : u0 - uOverlap;
    const hi = b === TOWER_BANDS - 1 ? 1 : u1 + uOverlap;
    for (let ci = 0; ci < 4; ci++) {
      const cx = TOWER_CORNERS[ci][0], cz = TOWER_CORNERS[ci][1];
      const path = [];
      const radii = [];
      for (let i = 0; i <= legSub; i++) {
        const u = lo + (hi - lo) * (i / legSub);
        const w = hw(u);
        path.push(new Vec3(cx * w, u * H, cz * w));
        radii.push(_towerLegRadius(u, legR));
      }
      bandGeos[b].push(createSweep({ path, radius: radii, radialSegments: 10, capStart: true, capEnd: true }));
    }
  }
  // 基腳：4 個混凝土墩座（併入 band 0）
  const footingW = Math.min(Math.max(legR * 5, 0.4), baseW * 0.4);
  const footingH = Math.min(0.6, Math.max(0.15, H * 0.015));
  for (let ci = 0; ci < 4; ci++) {
    bandGeos[0].push(_boxAt(footingW, footingH, footingW, TOWER_CORNERS[ci][0] * baseHalf, 0, TOWER_CORNERS[ci][1] * baseHalf, Math.min(0.06, footingW * 0.12), 2));
  }
  // 每節點水平環樑：4 面各一（端點埋入主腿，免端蓋）；底部環抬高自身半徑使管底恰貼 y=0
  for (let k = 0; k <= segs; k++) {
    const u = k / segs;
    const w = hw(u);
    const rr = _towerRingRadius(u, braceR);
    const y = k === 0 ? rr : u * H;
    const b = Math.min(TOWER_BANDS - 1, Math.floor(u * TOWER_BANDS + 1e-9));
    for (let ci = 0; ci < 4; ci++) {
      const c0 = TOWER_CORNERS[ci], c1 = TOWER_CORNERS[(ci + 1) % 4];
      const a = new Vec3(c0[0] * w, y, c0[1] * w);
      const e = new Vec3(c1[0] * w, y, c1[1] * w);
      bandGeos[b].push(createSweep({ path: [a, e], radius: rr, radialSegments: 6, capStart: false, capEnd: false }));
    }
  }
  // 每節段四面 X 斜撐（依節段中點歸屬高度帶）
  for (let k = 0; k < segs; k++) {
    const r0 = _towerBraceRadius(k / segs, braceR);
    const r1 = _towerBraceRadius((k + 1) / segs, braceR);
    // 最底節段的下端點抬高 r0，避免斜撐管截面突出地面以下
    const y0 = k === 0 ? r0 : (k / segs) * H;
    const u0 = y0 / H;
    const u1 = (k + 1) / segs;
    const y1 = u1 * H;
    const w0 = hw(u0), w1 = hw(u1);
    const b = Math.min(TOWER_BANDS - 1, Math.floor((k + 0.5) * TOWER_BANDS / segs));
    for (let ci = 0; ci < 4; ci++) {
      const c0 = TOWER_CORNERS[ci], c1 = TOWER_CORNERS[(ci + 1) % 4];
      const l0 = new Vec3(c0[0] * w0, y0, c0[1] * w0);
      const l1 = new Vec3(c1[0] * w0, y0, c1[1] * w0);
      const uA = new Vec3(c0[0] * w1, y1, c0[1] * w1);
      const uB = new Vec3(c1[0] * w1, y1, c1[1] * w1);
      bandGeos[b].push(createSweep({ path: [l0, uB], radius: [r0, r1], radialSegments: 6, capStart: false, capEnd: false }));
      bandGeos[b].push(createSweep({ path: [l1, uA], radius: [r0, r1], radialSegments: 6, capStart: false, capEnd: false }));
    }
  }
  for (let b = 0; b < TOWER_BANDS; b++) {
    const geo = mergeGeometries(bandGeos[b]);
    if (b === 0) {
      // 保證塔基不低於 y=0（極矮胖比例時斜撐管截面可能微幅下探）
      let clamped = false;
      for (let i = 1; i < geo.positions.length; i += 3) {
        if (geo.positions[i] < 0) { geo.positions[i] = 0; clamped = true; }
      }
      if (clamped) { geo.bounds = null; geo.computeBounds(); }
    }
    geo.name = `tower_band_${b}`;
    group.add(new Mesh(geo, bandMatFor(b), { name: `tower_band_${b}` }));
  }

  // ----- 核心筒（漸縮圓柱 + 三道檢修環） -----
  const coreR = Math.min(topHalf * 0.58, baseHalf * 0.2);
  const coreH = H * 0.98;
  const coreGeos = [_cylinderAt(coreR, coreR * 1.35, coreH, 0, coreH / 2, 0, 16, true, true)];
  for (const frac of [0.25, 0.5, 0.75]) {
    const y = frac * coreH;
    const rHere = coreR * (1.35 - 0.35 * frac);
    coreGeos.push(_cylinderAt(rHere * 1.24, rHere * 1.24, Math.min(0.18, H * 0.008), 0, y, 0, 16, true, true));
  }
  const coreGeo = mergeGeometries(coreGeos);
  coreGeo.name = 'tower_core';
  group.add(new Mesh(coreGeo, coreMat, { name: 'tower_core' }));

  // ----- 觀景台 / 觀景艙 -----
  const deckHeights = [];
  const maxDiscH = clamp(H * 0.032, 0.4, 1.25);
  const railH = clamp(H * 0.012, 0.28, 0.55);
  const railT = Math.max(0.018, braceR * 0.55);
  for (let i = 0; i < deckFractions.length; i++) {
    const u = deckFractions[i];
    const yD = u * H;
    deckHeights.push(yD);
    const R = _towerDeckRadius(u, baseHalf, topHalf, style, dr);
    const deckGroup = new Group(`tower_deck_${i}`);

    if (style === 'tokyo') {
      const dh = Math.min(maxDiscH, yD * 0.8, (H - yD) * 0.8);
      const bodyGeos = [
        // 下方支撐頸 + 底盤
        _cylinderAt(R * 0.8, R * 0.86, dh * 0.22, 0, yD - dh * 0.36, 0, 24, true, true),
        _cylinderAt(R * 0.96, R * 0.96, dh * 0.08, 0, yD - dh * 0.29, 0, 24, true, true),
        // 主樓層 + 上層退台 + 屋簷板 + 頂帽
        _cylinderAt(R, R, dh * 0.5, 0, yD, 0, 24, true, true),
        _cylinderAt(R * 0.62, R * 0.68, dh * 0.32, 0, yD + dh * 0.42, 0, 24, true, true),
        _cylinderAt(R * 1.06, R * 1.08, dh * 0.12, 0, yD + dh * 0.65, 0, 24, true, true),
        _cylinderAt(R * 0.32, R * 0.38, dh * 0.2, 0, yD + dh * 0.81, 0, 20, true, true),
      ];
      // 屋頂欄杆：兩道閉合環 + 16 立柱
      const roofTop = yD + dh * 0.71;
      const railR = R * 1.03;
      const ringPts = (y) => {
        const pts = [];
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          pts.push(new Vec3(railR * Math.cos(a), y, railR * Math.sin(a)));
        }
        return pts;
      };
      bodyGeos.push(createSweep({ path: ringPts(roofTop + railH * 0.55), radius: railT, radialSegments: 6, closed: true, capStart: false, capEnd: false }));
      bodyGeos.push(createSweep({ path: ringPts(roofTop + railH), radius: railT, radialSegments: 6, closed: true, capStart: false, capEnd: false }));
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        bodyGeos.push(_cylinderAt(railT, railT, railH, railR * Math.cos(a), roofTop + railH / 2 - 0.01, railR * Math.sin(a), 5, true, false));
      }
      const bodyGeo = mergeGeometries(bodyGeos);
      bodyGeo.name = `tower_deck_${i}_body`;
      deckGroup.add(new Mesh(bodyGeo, deckMat, { name: `tower_deck_${i}_body` }));
      // 玻璃窗帶（略突出主樓層外壁）
      const glassGeo = _cylinderAt(R * 1.014, R * 1.014, dh * 0.28, 0, yD, 0, 24, true, true);
      glassGeo.name = `tower_deck_${i}_glass`;
      deckGroup.add(new Mesh(glassGeo, glassMat, { name: `tower_deck_${i}_glass`, castShadow: false }));
    } else {
      // skytree：扁球觀景艙 + 玻璃腰帶 + 頂帽 + 底部承接環
      const podR = Math.min(R * 0.95, yD * 1.2);
      const halfH = podR * 0.4;
      const capH = Math.max(0.1, podR * 0.07);
      const collarH = Math.max(0.25, podR * 0.32);
      const sphere = createSphere({ radius: podR, widthSegments: 28, heightSegments: 14 });
      const sphereGeo = transformGeometry(sphere, new Mat4().makeTranslation(0, yD, 0).multiply(new Mat4().makeScale(1, 0.4, 1)));
      const bodyGeos = [
        sphereGeo,
        _cylinderAt(podR * 0.42, podR * 0.5, capH, 0, yD + halfH - capH * 0.5, 0, 20, true, true),
        _cylinderAt(podR * 0.56, podR * 0.46, collarH, 0, yD - halfH - collarH * 0.5 + podR * 0.05, 0, 20, true, true),
      ];
      const bodyGeo = mergeGeometries(bodyGeos);
      bodyGeo.name = `tower_deck_${i}_body`;
      deckGroup.add(new Mesh(bodyGeo, deckMat, { name: `tower_deck_${i}_body` }));
      const bandR = podR * 1.012;
      const glassGeo = _cylinderAt(bandR, bandR, halfH * 0.74, 0, yD, 0, 28, true, true);
      glassGeo.name = `tower_deck_${i}_glass`;
      deckGroup.add(new Mesh(glassGeo, glassMat, { name: `tower_deck_${i}_glass`, castShadow: false }));
    }
    group.add(deckGroup);
  }

  // ----- 天線桅杆 -----
  if (antH > 0) {
    const eff = antH * (style === 'skytree' ? 1.65 : 1.0);
    const yBase = H;
    const yTop = H + eff;
    const yA = yBase + eff * 0.34;
    const yB = yBase + eff * 0.66;
    const yC = yBase + eff * 0.88;
    const mastR = Math.max(0.06, topW * 0.09);
    const collarH = Math.max(0.05, Math.min(0.16, eff * 0.02));
    const aGeos = [
      _cylinderAt(mastR * 1.05, mastR * 1.55, yA - yBase, 0, (yBase + yA) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 1.35, mastR * 1.35, collarH, 0, yA, 0, 16, true, true),
      _cylinderAt(mastR * 0.62, mastR * 1.0, yB - yA, 0, (yA + yB) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 0.86, mastR * 0.86, collarH * 0.85, 0, yB, 0, 16, true, true),
      _cylinderAt(mastR * 0.3, mastR * 0.58, yC - yB, 0, (yB + yC) / 2, 0, 12, true, true),
      _cylinderAt(mastR * 0.6, mastR * 0.6, collarH * 0.7, 0, yC, 0, 16, true, true),
      // 尖端錐體（頂點恰在 yTop）
      _cylinderAt(0, mastR * 0.28, yTop - yC, 0, (yC + yTop) / 2, 0, 10, false, true),
    ];
    const bar = (len, y, angle) => {
      const c = Math.cos(angle), s = Math.sin(angle);
      return createSweep({ path: [new Vec3(-len * c, y, -len * s), new Vec3(len * c, y, len * s)], radius: mastR * 0.14, radialSegments: 6, capStart: true, capEnd: true });
    };
    if (style === 'tokyo') {
      aGeos.push(_cylinderAt(mastR * 2.1, mastR * 2.1, Math.max(0.07, eff * 0.012), 0, yB, 0, 16, true, true));
      aGeos.push(bar(mastR * 2.6, yBase + eff * 0.46, 0), bar(mastR * 2.6, yBase + eff * 0.46, Math.PI / 2));
      aGeos.push(bar(mastR * 2.0, yBase + eff * 0.57, 0), bar(mastR * 2.0, yBase + eff * 0.57, Math.PI / 2));
      aGeos.push(bar(mastR * 1.4, yBase + eff * 0.76, 0), bar(mastR * 1.4, yBase + eff * 0.76, Math.PI / 2));
    } else {
      const platY = yBase + eff * 0.64;
      aGeos.push(_cylinderAt(mastR * 3.0, mastR * 3.0, Math.max(0.07, eff * 0.012), 0, platY, 0, 20, true, true));
      aGeos.push(_cylinderAt(mastR * 1.9, mastR * 1.9, Math.max(0.06, eff * 0.01), 0, yBase + eff * 0.8, 0, 20, true, true));
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        const len = mastR * 2.9;
        aGeos.push(createSweep({ path: [new Vec3(0, platY, 0), new Vec3(len * Math.cos(a), platY, len * Math.sin(a))], radius: mastR * 0.12, radialSegments: 6, capStart: false, capEnd: false }));
      }
    }
    const antennaGeo = mergeGeometries(aGeos);
    antennaGeo.name = 'tower_antenna';
    group.add(new Mesh(antennaGeo, antennaMat, { name: 'tower_antenna' }));
  }

  group.userData = { height: H, segments: segs, deckHeights };
  return group;
}

// ---------- createBuildingBlock ----------

const BUILDING_STYLES = ['office', 'apartment', 'shop'];
const WINDOW_FACES = [
  { nx: 0, nz: 1, rx: 1, rz: 0, lenKey: 'w' },
  { nx: 0, nz: -1, rx: -1, rz: 0, lenKey: 'w' },
  { nx: 1, nz: 0, rx: 0, rz: -1, lenKey: 'd' },
  { nx: -1, nz: 0, rx: 0, rz: 1, lenKey: 'd' },
];

/** 追加一面朝外窗格四邊形（right × up = normal 確保纏繞正確） */
function _pushWindowQuad(P, N, U, I, cx, cy, cz, rx, rz, nx, nz, halfW, halfH) {
  const base = P.length / 3;
  // corners: (u=-,v=-), (u=+,v=-), (u=+,v=+), (u=-,v=+)
  const sx = halfW * rx, sz = halfW * rz;
  P.push(cx - sx, cy - halfH, cz - sz);
  P.push(cx + sx, cy - halfH, cz + sz);
  P.push(cx + sx, cy + halfH, cz + sz);
  P.push(cx - sx, cy + halfH, cz - sz);
  for (let k = 0; k < 4; k++) N.push(nx, 0, nz);
  U.push(0, 0, 1, 0, 1, 1, 0, 1);
  I.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * 樓宇街區塊：
 * - building_body：倒角主體盒（pivot bottom，y∈[0,height]）
 * - building_ledges：基座、每層線腳、頂部簷口（薄板外凸 ledge）
 * - building_windows：四面逐層逐開間外貼窗格（合併單一幾何；預設深色玻璃）
 * - building_roof_details：女兒牆（parapet）+ style 對應設備（rooftop=false 時省略）
 */
export function createBuildingBlock(options = {}) {
  const p = _opts(options, 'createBuildingBlock');
  const {
    width = 8, depth = 8, height = 22, floors = 8, floorHeight = null, style = 'office',
    facadeMaterial = null, windowMaterial = null, ledge = 0.12, parapet = 0.5,
    rooftop = true, windowMargin = 0.18, windowHeight = 0.55,
  } = p;
  const W = _pos(width, 'createBuildingBlock width');
  const D = _pos(depth, 'createBuildingBlock depth');
  const hIn = _pos(height, 'createBuildingBlock height');
  const F = _int(floors, 'createBuildingBlock floors', 1, 200);
  if (style !== 'office' && style !== 'apartment' && style !== 'shop') {
    throw new Error(`Axima-RT: createBuildingBlock style must be one of ${BUILDING_STYLES.join(', ')} (got "${style}")`);
  }
  // floorHeight 可選：提供時總高 = floors × floorHeight；未提供則均分 height
  let floorH;
  let H;
  if (floorHeight === null || floorHeight === undefined) {
    floorH = hIn / F;
    H = hIn;
  } else {
    floorH = _pos(floorHeight, 'createBuildingBlock floorHeight');
    H = floorH * F;
  }
  const l = _nonNeg(ledge, 'createBuildingBlock ledge');
  if (!(l < Math.min(W, D) * 0.45)) throw new Error(`Axima-RT: createBuildingBlock ledge (${l}) must be < 0.45 * min(width, depth) (${Math.min(W, D) * 0.45})`);
  const par = _nonNeg(parapet, 'createBuildingBlock parapet');
  const useRoof = _bool(rooftop, 'createBuildingBlock rooftop');
  const wm = _num(windowMargin, 'createBuildingBlock windowMargin');
  if (!(wm >= 0 && wm < 0.45)) throw new Error(`Axima-RT: createBuildingBlock windowMargin (${wm}) must be in [0, 0.45)`);
  const wh = _num(windowHeight, 'createBuildingBlock windowHeight');
  if (!(wh > 0 && wh <= 0.95)) throw new Error(`Axima-RT: createBuildingBlock windowHeight (${wh}) must be in (0, 0.95]`);
  const facMatIn = _optMaterial(facadeMaterial, 'createBuildingBlock facadeMaterial');
  const winMatIn = _optMaterial(windowMaterial, 'createBuildingBlock windowMaterial');

  const facMat = facMatIn ?? (style === 'office'
    ? Material.fromPreset('concrete', { name: 'building_facade', color: 0x9e9d98, roughness: 0.8 })
    : style === 'apartment'
      ? Material.fromPreset('plaster', { name: 'building_facade', color: 0xe4dfd4, roughness: 0.88 })
      : _preset('brick', { name: 'building_facade' }, 'plaster', { name: 'building_facade', color: 0x8d5241, roughness: 0.86 }));
  const winMat = winMatIn ?? Material.fromPreset('glass', {
    name: 'building_window', color: 0x16202b, roughness: 0.07, metallic: 0.15,
    transmission: 0, thickness: 0, clearcoat: 0.9, clearcoatRoughness: 0.05,
    procedural: 'none', microBump: 0, scratches: 0, dirt: 0.04, doubleSided: false, castShadow: false,
  });

  const group = new Group('building');

  // ----- 主體 -----
  const bodyBevel = Math.min(0.035, 0.08 * Math.min(W, D, H));
  const bodyGeo = createBeveledBox({ width: W, height: H, depth: D, radius: bodyBevel, bevelSegments: 2, segments: 1, pivot: 'bottom' });
  bodyGeo.name = 'building_body';
  group.add(new Mesh(bodyGeo, facMat, { name: 'building_body' }));

  // ----- 層間線腳 / 基座 / 簷口 -----
  if (l > 0) {
    const lGeos = [];
    const bandH = clamp(floorH * 0.045, 0.05, 0.16);
    const addBand = (yCenter, hBand, grow) => {
      const bw = W + 2 * grow;
      const bd = D + 2 * grow;
      const rb = Math.min(0.025, grow * 0.4);
      const g = createBeveledBox({ width: bw, height: hBand, depth: bd, radius: rb, bevelSegments: 1, segments: 1, pivot: 'bottom' });
      lGeos.push(_moved(g, 0, yCenter - hBand / 2, 0));
    };
    const plinthH = Math.min(bandH * 1.6, floorH * 0.1, H * 0.05);
    addBand(plinthH / 2, plinthH, l * 1.35);
    for (let f = 1; f < F; f++) addBand(f * floorH, bandH, l);
    addBand(H - bandH / 2, bandH, l * 1.25);
    const ledgeGeo = mergeGeometries(lGeos);
    ledgeGeo.name = 'building_ledges';
    group.add(new Mesh(ledgeGeo, facMat, { name: 'building_ledges' }));
  }

  // ----- 窗格（四面、逐層逐開間） -----
  const P = [], N = [], U = [], I = [];
  const winH = wh * floorH;
  const winOffset = 0.02;
  const targetBay = style === 'shop' ? 2.1 : style === 'apartment' ? 2.2 : 1.9;
  for (const face of WINDOW_FACES) {
    const len = face.lenKey === 'w' ? W : D;
    const edgeMargin = Math.min(clamp(len * 0.055, 0.15, 0.8), len * 0.2);
    const usable = Math.max(len - 2 * edgeMargin, len * 0.2);
    const bayCount = Math.max(1, Math.round(usable / targetBay));
    const bayW = usable / bayCount;
    const winW = bayW * (1 - 2 * wm);
    const nx = face.nx, nz = face.nz;
    const offX = nx * (W / 2 + winOffset);
    const offZ = nz * (D / 2 + winOffset);
    for (let f = 0; f < F; f++) {
      const yc = f * floorH + floorH * 0.5;
      for (let b = 0; b < bayCount; b++) {
        const u = -usable / 2 + (b + 0.5) * bayW;
        _pushWindowQuad(P, N, U, I, offX + face.rx * u, yc, offZ + face.rz * u, face.rx, face.rz, nx, nz, winW / 2, winH / 2);
      }
    }
  }
  const winGeo = new Geometry({ positions: P, normals: N, uvs: U, indices: I, name: 'building_windows' });
  winGeo.ensureAttributes();
  winGeo.computeBounds();
  group.add(new Mesh(winGeo, winMat, { name: 'building_windows', castShadow: false }));

  // ----- 屋頂女兒牆與設備 -----
  if (useRoof) {
    const rGeos = [];
    const wallT = Math.min(clamp(Math.min(W, D) * 0.03, 0.1, 0.25), Math.min(W, D) * 0.25);
    if (par > 0) {
      const wallBevel = Math.min(0.02, wallT * 0.2);
      // 前後牆全寬、左右牆夾在兩者之間（角點不重疊）
      rGeos.push(_boxAt(W, par, wallT, 0, H, D / 2 - wallT / 2, wallBevel, 1));
      rGeos.push(_boxAt(W, par, wallT, 0, H, -(D / 2 - wallT / 2), wallBevel, 1));
      rGeos.push(_boxAt(wallT, par, D - 2 * wallT, W / 2 - wallT / 2, H, 0, wallBevel, 1));
      rGeos.push(_boxAt(wallT, par, D - 2 * wallT, -(W / 2 - wallT / 2), H, 0, wallBevel, 1));
    }
    const innerW = Math.max(W - 2 * wallT - 0.2, W * 0.3);
    const innerD = Math.max(D - 2 * wallT - 0.2, D * 0.3);
    if (style === 'office') {
      const hvacH = clamp(H * 0.05, 0.5, 1.3);
      rGeos.push(_boxAt(innerW * 0.34, hvacH, innerD * 0.28, -innerW * 0.2, H, innerD * 0.16, 0.025, 2));
      rGeos.push(_boxAt(innerW * 0.26, hvacH * 0.8, innerD * 0.24, innerW * 0.22, H, -innerD * 0.18, 0.025, 2));
      const ventR = Math.min(innerW * 0.08, 0.45);
      const ventH = hvacH * 0.7;
      rGeos.push(_cylinderAt(ventR, ventR, ventH, innerW * 0.28, H + ventH / 2, innerD * 0.24, 14, true, true));
    } else if (style === 'apartment') {
      const baseHt = Math.min(0.25, Math.max(0.05, H * 0.02));
      const tankR = Math.min(innerW * 0.15, innerD * 0.15, 1.1);
      const tankH = clamp(H * 0.11, 0.8, 2.2);
      const tx = innerW * 0.18, tz = -innerD * 0.14;
      rGeos.push(_boxAt(innerW * 0.36, baseHt, innerD * 0.36, tx, H, tz, 0.02, 1));
      rGeos.push(_cylinderAt(tankR, tankR, tankH, tx, H + baseHt + tankH / 2, tz, 16, true, true));
      const bulkH = clamp(H * 0.1, 0.7, 2.4);
      rGeos.push(_boxAt(innerW * 0.3, bulkH, innerD * 0.3, -innerW * 0.22, H, innerD * 0.14, 0.025, 2));
    } else {
      const acH = clamp(H * 0.04, 0.4, 0.9);
      rGeos.push(_boxAt(innerW * 0.26, acH, innerD * 0.22, -innerW * 0.25, H, -innerD * 0.16, 0.025, 2));
      // 屋頂招牌板（立於前側女兒牆上）
      const signW = innerW * 0.55;
      const signH = clamp(H * 0.055, 0.6, 1.3);
      const signD = Math.max(0.02, Math.min(wallT * 0.6, D * 0.25, 0.18));
      const signZ = D / 2 - Math.max(wallT, signD) / 2;
      rGeos.push(_boxAt(signW, signH, signD, 0, H + par, signZ, 0.02, 1));
    }
    const roofGeo = mergeGeometries(rGeos);
    roofGeo.name = 'building_roof_details';
    group.add(new Mesh(roofGeo, facMat, { name: 'building_roof_details' }));
  }

  group.userData = { width: W, depth: D, height: H, floors: F };
  return group;
}

// ---------- createStreetLamp ----------

/**
 * 路燈：裝飾底座 + 漸細燈桿（單一 lathe）、弧形燈臂（sweep，可選雙臂鏡像 + 支撐撐桿）、
 * 燈頭外殼（扁圓柱 + 下緣環）與下方發光透鏡（扁球）。headColor 預設為 sRGB hex 或線性 [r,g,b]。
 * 子物件：lamp_pole、lamp_arm_<i>、lamp_head_<i>、lamp_head_lens_<i>；userData.arms 為燈頭發光面中心。
 */
export function createStreetLamp(options = {}) {
  const p = _opts(options, 'createStreetLamp');
  const {
    height = 6.2, armLength = 1.5, doubleArm = true, poleRadius = 0.07,
    headColor = 0xfff2dc, headStrength = 40, materials = null,
  } = p;
  const H = _pos(height, 'createStreetLamp height');
  const AL = _pos(armLength, 'createStreetLamp armLength');
  const dbl = _bool(doubleArm, 'createStreetLamp doubleArm');
  const pr = _pos(poleRadius, 'createStreetLamp poleRadius');
  if (typeof headColor === 'number') {
    if (!Number.isInteger(headColor) || headColor < 0 || headColor > 0xffffff) {
      throw new Error('Axima-RT: createStreetLamp headColor must be a hex integer 0x000000..0xffffff or a linear [r,g,b] array');
    }
  } else if (Array.isArray(headColor) || (ArrayBuffer.isView(headColor) && !(headColor instanceof DataView))) {
    if (headColor.length < 3) throw new Error('Axima-RT: createStreetLamp headColor array needs 3 components');
    for (let i = 0; i < 3; i++) {
      const c = headColor[i];
      if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) throw new Error('Axima-RT: createStreetLamp headColor components must be finite numbers >= 0');
    }
  } else {
    throw new Error('Axima-RT: createStreetLamp headColor must be a hex integer or linear [r,g,b] array');
  }
  const hs = _nonNeg(headStrength, 'createStreetLamp headStrength');
  const matsIn = _materialOverrides(materials, ['pole', 'arm', 'housing', 'lens'], 'createStreetLamp materials');

  const poleMat = matsIn.pole ?? Material.fromPreset('steel', { name: 'lamp_pole', color: 0x33383e, roughness: 0.46, metallic: 0.85 });
  const armMat = matsIn.arm ?? poleMat;
  const housingMat = matsIn.housing ?? Material.fromPreset('steel', { name: 'lamp_housing', color: 0x24272b, roughness: 0.5, metallic: 0.8 });
  const lensMat = matsIn.lens ?? Material.fromPreset('emissive', { name: 'lamp_lens', color: 0x000000, emissive: headColor, emissiveStrength: hs, roughness: 0.42, castShadow: false });

  // 垂直佈局：燈桿頂 yTop → 弧形燈臂抬升 armRise 到臂端 → 燈頭外殼頂面恰在 y=height
  const armRise = Math.min(clamp(H * 0.09, 0.3, 0.9), H * 0.35);
  const headAllowance = Math.min(0.12, H * 0.06);
  const yTop = H - armRise - headAllowance;
  const baseH = Math.min(0.72, H * 0.12, yTop * 0.5);
  const headRadius = clamp(AL * 0.13, 0.12, 0.42);
  const housingH = clamp(headRadius * 0.7, 0.09, 0.24);

  // 燈桿 + 裝飾底座：單一 lathe（底部平底 → 多層線腳 → 漸細桿身 → 平頂）
  const poleProfile = [
    [0, 0],
    [pr * 3.1, 0],
    [pr * 3.1, baseH * 0.14],
    [pr * 2.8, baseH * 0.18],
    [pr * 2.35, baseH * 0.26],
    [pr * 2.1, baseH * 0.58],
    [pr * 1.65, baseH * 0.68],
    [pr * 1.42, baseH * 0.86],
    [pr * 1.12, baseH],
    [pr * 0.98, baseH + (yTop - baseH) * 0.04],
    [pr * 0.66, yTop],
    [0, yTop],
  ];
  const poleGeo = createLathe({ profile: poleProfile, segments: 16 });
  poleGeo.name = 'lamp_pole';
  const group = new Group('street_lamp');
  group.add(new Mesh(poleGeo, poleMat, { name: 'lamp_pole' }));

  const armSigns = dbl ? [1, -1] : [1];
  const arms = [];
  for (let i = 0; i < armSigns.length; i++) {
    const sign = armSigns[i];
    // 天鵝頸弧形燈臂：自桿頂垂直向上出發，平滑彎向外側、臂端水平
    const armSamples = 8;
    const armPts = [];
    const armRadii = [];
    for (let k = 0; k <= armSamples; k++) {
      const s = k / armSamples;
      const ang = s * Math.PI * 0.5;
      armPts.push(new Vec3(sign * AL * (1 - Math.cos(ang)), yTop + armRise * Math.sin(ang), 0));
      armRadii.push(pr * (0.8 - 0.4 * s));
    }
    // 支撐撐桿：由桿身斜上接到燈臂中段（二次貝茲取樣）
    const sB = 0.68;
    const angB = sB * Math.PI * 0.5;
    const bx = sign * AL * (1 - Math.cos(angB));
    const by = yTop + armRise * Math.sin(angB);
    const S = new Vec3(0, yTop - armRise * 0.8, 0);
    const C = new Vec3(sign * AL * 0.38, yTop - armRise * 0.05, 0);
    const E = new Vec3(bx, by, 0);
    const bracePts = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const w0 = (1 - t) * (1 - t), w1 = 2 * (1 - t) * t, w2 = t * t;
      bracePts.push(new Vec3(w0 * S.x + w1 * C.x + w2 * E.x, w0 * S.y + w1 * C.y + w2 * E.y, 0));
    }
    const armGeo = mergeGeometries([
      createSweep({ path: armPts, radius: armRadii, radialSegments: 8, capStart: true, capEnd: true }),
      createSweep({ path: bracePts, radius: pr * 0.38, radialSegments: 6, capStart: true, capEnd: true }),
    ]);
    armGeo.name = `lamp_arm_${i}`;
    group.add(new Mesh(armGeo, armMat, { name: `lamp_arm_${i}` }));

    // 燈頭：外殼（扁圓柱 + 下緣環）與下方發光透鏡
    const hx = sign * AL;
    const housingGeo = mergeGeometries([
      _cylinderAt(headRadius, headRadius * 1.08, housingH, hx, H - housingH / 2, 0, 16, true, true),
      _cylinderAt(headRadius * 1.14, headRadius * 1.14, housingH * 0.24, hx, H - housingH * 0.86, 0, 16, true, true),
    ]);
    housingGeo.name = `lamp_head_${i}`;
    group.add(new Mesh(housingGeo, housingMat, { name: `lamp_head_${i}` }));

    const lensR = headRadius * 0.86;
    const lensHalf = lensR * 0.55;
    const lensSphere = createSphere({ radius: lensR, widthSegments: 16, heightSegments: 8 });
    const lensGeo = transformGeometry(lensSphere, new Mat4().makeTranslation(hx, H - housingH + lensHalf * 0.2, 0).multiply(new Mat4().makeScale(1, 0.55, 1)));
    lensGeo.name = `lamp_head_lens_${i}`;
    group.add(new Mesh(lensGeo, lensMat, { name: `lamp_head_lens_${i}`, castShadow: false }));

    arms.push(new Vec3(hx, H - housingH, 0));
  }

  group.userData = { height: H, arms };
  return group;
}
