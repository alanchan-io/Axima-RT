#!/usr/bin/env node
// 相容入口：委派 scripts/bundle.mjs --lib-only（僅產生 dist/axirma-rt.js 單檔 ESM）
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [join(here, 'bundle.mjs'), '--lib-only', ...process.argv.slice(2)], { stdio: 'inherit' });
if (result.error) {
  console.error(`Axima-RT build: failed to run scripts/bundle.mjs: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
