import { useCallback, useMemo, useRef } from 'react';
import { ListPlus, Play, Plus, Square } from 'lucide-react';
import { LIMITS, PYTHON } from '../../../../../../shared/constants';
import { scoreCoding } from '../../../../../../shared/scoring';
import { CodeEditor } from '../../../../components/CodeEditor';
import { Alert, Button, Field, ProgressBar, useConfirm } from '../../../../components/ui';
import type { FieldErrors } from '../../../../lib/forms';
import { plural } from '../../../../lib/format';
import {
  codeError,
  duplicateCase,
  emptyCase,
  listOf,
  marksText,
  timeLimitError,
  type QuestionForm,
} from './model';
import { moveItem } from './order';
import { judge, usableOutput, useReferenceRun } from './referenceRun';
import { TestCaseRow, type TestCaseActions } from './TestCaseRow';

type Change = Partial<QuestionForm> | ((form: QuestionForm) => Partial<QuestionForm>);

export function CodingFields({
  form,
  errors,
  update,
}: {
  form: QuestionForm;
  errors: FieldErrors;
  update: (change: Change) => void;
}) {
  const confirm = useConfirm();
  const reference = useReferenceRun();
  const list = useRef<HTMLOListElement>(null);
  const { testCases, referenceSolution } = form;
  const timeLimitMs = Math.round(Number(form.timeLimitSeconds) * 1000);
  const running = reference.progress !== null;

  const updateCases = useCallback(
    (change: (cases: QuestionForm['testCases']) => QuestionForm['testCases']) =>
      update((current) => ({ testCases: change(current.testCases) })),
    [update],
  );
  const actions = useMemo<TestCaseActions>(
    () => ({
      change: (key, change) =>
        updateCases((cases) => cases.map((c) => (c.key === key ? { ...c, ...change } : c))),
      move: (key, by) =>
        updateCases((cases) => {
          const from = cases.findIndex((c) => c.key === key);
          return moveItem(cases, from, from + by);
        }),
      duplicate: (key) =>
        updateCases((cases) => cases.flatMap((c) => (c.key === key ? [c, duplicateCase(c)] : [c]))),
      remove: (key) => updateCases((cases) => cases.filter((c) => c.key !== key)),
    }),
    [updateCases],
  );

  const add = (isSample: boolean) => {
    updateCases((cases) => [...cases, emptyCase(isSample)]);
    requestAnimationFrame(() => {
      const last = list.current?.lastElementChild;
      last?.querySelector('textarea')?.focus();
      last?.scrollIntoView({ block: 'nearest' });
    });
  };

  // ── What each case is worth ──
  const marks = Number(form.marks);
  const weights = testCases.map((c) => Number(c.weight));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const canSplit = marks > 0 && weights.every((w) => w > 0) && Number.isFinite(marks + total);

  // ── Results of the reference solution ──
  const outcomes = testCases.flatMap((testCase, index) => {
    const result = reference.resultFor(testCase, referenceSolution, timeLimitMs);
    if (!result) return [];
    const verdict = judge(result, testCase.expectedOutput);
    return [{ key: testCase.key, number: index + 1, verdict, output: usableOutput(result) }];
  });
  const usable = outcomes.flatMap((o) => (o.output === null ? [] : [{ ...o, output: o.output }]));
  const missing = usable.filter((o) => o.verdict === 'missing');
  const different = usable.filter((o) => o.verdict === 'wrong_answer');
  const passed = outcomes.filter((o) => o.verdict === 'passed').length;
  const failed = outcomes.length - passed - missing.length - different.length;

  const blocker = !referenceSolution.trim()
    ? 'Write a reference solution first.'
    : (codeError(referenceSolution) ??
      (timeLimitError(form.timeLimitSeconds) && 'Correct the time limit first.') ??
      (testCases.length === 0 ? 'Add a test case first.' : null));

  const applyOutputs = (cases: { key: string; output: string }[]) => {
    const outputs = new Map(cases.map((c) => [c.key, c.output]));
    updateCases((all) =>
      all.map((c) => (outputs.has(c.key) ? { ...c, expectedOutput: outputs.get(c.key)! } : c)),
    );
  };
  const overwrite = async () => {
    const numbers = different.map((d) => d.number);
    const ok = await confirm({
      title: `Overwrite ${plural(different.length, 'expected output')}?`,
      message: `The expected output of test ${numbers.length === 1 ? 'case' : 'cases'} ${listOf(numbers)} will be replaced with what the reference solution printed. Do this only if you are sure the solution is right.`,
      confirmLabel: different.length === 1 ? 'Overwrite it' : 'Overwrite them',
      tone: 'danger',
    });
    if (ok) applyOutputs(different);
  };

  const longRun = testCases.length * timeLimitMs > PYTHON.maxGradingMsPerAnswer;

  return (
    <>
      {/* In the editor, Escape means "let Tab leave the editor". It must not also close the dialog. */}
      <div
        className="grid gap-5 lg:grid-cols-2"
        onKeyDown={(event) => event.key === 'Escape' && event.stopPropagation()}
      >
        <Field
          label="Starter code"
          optional
          hint="What candidates find in the editor when they open the question."
          error={errors.starterCode}
        >
          <CodeEditor
            ariaLabel="Starter code"
            value={form.starterCode}
            onChange={(starterCode) => update({ starterCode })}
            minHeight="11rem"
            maxHeight="24rem"
          />
        </Field>
        <Field
          label="Reference solution"
          optional
          hint="Never shown to candidates. Use it to check the test cases below."
          error={errors.referenceSolution}
        >
          <CodeEditor
            ariaLabel="Reference solution"
            value={referenceSolution}
            onChange={(code) => update({ referenceSolution: code })}
            minHeight="11rem"
            maxHeight="24rem"
          />
        </Field>
      </div>

      <section aria-label="Test cases">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="max-w-[70ch] min-w-0 flex-1">
            <h3 className="text-base font-semibold">Test cases ({testCases.length})</h3>
            <p className="mt-1 text-ink-secondary">
              Candidates can see the samples and run their code against them; hidden cases are only used for
              scoring. Each passed case earns its share of the marks: its weight divided by the sum of all
              weights. Spaces at the end of a line and blank lines at the end of the output are ignored.
            </p>
          </div>
          <div className="shrink-0 text-right">
            {running ? (
              <Button icon={Square} onClick={reference.stop}>
                Stop
              </Button>
            ) : (
              <Button
                icon={Play}
                disabled={blocker !== null}
                aria-describedby="run-reference-note"
                onClick={() => void reference.run(referenceSolution, timeLimitMs, testCases)}
              >
                Run reference solution
              </Button>
            )}
            <p id="run-reference-note" className="mt-1.5 text-[13px] text-ink-muted">
              {running
                ? 'Running in the same Python that grades candidates'
                : (blocker ?? 'Runs it on every test case')}
            </p>
          </div>
        </div>

        {reference.progress && (
          <div role="status" className="mb-3">
            <p className="mb-1.5 text-[13px] text-ink-secondary">
              {reference.progress.done} of {plural(reference.progress.total, 'test case')} run
            </p>
            <ProgressBar
              label="Test cases run"
              value={reference.progress.done}
              max={reference.progress.total}
            />
          </div>
        )}
        {reference.error && (
          <Alert tone="danger" title="The reference solution could not be run" className="mb-3">
            {reference.error}
          </Alert>
        )}
        {!running && outcomes.length > 0 && (
          <Alert
            tone={failed > 0 || different.length > 0 ? 'danger' : missing.length > 0 ? 'warning' : 'success'}
            role="status"
            className="mb-3"
            title={
              passed === testCases.length
                ? `The reference solution passes ${testCases.length === 1 ? 'the test case' : `all ${testCases.length} test cases`}`
                : `The reference solution passes ${passed} of ${plural(outcomes.length, 'test case')}`
            }
          >
            {passed < outcomes.length && (
              <>
                <ul className="space-y-0.5">
                  {different.length > 0 && (
                    <li>
                      Different from the expected output: {caseNumbers(different)}. Either the solution or the
                      expected output is wrong.
                    </li>
                  )}
                  {failed > 0 && (
                    <li>
                      Did not finish properly: {caseNumbers(outcomes.filter((o) => o.output === null))}. See
                      the errors below.
                    </li>
                  )}
                  {missing.length > 0 && <li>No expected output yet: {caseNumbers(missing)}.</li>}
                </ul>
                {(missing.length > 0 || different.length > 0) && (
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {missing.length > 0 && (
                      <Button size="sm" icon={ListPlus} onClick={() => applyOutputs(missing)}>
                        Fill in {plural(missing.length, 'missing output')}
                      </Button>
                    )}
                    {different.length > 0 && (
                      <Button size="sm" onClick={() => void overwrite()}>
                        Overwrite {plural(different.length, 'different output')}…
                      </Button>
                    )}
                  </div>
                )}
              </>
            )}
          </Alert>
        )}
        {errors.testCases && (
          <Alert tone="danger" className="mb-3">
            {errors.testCases}
          </Alert>
        )}

        {testCases.length === 0 ? (
          <Alert tone="warning">
            This question has no test cases. The test cannot be published until it has at least one.
          </Alert>
        ) : (
          <>
            {!testCases.some((c) => c.isSample) && (
              <Alert className="mb-3">
                None of the test cases is a sample, so candidates cannot check their code against an example
                before they submit.
              </Alert>
            )}
            {longRun && (
              <Alert className="mb-3">
                Grading one answer stops after {PYTHON.maxGradingMsPerAnswer / 1000} s in total. With{' '}
                {plural(testCases.length, 'test case')} of up to {form.timeLimitSeconds} s each, a very slow
                program may not reach the last cases; those count as failed.
              </Alert>
            )}
            <ol ref={list} className="space-y-3">
              {testCases.map((testCase, index) => (
                <TestCaseRow
                  key={testCase.key}
                  testCase={testCase}
                  index={index}
                  count={testCases.length}
                  worth={canSplit ? marksText(scoreCoding(marks, weights[index]!, total)) : ''}
                  inputError={errors[`testCases.${index}.input`]}
                  expectedError={errors[`testCases.${index}.expectedOutput`]}
                  weightError={errors[`testCases.${index}.weight`]}
                  result={reference.resultFor(testCase, referenceSolution, timeLimitMs)}
                  running={running}
                  timeLimitMs={timeLimitMs}
                  actions={actions}
                />
              ))}
            </ol>
          </>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {testCases.length < LIMITS.maxTestCases ? (
            <>
              <Button size="sm" icon={Plus} onClick={() => add(true)}>
                Add sample case
              </Button>
              <Button size="sm" icon={Plus} onClick={() => add(false)}>
                Add hidden case
              </Button>
            </>
          ) : (
            <p className="text-[13px] text-ink-muted">
              A question can have at most {LIMITS.maxTestCases} test cases.
            </p>
          )}
        </div>
      </section>
    </>
  );
}

const caseNumbers = (cases: { number: number }[]) =>
  `${cases.length === 1 ? 'test case' : 'test cases'} ${listOf(cases.map((c) => c.number))}`;
