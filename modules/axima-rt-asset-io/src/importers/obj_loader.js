// Axima-RT Wavefront OBJ / MTL 載入器（契約見 AGENTS.md §10、API.md §11）

import { clamp, computeNormals } from '../core/math.js';
import { Geometry } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';
import { TextureAtlas } from '../core/texture_atlas.js';

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
// 無 map_ 前綴但屬於貼圖參照的 MTL 指令（小寫比對）
const TEXTURE_MAP_DIRECTIVES = new Set(['bump', 'bumpmap', 'disp', 'decal', 'refl', 'norm', 'normalmap', 'displacement', 'reflmap']);
// 支援的 MTL 貼圖指令（小寫）→ textureRequest kind
const SUPPORTED_MAP_KINDS = Object.freeze({
  map_kd: 'albedo',
  map_ke: 'emissive',
  map_bump: 'normal',
  bump: 'normal',
  map_ns: 'roughness',
  map_pr: 'roughness',
});
const TEXTURE_KINDS = ['albedo', 'emissive', 'normal', 'roughness'];
const MIME_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
});

function _stripBOM(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 產出邏輯行：去除 # 註解與空行、合併行尾 \ 續行；lineNo 為起始物理行（1 起算） */
function* _logicalLines(rawText) {
  const text = _stripBOM(rawText);
  const rawLines = text.split(/\r\n|\n|\r/);
  let pendingText = '';
  let pendingLine = 0;
  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];
    const hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    line = line.trim();
    if (line.length === 0) continue; // 空行與純註解不中斷續行
    if (line.endsWith('\\')) {
      const part = line.slice(0, -1).trim();
      if (pendingLine === 0) pendingLine = i + 1;
      if (part.length > 0) pendingText = pendingText.length > 0 ? `${pendingText} ${part}` : part;
      continue;
    }
    if (pendingLine !== 0) {
      yield { text: pendingText.length > 0 ? `${pendingText} ${line}` : line, lineNo: pendingLine };
      pendingText = '';
      pendingLine = 0;
    } else {
      yield { text: line, lineNo: i + 1 };
    }
  }
  if (pendingLine !== 0 && pendingText.length > 0) yield { text: pendingText, lineNo: pendingLine };
}

function _splitLine(line) {
  const tokens = line.split(/\s+/);
  const keyword = tokens[0];
  return { keyword, args: tokens.slice(1), rest: line.slice(keyword.length).trim() };
}

function _parseNumber(token, what) {
  if (typeof token !== 'string' || !NUMBER_RE.test(token)) throw new Error(`Axima-RT: ${what}: "${token}" is not a valid number`);
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`Axima-RT: ${what}: "${token}" is not a finite number`);
  return value;
}

function _joinMtlText(mtlText, label) {
  if (typeof mtlText === 'string') return mtlText;
  if (Array.isArray(mtlText)) {
    for (let i = 0; i < mtlText.length; i++) {
      if (typeof mtlText[i] !== 'string') throw new Error(`Axima-RT: ${label} mtlText[${i}] must be a string`);
    }
    return mtlText.join('\n');
  }
  throw new Error(`Axima-RT: ${label} mtlText must be a string or an array of strings`);
}

// ---------- MTL ----------

