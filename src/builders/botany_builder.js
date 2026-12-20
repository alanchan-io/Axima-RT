// PrismRT 植物建構器：8 三角 3D 葉片、程序化分枝樹（樹皮 + 葉片/葉柄 GPU instancing）與葉叢
// 與 AGENTS.md §10 builders → botany_builder.js 對應

import { Vec3, Quat, Mat4, PRNG, computeNormals } from '../core/math.js';
import { Geometry, createSweep, createCylinder, mergeGeometries } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh, InstancedMesh } from '../core/scene.js';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const UP = new Vec3(0, 1, 0);
const MAX_TREE_LEAVES = 20000;
const MAX_CLUSTER_LEAVES = 5000;
const MAX_BARK_TRIANGLES = 80000;
const PETIOLE_SEGMENTS = 5;
const LEAF_MIN_SCALE = 0.75;
const LEAF_MAX_SCALE = 1.25;

// ---------- 參數驗證與通用助手 ----------

function _requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`PrismRT: ${label} expects an options object`);
}

function _num(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`PrismRT: ${label} must be a finite number`);
  return value;
}

function _pos(value, label) {
  const v = _num(value, label);
  if (!(v > 0)) throw new Error(`PrismRT: ${label} must be > 0`);
  return v;
}

function _nonNeg(value, label) {
  const v = _num(value, label);
  if (v < 0) throw new Error(`PrismRT: ${label} must be >= 0`);
  return v;
}

function _int(value, label, min, max = null) {
  if (!Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw new Error(`PrismRT: ${label} must be an integer ${max === null ? `>= ${min}` : `in [${min}, ${max}]`}`);
  }
  return value;
}

function _bool(value, label) {
  if (typeof value !== 'boolean') throw new Error(`PrismRT: ${label} must be a boolean`);
  return value;
}

function _ratio(value, label) {
  const v = _num(value, label);
  if (v < 0 || v > 1) throw new Error(`PrismRT: ${label} must be in [0, 1]`);
  return v;
}

function _unitInterval(value, label) {
  const v = _num(value, label);
  if (!(v > 0) || v > 1) throw new Error(`PrismRT: ${label} must be in (0, 1]`);
  return v;
}

/** undefined/null → null（呼叫端改用預設材質）；提供值時必須是 Material */
function _optionalMaterial(value, label) {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Material)) throw new Error(`PrismRT: ${label} must be a Material instance`);
  return value;
}

/** 接受 Vec3 或 [x, y, z]，回傳正規化後的新 Vec3（零向量大聲失敗） */
function _normalizeDirection(value, label) {
  let x, y, z;
  if (value instanceof Vec3) {
    x = value.x; y = value.y; z = value.z;
  } else if (Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView))) {
    if (value.length !== 3) throw new Error(`PrismRT: ${label} must have exactly 3 components`);
    x = value[0]; y = value[1]; z = value[2];
  } else if (value && typeof value === 'object' && 'x' in value && 'y' in value && 'z' in value) {
    x = value.x; y = value.y; z = value.z;
  } else {
    throw new Error(`PrismRT: ${label} must be a Vec3 or [x, y, z]`);
  }
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new Error(`PrismRT: ${label} must have finite numeric x, y, z`);
  }
  const l = Math.hypot(x, y, z);
  if (!(l > 1e-9)) throw new Error(`PrismRT: ${label} must be non-zero`);
  return new Vec3(x / l, y / l, z / l);
}

// ---------- createLeafGeometry ----------

const LEAF_ROW_T1 = Math.pow(0.5, 4 / 3); // ≈ 0.39685：寬度剖面極大位置（落在葉長 35–45%）
const LEAF_ROW_T2 = 0.74;

/**
 * 3D 葉片幾何（恰好 8 個三角形、9 個頂點）：
 * 葉柄基部在原點、葉長沿 +Y、葉寬沿 ±X、葉面法線大致 +Z。
 * 拓撲：基部列 → 最寬列 → 下段左右兩點 → 共用葉尖（主脈在 x=0，M0→M1→Tip）。
 * V 形折疊：z -= fold·|x|；縱向垂墜：z -= droop·length·(t² + 0.35·t⁴)（葉尖多捲一些）。
 */
