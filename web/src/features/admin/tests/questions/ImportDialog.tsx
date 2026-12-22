import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChevronRight, Download, Play, Square } from 'lucide-react';
import { LIMITS, type ImportMode } from '../../../../../../shared/constants';
import type { ImportIssue, Question, QuestionImportPreview } from '../../../../../../shared/types';
import {
  Alert,
  Badge,
  Button,
  Dialog,
  FileDropzone,
  ProgressBar,
  RadioGroup,
  StatGrid,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  useConfirm,
} from '../../../../components/ui';
import { api, downloadUrls, isApiError, uploadFile } from '../../../../lib/api';
import { cn } from '../../../../lib/cn';
import { errorMessage } from '../../../../lib/forms';
import { formatNumber, formatScore, plural } from '../../../../lib/format';
import { useRefreshTest } from './data';
import {
  buildRow,
  canImport,
  hasReferenceSolution,
  importFieldErrors,
  overLimit,
  placeOf,
  runTasks,
  skippedRows,
  type ImportRow,
  type ImportRuns,
  type RunTask,
  type SkippedRow,
} from './importModel';
import { listOf, marksText, questionFacts, totalsByType, TYPE_LABELS } from './model';
import { QuestionPreview } from './QuestionPreview';
import { runInputs } from './referenceRun';
import { useUnsavedGuard } from './useUnsavedGuard';

/** Rows drawn at first; a file full of mistakes can have thousands of messages. */
const SHOWN_ISSUES = 100;

interface Done {
  created: number;
  questions: ImportRow[];
  skipped: SkippedRow[];
  replaced: number;
}

export interface ImportDialogProps {
  testId: number;
  /** Questions now in the test. */
  existing: number;
  published: boolean;
  onImported: (questions: Question[]) => void;
  onClose: () => void;
}

