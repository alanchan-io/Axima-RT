// Axima-RT water.js — 2D FFT 海洋波譜波高場（Phillips spectrum + 逆 FFT，純 CPU、零依賴）

function _fft1(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
}

function _fft2(re, im, n, inverse) {
  const rowRe = new Float64Array(n), rowIm = new Float64Array(n);
  for (let y = 0; y < n; y++) {
    const base = y * n;
    for (let x = 0; x < n; x++) { rowRe[x] = re[base + x]; rowIm[x] = im[base + x]; }
    _fft1(rowRe, rowIm, inverse);
    for (let x = 0; x < n; x++) { re[base + x] = rowRe[x]; im[base + x] = rowIm[x]; }
  }
  const colRe = new Float64Array(n), colIm = new Float64Array(n);
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) { colRe[y] = re[y * n + x]; colIm[y] = im[y * n + x]; }
    _fft1(colRe, colIm, inverse);
    for (let y = 0; y < n; y++) { re[y * n + x] = colRe[y]; im[y * n + x] = colIm[y]; }
  }
}

/**
 * 以 Phillips 波譜 + 2D 逆 FFT 產生可平鋪海面波高場（不含 choppiness / 焦散）。
 * @param {object} [options]
 * @param {number} [options.resolution=64] 網格邊長（2 的整數次方，[8,256]）
 * @param {number} [options.worldSize=20] 世界邊長（公尺）
 * @param {number} [options.windSpeed=8] 風速（m/s）
 * @param {number} [options.windDirection=0] 風向（弧度）
 * @param {number} [options.time=0] 時間（秒）
 * @param {number} [options.gravity=9.81] 重力
 * @param {number} [options.seed=1337] 整數種子（決定性）
 * @returns {{ resolution: number, height: Float32Array, min: number, max: number }}
 */
export function createOceanWaveField(options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Axima-RT: createOceanWaveField options must be an object');
  }
  const {
    resolution = 64, worldSize = 20, windSpeed = 8, windDirection = 0,
    time = 0, gravity = 9.81, seed = 1337,
  } = options;
  if (!Number.isInteger(resolution) || resolution < 8 || resolution > 256 || (resolution & (resolution - 1)) !== 0) {
    throw new Error('Axima-RT: createOceanWaveField resolution must be a power of two in [8,256]');
  }
  if (!(worldSize > 0) || !Number.isFinite(worldSize)) throw new Error('Axima-RT: createOceanWaveField worldSize must be positive');
  if (!(windSpeed > 0) || !Number.isFinite(windSpeed)) throw new Error('Axima-RT: createOceanWaveField windSpeed must be positive');
  if (!Number.isFinite(windDirection) || !Number.isFinite(time) || !(gravity > 0)) {
    throw new Error('Axima-RT: createOceanWaveField invalid windDirection/time/gravity');
  }
  const n = resolution;
  const N = n * n;
  const L = windSpeed * windSpeed / gravity;
  const wx = Math.cos(windDirection), wz = Math.sin(windDirection);
  let s = (seed >>> 0) || 1;
  const rnd = () => {
    // Box–Muller gaussian from LCG
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const u1 = Math.max((s >>> 8) / 16777216, 1e-12);
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const u2 = (s >>> 8) / 16777216;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let m = 0; m < n; m++) {
    for (let k = 0; k < n; k++) {
      const kx = (2 * Math.PI / worldSize) * (k - n / 2);
      const kz = (2 * Math.PI / worldSize) * (m - n / 2);
      const k2 = kx * kx + kz * kz;
      let P = 0;
      if (k2 > 1e-12) {
        const kl = Math.sqrt(k2) * L;
        const dir = (kx * wx + kz * wz) / Math.sqrt(k2);
        P = Math.exp(-1 / (kl * kl)) / (k2 * k2) * dir * dir;
      }
      const amp = Math.sqrt(Math.max(P, 0));
      const idx = m * n + k;
      re[idx] = rnd() * amp;
      im[idx] = rnd() * amp;
    }
  }
  // 演化：h(k,t) = (h0r + i h0i) * e^{iωt}，ω = sqrt(g|k|)
  const outRe = new Float64Array(N), outIm = new Float64Array(N);
  for (let m = 0; m < n; m++) {
    for (let k = 0; k < n; k++) {
      const kx = (2 * Math.PI / worldSize) * (k - n / 2);
      const kz = (2 * Math.PI / worldSize) * (m - n / 2);
      const kLen = Math.sqrt(kx * kx + kz * kz);
      const omega = Math.sqrt(gravity * kLen);
      const c = Math.cos(omega * time), sn = Math.sin(omega * time);
      const idx = m * n + k;
      const ar = re[idx], ai = im[idx];
      outRe[idx] = ar * c - ai * sn;
      outIm[idx] = ar * sn + ai * c;
    }
  }
  _fft2(outRe, outIm, n, true);
  const height = new Float32Array(N);
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < N; i++) {
    const h = outRe[i];
    height[i] = h;
    if (h < mn) mn = h;
    if (h > mx) mx = h;
  }
  return { resolution: n, height, min: mn, max: mx };
}
