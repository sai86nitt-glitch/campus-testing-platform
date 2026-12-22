/**
 * Runs Python in the browser: the engine behind the Run buttons.
 *
 * Mirrors the server's worker pool (server/sandbox/pool.ts) so that what a candidate sees is what grading will
 * see: same engine, same statuses, same limits. The time limit is enforced by terminating the worker, output
 * printed before that is kept, and every run is a fresh interpreter.
 *
 * Framework-free. React components use usePythonRunner.ts.
 */
import { PYTHON } from '../../../shared/constants';
import { toRunResult } from '../../../shared/python/runner-core.js';
import { outputsMatch } from '../../../shared/scoring';
import type { CaseStatus, RunResult, RunStatus } from '../../../shared/types';
import { loadRuntime, type OnDownload } from './loadRuntime';
import type { OutputStream, WorkerReply, WorkerRequest } from './protocol';

export type { OutputStream } from './protocol';

export type LoadState =
  | { status: 'idle' }
  /** `progress` is 0 to 1. At 1 the download is complete and Python is starting. */
  | { status: 'loading'; progress: number; loadedBytes: number; totalBytes: number }
  | { status: 'ready' }
  /** `reason` is written for the user. Calling preload() or run() tries again. */
  | { status: 'failed'; reason: string };

/** 'cancelled' exists only in the browser: the run was stopped by cancel() or replaced by a newer run. */
export type BrowserRunStatus = RunStatus | 'cancelled';
export type BrowserRunResult = Omit<RunResult, 'status'> & { status: BrowserRunStatus };

export interface PythonRunOptions {
  code: string;
  stdin?: string;
  /** Default PYTHON.defaultTimeLimitMs. Counts from the start of the program, not from the download. */
  timeLimitMs?: number;
  /** Called with each piece of output as it appears, in the order the program wrote it. */
  onOutput?: (stream: OutputStream, text: string) => void;
}

export interface PythonRun {
  /** Never rejects. Failures of the runner itself are `internal_error` with the reason in `stderr`. */
  result: Promise<BrowserRunResult>;
  /** Stops the program; `result` resolves at once with status 'cancelled' and the output so far. */
  cancel(): void;
}

export interface SampleCase {
  input: string;
  expectedOutput: string;
}

export interface SampleResult extends SampleCase {
  /** Decided like the server's grader. 'not_run' for cases left over after a cancel. */
  status: CaseStatus;
  exitCode: number | null;
  timeMs: number;
  stdout: string;
  stderr: string;
}

export interface SampleRunOutcome {
  cancelled: boolean;
  /** One entry per case, in order. */
  results: SampleResult[];
}

export interface SampleRun {
  /** Never rejects. */
  outcome: Promise<SampleRunOutcome>;
  cancel(): void;
}

export type SelfTestResult =
  /** `ms` is the time the small test program took, without the download. `version` is e.g. "3.12.0". */
  { ok: true; ms: number; version: string } | { ok: false; reason: string };

/** The part of Worker the runner uses, so that tests can substitute a fake. */
export interface RunnerWorker {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(request: WorkerRequest): void;
  terminate(): void;
}

export interface PythonRunnerDeps {
  createWorker: () => RunnerWorker;
  loadRuntime: (onDownload: OnDownload) => Promise<WebAssembly.Module>;
}

const WASM_PAGES_PER_MB = 16;
const MEMORY_MAX_PAGES = PYTHON.memoryLimitMb * WASM_PAGES_PER_MB;

// Finished interpreters stay in the worker's memory until it is garbage-collected, and browsers limit how much
// address space WebAssembly may reserve. Replacing the worker now and then, always after a big run, frees it.
const RECYCLE_AFTER_RUNS = 20;
const HEAVY_RUN_BYTES = 64 * 1024 * 1024;

/** A worker that has not reported in by then never will (script blocked, browser out of resources). */
const WORKER_START_TIMEOUT_MS = 30_000;

/** One worker and the run currently using it. */
interface Slot {
  worker: RunnerWorker;
  ready: Promise<void>;
  runs: number;
  onReply: ((reply: WorkerReply) => void) | null;
  onCrash: ((message: string) => void) | null;
}

