# Python runtime (`python.wasm`)

`python.wasm` is **CPython 3.12.0 compiled to WebAssembly (wasm32-wasi)** with the standard library
embedded in the binary. The server (grading) and the candidate's browser (the *Run* button) execute this
same file through a JavaScript WASI shim (`@bjorn3/browser_wasi_shim`), so a program behaves identically
in both places. The loader is `shared/python/runner-core.js`.

## Provenance

| | |
|---|---|
| Upstream project | WebAssembly Language Runtimes (VMware Labs) — <https://github.com/vmware-labs/webassembly-language-runtimes> |
| Release | `python/3.12.0+20231211-040d5a6` |
| Asset | `python-3.12.0.wasm` — 26,267,204 bytes |
| Upstream SHA-256 | `e5dc5a398b07b54ea8fdb503bf68fb583d533f10ec3f930963e02b9505f7a763` |
| Download | <https://github.com/vmware-labs/webassembly-language-runtimes/releases/download/python%2F3.12.0%2B20231211-040d5a6/python-3.12.0.wasm> |
| Vendored file | `python.wasm` — 13,343,826 bytes |
| Vendored SHA-256 | `e64ca07290c60edb12b77fd146d35a4a5f9c5278d27ccfaa1510cb580f2a3825` |

The vendored file is the upstream asset after three mechanical changes made by
`scripts/prepare-python-runtime.mjs` (no code is added or modified):

1. debug-only custom sections (`.debug_*`, `name`) are removed, halving the size;
2. the linear memory is given a declared maximum of 4096 pages (**256 MiB**), so the memory limit is
   enforced by the WebAssembly engine itself;
3. the C stack is moved and enlarged: the initial memory grows from 160 to 432 pages and the stack pointer
   starts at its new top (see below).

### The C stack

Upstream ships a 512 KiB C stack at the bottom of memory. Recursion that passes through C code
(`functools.lru_cache`, `sorted()` with a recursive key, a recursive `__eq__`) overflowed it after about
60 levels — long before CPython's own limit — and the program died with a memory trap instead of a
`RecursionError`. The prepared file has a **16 MiB stack** above a 1 MiB guard zone
(`PYTHON_MEMORY_LAYOUT` in `shared/python/runner-core.js`):

- recursion that CPython counts now reaches CPython's limit first and raises `RecursionError`
  (measured: at most 2.1 MiB of stack at the limit);
- recursion it does not count (a chain of 200,000 nested iterators, the hash of a deeply nested tuple)
  is stopped by the JavaScript engine's call stack and reported as "recursion too deep"
  (measured: 5.2 MiB of stack with the 4 MB call stack of a server worker thread);
- the runner checks the guard zone after every run. If anything was written there, the run is reported as
  crashed, because a stack that overflowed may have damaged the program's data. No test has reached it.

**What candidates will notice.** This build of CPython allows 500 nested C calls (desktop CPython 3.12
allows more). Plain recursion is not affected — it works to any depth `sys.setrecursionlimit` allows — but
recursion through a decorator written in C stops at roughly **150 levels**: a function wrapped in
`@functools.lru_cache` / `@functools.cache` that calls itself 200 deep raises `RecursionError`, whatever
the recursion limit is set to. A dictionary as the cache, or a loop, does not have this limit.

To reproduce: download the upstream asset, then

```bash
node scripts/prepare-python-runtime.mjs /path/to/python-3.12.0.wasm
```

The script checks both hashes and fails if the result differs from the vendored file.

## What candidates can use

The Python 3.12 standard library, including `math`, `itertools`, `collections`, `heapq`, `bisect`,
`functools`, `re`, `json`, `decimal`, `fractions`, `statistics`, `datetime`, `random`, `string`,
`dataclasses`, `typing`, `zlib`, `bz2`, `sqlite3`, `hashlib`.

Not available: third-party packages (`numpy`, `pandas`, …), `ssl`, `lzma`, `ctypes`, sockets, subprocesses,
threads, and any file outside the in-memory `/sandbox` directory.

WebAssembly CPython runs roughly 5–10× slower than native CPython; time limits for coding questions are
defined against this runtime (default 10 s per test case).

## Upgrading

Replace the upstream asset, update the hashes in `scripts/prepare-python-runtime.mjs` and in this file,
run `npx vitest run server/sandbox`, and re-check time limits of existing questions.

## Licences and notices

The binary is a redistribution of third-party open-source software:

- **CPython 3.12.0** — Python Software Foundation License Version 2 (the full text ships inside the
  embedded standard library; run `import sys; print(sys.copyright)` or see
  <https://docs.python.org/3.12/license.html>). Copyright © 2001–2023 Python Software Foundation.
- **Build recipes and packaging** — WebAssembly Language Runtimes, Apache License 2.0.
- Statically linked components, to the best of our knowledge of the upstream build: **wasi-libc**
  (Apache-2.0 WITH LLVM-exception, MIT, BSD), **wasi-vfs** (Apache-2.0 WITH LLVM-exception), **zlib**
  1.2.13 (zlib licence), **bzip2** (bzip2 licence), **SQLite** 3.42.0 (public domain), **Expat** (MIT),
  **libmpdec** (BSD-2-Clause).

If you redistribute this project, review the upstream release for the authoritative list.
