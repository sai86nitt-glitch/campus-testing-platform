import { useId, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { PYTHON } from '../../../../../shared/constants';
import { formatScore } from '../../../../../shared/format';
import type { CaseResult, CodingGradingDetail, CodingQuestion, TestCase } from '../../../../../shared/types';
import { Badge, Button } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { formatNumber } from '../../../lib/format';
import { CASE_STATUS } from '../../../python/runStatus';
import { OutputBlock } from './QuestionParts';

const formatMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);

/** Every test case with its outcome; input, expected and actual output open on demand. */
export function TestCaseResults({
  question,
  grading,
}: {
  question: CodingQuestion;
  grading: CodingGradingDetail;
}) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const ids = grading.cases.map((result) => result.testCaseId);
  const allOpen = ids.every((id) => open.has(id));
  const toggle = (id: number) => {
    const next = new Set(open);
    if (!next.delete(id)) next.add(id);
    setOpen(next);
  };
  const cases = new Map(question.testCases.map((testCase) => [testCase.id, testCase]));

  return (
    <section aria-label="Test cases">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">
          {grading.passedCount} of {grading.totalCount} test cases passed
          {grading.passedWeight !== grading.passedCount || grading.totalWeight !== grading.totalCount ? (
            <span className="font-normal text-ink-secondary">
              {' '}
              (weight {formatScore(grading.passedWeight)} of {formatScore(grading.totalWeight)})
            </span>
          ) : null}
        </h4>
        <Button size="sm" variant="ghost" onClick={() => setOpen(allOpen ? new Set() : new Set(ids))}>
          {allOpen ? 'Hide all details' : 'Show all details'}
        </Button>
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {grading.cases.map((result, index) => (
          <CaseRow
            key={result.testCaseId}
            number={index + 1}
            result={result}
            testCase={cases.get(result.testCaseId)}
            timeLimitMs={question.config.timeLimitMs}
            open={open.has(result.testCaseId)}
            onToggle={() => toggle(result.testCaseId)}
          />
        ))}
      </ul>
    </section>
  );
}

function CaseRow({
  number,
  result,
  testCase,
  timeLimitMs,
  open,
  onToggle,
}: {
  number: number;
  result: CaseResult;
  testCase: TestCase | undefined;
  timeLimitMs: number;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  const status = CASE_STATUS[result.status];
  const cutNote = (text: string) =>
    text.length >= PYTHON.storedOutputChars
      ? `Only the first ${formatNumber(PYTHON.storedOutputChars)} characters are kept.`
      : undefined;
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={onToggle}
        className="grid w-full grid-cols-[1rem_6rem_5rem_minmax(0,1fr)_auto_5rem] items-center gap-3 px-3 py-2.5 text-left hover:bg-canvas focus-visible:-outline-offset-2"
      >
        <ChevronRight
          aria-hidden
          className={cn('size-4 text-ink-muted transition-transform', open && 'rotate-90')}
        />
        <span className="font-medium">Case {number}</span>
        <span className="text-ink-secondary">{result.isSample ? 'Sample' : 'Hidden'}</span>
        <span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </span>
        <span className="text-[13px] text-ink-muted">Weight {formatScore(result.weight)}</span>
        <span className="text-right text-[13px] text-ink-secondary tabular-nums">
          {result.status === 'not_run' ? '–' : formatMs(result.timeMs)}
        </span>
      </button>
      {open && (
        <div id={id} className="space-y-3 px-3 pt-1 pb-4 pl-10">
          {result.status === 'timeout' && (
            <p className="text-ink-secondary">
              The program was stopped at the time limit of {formatMs(timeLimitMs)}.
            </p>
          )}
          {result.status === 'not_run' && (
            <p className="text-ink-secondary">
              Not run: the time for grading this answer was used up by the cases before it, or grading was
              interrupted. It counts as failed.
            </p>
          )}
          {testCase ? (
            <OutputBlock label="Input" text={testCase.input} empty="No input" />
          ) : (
            <p className="text-ink-secondary">
              This test case was removed from the question after the answer was graded.
            </p>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {testCase && (
              <OutputBlock label="Expected output" text={testCase.expectedOutput} empty="No output" />
            )}
            {result.status !== 'not_run' && (
              <OutputBlock
                label="Output of the program"
                text={result.stdout}
                empty="The program printed nothing"
                note={cutNote(result.stdout)}
              />
            )}
          </div>
          {result.stderr && (
            <OutputBlock label="Error message" text={result.stderr} note={cutNote(result.stderr)} />
          )}
        </div>
      )}
    </li>
  );
}
