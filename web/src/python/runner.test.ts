import { describe, expect, it, vi } from 'vitest';
import { PYTHON } from '../../../shared/constants';
import { fakeRunner, type FakeWorker } from './fakeRuntime';
import type { LoadState, RunnerWorker } from './runner';

const hang = () => undefined;
/** Lets the promise chain up to the start of a program finish, also with fake timers. */
const started = async (workers: FakeWorker[]) => {
  await vi.waitFor(() => expect(workers.at(-1)!.runs.length).toBeGreaterThan(0), { interval: 1 });
};

describe('preload', () => {
  it('loads once, reports whole percents and keeps a worker waiting', async () => {
    const loadRuntime = vi.fn(async (onDownload: (loaded: number, total: number) => void) => {
      for (const loaded of [1, 2, 500, 1000]) onDownload(loaded, 1000);
      return {} as WebAssembly.Module;
    });
    const { runner, workers } = fakeRunner(hang, { loadRuntime });
    const states: LoadState[] = [];
    runner.subscribe(() => states.push(runner.getLoadState()));

    expect(runner.getLoadState()).toEqual({ status: 'idle' });
    const [first, second] = await Promise.all([runner.preload(), runner.preload()]);
    expect(first).toEqual({ status: 'ready' });
    expect(second).toBe(first);
    expect(loadRuntime).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(1);
    expect(states.map((s) => (s.status === 'loading' ? s.progress : s.status))).toEqual([0, 0.5, 1, 'ready']);
  });

  it('reports the reason of a failure, and tries again on the next call', async () => {
    const loadRuntime = vi
      .fn()
      .mockRejectedValueOnce(new Error('Check the network connection'))
      .mockResolvedValue({});
    const { runner } = fakeRunner((_, worker) => worker.exit(), { loadRuntime });
    expect(await runner.preload()).toEqual({ status: 'failed', reason: 'Check the network connection' });
    expect(runner.getLoadState()).toMatchObject({ status: 'failed' });
    expect(await runner.preload()).toEqual({ status: 'ready' });
  });

  it('fails when the worker script cannot be loaded, and when it never starts', async () => {
    const worker = (onStart: (worker: RunnerWorker) => void): RunnerWorker => ({
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage() {
        queueMicrotask(() => onStart(this));
      },
      terminate: hang,
    });
    const blocked = fakeRunner(hang, {
      createWorker: () => worker((w) => w.onerror?.(new ErrorEvent('error'))),
    });
    expect(await blocked.runner.preload()).toEqual({
      status: 'failed',
      reason: 'The Python runner could not start. Reload the page to try again.',
    });

    vi.useFakeTimers();
    const silent = fakeRunner(hang, { createWorker: () => worker(hang) }).runner.preload();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await silent).toEqual({
      status: 'failed',
      reason: 'Python did not start. Reload the page to try again.',
    });
  });
});