export function createLeafGeometry(params = {}) {
  _requireObject(params, 'createLeafGeometry');
  const { length = 0.11, width = 0.055, fold = 0.22, droop = 0.18 } = params;
  const L = _pos(length, 'createLeafGeometry length');
  const W = _pos(width, 'createLeafGeometry width');
  const F = _nonNeg(fold, 'createLeafGeometry fold');
  const D = _nonNeg(droop, 'createLeafGeometry droop');

  // 披針形半寬剖面：t=0 窄（0.18 半寬），t=t1 最寬（恰為 1.0），t→1 收尖
  const halfWidth = (t) => 0.5 * W * (0.18 + 0.82 * Math.sin(Math.PI * Math.pow(t, 0.75)));
  const droopZ = (t) => -D * L * (t * t + 0.35 * t * t * t * t);

  const P = [], U = [];
  const pushVertex = (x, t, u) => {
    P.push(x, t * L, -F * Math.abs(x) + droopZ(t));
    U.push(u, t);
  };
  const h0 = halfWidth(0), h1 = halfWidth(LEAF_ROW_T1), h2 = halfWidth(LEAF_ROW_T2);
  // 0..2 基部列（左/主脈/右）、3..5 最寬列、6..7 下段左右、8 共用葉尖
  pushVertex(-h0, 0, 0); pushVertex(0, 0, 0.5); pushVertex(h0, 0, 1);
  pushVertex(-h1, LEAF_ROW_T1, 0); pushVertex(0, LEAF_ROW_T1, 0.5); pushVertex(h1, LEAF_ROW_T1, 1);
  pushVertex(-h2, LEAF_ROW_T2, 0); pushVertex(h2, LEAF_ROW_T2, 1);
  pushVertex(0, 1, 0.5);

  // 全部三角形 XY 投影為正（+Z 纏繞）、無重疊無退化：上半 4 個 + 下半外側 2 個 + 葉尖菱形 2 個
  const indices = new Uint32Array([
    0, 1, 4, 0, 4, 3, // 左半 基部→最寬
    1, 2, 5, 1, 5, 4, // 右半 基部→最寬
    3, 4, 6,          // 左下外側
    4, 5, 7,          // 右下外側
    4, 8, 6,          // 左葉尖
    4, 7, 8,          // 右葉尖
  ]);
  const positions = new Float32Array(P);
  const uvs = new Float32Array(U);
  // 平滑法線（面積加權）；XY 投影正向保證 nz > 0
  const normals = computeNormals(positions, indices);
  const g = new Geometry({ positions, normals, uvs, indices, name: 'leaf' });
  g.ensureAttributes();
  g.computeBounds();
  return g;
}

// ---------- 葉片/葉柄實例化助手 ----------

const _frameMat = new Mat4();

/**
 * 由 +Y 方向 yDir 與參考向量 refHint 建立右手正交基底（X × Y = Z）：
 * Z = normalize(refHint − (refHint·yDir)·yDir)，再繞 yDir 滾轉 roll；X = yDir × Z。
 * 基底寫入 _frameMat 並輸出四元數與（可選）X/Z 軸。
 */
function _makeFrame(yDir, refHint, roll, outQuat, outX, outZ) {
  const d = refHint.x * yDir.x + refHint.y * yDir.y + refHint.z * yDir.z;
  let zx = refHint.x - yDir.x * d;
  let zy = refHint.y - yDir.y * d;
  let zz = refHint.z - yDir.z * d;
  let zl = Math.hypot(zx, zy, zz);
  if (!(zl > 1e-8)) {
    // 退化：取 yDir × 參考軸
    const ax = Math.abs(yDir.y) < 0.9 ? 0 : 1;
    const ay = ax === 0 ? 1 : 0;
    zx = yDir.y * 0 - yDir.z * ay;
    zy = yDir.z * ax - yDir.x * 0;
    zz = yDir.x * ay - yDir.y * ax;
    zl = Math.hypot(zx, zy, zz);
    if (!(zl > 1e-8)) { zx = 0; zy = 0; zz = 1; zl = 1; } // 不會發生於單位 yDir，僅作數值保險
  }
  zx /= zl; zy /= zl; zz /= zl;
  let xx = yDir.y * zz - yDir.z * zy;
  let xy = yDir.z * zx - yDir.x * zz;
  let xz = yDir.x * zy - yDir.y * zx;
  if (roll !== 0) {
    // 繞 Y 軸滾轉：Z' = Z·cos + X·sin、X' = X·cos − Z·sin
    const c = Math.cos(roll), s = Math.sin(roll);
    const nzx = zx * c + xx * s, nzy = zy * c + xy * s, nzz = zz * c + xz * s;
    const nxx = xx * c - zx * s, nxy = xy * c - zy * s, nxz = xz * c - zz * s;
    zx = nzx; zy = nzy; zz = nzz; xx = nxx; xy = nxy; xz = nxz;
  }
  const e = _frameMat.elements;
  e[0] = xx; e[1] = xy; e[2] = xz; e[3] = 0;
  e[4] = yDir.x; e[5] = yDir.y; e[6] = yDir.z; e[7] = 0;
  e[8] = zx; e[9] = zy; e[10] = zz; e[11] = 0;
  e[12] = 0; e[13] = 0; e[14] = 0; e[15] = 1;
  outQuat.setFromRotationMatrix(_frameMat).normalize();
  if (outX) outX.set(xx, xy, xz);
  if (outZ) outZ.set(zx, zy, zz);
}

/** 以 dir 為軸建立垂直正交框（side、up 皆單位向量且垂直 dir） */
function _perpFrame(dir) {
  const ref = Math.abs(dir.y) > 0.92 ? new Vec3(1, 0, 0) : UP;
  const side = new Vec3().crossVectors(ref, dir).normalize();
  const up = new Vec3().crossVectors(dir, side).normalize();
  return { side, up };
}

