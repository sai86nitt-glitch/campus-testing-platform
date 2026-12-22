/** Messages between runner.ts (page) and runner.worker.ts. Same shape as the server's worker pool. */
import type { RawRunResult } from '../../../shared/python/runner-core.js';

export type OutputStream = 'stdout' | 'stderr';

export type WorkerRequest =
  | { type: 'init'; module: WebAssembly.Module; memoryMaxPages: number }
  | { type: 'run'; id: number; code: string; stdin: string; maxOutputBytes: number };

export type WorkerReply =
  | { type: 'ready' }
  | { type: 'chunks'; id: number; batch: Array<[OutputStream, Uint8Array]> }
  /** stdout and stderr are empty: they were sent as chunks. */
  | { type: 'done'; id: number; raw: RawRunResult }
  | { type: 'error'; id: number; message: string };
