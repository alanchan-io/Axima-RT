// Axima-RT 可平鋪 3D 噪聲體積（RGBA8）生成：R=低頻 FBM、G=中頻 FBM、B=高頻 ridged、A=Worley F1

import { clamp } from './math.js';

const INV_U32 = 1 / 4294967296; // uint32 → [0,1)
const WORLEY_CELLS = 8;
const WORLEY_JITTER = 0.8; // 特徵點在 cell 內的抖動幅度（置中於 0.5）
const WORLEY_SCALE = 1.1; // 實測 F1 均值 ≈0.51、最大 ≈1.16；乘 1.1 後僅約 0.3% voxel 飽和於 255

// 低/中/高頻 FBM 設定；period 為 2 的冪，大於 size 時 clamp 至 size 以維持平鋪
const LOW_FBM = { periods: [4, 8, 16, 32], gains: [1, 0.5, 0.25, 0.125], ridged: false };
const MID_FBM = { periods: [8, 16, 32], gains: [1, 0.55, 0.3025], ridged: false };
const HIGH_FBM = { periods: [16, 32], gains: [0.6, 0.4], ridged: true };

// 整數 hash (x,y,z,seed) → uint32：乘法混合 + lowbias32 finalizer
function hash3u(x, y, z, seed) {
  let h = seed ^ Math.imul(x, 0x27d4eb2d);
  h = Math.imul(h ^ Math.imul(y, 0x165667b1), 0x9e3779b1);
  h = Math.imul(h ^ Math.imul(z, 0x85ebca77), 0xc2b2ae3d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

function hash01(x, y, z, seed) {
  return hash3u(x, y, z, seed) * INV_U32;
}

// 任意有限數 seed → uint32（整數取低位，小數部分一併混入；-0 視同 0）
function normalizeSeed(seed) {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new Error(`Axima-RT: generateNoiseVolume seed must be a finite number (got ${String(seed)})`);
  }
  const intPart = Math.trunc(seed);
  const lo = intPart >>> 0;
  const hi = Math.floor(intPart / 4294967296) >>> 0;
  let h = (lo ^ Math.imul(hi, 0x9e3779b1)) | 0;
  const frac = seed - intPart;
  if (frac !== 0) h = (h + Math.floor(frac * 4294967296)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

// 由主 seed 衍生各通道／octave 的獨立 hash 種子
function deriveSeed(seedU, channel, octave) {
  let h = seedU ^ Math.imul(channel + 1, 0x9e3779b1) ^ Math.imul(octave + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function quintic(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

// 週期 value noise：格點座標取模 period、quintic 三線性內插，回傳 [0,1]
function valueNoise3(x, y, z, period, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const tx = quintic(x - ix), ty = quintic(y - iy), tz = quintic(z - iz);
  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const z0 = ((iz % period) + period) % period;
  const x1 = x0 + 1 === period ? 0 : x0 + 1;
  const y1 = y0 + 1 === period ? 0 : y0 + 1;
  const z1 = z0 + 1 === period ? 0 : z0 + 1;
  const c000 = hash01(x0, y0, z0, seed), c100 = hash01(x1, y0, z0, seed);
  const c010 = hash01(x0, y1, z0, seed), c110 = hash01(x1, y1, z0, seed);
  const c001 = hash01(x0, y0, z1, seed), c101 = hash01(x1, y0, z1, seed);
  const c011 = hash01(x0, y1, z1, seed), c111 = hash01(x1, y1, z1, seed);
  const a0 = c000 + (c100 - c000) * tx;
  const a1 = c010 + (c110 - c010) * tx;
  const b0 = c001 + (c101 - c001) * tx;
  const b1 = c011 + (c111 - c011) * tx;
  const u = a0 + (a1 - a0) * ty;
  const v = b0 + (b1 - b0) * ty;
  return u + (v - u) * tz;
}

// 將 FBM 原始值寫入 raw（以 voxel 中心取樣；座標乘上週期即為 lattice 座標）
function fillFBM(raw, size, invSize, spec, channel, seedU) {
  const count = spec.periods.length;
  const periods = new Array(count);
  const gains = spec.gains;
  const seeds = new Array(count);
  for (let o = 0; o < count; o++) {
    periods[o] = spec.periods[o] > size ? size : spec.periods[o];
    seeds[o] = deriveSeed(seedU, channel, o);
  }
  const ridged = spec.ridged;
  let i = 0;
  for (let z = 0; z < size; z++) {
    const nz = (z + 0.5) * invSize;
    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5) * invSize;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5) * invSize;
        let sum = 0;
        for (let o = 0; o < count; o++) {
          const p = periods[o];
          const n = valueNoise3(nx * p, ny * p, nz * p, p, seeds[o]);
          if (ridged) {
            // ridged：1−|2n−1| 形成漣漪脊線，平方銳化脊線並使分佈置中
            const r = 1 - Math.abs(2 * n - 1);
            sum += gains[o] * r * r;
          } else {
            sum += gains[o] * n;
          }
        }
        raw[i++] = sum;
      }
    }
  }
}

// 將 raw 線性拉伸（min→0、max→255）後寫入指定通道
function stretchToChannel(raw, out, channel, total) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < total; i++) {
    const v = raw[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min;
  const scale = range > 0 ? 255 / range : 0;
  for (let i = 0; i < total; i++) {
    out[i * 4 + channel] = Math.round((raw[i] - min) * scale);
  }
}

// 8×8×8 cell 的週期特徵點表（每 cell 一點，抖動 ±0.4 cell）
function buildWorleyFeatures(seedU) {
  const count = WORLEY_CELLS * WORLEY_CELLS * WORLEY_CELLS;
  const fx = new Float64Array(count);
  const fy = new Float64Array(count);
  const fz = new Float64Array(count);
  const sx = deriveSeed(seedU, 3, 0);
  const sy = deriveSeed(seedU, 3, 1);
  const sz = deriveSeed(seedU, 3, 2);
  let i = 0;
  for (let z = 0; z < WORLEY_CELLS; z++) {
    for (let y = 0; y < WORLEY_CELLS; y++) {
      for (let x = 0; x < WORLEY_CELLS; x++) {
        fx[i] = 0.5 + (hash01(x, y, z, sx) - 0.5) * WORLEY_JITTER;
        fy[i] = 0.5 + (hash01(x, y, z, sy) - 0.5) * WORLEY_JITTER;
        fz[i] = 0.5 + (hash01(x, y, z, sz) - 0.5) * WORLEY_JITTER;
        i++;
      }
    }
  }
  return { fx, fy, fz };
}

// Worley F1：掃 3×3×3 鄰近 cell（cell 座標以 & 7 週期環繞），回傳最近特徵點距離（cell 單位）
function worleyF1(px, py, pz, fx, fy, fz) {
  const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
  const lx = px - cx, ly = py - cy, lz = pz - cz;
  let best = Infinity;
  for (let dz = -1; dz <= 1; dz++) {
    const nz = (cz + dz + 8) & 7;
    const zBase = nz << 6;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = (cy + dy + 8) & 7;
      const yBase = zBase | (ny << 3);
      for (let dx = -1; dx <= 1; dx++) {
        const idx = yBase | ((cx + dx + 8) & 7);
        const ddx = dx + fx[idx] - lx;
        const ddy = dy + fy[idx] - ly;
        const ddz = dz + fz[idx] - lz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < best) best = d2;
      }
    }
  }
  return Math.sqrt(best);
}