export function ImportDialog({ testId, existing, published, onImported, onClose }: ImportDialogProps) {
  const confirm = useConfirm();
  const refresh = useRefreshTest();
  const [mode, setMode] = useState<ImportMode>('append');
  const [done, setDone] = useState<Done | null>(null);
  const [issuesOfImport, setIssuesOfImport] = useState<string[]>([]);
  const reference = useImportRuns();
  const top = useRef<HTMLDivElement>(null);

  const upload = useMutation({
    mutationFn: (file: File) =>
      uploadFile('POST /api/admin/tests/:id/questions/import/preview', { id: testId }, file),
    onSuccess: () => reference.reset(),
  });
  const preview = upload.data;

  const rows = useMemo(
    () => preview?.questions.map((q, i) => buildRow(q, i, reference.runs)) ?? [],
    [preview, reference.runs],
  );
  const ready = rows.filter(canImport);

  const save = useMutation({
    mutationFn: (sent: ImportRow[]) =>
      api('POST /api/admin/tests/:id/questions/bulk', {
        params: { id: testId },
        body: { mode, questions: sent.map((row) => row.question) },
      }),
    onMutate: () => setIssuesOfImport([]),
    onSuccess: (response, sent) => {
      setDone({
        created: response.created,
        questions: sent,
        skipped: skippedRows(preview?.issues ?? [], rows),
        replaced: mode === 'replace' ? existing : 0,
      });
      onImported(response.questions);
    },
    onError: (error, sent) => {
      setIssuesOfImport(importFieldErrors(error, sent));
      // Attempts may have started, or the answer to a finished import was lost on the way.
      refresh();
      top.current?.scrollIntoView({ block: 'start' });
    },
  });

  const startImport = async () => {
    if (save.isPending) return;
    if (
      mode === 'replace' &&
      existing > 0 &&
      !(await confirm({
        title: `Replace ${existing === 1 ? 'the question' : `all ${formatNumber(existing)} questions`} of this test?`,
        message: `${existing === 1 ? 'The question' : `The ${formatNumber(existing)} questions`} now in the test, with ${existing === 1 ? 'its' : 'their'} answer keys and test cases, will be deleted and replaced by the ${plural(ready.length, 'question')} of this file. This cannot be undone.`,
        confirmLabel: 'Replace questions',
        tone: 'danger',
      }))
    ) {
      return;
    }
    save.mutate(ready);
  };

  const unsaved = !done && rows.length > 0;
  const close = async () => {
    if (save.isPending) return;
    if (
      unsaved &&
      !(await confirm({
        title: 'Close without importing?',
        message: 'Nothing from this file has been added to the test yet.',
        confirmLabel: 'Close',
        cancelLabel: 'Back to the import',
      }))
    ) {
      return;
    }
    onClose();
  };
  const guard = useUnsavedGuard(unsaved, 'The questions of this file have not been imported yet.');

  const startOver = () => {
    reference.stop();
    save.reset();
    setIssuesOfImport([]);
    upload.reset();
  };

  const tooMany = overLimit(existing, ready.length, mode);

  return (
    <Dialog
      open
      size={preview && !done ? 'xl' : 'lg'}
      onClose={() => void close()}
      title={done ? 'Import finished' : 'Import questions from Excel'}
      description={
        preview && !done ? (
          <span className="break-all">{preview.fileName}. Nothing is saved until you choose Import.</span>
        ) : undefined
      }
      footer={
        done ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            {preview && (
              <Button className="mr-auto" onClick={startOver} disabled={save.isPending}>
                Choose another file
              </Button>
            )}
            <Button onClick={() => void close()} disabled={save.isPending}>
              Cancel
            </Button>
            {preview && (
              <Button
                variant="primary"
                onClick={() => void startImport()}
                loading={save.isPending}
                disabled={ready.length === 0 || reference.current !== null || tooMany > 0}
              >
                {ready.length === 0 ? 'Import' : `Import ${plural(ready.length, 'question')}`}
              </Button>
            )}
          </>
        )
      }
    >
      <div ref={top} className="space-y-6">
        {done ? (
          <ImportSummary done={done} />
        ) : preview ? (
          <>
            {save.isError && (
              <Alert tone="danger" title="The questions were not imported">
                <ImportFailure error={save.error} issues={issuesOfImport} />
              </Alert>
            )}
            <PreviewStep
              preview={preview}
              rows={rows}
              reference={reference}
              mode={mode}
              onModeChange={setMode}
              existing={existing}
              published={published}
              tooMany={tooMany}
            />
          </>
        ) : (
          <UploadStep
            onFile={(file) => upload.mutate(file)}
            busy={upload.isPending}
            error={upload.error ? uploadProblem(upload.error) : null}
          />
        )}
      </div>
      {guard}
    </Dialog>
  );
}

function uploadProblem(error: unknown): string {
  if (isApiError(error, 'network_error')) {
    return `${error.message} If the file is open in Excel, save and close it, then choose it again.`;
  }
  return errorMessage(error);
}

function ImportFailure({ error, issues }: { error: unknown; issues: string[] }) {
  if (issues.length > 0) {
    return (
      <>
        The server refused these questions, so none were added. Correct the file and upload it again.
        <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
          {issues.slice(0, 20).map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      </>
    );
  }
  if (isApiError(error, 'payload_too_large')) {
    return 'The questions are too large to import at once. Split the file into two or more files and import them one after the other.';
  }
  if (isApiError(error, 'network_error')) {
    return `${error.message} Look at the question list before you try again, in case the import went through.`;
  }
  return errorMessage(error);
}

// ───────────────────────────── Step 1: the file ─────────────────────────────

function UploadStep({
  onFile,
  busy,
  error,
}: {
  onFile: (file: File) => void;
  busy: boolean;
  error: string | null;
}) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-[60ch] min-w-0 flex-1">
          <h3 className="font-medium">1. Fill in the template</h3>
          <p className="mt-0.5 text-ink-secondary">
            It has a sheet for each question type and one with instructions and examples. A file made with
            “Export questions” works as well.
          </p>
        </div>
        <Button icon={Download} href={downloadUrls.questionTemplate()} download>
          Download template
        </Button>
      </div>
      <div>
        <h3 className="mb-2 font-medium">2. Upload it</h3>
        <FileDropzone
          label="Choose a file or drop it here"
          hint={`.xlsx with any question types, or .csv with multiple choice questions only. Up to ${LIMITS.uploadMaxBytes / (1024 * 1024)} MB.`}
          accept={['.xlsx', '.csv']}
          onFile={onFile}
          busy={busy}
          busyLabel="Checking the file…"
          error={error}
        />
        <p className="mt-2 text-[13px] text-ink-muted">
          You see what was found, and every problem, before anything is added to the test.
        </p>
      </div>
    </>
  );
}

