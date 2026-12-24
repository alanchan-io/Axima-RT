// Axima-RT 紋理圖集：RGBA8 Shelf Packing（純像素資料，不依賴 DOM / canvas）

import { nextPowerOfTwo } from './gpu_buffer.js';

/** mip 鏈最大層數（level 0..7；與 common.wgsl 的 ATLAS_MAX_LEVEL、renderer 保持一致） */
const ATLAS_MAX_MIP_LEVELS = 8;

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** 2x2 box filter 降採樣（RGBA8；奇數尺寸沿用邊緣像素；回傳新陣列，不改原資料） */
function downsampleImage(image) {
  const { width, height, data } = image;
  const w = Math.max(1, width >> 1);
  const h = Math.max(1, height >> 1);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(y * 2, height - 1);
    const y1 = Math.min(y * 2 + 1, height - 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(x * 2, width - 1);
      const x1 = Math.min(x * 2 + 1, width - 1);
      const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[o + c] = Math.round((data[i00 + c] + data[i10 + c] + data[i01 + c] + data[i11 + c]) * 0.25);
      }
    }
  }
  return { width: w, height: h, data: out };
}

export class TextureAtlas {
  /** @param {{maxSize?: number, padding?: number, name?: string}} [options] */
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('Axima-RT: TextureAtlas options must be an object');
    }
    const { maxSize = 4096, padding = 2, name = 'atlas', autoDownsample = true } = options;
    if (!isPowerOfTwo(maxSize) || maxSize < 16) {
      throw new Error(`Axima-RT: TextureAtlas maxSize ${maxSize} must be a power of two >= 16`);
    }
    if (!Number.isInteger(padding) || padding < 0) {
      throw new Error(`Axima-RT: TextureAtlas padding ${padding} must be a non-negative integer`);
    }
    if (typeof name !== 'string') {
      throw new Error('Axima-RT: TextureAtlas name must be a string');
    }
    if (typeof autoDownsample !== 'boolean') {
      throw new Error('Axima-RT: TextureAtlas autoDownsample must be a boolean');
    }
    this.name = name;
    this.maxSize = maxSize;
    this.padding = padding;
    this.autoDownsample = autoDownsample;
    this._tiles = new Map(); // key -> { key, width, height, data, order }
    this._rects = null;
    this._pixels = null;
    this._built = false;
  }

  get tileCount() { return this._tiles.size; }
  get isBuilt() { return this._built; }
  /** build() 完成後為 { width, height, data, mipLevels: Uint8ClampedArray[] }；未 build 前為 null */
  get pixels() { return this._pixels; }
  /** build() 完成後的 mip 層數（至少 1） */
  get mipLevelCount() { return this._pixels ? this._pixels.mipLevels.length : 0; }

  has(key) { return this._tiles.has(key); }

  add(key, image) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('Axima-RT: TextureAtlas.add() key must be a non-empty string');
    }
    if (this._tiles.has(key)) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" duplicate tile key "${key}"`);
    }
    if (image === null || typeof image !== 'object' || Array.isArray(image)) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" tile "${key}" image must be { width, height, data }`);
    }
    const { width, height, data } = image;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" tile "${key}" width/height must be positive integers (got ${width}x${height})`);
    }
    if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" tile "${key}" data must be Uint8Array or Uint8ClampedArray`);
    }
    const expected = width * height * 4;
    if (data.length !== expected) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" tile "${key}" data length ${data.length} !== width*height*4 (${expected})`);
    }
    const pad = this.padding;
    let w = width, h = height, d = data;
    if (w + pad * 2 > this.maxSize || h + pad * 2 > this.maxSize) {
      if (!this.autoDownsample) {
        throw new Error(`Axima-RT: TextureAtlas overflow: tile "${key}" ${width}x${height} with padding ${pad} exceeds maxSize ${this.maxSize}`);
      }
      // M19：單張超限貼圖（例如 8K 掃描貼圖）以 2x2 box filter 逐級降採樣至可放入圖集
      while (w + pad * 2 > this.maxSize || h + pad * 2 > this.maxSize) {
        if (w <= 1 && h <= 1) {
          throw new Error(`Axima-RT: TextureAtlas overflow: tile "${key}" cannot fit maxSize ${this.maxSize} with padding ${pad}`);
        }
        const ds = downsampleImage({ width: w, height: h, data: d });
        w = ds.width; h = ds.height; d = ds.data;
      }
    }
    this._tiles.set(key, {
      key, width: w, height: h, data: d, order: this._tiles.size,
      sourceWidth: width, sourceHeight: height,
    });
    // 新增 tile 使既有佈局失效，需重新 build()
    this._rects = null;
    this._pixels = null;
    this._built = false;
    return this;
  }

  build() {
    const pad = this.padding;
    const maxSize = this.maxSize;
    // 高度降序 → 寬度降序 → 加入順序
    const sorted = [...this._tiles.values()].sort(
      (a, b) => (b.height - a.height) || (b.width - a.width) || (a.order - b.order),
    );

    const rects = new Map();
    let x = pad, y = pad, shelfHeight = 0;
    let usedW = 0, usedH = 0;
    for (const tile of sorted) {
      if (x + tile.width + pad > maxSize) {
        x = pad;
        y += shelfHeight + pad;
        shelfHeight = 0;
      }
      if (y + tile.height + pad > maxSize) {
        throw new Error(`Axima-RT: TextureAtlas overflow: "${this.name}" cannot fit tile "${tile.key}" (${tile.width}x${tile.height}, padding ${pad}) within ${maxSize}x${maxSize}`);
      }
      rects.set(tile.key, { x, y, w: tile.width, h: tile.height });
      x += tile.width + pad;
      if (tile.height > shelfHeight) shelfHeight = tile.height;
      if (x > usedW) usedW = x;
      if (y + shelfHeight + pad > usedH) usedH = y + shelfHeight + pad;
    }

    // 使用量含四周 padding；空 atlas 為 1x1
    const width = Math.max(1, nextPowerOfTwo(usedW));
    const height = Math.max(1, nextPowerOfTwo(usedH));
    if (width > maxSize || height > maxSize) {
      throw new Error(`Axima-RT: TextureAtlas overflow: "${this.name}" requires ${width}x${height}, exceeds maxSize ${maxSize}`);
    }
    const data = new Uint8ClampedArray(width * height * 4);
    for (const tile of sorted) {
      const r = rects.get(tile.key);
      const rowBytes = tile.width * 4;
      for (let row = 0; row < tile.height; row++) {
        const srcStart = row * rowBytes;
        const dstStart = ((r.y + row) * width + r.x) * 4;
        data.set(tile.data.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }

    // M12：box downsample 產生 mip 鏈。每級直接由 level-0 取樣，
    // 且先按 uvRect 內缩 1 texel（padding ≥ 2 保證安全邊），永不跨 tile 滲色。
    const mipLevels = [data]; // level 0 即 data（向後相容）
    let prevW = width, prevH = height;
    for (let level = 1; level < ATLAS_MAX_MIP_LEVELS && (prevW > 1 || prevH > 1); level++) {
      const dstW = Math.max(1, width >> level);
      const dstH = Math.max(1, height >> level);
      const scale = 1 << level;
      const out = new Uint8ClampedArray(dstW * dstH * 4);
      for (const tile of sorted) {
        const r = rects.get(tile.key);
        // level-0 的 tile 核心（內缩 1 texel，至少留 1 texel）
        const cx0 = Math.min(r.x + 1, r.x + r.w - 1);
        const cy0 = Math.min(r.y + 1, r.y + r.h - 1);
        const cx1 = Math.max(cx0 + 1, r.x + r.w - 1);
        const cy1 = Math.max(cy0 + 1, r.y + r.h - 1);
        const dx0 = cx0 >> level;
        const dy0 = cy0 >> level;
        const dx1 = Math.min(Math.max(dx0 + 1, Math.ceil(cx1 / scale)), dstW);
        const dy1 = Math.min(Math.max(dy0 + 1, Math.ceil(cy1 / scale)), dstH);
        for (let dy = dy0; dy < dy1; dy++) {
          const sy0 = Math.max(dy * scale, cy0);
          const sy1 = Math.min((dy + 1) * scale, cy1);
          for (let dx = dx0; dx < dx1; dx++) {
            const sx0 = Math.max(dx * scale, cx0);
            const sx1 = Math.min((dx + 1) * scale, cx1);
            let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
            const count = Math.max(1, (sx1 - sx0) * (sy1 - sy0));
            for (let sy = sy0; sy < sy1; sy++) {
              for (let sx = sx0; sx < sx1; sx++) {
                const src = (sy * width + sx) * 4;
                sum0 += data[src]; sum1 += data[src + 1];
                sum2 += data[src + 2]; sum3 += data[src + 3];
              }
            }
            const dst = (dy * dstW + dx) * 4;
            out[dst] = sum0 / count;
            out[dst + 1] = sum1 / count;
            out[dst + 2] = sum2 / count;
            out[dst + 3] = sum3 / count;
          }
        }
      }
      mipLevels.push(out);
      prevW = dstW; prevH = dstH;
    }

    this._rects = rects;
    this._pixels = { width, height, data, mipLevels };
    this._built = true;
    return this;
  }

  getRect(key) {
    const r = this._requireRect(key);
    return { x: r.x, y: r.y, w: r.w, h: r.h };
  }

  uvRect(key) {
    const r = this._requireRect(key);
    const W = this._pixels.width, H = this._pixels.height;
    return [r.x / W, r.y / H, (r.x + r.w) / W, (r.y + r.h) / H];
  }

  _requireRect(key) {
    if (!this._built) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" is not built; call build() first`);
    }
    const r = this._rects.get(key);
    if (!r) {
      throw new Error(`Axima-RT: TextureAtlas "${this.name}" has no tile "${key}"`);
    }
    return r;
  }
}
