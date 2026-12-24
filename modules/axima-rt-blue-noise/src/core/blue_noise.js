// Axima-RT blue_noise.js — 可平鋪藍噪聲抖動表（void-and-cluster，純 CPU、零依賴）

function _kernel(dx, dy, sigma) {
  return Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
}

/**
 * 產生可平鋪的藍噪聲捲積表（單通道，值域 0..255）。以 Ulichney void-and-cluster 產生
 * 低差異均勻分布、無明顯低頻結構的點陣，供抖動 / 抖動序列 / 離線採樣表使用。
 * @param {number} [size=32] 邊長（2 的整數次方，[4,128]）
 * @param {number} [seed=1337] 整數種子（決定性）
 * @returns {Uint8Array} size*size 的 8-bit 藍噪聲表（列優先）
 */
export function generateBlueNoiseTile(size = 32, seed = 1337) {
  if (!Number.isInteger(size) || size < 4 || size > 128 || (size & (size - 1)) !== 0) {
    throw new Error('Axima-RT: generateBlueNoiseTile size must be a power of two in [4,128]');
  }
  if (!Number.isInteger(seed)) throw new Error('Axima-RT: generateBlueNoiseTile seed must be an integer');
  const N = size * size;
  const sigma = Math.max(1.2, size / 16);
  const R = Math.ceil(sigma * 3);
  const offs = [];
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) offs.push([dx, dy, _kernel(dx, dy, sigma)]);
  }
  const mod = (v) => ((v % size) + size) % size;
  const energy = new Float64Array(N);
  const bitmap = new Uint8Array(N);
  const addEnergy = (p, sign) => {
    const x = p % size, y = (p / size) | 0;
    for (let o = 0; o < offs.length; o++) {
      const dx = offs[o][0], dy = offs[o][1];
      energy[mod(y + dy) * size + mod(x + dx)] += sign * offs[o][2];
    }
  };
  let s = (seed >>> 0) || 1;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const initialOnes = Math.max(1, Math.round(N * 0.1));
  let placed = 0;
  while (placed < initialOnes) {
    const p = Math.floor(rnd() * N);
    if (!bitmap[p]) { bitmap[p] = 1; addEnergy(p, 1); placed++; }
  }
  const tightestCluster = () => {
    let p = -1, e = -Infinity;
    for (let i = 0; i < N; i++) if (bitmap[i] && energy[i] > e) { e = energy[i]; p = i; }
    return p;
  };
  const largestVoid = () => {
    let p = -1, e = Infinity;
    for (let i = 0; i < N; i++) if (!bitmap[i] && energy[i] < e) { e = energy[i]; p = i; }
    return p;
  };
  // Phase 0：relax（最密叢集 ↔ 最大空隙交替）
  const relaxLimit = Math.max(32, N * 2);
  for (let iter = 0; iter < relaxLimit; iter++) {
    const c = tightestCluster();
    bitmap[c] = 0; addEnergy(c, -1);
    const v = largestVoid();
    bitmap[v] = 1; addEnergy(v, 1);
    if (v === c) break;
  }
  const rank = new Int32Array(N);
  const snapBitmap = bitmap.slice();
  const snapEnergy = energy.slice();
  let ones = 0;
  for (let i = 0; i < N; i++) if (bitmap[i]) ones++;
  // Phase 1：由密到疏移除 1，逆向排名
  for (let r = ones - 1; r >= 0; r--) {
    const c = tightestCluster();
    bitmap[c] = 0; addEnergy(c, -1);
    rank[c] = r;
  }
  // 還原初始狀態
  bitmap.set(snapBitmap);
  energy.set(snapEnergy);
  // Phase 2/3：由疏到密加入 1，順向排名
  for (let r = ones; r < N; r++) {
    const v = largestVoid();
    bitmap[v] = 1; addEnergy(v, 1);
    rank[v] = r;
  }
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i++) out[i] = Math.min(255, Math.floor((rank[i] * 256) / N));
  return out;
}

/**
 * 產生 RGBA8 藍噪聲貼圖（4 條獨立通道，各用不同衍生種子）。
 * @param {number} [size=32]
 * @param {number} [seed=1337]
 * @returns {Uint8Array} size*size*4
 */
export function generateBlueNoiseRGBA(size = 32, seed = 1337) {
  const out = new Uint8Array(size * size * 4);
  for (let c = 0; c < 4; c++) {
    const tile = generateBlueNoiseTile(size, (seed + c * 7919) >>> 0);
    for (let i = 0; i < tile.length; i++) out[i * 4 + c] = tile[i];
  }
  return out;
}