function _mtlNumber(args, directive, matName, lineNo) {
  if (args.length < 1) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a numeric argument`);
  return _parseNumber(args[0], `MTL line ${lineNo} (material "${matName}") ${directive}`);
}

function _mtlColor(args, directive, matName, lineNo) {
  if (args.length < 3) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): ${directive} requires 3 numbers (r g b)`);
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = _parseNumber(args[i], `MTL line ${lineNo} (material "${matName}") ${directive}`);
    if (v < 0) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): ${directive} components must be >= 0 (got ${v})`);
    out[i] = Math.fround(v); // 與 GPU f32 材質緩衝一致
  }
  return out;
}

/** 解析貼圖指令參數：略過 -選項 與其後連續數值參數（-s 1 1 1、-o u v w、-bm f…），取最後一個非選項 token 作為路徑 */
function _parseMapPath(rest, directive, matName, lineNo) {
  const tokens = rest.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a texture path`);
  }
  const remaining = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok.startsWith('-')) {
      i++;
      while (i < tokens.length && NUMBER_RE.test(tokens[i])) i++;
      continue;
    }
    remaining.push(tok);
    i++;
  }
  if (remaining.length === 0) {
    throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a texture path (only options found)`);
  }
  return remaining[remaining.length - 1];
}

/**
 * 解析 MTL 文字為 Material Map。
 * 支援：newmtl、Kd、Ks、Ns、d、Pr、Pm、Ke、Ni、illum；
 * 貼圖：map_Kd（albedo）、map_Ke（emissive）、map_Bump/bump（normal）、map_Ns/map_Pr（roughness）；
 * 其餘 map_* 與未知指令記入 warnings。
 * textures：Map<materialName, { albedo?, emissive?, normal?, roughness? }>（路徑字串）。
 */
export function parseMTL(text) {
  if (typeof text !== 'string') throw new Error('Axima-RT: parseMTL requires text to be a string');
  const materials = new Map();
  const textures = new Map();
  const warnings = [];
  const unknownWarned = new Set();
  const mapWarned = new Set();
  let current = null;

  const finishMaterial = () => {
    if (!current) return;
    const m = current;
    current = null;
    if (m.textures) textures.set(m.name, m.textures);
    else textures.delete(m.name); // 同名材質重新定義且無貼圖時覆寫舊項目
    const overrides = { name: m.name };
    if (m.kd) overrides.baseColor = m.kd; // Kd 直接視為 linear RGB
    if (m.pr !== undefined) overrides.roughness = m.pr; // Pr 優先於 Ns
    else if (m.ns !== undefined) overrides.roughness = clamp(Math.sqrt(Math.sqrt(2 / (m.ns + 2))), 0.03, 1);
    if (m.pm !== undefined) overrides.metallic = m.pm;
    if (m.opacity !== undefined) overrides.opacity = m.opacity;
    if (m.ke) {
      const maxKe = Math.max(m.ke[0], m.ke[1], m.ke[2]);
      if (maxKe > 0) {
        // 正規化拆分：shader 最終發光 = emissive × emissiveStrength，需等於 Ke
        overrides.emissive = [m.ke[0] / maxKe, m.ke[1] / maxKe, m.ke[2] / maxKe];
        overrides.emissiveStrength = maxKe;
      } else {
        overrides.emissive = [0, 0, 0];
        overrides.emissiveStrength = 1;
      }
    }
    if (m.ni !== undefined) overrides.ior = m.ni;
    if (m.clearcoat !== undefined) overrides.clearcoat = m.clearcoat;
    materials.set(m.name, Material.fromPreset('default', overrides));
  };

  for (const { text: line, lineNo } of _logicalLines(text)) {
    const { keyword, args, rest } = _splitLine(line);
    if (keyword === 'newmtl') {
      finishMaterial();
      if (!rest) throw new Error(`Axima-RT: MTL line ${lineNo}: newmtl requires a material name`);
      current = { name: rest };
      continue;
    }
    if (!current) throw new Error(`Axima-RT: MTL line ${lineNo}: directive "${keyword}" appears before any newmtl`);
    const matName = current.name;
    switch (keyword) {
      case 'Kd':
        current.kd = _mtlColor(args, 'Kd', matName, lineNo);
        break;
      case 'Ks': {
        const ks = _mtlColor(args, 'Ks', matName, lineNo);
        const lum = 0.2126 * ks[0] + 0.7152 * ks[1] + 0.0722 * ks[2];
        current.clearcoat = lum > 0.05 ? clamp(lum, 0, 1) : 0;
        break;
      }
      case 'Ns': {
        const ns = _mtlNumber(args, 'Ns', matName, lineNo);
        if (ns < 0) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): Ns must be >= 0 (got ${ns})`);
        current.ns = ns;
        break;
      }
      case 'Pr': {
        const pr = _mtlNumber(args, 'Pr', matName, lineNo);
        if (pr < 0 || pr > 1) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): Pr must be in [0, 1] (got ${pr})`);
        current.pr = pr;
        break;
      }
      case 'Pm': {
        const pm = _mtlNumber(args, 'Pm', matName, lineNo);
        if (pm < 0 || pm > 1) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): Pm must be in [0, 1] (got ${pm})`);
        current.pm = pm;
        break;
      }
      case 'd': {
        const tok = args[0] === '-halo' ? args[1] : args[0];
        if (tok === undefined) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): d requires a numeric argument`);
        const opacity = _parseNumber(tok, `MTL line ${lineNo} (material "${matName}") d`);
        if (opacity < 0 || opacity > 1) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): d (opacity) must be in [0, 1] (got ${opacity})`);
        current.opacity = opacity;
        break;
      }
      case 'Ke':
        current.ke = _mtlColor(args, 'Ke', matName, lineNo);
        break;
      case 'Ni': {
        const ni = _mtlNumber(args, 'Ni', matName, lineNo);
        if (ni < 1 || ni > 4) throw new Error(`Axima-RT: MTL line ${lineNo} (material "${matName}"): Ni (ior) must be in [1, 4] (got ${ni})`);
        current.ni = ni;
        break;
      }
      case 'illum':
        break; // 接受但不使用
      default: {
        const lower = keyword.toLowerCase();
        const texKind = Object.prototype.hasOwnProperty.call(SUPPORTED_MAP_KINDS, lower) ? SUPPORTED_MAP_KINDS[lower] : null;
        if (texKind) {
          const path = _parseMapPath(rest, keyword, matName, lineNo);
          if (!current.textures) current.textures = {};
          current.textures[texKind] = path;
        } else if (lower.startsWith('map_') || TEXTURE_MAP_DIRECTIVES.has(lower)) {
          const key = `${matName}\u0000${keyword}`;
          if (!mapWarned.has(key)) {
            mapWarned.add(key);
            warnings.push(`unsupported MTL texture map "${keyword}" in material "${matName}" (ignored)`);
          }
        } else if (!unknownWarned.has(keyword)) {
          unknownWarned.add(keyword);
          warnings.push(`MTL: unknown directive "${keyword}" ignored`);
        }
        break;
      }
    }
  }
  finishMaterial();
  return { materials, warnings, textures };
}

