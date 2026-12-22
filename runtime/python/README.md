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
| Vendored file | `python.wasm` — 13,343,825 bytes |
| Vendored SHA-256 | `48640636ad263f96a3349101968a637c53e7dbf17325df97468085cd1da0e276` |

The vendored file is the upstream asset after two mechanical changes made by
`scripts/prepare-python-runtime.mjs` (no code is added or modified):

1. debug-only custom sections (`.debug_*`, `name`) are removed, halving the size;
2. the linear memory is given a declared maximum of 4096 pages (**256 MiB**), so the memory limit is
   enforced by the WebAssembly engine itself.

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
