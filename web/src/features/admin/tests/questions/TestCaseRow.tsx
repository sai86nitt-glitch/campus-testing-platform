import { memo } from 'react';
import { ArrowDown, ArrowUp, CopyPlus, Trash2 } from 'lucide-react';
import { LIMITS } from '../../../../../../shared/constants';
import { normalizeOutput } from '../../../../../../shared/scoring';
import type { RunResult } from '../../../../../../shared/types';
import { Badge, Button, Field, IconButton, Input, Select, Textarea } from '../../../../components/ui';
import { formatNumber } from '../../../../lib/format';
import type { CaseForm } from './model';
import { judge, runProblem, usableOutput, VERDICT } from './referenceRun';

const VISIBILITY = [
  { value: 'sample' as const, label: 'Sample' },
  { value: 'hidden' as const, label: 'Hidden' },
];

/** Enough to see what went wrong; the whole output may be 200,000 characters. */
const SHOWN_CHARS = 4_000;

export interface TestCaseActions {
  change: (key: string, change: Partial<CaseForm>) => void;
  move: (key: string, by: -1 | 1) => void;
  duplicate: (key: string) => void;
  remove: (key: string) => void;
}

export interface TestCaseRowProps {
  testCase: CaseForm;
  index: number;
  count: number;
  /** What the case is worth, e.g. "2.5 marks"; empty while marks or weights are not valid. */
  worth: string;
  inputError?: string;
  expectedError?: string;
  weightError?: string;
  /** Result of the reference solution for this input, if it is still current. */
  result: RunResult | null;
  running: boolean;
  timeLimitMs: number;
  actions: TestCaseActions;
}

/** Memoised: a keystroke in one of thirty test cases must not lay out the other twenty-nine. */
export const TestCaseRow = memo(function TestCaseRow({
  testCase,
  index,
  count,
  worth,
  inputError,
  expectedError,
  weightError,
  result,
  running,
  timeLimitMs,
  actions,
}: TestCaseRowProps) {
  const number = index + 1;
  const { key } = testCase;
  const blankOutput = normalizeOutput(testCase.expectedOutput) === '';

  return (
    <li aria-label={`Test case ${number}`} className="rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-canvas px-4 py-2">
        <h4 className="w-24 font-medium">Test case {number}</h4>
        <Field label="Shown to candidates" hideLabel className="w-28">
          <Select
            size="sm"
            options={VISIBILITY}
            value={testCase.isSample ? 'sample' : 'hidden'}
            onValueChange={(value) => actions.change(key, { isSample: value === 'sample' })}
          />
        </Field>
        <div className="flex items-center gap-2">
          <label htmlFor={`weight-${key}`} className="text-[13px] text-ink-secondary">
            Weight
          </label>
          <Input
            id={`weight-${key}`}
            size="sm"
            inputMode="decimal"
            className="max-w-16 text-right tabular-nums"
            aria-invalid={weightError ? true : undefined}
            aria-describedby={weightError ? `weight-${key}-error` : undefined}
            value={testCase.weight}
            onChange={(event) => actions.change(key, { weight: event.target.value })}
          />
          <span className="text-[13px] text-ink-muted tabular-nums">{worth && `= ${worth}`}</span>
        </div>
        <span className="ml-auto flex items-center">
          <IconButton
            size="sm"
            icon={ArrowUp}
            label={`Move test case ${number} up`}
            tooltip="Move up"
            disabled={index === 0}
            onClick={() => actions.move(key, -1)}
          />
          <IconButton
            size="sm"
            icon={ArrowDown}
            label={`Move test case ${number} down`}
            tooltip="Move down"
            disabled={index === count - 1}
            onClick={() => actions.move(key, 1)}
          />
          <IconButton
            size="sm"
            icon={CopyPlus}
            label={`Duplicate test case ${number}`}
            tooltip="Duplicate"
            disabled={count >= LIMITS.maxTestCases}
            onClick={() => actions.duplicate(key)}
          />
          <IconButton
            size="sm"
            icon={Trash2}
            label={`Remove test case ${number}`}
            tooltip="Remove"
            onClick={() => actions.remove(key)}
          />
        </span>
        {weightError && (
          <p id={`weight-${key}-error`} className="w-full text-[13px] text-danger-ink">
            Weight: {weightError}
          </p>
        )}
      </div>
      <div className="grid gap-4 px-4 py-3 md:grid-cols-2">
        <Field label="Input" error={inputError}>
          <Textarea
            mono
            autoGrow
            rows={2}
            maxRows={10}
            spellCheck={false}
            value={testCase.input}
            onChange={(event) => actions.change(key, { input: event.target.value })}
          />
        </Field>
        <Field label="Expected output" error={expectedError}>
          <Textarea
            mono
            autoGrow
            rows={2}
            maxRows={10}
            spellCheck={false}
            value={testCase.expectedOutput}
            onChange={(event) => actions.change(key, { expectedOutput: event.target.value })}
          />
        </Field>
      </div>
      {(result || running) && (
        <RunOutcome
          number={number}
          result={result}
          expectedOutput={testCase.expectedOutput}
          blankOutput={blankOutput}
          timeLimitMs={timeLimitMs}
          onUse={(output) => actions.change(key, { expectedOutput: output })}
        />
      )}
    </li>
  );
});

