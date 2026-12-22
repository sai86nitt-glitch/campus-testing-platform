/**
 * Layout of the question workbook (docs/SPEC.md §5): sheets, columns, accepted spellings and the guidance
 * shown in Excel. The template, the export and the parser all read this table, so they cannot drift apart.
 */
import { DIFFICULTIES, LIMITS, PYTHON } from '../../../shared/constants';
import type { SheetDef, ColumnDef } from './table';
import { normalizeSheetName } from './cells';

export type QuestionSheetType = 'mcq' | 'subjective' | 'coding' | 'testcases';

export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const satisfies {
  length: (typeof LIMITS)['maxOptions'];
};

/** MCQ and Subjective rows whose Question starts with this are examples, as are Refs starting with EXAMPLE. */
export const EXAMPLE_MARKER = '[EXAMPLE]';
export const EXAMPLE_REF_PREFIX = 'EXAMPLE';
const EXAMPLE_QUESTION_RE = /^\s*\[\s*example\s*\]/i;
const EXAMPLE_REF_RE = /^\s*\[?\s*example/i;

/** Typed into Expected Output when a correct program prints nothing; an empty cell means "not filled in". */
export const NO_OUTPUT = '[no output]';

/** Default marks of an MCQ (SPEC §5). */
export const DEFAULT_MCQ_MARKS = 1;

const seconds = (ms: number) => ms / 1000;
const count = (n: number) => n.toLocaleString('en-US');

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const DIFFICULTY_LABELS = DIFFICULTIES.map(capitalize);

const MARKS_ALIASES = ['mark', 'points', 'score', 'max marks', 'weightage'];

const section: ColumnDef = {
  key: 'section',
  header: 'Section',
  aliases: ['topic', 'category', 'subject', 'section name'],
  kind: 'line',
  width: 18,
  note: 'Optional. A label that groups questions in the test, for example "Aptitude" or "Python Basics".',
};

const difficulty: ColumnDef = {
  key: 'difficulty',
  header: 'Difficulty',
  aliases: ['level', 'difficulty level'],
  kind: 'choice',
  choices: DIFFICULTY_LABELS,
  width: 12,
  note: `Optional. ${DIFFICULTY_LABELS.join(', ')}: pick one from the list.`,
};

const explanation: ColumnDef = {
  key: 'explanation',
  header: 'Explanation',
  aliases: ['rationale', 'answer explanation', 'reason'],
  kind: 'text',
  width: 44,
  note: 'Optional. Notes on the answer. Only admins see it. Markdown is supported.',
};

const title: ColumnDef = {
  key: 'title',
  header: 'Title',
  aliases: ['name', 'question title', 'problem title'],
  kind: 'line',
  width: 28,
  note: 'Optional. A short name for the question.',
};

/** Keeps the order of a test that mixes question types: without it, questions are read sheet by sheet. */
const order: ColumnDef = {
  key: 'order',
  header: 'Order',
  aliases: ['position', 'question order'],
  kind: 'number',
  width: 8,
  note: 'Optional. Position of the question in the test. Questions without a number come last.',
};

/** Columns beyond the template's: always understood, written by the export only when a question needs them. */
const extra = (column: ColumnDef): ColumnDef => ({ ...column, extra: true });

function optionColumn(letter: string, index: number): ColumnDef {
  const n = index + 1;
  const required = n <= LIMITS.minOptions;
  return {
    key: `option${letter}`,
    header: `Option ${letter}`,
    required,
    aliases: [
      letter,
      `opt ${letter}`,
      `choice ${letter}`,
      `option${letter}`,
      `option ${n}`,
      `choice ${n}`,
      `opt ${n}`,
    ],
    kind: 'text',
    width: 26,
    note: required
      ? `Required. The text of option ${letter}. Every question needs at least options A and B.`
      : `Optional. The text of option ${letter}. Fill options from left to right without a gap.`,
  };
}

export const QUESTION_SHEETS: Record<QuestionSheetType, SheetDef> = {
  mcq: {
    name: 'MCQ',
    isExample: (cell) => EXAMPLE_QUESTION_RE.test(cell('question')),
    columns: [
      {
        key: 'question',
        header: 'Question',
        required: true,
        aliases: ['question text', 'questions', 'mcq question', 'problem', 'q'],
        kind: 'text',
        width: 60,
        note: 'Required. Press Alt+Enter for a new line. Markdown is supported: **bold**, `code`, and code blocks between lines of three backticks.',
      },
      ...OPTION_LETTERS.map(optionColumn),
      {
        key: 'correct',
        header: 'Correct Answer',
        required: true,
        aliases: [
          'correct answers',
          'answer',
          'answers',
          'correct',
          'correct option',
          'correct options',
          'answer key',
          'key',
          'ans',
          'right answer',
        ],
        kind: 'line',
        width: 16,
        note: 'Required. The letter of the correct option, for example B. If several options are correct, list all of them separated by commas, for example A,C.',
      },
      {
        key: 'marks',
        header: 'Marks',
        aliases: MARKS_ALIASES,
        kind: 'number',
        width: 9,
        note: `Optional (default ${DEFAULT_MCQ_MARKS}). Marks for a correct answer. More than 0, up to 2 decimals.`,
      },
      {
        key: 'negativeMarks',
        header: 'Negative Marks',
        aliases: ['negative mark', 'neg marks', 'neg mark', 'negative', 'negative marking', 'penalty', 'neg'],
        kind: 'number',
        width: 11,
        note: 'Optional (default 0). Marks deducted for a wrong answer, typed as a positive number such as 0.25. Cannot be more than Marks.',
      },
      section,
      difficulty,
      { ...explanation, aliases: [...explanation.aliases, 'solution'] },
      extra(title),
      extra({
        key: 'multiSelect',
        header: 'Multi Select',
        aliases: ['multiple select', 'multi select question', 'multiple answers'],
        kind: 'choice',
        choices: ['Yes', 'No'],
        width: 11,
        note: 'Optional. Yes lets candidates tick several options even though only one is correct. Questions with several correct answers always allow it.',
      }),
      extra(order),
    ],
  },
  subjective: {
    name: 'Subjective',
    isExample: (cell) => EXAMPLE_QUESTION_RE.test(cell('question')),
    columns: [
      {
        key: 'question',
        header: 'Question',
        required: true,
        aliases: ['question text', 'questions', 'problem', 'q', 'prompt'],
        kind: 'text',
        width: 70,
        note: 'Required. The question that candidates answer in free text. Press Alt+Enter for a new line. Markdown is supported.',
      },
      {
        key: 'marks',
        header: 'Marks',
        required: true,
        aliases: MARKS_ALIASES,
        kind: 'number',
        width: 9,
        note: 'Required. The most marks an evaluator can award. More than 0, up to 2 decimals.',
      },
      {
        key: 'wordLimit',
        header: 'Word Limit',
        aliases: ['max words', 'word count', 'words', 'word limits'],
        kind: 'number',
        width: 11,
        note: `Optional. A whole number such as 200, at most ${count(LIMITS.maxWordLimit)}. Leave empty for no limit.`,
      },
      {
        key: 'modelAnswer',
        header: 'Model Answer',
        aliases: ['sample answer', 'expected answer', 'ideal answer', 'answer', 'rubric', 'evaluation notes'],
        kind: 'text',
        width: 60,
        note: 'Optional. A model answer or marking guide. Only evaluators see it.',
      },
      section,
      difficulty,
      extra(title),
      extra(explanation),
      extra(order),
    ],
  },
  coding: {
    name: 'Coding',
    isExample: (cell) => EXAMPLE_REF_RE.test(cell('ref')),
    columns: [
      {
        key: 'ref',
        header: 'Ref',
        required: true,
        aliases: ['reference', 'ref id', 'question ref', 'id', 'qid', 'code ref'],
        kind: 'line',
        width: 12,
        note: 'Required. A short id of your choice such as C1. It links the question to its rows in the "Coding Test Cases" sheet and must be unique.',
      },
      {
        ...title,
        required: true,
        note: 'Required. A short name for the problem, for example "Sum of two numbers".',
      },
      {
        key: 'statement',
        header: 'Problem Statement',
        required: true,
        aliases: ['statement', 'problem', 'question', 'description', 'problem description'],
        kind: 'text',
        width: 70,
        note: 'Required. What to read from the input, what to print, the constraints and an example. Markdown is supported.',
      },
      {
        key: 'marks',
        header: 'Marks',
        required: true,
        aliases: MARKS_ALIASES,
        kind: 'number',
        width: 9,
        note: 'Required. Marks for passing every test case. Partial marks follow the weights of the test cases.',
      },
      {
        key: 'starterCode',
        header: 'Starter Code',
        aliases: ['starter', 'template', 'template code', 'boilerplate', 'initial code', 'stub'],
        kind: 'code',
        width: 50,
        note: 'Optional. Python code that is in the editor when the candidate opens the question. Use spaces for indentation, which is kept exactly as typed.',
      },
      {
        key: 'referenceSolution',
        header: 'Reference Solution',
        aliases: ['solution', 'model solution', 'ref solution', 'answer', 'correct solution'],
        kind: 'code',
        width: 50,
        note: 'Optional. A correct Python program. Candidates never see it. It can be run to check the expected outputs and to fill in the ones you left empty.',
      },
      {
        key: 'timeLimit',
        header: 'Time Limit (sec)',
        aliases: ['time limit seconds', 'time limit secs', 'time limit s', 'timeout', 'time'],
        kind: 'number',
        width: 12,
        note: `Optional (default ${seconds(PYTHON.defaultTimeLimitMs)}). Seconds allowed per test case, from ${seconds(PYTHON.minTimeLimitMs)} to ${seconds(PYTHON.maxTimeLimitMs)}.`,
      },
      section,
      difficulty,
      extra(explanation),
      extra(order),
    ],
  },
  testcases: {
    name: 'Coding Test Cases',
    isExample: (cell) => EXAMPLE_REF_RE.test(cell('ref')),
    columns: [
      {
        key: 'ref',
        header: 'Ref',
        required: true,
        aliases: ['reference', 'ref id', 'question ref', 'coding ref', 'id', 'qid'],
        kind: 'line',
        width: 12,
        note: 'Required. The Ref of the question in the "Coding" sheet that this test case belongs to, for example C1.',
      },
      {
        key: 'input',
        header: 'Input',
        aliases: ['stdin', 'test input', 'std input'],
        kind: 'code',
        width: 40,
        note: 'Optional. Exactly what the program reads from standard input. Press Alt+Enter for each new line. Leave empty if the program reads nothing.',
      },
      {
        key: 'expected',
        header: 'Expected Output',
        aliases: ['expected', 'output', 'expected stdout', 'stdout', 'expected result', 'answer'],
        kind: 'code',
        width: 40,
        note: `Exactly what a correct program prints. Can be left empty only if the question has a Reference Solution. Type ${NO_OUTPUT} if the program prints nothing.`,
      },
      {
        key: 'visibility',
        header: 'Visibility',
        aliases: ['type', 'visible', 'kind', 'sample hidden', 'test type', 'case type'],
        kind: 'choice',
        choices: ['Sample', 'Hidden'],
        width: 12,
        note: 'Optional (default Hidden). Sample: shown to the candidate and used by the Run button. Hidden: used only for scoring.',
      },
      {
        key: 'weight',
        header: 'Weight',
        aliases: ['weightage', 'points', 'marks', 'score'],
        kind: 'number',
        width: 9,
        note: 'Optional (default 1). The share of the marks this test case is worth relative to the others. More than 0.',
      },
    ],
  },
};

/** Sheet order in the template, and the order in which questions are read. */
export const QUESTION_SHEET_TYPES = Object.keys(QUESTION_SHEETS) as QuestionSheetType[];

const SHEET_NAMES: Record<QuestionSheetType, string[]> = {
  mcq: ['mcq', 'mcqs', 'mcqquestions', 'multiplechoice', 'multiplechoicequestions', 'objective'],
  subjective: [
    'subjective',
    'subjectives',
    'subjectivequestions',
    'essay',
    'essays',
    'descriptive',
    'longanswer',
  ],
  coding: ['coding', 'code', 'codingquestions', 'codingproblems', 'programming', 'programmingquestions'],
  testcases: [
    'codingtestcases',
    'codingtestcase',
    'testcases',
    'testcase',
    'codingtests',
    'tests',
    'codetestcases',
  ],
};

/** Which data sheet a sheet name stands for, or null when the name does not say. */
export function questionSheetTypeOf(sheetName: string): QuestionSheetType | null {
  const name = normalizeSheetName(sheetName);
  return QUESTION_SHEET_TYPES.find((type) => SHEET_NAMES[type].includes(name)) ?? null;
}