// ---------- OBJ ----------

/**
 * 解析 Wavefront OBJ 文字。
 * 每個（object/group + material）組合成為 root 下的一個 Mesh；材質取自 mtlText 的 MTL 庫。
 */
export function parseOBJ(text, options = {}) {
  if (typeof text !== 'string') throw new Error('Axima-RT: parseOBJ requires text to be a string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('Axima-RT: parseOBJ options must be an object');
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('Axima-RT: parseOBJ flipV must be a boolean');
  const rootName = options.name ?? 'obj_root';
  if (typeof rootName !== 'string') throw new Error('Axima-RT: parseOBJ name must be a string');

  const warnings = [];
  let materials = [];
  let mtlLibrary = null;
  let mtlTextures = null;
  const mtlText = options.mtlText;
  if (mtlText !== undefined && mtlText !== null) {
    const parsedMtl = parseMTL(_joinMtlText(mtlText, 'parseOBJ'));
    mtlLibrary = parsedMtl.materials;
    mtlTextures = parsedMtl.textures;
    materials = [...parsedMtl.materials.values()];
    warnings.push(...parsedMtl.warnings);
  }

  const positions = [];
  const texcoords = [];
  const normals = [];
  const root = new Group(rootName);
  let currentGroup = 'default';
  let currentMaterialName = null;
  let smoothingOff = false;
  let faceCounter = 0;
  const buckets = new Map();
  const usedMtlMaterials = new Set();
  const unsupportedObjWarned = new Set();
  const missingMaterialWarned = new Set();
  let defaultMaterial = null;

  const getDefaultMaterial = () => {
    if (!defaultMaterial) defaultMaterial = Material.fromPreset('default');
    return defaultMaterial;
  };
  const resolveMaterial = (matName) => {
    if (matName === null) return getDefaultMaterial();
    if (mtlLibrary && mtlLibrary.has(matName)) {
      const material = mtlLibrary.get(matName);
      usedMtlMaterials.add(material);
      return material;
    }
    if (!missingMaterialWarned.has(matName)) {
      missingMaterialWarned.add(matName);
      warnings.push(`OBJ: usemtl "${matName}" not found in the parsed MTL library; using default material`);
    }
    return getDefaultMaterial();
  };

  const resolveIndex = (str, count, kind, token, lineNo) => {
    if (!/^[+-]?\d+$/.test(str)) throw new Error(`Axima-RT: OBJ line ${lineNo}: invalid ${kind} index "${str}" in face vertex "${token}"`);
    const n = parseInt(str, 10);
    if (n === 0) throw new Error(`Axima-RT: OBJ line ${lineNo}: ${kind} index 0 is invalid (OBJ indices are 1-based) in face vertex "${token}"`);
    const idx = n > 0 ? n - 1 : count + n;
    if (idx < 0 || idx >= count) {
      throw new Error(`Axima-RT: OBJ line ${lineNo}: ${kind} index ${n} out of range (${count} defined) in face vertex "${token}"`);
    }
    return idx;
  };

  for (const { text: line, lineNo } of _logicalLines(text)) {
    const { keyword, args, rest } = _splitLine(line);
    switch (keyword) {
      case 'v': {
        if (args.length < 3) throw new Error(`Axima-RT: OBJ line ${lineNo}: v requires at least 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: vertex x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: vertex y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: vertex z`);
        positions.push(x, y, z);
        break;
      }
      case 'vt': {
        if (args.length < 1) throw new Error(`Axima-RT: OBJ line ${lineNo}: vt requires at least 1 number (u [v] [w])`);
        const u = _parseNumber(args[0], `OBJ line ${lineNo}: texcoord u`);
        const v = args.length >= 2 ? _parseNumber(args[1], `OBJ line ${lineNo}: texcoord v`) : 0;
        texcoords.push(u, v);
        break;
      }
      case 'vn': {
        if (args.length < 3) throw new Error(`Axima-RT: OBJ line ${lineNo}: vn requires 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: normal x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: normal y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: normal z`);
        const len = Math.hypot(x, y, z);
        if (!(len > 1e-12)) throw new Error(`Axima-RT: OBJ line ${lineNo}: vn vector (${args[0]} ${args[1]} ${args[2]}) has zero length and cannot be normalized`);
        normals.push(x / len, y / len, z / len);
        break;
      }
      case 'f': {
        if (args.length < 3) throw new Error(`Axima-RT: OBJ line ${lineNo}: face requires at least 3 vertices (got ${args.length})`);
        const corners = new Array(args.length);
        for (let i = 0; i < args.length; i++) {
          const token = args[i];
          const parts = token.split('/');
          if (parts.length > 3 || parts[0] === '') throw new Error(`Axima-RT: OBJ line ${lineNo}: invalid face vertex "${token}"`);
          const v = resolveIndex(parts[0], positions.length / 3, 'vertex', token, lineNo);
          let vt = -1;
          if (parts.length >= 2 && parts[1] !== '') vt = resolveIndex(parts[1], texcoords.length / 2, 'texcoord', token, lineNo);
          let vn = -1;
          if (parts.length === 3 && parts[2] !== '') vn = resolveIndex(parts[2], normals.length / 3, 'normal', token, lineNo);
          corners[i] = { v, vt, vn };
        }
        const bucketKey = `${currentGroup}\u0000${currentMaterialName ?? ''}`;
        let bucket = buckets.get(bucketKey);
        if (!bucket) {
          bucket = { groupName: currentGroup, materialName: currentMaterialName, vertexMap: new Map(), P: [], U: [], N: [], A: [], I: [], hasMissingNormal: false };
          buckets.set(bucketKey, bucket);
        }
        faceCounter++;
        const indices = new Array(corners.length);
        for (let i = 0; i < corners.length; i++) {
          const c = corners[i];
          // 缺 vn 且 s off：以面為單位去重，讓 computeNormals 得到平面法線
          const flat = c.vn < 0 && smoothingOff;
          const key = flat ? `${c.v}/${c.vt}/f${faceCounter}` : `${c.v}/${c.vt}/${c.vn}`; // 以 (v, vt, vn) 去重
          let vi = bucket.vertexMap.get(key);
          if (vi === undefined) {
            vi = bucket.P.length / 3;
            bucket.vertexMap.set(key, vi);
            bucket.P.push(positions[c.v * 3], positions[c.v * 3 + 1], positions[c.v * 3 + 2]);
            if (c.vt >= 0) {
              const tv = texcoords[c.vt * 2 + 1];
              bucket.U.push(texcoords[c.vt * 2], flipV ? 1 - tv : tv);
            } else {
              bucket.U.push(0, 0);
            }
            if (c.vn >= 0) {
              bucket.N.push(normals[c.vn * 3], normals[c.vn * 3 + 1], normals[c.vn * 3 + 2]);
              bucket.A.push(1);
            } else {
              bucket.hasMissingNormal = true;
              bucket.N.push(0, 0, 0);
              bucket.A.push(0);
            }
          }
          indices[i] = vi;
        }
        // 多邊形以 v0 為中心做 fan 三角化
        for (let i = 1; i < indices.length - 1; i++) bucket.I.push(indices[0], indices[i], indices[i + 1]);
        break;
      }
      case 'o':
      case 'g': {
        if (!rest) throw new Error(`Axima-RT: OBJ line ${lineNo}: "${keyword}" requires a name`);
        currentGroup = rest;
        break;
      }
      case 'usemtl': {
        if (!rest) throw new Error(`Axima-RT: OBJ line ${lineNo}: usemtl requires a material name`);
        currentMaterialName = rest;
        break;
      }
      case 'mtllib': {
        if (!rest) throw new Error(`Axima-RT: OBJ line ${lineNo}: mtllib requires a file name`);
        // 檔案載入由 loadOBJ 負責；parseOBJ 使用外部傳入的 mtlText
        break;
      }
      case 's': {
        const group = args[0];
        smoothingOff = group === undefined || group === 'off' || group === '0';
        break;
      }
      case 'l':
      case 'p': {
        if (!unsupportedObjWarned.has(keyword)) {
          unsupportedObjWarned.add(keyword);
          warnings.push(`OBJ: unsupported directive "${keyword}" (${keyword === 'l' ? 'line' : 'point'} elements) ignored`);
        }
        break;
      }
      default: {
        if (!unsupportedObjWarned.has(keyword)) {
          unsupportedObjWarned.add(keyword);
          warnings.push(`OBJ: unknown directive "${keyword}" ignored`);
        }
        break;
      }
    }
  }

  for (const bucket of buckets.values()) {
    const pos = new Float32Array(bucket.P);
    const uvs = new Float32Array(bucket.U);
    const indices = new Uint32Array(bucket.I);
    const nrm = new Float32Array(bucket.N);
    if (bucket.hasMissingNormal) {
      // 逐頂點補齊：保留作者法線，只為缺 vn 的頂點計算
      const computed = computeNormals(pos, indices);
      for (let i = 0; i < bucket.A.length; i++) {
        if (bucket.A[i] === 0) {
          nrm[i * 3] = computed[i * 3];
          nrm[i * 3 + 1] = computed[i * 3 + 1];
          nrm[i * 3 + 2] = computed[i * 3 + 2];
        }
      }
    }
    const geometry = new Geometry({ positions: pos, normals: nrm, uvs, indices, name: bucket.groupName });
    geometry.ensureAttributes(); // tangents、curvature
    geometry.computeBounds();
    root.add(new Mesh(geometry, resolveMaterial(bucket.materialName), { name: bucket.groupName }));
  }

  // 僅對實際被 OBJ 使用的材質發出貼圖請求（material 為 materials 陣列中的同一實例）
  const textureRequests = [];
  if (mtlTextures) {
    for (const material of usedMtlMaterials) {
      const entry = mtlTextures.get(material.name);
      if (!entry) continue;
      for (const kind of TEXTURE_KINDS) {
        if (entry[kind] !== undefined) textureRequests.push({ material, kind, path: entry[kind] });
      }
    }
  }

  root.userData.warnings = warnings;
  root.userData.materials = materials;
  root.userData.textureRequests = textureRequests;
  return { root, materials, warnings, textureRequests };
}

// ---------- loadOBJ ----------

function _resolveUrl(value, base, label) {
  try {
    return new URL(value, base).href;
  } catch (err) {
    throw new Error(`Axima-RT: ${label}: invalid URL "${value}"`);
  }
}

function _isFailedResponse(res) {
  if (!res) return true;
  if (res.ok === false) return true;
  if (res.ok === undefined && typeof res.status === 'number' && res.status >= 400) return true;
  return false;
}

async function _fetchText(resolvedUrl, label) {
  let res;
  try {
    res = await fetch(resolvedUrl);
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`Axima-RT: ${label}: fetch "${resolvedUrl}" failed (${reason})`);
  }
  if (_isFailedResponse(res)) {
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    const statusText = res && typeof res.statusText === 'string' && res.statusText ? ` ${res.statusText}` : '';
    throw new Error(`Axima-RT: ${label}: fetch "${resolvedUrl}" failed (HTTP ${status}${statusText})`);
  }
  let body;
  try {
    body = await res.text();
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`Axima-RT: ${label}: reading response from "${resolvedUrl}" failed (${reason})`);
  }
  if (typeof body !== 'string') throw new Error(`Axima-RT: ${label}: response from "${resolvedUrl}" is not text`);
  return body;
}