// ───────────────────────────── Step 2: the preview ─────────────────────────────

function PreviewStep({
  preview,
  rows,
  reference,
  mode,
  onModeChange,
  existing,
  published,
  tooMany,
}: {
  preview: QuestionImportPreview;
  rows: ImportRow[];
  reference: ImportRunState;
  mode: ImportMode;
  onModeChange: (mode: ImportMode) => void;
  existing: number;
  published: boolean;
  tooMany: number;
}) {
  const { issues, errorCount, warningCount } = preview;
  const totals = totalsByType(rows.map((r) => r.question));

  if (rows.length === 0) {
    return (
      <>
        <Alert tone="danger" title="No questions can be imported from this file">
          {errorCount > 0
            ? 'Correct the problems below in the file, save it, and choose it again.'
            : 'Fill in at least one question below the headings and upload the file again. Rows that start with [EXAMPLE] are ignored.'}
        </Alert>
        <IssueTable issues={issues} />
      </>
    );
  }

  return (
    <>
      <StatGrid>
        <StatTile label="Questions found" value={totals.all.count} detail={marksText(totals.all.marks)} />
        {(['mcq', 'subjective', 'coding'] as const).map((type) => (
          <StatTile
            key={type}
            label={TYPE_LABELS[type]}
            value={totals[type].count}
            detail={marksText(totals[type].marks)}
          />
        ))}
      </StatGrid>

      {errorCount > 0 && (
        <Alert
          tone="danger"
          title={`${plural(errorCount, 'problem')} in the file: the rows concerned will be skipped`}
        >
          The {plural(rows.length, 'question')} listed under “Questions to import”{' '}
          {rows.length === 1 ? 'is' : 'are'} not affected. To include the skipped rows, correct them in the
          file and upload it again before you import.
        </Alert>
      )}
      {errorCount === 0 && warningCount > 0 && (
        <Alert tone="warning" title={`${plural(warningCount, 'thing')} to check`}>
          The questions can be imported as they are, but the notes below may point to mistakes.
        </Alert>
      )}
      <IssueTable issues={issues} />
      <ReferenceStep preview={preview} rows={rows} reference={reference} />
      <QuestionTable rows={rows} />

      <RadioGroup<ImportMode>
        label="What should happen to the questions already in this test?"
        variant="cards"
        orientation="horizontal"
        value={mode}
        onValueChange={onModeChange}
        options={[
          {
            value: 'append',
            label: 'Add to the existing questions',
            hint:
              existing === 0
                ? 'The test has no questions yet.'
                : `The ${plural(existing, 'question')} in the test ${existing === 1 ? 'stays' : 'stay'}; the new ones are added at the end.`,
          },
          {
            value: 'replace',
            label: 'Replace all questions',
            disabled: existing === 0,
            hint:
              existing === 0
                ? 'There is nothing to replace.'
                : `The ${plural(existing, 'question')} now in the test will be deleted.${published ? ' The test is published.' : ''}`,
          },
        ]}
      />
      {tooMany > 0 && (
        <Alert tone="danger" title="Too many questions">
          A test can have at most {LIMITS.maxQuestionsPerTest} questions. This import would go{' '}
          {formatNumber(tooMany)} over that. Remove some from the file or from the test.
        </Alert>
      )}
    </>
  );
}