function fillWorley(out, size, invSize, seedU) {
  const { fx, fy, fz } = buildWorleyFeatures(seedU);
  const cellScale = WORLEY_CELLS * invSize;
  let i = 0;
  for (let z = 0; z < size; z++) {
    const pz = (z + 0.5) * cellScale;
    for (let y = 0; y < size; y++) {
      const py = (y + 0.5) * cellScale;
      for (let x = 0; x < size; x++) {
        const px = (x + 0.5) * cellScale;
        const f1 = worleyF1(px, py, pz, fx, fy, fz);
        out[i * 4 + 3] = Math.round(clamp(f1 * WORLEY_SCALE, 0, 1) * 255);
        i++;
      }
    }
  }
}

/**
 * 生成可平鋪（週期 = size）的 3D 噪聲體積，佈局 index = (z*size + y)*size + x、每 voxel RGBA 4 bytes。
 * R：低頻 FBM（4 octaves，週期 4/8/16/32，gain 0.5）；G：中頻 FBM（3 octaves，週期 8/16/32，gain 0.55）；
 * B：高頻 ridged（週期 16/32，2 octaves，(1−|2n−1|)²）；A：Worley F1（8×8×8 cell，clamp(f1·1.1)·255）。
 */
export function generateNoiseVolume(size = 64, seed = 1337) {
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 8 || !Number.isInteger(Math.log2(size))) {
    throw new Error(`Axima-RT: generateNoiseVolume size must be a power of two >= 8 (got ${String(size)})`);
  }
  const seedU = normalizeSeed(seed);
  const total = size * size * size;
  const out = new Uint8Array(total * 4);
  const raw = new Float32Array(total);
  const invSize = 1 / size;

  fillFBM(raw, size, invSize, LOW_FBM, 0, seedU);
  stretchToChannel(raw, out, 0, total);

  fillFBM(raw, size, invSize, MID_FBM, 1, seedU);
  stretchToChannel(raw, out, 1, total);

  fillFBM(raw, size, invSize, HIGH_FBM, 2, seedU);
  stretchToChannel(raw, out, 2, total);

  fillWorley(out, size, invSize, seedU);
  return out;
}
