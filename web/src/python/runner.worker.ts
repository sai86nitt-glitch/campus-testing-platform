/**
 * Browser counterpart of server/sandbox/python-worker.mjs: runs one Python program per message and blocks
 * this thread until it exits. The page enforces the time limit by terminating the worker.
 *
 * The page compiles python.wasm once and sends the finished WebAssembly.Module here, instead of every worker
 * compiling it: a module can be posted to a dedicated worker in all supported browsers (Chrome, Edge,
 * Firefox 114+, Safari 15+) and shares its machine code, so the worker that replaces a terminated one is ready
 * in milliseconds and neither downloads nor compiles 13 MB again.
 */
import { createChunkBatcher, runPythonSync } from '../../../shared/python/runner-core.js';
import type { WorkerReply, WorkerRequest } from './protocol';

// The web tsconfig has the DOM library, not the worker one; this is the part of the worker scope we use.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(reply: WorkerReply): void;
};

let runtime: { module: WebAssembly.Module; memoryMaxPages: number } | null = null;

scope.onmessage = ({ data }) => {
  if (data.type === 'init') {
    runtime = { module: data.module, memoryMaxPages: data.memoryMaxPages };
    scope.postMessage({ type: 'ready' });
    return;
  }

  const { id, code, stdin, maxOutputBytes } = data;
  try {
    if (!runtime) throw new Error('The Python worker was not initialised');
    const batcher = createChunkBatcher((batch) => scope.postMessage({ type: 'chunks', id, batch }));
    const raw = runPythonSync(runtime.module, {
      code,
      stdin,
      maxOutputBytes,
      memoryMaxPages: runtime.memoryMaxPages,
      onChunk: batcher.push,
    });
    batcher.flush();
    scope.postMessage({ type: 'done', id, raw: { ...raw, stdout: '', stderr: '' } });
  } catch (error) {
    scope.postMessage({ type: 'error', id, message: error instanceof Error ? error.message : String(error) });
  }
};
