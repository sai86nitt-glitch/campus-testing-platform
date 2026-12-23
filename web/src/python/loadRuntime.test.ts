import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRuntime } from './loadRuntime';

/** The smallest valid WebAssembly binary: magic number and version. */
const EMPTY_MODULE = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);

const answer = (headers: Record<string, string> = {}, body: BodyInit = EMPTY_MODULE, status = 200) =>
  new Response(body, { status, headers });

describe('loadRuntime', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.restoreAllMocks());

  it('compiles the download and reports progress, whatever MIME type the server sends', async () => {
    fetchMock.mockImplementation(async () =>
      answer({ 'Content-Type': 'application/octet-stream', 'Content-Length': '8' }),
    );
    const progress = vi.fn();
    expect(await loadRuntime(progress)).toBeInstanceOf(WebAssembly.Module);
    expect(progress.mock.calls).toEqual([
      [0, 8],
      [8, 8],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not take the compressed size for the total', async () => {
    fetchMock.mockImplementation(async () => answer({ 'Content-Encoding': 'br', 'Content-Length': '5' }));
    const progress = vi.fn();
    await loadRuntime(progress);
    expect(progress.mock.lastCall![1]).toBeGreaterThan(10_000_000);
  });

  it('falls back to compiling the whole file when streaming is missing or refused', async () => {
    fetchMock.mockImplementation(async () => answer());
    vi.spyOn(WebAssembly, 'compileStreaming').mockRejectedValue(new TypeError('refused'));
    expect(await loadRuntime(() => undefined)).toBeInstanceOf(WebAssembly.Module);
    vi.stubGlobal('WebAssembly', { compile: WebAssembly.compile, Module: WebAssembly.Module });
    expect(await loadRuntime(() => undefined)).toBeInstanceOf(WebAssembly.Module);
  });

  it('explains failures in words', async () => {
    const load = () => loadRuntime(() => undefined);
    fetchMock.mockImplementation(async () => answer({ 'Content-Type': 'text/html' }, '<!doctype html>'));
    await expect(load()).rejects.toThrow('not on the server');
    fetchMock.mockImplementation(async () => answer({}, 'busy', 503));
    await expect(load()).rejects.toThrow('the server answered 503');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(load()).rejects.toThrow('Check the network connection');
    fetchMock.mockImplementation(async () => answer({}, 'not wasm'));
    await expect(load()).rejects.toThrow('could not prepare Python');
  });

  it('gives up when the download stalls', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) =>
          init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
        ),
    );
    const failure = expect(loadRuntime(() => undefined)).rejects.toThrow('stopped responding');
    await vi.advanceTimersByTimeAsync(45_000);
    await failure;
  });
});
