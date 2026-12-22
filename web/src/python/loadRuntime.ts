/** Downloads and compiles the vendored CPython (13 MB, about 6 MB compressed), with progress. */
import wasmUrl from '../../../runtime/python/python.wasm?url';

/**
 * Size of runtime/python/python.wasm. Only the denominator of the progress bar: production serves the file
 * compressed, and then Content-Length counts compressed bytes while the page sees decompressed ones.
 */
const RUNTIME_BYTES = 13_343_825;

/** Without a single new byte for this long the download is given up, so that the user can retry. */
const STALL_TIMEOUT_MS = 45_000;

/** `total` may be an estimate; `loaded` never exceeds it. */
export type OnDownload = (loaded: number, total: number) => void;

/** Rejects with an Error whose message can be shown to the user. */
export async function loadRuntime(onDownload: OnDownload): Promise<WebAssembly.Module> {
  if (typeof WebAssembly !== 'object') {
    throw new Error(
      'This browser does not support WebAssembly, which Python needs. Use an up-to-date browser.',
    );
  }
  const body = await download(onDownload);
  if (typeof WebAssembly.compileStreaming === 'function') {
    try {
      return await WebAssembly.compileStreaming(body);
    } catch {
      // Some browsers and extensions refuse the streaming form. The plain form below also gives a broken
      // download its one retry, and reports the reason if that fails too.
    }
    return compile(await (await download(onDownload)).arrayBuffer());
  }
  return compile(await body.arrayBuffer());
}

async function compile(bytes: ArrayBuffer): Promise<WebAssembly.Module> {
  try {
    return await WebAssembly.compile(bytes);
  } catch (error) {
    throw new Error(
      `The browser could not prepare Python (${messageOf(error)}). Reload the page to try again.`,
    );
  }
}

/**
 * The runtime as a Response that reports progress while it is read. It always says application/wasm, whatever
 * the server sent, because compileStreaming insists on that type.
 */
async function download(onDownload: OnDownload): Promise<Response> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), STALL_TIMEOUT_MS);
  };
  const failure = (error: unknown) => {
    clearTimeout(timer);
    return new Error(
      abort.signal.aborted
        ? 'The Python download stopped responding. Check the network connection and try again.'
        : `Python could not be downloaded (${messageOf(error)}). Check the network connection and try again.`,
    );
  };

  watch();
  let response: Response;
  try {
    response = await fetch(wasmUrl, { signal: abort.signal, credentials: 'same-origin' });
  } catch (error) {
    throw failure(error);
  }
  // A missing file can also come back as 200 with the app's index.html.
  if (!response.ok || response.headers.get('Content-Type')?.startsWith('text/html')) {
    clearTimeout(timer);
    void response.body?.cancel();
    throw new Error(
      response.ok || response.status === 404
        ? 'The Python files are not on the server. Reload the page to get the current version.'
        : `Python could not be downloaded: the server answered ${response.status}. Try again in a moment.`,
    );
  }

  const length = Number(response.headers.get('Content-Length'));
  const total = !response.headers.get('Content-Encoding') && length > 0 ? length : RUNTIME_BYTES;
  const source = response.body?.getReader();
  if (!source) {
    clearTimeout(timer);
    return new Response(await response.arrayBuffer(), WASM);
  }

  let loaded = 0;
  onDownload(0, total);
  const counted = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const { done, value } = await source.read();
        if (done) {
          clearTimeout(timer);
          controller.close();
          return;
        }
        watch();
        loaded += value.byteLength;
        onDownload(Math.min(loaded, total), total);
        controller.enqueue(value);
      } catch (error) {
        controller.error(failure(error));
      }
    },
    cancel(reason) {
      clearTimeout(timer);
      return source.cancel(reason);
    },
  });
  return new Response(counted, WASM);
}

const WASM: ResponseInit = { headers: { 'Content-Type': 'application/wasm' } };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