/**
 * One program at a time: starting a run (or sample run, or self-test) cancels the one in progress. Queueing
 * would make a new run wait for a program the user has already given up on.
 */
export class BrowserPythonRunner {
  private state: LoadState = { status: 'idle' };
  private readonly listeners = new Set<() => void>();
  private loading: Promise<LoadState> | null = null;
  private module: WebAssembly.Module | null = null;
  private slot: Slot | null = null;
  private cancelActive: (() => void) | null = null;
  private seq = 0;

  constructor(private readonly deps: PythonRunnerDeps) {}

  /** The same object until something changes (usable with useSyncExternalStore). */
  readonly getLoadState = (): LoadState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Downloads and compiles Python once and keeps a worker waiting. Safe to call repeatedly. Never rejects:
   * resolves with the state reached, 'ready' or 'failed'. After a failure the next call tries again.
   */
  preload(): Promise<LoadState> {
    this.loading ??= this.load().then((state) => {
      if (state.status === 'failed') this.loading = null;
      this.setState(state);
      return state;
    });
    return this.loading;
  }

  run(options: PythonRunOptions): PythonRun {
    const run = this.start(options);
    this.takeOver(run.cancel, run.result);
    return run;
  }

  /** Runs the cases in order, each in a fresh interpreter with its own time limit. */
  runSamples(
    code: string,
    cases: readonly SampleCase[],
    timeLimitMs: number,
    /** Called after every case with the results so far. */
    onProgress?: (results: SampleResult[]) => void,
  ): SampleRun {
    let cancelled = false;
    let current: PythonRun | null = null;
    const cancel = () => {
      cancelled = true;
      current?.cancel();
    };

    const runAll = async (): Promise<SampleRunOutcome> => {
      const results: SampleResult[] = [];
      const leftOver = { status: 'not_run' as CaseStatus, stderr: '' };
      for (const { input, expectedOutput } of cases) {
        if (cancelled) break;
        current = this.start({ code, stdin: input, timeLimitMs });
        const { status, exitCode, timeMs, stdout, stderr } = await current.result;
        if (status === 'cancelled') break;
        results.push({
          status:
            status === 'ok' ? (outputsMatch(stdout, expectedOutput) ? 'passed' : 'wrong_answer') : status,
          exitCode,
          timeMs,
          stdout,
          stderr,
          input,
          expectedOutput,
        });
        onProgress?.([...results]);
        if (status === 'internal_error' && this.state.status === 'failed') {
          // Python could not be loaded: do not repeat the download for every remaining case.
          leftOver.status = status;
          leftOver.stderr = stderr;
          break;
        }
      }
      const rest = cases.slice(results.length);
      for (const { input, expectedOutput } of rest) {
        results.push({ ...leftOver, exitCode: null, timeMs: 0, stdout: '', input, expectedOutput });
      }
      return { cancelled: rest.length > 0 && leftOver.status === 'not_run', results };
    };

    // Cancel the previous run before the first case starts, not after.
    this.cancelActive?.();
    const outcome = runAll();
    this.takeOver(cancel, outcome);
    return { outcome, cancel };
  }

  /** Checks that Python loads, reads input, computes and prints. For the candidate's system check. */
  async selfTest(): Promise<SelfTestResult> {
    const loaded = await this.preload();
    if (loaded.status === 'failed') return { ok: false, reason: loaded.reason };
    const { result } = this.run({
      code: 'import sys\nprint(sys.version.split()[0], sum(int(n) for n in input().split()))\n',
      stdin: '19 23\n',
    });
    const { status, stdout, stderr, timeMs } = await result;
    const match = /^(\d+\.\d+\.\d+\S*) 42\n$/.exec(stdout);
    if (status === 'ok' && match) return { ok: true, ms: timeMs, version: match[1]! };
    switch (status) {
      case 'cancelled':
        return { ok: false, reason: 'The Python check was interrupted by another run.' };
      case 'timeout':
        return { ok: false, reason: 'Python started but is too slow on this computer.' };
      case 'internal_error':
        return { ok: false, reason: stderr };
      default:
        return { ok: false, reason: 'Python started but did not work correctly in this browser.' };
    }
  }

