#!/usr/bin/env node
// Axima-RT 零依賴打包工具（僅使用 Node.js 內建模組）
// 用法：
//   node scripts/bundle.mjs                                       產生 dist/axirma-rt.js、空白範本與 examples 單檔 HTML
//   node scripts/bundle.mjs --lib-only                            僅產生 dist/axirma-rt.js
//   node scripts/bundle.mjs --html <輸入.html> --out <輸出.html>   將任一引入 src/index.js 或 dist/axirma-rt.js 的頁面壓成單檔 HTML

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const SHADERS = join(SRC, 'shaders');
const OUT_DIR = join(ROOT, 'dist');
const EXAMPLES_DIR = join(ROOT, 'examples');
const ENTRY = 'index.js';
const LIB_FILE = join(OUT_DIR, 'axirma-rt.js');
const TEMPLATE_FILE = join(OUT_DIR, 'axirma-rt-standalone-template.html');
const SRC_ENTRY_PATH = resolve(SRC, ENTRY);
const DIST_LIB_PATH = resolve(LIB_FILE);

// 單檔 HTML 內禁止出現的樣式（外部依賴、網路請求、ES 模組語法）
const FORBIDDEN_HTML_PATTERNS = [
  { name: '外部 <script src=...>', re: /<script\b[^>]*\bsrc\s*=/i },
  { name: '外部 <link href=...>', re: /<link\b[^>]*\bhref\s*=/i },
  { name: 'fetch( 呼叫', re: /\bfetch\s*\(/ },
  { name: 'ES import ... from 語句', re: /^[ \t]*import\s+[^;]*\bfrom\s*["'][^"']+["']/m },
  { name: 'ES export 語句', re: /^[ \t]*export\s+(?:default|const|let|var|function|class|async|\{|\*)/m },
  { name: 'import.meta', re: /import\.meta\b/ },
  { name: 'type="module" 腳本', re: /\btype\s*=\s*["']?module\b/i },
];

function fail(msg) { throw new Error(`Axima-RT bundle: ${msg}`); }

// ---------------------------------------------------------------------------
// 1) 模組解析與轉換（自 src/ 入口 BFS 收集，factory 註冊表隔離作用域）
// ---------------------------------------------------------------------------

function resolveId(fromId, spec) {
  if (!spec.startsWith('.')) fail(`only relative imports are supported ("${spec}" in ${fromId})`);
  const dir = posix.dirname(fromId);
  const joined = posix.normalize(posix.join(dir, spec));
  if (joined.startsWith('..')) fail(`import escapes src/: "${spec}" in ${fromId}`);
  if (!existsSync(join(SRC, joined))) fail(`import target not found: "${spec}" from ${fromId}`);
  return joined;
}

function parseNames(list, label = 'specifier') {
  return list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
    if (!m) fail(`invalid ${label} "${s}"`);
    return { orig: m[1], alias: m[2] || m[1] };
  });
}

function transformModule(id, source) {
  let code = source;
  const imports = [];
  const localExports = [];
  const reexports = [];
  const starExports = [];
  let tmp = 0;

  if (/^\s*export\s+default\b/m.test(code)) fail(`${id}: default export is forbidden`);
  if (/^\s*import\s+\*/.test(code)) fail(`${id}: "import * as" is forbidden`);

  code = code.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/gm, (_m, names, spec) => {
    const target = resolveId(id, spec);
    imports.push(target);
    const parts = parseNames(names).map(({ orig, alias }) => (orig === alias ? orig : `${orig}: ${alias}`));
    return `const { ${parts.join(', ')} } = __req(${JSON.stringify(target)});`;
  });

  code = code.replace(/^export\s*\*\s*from\s*['"]([^'"]+)['"];?/gm, (_m, spec) => {
    const target = resolveId(id, spec);
    imports.push(target);
    starExports.push(target);
    const r = `__r${tmp++}`;
    return `const ${r} = __req(${JSON.stringify(target)}); for (const __k in ${r}) { if (__k !== 'default') __exports[__k] = ${r}[__k]; }`;
  });

  code = code.replace(/^export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?/gm, (_m, names, spec) => {
    const target = resolveId(id, spec);
    imports.push(target);
    const r = `__r${tmp++}`;
    const parsed = parseNames(names);
    const assigns = parsed.map(({ orig, alias }) => `__exports[${JSON.stringify(alias)}] = ${r}[${JSON.stringify(orig)}];`);
    for (const n of parsed) reexports.push({ from: target, orig: n.orig, alias: n.alias });
    return `{ const ${r} = __req(${JSON.stringify(target)}); ${assigns.join(' ')} }`;
  });

  code = code.replace(/^export\s*\{([^{}]*?)\}\s*;?/gm, (_m, names) => {
    for (const n of parseNames(names)) localExports.push({ name: n.orig, alias: n.alias });
    return '';
  });

  // 解析 `export const a = 1, b = 2;` 的其餘 declarator（僅支援頂層具名識別碼；其餘大聲失敗）
  const extraDeclarators = (fromIndex, modId) => {
    const names = [];
    let i = fromIndex;
    let depth = 0;
    const n = code.length;
    while (i < n) {
      const ch = code[i];
      if (ch === '/' && code[i + 1] === '/') { const nl = code.indexOf('\n', i); i = nl < 0 ? n : nl + 1; continue; }
      if (ch === '/' && code[i + 1] === '*') { const end = code.indexOf('*/', i + 2); if (end < 0) fail(`${modId}: unterminated block comment`); i = end + 2; continue; }
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch; i++;
        while (i < n && code[i] !== quote) { if (code[i] === '\\') i++; i++; }
        i++; continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') { depth++; i++; continue; }
      if (ch === ')' || ch === ']' || ch === '}') { depth--; i++; continue; }
      if (depth === 0 && ch === ';') break;
      if (depth === 0 && ch === ',') {
        i++;
        while (i < n && /\s/.test(code[i])) i++;
        const m = /^[A-Za-z_$][\w$]*/.exec(code.slice(i));
        if (!m) fail(`${modId}: unsupported export declaration (unparseable declarator near: ${code.slice(i, i + 40).replace(/\n/g, ' ')})`);
        names.push(m[0]);
        i += m[0].length;
        continue;
      }
      i++;
    }
    return names;
  };

  code = code.replace(/^export\s+(async\s+)?(function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm, (m, asyncKw, kind, name, offset) => {
    if (kind === 'let' || kind === 'var') fail(`${id}: "export ${kind}" is not supported by the bundler (use const or export {} assignment)`);
    localExports.push({ name, alias: name });
    if (kind === 'const' && !asyncKw) {
      for (const extra of extraDeclarators(offset + m.length, id)) localExports.push({ name: extra, alias: extra });
    }
    return `${asyncKw || ''}${kind} ${name}`;
  });

  const leftover = code.match(/^export\b.*$/m);
  if (leftover) fail(`${id}: unsupported export syntax: ${leftover[0].slice(0, 80)}`);
  const leftoverImport = code.match(/^import\b.*$/m);
  if (leftoverImport) fail(`${id}: unsupported import syntax: ${leftoverImport[0].slice(0, 80)}`);

  const exportAssigns = localExports.map(({ name, alias }) => `__exports[${JSON.stringify(alias)}] = ${name};`);
  const body = `${code.trimEnd()}\n${exportAssigns.join('\n')}\n`;
  return { id, body, imports, localExports, reexports, starExports };
}

function collectExports(id, mods, memo = new Map(), visiting = new Set()) {
  if (memo.has(id)) return memo.get(id);
  if (visiting.has(id)) fail(`circular export * chain at ${id}`);
  visiting.add(id);
  const mod = mods.get(id);
  const names = new Set();
  for (const e of mod.localExports) names.add(e.alias);
  for (const e of mod.reexports) names.add(e.alias);
  for (const from of mod.starExports) {
    for (const n of collectExports(from, mods, memo, visiting)) names.add(n);
  }
  visiting.delete(id);
  memo.set(id, names);
  return names;
}

function collectModules() {
  const mods = new Map();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const id = queue.shift();
    if (mods.has(id)) continue;
    const path = join(SRC, id);
    if (!existsSync(path)) fail(`module not found: src/${id}`);
    const source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    const mod = transformModule(id, source);
    mods.set(id, mod);
    for (const dep of mod.imports) if (!mods.has(dep)) queue.push(dep);
  }
  return mods;
}

/** 依靜態 import 相依拓撲排序（相依在前、入口在後）；循環匯入大聲丟錯 */
function topoSort(mods) {
  const order = [];
  const state = new Map(); // 1 = visiting, 2 = done
  const stack = [];
  const visit = (id) => {
    const s = state.get(id);
    if (s === 2) return;
    if (s === 1) {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ');
      fail(`circular import detected: ${cycle}`);
    }
    state.set(id, 1);
    stack.push(id);
    const mod = mods.get(id);
    if (!mod) fail(`missing module during topo sort: ${id}`);
    for (const dep of mod.imports) visit(dep);
    stack.pop();
    state.set(id, 2);
    order.push(id);
  };
  visit(ENTRY);
  if (order.length !== mods.size) fail(`topo sort covered ${order.length}/${mods.size} modules (unreachable module?)`);
  return order;
}

// ---------------------------------------------------------------------------
// 2) WGSL 內聯表：逐項 JSON.stringify 跳脫（不用範本字串硬塞，避免反引號、${ 或反斜線損壞語法）
// ---------------------------------------------------------------------------

function readShaders() {
  const files = readdirSync(SHADERS).filter((f) => f.endsWith('.wgsl')).sort();
  if (files.length === 0) fail('no .wgsl files found in src/shaders');
  return files.map((f) => [f, readFileSync(join(SHADERS, f), 'utf8').replace(/\r\n/g, '\n')]);
}

function buildInlineShadersCode(shaders) {
  const lines = shaders.map(([name, src]) => `  ${JSON.stringify(name)}: ${JSON.stringify(src)},`);
  return `const INLINED_SHADERS = {\n${lines.join('\n')}\n};`;
}

// ---------------------------------------------------------------------------
// 3) 單檔（standalone）模組轉換：停用開發模式 fetch 與外部網路 fetch
// ---------------------------------------------------------------------------

const DEV_FETCH_BLOCK = /\/\/ <prism-dev-fetch>[\s\S]*?\/\/ <\/prism-dev-fetch>/;
const NET_FETCH_MODULES = new Set(['importers/obj_loader.js', 'importers/glb_loader.js', 'importers/hdr_loader.js', 'importers/image_loader.js']);

function toStandaloneModule(id, body) {
  if (id === 'renderer/shader_loader.js') {
    if (!DEV_FETCH_BLOCK.test(body)) fail('shader_loader.js missing <prism-dev-fetch> markers');
    // 內聯表已優先命中；走到 fetch 區塊代表 shader 未被內聯，直接大聲丟錯
    return body.replace(DEV_FETCH_BLOCK, 'throw new Error("Axima-RT: shader \'" + name + "\' is not inlined in this standalone build");');
  }
  if (NET_FETCH_MODULES.has(id)) {
    // 單檔模式停用外部網路請求：改呼叫外殼的 __prismNetFetch（data: URI 仍可解碼，其餘丟錯）
    return body.replace(/\bfetch\s*\(/g, '__prismNetFetch(');
  }
  return body;
}

// ---------------------------------------------------------------------------
// 4) 函式庫輸出（ESM 供 dist/axirma-rt.js；IIFE 供單檔 HTML 內嵌）
// ---------------------------------------------------------------------------

function assertStandaloneLibrarySafe(code) {
  if (/\bfetch\s*\(/.test(code)) fail('standalone library still contains a fetch( call');
  if (/import\.meta\b/.test(code)) fail('standalone library still contains import.meta');
  if (/^[ \t]*(?:import|export)\s/m.test(code)) fail('standalone library still contains ES import/export statements');
  try {
    new vm.Script(code, { filename: 'axirma-rt.standalone.iife.js' });
  } catch (err) {
    fail(`standalone library syntax error: ${err.message}`);
  }
}

function generateLibrary({ format }) {
  if (format !== 'esm' && format !== 'iife') fail(`unknown library format "${format}"`);
  const standalone = format === 'iife';
  const mods = collectModules();
  const order = topoSort(mods);
  const shaders = readShaders();

  const parts = [];
  if (standalone) {
    parts.push('(function () {');
    parts.push("'use strict';");
  }
  parts.push(standalone
    ? '// Axima-RT — 單檔 IIFE 打包產物（由 scripts/bundle.mjs 自動生成，請勿手動編輯）'
    : '// Axima-RT — 單檔 ESM 打包產物（由 scripts/bundle.mjs 自動生成，請勿手動編輯）');
  parts.push('// 內聯全部模組與 WGSL；來源：src/');
  parts.push(`// modules: ${mods.size}, shaders: ${shaders.length}`);
  if (standalone) {
    parts.push('if (globalThis.__PRISM_INLINE_SHADERS__) { throw new Error("Axima-RT standalone: bundle already loaded on this page"); }');
  }
  parts.push('');
  parts.push(buildInlineShadersCode(shaders));
  parts.push('globalThis.__PRISM_INLINE_SHADERS__ = INLINED_SHADERS;');
  parts.push('');
  parts.push('const __factories = Object.create(null);');
  parts.push('function __def(id, factory) { __factories[id] = factory; }');
  parts.push('');
  for (const id of order) {
    const mod = mods.get(id);
    const body = standalone ? toStandaloneModule(id, mod.body) : mod.body;
    parts.push(`// ---- ${id} ----`);
    parts.push(`__def(${JSON.stringify(id)}, function(__exports, __req) {`);
    parts.push(body);
    parts.push('});');
    parts.push('');
  }
  parts.push('const __cache = Object.create(null);');
  parts.push('function __load(id) {');
  parts.push('  const cached = __cache[id];');
  parts.push('  if (cached) return cached;');
  parts.push('  const factory = __factories[id];');
  parts.push('  if (!factory) throw new Error("Axima-RT bundle: missing module " + id);');
  parts.push('  const exports = {};');
  parts.push('  __cache[id] = exports;');
  parts.push('  factory(exports, __load);');
  parts.push('  return exports;');
  parts.push('}');
  parts.push(`const __entry = __load(${JSON.stringify(ENTRY)});`);
  parts.push('');
  const exportNames = [...collectExports(ENTRY, mods)].sort();
  if (format === 'esm') {
    for (const name of exportNames) parts.push(`export const ${name} = __entry[${JSON.stringify(name)}];`);
    parts.push('');
  } else {
    parts.push('const __bundle = Object.create(null);');
    for (const name of exportNames) parts.push(`__bundle[${JSON.stringify(name)}] = __entry[${JSON.stringify(name)}];`);
    parts.push('globalThis.__Axima-RT_Bundle = __bundle;');
    parts.push('');
    parts.push('})();');
    parts.push('');
  }
  const code = parts.join('\n');
  if (standalone) assertStandaloneLibrarySafe(code);
  return { code, moduleCount: mods.size, shaderCount: shaders.length, exportNames };
}

// ---------------------------------------------------------------------------
// 5) 單檔 HTML 外殼：跳脫 </script>、classic <script> + async IIFE、繁中錯誤提示
// ---------------------------------------------------------------------------

/** 不分大小寫把 </script 替換成 <\/script，防止 HTML 解析器提前關閉 <script> */
export function escapeForScriptTag(code) {
  return code.replace(/<\/script/gi, (m) => `<\\/${m.slice(2)}`);
}

function buildStandaloneErrorSnippet() {
  return [
    '  var __prismFatalShown = false;',
    '  function __prismShowFatal(err) {',
    '    if (__prismFatalShown) return;',
    '    __prismFatalShown = true;',
    '    var msg = err && err.message ? err.message : String(err);',
    "    var text = 'Axima-RT 無法啟動：' + msg + '\\n\\n可能原因：此瀏覽器環境未啟用 WebGPU（舊版瀏覽器，或以 file:// 開啟時被停用），或場景初始化失敗。\\n請改用支援 WebGPU 的最新版 Chrome / Edge / Firefox / Safari，或改以本機 HTTP 伺服器開啟（例：執行 node scripts/serve.mjs 後瀏覽 http://127.0.0.1:8765/）。';",
    "    var el = document.getElementById('loading');",
    '    if (el) {',
    "      el.style.display = 'flex';",
    "      el.style.whiteSpace = 'pre-wrap';",
    "      el.style.padding = '24px';",
    '      el.textContent = text;',
    '    } else {',
    "      var box = document.createElement('pre');",
    "      box.style.cssText = 'position:fixed;inset:0;margin:0;padding:28px;background:#0b0c0e;color:#e9edf2;font:13px/1.7 ui-monospace,Consolas,monospace;white-space:pre-wrap;z-index:99;';",
    '      box.textContent = text;',
    '      (document.body || document.documentElement).appendChild(box);',
    '    }',
    "    if (typeof console !== 'undefined' && console.error) console.error(err);",
    '  }',
    '  window.__prismShowFatal = __prismShowFatal;',
    "  window.addEventListener('error', function (e) { if (!window.__prismBooted) __prismShowFatal(e.error || e.message); });",
    "  window.addEventListener('unhandledrejection', function (e) { if (!window.__prismBooted) __prismShowFatal(e.reason || e.message); });",
  ];
}

function buildAppScript(userCode, bindings) {
  const destructure = bindings.length > 0
    ? `      const { ${bindings.map((b) => (b.orig === b.alias ? b.orig : `${b.orig}: ${b.alias}`)).join(', ')} } = globalThis.__Axima-RT_Bundle;`
    : null;
  const lines = [
    '(function () {',
    "  'use strict';",
    ...buildStandaloneErrorSnippet(),
    '  // 單檔模式停用外部網路請求；data: URI 仍交給原生 fetch 解碼',
    '  globalThis.__prismNetFetch = function (input, init) {',
    "    var url = typeof input === 'string' ? input : (input && input.url) || String(input);",
    '    if (/^data:/i.test(url)) {',
    "      var nativeFetch = globalThis['fetch'];",
    "      if (typeof nativeFetch !== 'function') return Promise.reject(new Error('Axima-RT: 此環境沒有 fetch 可解碼 data: URI'));",
    '      return nativeFetch.call(globalThis, input, init);',
    '    }',
    "    return Promise.reject(new Error('Axima-RT: 單檔獨立模式停用外部網路請求（' + url + '）；請以 data: URI 內嵌資源'));",
    '  };',
    '  if (!navigator.gpu) {',
    "    __prismShowFatal(new Error('navigator.gpu 不存在（WebGPU 未啟用）'));",
    '    return;',
    '  }',
    '  async function main() {',
    '    try {',
  ];
  if (destructure) lines.push(destructure);
  lines.push(userCode.replace(/\r\n/g, '\n').replace(/\s+$/, ''));
  lines.push('      window.__prismBooted = true;');
  lines.push('    } catch (err) {');
  lines.push('      __prismShowFatal(err);');
  lines.push('    }');
  lines.push('  }');
  lines.push('  main();');
  lines.push('})();');
  lines.push('');
  return lines.join('\n');
}

/** 依 HTML 解析語意切出 <script> 區塊（內容中第一個 </script 即為結束）；回傳 { attrs, code }[] 與區塊外殘留文字 */
function splitScriptBlocks(html, label) {
  const blocks = [];
  const remainder = [];
  const openRe = /<script(?=[\s/>])/gi;
  const closeRe = /<\/script(?=[\s/>])/gi;
  let cursor = 0;
  while (cursor < html.length) {
    openRe.lastIndex = cursor;
    const open = openRe.exec(html);
    if (!open) break;
    remainder.push(html.slice(cursor, open.index));
    const openEnd = html.indexOf('>', open.index);
    if (openEnd === -1) fail(`${label}: <script> 起始標籤未閉合`);
    const attrs = html.slice(open.index + 7, openEnd);
    closeRe.lastIndex = openEnd + 1;
    const close = closeRe.exec(html);
    if (!close) fail(`${label}: <script> 缺少對應的結束標籤（可能有未跳脫的 </script）`);
    const closeEnd = html.indexOf('>', close.index);
    if (closeEnd === -1) fail(`${label}: script 結束標籤未閉合`);
    blocks.push({ attrs, code: html.slice(openEnd + 1, close.index) });
    cursor = closeEnd + 1;
  }
  remainder.push(html.slice(cursor));
  return { blocks, remainder: remainder.join('') };
}

/** 掃描單檔 HTML：禁止外部依賴／ES 模組語法、檢查 <script> 成對、逐塊以 vm.Script 驗證語法 */
function finalizeStandaloneHtml(label, html) {
  for (const { name, re } of FORBIDDEN_HTML_PATTERNS) {
    const m = html.match(re);
    if (m) fail(`${label}: 單檔輸出不允許「${name}」：${String(m[0]).slice(0, 100).replace(/\s+/g, ' ')}`);
  }
  const { blocks, remainder } = splitScriptBlocks(html, label);
  if (/<\/script/i.test(remainder)) fail(`${label}: <script> 區塊外出現未成對的 </script`);
  if (/<script/i.test(remainder)) fail(`${label}: <script> 區塊外出現未成對的 <script`);
  if (blocks.length === 0) fail(`${label}: 找不到任何 <script> 區塊`);
  let index = 0;
  for (const block of blocks) {
    index++;
    if (/\bsrc\s*=/i.test(block.attrs)) fail(`${label}: script #${index} 含 src 屬性`);
    if (block.code.trim() === '') continue;
    try {
      new vm.Script(block.code, { filename: `${label}#script${index}` });
    } catch (err) {
      fail(`${label}: script #${index} 語法錯誤：${err.message}`);
    }
  }
  return html;
}

// ---------------------------------------------------------------------------
// 6) 通用 HTML 打包：--html <輸入.html> --out <輸出.html>
// ---------------------------------------------------------------------------

function dedupeBindings(list, label) {
  const byAlias = new Map();
  for (const b of list) {
    const prev = byAlias.get(b.alias);
    if (prev && prev.orig !== b.orig) fail(`${label}: 匯入別名 "${b.alias}" 衝突（${prev.orig} vs ${b.orig}）`);
    if (!prev) byAlias.set(b.alias, b);
  }
  return [...byAlias.values()];
}

function inlineLocalStylesheets(html, inputPath, label) {
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) return tag;
    const m = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!m) fail(`${label}: <link rel="stylesheet"> 缺少 href`);
    const href = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
      fail(`${label}: 單檔模式不支援外部樣式表 "${href}"（請改為本地檔案或內聯 <style>）`);
    }
    const cssPath = resolve(dirname(inputPath), href);
    if (!existsSync(cssPath)) fail(`${label}: 找不到樣式表 "${href}"（${cssPath}）`);
    const css = readFileSync(cssPath, 'utf8');
    return `<style>\n${css}\n</style>`;
  });
}