/** 沿節點折線取樣（u ∈ [0,1]）：位置、單位切線、線性內插半徑 */
function _samplePolyline(node, u) {
  const path = node.path, radii = node.radii;
  const segs = path.length - 1;
  const f = Math.min(Math.max(u, 0), 1) * segs;
  const i = Math.min(Math.floor(f), segs - 1);
  const w = f - i;
  const a = path[i], b = path[i + 1];
  const tx = b.x - a.x, ty = b.y - a.y, tz = b.z - a.z;
  const tl = Math.hypot(tx, ty, tz);
  return {
    pos: new Vec3(a.x + tx * w, a.y + ty * w, a.z + tz * w),
    dir: new Vec3(tx / tl, ty / tl, tz / tl),
    radius: radii[i] + (radii[i + 1] - radii[i]) * w,
  };
}

// ---------- 逐葉 seed 分類（與 procedural.wgsl procLeaf 一致，f32 精度）----------

// procLeaf：h3 < 0.045 → 黃葉；否則 h1 < 0.45 → 暗橄欖內葉；其餘 → 亮綠外葉。
// 以下門檻在 shader 門檻內側留安全邊際，並避開 fract 0/1 接縫：種子越大，f32 乘積的 ULP 越粗
// （seed≈65536 時約 0.004），常數先轉 f32 或留 double 的實作可能在接縫處翻轉分類。
const SEED_HASH_K1 = 0.6180339887;
const SEED_HASH_K2 = 0.7548776662;
const SEED_HASH_K3 = 0.5698402910;
const YELLOW_H3_MIN = 0.008; // 避開 fract 接縫 0/1
const YELLOW_H3_MAX = 0.030; // shader < 0.045
const SAFE_H3_MIN = 0.06;    // shader 黃葉門檻 0.045 + 邊際
const SAFE_H3_MAX = 0.97;    // 避開 fract 接縫
const INNER_H1_MIN = 0.06;
const INNER_H1_MAX = 0.40;   // shader < 0.45
const BRIGHT_H1_MIN = 0.52;  // shader else（h1 ≥ 0.45）
const BRIGHT_H1_MAX = 0.96;  // 避開 fract 接縫

const _seedPools = { yellow: { list: [], next: 1 }, inner: { list: [], next: 1 }, bright: { list: [], next: 1 } };

function _fractF32(x) {
  const f = Math.fround(x);
  return f - Math.floor(f);
}

/** 與 WGSL 相同的 f32 乘法 + fract：fract(f32(seed) * f32(k)) */
function _seedHash(seed, k) {
  return _fractF32(Math.fround(seed) * Math.fround(k));
}

/** 回傳 'yellow' | 'inner' | 'bright'；落在安全邊際/接縫緩衝區者回 null（不採用） */
function _classifySeed(seed) {
  const h1 = _seedHash(seed, SEED_HASH_K1);
  const h3 = _seedHash(seed, SEED_HASH_K3);
  if (h3 >= YELLOW_H3_MIN && h3 < YELLOW_H3_MAX) return 'yellow';
  if (h3 < SAFE_H3_MIN || h3 > SAFE_H3_MAX) return null;
  if (h1 >= INNER_H1_MIN && h1 < INNER_H1_MAX) return 'inner';
  if (h1 > BRIGHT_H1_MIN && h1 < BRIGHT_H1_MAX) return 'bright';
  return null;
}

/** 自 1 起搜尋並快取各類別唯一 seed；回傳清單（至少 count 個元素，取前 count 個使用） */
function _seedPool(kind, count) {
  const entry = _seedPools[kind];
  while (entry.list.length < count) {
    const seed = entry.next++;
    if (seed > 0x7fffffff) throw new Error(`PrismRT: seed pool "${kind}" exhausted`); // 實務上不可能（≤ 20000 片葉）
    if (_classifySeed(seed) === kind) entry.list.push(seed);
  }
  return entry.list;
}

/**
 * 依曝光分數（高→低）分配葉片 seed：最受光者亮綠、其後內層暗橄欖、最低者黃葉。
 * 同分以原始索引決勝，確保決定性。
 */
function _assignSeeds(leaves, scores, innerRatio, yellowRatio) {
  const n = scores.length;
  const yellowCount = Math.round(n * yellowRatio);
  let innerCount = Math.round(n * innerRatio);
  if (yellowCount + innerCount > n) innerCount = n - yellowCount; // 僅在比例和恰為 1 的四捨五入邊界發生
  const brightCount = n - yellowCount - innerCount;
  const order = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => (scores[b] - scores[a]) || (a - b));
  const brightPool = _seedPool('bright', brightCount);
  const innerPool = _seedPool('inner', innerCount);
  const yellowPool = _seedPool('yellow', yellowCount);
  const seeds = new Array(n);
  for (let r = 0; r < n; r++) {
    const idx = order[r];
    if (r < brightCount) seeds[idx] = brightPool[r];
    else if (r < brightCount + innerCount) seeds[idx] = innerPool[r - brightCount];
    else seeds[idx] = yellowPool[r - brightCount - innerCount];
  }
  leaves.setSeeds(seeds);
  return seeds;
}

function _defaultPetioleMaterial() {
  return Material.fromPreset('wood', { color: 0x4d6b2f, roughness: 0.7, procedural: 'none' });
}

