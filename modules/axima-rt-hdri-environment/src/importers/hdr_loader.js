// Axima-RT hdr_loader.js — Radiance .hdr（RGBE）解碼與 half-float 轉換（零依賴、純 JS；不依賴 DOM）
// 支援：32-bit_rle_rgbe、新式 scanline RLE、舊式 RLE（1,1,1,E）、平坦 scanline、±Y/±X 方向。
// 輸出 linear RGB Float32Array（已還原 RGBE → 線性輻射度，未套用 EXPOSURE 標頭）。

function _asU8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Axima-RT: parseHDR expects Uint8Array, ArrayBuffer or a typed array');
}

/** RGBE → 線性 RGB 分量（mantissa · 2^(exponent-136)） */
function _rgbeToFloat(r, g, b, e) {
  if (e === 0) return [0, 0, 0];
  const f = Math.pow(2, e - 136);
  return [r * f, g * f, b * f];
}

/**
 * 解碼 Radiance .hdr（RGBE）位元組。
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input
 * @returns {{ width: number, height: number, data: Float32Array, exposure: number }}
 */
export function parseHDR(input) {
  const buf = _asU8(input);
  if (buf.length < 12) throw new Error('Axima-RT: parseHDR input too short to be a Radiance HDR file');

  let pos = 0;
  const decodeAscii = (start, end) => {
    let s = '';
    for (let i = start; i < end; i++) s += String.fromCharCode(buf[i]);
    return s;
  };
  const readLine = () => {
    const start = pos;
    while (pos < buf.length && buf[pos] !== 0x0a) pos++;
    if (pos >= buf.length) throw new Error('Axima-RT: parseHDR truncated header (missing newline)');
    let end = pos;
    if (end > start && buf[end - 1] === 0x0d) end--;
    pos++; // skip '\n'
    return decodeAscii(start, end);
  };

  const signature = readLine();
  if (!/^#\?(RADIANCE|RGBE)/.test(signature)) {
    throw new Error(`Axima-RT: parseHDR not a Radiance HDR file (bad signature "${signature.slice(0, 32)}")`);
  }

  let format = null;
  let exposure = 1;
  for (let lines = 0; ; lines++) {
    if (lines > 1024) throw new Error('Axima-RT: parseHDR header too long');
    if (pos >= buf.length) throw new Error('Axima-RT: parseHDR truncated header');
    const line = readLine();
    if (line === '') break;
    if (line.startsWith('FORMAT=')) {
      format = line.slice(7).trim();
    } else if (line.startsWith('EXPOSURE=')) {
      const v = Number(line.slice(9));
      if (Number.isFinite(v) && v > 0) exposure *= v;
    }
  }
  if (format !== null && format !== '32-bit_rle_rgbe') {
    throw new Error(`Axima-RT: parseHDR unsupported FORMAT "${format}" (only 32-bit_rle_rgbe is supported)`);
  }

  const resLine = readLine().trim();
  const m = /^([+-])Y\s+(\d+)\s+([+-])X\s+(\d+)$/.exec(resLine);
  if (!m) throw new Error(`Axima-RT: parseHDR invalid resolution line "${resLine.slice(0, 64)}"`);
  const flipY = m[1] === '+'; // -Y：頂行先（標準）；+Y：底行先
  const height = Number(m[2]);
  const flipX = m[3] === '-'; // +X：左至右（標準）；-X：右至左
  const width = Number(m[4]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Axima-RT: parseHDR invalid dimensions ${width}x${height}`);
  }
  if (width * height > 0x10000000) {
    throw new Error(`Axima-RT: parseHDR dimensions ${width}x${height} exceed 268M pixel limit`);
  }

  const out = new Float32Array(width * height * 3);
  const scan = new Uint8Array(width * 4);

  for (let y = 0; y < height; y++) {
    if (pos + 4 > buf.length) throw new Error(`Axima-RT: parseHDR truncated at scanline ${y}`);
    const c0 = buf[pos], c1 = buf[pos + 1], c2 = buf[pos + 2], c3 = buf[pos + 3];
    const isNewRle = width >= 8 && width <= 32767 && c0 === 2 && c1 === 2 && (c2 & 0x80) === 0;

    if (isNewRle) {
      const count = (c2 << 8) | c3;
      if (count !== width) {
        throw new Error(`Axima-RT: parseHDR scanline ${y} RLE width ${count} != image width ${width}`);
      }
      pos += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          if (pos >= buf.length) throw new Error(`Axima-RT: parseHDR truncated RLE data at scanline ${y}`);
          const code = buf[pos++];
          if (code > 128) {
            const run = code - 128;
            if (pos >= buf.length) throw new Error(`Axima-RT: parseHDR truncated RLE run at scanline ${y}`);
            const val = buf[pos++];
            if (x + run > width) throw new Error(`Axima-RT: parseHDR RLE run overflow at scanline ${y}`);
            for (let k = 0; k < run; k++) scan[(x + k) * 4 + ch] = val;
            x += run;
          } else if (code > 0) {
            if (pos + code > buf.length) throw new Error(`Axima-RT: parseHDR truncated RLE literal at scanline ${y}`);
            if (x + code > width) throw new Error(`Axima-RT: parseHDR RLE literal overflow at scanline ${y}`);
            for (let k = 0; k < code; k++) scan[(x + k) * 4 + ch] = buf[pos++];
            x += code;
          } else {
            throw new Error(`Axima-RT: parseHDR invalid RLE code 0 at scanline ${y}`);
          }
        }
      }
    } else {
      // 平坦 / 舊式 RLE：逐像素讀 4 bytes（1,1,1,E 為舊式重複）
      let x = 0;
      let rshift = 0;
      while (x < width) {
        if (pos + 4 > buf.length) throw new Error(`Axima-RT: parseHDR truncated pixel data at scanline ${y}`);
        const r = buf[pos], g = buf[pos + 1], b = buf[pos + 2], e = buf[pos + 3];
        pos += 4;
        if (r === 1 && g === 1 && b === 1) {
          if (x === 0) throw new Error(`Axima-RT: parseHDR old-RLE run before any pixel at scanline ${y}`);
          const count = e << rshift;
          rshift += 8;
          if (count <= 0 || x + count > width) {
            throw new Error(`Axima-RT: parseHDR old-RLE run overflow at scanline ${y}`);
          }
          const prev = (x - 1) * 4;
          for (let k = 0; k < count; k++, x++) {
            scan[x * 4] = scan[prev]; scan[x * 4 + 1] = scan[prev + 1];
            scan[x * 4 + 2] = scan[prev + 2]; scan[x * 4 + 3] = scan[prev + 3];
          }
        } else {
          rshift = 0;
          scan[x * 4] = r; scan[x * 4 + 1] = g; scan[x * 4 + 2] = b; scan[x * 4 + 3] = e;
          x++;
        }
      }
    }

    const rowOut = flipY ? (height - 1 - y) : y;
    for (let x = 0; x < width; x++) {
      const colOut = flipX ? (width - 1 - x) : x;
      const [lr, lg, lb] = _rgbeToFloat(scan[x * 4], scan[x * 4 + 1], scan[x * 4 + 2], scan[x * 4 + 3]);
      const o = (rowOut * width + colOut) * 3;
      out[o] = lr; out[o + 1] = lg; out[o + 2] = lb;
    }
  }

  return { width, height, data: out, exposure };
}

/**
 * 讀取 Radiance .hdr：可傳 URL 字串（fetch）或直接傳位元組/已解析物件。
 * @param {string|Uint8Array|ArrayBuffer|ArrayBufferView} source
 * @returns {Promise<{ width: number, height: number, data: Float32Array, exposure: number }>}
 */
export async function loadHDR(source) {
  if (typeof source === 'string') {
    if (source.length === 0) throw new Error('Axima-RT: loadHDR url must be a non-empty string');
    if (typeof fetch !== 'function') throw new Error('Axima-RT: loadHDR requires fetch (or pass HDR bytes directly)');
    const res = await fetch(source);
    if (!res.ok) throw new Error(`Axima-RT: loadHDR failed to load "${source}" (HTTP ${res.status})`);
    return parseHDR(await res.arrayBuffer());
  }
  if (source && typeof source === 'object' && source.data && Number.isInteger(source.width) && Number.isInteger(source.height)) {
    return source;
  }
  return parseHDR(source);
}

// ---- float32 → IEEE 754 binary16（half） ----

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/** 單一 float32 轉 half float（uint16）；僅供 pixel 資料轉換 */
export function floatToHalf(value) {
  _f32[0] = value;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) {
    return (sign | 0x7c00 | (mant ? 0x0200 : 0)) & 0xffff;
  }
  let he = exp - 112; // (exp - 127) + 15
  if (he <= 0) {
    if (he < -10) return sign & 0xffff;
    mant = (mant | 0x800000) >> (1 - he);
    return (sign | (mant >> 13)) & 0xffff;
  }
  if (he >= 0x1f) return (sign | 0x7c00) & 0xffff;
  mant += 0x1000 + ((mant >> 13) & 1);
  if (mant & 0x800000) {
    mant = 0;
    he++;
    if (he >= 0x1f) return (sign | 0x7c00) & 0xffff;
  }
  return (sign | (he << 10) | (mant >> 13)) & 0xffff;
}

/**
 * 將 parseHDR 結果轉成上傳 WebGPU `rgba16float` 紋理用的 Uint16Array（RGBA half，alpha=1）。
 * @param {{ width: number, height: number, data: Float32Array }} hdr
 * @returns {Uint16Array}
 */
export function hdrToRGBA16F(hdr) {
  if (!hdr || !Number.isInteger(hdr.width) || !Number.isInteger(hdr.height) || !hdr.data) {
    throw new Error('Axima-RT: hdrToRGBA16F expects { width, height, data }');
  }
  const n = hdr.width * hdr.height;
  if (hdr.data.length !== n * 3) {
    throw new Error(`Axima-RT: hdrToRGBA16F data length ${hdr.data.length} !== width*height*3 (${n * 3})`);
  }
  const out = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = floatToHalf(hdr.data[i * 3]);
    out[i * 4 + 1] = floatToHalf(hdr.data[i * 3 + 1]);
    out[i * 4 + 2] = floatToHalf(hdr.data[i * 3 + 2]);
    out[i * 4 + 3] = 0x3c00; // 1.0
  }
  return out;
}
