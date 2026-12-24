// Axima-RT 自然地形生成器：成層火山山體（純 CPU；與 AGENTS.md §10 builders → landscape_builder.js 對應）

import { PRNG, computeNormals } from '../core/math.js';
import { Geometry } from '../core/geometry.js';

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

function _int(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Axima-RT: ${label} must be an integer in [${min}, ${max}]`);
  return value;
}

function _range(value, label, min, max) {
  const v = _num(value, label);
  if (v < min || v > max) throw new Error(`Axima-RT: ${label} must be in [${min}, ${max}] (got ${v})`);
  return v;
}

// 山脊角向諧波次數（低頻：2..9 道波；權重 1/k^1.5 正規化至 [-1,1]）
const RIDGE_HARMONICS = [2, 3, 4, 5, 6, 7, 8, 9];

/**
 * 成層火山山體（富士山型）：
 * 徑向網格 t∈[0,1]（r = t/rings），角度 a∈[0,2π)。高度：
 *   h(t) = height * ((1-t)^1.7 + shoulder * sin(πt) * 0.25)
 *          − (t < craterRadius 時) craterDepth * height * (1 − t/craterRadius)^1.5
 *          + ridgeNoise * height * 4t(1−t) * Σ (1/k^1.5)·sin(k·a + phase_k) / Σ(1/k^1.5)
 * 山頂（t=0）為單一頂點；最外環 t=1 貼 y=0 並以底部中心扇形封閉（封閉流形、法線朝外）。
 * UV：u = a/2π、v = t。回傳 Geometry（name 'mountain'）。
 */
export function createMountain(options = {}) {
  const p = _opts(options, 'createMountain');
  const {
    radius = 60, height = 26, radialSegments = 96, rings = 48,
    craterRadius = 0.07, craterDepth = 0.05, ridgeNoise = 0.06, seed = 1, shoulder = 0.32,
  } = p;
  const R = _pos(radius, 'createMountain radius');
  const H = _pos(height, 'createMountain height');
  const N = _int(radialSegments, 'createMountain radialSegments', 3, 1024);
  const NR = _int(rings, 'createMountain rings', 2, 512);
  const crR = _range(craterRadius, 'createMountain craterRadius', 0, 0.5);
  const crD = _range(craterDepth, 'createMountain craterDepth', 0, 0.5);
  const rn = _range(ridgeNoise, 'createMountain ridgeNoise', 0, 0.25);
  if (!Number.isInteger(seed)) throw new Error('Axima-RT: createMountain seed must be an integer');
  const sh = _range(shoulder, 'createMountain shoulder', 0, 1);

  // 決定性角向山脊諧波（PRNG(seed) 產生相位）
  const rng = new PRNG(seed);
  const harmonics = [];
  let weightSum = 0;
  for (let i = 0; i < RIDGE_HARMONICS.length; i++) {
    const k = RIDGE_HARMONICS[i];
    const w = 1 / Math.pow(k, 1.5);
    harmonics.push({ k, phase: rng.range(0, Math.PI * 2), w });
    weightSum += w;
  }
  for (let i = 0; i < harmonics.length; i++) harmonics[i].w /= weightSum;

  const heightAt = (t, a) => {
    let y = H * (Math.pow(1 - t, 1.7) + sh * Math.sin(Math.PI * t) * 0.25);
    if (crR > 0 && t < crR) {
      const q = 1 - t / crR;
      y -= crD * H * Math.pow(q, 1.5);
    }
    if (rn > 0) {
      let ridge = 0;
      for (let i = 0; i < harmonics.length; i++) {
        ridge += harmonics[i].w * Math.sin(harmonics[i].k * a + harmonics[i].phase);
      }
      y += rn * H * t * (1 - t) * 4 * ridge;
    }
    return y;
  };

  const vertexCount = 2 + N * NR;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const ringStart = (r) => 1 + (r - 1) * N;

  // 山頂（t=0）：單一頂點（外法線朝上）
  positions[0] = 0;
  positions[1] = Math.max(0, heightAt(0, 0));
  positions[2] = 0;
  uvs[0] = 0.5;
  uvs[1] = 0;

  // 同心環 r=1..NR（每環 N 個頂點，角度 0..2π 不重複接縫）
  for (let r = 1; r <= NR; r++) {
    const t = r / NR;
    const ringR = R * t;
    const isBase = r === NR;
    for (let j = 0; j < N; j++) {
      const a = (j / N) * Math.PI * 2;
      const idx = ringStart(r) + j;
      const y = isBase ? 0 : Math.max(0, heightAt(t, a));
      positions[idx * 3] = ringR * Math.cos(a);
      positions[idx * 3 + 1] = y;
      positions[idx * 3 + 2] = ringR * Math.sin(a);
      uvs[idx * 2] = j / N;
      uvs[idx * 2 + 1] = t;
    }
  }
  // 底部中心：封閉底面
  const bottomCenter = 1 + N * NR;
  positions[bottomCenter * 3] = 0;
  positions[bottomCenter * 3 + 1] = 0;
  positions[bottomCenter * 3 + 2] = 0;
  uvs[bottomCenter * 2] = 0.5;
  uvs[bottomCenter * 2 + 1] = 1;

  // 索引：山頂扇形 N + 側面環帶 (NR-1)·N·2 + 底扇形 N = 2·N·NR 三角形
  const indices = new Uint32Array(2 * N * NR * 3);
  let ii = 0;
  const firstRing = ringStart(1);
  for (let j = 0; j < N; j++) {
    const j1 = (j + 1) % N;
    indices[ii++] = 0;
    indices[ii++] = firstRing + j1;
    indices[ii++] = firstRing + j;
  }
  for (let r = 1; r < NR; r++) {
    const ra = ringStart(r);
    const rb = ringStart(r + 1);
    for (let j = 0; j < N; j++) {
      const j1 = (j + 1) % N;
      const a = ra + j, b = ra + j1, c = rb + j1, d = rb + j;
      indices[ii++] = a;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = d;
    }
  }
  const baseRing = ringStart(NR);
  for (let j = 0; j < N; j++) {
    const j1 = (j + 1) % N;
    indices[ii++] = bottomCenter;
    indices[ii++] = baseRing + j;
    indices[ii++] = baseRing + j1;
  }

  const geo = new Geometry({ positions, uvs, indices, name: 'mountain' });
  geo.normals = computeNormals(geo.positions, geo.indices);
  // 底環與底面共用頂點（保持封閉流形）；面積加權的 computeNormals 會讓大面積底面把山腳法線
  // 拉向正下方。此處將底環法線改為「略微上傾的徑向外側倒角法線」，使最低側面環帶與底面扇形
  // 的纏繞方向都與頂點法線一致。
  const baseTilt = 0.12;
  const baseNorm = Math.hypot(1, baseTilt);
  for (let j = 0; j < N; j++) {
    const a = (j / N) * Math.PI * 2;
    const idx = baseRing + j;
    geo.normals[idx * 3] = Math.cos(a) / baseNorm;
    geo.normals[idx * 3 + 1] = baseTilt / baseNorm;
    geo.normals[idx * 3 + 2] = Math.sin(a) / baseNorm;
  }
  geo.ensureAttributes(); // 保留法線；由法線/UV 補算切線與曲率
  geo.computeBounds();
  return geo;
}
