#!/usr/bin/env node
// PrismRT 視覺回歸：Playwright + Chrome 跑 tests/verify_gpu.html 並截圖／比對
// 零 npm 依賴框架：缺 Playwright 時給明確安裝提示；CI 不跑此腳本（需瀏覽器）

import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = join(ROOT, 'tests', 'screenshots');
const PAGE_PATH = '/tests/verify_gpu.html';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

/** 以 CommonJS require 解析 playwright（可用 PRISM_PLAYWRIGHT_PATH 指向本機模組） */
export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [process.env.PRISM_PLAYWRIGHT_PATH, 'playwright', 'playwright-core'].filter(Boolean);
  const errors = [];
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod && typeof mod.chromium?.launch === 'function') return { chromium: mod.chromium, source: candidate };
      errors.push(`${candidate}: module loaded but chromium.launch() missing`);
    } catch (err) {
      errors.push(`${candidate}: ${err.message.split('\n')[0]}`);
    }
  }
  throw new Error(
    'PrismRT: 找不到可用的 Playwright，視覺回歸無法執行。\n' +
    '  安裝方式：npm i -D playwright && npx playwright install chromium\n' +
    '  或指定既有模組：node scripts/visual_regression.mjs --playwright <本機 playwright 路徑>\n' +
    '  或設定環境變數 PRISM_PLAYWRIGHT_PATH。\n' +
    `  已嘗試：${errors.join('; ')}`,
  );
}

