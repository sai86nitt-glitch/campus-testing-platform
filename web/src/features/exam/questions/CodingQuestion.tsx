import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { keymap } from '@codemirror/view';
import { ChevronDown, ChevronRight, Play, RotateCcw, Square } from 'lucide-react';
import { PYTHON } from '../../../../../shared/constants';
import type { ExamCodingQuestion } from '../../../../../shared/types';
import { CodeEditor } from '../../../components/CodeEditor';
import { Markdown } from '../../../components/Markdown';
import { Alert, Badge, Button, ProgressBar, Spinner, Tooltip } from '../../../components/ui';
import { cn } from '../../../lib/cn';
import { plural } from '../../../lib/format';
import { ProgramOutput } from '../../../python/ProgramOutput';
import type { BrowserPythonRunner, SampleResult } from '../../../python/runner';
import { CASE_STATUS, RUN_STATUS } from '../../../python/runStatus';
import { usePythonRunner, type UsePythonRunner } from '../../../python/usePythonRunner';
import type { AnswerState, ExamSession } from '../engine';
import { proctorClipboard } from '../engine/proctor/cm-clipboard';
import { codeOf, hasOwnCode, runTimeLabel, sampleSummary } from '../logic';
import type { CodingMemory } from './codingMemory';
import { QuestionHeader } from './QuestionHeader';
import { SplitPane } from './SplitPane';

type ConsoleTab = 'input' | 'output' | 'samples';

export interface CodingQuestionProps {
  question: ExamCodingQuestion;
  number: number;
  total: number;
  answer: AnswerState | undefined;
  editable: boolean;
  session: ExamSession;
  memory: CodingMemory;
  /** Opens the "Reset to starter code?" confirmation, which the exam screen owns. */
  onRequestReset: () => void;
  /** For tests. */
  runner?: BrowserPythonRunner;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const RUN_KEYS = isMac ? 'Cmd+Enter' : 'Ctrl+Enter';

/**
 * A coding question: the statement and its sample cases on the left, the editor and a console on the right.
 * Running happens in this browser and is only a help for the candidate: the answer is whatever is in the
 * editor, saved by the engine like any other answer and tested on the server after the submission.
 */
export default function CodingQuestion({
  question,
  number,
  total,
  answer,
  editable,
  session,
  memory,
  onRequestReset,
  runner,
}: CodingQuestionProps) {
  const python = usePythonRunner(runner ? { runner } : undefined);
  const code = codeOf(answer, question.starterCode);
  const [shares, setShares] = useState({ statement: memory.statementShare, editor: memory.editorShare });
  const [stdin, setStdin] = useState(
    () => memory.stdin.get(question.id) ?? question.sampleCases[0]?.input ?? '',
  );
  const [tab, setTab] = useState<ConsoleTab>(question.sampleCases.length > 0 ? 'samples' : 'input');
  /** The engine's reason for refusing a change (longer than the server accepts). */
  const [refused, setRefused] = useState<string | null>(null);

  const resize = (next: Partial<typeof shares>) => {
    const merged = { ...shares, ...next };
    memory.statementShare = merged.statement;
    memory.editorShare = merged.editor;
    setShares(merged);
  };
  const changeStdin = (value: string) => {
    memory.stdin.set(question.id, value);
    setStdin(value);
  };

  const run = () => {
    setTab('output');
    void python.run({ code, stdin, timeLimitMs: question.timeLimitMs });
  };
  const runSamples = () => {
    setTab('samples');
    void python.runSamples(code, question.sampleCases, question.timeLimitMs);
  };

  // The editor keeps the first extension array it gets, so the key binding reaches the latest run() by ref.
  const latestRun = useRef(run);
  useEffect(() => {
    latestRun.current = run;
  });
  const extensions = useMemo(
    () => [
      proctorClipboard(session.editorClipboard),
      keymap.of([{ key: 'Mod-Enter', run: () => (latestRun.current(), true) }]),
    ],
    [session],
  );

  const statement = (
    <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6">
      <QuestionHeader question={question} number={number} total={total} flagged={answer?.flagged ?? false} />
      {question.title.trim() && (
        <h3 className="mt-5 text-base font-semibold break-words">{question.title}</h3>
      )}
      <div className="mt-3">
        <Markdown links={false}>{question.body}</Markdown>
      </div>

      {question.sampleCases.length > 0 && (
        <section aria-label="Sample cases" className="mt-6 flex flex-col gap-4">
          {question.sampleCases.map((sample, index) => (
            <div key={index}>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <h4 className="font-medium">Sample {index + 1}</h4>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    changeStdin(sample.input);
                    setTab('input');
                  }}
                >
                  Use as input
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <TextBlock label="Input" text={sample.input} />
                <TextBlock label="Expected output" text={sample.expectedOutput} />
              </div>
            </div>
          ))}
        </section>
      )}

