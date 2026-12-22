/**
 * Isomorphic Python runner core (browser Web Worker and Node worker_threads).
 *
 * Runs ONE Python program in a fresh WebAssembly instance of CPython-WASI through a pure-JS WASI shim.
 * The program sees an in-memory /sandbox directory (containing main.py) and the standard library that is
 * embedded in the wasm binary. There are no host files, sockets, processes or threads.
 *
 * This function is synchronous and blocks its thread until the program exits; hosts run it in a worker
 * and enforce the wall-clock limit by terminating that worker.
 *
 * Keep this file free of Node- or DOM-specific APIs.
 */
import { WASI, File, OpenFile, PreopenDirectory, Fd, wasi as defs } from '@bjorn3/browser_wasi_shim';

const WASM_PAGE = 65536;

class OutputLimitError extends Error {}

/** A write-only character device. Being a "tty" makes Python line-buffer stdout, so output written
 *  before a hang or a timeout is not lost in a block buffer. */
class CaptureFd extends Fd {
  /** @param {(data: Uint8Array) => void} write */
  constructor(write) {
    super();
    this.write = write;
  }
  fd_fdstat_get() {
    const fdstat = new defs.Fdstat(defs.FILETYPE_CHARACTER_DEVICE, 0);
    fdstat.fs_rights_base = BigInt(defs.RIGHTS_FD_WRITE);
    return { ret: 0, fdstat };
  }
  fd_filestat_get() {
    return { ret: 0, filestat: new defs.Filestat(0n, defs.FILETYPE_CHARACTER_DEVICE, 0n) };
  }
  /** @param {Uint8Array} data */
  fd_write(data) {
    this.write(data);
    return { ret: 0, nwritten: data.byteLength };
  }
}

/** @param {Uint8Array[]} parts */
function decode(parts) {
  let n = 0;
  for (const p of parts) n += p.byteLength;
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

/**
 * @param {WebAssembly.Module} module compiled python.wasm
 * @param {import('./runner-core').RunOptions} options
 * @returns {import('./runner-core').RawRunResult}
 */
export function runPythonSync(module, options) {
  const { code, stdin = '', maxOutputBytes = 1024 * 1024, onChunk } = options;
  const enc = new TextEncoder();
  let total = 0;
  let outputTruncated = false;
  /** @type {{ stdout: Uint8Array[], stderr: Uint8Array[] }} */
  const chunks = { stdout: [], stderr: [] };

  /** @param {'stdout' | 'stderr'} stream */
  const sink = (stream) => (/** @type {Uint8Array} */ data) => {
    const room = maxOutputBytes - total;
    if (room <= 0) {
      outputTruncated = true;
      throw new OutputLimitError();
    }
    // The view points into WASM memory: copy before the program continues.
    const piece = data.byteLength > room ? data.slice(0, room) : data.slice();
    total += piece.byteLength;
    chunks[stream].push(piece);
    if (onChunk) onChunk(stream, piece);
    if (piece.byteLength < data.byteLength) {
      outputTruncated = true;
      throw new OutputLimitError();
    }
  };

  const fds = [
    new OpenFile(new File(enc.encode(stdin.replace(/\r\n?/g, '\n')), { readonly: true })),
    new CaptureFd(sink('stdout')),
    new CaptureFd(sink('stderr')),
    new PreopenDirectory('/sandbox', new Map([['main.py', new File(enc.encode(code))]])),
  ];
  const env = ['PYTHONDONTWRITEBYTECODE=1', 'PYTHONUTF8=1', 'PYTHONIOENCODING=utf-8', 'HOME=/sandbox'];
  const wasi = new WASI(['python', '/sandbox/main.py'], env, fds, { debug: false });

  /** @type {number | null} */
  let exitCode = null;
  /** @type {string | null} */
  let trap = null;
  /** @type {WebAssembly.Instance | null} */
  let instance = null;
  const t0 = performance.now();
  try {
    instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi.wasiImport });
    exitCode = wasi.start(/** @type {any} */ (instance));
  } catch (e) {
    if (!(e instanceof OutputLimitError)) {
      trap = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
  }
  const timeMs = performance.now() - t0;

  let memoryBytes = 0;
  let memoryMaxBytes = 0;
  if (instance) {
    const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
    memoryBytes = memory.buffer.byteLength;
  }
  if (options.memoryMaxPages) memoryMaxBytes = options.memoryMaxPages * WASM_PAGE;

  return {
    exitCode,
    trap,
    outputTruncated,
    stdout: decode(chunks.stdout),
    stderr: decode(chunks.stderr),
    timeMs,
    memoryBytes,
    memoryMaxBytes,
  };
}

/**
 * Maps a raw result to the public RunResult shape (shared/types.ts).
 * @param {import('./runner-core').RawRunResult} raw
 * @returns {import('../types').RunResult}
 */
