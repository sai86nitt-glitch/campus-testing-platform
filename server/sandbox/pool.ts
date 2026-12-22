/**
 * Pool of worker threads that execute untrusted Python inside the WASI sandbox
 * (shared/python/runner-core.js). One job per worker at a time; the wall-clock limit is enforced by
 * terminating the worker, which is then replaced.
 */
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { PYTHON } from '../../shared/constants';
import { toRunResult, withMemoryLimit, type RawRunResult } from '../../shared/python/runner-core.js';
import type { RunResult } from '../../shared/types';

export interface PythonRunRequest {
  code: string;
  stdin?: string;
  /** Wall-clock limit for the whole run, including interpreter start (~50 ms). */
  timeLimitMs?: number;
  maxOutputBytes?: number;
}

export interface PythonPoolOptions {
  /** Path to the vendored python.wasm. */
  wasmPath: string;
  /** Number of worker threads (concurrent runs). */
  size: number;
  /** Linear-memory cap per run in MiB (default PYTHON.memoryLimitMb). */
  memoryLimitMb?: number;
  /** Replace a worker after this many runs to release memory held by finished instances. */
  recycleAfterRuns?: number;
}

/** Anything that can run Python; tests may substitute a fake. */
export interface PythonRunner {
  run(request: PythonRunRequest): Promise<RunResult>;
}

type WorkerMessage =
  | { id: number; type: 'chunks'; batch: Array<['stdout' | 'stderr', Uint8Array]> }
  | { id: number; type: 'done'; raw: RawRunResult }
  | { id: number; type: 'error'; message: string };

interface PooledWorker {
  worker: Worker;
  runs: number;
}

interface QueuedJob {
  request: PythonRunRequest;
  resolve: (result: RunResult) => void;
}

const WASM_PAGES_PER_MB = 16;

export class PythonPool implements PythonRunner {
  private module: WebAssembly.Module | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly idle: PooledWorker[] = [];
  private readonly all = new Set<PooledWorker>();
  private readonly queue: QueuedJob[] = [];
  private seq = 0;
  private busy = 0;
  private closed = false;
  private readonly memoryMaxPages: number;
  private readonly recycleAfterRuns: number;

  constructor(private readonly options: PythonPoolOptions) {
    if (!Number.isInteger(options.size) || options.size < 1) throw new Error('PythonPool size must be >= 1');
    this.memoryMaxPages = (options.memoryLimitMb ?? PYTHON.memoryLimitMb) * WASM_PAGES_PER_MB;
    this.recycleAfterRuns = options.recycleAfterRuns ?? 40;
  }

  /** Compiles the runtime once. Called lazily by run(); call it at startup to fail fast. */
  init(): Promise<void> {
    this.initPromise ??= (async () => {
      const file = await readFile(this.options.wasmPath);
      const bytes = withMemoryLimit(
        new Uint8Array(file.buffer, file.byteOffset, file.byteLength),
        this.memoryMaxPages,
      );
      this.module = await WebAssembly.compile(bytes);
    })();
    return this.initPromise;
  }

  stats(): { size: number; busy: number; queued: number; workers: number } {
    return { size: this.options.size, busy: this.busy, queued: this.queue.length, workers: this.all.size };
  }

  async run(request: PythonRunRequest): Promise<RunResult> {
    if (this.closed) throw new Error('PythonPool is closed');
    await this.init();
    return new Promise<RunResult>((resolve) => {
      this.queue.push({ request, resolve });
      this.pump();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const job of this.queue.splice(0)) job.resolve(internalError('The Python runner was shut down'));
    await Promise.all([...this.all].map((w) => w.worker.terminate()));
    this.all.clear();
    this.idle.length = 0;
  }

  private spawn(): PooledWorker {
    const worker = new Worker(new URL('./python-worker.mjs', import.meta.url), {
      workerData: { module: this.module, memoryMaxPages: this.memoryMaxPages },
      // The WASM linear memory is not part of the JS heap; these only bound the worker's own JS state.
      // The call stack is pinned because it is what stops recursion that CPython does not count, and the
      // C stack inside the module is sized for it (PYTHON_MEMORY_LAYOUT in shared/python/runner-core.js).
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      stdout: false,
      stderr: false,
    });
    worker.unref();
    const pooled: PooledWorker = { worker, runs: 0 };
    this.all.add(pooled);
    worker.once('exit', () => {
      this.all.delete(pooled);
      const i = this.idle.indexOf(pooled);
      if (i >= 0) this.idle.splice(i, 1);
    });
    return pooled;
  }

  private pump(): void {
    while (!this.closed && this.queue.length > 0 && this.busy < this.options.size) {
      const job = this.queue.shift()!;
      const pooled = this.idle.pop() ?? this.spawn();
      this.busy++;
      void this.execute(pooled, job.request).then((result) => {
        this.busy--;
        job.resolve(result);
        this.pump();
      });
    }
  }

  private execute(pooled: PooledWorker, request: PythonRunRequest): Promise<RunResult> {
    return new Promise<RunResult>((resolve) => {
      const id = ++this.seq;
      const { worker } = pooled;
      const timeLimitMs = request.timeLimitMs ?? PYTHON.defaultTimeLimitMs;
      const out: Record<'stdout' | 'stderr', Uint8Array[]> = { stdout: [], stderr: [] };
      const startedAt = performance.now();
      let settled = false;

      const text = (parts: Uint8Array[]) => Buffer.concat(parts).toString('utf8');

      const finish = (result: RunResult, keepWorker: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        pooled.runs++;
        if (keepWorker && pooled.runs < this.recycleAfterRuns && !this.closed) {
          this.idle.push(pooled);
        } else {
          void worker.terminate();
        }
        resolve(result);
      };

      const onMessage = (message: WorkerMessage) => {
        if (message.id !== id) return;
        if (message.type === 'chunks') {
          for (const [stream, data] of message.batch) out[stream].push(data);
          return;
        }
        if (message.type === 'error') {
          finish(internalError(message.message), false);
          return;
        }
        const raw: RawRunResult = { ...message.raw, stdout: text(out.stdout), stderr: text(out.stderr) };
        // A run that grew its memory a lot leaves a big instance behind until GC: recycle the worker.
        const heavy = raw.memoryBytes > 64 * 1024 * 1024;
        finish(toRunResult(raw), !heavy);
      };
      const onError = (error: Error) => finish(internalError(error.message, text(out.stdout)), false);
      const onExit = (code: number) =>
        finish(internalError(`Python worker exited unexpectedly (${code})`), false);

      const timer = setTimeout(() => {
        finish(
          {
            status: 'timeout',
            exitCode: null,
            stdout: text(out.stdout),
            stderr: text(out.stderr),
            timeMs: Math.round(performance.now() - startedAt),
            outputTruncated: false,
          },
          false,
        );
      }, timeLimitMs);

      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.once('exit', onExit);
      worker.postMessage({
        id,
        code: request.code,
        stdin: request.stdin ?? '',
        maxOutputBytes: request.maxOutputBytes ?? PYTHON.maxOutputBytes,
      });
    });
  }
}

function internalError(message: string, stdout = ''): RunResult {
  return {
    status: 'internal_error',
    exitCode: null,
    stdout,
    stderr: message,
    timeMs: 0,
    outputTruncated: false,
  };
}
