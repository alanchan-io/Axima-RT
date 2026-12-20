// PrismRT shader_loader.js — WGSL 來源載入（內聯優先，否則 fetch URL）與組裝（含自訂程序化片段注入）

import { getCustomProceduralEntries, getProceduralVersion } from '../core/material.js';

export const SHADER_ENTRIES = Object.freeze(['pathtrace', 'hybrid', 'denoise', 'blit', 'bloom', 'flare', 'ssao', 'composite']);

const ENTRY_FILES = {
  pathtrace: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'bvh.wgsl', 'pathtrace.wgsl'],
  hybrid: ['common.wgsl', 'procedural.wgsl', 'bsdf.wgsl', 'hybrid.wgsl'],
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
  if (!KNOWN_SHADERS.has(name)) throw new Error(`PrismRT: unknown shader file "${name}"`);
  const promise = (async () => {
    // <prism-dev-fetch>
    // 開發模式（未打包、無內聯表）才以相對 URL 讀取 .wgsl；單檔打包時 scripts/bundle.mjs 會把此區塊換成丟錯
    const url = new URL(`../shaders/${name}`, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`PrismRT: failed to load shader "${name}" from ${url} (HTTP ${res.status})`);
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
    throw new Error('PrismRT: procedural.wgsl missing custom injection markers');
  }
  if (entries.length === 0) {
    return proceduralSrc.replace(fnMarker, '').replace(switchMarker, '');
  }
  const functions = entries.map((e) => `// custom procedural: ${e.fnName} (id ${e.id})\n${e.wgsl}`).join('\n\n');
  const cases = entries.map((e) => `    case ${e.id}u: { return ${e.fnName}(p, n, curv, seed); }`).join('\n');
  const switchCode = `  switch (id) {\n${cases}\n    default: { return ProcSample(vec3f(1.0), 0.0, 0.0, 1.0); }\n  }`;
  return proceduralSrc.replace(fnMarker, functions).replace(switchMarker, switchCode);
}

/** 載入並組裝指定 entry 的完整 WGSL 字串 */
export async function loadShader(entry) {
  if (!ENTRY_FILES[entry]) throw new Error(`PrismRT: unknown shader entry "${entry}"`);
  const files = ENTRY_FILES[entry];
  const key = files.includes('procedural.wgsl') ? `${entry}:${getProceduralVersion()}` : entry;
  if (assembledCache.has(key)) return assembledCache.get(key);
  const promise = (async () => {
    const parts = [];
    for (const file of files) {
      let src = await loadRaw(file);
      if (file === 'procedural.wgsl') src = injectCustomProcedurals(src);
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
