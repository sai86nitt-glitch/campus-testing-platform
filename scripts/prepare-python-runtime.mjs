#!/usr/bin/env node
/**
 * Rebuilds runtime/python/python.wasm from the upstream CPython-WASI release (see runtime/python/README.md).
 *
 *   node scripts/prepare-python-runtime.mjs <path-to-upstream-python-3.12.0.wasm> [output-path]
 *
 * Two changes are made to the upstream binary, nothing else:
 *   1. Debug-only custom sections (.debug_*, name) are removed: 26 MB → 13 MB.
 *   2. The linear memory gets a declared maximum of 4096 pages (256 MiB), which is what makes the
 *      memory limit of the sandbox a property of the module instead of a convention.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const UPSTREAM_SHA256 = 'e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763';
const PREPARED_SHA256 = '48640636ad263f96a3349101968a637c53e7dbf17325df97468085cd1da0e276';
const MAX_PAGES = 4096; // × 64 KiB = 256 MiB (PYTHON.memoryLimitMb in shared/constants.ts)

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const inputPath = process.argv[2];
const outputPath = process.argv[3] ?? resolve(root, 'runtime/python/python.wasm');
if (!inputPath) {
  console.error('usage: node scripts/prepare-python-runtime.mjs <upstream python-3.12.0.wasm> [output]');
  process.exit(2);
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function readLeb(bytes, offset) {
  let result = 0;
  let shift = 0;
  let length = 0;
  for (;;) {
    const byte = bytes[offset + length++];
    result += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(byte & 0x80)) break;
  }
  return [result, length];
}

function writeLeb(value) {
  const out = [];
  do {
    let byte = value & 0x7f;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    out.push(byte);
  } while (value > 0);
  return Uint8Array.from(out);
}

const input = readFileSync(inputPath);
const inputHash = sha256(input);
if (inputHash !== UPSTREAM_SHA256) {
  console.error(`unexpected input (sha256 ${inputHash}); expected the upstream release ${UPSTREAM_SHA256}`);
  process.exit(1);
}

const parts = [input.subarray(0, 8)]; // magic + version
let offset = 8;
let stripped = 0;
let patched = false;
while (offset < input.length) {
  const id = input[offset];
  const [size, sizeLength] = readLeb(input, offset + 1);
  const body = offset + 1 + sizeLength;
  const end = body + size;
  if (id === 0) {
    const [nameLength, n] = readLeb(input, body);
    const name = input.subarray(body + n, body + n + nameLength).toString('utf8');
    if (name.startsWith('.debug') || name === 'name') {
      stripped += end - offset;
      offset = end;
      continue;
    }
  }
  if (id === 5) {
    const [count, countLength] = readLeb(input, body);
    if (count !== 1) throw new Error('expected exactly one memory');
    const flags = input[body + countLength];
    if (flags & ~1) throw new Error(`unsupported memory flags ${flags}`);
    const [initial] = readLeb(input, body + countLength + 1);
    const payload = Buffer.concat([writeLeb(1), Uint8Array.of(0x01), writeLeb(initial), writeLeb(MAX_PAGES)]);
    parts.push(Uint8Array.of(5), writeLeb(payload.length), payload);
    patched = true;
    offset = end;
    continue;
  }
  parts.push(input.subarray(offset, end));
  offset = end;
}
if (!patched) throw new Error('no memory section found');

const output = Buffer.concat(parts);
const outputHash = sha256(output);
writeFileSync(outputPath, output);
console.log(`removed ${stripped} bytes of debug sections; wrote ${output.length} bytes to ${outputPath}`);
console.log(
  `sha256 ${outputHash}${outputHash === PREPARED_SHA256 ? ' (matches the vendored runtime)' : ' (DIFFERS from the vendored runtime!)'}`,
);
if (outputHash !== PREPARED_SHA256) process.exit(1);
