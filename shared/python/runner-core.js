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
import {
  WASI,
  File,
  OpenFile,
  OpenDirectory,
  PreopenDirectory,
  Fd,
  wasi as defs,
} from '@bjorn3/browser_wasi_shim';

const WASM_PAGE = 65536;

/**
 * Memory layout of runtime/python/python.wasm, in 64 KiB pages (scripts/prepare-python-runtime.mjs makes it):
 *
 *   [0, upstreamInitialPages)   what upstream ships: its old 512 KiB stack (unused now), static data, heap
 *   then guardPages             never written by a correct run
 *   then stackPages             the C stack; it grows downwards, towards the guard
 *   above initialPages          memory the program allocates while it runs
 *
 * A stack that overflows runs into the guard before it reaches the heap, and WebAssembly has no trap for
 * that, so the runner looks at the guard after every run.
 *
 * Why 16 MiB: recursion that CPython counts (calls, comparisons, repr, …) stops at its limit of 500 nested C
 * calls with a RecursionError and was measured to need 2.1 MiB at most. Recursion it does not count (a chain
 * of 200,000 nested iterators, the hash of a deeply nested tuple) is stopped by the engine's own call stack
 * instead; with the 4 MB call stack of a server worker thread that happened at 5.2 MiB (1.3 MiB in a browser).
 */
export const PYTHON_MEMORY_LAYOUT = Object.freeze({
  upstreamInitialPages: 160,
  guardPages: 16,
  stackPages: 256,
  initialPages: 160 + 16 + 256,
});

/** Added after an uncaught RecursionError. */
export const RECURSION_NOTE =
  '\nNote: recursion is limited here. Plain recursion stops at sys.setrecursionlimit() (1000 unless the ' +
  'program raises it). Recursion through functions written in C, such as functools.lru_cache, ' +
  'functools.cache, sorted(key=...) or map(), stops at about 150 levels whatever that limit is: use a ' +
  'dictionary as the cache, or a loop.\n';

/** A trap this close to the memory cap is the allocator giving up, whatever the engine calls it. */
const NEAR_CAP_BYTES = 8 * 1024 * 1024;

/**
 * True when anything was written into the guard zone below the C stack: the stack overflowed, and what the
 * program did after that cannot be trusted.
 * @param {ArrayBufferLike} buffer the instance's memory
 */
export function stackGuardTouched(buffer) {
  const { upstreamInitialPages, guardPages } = PYTHON_MEMORY_LAYOUT;
  const words = new Uint32Array(buffer, upstreamInitialPages * WASM_PAGE, (guardPages * WASM_PAGE) / 4);
  for (let i = 0; i < words.length; i += 1) if (words[i] !== 0) return true;
  return false;
}

/**
 * What one run may put into its /sandbox folder. The folder is kept in the memory of the host (a worker
 * thread of the server, or the candidate's browser tab), outside the WebAssembly memory limit, and the WASI
 * shim lets a file grow without bound: a program that writes files in a loop would take gigabytes from
 * the server. Past the allowance, writing and creating fail with "No space left on device".
 */
export const PYTHON_FILE_LIMITS = Object.freeze({
  /** Bytes by which the program may grow its files over the whole run. Deleting a file gives nothing back. */
  maxBytes: 8 * 1024 * 1024,
  /** Files, folders and hard links the program may create over the whole run. */
  maxEntries: 256,
});

/** The allowance of one run. Every descriptor the program opens is checked against the same one. */
class FileAllowance {
  constructor() {
    this.bytesLeft = PYTHON_FILE_LIMITS.maxBytes;
    this.entriesLeft = PYTHON_FILE_LIMITS.maxEntries;
    /**
     * The largest size each file has been charged for. Growing back to it (a file opened with "w" again)
     * is free; a deleted file keeps its charge, because a descriptor that is still open keeps its bytes.
     * @type {WeakMap<object, number>}
     */
    this.peaks = new WeakMap();
  }