      <Alert className="mt-6" title="Hidden test cases decide the score">
        After you submit, your code is run against test cases you cannot see here. Running it on this page,
        also against the samples, is only for you to check your work and does not count. Your program reads
        from standard input and writes to standard output, and each test case may take up to{' '}
        {timeLimitLabel(question.timeLimitMs)} and {PYTHON.memoryLimitMb} MB of memory.
      </Alert>
    </div>
  );

  const editor = (
    <>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface py-1 pr-2 pl-4">
        <h3 className="font-medium">Your code</h3>
        <span className="text-[13px] text-ink-secondary">Python {PYTHON.version}</span>
        <Button
          size="sm"
          variant="ghost"
          icon={RotateCcw}
          disabled={!editable || !hasOwnCode(answer, question.starterCode)}
          onClick={onRequestReset}
          className="ml-auto"
        >
          Reset to starter code
        </Button>
      </div>
      {refused && (
        <Alert tone="danger" className="m-2 shrink-0">
          {refused}
        </Alert>
      )}
      <div className="min-h-0 flex-1 bg-surface p-2">
        <CodeEditor
          key={question.id}
          value={code}
          onChange={(value) => {
            const result = session.setResponse(question.id, { type: 'coding', code: value });
            setRefused(result.ok || result.reason !== 'too_long' ? null : result.message);
          }}
          readOnly={!editable}
          fill
          ariaLabel={`Your Python code for question ${number}`}
          extensions={extensions}
        />
      </div>
    </>
  );

  return (
    <SplitPane
      direction="columns"
      className="min-h-0 flex-1"
      label="Resize the problem statement and the editor"
      value={shares.statement}
      onChange={(statement) => resize({ statement })}
      min={28}
      max={68}
      first={statement}
      second={
        <SplitPane
          direction="rows"
          className="min-h-0 flex-1"
          label="Resize the editor and the console"
          value={shares.editor}
          onChange={(editorShare) => resize({ editor: editorShare })}
          min={25}
          max={80}
          first={editor}
          second={
            <Console
              python={python}
              question={question}
              tab={tab}
              onTab={setTab}
              stdin={stdin}
              onStdin={changeStdin}
              onRun={run}
              onRunSamples={runSamples}
            />
          }
        />
      }
    />
  );
}

/** "5 seconds", "1.5 seconds". */
const timeLimitLabel = (ms: number) => (ms === 1000 ? '1 second' : `${ms / 1000} seconds`);

function TextBlock({ label, text, tone }: { label: string; text: string; tone?: 'danger' }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[13px] text-ink-secondary">{label}</p>
      <pre
        tabIndex={0}
        aria-label={label}
        className={cn(
          'max-h-48 overflow-auto rounded-lg border border-line bg-subtle px-3 py-2 font-mono text-[13px] leading-5 [font-variant-ligatures:none] focus-visible:-outline-offset-2',
          tone === 'danger' && 'text-danger-ink',
        )}
      >
        {text === '' ? <span className="font-sans text-ink-muted">(empty)</span> : text}
      </pre>
    </div>
  );
}

// ───────────────────────────── console ─────────────────────────────

interface ConsoleProps {
  python: UsePythonRunner;
  question: ExamCodingQuestion;
  tab: ConsoleTab;
  onTab: (tab: ConsoleTab) => void;
  stdin: string;
  onStdin: (value: string) => void;
  onRun: () => void;
  onRunSamples: () => void;
}

