// Axima-RT image_loader.js — 貼圖解碼與圖集載入（開發模式 fetch 相對 URL；單檔模式由 __PRISM_INLINE_ASSETS__ 轉 data: URI）
// 雙模式共用同一份場景程式碼：loadImagePixels('assets/wood.png') / loadTextureInto(atlas, key, src)

/**
 * 解析資產 URL：若打包器注入內聯資產表（globalThis.__PRISM_INLINE_ASSETS__）且命中，回傳 data: URI；否則原樣回傳。
 * @param {string} source
 * @returns {string}
 */
export function resolveAssetURL(source) {
  if (typeof source !== 'string') return source;
  const map = typeof globalThis !== 'undefined' ? globalThis.__PRISM_INLINE_ASSETS__ : undefined;
  if (map && typeof map === 'object' && typeof map[source] === 'string') return map[source];
  return source;
}

async function _decodeImageToPixels(bytes, mimeType) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') {
    throw new Error('Axima-RT: loadImagePixels requires createImageBitmap + OffscreenCanvas to decode images');
  }
  const blob = new Blob([bytes], { type: mimeType || 'image/png' });
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new Error(`Axima-RT: loadImagePixels failed to decode image (${mimeType || 'unknown'}): ${err && err.message ? err.message : err}`);
  }
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: img.width, height: img.height, data: new Uint8Array(img.data) };
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}

/**
 * 解碼圖片為 RGBA8 像素 { width, height, data: Uint8Array }（可直接餵給 TextureAtlas.add）。
 * @param {string|Blob|ArrayBuffer|ArrayBufferView} source URL/data URI 字串，或 Blob / 位元組
 * @param {{ mimeType?: string }} [options]
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
export async function loadImagePixels(source, options = {}) {
  const mime = options && typeof options.mimeType === 'string' ? options.mimeType : '';
  if (typeof source === 'string') {
    if (source.length === 0) throw new Error('Axima-RT: loadImagePixels source must be a non-empty string');
    const url = resolveAssetURL(source);
    if (typeof fetch !== 'function') throw new Error('Axima-RT: loadImagePixels requires fetch (or pass image bytes)');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Axima-RT: loadImagePixels failed to load "${source}" (HTTP ${res.status})`);
    const buf = await res.arrayBuffer();
    const type = mime || (res.headers && res.headers.get && res.headers.get('content-type')) || 'image/png';
    return _decodeImageToPixels(new Uint8Array(buf), type);
  }
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return _decodeImageToPixels(new Uint8Array(await source.arrayBuffer()), mime || source.type || 'image/png');
  }
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    const u8 = source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    return _decodeImageToPixels(u8, mime || 'image/png');
  }
  throw new Error('Axima-RT: loadImagePixels expects URL/data URI, Blob, ArrayBuffer or Uint8Array');
}

/**
 * 解碼並把貼圖加入 TextureAtlas（key 重複會由 atlas 丟錯）。
 * @param {import('../core/texture_atlas.js').TextureAtlas} atlas
 * @param {string} key
 * @param {string|Blob|ArrayBuffer|ArrayBufferView} source
 * @param {{ mimeType?: string }} [options]
 * @returns {Promise<{ width: number, height: number, data: Uint8Array }>}
 */
export async function loadTextureInto(atlas, key, source, options = {}) {
  if (!atlas || typeof atlas.add !== 'function') throw new Error('Axima-RT: loadTextureInto expects a TextureAtlas');
  if (typeof key !== 'string' || key.length === 0) throw new Error('Axima-RT: loadTextureInto key must be a non-empty string');
  const image = await loadImagePixels(source, options);
  atlas.add(key, image);
  return image;
}