function _collectMtllibs(objText) {
  const names = [];
  for (const { text: line } of _logicalLines(objText)) {
    const { keyword, args } = _splitLine(line);
    if (keyword !== 'mtllib') continue;
    for (const n of args) if (!names.includes(n)) names.push(n);
  }
  return names;
}

function _collectMtlMaterialNames(text) {
  const names = [];
  for (const { text: line } of _logicalLines(text)) {
    const { keyword, rest } = _splitLine(line);
    if (keyword === 'newmtl' && rest) names.push(rest);
  }
  return names;
}

function _safeResolveUrl(value, base) {
  if (!base) return value;
  try {
    return new URL(value, base).href;
  } catch (err) {
    return value; // 無法解析時保留原始路徑，交由後續載入器處理
  }
}

function _errorReason(err) {
  return err && err.message ? err.message : String(err);
}

function _mimeFromPath(path) {
  const clean = String(path).split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return '';
  return MIME_BY_EXTENSION[clean.slice(dot + 1).toLowerCase()] ?? '';
}

function _sniffImageMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  return '';
}

/** 瀏覽器預設解碼器（與 glb_loader 相同模式）；所有瀏覽器 API 皆於函式內以 typeof 防護 */
async function _defaultDecodeImage(bytes, mimeType) {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('createImageBitmap/OffscreenCanvas unavailable');
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('OffscreenCanvas 2D context unavailable');
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: imageData.width, height: imageData.height, data: new Uint8Array(imageData.data) };
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}

