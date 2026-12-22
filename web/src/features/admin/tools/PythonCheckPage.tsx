import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Play, Square } from 'lucide-react';
import { Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { LIMITS, PYTHON } from '../../../../../shared/constants';
import { PYTHON_FILE_LIMITS } from '../../../../../shared/python/runner-core.js';
import { CodeEditor } from '../../../components/CodeEditor';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  PageHeader,
  ProgressBar,
  Select,
  Spinner,
  Textarea,
} from '../../../components/ui';
import { formatNumber } from '../../../lib/format';
import { ProgramOutput } from '../../../python/ProgramOutput';
import type { BrowserRunResult, LoadState } from '../../../python/runner';
import { RUN_STATUS } from '../../../python/runStatus';
import { usePythonRunner } from '../../../python/usePythonRunner';

const EXAMPLE = `import sys

name = input()
print("Hello,", name)
print("Python", sys.version.split()[0])
`;

const TIME_LIMITS = [1, 2, 5, 10, 20, 30, 60]
  .map((seconds) => seconds * 1000)
  .filter((ms) => ms >= PYTHON.minTimeLimitMs && ms <= PYTHON.maxTimeLimitMs)
  .map((ms) => ({ value: String(ms), label: `Time limit: ${ms / 1000} s` }));

/** Lets the hiring team try a program in exactly the Python that candidates and the grader use. */
export default function PythonCheckPage() {
  const python = usePythonRunner();
  const { load, running, output, result } = python;
  const [code, setCode] = useState(EXAMPLE);
  const [stdin, setStdin] = useState('Asha\n');
  const [timeLimit, setTimeLimit] = useState(String(PYTHON.defaultTimeLimitMs));

  const codeTooLong = new TextEncoder().encode(code).byteLength > LIMITS.codeMaxBytes;
  const run = () => {
    if (codeTooLong) return;
    void python.run({ code, stdin, timeLimitMs: Number(timeLimit) });
  };

  // The editor keeps its extensions; the binding reads the current run() through a ref.
  const latestRun = useRef(run);
  latestRun.current = run;
  const runShortcut = useMemo(
    () => Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (latestRun.current(), true) }])),
    [],
  );

  return (
    <>
      <PageHeader
        title="Python sandbox"
        description="The same Python that candidates run in their browser and that grades their code. Nothing here is saved."
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card
          title="Program"
          description="Ctrl+Enter or Cmd+Enter runs it."
          actions={
            <>
              <Field label="Time limit" hideLabel className="w-44">
                <Select value={timeLimit} onValueChange={setTimeLimit} options={TIME_LIMITS} />
              </Field>
              {running ? (
                <Button icon={Square} onClick={python.cancel}>
                  Stop
                </Button>
              ) : (
                <Button variant="primary" icon={Play} onClick={run} disabled={codeTooLong}>
                  Run
                </Button>
              )}
            </>
          }
        >
          <CodeEditor
            ariaLabel="Program"
            value={code}
            onChange={setCode}
            extensions={runShortcut}
            minHeight="31rem"
            maxHeight="31rem"
          />
          {codeTooLong && (
            <Alert tone="danger" className="mt-3">
              The program is longer than the {LIMITS.codeMaxBytes / 1024} KB a candidate can submit. Shorten
              it to run it.
            </Alert>
          )}
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <Field label="Standard input" hint="What the program reads with input() or sys.stdin.">
              <Textarea
                mono
                rows={4}
                spellCheck={false}
                maxLength={PYTHON.customInputMaxChars}
                value={stdin}
                onChange={(event) => setStdin(event.target.value)}
              />
            </Field>
          </Card>

          <Card title="Output" padded={false} className="flex flex-1 flex-col">
            <div className="flex min-h-11 items-center border-y border-line px-5 py-2" role="status">
              <RunSummary load={load} running={running !== null} result={result} />
            </div>
            {load.status === 'loading' && (
              <ProgressBar
                size="thin"
                label="Python download"
                value={load.progress < 1 ? load.progress : undefined}
                max={1}
              />
            )}
            {load.status === 'failed' && !running && (
              <Alert
                tone="danger"
                title="Python could not be loaded"
                className="m-4"
                action={
                  <Button size="sm" onClick={python.preload}>
                    Try again
                  </Button>
                }
              >
                {load.reason}
              </Alert>
            )}
            <ProgramOutput
              className="h-72"
              output={output}
              follow={running !== null}
              empty={
                <p className="px-5 py-4 text-ink-muted">
                  {result ? 'The program printed nothing.' : 'What the program prints appears here.'}
                </p>
              }
            />
          </Card>
        </div>
      </div>

      <RulesCard />
    </>
  );
}