function _createPetioleGeometry(petioleRadius, petioleTaper) {
  const geo = createCylinder({
    radiusTop: petioleRadius * petioleTaper,
    radiusBottom: petioleRadius,
    height: 1,
    radialSegments: PETIOLE_SEGMENTS,
    heightSegments: 1,
  });
  geo.name = 'petiole';
  return geo;
}

// ---------- createTree ----------

const _treeM = new Mat4();
const _treeMid = new Vec3();
const _treeScale = new Vec3();
const _treeQLeaf = new Quat();
const _treeQPet = new Quat();
const _treeXLeaf = new Vec3();
const _treeZLeaf = new Vec3();
const _treeXPet = new Vec3();
const _treeZPet = new Vec3();

/**
 * 程序化喬木：主幹（4 段微彎）+ 遞迴分枝（levels 層），全部樹皮合併成單一 Mesh('tree_bark')；
 * 葉片 InstancedMesh('tree_leaves') + 葉柄 InstancedMesh('tree_petioles')，每片葉具唯一 seed（逐葉色偏）。
 * 骨架先以名義尺寸生成，再將 XZ 乘 crownSpread、Y 縮放使樹冠頂（葉片延伸後）落在 height 附近。
 * 回傳 Group('tree')，userData = { leafCount, leafMesh, barkMesh, petioleMesh }。
 */
