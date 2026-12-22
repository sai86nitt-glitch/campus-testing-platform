import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { PYTHON_FILE_LIMITS } from '../../shared/python/runner-core.js';
import { PythonPool } from './pool';

const wasmPath = fileURLToPath(new URL('../../runtime/python/python.wasm', import.meta.url));

describe('PythonPool', () => {
  let pool: PythonPool;
  beforeAll(async () => {
    pool = new PythonPool({ wasmPath, size: 2 });
    await pool.init();
  });
  afterAll(async () => {
    await pool.close();
  });

  it('runs a program with stdin and captures stdout', async () => {
    const r = await pool.run({ code: 'name = input()\nprint("Hello,", name)\n', stdin: 'Asha\n' });
    expect(r).toMatchObject({ status: 'ok', exitCode: 0, stdout: 'Hello, Asha\n', stderr: '' });
  });

  it('reports exceptions with a traceback and exit code 1', async () => {
    const r = await pool.run({ code: 'print("before")\nprint(1 / 0)\n' });
    expect(r.status).toBe('runtime_error');
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe('before\n');
    expect(r.stderr).toContain('ZeroDivisionError');
    expect(r.stderr).toContain('line 2');
  });

  it('honours sys.exit codes', async () => {
    const r = await pool.run({ code: 'import sys\nsys.exit(3)\n' });
    expect(r).toMatchObject({ status: 'runtime_error', exitCode: 3 });
  });

  it('stops a program at the time limit, keeps its partial output and recovers', async () => {
    const r = await pool.run({ code: 'print("started")\nwhile True:\n    pass\n', timeLimitMs: 1000 });
    expect(r.status).toBe('timeout');
    expect(r.stdout).toBe('started\n');
    const next = await pool.run({ code: 'print("ok")' });
    expect(next).toMatchObject({ status: 'ok', stdout: 'ok\n' });
  });

  it('enforces the memory cap', async () => {
    const r = await pool.run({
      code: 'a = []\nwhile True:\n    a.append("x" * 1000000)\n',
      timeLimitMs: 30_000,
    });
    expect(r.status).toBe('memory_limit');
    expect(r.stderr).toContain('MemoryError');
  });

  describe('recursion', () => {
    const memoised = (n: number) =>
      [
        'import functools, sys',
        'sys.setrecursionlimit(1_000_000)',
        '@functools.lru_cache(maxsize=None)',
        'def fib(n):',
        '    return n if n < 2 else fib(n - 1) + fib(n - 2)',
        `print(fib(${n}))`,
        '',
      ].join('\n');

    it('runs recursion through lru_cache 150 levels deep', async () => {
      // Upstream's 512 KiB stack overflowed at about 60 levels.
      const r = await pool.run({ code: memoised(150) });
      expect(r).toMatchObject({ status: 'ok', exitCode: 0, stdout: '9969216677189303386214405760200\n' });
    });

    it('ends deeper recursion through C code with a RecursionError, not a crash', async () => {
      const r = await pool.run({ code: memoised(5000) });
      expect(r.status).toBe('runtime_error');
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain('RecursionError: maximum recursion depth exceeded');
      expect(r.stderr).toContain('Note: recursion is limited here.');
      expect(r.stderr).not.toContain('The program crashed');
    });

    it('lets the program catch that RecursionError and carry on', async () => {
      const code = [
        'import functools',
        '@functools.cache',
        'def depth(n):',
        '    return 0 if n == 0 else 1 + depth(n - 1)',
        'try:',
        '    depth(100_000)',
        'except RecursionError:',
        '    print("too deep")',
        'print(depth(100))',
        '',
      ].join('\n');
      expect(await pool.run({ code })).toMatchObject({ status: 'ok', stdout: 'too deep\n100\n', stderr: '' });
    });

    it('runs plain recursion as deep as the recursion limit allows', async () => {
      const code = [
        'import sys',
        'sys.setrecursionlimit(200_000)',
        'def depth(n):',
        '    return 0 if n == 0 else 1 + depth(n - 1)',
        'print(depth(50_000))',
        '',
      ].join('\n');
      expect(await pool.run({ code })).toMatchObject({ status: 'ok', stdout: '50000\n' });
    });

    it('reports recursion that CPython does not count as too deep, and recovers', async () => {
      // 200,000 nested iterators: no Python frames, so no RecursionError; the engine's call stack ends it.
      const code = 'it = iter([1])\nfor _ in range(200_000):\n    it = map(abs, it)\nprint(sum(it))\n';
      const r = await pool.run({ code, timeLimitMs: 30_000 });
      expect(r.status).toBe('runtime_error');
      expect(r.exitCode).toBeNull();
      expect(r.stderr).toContain('The program crashed: recursion too deep');
      expect(await pool.run({ code: 'print("ok")' })).toMatchObject({ status: 'ok', stdout: 'ok\n' });
    });
  });

  it('enforces a single allocation at the edge of the memory cap', async () => {
    // The allocator aborts instead of raising MemoryError in a narrow band just below the cap.
    for (const mb of [200, 229, 230, 231, 300]) {
      const r = await pool.run({ code: `x = bytearray(${mb} * 1024 * 1024)\nprint(len(x))\n` });
      if (mb === 200) expect(r).toMatchObject({ status: 'ok', stdout: `${200 * 1024 * 1024}\n` });
      else if (mb === 300) expect(r.status).toBe('memory_limit');
      else expect(['ok', 'memory_limit']).toContain(r.status);
    }
  });

  it('enforces the output cap', async () => {
    const r = await pool.run({ code: 'while True:\n    print("x" * 1000)\n', maxOutputBytes: 10_000 });
    expect(r.status).toBe('output_limit');
    expect(r.outputTruncated).toBe(true);
    expect(r.stdout.length).toBe(10_000);
  });

  it('gives the program an empty in-memory file system and no host access', async () => {
    const code = [
      'import os',
      'print(sorted(os.listdir("/sandbox")))',
      'print(dict(os.environ).get("HOME"), len(os.environ) < 8)',
      'for path in ["/etc/hostname", "/proc/self/environ", "../package.json", "/home"]:',
      '    try:',
      '        open(path).read(); print("READ", path)',
      '    except OSError as e:',
      '        print("blocked", type(e).__name__)',
      'try:',
      '    import socket; socket.socket().connect(("127.0.0.1", 80)); print("CONNECTED")',
      'except OSError as e:',
      '    print("no network", type(e).__name__)',
      'try:',
      '    import subprocess; subprocess.run(["echo", "hi"]); print("SPAWNED")',
      'except OSError as e:',
      '    print("no processes", type(e).__name__)',
    ].join('\n');
    const r = await pool.run({ code });
    expect(r.status).toBe('ok');
    expect(r.stdout).toBe(
      [
        "['main.py']",
        '/sandbox True',
        'blocked FileNotFoundError',
        'blocked FileNotFoundError',
        'blocked FileNotFoundError',
        'blocked FileNotFoundError',
        'no network OSError',
        'no processes OSError',
        '',
      ].join('\n'),
    );
  });

  it('lets a program keep files in its own folder', async () => {
    const code = [
      'import os',
      'os.makedirs("/sandbox/out/deep")',
      'with open("/sandbox/out/deep/notes.txt", "w") as f:',
      '    f.write("line 1\\nline 2\\n")',
      // Writing the same file again and again, and moving files about, uses nothing up.
      'for _ in range(300):',
      '    with open("/sandbox/out/scratch.bin", "wb") as f:',
      '        f.write(b"x" * 100_000)',
      'for _ in range(300):',
      '    os.rename("/sandbox/out/deep/notes.txt", "/sandbox/notes.txt")',
      '    os.rename("/sandbox/notes.txt", "/sandbox/out/deep/notes.txt")',
      'os.rename("/sandbox/out/deep/notes.txt", "/sandbox/notes.txt")',
      'with open("/sandbox/notes.txt", "a") as f:',
      '    f.write("line 3\\n")',
      'print(open("/sandbox/notes.txt").read().split())',
      'print(sorted(os.listdir("/sandbox")), os.path.getsize("/sandbox/out/scratch.bin"))',
    ].join('\n');
    const r = await pool.run({ code });
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      "['line', '1', 'line', '2', 'line', '3']\n['main.py', 'notes.txt', 'out'] 100000\n",
    );
  });

  // The folder lives in the server's memory, outside the WebAssembly limit: without an allowance one
  // answer could take gigabytes while it is being graded.
  it('stops a program that fills its folder, by every way a file can grow', async () => {
    const code = [
      'import os, errno',
      'def attempt(label, action):',
      '    try:',
      '        action(); print(label, "ALLOWED")',
      '    except OSError as e:',
      '        print(label, errno.errorcode[e.errno])',
      'written = 0',
      'try:',
      '    with open("/sandbox/big.bin", "wb", buffering=0) as f:',
      '        while True:',
      '            written += f.write(b"x" * 65536)',
      'except OSError as e:',
      '    print("write", errno.errorcode[e.errno], written)',
      // Deleting the file gives nothing back: a descriptor that is still open would keep its bytes.
      'os.remove("/sandbox/big.bin")',
      'fd = os.open("/sandbox/small.bin", os.O_WRONLY | os.O_CREAT)',
      'attempt("after delete", lambda: os.write(fd, b"x"))',
      'attempt("pwrite", lambda: os.pwrite(fd, b"x", 1 << 30))',
      'attempt("truncate", lambda: os.ftruncate(fd, 1 << 30))',
      'attempt("allocate", lambda: os.posix_fallocate(fd, 0, 1 << 30))',
      // Files can be opened relative to a directory descriptor as well.
      'folder = os.open("/sandbox", os.O_RDONLY | os.O_DIRECTORY)',
      'other = os.open("other.bin", os.O_WRONLY | os.O_CREAT, dir_fd=folder)',
      'attempt("through a folder", lambda: os.write(other, b"x"))',
      // Standard input is a file of the same kind, and it is not the program's to resize.
      'attempt("stdin", lambda: os.ftruncate(0, 1 << 30))',
      'print(input())',
    ].join('\n');
    const r = await pool.run({ code, stdin: 'still readable\n' });
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        `write ENOSPC ${PYTHON_FILE_LIMITS.maxBytes}`,
        'after delete ENOSPC',
        'pwrite ENOSPC',
        'truncate ENOSPC',
        'allocate ENOSPC',
        'through a folder ENOSPC',
        'stdin EBADF',
        'still readable',
        '',
      ].join('\n'),
    );
    expect(r.status).toBe('ok');
  });

  it('limits how many files and folders a program creates', async () => {
    const code = [
      'import os, errno',
      'created = 0',
      'try:',
      '    for i in range(10_000):',
      '        open(f"/sandbox/f{i}", "w").close()',
      '        created += 1',
      'except OSError as e:',
      '    print("files", created, errno.errorcode[e.errno])',
      'for label, action in [',
      '    ("folder", lambda: os.mkdir("/sandbox/more")),',
      '    ("link", lambda: os.link("/sandbox/f0", "/sandbox/alias")),',
      ']:',
      '    try:',
      '        action(); print(label, "ALLOWED")',
      '    except OSError as e:',
      '        print(label, errno.errorcode[e.errno])',
      // What exists stays usable.
      'os.rename("/sandbox/f0", "/sandbox/renamed")',
      'with open("/sandbox/renamed", "w") as f:',
      '    f.write("ok")',
      'print(open("/sandbox/renamed").read(), len(os.listdir("/sandbox")))',
    ].join('\n');
    const r = await pool.run({ code });
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        `files ${PYTHON_FILE_LIMITS.maxEntries} ENOSPC`,
        'folder ENOSPC',
        'link ENOSPC',
        `ok ${PYTHON_FILE_LIMITS.maxEntries + 1}`,
        '',
      ].join('\n'),
    );
  });

  it('does not leak state between runs', async () => {
    const first = await pool.run({
      code: 'import builtins\nbuiltins.leak = 1\nopen("/sandbox/x.txt", "w").write("x")\nprint("set")',
    });
    expect(first.status).toBe('ok');
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        pool.run({ code: 'import builtins, os\nprint(hasattr(builtins, "leak"), os.listdir("/sandbox"))' }),
      ),
    );
    for (const r of results) expect(r.stdout).toBe("False ['main.py']\n");
  });

  it('handles unicode and CRLF input', async () => {
    const r = await pool.run({
      code: 'import sys\nfor line in sys.stdin:\n    print(repr(line))\nprint("नमस्ते 🙂")',
      stdin: 'a\r\nb\r\n',
    });
    expect(r.stdout).toBe("'a\\n'\n'b\\n'\nनमस्ते 🙂\n");
  });

  it('queues more jobs than workers', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => pool.run({ code: `print(${i} * 2)` })),
    );
    expect(results.map((r) => r.stdout.trim())).toEqual(Array.from({ length: 12 }, (_, i) => String(i * 2)));
  });
});