function _validateDecodedImage(decoded, label) {
  if (!decoded || typeof decoded !== 'object') {
    throw new Error(`Axima-RT: ${label} must resolve to { width, height, data }`);
  }
  const { width, height, data } = decoded;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Axima-RT: ${label} returned invalid dimensions (${width}x${height})`);
  }
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new Error(`Axima-RT: ${label} data must be a Uint8Array or Uint8ClampedArray`);
  }
  if (data.length !== width * height * 4) {
    throw new Error(`Axima-RT: ${label} data length ${data.length} must equal width*height*4 (${width * height * 4})`);
  }
  return { width, height, data };
}

/** roughness 灰階圖 → ORM tile（R=255 無 AO、G=亮度、B=0 無金屬、A=255） */
function _roughnessImageToOrm(image) {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height * 4);
  const pixels = width * height;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    const lum = Math.round(0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]);
    out[o] = 255;
    out[o + 1] = lum < 0 ? 0 : lum > 255 ? 255 : lum;
    out[o + 2] = 0;
    out[o + 3] = 255;
  }
  return { width, height, data: out };
}

/** 取得單一貼圖請求的 RGBA 像素；失敗時記錄 warning 並回傳 null */
async function _obtainTextureImage(request, resolvedPath, decodeImage, loadTexture, warnings) {
  const { path, kind } = request;
  if (loadTexture) {
    let raw;
    try {
      raw = await loadTexture(path, kind);
    } catch (err) {
      warnings.push(`OBJ texture load failed: ${path} (${_errorReason(err)}); skipped`);
      return null;
    }
    return _validateDecodedImage(raw, `loadTexture("${path}")`);
  }
  const hasDefaultDecoder = typeof createImageBitmap !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
  if (typeof fetch !== 'function' || (!decodeImage && !hasDefaultDecoder)) {
    warnings.push(`OBJ texture skipped (no decoder): ${path}`);
    return null;
  }
  let res;
  try {
    res = await fetch(resolvedPath);
  } catch (err) {
    warnings.push(`OBJ texture fetch failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  if (_isFailedResponse(res) || !res || typeof res.arrayBuffer !== 'function') {
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    warnings.push(`OBJ texture fetch failed: ${path} (HTTP ${status}); skipped`);
    return null;
  }
  let ab;
  try {
    ab = await res.arrayBuffer();
  } catch (err) {
    warnings.push(`OBJ texture fetch failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  let bytes;
  if (ab instanceof ArrayBuffer) bytes = new Uint8Array(ab);
  else if (ArrayBuffer.isView(ab)) bytes = new Uint8Array(ab.buffer, ab.byteOffset, ab.byteLength);
  else {
    warnings.push(`OBJ texture fetch failed: ${path} (response body is not binary); skipped`);
    return null;
  }
  if (bytes.length === 0) {
    warnings.push(`OBJ texture decode failed: ${path} (empty image data); skipped`);
    return null;
  }
  let headerMime = '';
  if (res.headers && typeof res.headers.get === 'function') {
    const ct = res.headers.get('content-type');
    if (typeof ct === 'string') headerMime = ct.split(';')[0].trim().toLowerCase();
  }
  if (headerMime === 'image/jpg') headerMime = 'image/jpeg';
  let mime = headerMime.startsWith('image/') ? headerMime : '';
  if (!mime) mime = _mimeFromPath(resolvedPath);
  if (!mime) mime = _sniffImageMime(bytes);
  if (!mime) mime = headerMime || 'application/octet-stream';
  let decoded;
  try {
    decoded = decodeImage ? await decodeImage(bytes, mime) : await _defaultDecodeImage(bytes, mime);
  } catch (err) {
    warnings.push(`OBJ texture decode failed: ${path} (${_errorReason(err)}); skipped`);
    return null;
  }
  return _validateDecodedImage(decoded, `decodeImage("${path}")`);
}

/**
 * 依 textureRequests 取得像素並打包進三張 TextureAtlas（albedo 含 baseColor+emissive、normal、orm）。
 * 回傳 { albedo, normal, orm }（未使用的為 null）或 null（無任何成功貼圖）。
 */
async function _loadObjTextures(requests, { decodeImage, loadTexture, baseForRequest, warnings }) {
  if (requests.length === 0) return null;
  const atlases = { albedo: null, normal: null, orm: null };
  const getAtlas = (role) => {
    if (!atlases[role]) atlases[role] = new TextureAtlas({ maxSize: 4096, padding: 2, name: `obj_${role}` });
    return atlases[role];
  };
  const pending = [];
  const decodedCache = new Map(); // 成功解碼的原始 RGBA，依 (kind, 來源) 快取避免重複載入
  let any = false;

  for (const request of requests) {
    const { material, kind, path } = request;
    const resolvedPath = baseForRequest(request);
    const cacheKey = loadTexture ? `load\u0000${kind}\u0000${path}` : `fetch\u0000${resolvedPath}`;
    let image = decodedCache.get(cacheKey);
    if (!image) {
      image = await _obtainTextureImage(request, resolvedPath, decodeImage, loadTexture, warnings);
      if (!image) continue;
      decodedCache.set(cacheKey, image);
    }
    let role;
    let tileKey;
    let mapKey;
    let tileImage = image;
    if (kind === 'albedo') {
      role = 'albedo'; tileKey = `albedo:${path}`; mapKey = 'albedo';
    } else if (kind === 'emissive') {
      role = 'albedo'; tileKey = `emissive:${path}`; mapKey = 'emissive';
    } else if (kind === 'normal') {
      role = 'normal'; tileKey = `normal:${path}`; mapKey = 'normal';
    } else if (kind === 'roughness') {
      role = 'orm'; tileKey = `orm:${path}`; mapKey = 'orm';
      tileImage = _roughnessImageToOrm(image);
    } else {
      throw new Error(`Axima-RT: internal error: unknown OBJ texture kind "${kind}"`);
    }
    const atlas = getAtlas(role);
    if (!atlas.has(tileKey)) atlas.add(tileKey, tileImage);
    pending.push({ material, mapKey, role, tileKey });
    any = true;
  }

  if (!any) return null;
  for (const role of ['albedo', 'normal', 'orm']) {
    if (atlases[role] && atlases[role].tileCount > 0) {
      atlases[role].build();
    } else {
      atlases[role] = null;
    }
  }
  for (const entry of pending) {
    entry.material.maps[entry.mapKey] = { rect: atlases[entry.role].uvRect(entry.tileKey), tile: true };
  }
  return atlases;
}

/**
 * 由 URL 載入 OBJ，並視情況抓取 mtllib（或使用 opts.mtlText / opts.mtlUrl）。
 * MTL 抓取失敗僅記錄 warning 並繼續；OBJ 本身抓取失敗則 throw。
 * 貼圖：opts.loadTexture 優先，否則 fetch + decodeImage（預設 createImageBitmap + OffscreenCanvas）；
 * 無解碼器或個別貼圖失敗時記錄 warning 並跳過該貼圖。
 */
export async function loadOBJ(url, options = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) throw new Error('Axima-RT: loadOBJ requires a non-empty url string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('Axima-RT: loadOBJ options must be an object');
  const mtlUrl = options.mtlUrl;
  if (mtlUrl !== undefined && mtlUrl !== null && (typeof mtlUrl !== 'string' || mtlUrl.trim().length === 0)) {
    throw new Error('Axima-RT: loadOBJ mtlUrl must be a non-empty string');
  }
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('Axima-RT: loadOBJ flipV must be a boolean');
  const name = options.name ?? 'obj_root';
  if (typeof name !== 'string') throw new Error('Axima-RT: loadOBJ name must be a string');
  const decodeImage = options.decodeImage === undefined || options.decodeImage === null ? null : options.decodeImage;
  if (decodeImage !== null && typeof decodeImage !== 'function') throw new Error('Axima-RT: loadOBJ decodeImage must be a function');
  const loadTexture = options.loadTexture === undefined || options.loadTexture === null ? null : options.loadTexture;
  if (loadTexture !== null && typeof loadTexture !== 'function') throw new Error('Axima-RT: loadOBJ loadTexture must be a function');
  if (typeof fetch !== 'function') throw new Error('Axima-RT: loadOBJ requires global fetch');

  const rawUrl = url.trim();
  const locationHref = globalThis.location && typeof globalThis.location.href === 'string' && globalThis.location.href.length > 0
    ? globalThis.location.href
    : 'http://localhost/';
  const objUrl = _resolveUrl(rawUrl, locationHref, 'loadOBJ url');
  const objText = await _fetchText(objUrl, `loadOBJ "${rawUrl}"`);

  // MTL 來源（依優先順序）：inline mtlText，或抓取 mtllib / mtlUrl；每筆記錄其所在 URL 供貼圖相對路徑解析
  const mtlSources = [];
  if (options.mtlText !== undefined && options.mtlText !== null) {
    const inlineBase = mtlUrl !== undefined && mtlUrl !== null ? _safeResolveUrl(mtlUrl.trim(), objUrl) : objUrl;
    mtlSources.push({ text: _joinMtlText(options.mtlText, 'loadOBJ'), baseUrl: inlineBase });
  }
  const fetchWarnings = [];
  if (mtlSources.length === 0) {
    let mtlNames = _collectMtllibs(objText);
    if (mtlUrl !== undefined && mtlUrl !== null) {
      const replacement = mtlUrl.trim();
      mtlNames = mtlNames.length > 0 ? [replacement, ...mtlNames.slice(1)] : [replacement];
    }
    for (const mtlName of mtlNames) {
      let resolved;
      try {
        resolved = _resolveUrl(mtlName, objUrl, `loadOBJ mtllib "${mtlName}"`);
      } catch (err) {
        fetchWarnings.push(`${err.message}; continuing without it`);
        continue;
      }
      let res;
      try {
        res = await fetch(resolved);
      } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        fetchWarnings.push(`loadOBJ: failed to fetch mtllib "${mtlName}" from "${resolved}" (${reason}); continuing without it`);
        continue;
      }
      if (_isFailedResponse(res)) {
        const status = res && typeof res.status === 'number' ? res.status : 'unknown';
        fetchWarnings.push(`loadOBJ: failed to fetch mtllib "${mtlName}" from "${resolved}" (HTTP ${status}); continuing without it`);
        continue;
      }
      let body;
      try {
        body = await res.text();
      } catch (err) {
        const reason = err && err.message ? err.message : String(err);
        fetchWarnings.push(`loadOBJ: failed to read mtllib "${mtlName}" from "${resolved}" (${reason}); continuing without it`);
        continue;
      }
      if (typeof body !== 'string') {
        fetchWarnings.push(`loadOBJ: failed to read mtllib "${mtlName}" from "${resolved}" (response body is not text); continuing without it`);
        continue;
      }
      mtlSources.push({ text: body, baseUrl: resolved });
    }
  }
  const mtlSource = mtlSources.length > 0 ? mtlSources.map((s) => s.text).join('\n') : undefined;

  const parsed = parseOBJ(objText, { mtlText: mtlSource, flipV, name });
  const warnings = fetchWarnings.concat(parsed.warnings);
  parsed.root.userData.warnings = warnings;
  parsed.root.userData.materials = parsed.materials;
  parsed.root.userData.textureRequests = parsed.textureRequests;

  if (parsed.textureRequests.length > 0) {
    // 材質 → 所屬 MTL 所在 URL（同名材質後定義者覆寫，與 parseMTL 的 Map 行為一致）
    const materialBaseUrls = new Map();
    for (const source of mtlSources) {
      for (const matName of _collectMtlMaterialNames(source.text)) materialBaseUrls.set(matName, source.baseUrl);
    }
    const defaultBase = mtlSources.length === 1 ? mtlSources[0].baseUrl : objUrl;
    const baseForRequest = (request) => {
      const base = materialBaseUrls.get(request.material.name) ?? defaultBase;
      return _safeResolveUrl(request.path, base);
    };
    const atlases = await _loadObjTextures(parsed.textureRequests, { decodeImage, loadTexture, baseForRequest, warnings });
    parsed.root.userData.warnings = warnings;
    parsed.root.userData.prismAtlases = atlases;
  } else {
    parsed.root.userData.prismAtlases = null;
  }
  return parsed.root;
}
