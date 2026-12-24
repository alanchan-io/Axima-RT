// Axima-RT shader_loader.js — WGSL 來源載入（內聯優先，否則 fetch URL）與組裝（含自訂程序化片段注入）

import { getCustomProceduralEntries, getProceduralVersion } from '../core/material.js';

export const SHADER_ENTRIES = Object.freeze(['pathtrace', 'hybrid', 'denoise', 'blit', 'bloom', 'flare', 'ssao', 'composite', 'ibl']);

const ENTRY_FILES = {
  pathtrace: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'bvh.wgsl', 'pathtrace.wgsl'],
  hybrid: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'hybrid.wgsl'],
  // IBL 需 skyRadiance（bsdf.wgsl），而 bsdf 的 buildSurface 依賴 procedural.wgsl，故一併拼接
  ibl: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'ibl_prefilter.wgsl'],
  denoise: ['common.wgsl', 'denoise_atrous.wgsl'],
  blit: ['common.wgsl', 'blit.wgsl'],
  bloom: ['common.wgsl', 'bloom.wgsl'],
  flare: ['common.wgsl', 'flare.wgsl'],
  ssao: ['common.wgsl', 'hybrid_ao.wgsl'],
  composite: ['common.wgsl', 'hybrid_composite.wgsl'],
};
const KNOWN_SHADERS = new Set(Object.values(ENTRY_FILES).flat());

const rawCache = new Map(); // filename -> Promise<string>
// key：含程序化片段的 entry 為 `${entry}:${version}`，其餘固定為 `${entry}`（不含程序化程式碼）
const assembledCache = new Map();

export function clearShaderCache() {
  assembledCache.clear();
}

async function loadRaw(name) {
  const inline = typeof globalThis !== 'undefined'
    ? (globalThis.__PRISM_INLINE_SHADERS__ || globalThis.INLINED_SHADERS)
    : undefined;
  if (inline && typeof inline[name] === 'string') {
    return inline[name];
  }
  if (rawCache.has(name)) return rawCache.get(name);
  if (!KNOWN_SHADERS.has(name)) throw new Error(`Axima-RT: unknown shader file "${name}"`);
  const promise = (async () => {
    // <prism-dev-fetch>
    // 開發模式（未打包、無內聯表）才以相對 URL 讀取 .wgsl；單檔打包時 scripts/bundle.mjs 會把此區塊換成丟錯
    const url = new URL(`../shaders/${name}`, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Axima-RT: failed to load shader "${name}" from ${url} (HTTP ${res.status})`);
    return res.text();
    // </prism-dev-fetch>
  })();
  rawCache.set(name, promise);
  try {
    return await promise;
  } catch (err) {
    rawCache.delete(name);
    throw err;
  }
}

function injectCustomProcedurals(proceduralSrc) {
  const entries = getCustomProceduralEntries();
  const fnMarker = '// __PRISM_CUSTOM_FUNCTIONS__';
  const switchMarker = '// __PRISM_CUSTOM_SWITCH__';
  if (!proceduralSrc.includes(fnMarker) || !proceduralSrc.includes(switchMarker)) {
    throw new Error('Axima-RT: procedural.wgsl missing custom injection markers');
  }
  if (entries.length === 0) {
    return proceduralSrc.replace(fnMarker, '').replace(switchMarker, '');
  }
  const functions = entries.map((e) => `// custom procedural: ${e.fnName} (id ${e.id})\n${e.wgsl}`).join('\n\n');
  const cases = entries.map((e) => `    case ${e.id}u: { return ${e.fnName}(p, n, curv, seed); }`).join('\n');
  const switchCode = `  switch (id) {\n${cases}\n    default: { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }\n  }`;
  return proceduralSrc.replace(fnMarker, functions).replace(switchMarker, switchCode);
}

/**
 * M12：bsdf.wgsl 的 buildSurface 共用 4 參數 atlasSample。
 * atlasSample 已改為 5 參數（末位 lod），故依 entry 改寫呼叫：
 * - compute / ibl：補上 lod = 0；- hybrid fragment：改呼叫 atlasSampleAuto（以 dpdx/dpdy 算 lod）。
 * 以括號深度配對，避免誤傷 `(texFlags & ...)` 內的括號。
 */
function rewriteAtlasCalls(src, auto) {
  const needle = 'atlasSample(';
  let out = '';
  let cursor = 0;
  while (true) {
    const at = src.indexOf(needle, cursor);
    if (at < 0) { out += src.slice(cursor); break; }
    let depth = 0;
    let end = at + needle.length - 1;
    for (; end < src.length; end++) {
      const ch = src[end];
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (depth === 0) break; }
    }
    if (end >= src.length) throw new Error('Axima-RT: unbalanced atlasSample call in bsdf.wgsl');
    const args = src.slice(at + needle.length, end);
    out += src.slice(cursor, at);
    out += auto ? `atlasSampleAuto(${args})` : `atlasSample(${args}, 0)`;
    cursor = end + 1;
  }
  return out;
}

/** 載入並組裝指定 entry 的完整 WGSL 字串 */
export async function loadShader(entry) {
  if (!ENTRY_FILES[entry]) throw new Error(`Axima-RT: unknown shader entry "${entry}"`);
  const files = ENTRY_FILES[entry];
  const key = files.includes('procedural.wgsl') ? `${entry}:${getProceduralVersion()}` : entry;
  if (assembledCache.has(key)) return assembledCache.get(key);
  const promise = (async () => {
    const parts = [];
    for (const file of files) {
      let src = await loadRaw(file);
      if (file === 'procedural.wgsl') src = injectCustomProcedurals(src);
      if (file === 'bsdf.wgsl') {
        // M11 相容修正：CameraUBO 時間在 lens.z（apertureRadius, focusDistance, time, pad）
        src = src.replaceAll('camera.time', 'camera.lens.z');
        src = rewriteAtlasCalls(src, entry === 'hybrid');
      }
      parts.push(`// ===== ${file} =====\n${src}`);
    }
    return parts.join('\n\n');
  })();
  assembledCache.set(key, promise);
  try {
    return await promise;
  } catch (err) {
    assembledCache.delete(key);
    throw err;
  }
}
