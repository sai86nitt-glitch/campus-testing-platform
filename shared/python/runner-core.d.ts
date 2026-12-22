import type { RunResult } from '../types';

export interface RunOptions {
  /** Program source (main.py). */
  code: string;
  /** Entire standard input. */
  stdin?: string;
  /** Combined stdout + stderr cap in bytes. Default 1 MiB. */
  maxOutputBytes?: number;
  /** Declared maximum of the module's memory in 64 KiB pages (for memory-limit classification). */
  memoryMaxPages?: number;
  /** Called synchronously for every captured chunk (copy of the bytes). */
  onChunk?: (stream: 'stdout' | 'stderr', data: Uint8Array) => void;
}

export interface RawRunResult {
  /** Process exit code, or null when the program was cut off (output limit) or trapped. */
  exitCode: number | null;
  /** Message of a WebAssembly trap / engine error, if any. */
  trap: string | null;
  outputTruncated: boolean;
  stdout: string;
  stderr: string;
  timeMs: number;
  memoryBytes: number;
  memoryMaxBytes: number;
}

export function runPythonSync(module: WebAssembly.Module, options: RunOptions): RawRunResult;
export function toRunResult(raw: RawRunResult): RunResult;
export function createChunkBatcher(post: (batch: Array<['stdout' | 'stderr', Uint8Array]>) => void): {
  push(stream: 'stdout' | 'stderr', data: Uint8Array): void;
  flush(): void;
};
export function withMemoryLimit(wasm: Uint8Array, maxPages: number): Uint8Array;