function Console({ python, question, tab, onTab, stdin, onStdin, onRun, onRunSamples }: ConsoleProps) {
  const id = useId();
  const tablist = useRef<HTMLDivElement>(null);
  const sampleTotal = question.sampleCases.length;
  const samplesDone = python.samples !== null && python.running !== 'samples';

  const tabs: { value: ConsoleTab; label: string; note?: string }[] = [
    { value: 'input', label: 'Input' },
    { value: 'output', label: 'Output' },
    ...(sampleTotal > 0
      ? [
          {
            value: 'samples' as const,
            label: 'Sample tests',
            note: samplesDone
              ? `${python.samples!.filter((s) => s.status === 'passed').length}/${sampleTotal}`
              : undefined,
          },
        ]
      : []),
  ];
  const index = Math.max(
    0,
    tabs.findIndex((t) => t.value === tab),
  );

  const onKeyDown = (event: KeyboardEvent) => {
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = (target + tabs.length) % tabs.length;
    onTab(tabs[next]!.value);
    tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <section aria-label="Console" className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-1 pr-2 pl-2">
        <div ref={tablist} role="tablist" aria-label="Console" className="flex gap-1" onKeyDown={onKeyDown}>
          {tabs.map((item, i) => {
            const selected = i === index;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                id={`${id}-tab-${item.value}`}
                aria-selected={selected}
                aria-controls={selected ? `${id}-panel` : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => onTab(item.value)}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium',
                  selected
                    ? 'bg-accent-soft text-accent-strong'
                    : 'text-ink-secondary hover:bg-subtle hover:text-ink',
                )}
              >
                {item.label}
                {item.note && <span className="font-normal tabular-nums">{item.note}</span>}
              </button>
            );
          })}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {python.running && (
            <Button size="sm" icon={Square} onClick={python.cancel}>
              Stop
            </Button>
          )}
          <Tooltip content={`Runs your code with the text of the Input tab (${RUN_KEYS})`}>
            <Button
              size="sm"
              icon={Play}
              loading={python.running === 'program'}
              disabled={python.running === 'samples'}
              onClick={onRun}
            >
              Run
            </Button>
          </Tooltip>
          {sampleTotal > 0 && (
            <Button
              size="sm"
              loading={python.running === 'samples'}
              disabled={python.running === 'program'}
              onClick={onRunSamples}
            >
              Run sample tests
            </Button>
          )}
        </div>
      </div>

      <PythonLoadNote python={python} />

      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${tabs[index]!.value}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === 'input' && <InputPanel stdin={stdin} onStdin={onStdin} />}
        {tab === 'output' && <OutputPanel python={python} />}
        {tab === 'samples' && sampleTotal > 0 && <SamplesPanel python={python} total={sampleTotal} />}
      </div>
    </section>
  );
}

/**
 * Python is a 13 MB download that some browsers or networks refuse. That must never look like the test is
 * broken: the answer is the code in the editor, and the server tests it either way.
 */
function PythonLoadNote({ python }: { python: UsePythonRunner }) {
  const { load } = python;
  if (load.status === 'failed') {
    return (
      <Alert
        tone="warning"
        role="status"
        className="m-2 shrink-0"
        title="Python cannot run in this browser right now"
        action={
          <Button size="sm" onClick={python.preload}>
            Try again
          </Button>
        }
      >
        You can keep writing: your code is saved as usual and is tested on the server after you submit. Only
        Run and Run sample tests are unavailable here. ({load.reason})
      </Alert>
    );
  }
  if (load.status === 'loading' && python.running) {
    return (
      <div className="shrink-0 border-b border-line px-4 py-2.5">
        <p className="mb-1.5 text-[13px] text-ink-secondary">
          Loading Python (once per browser). Your code runs as soon as it is ready.
        </p>
        <ProgressBar label="Loading Python" value={Math.round(load.progress * 100)} max={100} size="thin" />
      </div>
    );
  }
  return null;
}

function InputPanel({ stdin, onStdin }: { stdin: string; onStdin: (value: string) => void }) {
  const hint = useId();
  return (
    <>
      <p id={hint} className="shrink-0 px-4 pt-2.5 text-[13px] text-ink-secondary">
        Run gives this text to your program as its standard input. It is not part of your answer.
      </p>
      <div className="min-h-0 flex-1 p-2">
        <textarea
          aria-label="Input for Run"
          aria-describedby={hint}
          value={stdin}
          maxLength={PYTHON.customInputMaxChars}
          spellCheck={false}
          onChange={(event) => onStdin(event.target.value)}
          className="size-full resize-none rounded-lg border border-line-control bg-surface px-3 py-2 font-mono text-[13px] leading-5 focus:border-accent focus:outline-2 focus:-outline-offset-1 focus:outline-accent"
        />
      </div>
    </>
  );
}

