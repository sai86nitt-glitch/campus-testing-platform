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