  private setState(state: LoadState): void {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }

  private async load(): Promise<LoadState> {
    try {
      if (!this.module) {
        let shown = -1;
        const onDownload: OnDownload = (loadedBytes, totalBytes) => {
          const progress = totalBytes > 0 ? loadedBytes / totalBytes : 0;
          // Hundreds of chunks arrive; whole percents are enough for a progress bar.
          const percent = Math.floor(progress * 100);
          if (percent === shown) return;
          shown = percent;
          this.setState({ status: 'loading', progress, loadedBytes, totalBytes });
        };
        onDownload(0, 0);
        this.module = await this.deps.loadRuntime(onDownload);
      } else {
        this.setState({ status: 'loading', progress: 1, loadedBytes: 0, totalBytes: 0 });
      }
      await this.warmWorker().ready;
      return { status: 'ready' };
    } catch (error) {
      return { status: 'failed', reason: messageOf(error) };
    }
  }

  /** Makes `cancel` the way to stop what is running now, after stopping what ran before. */
  private takeOver(cancel: () => void, done: Promise<unknown>): void {
    this.cancelActive?.();
    this.cancelActive = cancel;
    void done.then(() => {
      if (this.cancelActive === cancel) this.cancelActive = null;
    });
  }

  private warmWorker(): Slot {
    this.slot ??= this.spawn();
    return this.slot;
  }