function OutputPanel({ python }: { python: UsePythonRunner }) {
  const { result } = python;
  const wording = result ? RUN_STATUS[result.status] : null;
  return (
    <>
      <div role="status" className="flex min-h-9 shrink-0 items-center gap-2.5 px-4 pt-1 text-[13px]">
        {python.running === 'program' ? (
          <>
            <Spinner className="size-3.5" />
            <span className="text-ink-secondary">Running…</span>
          </>
        ) : result && wording ? (
          <>
            <Badge tone={wording.tone}>{wording.label}</Badge>
            <span className="text-ink-secondary tabular-nums">
              {runTimeLabel(result.timeMs)}
              {result.exitCode != null && result.exitCode !== 0 && ` · exit code ${result.exitCode}`}
              {result.outputTruncated && ' · the output was cut off at the limit'}
            </span>
          </>
        ) : (
          <span className="text-ink-secondary">Nothing has been run yet.</span>
        )}
      </div>
      <ProgramOutput
        output={python.output}
        follow={python.running === 'program'}
        className="min-h-0 flex-1"
        empty={
          <p className="px-4 py-2 text-[13px] text-ink-secondary">
            {result
              ? 'Your program printed nothing.'
              : `Press Run (${RUN_KEYS} in the editor) to see what your program prints for the text of the Input tab.`}
          </p>
        }
      />
    </>
  );
}

function SamplesPanel({ python, total }: { python: UsePythonRunner; total: number }) {
  const results = python.samples;
  const running = python.running === 'samples';
  /** Which rows the candidate opened or closed by hand; the others open when they did not pass. */
  const [toggled, setToggled] = useState<ReadonlyMap<number, boolean>>(new Map());
  // A new run starts from the automatic choice again.
  const firstResult = results?.[0];
  useEffect(() => setToggled(new Map()), [firstResult]);

  if (results === null) {
    return (
      <p className="px-4 py-3 text-[13px] text-ink-secondary">
        Run sample tests checks your code against the {plural(total, 'sample case')} from the problem
        statement and shows the expected and the actual output side by side.
      </p>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p role="status" className="flex min-h-9 items-center gap-2.5 px-4 pt-1 text-[13px]">
        {running ? (
          <>
            <Spinner className="size-3.5" />
            <span className="text-ink-secondary">
              Running sample {Math.min(results.length + 1, total)} of {total}…
            </span>
          </>
        ) : (
          <span className="font-medium">{sampleSummary(results, total)}</span>
        )}
      </p>
      <ol className="flex flex-col gap-2 px-2 pb-3">
        {Array.from({ length: total }, (_, index) => {
          const result = results[index];
          const open = result ? (toggled.get(index) ?? result.status !== 'passed') : false;
          return (
            <SampleRow
              key={index}
              index={index}
              result={result}
              pending={running}
              open={open}
              onToggle={() => setToggled((all) => new Map(all).set(index, !open))}
            />
          );
        })}
      </ol>
    </div>
  );
}

function SampleRow({
  index,
  result,
  pending,
  open,
  onToggle,
}: {
  index: number;
  result: SampleResult | undefined;
  pending: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  const wording = result ? CASE_STATUS[result.status] : null;
  const Chevron = open ? ChevronDown : ChevronRight;
  let status: ReactNode = (
    <span className="text-[13px] text-ink-secondary">{pending ? 'Waiting' : 'Not run'}</span>
  );
  if (result && wording) status = <Badge tone={wording.tone}>{wording.label}</Badge>;

  return (
    <li className="rounded-lg border border-line">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={!result}
        onClick={onToggle}
        className="flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left hover:bg-canvas disabled:hover:bg-transparent"
      >
        <Chevron aria-hidden className={cn('size-4 shrink-0 text-ink-muted', !result && 'invisible')} />
        <span className="font-medium">Sample {index + 1}</span>
        {status}
        {result && result.status !== 'not_run' && (
          <span className="ml-auto text-[13px] text-ink-secondary tabular-nums">
            {runTimeLabel(result.timeMs)}
          </span>
        )}
      </button>
      {open && result && (
        <div id={id} className="flex flex-col gap-3 border-t border-line px-3 py-3">
          <TextBlock label="Input" text={result.input} />
          <div className="grid grid-cols-2 gap-3">
            <TextBlock label="Expected output" text={result.expectedOutput} />
            <TextBlock label="Your output" text={result.stdout} />
          </div>
          {result.stderr && <TextBlock label="Error messages" text={result.stderr} tone="danger" />}
        </div>
      )}
    </li>
  );
}