const INLINE_IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', hdr: 'image/vnd.radiance' };

/**
 * M20：掃描頁面內以字串字面量引用的本地圖片／HDR 檔（如 loadImagePixels('./assets/wood.png')、
 * loadTextureInto(atlas, 'wood', 'tex/wood.png')、sky: { hdri: 'env.hdr' }），轉為 data: URI 表
 * `globalThis.__PRISM_INLINE_ASSETS__`，令同一份場景程式碼在單檔模式也能取得貼圖（零外部請求）。
 */
function collectInlineImages(html, inputPath, label) {
  const assets = {};
  const re = /(['"])([^'"\n\r]+\.(?:png|jpe?g|webp|hdr))\1/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const spec = m[2];
    if (spec.startsWith('data:') || /^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) continue;
    if (Object.prototype.hasOwnProperty.call(assets, spec)) continue;
    const filePath = resolve(dirname(inputPath), spec);
    if (!existsSync(filePath)) continue; // 可能只是輸出檔名或範例字串
    try {
      if (!statSync(filePath).isFile()) continue;
    } catch (err) {
      fail(`${label}: 無法讀取內聯圖片 "${spec}"（${filePath}）：${err.message}`);
    }
    const ext = spec.toLowerCase().split('.').pop();
    const mime = INLINE_IMAGE_MIME[ext] || 'application/octet-stream';
    assets[spec] = `data:${mime};base64,${readFileSync(filePath).toString('base64')}`;
  }
  return assets;
}

function packHtml(htmlText, { inputPath, label, libIife, exportNames }) {
  const exportSet = new Set(exportNames);
  let html = inlineLocalStylesheets(htmlText.replace(/\r\n/g, '\n'), inputPath, label);
  let injectedLib = false;
  let prismScripts = 0;
  const inlineAssets = collectInlineImages(html, inputPath, label);
  const inlineAssetsJson = Object.keys(inlineAssets).length > 0 ? JSON.stringify(inlineAssets) : null;

  html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (_whole, attrs, code) => {
    if (/\bsrc\s*=/i.test(attrs)) fail(`${label}: 單檔模式不支援外部 <script src=...>（${attrs.trim()}）`);
    const isModule = /\btype\s*=\s*["']?module\b/i.test(attrs);
    if (!isModule) return _whole; // 一般 classic script 原樣保留
    if (/import\.meta\b/.test(code)) fail(`${label}: module script 使用了 import.meta，單檔模式不支援`);

    const bindings = [];
    let prismImports = 0;
    const stripped = code.replace(/^[ \t]*import\s+(?:(\{[\s\S]*?\})\s+from\s+)?['"]([^'"]+)['"]\s*;?/gm, (_m, braces, spec) => {
      const candidate = resolve(dirname(inputPath), spec);
      if (candidate !== SRC_ENTRY_PATH && candidate !== DIST_LIB_PATH) {
        fail(`${label}: module script 匯入非 Axima-RT 模組 "${spec}"（單檔 HTML 僅支援從 src/index.js 或 dist/axirma-rt.js 匯入）`);
      }
      if (braces) {
        for (const n of parseNames(braces.slice(1, -1), 'import specifier')) bindings.push(n);
      }
      prismImports++;
      return '';
    });
    if (prismImports === 0) {
      fail(`${label}: module script 找不到 Axima-RT 匯入（預期從 src/index.js 或 dist/axirma-rt.js 匯入）`);
    }
    const leftoverImport = stripped.match(/^[ \t]*import\b.*$/m);
    if (leftoverImport) fail(`${label}: 未支援的 import 語法：${leftoverImport[0].trim().slice(0, 100)}`);
    const leftoverExport = stripped.match(/^[ \t]*export\b.*$/m);
    if (leftoverExport) fail(`${label}: module script 不可含 export：${leftoverExport[0].trim().slice(0, 100)}`);

    const finalBindings = dedupeBindings(bindings, label);
    const missing = finalBindings.filter((b) => !exportSet.has(b.orig)).map((b) => b.orig);
    if (missing.length > 0) fail(`${label}: 匯入了不存在的 Axima-RT 匯出：${missing.join(', ')}`);

    prismScripts++;
    let out = '';
    if (!injectedLib) {
      injectedLib = true;
      if (inlineAssetsJson) {
        out += `<script>\nglobalThis.__PRISM_INLINE_ASSETS__ = ${escapeForScriptTag(inlineAssetsJson)};\n</script>\n`;
      }
      out += `<script>\n${escapeForScriptTag(libIife)}</script>\n`;
    }
    out += `<script>\n${escapeForScriptTag(buildAppScript(stripped, finalBindings))}</script>`;
    return out;
  });

  if (prismScripts === 0) fail(`${label}: 找不到匯入 Axima-RT 的 <script type="module"> 區塊`);
  return finalizeStandaloneHtml(label, html);
}

// ---------------------------------------------------------------------------
// 7) 空白範本 dist/axirma-rt-standalone-template.html
// ---------------------------------------------------------------------------

const TEMPLATE_BINDINGS = [
  'Axima-RT', 'Scene', 'Camera', 'Mesh', 'Light', 'Material', 'OrbitControls', 'Vec3',
  'createPlane', 'createBeveledBox', 'createLathe', 'createSphere',
];

const TEMPLATE_USER_CODE = `// === 在這裡撰寫你的 3D 場景 ===
// 上方已解構常用符號；其餘匯出可用 __Axima-RT_Bundle.<名稱> 取得（全部 Axima-RT 公開 API）。
// 複製本檔後，只改這個區塊即可開始新專案。
const canvas = document.getElementById('app');
const loading = document.getElementById('loading');
const hud = document.getElementById('hud');

const scene = new Scene();
const camera = new Camera({ fov: 38, position: [1.8, 1.25, 2.6], target: [0, 0.55, 0] });
scene.add(camera);
scene.add(new Light('directional', { position: [4, 6, 3], target: [0, 0, 0], color: 0xfff1dc, intensity: 4.2 }));

// 清水模地坪 + 倒角拉絲金屬 + 玉石車削擺件 + 吸收色玻璃球（與 examples/minimal.html 相同）
scene.add(new Mesh(createPlane({ width: 12, depth: 12 }), Material.fromPreset('concrete', { proceduralScale: 0.9 })));

const cube = new Mesh(
  createBeveledBox({ width: 0.5, height: 0.5, depth: 0.5, radius: 0.03, bevelSegments: 4, pivot: 'bottom' }),
  Material.fromPreset('brushedMetal'),
);
cube.position.set(-0.36, 0, 0.06);
cube.quaternion.setFromEuler(0, 0.5, 0, 'XYZ');
scene.add(cube);

const vase = new Mesh(
  createLathe({
    profile: [[0.0, 0], [0.16, 0], [0.22, 0.09], [0.21, 0.24], [0.12, 0.38], [0.06, 0.46], [0.0, 0.5]],
    segments: 64,
  }),
  Material.fromPreset('jade'),
);
vase.position.set(-0.02, 0, -0.28);
scene.add(vase);

const sphere = new Mesh(
  createSphere({ radius: 0.17, widthSegments: 48, heightSegments: 24 }),
  Material.fromPreset('glass', { thickness: 0, roughness: 0.02, attenuationColor: 0x9fd8e8, attenuationDistance: 0.32 }),
);
sphere.position.set(0.38, 0.17, 0.14);
scene.add(sphere);

const renderer = new Axima-RT({ canvas, scene, camera, exposure: 1.0, maxBounces: 5 });
const controls = new OrbitControls(camera, canvas, { target: new Vec3(0, 0.5, 0) });
renderer.onUpdate = (dt) => controls.update(dt);
await renderer.init();
renderer.start();
loading.style.display = 'none';
hud.textContent = 'Axima-RT 單檔獨立模式｜拖曳旋轉・右鍵平移・滾輪縮放・M 切換 pathtrace / hybrid';

let hybrid = false;
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyM') {
    hybrid = !hybrid;
    renderer.setMode(hybrid ? 'hybrid' : 'pathtrace');
  }
});
window.__prism = { renderer, scene, camera, controls };
// === 場景結束（以下可自行擴充） ===`;

function buildTemplateHtml(libIife) {
  const bindings = TEMPLATE_BINDINGS.map((name) => ({ orig: name, alias: name }));
  const app = buildAppScript(TEMPLATE_USER_CODE, bindings);
  const html = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Axima-RT — 單檔獨立範本（Standalone Template）</title>
<style>
  html, body { margin: 0; height: 100%; background: #0b0c0e; color: #e9edf2; overflow: hidden; }
  #app { position: fixed; inset: 0; width: 100%; height: 100%; display: block; }
  #loading {
    position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
    text-align: center; padding: 24px; color: #cdd5df; pointer-events: none;
    font: 14px/1.7 system-ui, "Segoe UI", "Microsoft JhengHei", sans-serif;
  }
  #hud {
    position: fixed; left: 14px; bottom: 12px; right: 14px; color: #b9c2cc; pointer-events: none;
    font: 12px/1.6 ui-monospace, Consolas, monospace; white-space: pre-wrap;
  }
</style>
</head>
<body>
<canvas id="app"></canvas>
<div id="loading">正在初始化 WebGPU…（Axima-RT 單檔獨立模式）</div>
<div id="hud"></div>
<!--
  Axima-RT 單檔獨立範本（由 scripts/bundle.mjs 自動產生）
  - 本檔已內聯完整 Axima-RT 引擎與全部 WGSL：無外部 JS／CSS／WGSL 請求，可直接雙擊開啟，也方便單檔分享。
  - 複製本檔、只修改「在這裡撰寫你的 3D 場景」區塊即可開始新專案。
  - 將自己寫的頁面（引入 src/index.js 或 dist/axirma-rt.js）壓成單檔：
      node scripts/bundle.mjs --html <輸入.html> --out <輸出.html>
  - 需要載入外部模型時，請以 data: URI 內嵌（單檔模式停用一般網路請求）。
-->
<script>
${escapeForScriptTag(libIife)}</script>
<script>
${escapeForScriptTag(app)}</script>
</body>
</html>
`;
  return finalizeStandaloneHtml('axirma-rt-standalone-template.html', html);
}

// ---------------------------------------------------------------------------
// 8) 主流程與 CLI
// ---------------------------------------------------------------------------

function kbOf(text) {
  return `${(Buffer.byteLength(text, 'utf8') / 1024).toFixed(1)} KB`;
}

async function verifyEsmLibrary(filePath, result) {
  const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
  const missing = result.exportNames.filter((n) => !(n in mod));
  if (missing.length > 0) fail(`bundle missing exports: ${missing.slice(0, 10).join(', ')}`);
  const runtimeKeys = Object.keys(mod);
  if (runtimeKeys.length !== result.exportNames.length) {
    fail(`bundle export count mismatch: runtime ${runtimeKeys.length} vs expected ${result.exportNames.length}`);
  }
  if (typeof mod.Axima-RT !== 'function') fail('bundle Axima-RT export missing');
  const v = new mod.Vec3(1, 2, 3);
  if (v.length() < 3.74 || v.length() > 3.75) fail('bundle Vec3 sanity failed');
  if (mod.Axima-RT.registerProceduralTexture !== mod.registerProceduralTexture) fail('bundle Axima-RT static registry methods not attached');
  console.log(`Axima-RT bundle verify: import OK (${runtimeKeys.length} named exports)`);
}

function writeOut(filePath, text) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, 'utf8');
}

async function bundleLibraryOnly() {
  const result = generateLibrary({ format: 'esm' });
  writeOut(LIB_FILE, result.code);
  console.log(`Axima-RT bundle: dist/axirma-rt.js (${kbOf(result.code)}, ${result.moduleCount} modules, ${result.shaderCount} shaders, ${result.exportNames.length} exports)`);
  if (!process.env.PRISM_BUILD_NO_VERIFY) await verifyEsmLibrary(LIB_FILE, result);
  return result;
}

async function bundleAll() {
  const esm = await bundleLibraryOnly();
  const iife = generateLibrary({ format: 'iife' });

  const templateHtml = buildTemplateHtml(iife.code);
  writeOut(TEMPLATE_FILE, templateHtml);
  console.log(`Axima-RT bundle: dist/axirma-rt-standalone-template.html (${kbOf(templateHtml)})`);

  const exampleFiles = existsSync(EXAMPLES_DIR)
    ? readdirSync(EXAMPLES_DIR).filter((f) => f.toLowerCase().endsWith('.html')).sort()
    : [];
  if (exampleFiles.length === 0) fail('no example HTML files found in examples/');
  for (const file of exampleFiles) {
    const inputPath = join(EXAMPLES_DIR, file);
    const label = `examples/${file}`;
    const html = packHtml(readFileSync(inputPath, 'utf8'), {
      inputPath,
      label,
      libIife: iife.code,
      exportNames: iife.exportNames,
    });
    const baseName = basename(file).replace(/\.html?$/i, '');
    const outFile = join(OUT_DIR, `${baseName}.standalone.html`);
    writeOut(outFile, html);
    console.log(`Axima-RT bundle: dist/${baseName}.standalone.html (${kbOf(html)})`);
  }
  console.log(`Axima-RT bundle done: ${esm.exportNames.length} exports, ${exampleFiles.length} example(s) packed.`);
}

async function bundleSingleHtml(inputArg, outArg) {
  const inputPath = resolve(process.cwd(), inputArg);
  const outPath = resolve(process.cwd(), outArg);
  if (!existsSync(inputPath)) fail(`input HTML not found: ${inputPath}`);
  const iife = generateLibrary({ format: 'iife' });
  const html = packHtml(readFileSync(inputPath, 'utf8'), {
    inputPath,
    label: inputArg,
    libIife: iife.code,
    exportNames: iife.exportNames,
  });
  writeOut(outPath, html);
  console.log(`Axima-RT bundle: ${outPath} (${kbOf(html)})`);
}

function parseArgs(argv) {
  const args = { html: null, out: null, libOnly: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--html') { args.html = argv[++i]; if (!args.html) fail('--html 需要輸入檔案路徑'); }
    else if (a === '--out') { args.out = argv[++i]; if (!args.out) fail('--out 需要輸出檔案路徑'); }
    else if (a === '--lib-only') args.libOnly = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else fail(`unknown argument "${a}"（可用：--lib-only、--html <in> --out <out>、--help）`);
  }
  if ((args.html || args.out) && !(args.html && args.out)) fail('--html 與 --out 必須成對使用');
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：');
    console.log('  node scripts/bundle.mjs                                        產生 dist/axirma-rt.js、空白模板與全部 examples 單檔 HTML');
    console.log('  node scripts/bundle.mjs --lib-only                             僅產生 dist/axirma-rt.js');
    console.log('  node scripts/bundle.mjs --html <輸入.html> --out <輸出.html>    將單一頁面打包為零外部依賴的單檔 HTML');
    return;
  }
  if (args.html && args.out) {
    await bundleSingleHtml(args.html, args.out);
    return;
  }
  if (args.libOnly) {
    await bundleLibraryOnly();
    return;
  }
  await bundleAll();
}

// 僅在被直接執行時啟動 CLI；被測試 import 時只提供 helper（escapeForScriptTag）
const invokedHref = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
const isDirectRun = process.platform === 'win32'
  ? invokedHref.toLowerCase() === import.meta.url.toLowerCase()
  : invokedHref === import.meta.url;
if (isDirectRun) {
  main().catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
}
