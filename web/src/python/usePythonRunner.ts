import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  getPythonRunner,
  type BrowserPythonRunner,
  type BrowserRunResult,
  type LoadState,
  type OutputStream,
  type PythonRunOptions,
  type SampleCase,
  type SampleResult,
  type SampleRunOutcome,
} from './runner';

/** Program output in the order it was written, split where it changes between stdout and stderr. */
export interface OutputSegment {
  stream: OutputStream;
  text: string;
}

/** A program can print thousands of times a second; the page repaints this often. */
const OUTPUT_REFRESH_MS = 60;

/** A program that keeps alternating between the streams must not produce an element per character. */
const MAX_SEGMENTS = 1_000;

export interface PythonRunnerState {
  /** Download and start-up of Python itself. */
  load: LoadState;
  /** What is in progress. While `load` is not 'ready' the program is still waiting for Python. */
  running: 'program' | 'samples' | null;
  /** Live output of the current run, then the complete output of the last one. */
  output: readonly OutputSegment[];
  /** Outcome of the last run(); null while one is in progress and after reset(). */
  result: BrowserRunResult | null;
  /** Cases finished so far, then all of them. Null before the first runSamples() and after reset(). */
  samples: readonly SampleResult[] | null;
}

export interface UsePythonRunner extends PythonRunnerState {
  run(options: Omit<PythonRunOptions, 'onOutput'>): Promise<BrowserRunResult>;
  runSamples(code: string, cases: readonly SampleCase[], timeLimitMs: number): Promise<SampleRunOutcome>;
  /** Stops this component's run. Does nothing when none is in progress. */
  cancel(): void;
  /** Stops and clears output, result and samples, e.g. when another question is shown. */
  reset(): void;
  /** Loads Python ahead of the first run, or again after a failure. */
  preload(): void;
}

export interface UsePythonRunnerOptions {
  /** Start loading Python when the component mounts. Default true. */
  preload?: boolean;
  /** For tests. */
  runner?: BrowserPythonRunner;
}

type Progress = Omit<PythonRunnerState, 'load'>;
const NOTHING: Progress = { running: null, output: [], result: null, samples: null };

/**
 * React access to the shared runner. All functions are stable. The run is cancelled when the component
 * unmounts, and when any other component starts one.
 */
export function usePythonRunner(options: UsePythonRunnerOptions = {}): UsePythonRunner {
  const { preload: loadOnMount = true, runner = getPythonRunner() } = options;
  const load = useSyncExternalStore(runner.subscribe, runner.getLoadState);
  const [progress, setProgress] = useState(NOTHING);
  /** The run this component is waiting for. Anything older must not touch the state any more. */
  const current = useRef<{ cancel(): void } | null>(null);

  const drop = useCallback(() => {
    const run = current.current;
    current.current = null;
    run?.cancel();
  }, []);

  useEffect(() => drop, [drop, runner]);
  useEffect(() => {
    if (loadOnMount) void runner.preload();
  }, [loadOnMount, runner]);

  const run = useCallback<UsePythonRunner['run']>(
    async (request) => {
      drop();
      const output: OutputSegment[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const token = { cancel: () => program.cancel() };
      const program = runner.run({
        ...request,
        onOutput: (stream, text) => {
          append(output, stream, text);
          timer ??= setTimeout(() => {
            timer = undefined;
            if (current.current === token) setProgress((p) => ({ ...p, output: [...output] }));
          }, OUTPUT_REFRESH_MS);
        },
      });
      current.current = token;
      setProgress((p) => ({ ...p, running: 'program', output: [], result: null }));

      const result = await program.result;
      clearTimeout(timer);
      if (current.current === token) {
        current.current = null;
        setProgress((p) => ({ ...p, running: null, output, result }));
      }
      return result;
    },
    [drop, runner],
  );

  const runSamples = useCallback<UsePythonRunner['runSamples']>(
    async (code, cases, timeLimitMs) => {
      drop();
      const token = { cancel: () => batch.cancel() };
      const show = (samples: SampleResult[], running: Progress['running']) => {
        if (current.current === token) setProgress((p) => ({ ...p, running, samples }));
      };
      const batch = runner.runSamples(code, cases, timeLimitMs, (results) => show(results, 'samples'));
      current.current = token;
      show([], 'samples');

      const outcome = await batch.outcome;
      show(outcome.results, null);
      if (current.current === token) current.current = null;
      return outcome;
    },
    [drop, runner],
  );

  const cancel = useCallback(() => current.current?.cancel(), []);
  const reset = useCallback(() => {
    drop();
    setProgress(NOTHING);
  }, [drop]);
  const preload = useCallback(() => void runner.preload(), [runner]);

  return { load, ...progress, run, runSamples, cancel, reset, preload };
}

/** Adds to the list in place; the segments themselves are replaced, because React may be showing them. */
function append(output: OutputSegment[], stream: OutputStream, text: string): void {
  const last = output.at(-1);
  if (last && (last.stream === stream || output.length >= MAX_SEGMENTS)) {
    output[output.length - 1] = { stream: last.stream, text: last.text + text };
  } else {
    output.push({ stream, text });
  }
}