export function createTree(params = {}) {
  _requireObject(params, 'createTree');
  const {
    seed = 1337, height = 2.8, trunkRadius = 0.09, levels = 4, branchesPerLevel = 3,
    branchLengthDecay = 0.72, branchRadiusDecay = 0.62, branchAngle = 0.55,
    leafCount = 5000, leafLength = 0.11, leafWidth = 0.055, leafFold = 0.22, leafDroop = 0.18,
    petioleLength = 0.03, petioleRadius = 0.0018, leafMaterial = null, barkMaterial = null, petioleMaterial = null,
    petioleTaper = 0.6, sunDir = [0.35, 0.85, 0.4], innerLeafRatio = 0.45, yellowLeafRatio = 0.04,
    wind = true, radialSegments = 8, crownSpread = 0.85,
  } = params;

  if (!Number.isInteger(seed)) throw new Error('PrismRT: createTree seed must be an integer');
  const H = _pos(height, 'createTree height');
  const trunkR = _pos(trunkRadius, 'createTree trunkRadius');
  const LV = _int(levels, 'createTree levels', 1);
  const BPL = _int(branchesPerLevel, 'createTree branchesPerLevel', 1);
  const lenDecay = _unitInterval(branchLengthDecay, 'createTree branchLengthDecay');
  const radDecay = _unitInterval(branchRadiusDecay, 'createTree branchRadiusDecay');
  const angle = _pos(branchAngle, 'createTree branchAngle');
  if (angle > 1.25) throw new Error(`PrismRT: createTree branchAngle must be in (0, 1.25] radians (got ${angle})`);
  const nLeaves = _int(leafCount, 'createTree leafCount', 0, MAX_TREE_LEAVES);
  const lLen = _pos(leafLength, 'createTree leafLength');
  const lWid = _pos(leafWidth, 'createTree leafWidth');
  const lFold = _nonNeg(leafFold, 'createTree leafFold');
  const lDroop = _nonNeg(leafDroop, 'createTree leafDroop');
  const petLen = _pos(petioleLength, 'createTree petioleLength');
  const petRad = _pos(petioleRadius, 'createTree petioleRadius');
  const taper = _unitInterval(petioleTaper, 'createTree petioleTaper');
  const innerRatio = _ratio(innerLeafRatio, 'createTree innerLeafRatio');
  const yellowRatio = _ratio(yellowLeafRatio, 'createTree yellowLeafRatio');
  if (innerRatio + yellowRatio > 1 + 1e-12) {
    throw new Error(`PrismRT: createTree innerLeafRatio + yellowLeafRatio must be <= 1 (got ${innerRatio + yellowRatio})`);
  }
  const doWind = _bool(wind, 'createTree wind');
  const R = _int(radialSegments, 'createTree radialSegments', 3);
  const spread = _pos(crownSpread, 'createTree crownSpread');
  const leafMatOpt = _optionalMaterial(leafMaterial, 'createTree leafMaterial');
  const barkMatOpt = _optionalMaterial(barkMaterial, 'createTree barkMaterial');
  const petioleMatOpt = _optionalMaterial(petioleMaterial, 'createTree petioleMaterial');
  const sunN = _normalizeDirection(sunDir, 'createTree sunDir');

  // 最壞情況樹皮三角數上限（每節點 2..branchesPerLevel+1 個子枝）：主幹 4 段 10R、每枝 2 段 2 端蓋 6R
  let maxBranches = 0, cap = 1;
  for (let d = 1; d <= LV; d++) {
    cap *= (BPL + 1);
    maxBranches += cap;
    if (maxBranches > 1e7) break;
  }
  const maxBarkTris = 10 * R + maxBranches * 6 * R;
  if (maxBarkTris > MAX_BARK_TRIANGLES) {
    throw new Error(
      `PrismRT: createTree branching (levels=${LV}, branchesPerLevel=${BPL}, radialSegments=${R}) may produce up to ${maxBarkTris} bark triangles ` +
      `(budget ${MAX_BARK_TRIANGLES}); reduce levels, branchesPerLevel or radialSegments`,
    );
  }

  const rng = new PRNG(seed);

  // ---- 主幹：4 段、輕微傾斜 + 自然彎曲，半徑 trunkRadius → 0.8·trunkRadius ----
  // 第一段保持垂直（p0→p1 沿 +Y），使基部環恰落在 y=0 平面、不低於地面；其後才逐步傾斜/彎曲。
  const trunkLen = 0.42 * H;
  const TRUNK_SEGMENTS = 4;
  const leanAngle = rng.range(0.04, 0.10);
  const leanAz = rng.range(0, Math.PI * 2);
  const bendAz = leanAz + rng.range(Math.PI * 0.5, Math.PI * 1.5);
  const leanMax = Math.sin(leanAngle) * trunkLen;
  const curveAmp = rng.range(0.02, 0.05) * trunkLen;
  const trunkPath = [];
  const trunkRadii = [];
  for (let i = 0; i <= TRUNK_SEGMENTS; i++) {
    const t = i / TRUNK_SEGMENTS;
    const s = Math.max(0, (t - 0.25) / 0.75); // 0.25 之後才偏離中軸
    const lateral = leanMax * Math.pow(s, 1.5);
    const bend = curveAmp * Math.sin(Math.PI * s);
    trunkPath.push(new Vec3(
      lateral * Math.cos(leanAz) + bend * Math.cos(bendAz),
      trunkLen * t,
      lateral * Math.sin(leanAz) + bend * Math.sin(bendAz),
    ));
    trunkRadii.push(trunkR * (1 - 0.2 * t));
  }

  // ---- 遞迴分枝骨架（名義尺寸；之後縮放至 height）----
  const L1 = 0.28 * H; // 一級枝名義長度
  const branchNodes = [];
  const terminalTwigs = [];

  const spawnChildren = (parent, parentLen) => {
    if (parent.depth >= LV) return;
    const childDepth = parent.depth + 1;
    const isTrunk = parent.depth === 0;
    const n = 2 + rng.int(BPL); // 2..branchesPerLevel+1
    // 主幹子枝（一級主枝）以等角分佈 + 隨機起始角，使樹冠均衡；其餘層級以黃金角遞增方位
    const azBase = rng.range(0, Math.PI * 2);
    for (let k = 0; k < n; k++) {
      let u;
      if (isTrunk) {
        // 沿主幹中上段依序上升，最後一枝從主幹頂端延續（主梢）
        u = k === n - 1 ? 1.0 : 0.38 + 0.50 * ((k + rng.range(0.2, 0.8)) / (n - 1));
      } else {
        u = 0.40 + 0.60 * ((k + rng.range(0.25, 0.75)) / n);
      }
      const sample = _samplePolyline(parent, u);
      const isLeader = isTrunk && k === n - 1;
      const az = isTrunk
        ? azBase + (k / n) * Math.PI * 2 + rng.range(-0.3, 0.3)
        : parent.az + GOLDEN_ANGLE * (k + 1) + rng.range(-0.35, 0.35);
      const theta = angle * rng.range(0.8, 1.2);
      const frame = _perpFrame(sample.dir);
      const scalePerp = Math.sin(theta);
      const ca = Math.cos(az) * scalePerp, sa = Math.sin(az) * scalePerp;
      const pdx = frame.side.x * ca + frame.up.x * sa;
      const pdy = frame.side.y * ca + frame.up.y * sa;
      const pdz = frame.side.z * ca + frame.up.z * sa;
      const cosT = Math.cos(theta);
      // 向光性：主梢最直，其餘枝條下層較平展、越外側越上揚
      const upBias = isLeader ? 0.38 : 0.06 + 0.06 * (childDepth - 1);
      const dir = new Vec3(
        sample.dir.x * cosT + pdx,
        sample.dir.y * cosT + pdy + upBias,
        sample.dir.z * cosT + pdz,
      ).normalize();
      // 第二段略向上彎曲 + 少量隨機
      const dir1 = new Vec3(
        dir.x + rng.range(-0.12, 0.12),
        dir.y + 0.12,
        dir.z + rng.range(-0.12, 0.12),
      ).normalize();
      const len = (isTrunk ? L1 : parentLen * lenDecay) * rng.range(0.82, 1.15);
      const rStart = sample.radius * radDecay;
      const rEnd = rStart * 0.55;
      const p0 = sample.pos;
      const p1 = p0.clone().addScaledVector(dir, len * 0.5);
      const p2 = p1.clone().addScaledVector(dir1, len * 0.5);
      const node = {
        depth: childDepth,
        az,
        path: [p0, p1, p2],
        radii: [rStart, (rStart + rEnd) * 0.5, rEnd],
      };
      branchNodes.push(node);
      if (childDepth === LV) terminalTwigs.push(node);
      else spawnChildren(node, len);
    }
  };
  spawnChildren({ depth: 0, az: 0, path: trunkPath, radii: trunkRadii }, 0);

  // ---- 骨架縮放：XZ 乘 crownSpread；Y 縮至樹冠頂目標（葉片延伸後總高 ≈ height）----
  let rawMaxY = 0;
  for (let i = 0; i < trunkPath.length; i++) if (trunkPath[i].y > rawMaxY) rawMaxY = trunkPath[i].y;
  for (let i = 0; i < branchNodes.length; i++) {
    const path = branchNodes[i].path;
    for (let j = 0; j < path.length; j++) if (path[j].y > rawMaxY) rawMaxY = path[j].y;
  }
  const leafLift = nLeaves > 0 ? 0.8 * (petLen + lLen) : 0;
  const barkTopTarget = Math.max(H - leafLift, 0.9 * H);
  const kY = barkTopTarget / rawMaxY;
  for (let i = 0; i < trunkPath.length; i++) {
    const p = trunkPath[i];
    p.x *= spread; p.y *= kY; p.z *= spread;
  }
  for (let i = 0; i < branchNodes.length; i++) {
    const path = branchNodes[i].path;
    for (let j = 0; j < path.length; j++) {
      const p = path[j];
      p.x *= spread; p.y *= kY; p.z *= spread;
    }
  }

  // ---- 樹皮：主幹 + 全部枝條的 tapered sweep 合併為單一幾何 ----
  const barkParts = [createSweep({ path: trunkPath, radius: trunkRadii, radialSegments: R, closed: false, capStart: true, capEnd: true })];
  for (let i = 0; i < branchNodes.length; i++) {
    const b = branchNodes[i];
    barkParts.push(createSweep({ path: b.path, radius: b.radii, radialSegments: R, closed: false, capStart: true, capEnd: true }));
  }
  const barkGeo = mergeGeometries(barkParts);
  barkGeo.name = 'tree_bark';
  const barkMat = barkMatOpt ?? Material.fromPreset('wood', { color: 0x5a4634, roughness: 0.85 });
  const bark = new Mesh(barkGeo, barkMat, { name: 'tree_bark' });

  // ---- 葉片與葉柄 ----
  const leafGeo = createLeafGeometry({ length: lLen, width: lWid, fold: lFold, droop: lDroop });
  const leafMat = leafMatOpt ?? Material.fromPreset('leaf');
  const petioleGeo = _createPetioleGeometry(petRad, taper);
  const petioleMat = petioleMatOpt ?? _defaultPetioleMaterial();
  // 葉柄與葉片共用 wind 旗標與 seed：hybrid 風擺時葉柄頂端與葉基同步位移，不會脫節
  const leaves = new InstancedMesh(leafGeo, leafMat, nLeaves, { name: 'tree_leaves', wind: doWind });
  const petioles = new InstancedMesh(petioleGeo, petioleMat, nLeaves, { name: 'tree_petioles', wind: doWind });

  let seeds = [];
  if (nLeaves > 0) {
    // 末梢枝條依長度加權取樣；樹冠中心 = 末梢枝條點雲 AABB 中心
    const twigCum = new Array(terminalTwigs.length);
    let twigTotal = 0;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity, cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    for (let ti = 0; ti < terminalTwigs.length; ti++) {
      const path = terminalTwigs[ti].path;
      let tl = 0;
      for (let j = 0; j < path.length; j++) {
        const p = path[j];
        if (j > 0) tl += p.distanceTo(path[j - 1]);
        if (p.x < cMinX) cMinX = p.x; if (p.x > cMaxX) cMaxX = p.x;
        if (p.y < cMinY) cMinY = p.y; if (p.y > cMaxY) cMaxY = p.y;
        if (p.z < cMinZ) cMinZ = p.z; if (p.z > cMaxZ) cMaxZ = p.z;
      }
      twigTotal += tl;
      twigCum[ti] = twigTotal;
    }
    const crownCenter = new Vec3((cMinX + cMaxX) * 0.5, (cMinY + cMaxY) * 0.5, (cMinZ + cMaxZ) * 0.5);
    const nTwigs = terminalTwigs.length;

    const leafBases = new Array(nLeaves);
    const jitters = new Array(nLeaves);
    const out = new Vec3(), dirLeaf = new Vec3(), leafUp = new Vec3(), nRef = new Vec3();
    for (let i = 0; i < nLeaves; i++) {
      // 1) 選定末梢枝條上的附著點
      const pick = rng.next() * twigTotal;
      let lo = 0, hi = nTwigs - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (twigCum[mid] < pick) lo = mid + 1; else hi = mid;
      }
      const twig = terminalTwigs[lo];
      const u = 0.30 + 0.70 * Math.sqrt(rng.next()); // 偏向枝條外段
      const s = _samplePolyline(twig, u);
      const attach = s.pos;
      out.copy(attach).sub(crownCenter);
      if (out.lengthSq() < 1e-12) out.copy(UP); else out.normalize();

      // 2) 葉柄方向：朝外 + 向上 + 朝太陽 + 沿枝條 + 隨機
      const jit = rng.unitVec3();
      dirLeaf.set(
        out.x * 0.40 + sunN.x * 0.32 + s.dir.x * 0.22 + jit.x * 0.55,
        out.y * 0.40 + 0.32 + sunN.y * 0.32 + s.dir.y * 0.22 + jit.y * 0.55,
        out.z * 0.40 + sunN.z * 0.32 + s.dir.z * 0.22 + jit.z * 0.55,
      ).normalize();
      const base = attach.clone().addScaledVector(dirLeaf, petLen);

      // 3) 葉片朝向：+Y 沿生長方向（朝外/上/朝光偏置），+Z（法線）大致朝外/上 + 擾動 + 滾轉
      const jit2 = rng.unitVec3();
      leafUp.set(
        dirLeaf.x * 0.78 + out.x * 0.24 + sunN.x * 0.10 + jit2.x * 0.30,
        dirLeaf.y * 0.78 + 0.10 + out.y * 0.24 + sunN.y * 0.10 + jit2.y * 0.30,
        dirLeaf.z * 0.78 + out.z * 0.24 + sunN.z * 0.10 + jit2.z * 0.30,
      ).normalize();
      const jit3 = rng.unitVec3();
      nRef.set(
        out.x * 0.50 + sunN.x * 0.22 + jit3.x * 0.26,
        out.y * 0.50 + 0.60 + sunN.y * 0.22 + jit3.y * 0.26,
        out.z * 0.50 + sunN.z * 0.22 + jit3.z * 0.26,
      );
      _makeFrame(leafUp, nRef, rng.range(-0.45, 0.45), _treeQLeaf, _treeXLeaf, _treeZLeaf);
      const sc = rng.range(LEAF_MIN_SCALE, LEAF_MAX_SCALE);
      _treeM.compose(base, _treeQLeaf, _treeScale.set(sc, sc, sc));
      leaves.setMatrixAt(i, _treeM);

      // 4) 葉柄：attach（底）→ base（頂）；X/Z 軸沿用葉片基底，使風擺方向一致
      _makeFrame(dirLeaf, _treeZLeaf, 0, _treeQPet, _treeXPet, _treeZPet);
      _treeMid.addVectors(attach, base).scale(0.5);
      _treeM.compose(_treeMid, _treeQPet, _treeScale.set(1, petLen, 1));
      petioles.setMatrixAt(i, _treeM);

      leafBases[i] = base;
      jitters[i] = rng.range(-0.3, 0.3);
    }

    // 5) 曝光分數：朝太陽 + 高度 + 距主幹軸半徑 + 隨機擾動
    let minY = Infinity, maxY = -Infinity, maxRadial = 0;
    for (let i = 0; i < nLeaves; i++) {
      const b = leafBases[i];
      if (b.y < minY) minY = b.y;
      if (b.y > maxY) maxY = b.y;
      const rad = Math.hypot(b.x, b.z);
      if (rad > maxRadial) maxRadial = rad;
    }
    const ySpan = maxY - minY;
    const scores = new Array(nLeaves);
    for (let i = 0; i < nLeaves; i++) {
      const b = leafBases[i];
      const rx = b.x - crownCenter.x, ry = b.y - crownCenter.y, rz = b.z - crownCenter.z;
      const rl = Math.hypot(rx, ry, rz);
      const sunAlign = rl > 1e-9 ? (rx * sunN.x + ry * sunN.y + rz * sunN.z) / rl : 0;
      const heightNorm = ySpan > 1e-9 ? (b.y - minY) / ySpan : 0.5;
      const radialNorm = maxRadial > 1e-9 ? Math.hypot(b.x, b.z) / maxRadial : 0.5;
      scores[i] = sunAlign * 0.8 + heightNorm * 0.6 + radialNorm * 1.8 + jitters[i];
    }
    seeds = _assignSeeds(leaves, scores, innerRatio, yellowRatio);
    petioles.setSeeds(seeds);
  }

  leaves.computeBounds();
  petioles.computeBounds();

  const group = new Group('tree');
  group.add(bark, leaves, petioles);
  group.userData = { leafCount: nLeaves, leafMesh: leaves, barkMesh: bark, petioleMesh: petioles };
  return group;
}