function IssueTable({ issues }: { issues: ImportIssue[] }) {
  const [all, setAll] = useState(false);
  if (issues.length === 0) return null;
  const shown = all ? issues : issues.slice(0, SHOWN_ISSUES);
  return (
    <section>
      <h3 className="mb-2 font-medium">Problems and notes</h3>
      <Table label="Problems and notes" maxHeight="17rem">
        <TableHead>
          <TableRow>
            <Th className="w-24">Kind</Th>
            <Th className="w-44">Sheet</Th>
            <Th numeric className="w-16">
              Row
            </Th>
            <Th className="w-44">Column</Th>
            <Th>What is wrong</Th>
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map((issue, i) => (
            <TableRow key={i} className="align-top">
              <Td>
                <Badge tone={issue.level === 'error' ? 'danger' : 'warning'}>
                  {issue.level === 'error' ? 'Error' : 'Warning'}
                </Badge>
              </Td>
              <Td className="break-words">{issue.sheet || 'Whole file'}</Td>
              <Td numeric>{issue.row ?? '–'}</Td>
              <Td>{issue.column ?? '–'}</Td>
              <Td className="wrap-anywhere">{issue.message}</Td>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {shown.length < issues.length && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll(true)}>
          Show all {formatNumber(issues.length)}
        </Button>
      )}
    </section>
  );
}

