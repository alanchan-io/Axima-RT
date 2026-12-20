// PrismRT 紋理圖集：RGBA8 Shelf Packing（純像素資料，不依賴 DOM / canvas）

import { nextPowerOfTwo } from './gpu_buffer.js';

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export class TextureAtlas {
  /** @param {{maxSize?: number, padding?: number, name?: string}} [options] */
  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error('PrismRT: TextureAtlas options must be an object');
    }
    const { maxSize = 4096, padding = 2, name = 'atlas' } = options;
    if (!isPowerOfTwo(maxSize) || maxSize < 16) {
      throw new Error(`PrismRT: TextureAtlas maxSize ${maxSize} must be a power of two >= 16`);
    }
    if (!Number.isInteger(padding) || padding < 0) {
      throw new Error(`PrismRT: TextureAtlas padding ${padding} must be a non-negative integer`);
    }
    if (typeof name !== 'string') {
      throw new Error('PrismRT: TextureAtlas name must be a string');
    }
    this.name = name;
    this.maxSize = maxSize;
    this.padding = padding;
    this._tiles = new Map(); // key -> { key, width, height, data, order }
    this._rects = null;
    this._pixels = null;
    this._built = false;
  }

  get tileCount() { return this._tiles.size; }
  get isBuilt() { return this._built; }
  /** build() 完成後為 { width, height, data: Uint8ClampedArray }；未 build 前為 null */
  get pixels() { return this._pixels; }

  has(key) { return this._tiles.has(key); }

  add(key, image) {
    if (typeof key !== 'string' || key.length === 0) {
      throw new Error('PrismRT: TextureAtlas.add() key must be a non-empty string');
    }
    if (this._tiles.has(key)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" duplicate tile key "${key}"`);
    }
    if (image === null || typeof image !== 'object' || Array.isArray(image)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" image must be { width, height, data }`);
    }
    const { width, height, data } = image;
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" width/height must be positive integers (got ${width}x${height})`);
    }
    if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" data must be Uint8Array or Uint8ClampedArray`);
    }
    const expected = width * height * 4;
    if (data.length !== expected) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" tile "${key}" data length ${data.length} !== width*height*4 (${expected})`);
    }
    const pad = this.padding;
    if (width + pad * 2 > this.maxSize || height + pad * 2 > this.maxSize) {
      throw new Error(`PrismRT: TextureAtlas overflow: tile "${key}" ${width}x${height} with padding ${pad} exceeds maxSize ${this.maxSize}`);
    }
    this._tiles.set(key, { key, width, height, data, order: this._tiles.size });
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
        throw new Error(`PrismRT: TextureAtlas overflow: "${this.name}" cannot fit tile "${tile.key}" (${tile.width}x${tile.height}, padding ${pad}) within ${maxSize}x${maxSize}`);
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
      throw new Error(`PrismRT: TextureAtlas overflow: "${this.name}" requires ${width}x${height}, exceeds maxSize ${maxSize}`);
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
    this._rects = rects;
    this._pixels = { width, height, data };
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
      throw new Error(`PrismRT: TextureAtlas "${this.name}" is not built; call build() first`);
    }
    const r = this._rects.get(key);
    if (!r) {
      throw new Error(`PrismRT: TextureAtlas "${this.name}" has no tile "${key}"`);
    }
    return r;
  }
}
