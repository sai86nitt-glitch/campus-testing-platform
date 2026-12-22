import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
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
