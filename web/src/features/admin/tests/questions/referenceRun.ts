/** Running a reference solution against test cases, for the question editor and the import. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LIMITS } from '../../../../../../shared/constants';
import { normalizeOutput, outputsMatch } from '../../../../../../shared/scoring';
import type { CaseStatus, RunResult } from '../../../../../../shared/types';
import type { Tone } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { errorMessage } from '../../../../lib/forms';
import { formatNumber } from '../../../../lib/format';
import { CASE_STATUS } from '../../../../python/runStatus';

/** `missing`: the program ran, but there is no expected output to compare with. */
export type Verdict = CaseStatus | 'missing';

/** The same rules as the grader, plus `missing`. */
export function judge(result: RunResult, expectedOutput: string): Verdict {
  if (result.status !== 'ok') return result.status;
  // The API cuts output that would not fit into a test case; a cut text must never be compared or saved.
  if (result.outputTruncated) return 'output_limit';
  if (outputsMatch(result.stdout, expectedOutput)) return 'passed';
  return normalizeOutput(expectedOutput) === '' ? 'missing' : 'wrong_answer';
}

export const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  ...CASE_STATUS,
  missing: { label: 'No expected output yet', tone: 'warning' },
};

/** What the program printed, in the form stored as an expected output. Null when it cannot be used. */
export function usableOutput(result: RunResult): string | null {
  return result.status === 'ok' && !result.outputTruncated ? normalizeOutput(result.stdout) : null;
}

/** Why a run gave no usable output, in one sentence; null when it did. */
export function runProblem(result: RunResult, timeLimitMs: number): string | null {
  switch (result.status) {
    case 'ok':
      return result.outputTruncated
        ? `The output is longer than the ${formatNumber(LIMITS.testCaseOutputMaxChars)} characters a test case can hold.`
        : null;
    case 'runtime_error': {
      const reason = result.stderr.trim().split('\n').at(-1)?.trim();
      return reason ? `The program ended with an error: ${reason}` : 'The program ended with an error.';
    }
    case 'timeout':
      return `The program did not finish within ${timeLimitMs / 1000} s.`;
    case 'memory_limit':
      return 'The program used too much memory.';
    case 'output_limit':
      return 'The program printed too much.';
    case 'internal_error':
      return result.stderr.trim() || 'The program could not be run. Try again.';
  }
}

/**
 * One request per input: results appear as they arrive, stopping takes effect at once, and thirty slow cases
 * do not add up to a request that a proxy cuts off or that exceeds the size limit.
 */
export async function runInputs(options: {
  code: string;
  timeLimitMs: number;
  inputs: readonly string[];
  signal: AbortSignal;
  onResult: (index: number, result: RunResult) => void;
}): Promise<void> {
  const { code, timeLimitMs, inputs, signal, onResult } = options;
  for (const [index, input] of inputs.entries()) {
    const { results } = await api('POST /api/admin/python/run', {
      body: { code, timeLimitMs, inputs: [input] },
      signal,
    });
    signal.throwIfAborted();
    onResult(index, results[0]!);
  }
}

interface StoredRun {
  code: string;
  timeLimitMs: number;
  input: string;
  result: RunResult;
}

interface RunCase {
  key: string;
  input: string;
}

/** Results per test case key. A result disappears when the code, time limit or input it belongs to changes. */
export function useReferenceRun() {
  const [runs, setRuns] = useState<Record<string, StoredRun>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const stop = useCallback(() => controller.current?.abort(), []);

  const run = useCallback(async (code: string, timeLimitMs: number, cases: readonly RunCase[]) => {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    setError(null);
    setRuns({});
    setProgress({ done: 0, total: cases.length });
    try {
      await runInputs({
        code,
        timeLimitMs,
        inputs: cases.map((c) => c.input),
        signal: mine.signal,
        onResult: (index, result) => {
          const { key, input } = cases[index]!;
          setRuns((all) => ({ ...all, [key]: { code, timeLimitMs, input, result } }));
          setProgress({ done: index + 1, total: cases.length });
        },
      });
    } catch (cause) {
      if (!mine.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (controller.current === mine) {
        controller.current = null;
        setProgress(null);
      }
    }
  }, []);

  const resultFor = (testCase: RunCase, code: string, timeLimitMs: number): RunResult | null => {
    const stored = runs[testCase.key];
    return stored &&
      stored.code === code &&
      stored.timeLimitMs === timeLimitMs &&
      stored.input === testCase.input
      ? stored.result
      : null;
  };

  return { run, stop, progress, error, resultFor };
}