function RunSummary({
  load,
  running,
  result,
}: {
  load: LoadState;
  running: boolean;
  result: BrowserRunResult | null;
}) {
  if (load.status === 'loading') {
    // Whole tens only: this text is announced whenever it changes.
    const percent = Math.floor(load.progress * 10) * 10;
    return <Busy>{load.progress < 1 ? `Downloading Python, ${percent}%` : 'Starting Python'}</Busy>;
  }
  if (running) return <Busy>Running</Busy>;
  if (result) {
    const { label, tone } = RUN_STATUS[result.status];
    return (
      <dl className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <div>
          <dt className="sr-only">Status</dt>
          <dd>
            <Badge tone={tone} dot>
              {label}
            </Badge>
          </dd>
        </div>
        <Fact name="Time">{formatNumber(result.timeMs)} ms</Fact>
        <Fact name="Exit code">{result.exitCode ?? 'none'}</Fact>
      </dl>
    );
  }
  return (
    <span className="text-ink-secondary">{load.status === 'ready' ? 'Ready to run' : 'Not loaded'}</span>
  );
}

const Busy = ({ children }: { children: ReactNode }) => (
  <span className="flex items-center gap-2 text-ink-secondary">
    <Spinner className="size-4" />
    {children}
  </span>
);

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex gap-1.5">
    <dt className="text-ink-muted">{name}</dt>
    <dd className="tabular-nums">{children}</dd>
  </div>
);

/** From runtime/python/README.md. */
function RulesCard() {
  return (
    <Card
      title="What candidates can use"
      description={`Python ${PYTHON.version} with its standard library. Every run starts fresh.`}
      className="mt-6"
    >
      <div className="grid gap-x-10 gap-y-6 md:grid-cols-3">
        <Rules title="Available">
          <li>
            The standard library, for example{' '}
            <Code>
              math, itertools, collections, heapq, bisect, functools, re, json, decimal, datetime, random
            </Code>
          </li>
          <li>
            Files the program writes itself in its own folder, <Code>/sandbox</Code>. They are gone after the
            run.
          </li>
        </Rules>
        <Rules title="Not available">
          <li>
            Third-party packages such as <Code>numpy</Code> and <Code>pandas</Code>
          </li>
          <li>Network connections, other programs and threads</li>
          <li>Files on the computer or the server</li>
          <li>
            The modules <Code>ssl, lzma, ctypes</Code>
          </li>
        </Rules>
        <Rules title="Limits for each run">
          <li>
            Time: set per question, from {PYTHON.minTimeLimitMs / 1000} to {PYTHON.maxTimeLimitMs / 1000}{' '}
            seconds
          </li>
          <li>Memory: {PYTHON.memoryLimitMb} MB</li>
          <li>Printed output: {PYTHON.maxOutputBytes / (1024 * 1024)} MB</li>
          <li>
            Files the program writes: {PYTHON_FILE_LIMITS.maxBytes / (1024 * 1024)} MB in all, in its own
            empty folder, which is gone when the run ends
          </li>
          <li>
            Recursion through <Code>functools.lru_cache</Code> or <Code>cache</Code> ends with a{' '}
            <Code>RecursionError</Code> beyond about 150 nested calls, whatever the recursion limit is set to.
            Plain recursion that keeps results in a dictionary goes much deeper.
          </li>
          <li>
            Expect programs to take 5 to 10 times as long as in a normally installed Python. Times also depend
            on the computer, so leave a margin.
          </li>
        </Rules>
      </div>
    </Card>
  );
}

const Rules = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <h3 className="font-medium">{title}</h3>
    <ul className="mt-2 list-disc space-y-1.5 pl-4 text-ink-secondary marker:text-ink-muted">{children}</ul>
  </div>
);

const Code = ({ children }: { children: ReactNode }) => (
  <code className="font-mono text-[13px] break-words text-ink">{children}</code>
);
