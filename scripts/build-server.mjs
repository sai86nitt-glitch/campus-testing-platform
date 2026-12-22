#!/usr/bin/env node
/**
 * Production build of the server:
 *   dist/server/index.js          the API server (our code bundled; npm packages stay external)
 *   dist/server/python-worker.mjs the sandbox worker thread
 *   dist/server/create-admin.js   the admin CLI (scripts/create-admin.ts)
 * and, when dist/web exists, pre-compressed .br/.gz copies of its assets so the 13 MB Python runtime
 * reaches students' browsers as a ~6 MB download without compressing it on every request.
 */
import { build } from 'esbuild';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'dist/server');

await build({
  absWorkingDir: root,
  entryPoints: {
    index: 'server/index.ts',
    'python-worker': 'server/sandbox/python-worker.mjs',
    'create-admin': 'scripts/create-admin.ts',
  },
  outdir,
  outExtension: { '.js': '.js' },
  entryNames: '[name]',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
});

// pool.ts starts the worker as ./python-worker.mjs next to the server bundle.
const workerJs = join(outdir, 'python-worker.js');
writeFileSync(join(outdir, 'python-worker.mjs'), readFileSync(workerJs));
writeFileSync(join(outdir, 'package.json'), JSON.stringify({ type: 'module' }) + '\n');

const COMPRESSIBLE = new Set(['.js', '.css', '.wasm', '.svg', '.json', '.html', '.txt']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const assets = join(root, 'dist/web/assets');
if (existsSync(assets)) {
  let saved = 0;
  for (const file of walk(assets)) {
    if (!COMPRESSIBLE.has(extname(file))) continue;
    const data = readFileSync(file);
    if (data.length < 1024) continue;
    const brotli = brotliCompressSync(data, {
      params: {
        // Quality 11 on the 13 MB wasm takes minutes for a ~2 % gain over 9.
        [constants.BROTLI_PARAM_QUALITY]: data.length > 4 * 1024 * 1024 ? 9 : 11,
        [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
      },
    });
    const gzip = gzipSync(data, { level: 9 });
    if (brotli.length < data.length * 0.95) writeFileSync(`${file}.br`, brotli);
    if (gzip.length < data.length * 0.95) writeFileSync(`${file}.gz`, gzip);
    saved += data.length - Math.min(brotli.length, data.length);
  }
  console.log(`pre-compressed web assets (${(saved / 1024 / 1024).toFixed(1)} MB smaller with brotli)`);
} else {
  console.log('dist/web not found: run "npm run build:web" first to pre-compress web assets');
}