  /**
   * Whether the file may be `end` bytes long; the growth is charged when it may.
   * @param {File} file
   * @param {bigint} end
   */
  grow(file, end) {
    const peak = this.peaks.get(file) ?? file.data.byteLength;
    if (end <= BigInt(peak)) return true;
    const extra = end - BigInt(peak);
    if (extra > BigInt(this.bytesLeft)) return false;
    this.bytesLeft -= Number(extra);
    this.peaks.set(file, Number(end));
    return true;
  }

  /**
   * What the program gets for something it opened: a descriptor that keeps to this allowance.
   * @param {Fd} fd
   */
  guard(fd) {
    if (fd instanceof OpenFile) {
      const file = new GuardedFile(fd.file, this);
      file.file_pos = fd.file_pos;
      return file;
    }
    if (fd instanceof OpenDirectory) {
      const directory = new GuardedDirectory(fd.dir);
      directory.allowance = this;
      return directory;
    }
    return fd;
  }
}

/** An open file that cannot grow past the allowance. The shim itself never refuses to grow a file, and
 *  does not check that a file is writable before it resizes it. */
class GuardedFile extends OpenFile {
  /**
   * @param {File} file
   * @param {FileAllowance} allowance
   */
  constructor(file, allowance) {
    super(file);
    this.allowance = allowance;
  }
  /**
   * @param {bigint} offset
   * @param {bigint} len
   */
  fd_allocate(offset, len) {
    if (this.file.readonly) return defs.ERRNO_BADF;
    if (!this.allowance.grow(this.file, offset + len)) return defs.ERRNO_NOSPC;
    return super.fd_allocate(offset, len);
  }
  /** @param {bigint} size */
  fd_filestat_set_size(size) {
    if (this.file.readonly) return defs.ERRNO_BADF;
    if (!this.allowance.grow(this.file, size)) return defs.ERRNO_NOSPC;
    return super.fd_filestat_set_size(size);
  }
  /** @param {Uint8Array} data */
  fd_write(data) {
    if (!this.file.readonly && !this.allowance.grow(this.file, this.file_pos + BigInt(data.byteLength))) {
      return { ret: defs.ERRNO_NOSPC, nwritten: 0 };
    }
    return super.fd_write(data);
  }
  /**
   * @param {Uint8Array} data
   * @param {bigint} offset
   */
  fd_pwrite(data, offset) {
    if (!this.file.readonly && !this.allowance.grow(this.file, offset + BigInt(data.byteLength))) {
      return { ret: defs.ERRNO_NOSPC, nwritten: 0 };
    }
    return super.fd_pwrite(data, offset);
  }
}

/**
 * A directory descriptor that hands out guarded descriptors only. Files can be opened relative to any
 * directory descriptor, so the /sandbox folder and every folder opened inside it are of this kind.
 * @template {typeof OpenDirectory} T
 * @param {T} Base
 */
const guarded = (Base) =>
  class extends Base {
    /** @type {FileAllowance} set right after construction (the two base classes take different arguments) */
    allowance = /** @type {any} */ (null);

    /**
     * @param {number} dirflags
     * @param {string} path
     * @param {number} oflags
     * @param {bigint} rightsBase
     * @param {bigint} rightsInheriting
     * @param {number} fdFlags
     */
    path_open(dirflags, path, oflags, rightsBase, rightsInheriting, fdFlags) {
      // Creating a folder comes through here as well (the shim's path_create_directory calls path_open).
      const creates =
        (oflags & defs.OFLAGS_CREAT) !== 0 && this.path_filestat_get(0, path).ret === defs.ERRNO_NOENT;
      if (creates && this.allowance.entriesLeft <= 0) return { ret: defs.ERRNO_NOSPC, fd_obj: null };
      const opened = super.path_open(dirflags, path, oflags, rightsBase, rightsInheriting, fdFlags);
      if (opened.fd_obj == null) return opened;
      if (creates) this.allowance.entriesLeft -= 1;
      return { ret: opened.ret, fd_obj: this.allowance.guard(opened.fd_obj) };
    }

    /**
     * @param {string} path
     * @param {any} inode
     * @param {boolean} allowDir true when the shim moves an entry (a rename), false for a new hard link
     */
    path_link(path, inode, allowDir) {
      // A rename adds no entry, and refusing its second half would lose the file.
      if (allowDir) return super.path_link(path, inode, allowDir);
      if (this.allowance.entriesLeft <= 0) return defs.ERRNO_NOSPC;
      const ret = super.path_link(path, inode, allowDir);
      if (ret === defs.ERRNO_SUCCESS) this.allowance.entriesLeft -= 1;
      return ret;
    }
  };

