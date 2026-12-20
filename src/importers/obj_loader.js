// PrismRT Wavefront OBJ / MTL 載入器（契約見 AGENTS.md §10、API.md §11）

import { clamp, computeNormals } from '../core/math.js';
import { Geometry } from '../core/geometry.js';
import { Material } from '../core/material.js';
import { Group, Mesh } from '../core/scene.js';

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
// 無 map_ 前綴但屬於貼圖參照的 MTL 指令（小寫比對）
const TEXTURE_MAP_DIRECTIVES = new Set(['bump', 'bumpmap', 'disp', 'decal', 'refl', 'norm', 'normalmap', 'displacement', 'reflmap']);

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
  if (typeof token !== 'string' || !NUMBER_RE.test(token)) throw new Error(`PrismRT: ${what}: "${token}" is not a valid number`);
  const value = Number(token);
  if (!Number.isFinite(value)) throw new Error(`PrismRT: ${what}: "${token}" is not a finite number`);
  return value;
}

function _joinMtlText(mtlText, label) {
  if (typeof mtlText === 'string') return mtlText;
  if (Array.isArray(mtlText)) {
    for (let i = 0; i < mtlText.length; i++) {
      if (typeof mtlText[i] !== 'string') throw new Error(`PrismRT: ${label} mtlText[${i}] must be a string`);
    }
    return mtlText.join('\n');
  }
  throw new Error(`PrismRT: ${label} mtlText must be a string or an array of strings`);
}

// ---------- MTL ----------