describe('run', () => {
  it('passes code, input and the output cap, and returns the output', async () => {
    const { runner, workers } = fakeRunner((request, worker) => {
      worker.print(`Hello, ${request.stdin}`);
      worker.print('careful\n', 'stderr');
      worker.exit();
    });
    const pieces: string[] = [];
    const result = await runner.run({
      code: 'print()',
      stdin: 'Asha\n',
      onOutput: (stream, text) => pieces.push(`${stream}:${text}`),
    }).result;
    expect(result).toEqual({
      status: 'ok',
      exitCode: 0,
      stdout: 'Hello, Asha\n',
      stderr: 'careful\n',
      timeMs: 12,
      outputTruncated: false,
    });
    expect(pieces).toEqual(['stdout:Hello, Asha\n', 'stderr:careful\n']);
    expect(workers[0]!.runs[0]).toMatchObject({ code: 'print()', maxOutputBytes: PYTHON.maxOutputBytes });
  });

  it('joins a character that was split between two chunks', async () => {
    const { runner } = fakeRunner((_, worker) => {
      const bytes = new TextEncoder().encode('é');
      worker.print(bytes.slice(0, 1));
      worker.print(bytes.slice(1));
      worker.exit();
    });
    expect((await runner.run({ code: '' }).result).stdout).toBe('é');
  });

  it('stops a program at the time limit, keeps its output and has a fresh worker for the next run', async () => {
    vi.useFakeTimers();
    const { runner, workers } = fakeRunner((request, worker) => {
      worker.print('started\n');
      if (request.code !== 'loop') worker.exit();
    });
    const { result } = runner.run({ code: 'loop', timeLimitMs: 2000 });
    await vi.advanceTimersByTimeAsync(1999);
    expect(workers[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({
      status: 'timeout',
      exitCode: null,
      stdout: 'started\n',
      timeMs: 2000,
    });
    expect(workers[0]!.terminated).toBe(true);
    // Started right away, not when the next run asks for it.
    expect(workers).toHaveLength(2);
    expect(await runner.run({ code: 'fine' }).result).toMatchObject({ status: 'ok', stdout: 'started\n' });
    expect(workers).toHaveLength(2);
  });

  it('does not count the download against the time limit', async () => {
    vi.useFakeTimers();
    const { runner } = fakeRunner((_, worker) => worker.exit(), {
      loadRuntime: () => new Promise((resolve) => setTimeout(() => resolve({} as WebAssembly.Module), 5000)),
    });
    const { result } = runner.run({ code: '', timeLimitMs: 1000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect((await result).status).toBe('ok');
  });

  it('reports a timeout when a delayed timer let the program finish too late', async () => {
    const { runner } = fakeRunner((_, worker) => worker.exit({ timeMs: 1500 }));
    expect(await runner.run({ code: '', timeLimitMs: 1000 }).result).toMatchObject({
      status: 'timeout',
      exitCode: null,
      timeMs: 1500,
    });
  });

  it('cancels a running program', async () => {
    const { runner, workers } = fakeRunner((_, worker) => worker.print('going\n'));
    const run = runner.run({ code: '' });
    await started(workers);
    run.cancel();
    expect(await run.result).toMatchObject({ status: 'cancelled', stdout: 'going\n' });
    expect(workers[0]!.terminated).toBe(true);
    run.cancel();
    expect(workers).toHaveLength(2);
  });

  it('cancels while Python is still loading, without waiting for it', async () => {
    const { runner } = fakeRunner(hang, { loadRuntime: () => new Promise(() => undefined) });
    const run = runner.run({ code: '' });
    run.cancel();
    expect((await run.result).status).toBe('cancelled');
  });

  it('cancels the previous run when a new one starts', async () => {
    const { runner, workers } = fakeRunner((request, worker) => request.code === 'second' && worker.exit());
    const first = runner.run({ code: 'first' });
    await started(workers);
    const second = runner.run({ code: 'second' });
    expect((await first.result).status).toBe('cancelled');
    expect((await second.result).status).toBe('ok');
  });

  it('turns a worker crash into internal_error and recovers', async () => {
    const { runner } = fakeRunner((request, worker) => {
      worker.print('partial');
      if (request.code === 'crash') worker.crash('out of resources');
      else worker.exit();
    });
    expect(await runner.run({ code: 'crash' }).result).toMatchObject({
      status: 'internal_error',
      stdout: 'partial',
      stderr: 'The Python runner crashed: out of resources',
    });
    expect((await runner.run({ code: '' }).result).status).toBe('ok');
  });

  it('turns a failed download into internal_error with the reason', async () => {
    const { runner } = fakeRunner(hang, { loadRuntime: () => Promise.reject(new Error('No network')) });
    expect(await runner.run({ code: '' }).result).toMatchObject({
      status: 'internal_error',
      stderr: 'No network',
    });
  });

  it('maps the output limit, and explains an interpreter crash after the program output', async () => {
    const { runner } = fakeRunner((request, worker) => {
      worker.print('some error', 'stderr');
      worker.exit(
        request.code === 'flood'
          ? { exitCode: null, outputTruncated: true }
          : { exitCode: null, trap: 'RangeError: Maximum call stack size exceeded' },
      );
    });
    expect(await runner.run({ code: 'flood' }).result).toMatchObject({
      status: 'output_limit',
      outputTruncated: true,
    });
    const shown: string[] = [];
    const crashed = await runner.run({ code: 'deep', onOutput: (_, text) => shown.push(text) }).result;
    expect(crashed.status).toBe('runtime_error');
    expect(crashed.stderr).toMatch(/^some error\nThe program crashed: recursion too deep/);
    expect(shown.join('')).toBe(crashed.stderr);
  });

  it('settles even when onOutput throws at the end', async () => {
    const { runner } = fakeRunner((_, worker) => {
      try {
        worker.exit({ exitCode: null, trap: 'boom' });
      } catch {
        // The browser would report this as an uncaught error and carry on.
      }
    });
    const run = runner.run({
      code: '',
      onOutput: () => {
        throw new Error('bug in the page');
      },
    });
    expect((await run.result).status).toBe('runtime_error');
  });

  it('replaces the worker after a run that used a lot of memory', async () => {
    const { runner, workers } = fakeRunner((request, worker) =>
      worker.exit({ memoryBytes: request.code === 'big' ? 200 * 1024 * 1024 : 10 * 1024 * 1024 }),
    );
    await runner.run({ code: 'small' }).result;
    expect(workers).toHaveLength(1);
    await runner.run({ code: 'big' }).result;
    expect(workers.map((w) => w.terminated)).toEqual([true, false]);
  });
});

describe('runSamples', () => {
  /** Prints its input doubled, with the untidy whitespace students produce. */
  const double = (request: { stdin: string }, worker: FakeWorker) => {
    if (request.stdin === 'crash') {
      worker.print('Traceback', 'stderr');
      worker.exit({ exitCode: 1 });
      return;
    }
    if (request.stdin === 'hang') return;
    worker.print(`${Number(request.stdin) * 2} \r\n\n`);
    worker.exit();
  };

  it('decides each case like the grader: exit code 0 and equal output, ignoring trailing whitespace', async () => {
    const { runner } = fakeRunner(double);
    const progress: number[] = [];
    const cases = [
      { input: '1', expectedOutput: '2' },
      { input: '2', expectedOutput: '5' },
      { input: 'crash', expectedOutput: '' },
    ];
    const { cancelled, results } = await runner.runSamples('code', cases, 1000, (done) =>
      progress.push(done.length),
    ).outcome;
    expect(cancelled).toBe(false);
    expect(results.map((r) => r.status)).toEqual(['passed', 'wrong_answer', 'runtime_error']);
    expect(results[1]).toMatchObject({ input: '2', expectedOutput: '5', stdout: '4 \r\n\n', timeMs: 12 });
    expect(results[2]!.stderr).toBe('Traceback');
    expect(progress).toEqual([1, 2, 3]);
  });

  it('carries on after a case that hits the time limit', async () => {
    vi.useFakeTimers();
    const { runner } = fakeRunner(double);
    const { outcome } = runner.runSamples(
      '',
      [
        { input: 'hang', expectedOutput: '' },
        { input: '3', expectedOutput: '6' },
      ],
      1000,
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect((await outcome).results.map((r) => r.status)).toEqual(['timeout', 'passed']);
  });

  it('marks the cases left over after a cancel as not run', async () => {
    const { runner, workers } = fakeRunner(double);
    const samples = runner.runSamples(
      '',
      [
        { input: '1', expectedOutput: '2' },
        { input: 'hang', expectedOutput: '' },
        { input: '3', expectedOutput: '6' },
      ],
      1000,
    );
    await vi.waitFor(() => expect(workers[0]!.runs).toHaveLength(2), { interval: 1 });
    samples.cancel();
    const { cancelled, results } = await samples.outcome;
    expect(cancelled).toBe(true);
    expect(results.map((r) => r.status)).toEqual(['passed', 'not_run', 'not_run']);
  });

  it('is replaced as a whole by a new run', async () => {
    const { runner, workers } = fakeRunner(double);
    const samples = runner.runSamples(
      '',
      [
        { input: 'hang', expectedOutput: '' },
        { input: '1', expectedOutput: '2' },
      ],
      1000,
    );
    await started(workers);
    const run = runner.run({ code: '', stdin: '4' });
    expect((await samples.outcome).cancelled).toBe(true);
    expect((await run.result).stdout).toContain('8');
  });

  it('tries the download once, not once per case, when Python cannot be loaded', async () => {
    const loadRuntime = vi.fn().mockRejectedValue(new Error('No network'));
    const { runner } = fakeRunner(hang, { loadRuntime });
    const cases = Array.from({ length: 3 }, () => ({ input: '', expectedOutput: '' }));
    const { results } = await runner.runSamples('', cases, 1000).outcome;
    expect(results.map((r) => [r.status, r.stderr])).toEqual(Array(3).fill(['internal_error', 'No network']));
    expect(loadRuntime).toHaveBeenCalledTimes(1);
  });
});

describe('selfTest', () => {
  it('returns the version when Python computes the right answer', async () => {
    const { runner } = fakeRunner((request, worker) => {
      const sum = request.stdin.split(/\s+/).reduce((n, word) => n + Number(word), 0);
      worker.print(`3.12.0 ${sum}\n`);
      worker.exit();
    });
    expect(await runner.selfTest()).toEqual({ ok: true, ms: 12, version: '3.12.0' });
  });

  it('explains why Python does not work', async () => {
    const offline = fakeRunner(hang, { loadRuntime: () => Promise.reject(new Error('No network')) });
    expect(await offline.runner.selfTest()).toEqual({ ok: false, reason: 'No network' });
    const wrong = fakeRunner((_, worker) => {
      worker.print('3.12.0 41\n');
      worker.exit();
    });
    expect(await wrong.runner.selfTest()).toMatchObject({ ok: false });
  });
});