const GuardedDirectory = guarded(OpenDirectory);
const GuardedPreopenDirectory = guarded(PreopenDirectory);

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

  const allowance = new FileAllowance();
  const sandbox = new GuardedPreopenDirectory('/sandbox', new Map([['main.py', new File(enc.encode(code))]]));
  sandbox.allowance = allowance;
  const fds = [
    new GuardedFile(new File(enc.encode(stdin.replace(/\r\n?/g, '\n')), { readonly: true }), allowance),
    new CaptureFd(sink('stdout')),
    new CaptureFd(sink('stderr')),
    sandbox,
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
    const initialBytes = /** @type {WebAssembly.Memory} */ (instance.exports.memory).buffer.byteLength;
    if (initialBytes !== PYTHON_MEMORY_LAYOUT.initialPages * WASM_PAGE) {
      // With another layout the guard zone would lie in the heap and every run would look like an overflow.
      throw new Error('python.wasm is not the runtime prepared by scripts/prepare-python-runtime.mjs');
    }
    exitCode = wasi.start(/** @type {any} */ (instance));
  } catch (e) {
    if (!(e instanceof OutputLimitError)) {
      trap = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
  }
  const timeMs = performance.now() - t0;

  let memoryBytes = 0;
  let memoryMaxBytes = 0;
  let stackOverflow = false;
  if (instance) {
    const memory = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
    memoryBytes = memory.buffer.byteLength;
    stackOverflow =
      memoryBytes >= PYTHON_MEMORY_LAYOUT.initialPages * WASM_PAGE && stackGuardTouched(memory.buffer);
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
    stackOverflow,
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
  } else if (raw.trap != null || raw.stackOverflow) {
    status = 'runtime_error';
    const trap = raw.trap ?? '';
    // The engine's own call stack ("Maximum call stack size exceeded") or the guard below the C stack.
    const stack = raw.stackOverflow === true || /call stack|stack overflow|recursion/i.test(trap);
    const nearCap = raw.memoryMaxBytes > 0 && raw.memoryBytes >= raw.memoryMaxBytes - NEAR_CAP_BYTES;
    // The allocator aborts (unreachable) when it cannot return memory it has just been given at the cap.
    const oom =
      !stack &&
      (/out of memory|allocation failed/i.test(trap) || (nearCap && /unreachable|out of bounds/i.test(trap)));
    if (oom) status = 'memory_limit';
    stderr +=
      (stderr && !stderr.endsWith('\n') ? '\n' : '') +
      (stack
        ? 'The program crashed: recursion too deep (interpreter stack exhausted).\n'
        : oom
          ? 'The program crashed: out of memory.\n'
          : `The program crashed: ${trap}\n`);
  } else if (raw.exitCode !== 0) {
    status = 'runtime_error';
    const atCap = raw.memoryMaxBytes > 0 && raw.memoryBytes >= raw.memoryMaxBytes - 2 * WASM_PAGE;
    if (/(^|\n)MemoryError\b/.test(raw.stderr) || (atCap && /MemoryError/.test(raw.stderr)))
      status = 'memory_limit';
    // The same program may run on the candidate's own computer: this build's limit is lower than theirs.
    else if (/(^|\n)RecursionError: [^\n]*\n?$/.test(raw.stderr)) stderr += RECURSION_NOTE;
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