  /** Starts a worker and gives it the compiled runtime. */
  private spawn(): Slot {
    const worker = this.deps.createWorker();
    const slot: Slot = { worker, ready: Promise.resolve(), runs: 0, onReply: null, onCrash: null };
    slot.ready = new Promise<void>((resolve, reject) => {
      const crash = (message: string) => {
        clearTimeout(timer);
        this.retire(slot);
        reject(new Error(message));
        slot.onCrash?.(message);
      };
      const timer = setTimeout(
        () => crash('Python did not start. Reload the page to try again.'),
        WORKER_START_TIMEOUT_MS,
      );
      worker.onmessage = ({ data }) => {
        if (data.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else {
          slot.onReply?.(data);
        }
      };
      worker.onerror = (event) => {
        // A script that could not be loaded reports no message at all.
        crash(
          event.message
            ? `The Python runner crashed: ${event.message}`
            : 'The Python runner could not start. Reload the page to try again.',
        );
      };
      worker.onmessageerror = () => crash('The Python runner could not read a message. Reload the page.');
      try {
        worker.postMessage({ type: 'init', module: this.module!, memoryMaxPages: MEMORY_MAX_PAGES });
      } catch (error) {
        crash(`The Python runner could not start: ${messageOf(error)}`);
      }
    });
    // Whoever needs the worker awaits `ready`; a spare one that fails must not be an unhandled rejection.
    slot.ready.catch(() => undefined);
    return slot;
  }

  private retire(slot: Slot): void {
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.worker.onmessageerror = null;
    slot.worker.terminate();
    if (this.slot === slot) this.slot = null;
  }

  /** Starts one program without touching `cancelActive`. */
  private start(options: PythonRunOptions): PythonRun {
    const { code, stdin = '', timeLimitMs = PYTHON.defaultTimeLimitMs, onOutput } = options;
    const id = ++this.seq;
    const output = new OutputCollector(onOutput);
    let slot: Slot | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let startedAt: number | null = null;
    let settled = false;
    let resolve!: (result: BrowserRunResult) => void;
    const result = new Promise<BrowserRunResult>((r) => (resolve = r));

    const settle = (outcome: RunOutcome, keepWorker: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (slot) {
        slot.onReply = null;
        slot.onCrash = null;
        slot.runs++;
        if (!keepWorker || slot.runs >= RECYCLE_AFTER_RUNS) {
          this.retire(slot);
          // Start the replacement now, so that the next run does not wait for it.
          try {
            this.warmWorker();
          } catch {
            // The next run tries again and reports the reason.
          }
        }
      }
      try {
        output.finish(outcome.message);
      } finally {
        // Even when the caller's onOutput throws: a run must never stay unresolved.
        resolve({
          status: outcome.status,
          exitCode: outcome.exitCode ?? null,
          stdout: output.text.stdout,
          stderr: output.text.stderr,
          timeMs: outcome.timeMs ?? (startedAt === null ? 0 : Math.round(performance.now() - startedAt)),
          outputTruncated: outcome.status === 'output_limit',
        });
      }
    };
    const fail = (message: string) => settle({ status: 'internal_error', message }, false);

    const onReply = (reply: WorkerReply) => {
      if (reply.type === 'ready' || reply.id !== id) return;
      if (reply.type === 'chunks') {
        for (const [stream, data] of reply.batch) output.push(stream, data);
      } else if (reply.type === 'error') {
        fail(`The Python runner failed: ${reply.message}`);
      } else {
        const { raw } = reply;
        const keepWorker = raw.memoryBytes <= HEAVY_RUN_BYTES;
        // Browsers delay timers in background tabs, so a program can finish before its overdue timer fires.
        if (raw.timeMs > timeLimitMs) {
          settle({ status: 'timeout', timeMs: Math.round(raw.timeMs) }, keepWorker);
          return;
        }
        const written = output.text.stderr;
        const { status, exitCode, timeMs, stderr } = toRunResult({ ...raw, stderr: written });
        // toRunResult explains crashes of the interpreter at the end of stderr.
        settle({ status, exitCode, timeMs, message: stderr.slice(written.length) }, keepWorker);
      }
    };

    const launch = async () => {
      const loaded = await this.preload();
      if (settled) return;
      if (loaded.status === 'failed') return fail(loaded.reason);
      const warm = this.warmWorker();
      await warm.ready;
      if (settled) return;
      slot = warm;
      slot.onReply = onReply;
      slot.onCrash = fail;
      startedAt = performance.now();
      timer = setTimeout(() => settle({ status: 'timeout' }, false), timeLimitMs);
      slot.worker.postMessage({ type: 'run', id, code, stdin, maxOutputBytes: PYTHON.maxOutputBytes });
    };
    launch().catch((error: unknown) => fail(messageOf(error)));

    return { result, cancel: () => settle({ status: 'cancelled' }, false) };
  }
}

interface RunOutcome {
  status: BrowserRunStatus;
  exitCode?: number | null;
  timeMs?: number;
  /** Added to stderr after the program's own output. */
  message?: string;
}

/** Turns byte chunks into text. A character may be split between two chunks, hence the streaming decoders. */
class OutputCollector {
  readonly text: Record<OutputStream, string> = { stdout: '', stderr: '' };
  // ignoreBOM keeps a leading U+FEFF in the text, as the server does; dropping it could turn a fail into a pass.
  private readonly decoders: Record<OutputStream, TextDecoder> = {
    stdout: new TextDecoder('utf-8', { ignoreBOM: true }),
    stderr: new TextDecoder('utf-8', { ignoreBOM: true }),
  };

  constructor(private readonly onOutput?: (stream: OutputStream, text: string) => void) {}

  push(stream: OutputStream, data: Uint8Array): void {
    this.add(stream, this.decoders[stream].decode(data, { stream: true }));
  }

  /** Flushes characters cut off in the middle and appends the runner's own message, on its own line. */
  finish(message = ''): void {
    this.add('stdout', this.decoders.stdout.decode());
    this.add('stderr', this.decoders.stderr.decode());
    const { stderr } = this.text;
    this.add(
      'stderr',
      message && stderr && !/\n$/.test(stderr) && !/^\n/.test(message) ? `\n${message}` : message,
    );
  }

  private add(stream: OutputStream, text: string): void {
    if (!text) return;
    this.text[stream] += text;
    this.onOutput?.(stream, text);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

let shared: BrowserPythonRunner | null = null;

/** The app's runner. Shared, so that Python loaded by the system check is ready when the exam opens. */
export function getPythonRunner(): BrowserPythonRunner {
  shared ??= new BrowserPythonRunner({
    createWorker: () => new Worker(new URL('./runner.worker.ts', import.meta.url), { type: 'module' }),
    loadRuntime,
  });
  return shared;
}