/** 啟動僅供本機回歸使用的靜態伺服器（監聽 127.0.0.1，隨機埠） */
export async function startServer() {
  const server = createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent((req.url || '/').split('?')[0]); }
    catch { res.writeHead(400); res.end('bad request'); return; }
    if (pathname === '/') pathname = PAGE_PATH;
    const file = resolve(ROOT, '.' + pathname);
    if (file !== ROOT && !file.startsWith(ROOT + '\\') && !file.startsWith(ROOT + '/')) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    let target = file;
    try {
      if (statSync(target).isDirectory()) target = join(target, 'index.html');
    } catch {
      res.writeHead(404); res.end('not found'); return;
    }
    let content;
    try { content = readFileSync(target); }
    catch { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(target)] || 'application/octet-stream' });
    res.end(content);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${server.address().port}${PAGE_PATH}` };
}

/** 等待 verify_gpu.html 的 __gpuTestResult.done，並回傳其統計 */
export async function waitForGpuPage(page, url, timeout = 60000) {
  await page.goto(url, { waitUntil: 'load', timeout });
  await page.waitForFunction(() => window.__gpuTestResult && window.__gpuTestResult.done === true, null, { timeout });
  return page.evaluate(() => {
    const r = window.__gpuTestResult;
    return { done: r.done, passed: r.passed, failed: r.failed, total: r.tests.length };
  });
}

/** 瀏覽器內像素比對：逐通道最大差 > tolerance 即計為差異像素 */
export async function comparePixels(page, baselinePng, currentPng, tolerance = 2) {
  const toDataUrl = (buf) => `data:image/png;base64,${buf.toString('base64')}`;
  return page.evaluate(async ({ a, b, tol }) => {
    const load = (src) => new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('cannot decode PNG'));
      img.src = src;
    });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(ia, 0, 0);
    const da = ctx.getImageData(0, 0, w, h).data;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(ib, 0, 0);
    const db = ctx.getImageData(0, 0, w, h).data;
    let changed = 0, maxDiff = 0;
    for (let i = 0; i < da.length; i += 4) {
      let d = 0;
      for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(da[i + c] - db[i + c]));
      if (d > tol) changed++;
      if (d > maxDiff) maxDiff = d;
    }
    return { width: w, height: h, changedPixels: changed, totalPixels: w * h, ratio: changed / (w * h), maxDiff, passed: changed === 0 };
  }, { a: toDataUrl(baselinePng), b: toDataUrl(currentPng), tol: tolerance });
}

function _args(argv) {
  const out = { command: argv[0] || 'help', name: 'verify_gpu', tolerance: 2, update: false, playwright: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--update') { out.update = true; continue; }
    if (a === '--name') { out.name = argv[++i]; continue; }
    if (a === '--tolerance') { out.tolerance = Number(argv[++i]); continue; }
    if (a === '--playwright') { out.playwright = argv[++i]; continue; }
    throw new Error(`PrismRT: unknown argument "${a}"`);
  }
  if (!Number.isInteger(out.tolerance) || out.tolerance < 0 || out.tolerance > 255) {
    throw new Error('PrismRT: --tolerance must be an integer in [0, 255]');
  }
  return out;
}

function _usage() {
  return [
    '用法：',
    '  node scripts/visual_regression.mjs baseline [--name verify_gpu]    # 產生基線截圖',
    '  node scripts/visual_regression.mjs compare  [--name verify_gpu]    # 截圖並與基線比對',
    '  node scripts/visual_regression.mjs compare  --update               # 以當前畫面更新基線',
    '選項：--tolerance <0-255> 像素通道容差（預設 2）；--playwright <path> 指定本機模組',
  ].join('\n');
}

async function _run() {
  const opts = _args(process.argv.slice(2));
  if (opts.command === 'help' || opts.command === '-h') { console.log(_usage()); return; }
  if (opts.command !== 'baseline' && opts.command !== 'compare') {
    throw new Error(`PrismRT: unknown command "${opts.command}"\n${_usage()}`);
  }
  if (opts.playwright) process.env.PRISM_PLAYWRIGHT_PATH = opts.playwright;

  const { chromium, source } = loadPlaywright();
  const baselinePath = join(SHOTS, `${opts.name}.baseline.png`);
  const currentPath = join(SHOTS, `${opts.name}.current.png`);
  mkdirSync(SHOTS, { recursive: true });

  const { server, url } = await startServer();
  let browser;
  try {
    const launchOptions = { headless: true };
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    browser = await chromium.launch(launchOptions);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    const stats = await waitForGpuPage(page, url);
    console.log(`PrismRT: verify_gpu 完成 ${stats.passed}/${stats.total}（failed ${stats.failed}）`);
    await page.waitForTimeout(300); // 讓最後一幀 canvas 完成繪製
    const shot = await page.screenshot({ fullPage: true });

    if (opts.command === 'baseline' || opts.update) {
      writeFileSync(baselinePath, shot);
      console.log(`PrismRT: 已寫入基線 ${baselinePath} (${shot.length} bytes, 來源 ${source})`);
      return;
    }

    if (!existsSync(baselinePath)) {
      throw new Error(`PrismRT: 缺少基線 ${baselinePath}；先執行：node scripts/visual_regression.mjs baseline`);
    }
    writeFileSync(currentPath, shot);
    const baseline = readFileSync(baselinePath);
    const diff = await comparePixels(page, baseline, shot, opts.tolerance);
    console.log(`PrismRT: 比對 ${diff.width}x${diff.height}，差異像素 ${diff.changedPixels}/${diff.totalPixels} (${(diff.ratio * 100).toFixed(4)}%)，最大通道差 ${diff.maxDiff}`);
    console.log(`PrismRT: 當前截圖 ${currentPath} (${shot.length} bytes, 來源 ${source})`);
    if (!diff.passed) {
      process.exitCode = 1;
      console.error('PrismRT: 視覺回歸失敗：畫面與基線不一致（可加 --update 更新基線）');
    } else {
      console.log('PrismRT: 視覺回歸通過');
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((done) => server.close(done));
  }
}

function _isMain() {
  if (!process.argv[1]) return false;
  try { return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (_isMain()) {
  try {
    await _run();
  } catch (err) {
    const msg = err?.message ? err.message : String(err);
    console.error(msg.startsWith('PrismRT:') ? msg : `PrismRT: ${msg}`);
    process.exitCode = 1;
  }
}
