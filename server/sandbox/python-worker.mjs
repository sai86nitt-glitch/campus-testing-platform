// Worker-thread entry for the Python sandbox pool. Plain ESM so it loads without a TypeScript loader in
// dev, in tests and in the production bundle (scripts/build-server.mjs emits it next to the server bundle).
import { parentPort, workerData } from 'node:worker_threads';
import { runPythonSync, createChunkBatcher } from '../../shared/python/runner-core.js';

const { module, memoryMaxPages } = workerData;

parentPort.on('message', (job) => {
  const batcher = createChunkBatcher((batch) =>
    parentPort.postMessage({ id: job.id, type: 'chunks', batch }),
  );
  let raw;
  try {
    raw = runPythonSync(module, {
      code: job.code,
      stdin: job.stdin,
      maxOutputBytes: job.maxOutputBytes,
      memoryMaxPages,
      onChunk: batcher.push,
    });
  } catch (e) {
    parentPort.postMessage({
      id: job.id,
      type: 'error',
      message: e instanceof Error ? e.message : String(e),
    });
    return;
  }
  batcher.flush();
  // Output travels as chunks (so a killed run keeps its partial output); do not send it twice.
  parentPort.postMessage({ id: job.id, type: 'done', raw: { ...raw, stdout: '', stderr: '' } });
});