function _mtlNumber(args, directive, matName, lineNo) {
  if (args.length < 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires a numeric argument`);
  return _parseNumber(args[0], `MTL line ${lineNo} (material "${matName}") ${directive}`);
}

function _mtlColor(args, directive, matName, lineNo) {
  if (args.length < 3) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} requires 3 numbers (r g b)`);
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = _parseNumber(args[i], `MTL line ${lineNo} (material "${matName}") ${directive}`);
    if (v < 0) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): ${directive} components must be >= 0 (got ${v})`);
    out[i] = Math.fround(v); // 與 GPU f32 材質緩衝一致
  }
  return out;
}

/**
 * 解析 MTL 文字為 Material Map。
 * 支援：newmtl、Kd、Ks、Ns、d、Pr、Pm、Ke、Ni、illum；貼圖與未知指令記入 warnings。
 */
export function parseMTL(text) {
  if (typeof text !== 'string') throw new Error('PrismRT: parseMTL requires text to be a string');
  const materials = new Map();
  const warnings = [];
  const unknownWarned = new Set();
  const mapWarned = new Set();
  let current = null;

  const finishMaterial = () => {
    if (!current) return;
    const m = current;
    current = null;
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
      if (!rest) throw new Error(`PrismRT: MTL line ${lineNo}: newmtl requires a material name`);
      current = { name: rest };
      continue;
    }
    if (!current) throw new Error(`PrismRT: MTL line ${lineNo}: directive "${keyword}" appears before any newmtl`);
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
        if (ns < 0) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Ns must be >= 0 (got ${ns})`);
        current.ns = ns;
        break;
      }
      case 'Pr': {
        const pr = _mtlNumber(args, 'Pr', matName, lineNo);
        if (pr < 0 || pr > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Pr must be in [0, 1] (got ${pr})`);
        current.pr = pr;
        break;
      }
      case 'Pm': {
        const pm = _mtlNumber(args, 'Pm', matName, lineNo);
        if (pm < 0 || pm > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Pm must be in [0, 1] (got ${pm})`);
        current.pm = pm;
        break;
      }
      case 'd': {
        const tok = args[0] === '-halo' ? args[1] : args[0];
        if (tok === undefined) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): d requires a numeric argument`);
        const opacity = _parseNumber(tok, `MTL line ${lineNo} (material "${matName}") d`);
        if (opacity < 0 || opacity > 1) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): d (opacity) must be in [0, 1] (got ${opacity})`);
        current.opacity = opacity;
        break;
      }
      case 'Ke':
        current.ke = _mtlColor(args, 'Ke', matName, lineNo);
        break;
      case 'Ni': {
        const ni = _mtlNumber(args, 'Ni', matName, lineNo);
        if (ni < 1 || ni > 4) throw new Error(`PrismRT: MTL line ${lineNo} (material "${matName}"): Ni (ior) must be in [1, 4] (got ${ni})`);
        current.ni = ni;
        break;
      }
      case 'illum':
        break; // 接受但不使用
      default: {
        const lower = keyword.toLowerCase();
        if (lower.startsWith('map_') || TEXTURE_MAP_DIRECTIVES.has(lower)) {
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
  return { materials, warnings };
}

// ---------- OBJ ----------

/**
 * 解析 Wavefront OBJ 文字。
 * 每個（object/group + material）組合成為 root 下的一個 Mesh；材質取自 mtlText 的 MTL 庫。
 */
export function parseOBJ(text, options = {}) {
  if (typeof text !== 'string') throw new Error('PrismRT: parseOBJ requires text to be a string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('PrismRT: parseOBJ options must be an object');
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('PrismRT: parseOBJ flipV must be a boolean');
  const rootName = options.name ?? 'obj_root';
  if (typeof rootName !== 'string') throw new Error('PrismRT: parseOBJ name must be a string');

  const warnings = [];
  let materials = [];
  let mtlLibrary = null;
  const mtlText = options.mtlText;
  if (mtlText !== undefined && mtlText !== null) {
    const parsedMtl = parseMTL(_joinMtlText(mtlText, 'parseOBJ'));
    mtlLibrary = parsedMtl.materials;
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
  const unsupportedObjWarned = new Set();
  const missingMaterialWarned = new Set();
  let defaultMaterial = null;

  const getDefaultMaterial = () => {
    if (!defaultMaterial) defaultMaterial = Material.fromPreset('default');
    return defaultMaterial;
  };
  const resolveMaterial = (matName) => {
    if (matName === null) return getDefaultMaterial();
    if (mtlLibrary && mtlLibrary.has(matName)) return mtlLibrary.get(matName);
    if (!missingMaterialWarned.has(matName)) {
      missingMaterialWarned.add(matName);
      warnings.push(`OBJ: usemtl "${matName}" not found in the parsed MTL library; using default material`);
    }
    return getDefaultMaterial();
  };

  const resolveIndex = (str, count, kind, token, lineNo) => {
    if (!/^[+-]?\d+$/.test(str)) throw new Error(`PrismRT: OBJ line ${lineNo}: invalid ${kind} index "${str}" in face vertex "${token}"`);
    const n = parseInt(str, 10);
    if (n === 0) throw new Error(`PrismRT: OBJ line ${lineNo}: ${kind} index 0 is invalid (OBJ indices are 1-based) in face vertex "${token}"`);
    const idx = n > 0 ? n - 1 : count + n;
    if (idx < 0 || idx >= count) {
      throw new Error(`PrismRT: OBJ line ${lineNo}: ${kind} index ${n} out of range (${count} defined) in face vertex "${token}"`);
    }
    return idx;
  };

  for (const { text: line, lineNo } of _logicalLines(text)) {
    const { keyword, args, rest } = _splitLine(line);
    switch (keyword) {
      case 'v': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: v requires at least 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: vertex x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: vertex y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: vertex z`);
        positions.push(x, y, z);
        break;
      }
      case 'vt': {
        if (args.length < 1) throw new Error(`PrismRT: OBJ line ${lineNo}: vt requires at least 1 number (u [v] [w])`);
        const u = _parseNumber(args[0], `OBJ line ${lineNo}: texcoord u`);
        const v = args.length >= 2 ? _parseNumber(args[1], `OBJ line ${lineNo}: texcoord v`) : 0;
        texcoords.push(u, v);
        break;
      }
      case 'vn': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: vn requires 3 numbers (x y z)`);
        const x = _parseNumber(args[0], `OBJ line ${lineNo}: normal x`);
        const y = _parseNumber(args[1], `OBJ line ${lineNo}: normal y`);
        const z = _parseNumber(args[2], `OBJ line ${lineNo}: normal z`);
        const len = Math.hypot(x, y, z);
        if (!(len > 1e-12)) throw new Error(`PrismRT: OBJ line ${lineNo}: vn vector (${args[0]} ${args[1]} ${args[2]}) has zero length and cannot be normalized`);
        normals.push(x / len, y / len, z / len);
        break;
      }
      case 'f': {
        if (args.length < 3) throw new Error(`PrismRT: OBJ line ${lineNo}: face requires at least 3 vertices (got ${args.length})`);
        const corners = new Array(args.length);
        for (let i = 0; i < args.length; i++) {
          const token = args[i];
          const parts = token.split('/');
          if (parts.length > 3 || parts[0] === '') throw new Error(`PrismRT: OBJ line ${lineNo}: invalid face vertex "${token}"`);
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
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: "${keyword}" requires a name`);
        currentGroup = rest;
        break;
      }
      case 'usemtl': {
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: usemtl requires a material name`);
        currentMaterialName = rest;
        break;
      }
      case 'mtllib': {
        if (!rest) throw new Error(`PrismRT: OBJ line ${lineNo}: mtllib requires a file name`);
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

  root.userData.warnings = warnings;
  root.userData.materials = materials;
  return { root, materials, warnings };
}

// ---------- loadOBJ ----------

function _resolveUrl(value, base, label) {
  try {
    return new URL(value, base).href;
  } catch (err) {
    throw new Error(`PrismRT: ${label}: invalid URL "${value}"`);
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
    throw new Error(`PrismRT: ${label}: fetch "${resolvedUrl}" failed (${reason})`);
  }
  if (_isFailedResponse(res)) {
    const status = res && typeof res.status === 'number' ? res.status : 'unknown';
    const statusText = res && typeof res.statusText === 'string' && res.statusText ? ` ${res.statusText}` : '';
    throw new Error(`PrismRT: ${label}: fetch "${resolvedUrl}" failed (HTTP ${status}${statusText})`);
  }
  let body;
  try {
    body = await res.text();
  } catch (err) {
    const reason = err && err.message ? err.message : String(err);
    throw new Error(`PrismRT: ${label}: reading response from "${resolvedUrl}" failed (${reason})`);
  }
  if (typeof body !== 'string') throw new Error(`PrismRT: ${label}: response from "${resolvedUrl}" is not text`);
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

/**
 * 由 URL 載入 OBJ，並視情況抓取 mtllib（或使用 opts.mtlText / opts.mtlUrl）。
 * MTL 抓取失敗僅記錄 warning 並繼續；OBJ 本身抓取失敗則 throw。
 */
export async function loadOBJ(url, options = {}) {
  if (typeof url !== 'string' || url.trim().length === 0) throw new Error('PrismRT: loadOBJ requires a non-empty url string');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new Error('PrismRT: loadOBJ options must be an object');
  const mtlUrl = options.mtlUrl;
  if (mtlUrl !== undefined && mtlUrl !== null && (typeof mtlUrl !== 'string' || mtlUrl.trim().length === 0)) {
    throw new Error('PrismRT: loadOBJ mtlUrl must be a non-empty string');
  }
  const flipV = options.flipV === undefined ? true : options.flipV;
  if (typeof flipV !== 'boolean') throw new Error('PrismRT: loadOBJ flipV must be a boolean');
  const name = options.name ?? 'obj_root';
  if (typeof name !== 'string') throw new Error('PrismRT: loadOBJ name must be a string');
  let mtlSource;
  if (options.mtlText !== undefined && options.mtlText !== null) mtlSource = _joinMtlText(options.mtlText, 'loadOBJ');
  if (typeof fetch !== 'function') throw new Error('PrismRT: loadOBJ requires global fetch');

  const rawUrl = url.trim();
  const locationHref = globalThis.location && typeof globalThis.location.href === 'string' && globalThis.location.href.length > 0
    ? globalThis.location.href
    : 'http://localhost/';
  const objUrl = _resolveUrl(rawUrl, locationHref, 'loadOBJ url');
  const objText = await _fetchText(objUrl, `loadOBJ "${rawUrl}"`);

  const fetchWarnings = [];
  if (mtlSource === undefined) {
    let mtlNames = _collectMtllibs(objText);
    if (mtlUrl !== undefined && mtlUrl !== null) {
      const replacement = mtlUrl.trim();
      mtlNames = mtlNames.length > 0 ? [replacement, ...mtlNames.slice(1)] : [replacement];
    }
    const mtlTexts = [];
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
      mtlTexts.push(body);
    }
    if (mtlTexts.length > 0) mtlSource = mtlTexts.join('\n');
  }

  const parsed = parseOBJ(objText, { mtlText: mtlSource, flipV, name });
  const warnings = fetchWarnings.concat(parsed.warnings);
  parsed.root.userData.warnings = warnings;
  parsed.root.userData.materials = parsed.materials;
  return parsed.root;
}
