#!/usr/bin/env node
/**
 * Rebuilds runtime/python/python.wasm from the upstream CPython-WASI release (see runtime/python/README.md).
 *
 *   node scripts/prepare-python-runtime.mjs <path-to-upstream-python-3.12.0.wasm> [output-path]
 *
 * Three changes are made to the upstream binary, nothing else:
 *   1. Debug-only custom sections (.debug_*, name) are removed: 26 MB → 13 MB.
 *   2. The linear memory gets a declared maximum of 4096 pages (256 MiB), which is what makes the
 *      memory limit of the sandbox a property of the module instead of a convention.
 *   3. The C stack moves. Upstream keeps a 512 KiB stack at the bottom of memory; recursion that goes through
 *      C code (functools.lru_cache, sorted() with a recursive key, a recursive __eq__) overflows it after
 *      about 60 levels, long before CPython's own recursion limit, and the program dies with a memory trap.
 *      The initial memory is enlarged and the stack pointer starts at its new top, which gives a 16 MiB
 *      stack above a 1 MiB guard zone that the runner checks after every run (PYTHON_MEMORY_LAYOUT in
 *      shared/python/runner-core.js). CPython's recursion limit is now reached first: a RecursionError.
 *      Memory that the program allocates later is appended above the stack by memory.grow, and the
 *      allocator keeps it as a separate segment, so the stack region is never handed out.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PYTHON_MEMORY_LAYOUT } from '../shared/python/runner-core.js';

const UPSTREAM_SHA256 = 'e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763';
const PREPARED_SHA256 = 'e64ca07290c60edb12b77fd146d35a4a5f9c5278d27ccfaa1510cb580f2a3825';
const MAX_PAGES = 4096; // × 64 KiB = 256 MiB (PYTHON.memoryLimitMb in shared/constants.ts)
const WASM_PAGE = 65536;
/** Where upstream's stack pointer starts: the top of its 512 KiB stack at the bottom of memory. */
const UPSTREAM_STACK_TOP = 0x80000;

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

/** Signed LEB128, as used by i32.const. */
function readSleb(bytes, offset) {
  let result = 0;
  let shift = 0;
  let length = 0;
  let byte;
  do {
    byte = bytes[offset + length++];
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  if (shift < 32 && byte & 0x40) result |= -1 << shift;
  return [result, length];
}

function writeSleb(value) {
  const out = [];
  for (;;) {
    const byte = value & 0x7f;
    value >>= 7;
    if ((value === 0 && !(byte & 0x40)) || (value === -1 && byte & 0x40)) {
      out.push(byte);
      return Uint8Array.from(out);
    }
    out.push(byte | 0x80);
  }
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
let stackMoved = false;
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
    if (initial !== PYTHON_MEMORY_LAYOUT.upstreamInitialPages) {
      throw new Error(
        `expected ${PYTHON_MEMORY_LAYOUT.upstreamInitialPages} initial pages, found ${initial}`,
      );
    }
    const payload = Buffer.concat([
      writeLeb(1),
      Uint8Array.of(0x01),
      writeLeb(PYTHON_MEMORY_LAYOUT.initialPages),
      writeLeb(MAX_PAGES),
    ]);
    parts.push(Uint8Array.of(5), writeLeb(payload.length), payload);
    patched = true;
    offset = end;
    continue;
  }
  if (id === 6) {
    // The module has one global, the stack pointer: (global (mut i32) (i32.const <top of the stack>)).
    const [count, countLength] = readLeb(input, body);
    const at = body + countLength;
    if (count !== 1 || input[at] !== 0x7f || input[at + 1] !== 0x01 || input[at + 2] !== 0x41) {
      throw new Error('expected the stack pointer as the only global');
    }
    const [top, topLength] = readSleb(input, at + 3);
    if (top !== UPSTREAM_STACK_TOP || input[at + 3 + topLength] !== 0x0b || at + 4 + topLength !== end) {
      throw new Error(`unexpected stack pointer global (starts at ${top})`);
    }
    const payload = Buffer.concat([
      writeLeb(1),
      Uint8Array.of(0x7f, 0x01, 0x41),
      writeSleb(PYTHON_MEMORY_LAYOUT.initialPages * WASM_PAGE),
      Uint8Array.of(0x0b),
    ]);
    parts.push(Uint8Array.of(6), writeLeb(payload.length), payload);
    stackMoved = true;
    offset = end;
    continue;
  }
  parts.push(input.subarray(offset, end));
  offset = end;
}
if (!patched) throw new Error('no memory section found');
if (!stackMoved) throw new Error('no global section found');

const output = Buffer.concat(parts);
const outputHash = sha256(output);
writeFileSync(outputPath, output);
console.log(`removed ${stripped} bytes of debug sections; wrote ${output.length} bytes to ${outputPath}`);
console.log(
  `sha256 ${outputHash}${outputHash === PREPARED_SHA256 ? ' (matches the vendored runtime)' : ' (DIFFERS from the vendored runtime!)'}`,
);
if (outputHash !== PREPARED_SHA256) process.exit(1);