// ---------- createLeafCluster ----------

const _clusterM = new Mat4();
const _clusterMid = new Vec3();
const _clusterScale = new Vec3();
const _clusterQLeaf = new Quat();
const _clusterQPet = new Quat();
const _clusterXLeaf = new Vec3();
const _clusterZLeaf = new Vec3();
const _clusterXPet = new Vec3();
const _clusterZPet = new Vec3();

/**
 * 葉叢（小灌木/展示測試用）：葉片以 Fibonacci 球面方向 + 抖動分佈於半徑 radius 的球殼，
 * 葉柄由外側附著點朝中心內縮 petioleLength 接至葉基，葉片 +Y 朝外、法線朝外/上混合。
 * 回傳 Group('leaf_cluster')，userData = { leafCount, leafMesh, petioleMesh }。
 */
export function createLeafCluster(params = {}) {
  _requireObject(params, 'createLeafCluster');
  const {
    count = 64, radius = 0.25, seed = 99, leafMaterial = null,
    leafLength = 0.11, leafWidth = 0.055, leafFold = 0.22, leafDroop = 0.18,
    petioleLength = 0.03, petioleRadius = 0.0018, petioleMaterial = null, petioleTaper = 0.6,
    wind = true, innerLeafRatio = 0.4, yellowLeafRatio = 0.04, sunDir = [0.35, 0.85, 0.4],
  } = params;

  if (!Number.isInteger(seed)) throw new Error('PrismRT: createLeafCluster seed must be an integer');
  const n = _int(count, 'createLeafCluster count', 0, MAX_CLUSTER_LEAVES);
  const rad = _pos(radius, 'createLeafCluster radius');
  const lLen = _pos(leafLength, 'createLeafCluster leafLength');
  const lWid = _pos(leafWidth, 'createLeafCluster leafWidth');
  const lFold = _nonNeg(leafFold, 'createLeafCluster leafFold');
  const lDroop = _nonNeg(leafDroop, 'createLeafCluster leafDroop');
  const petLen = _pos(petioleLength, 'createLeafCluster petioleLength');
  const petRad = _pos(petioleRadius, 'createLeafCluster petioleRadius');
  const taper = _unitInterval(petioleTaper, 'createLeafCluster petioleTaper');
  const innerRatio = _ratio(innerLeafRatio, 'createLeafCluster innerLeafRatio');
  const yellowRatio = _ratio(yellowLeafRatio, 'createLeafCluster yellowLeafRatio');
  if (innerRatio + yellowRatio > 1 + 1e-12) {
    throw new Error(`PrismRT: createLeafCluster innerLeafRatio + yellowLeafRatio must be <= 1 (got ${innerRatio + yellowRatio})`);
  }
  const doWind = _bool(wind, 'createLeafCluster wind');
  const leafMatOpt = _optionalMaterial(leafMaterial, 'createLeafCluster leafMaterial');
  const petioleMatOpt = _optionalMaterial(petioleMaterial, 'createLeafCluster petioleMaterial');
  const sunN = _normalizeDirection(sunDir, 'createLeafCluster sunDir');

  const rng = new PRNG(seed);
  const leafGeo = createLeafGeometry({ length: lLen, width: lWid, fold: lFold, droop: lDroop });
  const leafMat = leafMatOpt ?? Material.fromPreset('leaf');
  const petioleGeo = _createPetioleGeometry(petRad, taper);
  const petioleMat = petioleMatOpt ?? _defaultPetioleMaterial();
  const leaves = new InstancedMesh(leafGeo, leafMat, n, { name: 'leaf_cluster_leaves', wind: doWind });
  const petioles = new InstancedMesh(petioleGeo, petioleMat, n, { name: 'leaf_cluster_petioles', wind: doWind });

  const scores = new Array(n);
  const dir = new Vec3(), leafUp = new Vec3(), nRef = new Vec3();
  for (let i = 0; i < n; i++) {
    // Fibonacci 球面方向 + 方位/傾角抖動
    const y = 1 - 2 * (i + 0.5) / n;
    const rr = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = i * GOLDEN_ANGLE + rng.range(-0.25, 0.25);
    dir.set(rr * Math.cos(theta), y, rr * Math.sin(theta));
    dir.addScaledVector(rng.unitVec3(), 0.24).normalize();
    const shell = rad * rng.range(0.78, 1.06);
    const attach = dir.clone().scale(shell);
    // 葉柄朝內：葉基 = 附著點 − dir·petioleLength
    const base = attach.clone().addScaledVector(dir, -petLen);

    const jit = rng.unitVec3();
    leafUp.set(
      dir.x + jit.x * 0.28,
      dir.y + 0.05 + jit.y * 0.28,
      dir.z + jit.z * 0.28,
    ).normalize();
    const jit2 = rng.unitVec3();
    nRef.set(
      dir.x * 0.55 + jit2.x * 0.35,
      dir.y * 0.55 + 0.45 + jit2.y * 0.35,
      dir.z * 0.55 + jit2.z * 0.35,
    );
    _makeFrame(leafUp, nRef, rng.range(-0.7, 0.7), _clusterQLeaf, _clusterXLeaf, _clusterZLeaf);
    const sc = rng.range(LEAF_MIN_SCALE, LEAF_MAX_SCALE);
    _clusterM.compose(base, _clusterQLeaf, _clusterScale.set(sc, sc, sc));
    leaves.setMatrixAt(i, _clusterM);

    // 葉柄：attach（底）→ base（頂），+Y 沿 −dir
    const inward = new Vec3(-dir.x, -dir.y, -dir.z);
    _makeFrame(inward, _clusterZLeaf, 0, _clusterQPet, _clusterXPet, _clusterZPet);
    _clusterMid.addVectors(attach, base).scale(0.5);
    _clusterM.compose(_clusterMid, _clusterQPet, _clusterScale.set(1, petLen, 1));
    petioles.setMatrixAt(i, _clusterM);

    // 曝光分數：朝太陽與上方者亮綠，背光/下方者暗橄欖或黃葉
    scores[i] = (dir.x * sunN.x + dir.y * sunN.y + dir.z * sunN.z) * 1.0 + dir.y * 0.8 + rng.range(-0.25, 0.25);
  }
  const seeds = _assignSeeds(leaves, scores, innerRatio, yellowRatio);
  petioles.setSeeds(seeds);

  leaves.computeBounds();
  petioles.computeBounds();

  const group = new Group('leaf_cluster');
  group.add(leaves, petioles);
  group.userData = { leafCount: n, leafMesh: leaves, petioleMesh: petioles };
  return group;
}
