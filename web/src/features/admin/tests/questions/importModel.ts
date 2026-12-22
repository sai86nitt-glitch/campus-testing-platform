/** What an uploaded question file would import, before and after its reference solutions were run. */
import { LIMITS, PYTHON } from '../../../../../../shared/constants';
import type {
  CodingQuestionInput,
  ImportedQuestion,
  ImportIssue,
  QuestionImportPreview,
  QuestionInput,
  RunResult,
} from '../../../../../../shared/types';
import { apiFieldErrors } from '../../../../lib/forms';
import { listOf, questionLabel } from './model';
import { judge, runProblem, usableOutput } from './referenceRun';

/** Results of the reference solution by question index, then by test case index. */
export type ImportRuns = Record<number, Record<number, RunResult>>;

export interface CaseProblem {
  /** 1-based, as in the editor. */
  caseNumber: number;
  message: string;
}

export interface ImportRow {
  index: number;
  source: ImportedQuestion['source'];
  label: string;
  /** With generated outputs filled in. */
  question: QuestionInput;
  /** Test cases (1-based) that still have no expected output. The question cannot be imported with any. */
  stillMissing: number[];
  /** How many expected outputs came from the reference solution. */
  generated: number;
  /** How many expected outputs of the file the reference solution confirmed. */
  confirmed: number;
  /** Cases the solution failed on, or where it disagrees with the file. */
  problems: CaseProblem[];
}

export const timeLimitOf = (question: CodingQuestionInput) =>
  question.timeLimitMs ?? PYTHON.defaultTimeLimitMs;

export const hasReferenceSolution = (question: QuestionInput): question is CodingQuestionInput =>
  question.type === 'coding' && Boolean(question.referenceSolution?.trim());

export function buildRow(imported: ImportedQuestion, index: number, runs: ImportRuns): ImportRow {
  const { question, source } = imported;
  const row: ImportRow = {
    index,
    source,
    label: questionLabel(question),
    question,
    stillMissing: [],
    generated: 0,
    confirmed: 0,
    problems: [],
  };
  if (question.type !== 'coding') return row;

  const missing = new Set(imported.missingExpectedOutputs);
  const results = runs[index] ?? {};
  const testCases = question.testCases.map((testCase, i) => {
    const caseNumber = i + 1;
    const result = results[i];
    const output = result ? usableOutput(result) : null;
    const problem = result ? runProblem(result, timeLimitOf(question)) : null;
    if (problem) row.problems.push({ caseNumber, message: problem });
    if (missing.has(i)) {
      if (output === null) {
        row.stillMissing.push(caseNumber);
        return testCase;
      }
      row.generated += 1;
      return { ...testCase, expectedOutput: output };
    }
    if (result && output !== null) {
      if (judge(result, testCase.expectedOutput) === 'passed') row.confirmed += 1;
      else {
        row.problems.push({
          caseNumber,
          message: `The reference solution prints ${quote(output)}, but the file expects ${quote(testCase.expectedOutput)}.`,
        });
      }
    }
    return testCase;
  });
  row.question = { ...question, testCases };
  return row;
}

function quote(text: string): string {
  const line = text.trim().replace(/\s*\n\s*/g, ' ⏎ ');
  if (!line) return 'nothing';
  return `“${line.length > 60 ? `${line.slice(0, 60)}…` : line}”`;
}

export const canImport = (row: ImportRow) => row.stillMissing.length === 0;

export interface RunTask {
  questionIndex: number;
  code: string;
  timeLimitMs: number;
  cases: { index: number; input: string }[];
}

/** `missing`: only cases without an expected output. `all`: also check the ones the file provides. */
export function runTasks(preview: QuestionImportPreview, which: 'missing' | 'all'): RunTask[] {
  return preview.questions.flatMap(({ question, missingExpectedOutputs = [] }, questionIndex) => {
    if (!hasReferenceSolution(question)) return [];
    const cases = question.testCases
      .map(({ input }, index) => ({ index, input }))
      .filter(({ index }) => which === 'all' || missingExpectedOutputs.includes(index));
    return cases.length === 0
      ? []
      : [{ questionIndex, code: question.referenceSolution!, timeLimitMs: timeLimitOf(question), cases }];
  });
}

export interface SkippedRow {
  /** "MCQ, row 5" */
  where: string;
  reasons: string[];
}

/** Everything that will not be imported: rows with errors in the file, and questions without outputs. */
export function skippedRows(issues: readonly ImportIssue[], rows: readonly ImportRow[]): SkippedRow[] {
  const byPlace = new Map<string, string[]>();
  for (const issue of issues) {
    if (issue.level !== 'error') continue;
    const where = placeOf(issue.sheet, issue.row) || 'Whole file';
    // Most messages name the column themselves.
    const named = !issue.column || issue.message.includes(issue.column);
    const reason = named ? issue.message : `${issue.column}: ${issue.message}`;
    byPlace.set(where, [...(byPlace.get(where) ?? []), reason]);
  }
  const skipped = [...byPlace].map(([where, reasons]) => ({ where, reasons }));
  for (const row of rows) {
    if (canImport(row)) continue;
    skipped.push({
      where: placeOf(row.source.sheet, row.source.row),
      reasons: [
        `“${row.label}”: test ${row.stillMissing.length === 1 ? 'case' : 'cases'} ${listOf(row.stillMissing)} ${
          row.stillMissing.length === 1 ? 'has' : 'have'
        } no expected output.`,
      ],
    });
  }
  return skipped;
}

export function placeOf(sheet: string, row: number | null): string {
  if (!sheet) return row === null ? '' : `Row ${row}`;
  return row === null ? sheet : `${sheet}, row ${row}`;
}

/** Turns "questions.3.options.1.text" of a refused import into the place in the file. */
export function importFieldErrors(error: unknown, sent: readonly ImportRow[]): string[] {
  return Object.entries(apiFieldErrors(error)).map(([path, message]) => {
    const row = sent[Number(/^questions\.(\d+)/.exec(path)?.[1])];
    return row ? `${placeOf(row.source.sheet, row.source.row)} (“${row.label}”): ${message}` : message;
  });
}

/** How many questions too many the test would have, or 0. */
export function overLimit(existing: number, added: number, mode: 'append' | 'replace'): number {
  return Math.max(0, (mode === 'append' ? existing : 0) + added - LIMITS.maxQuestionsPerTest);
}
