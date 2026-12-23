import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { scoreCoding } from '../../../../../../shared/scoring';
import type { CodingQuestionInput, McqQuestionInput, QuestionInput } from '../../../../../../shared/types';
import { Markdown } from '../../../../components/Markdown';
import { Badge, Table, TableBody, TableHead, TableRow, Td, Th } from '../../../../components/ui';
import { cn } from '../../../../lib/cn';
import { formatNumber, formatScore, optionLetter } from '../../../../lib/format';
import { marksText } from './model';

/** Test data can be 200,000 characters long; the browser should not lay all of that out for a glance. */
const SHOWN_CHARS = 1_500;

/** The question as candidates read it, plus what only evaluators see: answers, hidden cases, solutions. */
export function QuestionPreview({ question }: { question: QuestionInput }) {
  return (
    <div className="space-y-5">
      <Markdown className="max-w-[70ch]">{question.body}</Markdown>
      {question.type === 'mcq' && <Options question={question} />}
      {question.type === 'subjective' && question.modelAnswer && (
        <Part title="Model answer" note="Shown to evaluators only">
          <Markdown className="max-w-[70ch]">{question.modelAnswer}</Markdown>
        </Part>
      )}
      {question.type === 'coding' && <Coding question={question} />}
      {question.explanation && (
        <Part title="Explanation" note="Shown to evaluators only">
          <Markdown className="max-w-[70ch]">{question.explanation}</Markdown>
        </Part>
      )}
    </div>
  );
}

function Part({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div>
      <h4 className="mb-1.5 font-medium">
        {title}
        {note && <span className="ml-2 text-[13px] font-normal text-ink-muted">{note}</span>}
      </h4>
      {children}
    </div>
  );
}

function Options({ question }: { question: McqQuestionInput }) {
  return (
    <ol aria-label="Options" className="max-w-[80ch] space-y-1.5">
      {question.options.map((option, index) => {
        const correct = question.correctOptionIndexes.includes(index);
        return (
          <li
            key={index}
            className={cn(
              'flex items-start gap-3 rounded-lg border px-3 py-2',
              correct ? 'border-success-line bg-success-soft' : 'border-line bg-surface',
            )}
          >
            <span className="font-medium text-ink-secondary">{optionLetter(index)}</span>
            <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{option.text}</span>
            {correct && (
              <span className="flex shrink-0 items-center gap-1 text-[13px] font-medium text-success-ink">
                <Check aria-hidden className="size-3.5" />
                Correct
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Coding({ question }: { question: CodingQuestionInput }) {
  const { testCases } = question;
  const totalWeight = testCases.reduce((sum, c) => sum + (c.weight ?? 1), 0);
  return (
    <>
      <Part
        title="Test cases"
        note={question.timeLimitMs ? `Time limit ${question.timeLimitMs / 1000} s per test case` : undefined}
      >
        {testCases.length === 0 ? (
          <p className="text-ink-secondary">
            None yet. The test cannot be published until this question has at least one.
          </p>
        ) : (
          <Table label="Test cases">
            <TableHead>
              <TableRow>
                <Th className="w-12">No.</Th>
                <Th className="w-24">Shown</Th>
                <Th>Input</Th>
                <Th>Expected output</Th>
                <Th numeric className="w-28">
                  Worth
                </Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {testCases.map((testCase, index) => (
                <TableRow key={index} className="align-top">
                  <Td className="tabular-nums">{index + 1}</Td>
                  <Td>
                    <Badge tone={testCase.isSample ? 'accent' : 'neutral'}>
                      {testCase.isSample ? 'Sample' : 'Hidden'}
                    </Badge>
                  </Td>
                  <Td>
                    <Data text={testCase.input} />
                  </Td>
                  <Td>
                    <Data text={testCase.expectedOutput} />
                  </Td>
                  <Td numeric className="whitespace-nowrap">
                    {marksText(scoreCoding(question.marks, testCase.weight ?? 1, totalWeight))}
                    <span className="block text-[13px] text-ink-muted">
                      weight {formatScore(testCase.weight ?? 1)}
                    </span>
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Part>
      {question.starterCode?.trim() && (
        <Part title="Starter code">
          <Code label="Starter code" text={question.starterCode} />
        </Part>
      )}
      {question.referenceSolution?.trim() && (
        <Part title="Reference solution" note="Shown to evaluators only">
          <Code label="Reference solution" text={question.referenceSolution} />
        </Part>
      )}
    </>
  );
}

/** Program input or output. Blank text says so, because an empty cell looks like a mistake. */
export function Data({ text, className }: { text: string; className?: string }) {
  const shown = text.replace(/\n+$/, '');
  if (!shown.trim()) return <span className="text-ink-muted">Empty</span>;
  return (
    <>
      <pre
        className={cn(
          'max-h-40 max-w-md overflow-auto font-mono text-[13px] leading-5 [font-variant-ligatures:none] whitespace-pre-wrap wrap-anywhere',
          className,
        )}
      >
        {shown.slice(0, SHOWN_CHARS)}
      </pre>
      {shown.length > SHOWN_CHARS && (
        <span className="text-[13px] text-ink-muted">
          and {formatNumber(shown.length - SHOWN_CHARS)} more characters
        </span>
      )}
    </>
  );
}

function Code({ label, text }: { label: string; text: string }) {
  return (
    <pre
      role="region"
      aria-label={label}
      tabIndex={0}
      className="max-h-80 overflow-auto rounded-lg border border-line bg-subtle p-3 font-mono text-[13px] leading-5 [font-variant-ligatures:none]"
    >
      {text}
    </pre>
  );
}