function QuestionTable({ rows }: { rows: ImportRow[] }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (index: number) =>
    setOpen((old) => {
      const next = new Set(old);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  return (
    <section>
      <h3 className="mb-2 font-medium">Questions to import</h3>
      <Table label="Questions to import" maxHeight="26rem">
        <TableHead>
          <TableRow>
            <Th>Question</Th>
            <Th className="w-32">Type</Th>
            <Th className="w-36">Section</Th>
            <Th numeric className="w-28">
              Marks
            </Th>
            <Th className="w-36">From</Th>
            <Th className="w-48">Status</Th>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const { question } = row;
            const isOpen = open.has(row.index);
            return (
              <Fragment key={row.index}>
                <TableRow>
                  <Td className="max-w-0">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggle(row.index)}
                      className="group flex w-full min-w-0 items-center gap-2 rounded-md text-left"
                    >
                      <ChevronRight
                        aria-hidden
                        className={cn(
                          'size-4 shrink-0 text-ink-muted transition-transform',
                          isOpen && 'rotate-90',
                        )}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium group-hover:text-accent-strong">
                          {row.label}
                        </span>
                        <span className="block truncate text-[13px] text-ink-muted">
                          {questionFacts(question)}
                        </span>
                      </span>
                    </button>
                  </Td>
                  <Td>{TYPE_LABELS[question.type]}</Td>
                  <Td className="max-w-36 truncate" title={question.section}>
                    {question.section || '–'}
                  </Td>
                  <Td numeric>
                    {formatScore(question.marks)}
                    {question.type === 'mcq' && (question.negativeMarks ?? 0) > 0 && (
                      <span className="block text-[13px] whitespace-nowrap text-ink-muted">
                        −{formatScore(question.negativeMarks)} if wrong
                      </span>
                    )}
                  </Td>
                  <Td className="text-[13px] text-ink-secondary">
                    {placeOf(row.source.sheet, row.source.row)}
                  </Td>
                  <Td>
                    <RowStatus row={row} />
                  </Td>
                </TableRow>
                {isOpen && (
                  <tr>
                    <Td colSpan={6} className="bg-canvas">
                      <div className="py-3 pr-2 pl-6">
                        <QuestionPreview question={question} />
                      </div>
                    </Td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function RowStatus({ row }: { row: ImportRow }) {
  if (!canImport(row)) return <Badge tone="danger">Skipped: outputs missing</Badge>;
  if (row.problems.length > 0) return <Badge tone="warning">Ready, but check outputs</Badge>;
  return <Badge tone="success">Ready</Badge>;
}

// ───────────────────────────── Expected outputs ─────────────────────────────

/** Runs reference solutions one question after another and keeps the results by question and case. */
function useImportRuns() {
  const [runs, setRuns] = useState<ImportRuns>({});
  const [current, setCurrent] = useState<{ task: number; tasks: RunTask[]; done: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const start = async (tasks: RunTask[]) => {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    setError(null);
    try {
      for (const [index, task] of tasks.entries()) {
        const { questionIndex, cases } = task;
        setCurrent({ task: index, tasks, done: 0 });
        await runInputs({
          code: task.code,
          timeLimitMs: task.timeLimitMs,
          inputs: cases.map((c) => c.input),
          signal: mine.signal,
          onResult: (i, result) => {
            setRuns((all) => ({
              ...all,
              [questionIndex]: { ...all[questionIndex], [cases[i]!.index]: result },
            }));
            setCurrent({ task: index, tasks, done: i + 1 });
          },
        });
      }
    } catch (cause) {
      if (!mine.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (controller.current === mine) {
        controller.current = null;
        setCurrent(null);
      }
    }
  };
  const stop = () => controller.current?.abort();
  const reset = () => {
    stop();
    setRuns({});
    setError(null);
  };
  return { runs, current, error, start, stop, reset };
}
type ImportRunState = ReturnType<typeof useImportRuns>;

function ReferenceStep({
  preview,
  rows,
  reference,
}: {
  preview: QuestionImportPreview;
  rows: ImportRow[];
  reference: ImportRunState;
}) {
  const { runs, current, error } = reference;
  const withSolution = rows.filter((r) => hasReferenceSolution(r.question));
  if (withSolution.length === 0) return null;

  const missingCases = rows.reduce((sum, r) => sum + r.stillMissing.length, 0);
  const incomplete = rows.filter((r) => !canImport(r)).length;
  const neededOutputs = preview.questions.some((q) => (q.missingExpectedOutputs?.length ?? 0) > 0);
  const totalCases = current?.tasks.reduce((sum, t) => sum + t.cases.length, 0) ?? 0;
  const doneCases = current
    ? current.tasks.slice(0, current.task).reduce((sum, t) => sum + t.cases.length, 0) + current.done
    : 0;
  const checked = withSolution.filter(
    (r) => runs[r.index] || current?.tasks.some((t) => t.questionIndex === r.index),
  );

  return (
    <section className="rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="max-w-[70ch] min-w-0 flex-1">
          <h3 className="font-medium">Expected outputs of coding questions</h3>
          <p className="mt-0.5 text-ink-secondary">
            {missingCases > 0
              ? `${plural(missingCases, 'test case')} in ${plural(incomplete, 'question')} ${missingCases === 1 ? 'has' : 'have'} no expected output. Run the reference solution of ${incomplete === 1 ? 'that question' : 'each question'} to fill ${missingCases === 1 ? 'it' : 'them'} in; otherwise ${incomplete === 1 ? 'the question is' : 'the questions are'} skipped.`
              : neededOutputs
                ? 'All missing expected outputs have been filled in from the reference solutions.'
                : 'Every test case has an expected output. You can run the reference solutions to check them.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {current ? (
            <Button icon={Square} onClick={reference.stop}>
              Stop
            </Button>
          ) : (
            <>
              {missingCases > 0 && (
                <Button icon={Play} onClick={() => void reference.start(runTasks(preview, 'missing'))}>
                  Generate missing outputs
                </Button>
              )}
              <Button
                variant={missingCases > 0 ? 'ghost' : 'secondary'}
                icon={missingCases > 0 ? undefined : Play}
                onClick={() => void reference.start(runTasks(preview, 'all'))}
              >
                Check every test case
              </Button>
            </>
          )}
        </div>
      </div>

      {current && (
        <div role="status" className="mt-3">
          <p className="mb-1.5 text-[13px] text-ink-secondary">
            {formatNumber(doneCases)} of {plural(totalCases, 'test case')} run
          </p>
          <ProgressBar label="Test cases run" value={doneCases} max={totalCases} />
        </div>
      )}
      {error && (
        <Alert tone="danger" title="The run stopped" className="mt-3">
          {error} The results so far are kept; start again to run the rest.
        </Alert>
      )}
      {checked.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {checked.map((row) => (
            <ReferenceRow key={row.index} row={row} reference={reference} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ReferenceRow({ row, reference }: { row: ImportRow; reference: ImportRunState }) {
  const { current } = reference;
  const position = current?.tasks.findIndex((t) => t.questionIndex === row.index) ?? -1;
  const state =
    !current || position < 0 || position < current.task
      ? 'finished'
      : position === current.task
        ? 'running'
        : 'waiting';
  const facts = [
    ...(row.generated > 0 ? [`${plural(row.generated, 'output')} filled in`] : []),
    ...(row.confirmed > 0 ? [`${plural(row.confirmed, 'output')} confirmed`] : []),
    ...(row.problems.length > 0 ? [plural(row.problems.length, 'problem')] : []),
  ];
  return (
    <li className="py-2.5 last:pb-0">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 truncate font-medium">
          {row.source.ref && <span className="mr-2 text-ink-secondary">{row.source.ref}</span>}
          {row.label}
        </span>
        <span className="shrink-0 text-[13px] text-ink-secondary tabular-nums">
          {state === 'waiting'
            ? 'Waiting'
            : state === 'running'
              ? `Running test case ${Math.min(current!.done + 1, current!.tasks[position]!.cases.length)} of ${current!.tasks[position]!.cases.length}`
              : facts.join(', ') || 'Not run'}
        </span>
        {state === 'finished' && (
          <Badge tone={!canImport(row) ? 'danger' : row.problems.length > 0 ? 'warning' : 'success'}>
            {!canImport(row) ? 'Incomplete' : row.problems.length > 0 ? 'Check' : 'Complete'}
          </Badge>
        )}
      </div>
      {row.problems.length > 0 && (
        <ul className="mt-1.5 space-y-1 text-[13px]">
          {row.problems.map((problem) => (
            <li key={problem.caseNumber} className="flex gap-2">
              <span className="w-24 shrink-0 text-ink-muted">Test case {problem.caseNumber}</span>
              <span className="min-w-0 wrap-anywhere">{problem.message}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// ───────────────────────────── Step 3: the outcome ─────────────────────────────

function ImportSummary({ done }: { done: Done }) {
  const totals = totalsByType(done.questions.map((r) => r.question));
  const byType = (['mcq', 'subjective', 'coding'] as const)
    .filter((type) => totals[type].count > 0)
    .map((type) => `${formatNumber(totals[type].count)} ${TYPE_LABELS[type].toLowerCase()}`);
  return (
    <>
      <Alert
        tone="success"
        role="status"
        title={`${plural(done.created, 'question')} imported, ${marksText(totals.all.marks)} in total`}
      >
        {listOf(byType)}.{done.replaced > 0 && ` ${plural(done.replaced, 'earlier question')} replaced.`}
      </Alert>
      {done.skipped.length > 0 && (
        <section>
          <h3 className="mb-2 font-medium">Skipped ({formatNumber(done.skipped.length)})</h3>
          <Table label="Skipped rows" maxHeight="20rem">
            <TableHead>
              <TableRow>
                <Th className="w-56">Where</Th>
                <Th>Why</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {done.skipped.map((row) => (
                <TableRow key={row.where} className="align-top">
                  <Td>{row.where}</Td>
                  <Td className="wrap-anywhere">
                    {row.reasons.map((reason, i) => (
                      <p key={i}>{reason}</p>
                    ))}
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-2 text-[13px] text-ink-muted">
            To add these later, put only the corrected rows in a new file; importing the whole file again
            would add the other questions twice.
          </p>
        </section>
      )}
    </>
  );
}
