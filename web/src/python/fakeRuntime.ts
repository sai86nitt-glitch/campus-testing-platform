/** Test helpers: a runner whose workers are scripted by the test. Used by this folder's and the pages' tests. */
import type { RawRunResult } from '../../../shared/python/runner-core.js';
import type { WorkerReply, WorkerRequest } from './protocol';
import { BrowserPythonRunner, type PythonRunnerDeps, type RunnerWorker } from './runner';

type RunRequest = Extract<WorkerRequest, { type: 'run' }>;

export class FakeWorker implements RunnerWorker {
  onmessage: RunnerWorker['onmessage'] = null;
  onerror: RunnerWorker['onerror'] = null;
  onmessageerror: RunnerWorker['onmessageerror'] = null;
  terminated = false;
  readonly runs: RunRequest[] = [];

  constructor(private readonly program: (request: RunRequest, worker: FakeWorker) => void) {}

  postMessage(request: WorkerRequest): void {
    // Real workers answer later, never inside postMessage.
    queueMicrotask(() => {
      if (this.terminated) return;
      if (request.type === 'init') {
        this.reply({ type: 'ready' });
      } else {
        this.runs.push(request);
        this.program(request, this);
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(reply: WorkerReply): void {
    this.onmessage?.(new MessageEvent('message', { data: reply }));
  }

  /** The program prints. */
  print(text: string | Uint8Array, stream: 'stdout' | 'stderr' = 'stdout'): void {
    const data = typeof text === 'string' ? new TextEncoder().encode(text) : text;
    this.reply({ type: 'chunks', id: this.runs.at(-1)!.id, batch: [[stream, data]] });
  }

  /** The program ends. */
  exit(raw: Partial<RawRunResult> = {}): void {
    this.reply({
      type: 'done',
      id: this.runs.at(-1)!.id,
      raw: {
        exitCode: 0,
        trap: null,
        outputTruncated: false,
        stdout: '',
        stderr: '',
        timeMs: 12.4,
        memoryBytes: 10 * 1024 * 1024,
        memoryMaxBytes: 256 * 1024 * 1024,
        ...raw,
      },
    });
  }

  crash(message: string): void {
    this.onerror?.(new ErrorEvent('error', { message }));
  }
}

/**
 * `program` plays the Python program: it is called for every run and answers through the worker's print(),
 * exit() and crash(). Doing nothing is a program that hangs.
 */
export function fakeRunner(
  program: (request: RunRequest, worker: FakeWorker) => void,
  deps: Partial<PythonRunnerDeps> = {},
) {
  const workers: FakeWorker[] = [];
  const runner = new BrowserPythonRunner({
    createWorker: () => {
      const worker = new FakeWorker(program);
      workers.push(worker);
      return worker;
    },
    loadRuntime: () => Promise.resolve({} as WebAssembly.Module),
    ...deps,
  });
  return { runner, workers };
}