export function toRunResult(raw) {
  /** @type {import('../types').RunStatus} */
  let status = 'ok';
  let stderr = raw.stderr;
  if (raw.outputTruncated) {
    status = 'output_limit';
  } else if (raw.trap != null) {
    status = 'runtime_error';
    const stack = /call stack|stack overflow|recursion/i.test(raw.trap);
    const oom = /out of memory|memory access out of bounds|allocation failed/i.test(raw.trap);
    if (oom) status = 'memory_limit';
    stderr +=
      (stderr && !stderr.endsWith('\n') ? '\n' : '') +
      (stack
        ? 'The program crashed: recursion too deep (interpreter stack exhausted).\n'
        : oom
          ? 'The program crashed: out of memory.\n'
          : `The program crashed: ${raw.trap}\n`);
  } else if (raw.exitCode !== 0) {
    status = 'runtime_error';
    const atCap = raw.memoryMaxBytes > 0 && raw.memoryBytes >= raw.memoryMaxBytes - 2 * WASM_PAGE;
    if (/(^|\n)MemoryError\b/.test(raw.stderr) || (atCap && /MemoryError/.test(raw.stderr)))
      status = 'memory_limit';
  }
  return {
    status,
    exitCode: raw.exitCode,
    stdout: raw.stdout,
    stderr,
    timeMs: Math.round(raw.timeMs),
    outputTruncated: raw.outputTruncated,
  };
}

/**
 * Batches output chunks for posting to the host thread. The first few chunks in every short window are
 * forwarded immediately (so output printed right before a hang is not lost when the worker is killed);
 * floods are coalesced.
 * @param {(batch: Array<['stdout' | 'stderr', Uint8Array]>) => void} post
 */
export function createChunkBatcher(post) {
  /** @type {Array<['stdout' | 'stderr', Uint8Array]>} */
  let pending = [];
  let pendingBytes = 0;
  let windowStart = 0;
  let postsInWindow = 0;
  const flush = () => {
    if (pending.length === 0) return;
    post(pending);
    pending = [];
    pendingBytes = 0;
  };
  return {
    /** @param {'stdout' | 'stderr'} stream @param {Uint8Array} data */
    push(stream, data) {
      pending.push([stream, data]);
      pendingBytes += data.byteLength;
      const now = performance.now();
      if (now - windowStart >= 5) {
        windowStart = now;
        postsInWindow = 0;
      }
      if (postsInWindow < 8 || pendingBytes >= 16384) {
        flush();
        postsInWindow++;
      }
    },
    flush,
  };
}

/**
 * Returns a copy of the wasm binary whose linear memory declares `maxPages` as its maximum
 * (64 KiB pages). The vendored runtime already declares 4096 pages (256 MiB); use this to change the cap.
 * @param {Uint8Array} wasm
 * @param {number} maxPages
 * @returns {Uint8Array}
 */
export function withMemoryLimit(wasm, maxPages) {
  /** @param {number} o @returns {[number, number]} */
  const readLeb = (o) => {
    let result = 0;
    let shift = 0;
    let n = 0;
    for (;;) {
      const byte = wasm[o + n++];
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
      if (!(byte & 0x80)) break;
    }
    return [result, n];
  };
  /** @param {number} v */
  const writeLeb = (v) => {
    const out = [];
    do {
      let byte = v & 0x7f;
      v = Math.floor(v / 128);
      if (v > 0) byte |= 0x80;
      out.push(byte);
    } while (v > 0);
    return Uint8Array.from(out);
  };
  if (wasm[0] !== 0x00 || wasm[1] !== 0x61 || wasm[2] !== 0x73 || wasm[3] !== 0x6d) {
    throw new Error('not a WebAssembly binary');
  }
  /** @type {Uint8Array[]} */
  const parts = [wasm.subarray(0, 8)];
  let off = 8;
  let patched = false;
  while (off < wasm.length) {
    const id = wasm[off];
    const [size, n] = readLeb(off + 1);
    const body = off + 1 + n;
    const end = body + size;
    if (id === 5) {
      const [count, cn] = readLeb(body);
      if (count !== 1) throw new Error('expected exactly one linear memory');
      const flags = wasm[body + cn];
      if (flags & ~1) throw new Error('unsupported memory flags');
      const [initial] = readLeb(body + cn + 1);
      if (maxPages < initial) throw new Error(`memory limit below the initial size (${initial} pages)`);
      const payload = [writeLeb(1), Uint8Array.of(0x01), writeLeb(initial), writeLeb(maxPages)];
      const payloadLength = payload.reduce((a, p) => a + p.length, 0);
      parts.push(Uint8Array.of(5), writeLeb(payloadLength), ...payload);
      patched = true;
    } else {
      parts.push(wasm.subarray(off, end));
    }
    off = end;
  }
  if (!patched) throw new Error('the module does not define a linear memory');
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