function RunOutcome({
  number,
  result,
  expectedOutput,
  blankOutput,
  timeLimitMs,
  onUse,
}: {
  number: number;
  result: RunResult | null;
  expectedOutput: string;
  blankOutput: boolean;
  timeLimitMs: number;
  onUse: (output: string) => void;
}) {
  if (!result) {
    return (
      <div className="border-t border-line px-4 py-2.5 text-[13px] text-ink-muted">
        Waiting for the reference solution
      </div>
    );
  }
  const verdict = judge(result, expectedOutput);
  const look = VERDICT[verdict];
  const problem = runProblem(result, timeLimitMs);
  const output = usableOutput(result);
  const errors = result.stderr.trim();
  return (
    <div className="space-y-2.5 border-t border-line px-4 py-3">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        <span className="font-medium">Reference solution</span>
        <Badge tone={look.tone}>{look.label}</Badge>
        <span className="text-[13px] text-ink-muted tabular-nums">{formatNumber(result.timeMs)} ms</span>
        {/* Overwriting a value that somebody typed is asked for once, for all cases, above the list. */}
        {verdict === 'missing' && blankOutput && output !== null && (
          <Button size="sm" className="ml-auto" onClick={() => onUse(output)}>
            Use this output<span className="sr-only"> for test case {number}</span>
          </Button>
        )}
      </div>
      {problem && <p className="text-danger-ink">{problem}</p>}
      {verdict !== 'passed' && (
        <OutputBlock
          title="Actual output"
          text={result.stdout}
          empty={result.status === 'ok' ? 'The program printed nothing.' : null}
        />
      )}
      {errors && result.status !== 'internal_error' && <OutputBlock title="Error output" text={errors} />}
    </div>
  );
}

function OutputBlock({ title, text, empty = null }: { title: string; text: string; empty?: string | null }) {
  const shown = text.replace(/\n+$/, '');
  if (!shown && !empty) return null;
  return (
    <div>
      <div className="mb-1 text-[13px] text-ink-secondary">{title}</div>
      {shown ? (
        <pre
          tabIndex={0}
          className="max-h-48 overflow-auto rounded-lg border border-line bg-subtle px-3 py-2 font-mono text-[13px] leading-5 [font-variant-ligatures:none]"
        >
          {shown.slice(0, SHOWN_CHARS)}
          {shown.length > SHOWN_CHARS &&
            `\n… ${formatNumber(shown.length - SHOWN_CHARS)} more characters are not shown`}
        </pre>
      ) : (
        <p className="text-[13px] text-ink-muted">{empty}</p>
      )}
    </div>
  );
}
