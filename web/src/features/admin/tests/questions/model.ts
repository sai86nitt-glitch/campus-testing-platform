/**
 * The question form as data: what the editor keeps while someone types, how it turns into the API's
 * QuestionInput, and what can be wrong with it. No UI, so all of it can be tested directly.
 */
import {
  DIFFICULTIES,
  LIMITS,
  PYTHON,
  type Difficulty,
  type QuestionType,
} from '../../../../../../shared/constants';
import { questionInputSchema } from '../../../../../../shared/schemas';
import { normalizeOutput, round2 } from '../../../../../../shared/scoring';
import type { Question, QuestionInput } from '../../../../../../shared/types';
import { validate, type FieldErrors } from '../../../../lib/forms';
import { formatNumber, formatScore, optionLetter, plural } from '../../../../lib/format';

export const TYPE_LABELS: Record<QuestionType, string> = {
  mcq: 'Multiple choice',
  subjective: 'Subjective',
  coding: 'Coding',
};

export const DIFFICULTY_LABELS: Record<Difficulty, string> = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

export const DIFFICULTY_OPTIONS = [
  { value: '' as const, label: 'Not set' },
  ...DIFFICULTIES.map((value) => ({ value, label: DIFFICULTY_LABELS[value] })),
];

/** shared/schemas.ts allows this much for the weight of a test case; there is no constant for it. */
const MAX_CASE_WEIGHT = 1_000;

// ───────────────────────────── Form state ─────────────────────────────

export interface OptionForm {
  /** Identity of the row on screen; never sent. */
  key: string;
  /** The server's id. Present for options that are already stored: it tells the server "same option". */
  id?: string;
  text: string;
  correct: boolean;
}

export interface CaseForm {
  key: string;
  input: string;
  expectedOutput: string;
  isSample: boolean;
  weight: string;
}

/**
 * One flat form for all three types, so that switching the type and back loses nothing. Only the fields of
 * the chosen type are sent. Numbers are kept as typed ("1." is on the way to "1.5").
 */
export interface QuestionForm {
  type: QuestionType;
  title: string;
  body: string;
  section: string;
  difficulty: Difficulty | '';
  marks: string;
  explanation: string;

  negativeMarks: string;
  options: OptionForm[];
  /** Several boxes may be ticked even though only one option is correct. */
  multiSelect: boolean;

  maxWords: string;
  modelAnswer: string;

  starterCode: string;
  referenceSolution: string;
  timeLimitSeconds: string;
  testCases: CaseForm[];
}

let lastKey = 0;
/** Unique also among keys restored from a draft of an earlier page load. */
const nextKey = () => `${Date.now().toString(36)}-${++lastKey}`;

export const emptyOption = (): OptionForm => ({ key: nextKey(), text: '', correct: false });
export const emptyCase = (isSample = false): CaseForm => ({
  key: nextKey(),
  input: '',
  expectedOutput: '',
  isSample,
  weight: '1',
});
export const duplicateCase = (source: CaseForm): CaseForm => ({ ...source, key: nextKey() });

const DEFAULT_MARKS: Record<QuestionType, string> = { mcq: '1', subjective: '5', coding: '10' };

export function emptyForm(type: QuestionType): QuestionForm {
  return {
    type,
    title: '',
    body: '',
    section: '',
    difficulty: '',
    marks: DEFAULT_MARKS[type],
    explanation: '',
    negativeMarks: '0',
    options: [emptyOption(), emptyOption(), emptyOption(), emptyOption()],
    multiSelect: false,
    maxWords: '',
    modelAnswer: '',
    starterCode: '',
    referenceSolution: '',
    timeLimitSeconds: String(PYTHON.defaultTimeLimitMs / 1000),
    testCases: [emptyCase(true), emptyCase(false)],
  };
}

export function formFromQuestion(question: Question): QuestionForm {
  const form: QuestionForm = {
    ...emptyForm(question.type),
    title: question.title,
    body: question.body,
    section: question.section,
    difficulty: question.difficulty ?? '',
    marks: String(question.marks),
    explanation: question.explanation,
    negativeMarks: String(question.negativeMarks),
  };
  switch (question.type) {
    case 'mcq':
      form.options = question.config.options.map(({ id, text }) => ({
        key: id,
        id,
        text,
        correct: question.config.correctOptionIds.includes(id),
      }));
      form.multiSelect = question.config.multiSelect;
      break;
    case 'subjective':
      form.maxWords = question.config.maxWords == null ? '' : String(question.config.maxWords);
      form.modelAnswer = question.config.modelAnswer;
      break;
    case 'coding':
      form.starterCode = question.config.starterCode;
      form.referenceSolution = question.config.referenceSolution;
      form.timeLimitSeconds = String(question.config.timeLimitMs / 1000);
      form.testCases = question.testCases.map((c) => ({
        key: `case-${c.id}`,
        input: c.input,
        expectedOutput: c.expectedOutput,
        isSample: c.isSample,
        weight: String(c.weight),
      }));
      break;
  }
  return form;
}

/** Whether two states of the form would show the same thing. Row identities do not count. */
export function sameForm(a: QuestionForm, b: QuestionForm): boolean {
  const plain = (form: QuestionForm) =>
    JSON.stringify({
      ...form,
      options: form.options.map(({ id, text, correct }) => [id, text, correct]),
      testCases: form.testCases.map(({ key: _key, ...rest }) => rest),
    });
  return a === b || plain(a) === plain(b);
}

// ───────────────────────────── Validation ─────────────────────────────

const toNumber = (text: string) => (text.trim() === '' ? NaN : Number(text));

/** The form as the API wants it. Text that is not a number becomes NaN, which the schema refuses. */
function toRawInput(form: QuestionForm): unknown {
  const base = {
    type: form.type,
    title: form.title,
    body: form.body,
    section: form.section,
    difficulty: form.difficulty || null,
    marks: toNumber(form.marks),
    explanation: form.explanation,
  };
  switch (form.type) {
    case 'mcq': {
      const correct = form.options.flatMap((o, index) => (o.correct ? [index] : []));
      return {
        ...base,
        negativeMarks: form.negativeMarks.trim() === '' ? 0 : Number(form.negativeMarks),
        options: form.options.map(({ id, text }) => (id === undefined ? { text } : { id, text })),
        correctOptionIndexes: correct,
        multiSelect: form.multiSelect || correct.length > 1,
      };
    }
    case 'subjective':
      return {
        ...base,
        maxWords: form.maxWords.trim() === '' ? null : Number(form.maxWords),
        modelAnswer: form.modelAnswer,
      };
    case 'coding':
      return {
        ...base,
        starterCode: form.starterCode,
        referenceSolution: form.referenceSolution,
        timeLimitMs: Math.round(toNumber(form.timeLimitSeconds) * 1000),
        testCases: form.testCases.map((c) => ({
          input: c.input,
          expectedOutput: c.expectedOutput,
          isSample: c.isSample,
          weight: toNumber(c.weight),
        })),
      };
  }
}

const MIN_SECONDS = PYTHON.minTimeLimitMs / 1000;
const MAX_SECONDS = PYTHON.maxTimeLimitMs / 1000;

function tooLong(text: string, max: number): string | null {
  return text.length > max
    ? `Shorten this to ${formatNumber(max)} characters. It has ${formatNumber(text.length)} now.`
    : null;
}

function marksError(text: string, what: string, allowZero: boolean): string | null {
  const value = toNumber(text);
  if (text.trim() === '') return allowZero ? null : `Enter the ${what}`;
  if (!Number.isFinite(value)) return 'Enter a number, for example 2 or 0.5';
  if (value < 0)
    return allowZero ? 'Enter the deduction without a minus sign' : 'Enter a number greater than 0';
  if (value === 0 && !allowZero) return 'Enter a number greater than 0';
  if (value > LIMITS.maxMarks) return `Enter at most ${formatNumber(LIMITS.maxMarks)}`;
  if (Math.abs(value - round2(value)) > 1e-9) return 'Use at most 2 decimal places';
  return null;
}

/** Problems in words that fit the screen; the schema's own wording is meant for developers. */
function plainErrors(form: QuestionForm): FieldErrors {
  const errors: FieldErrors = {};
  const add = (path: string, message: string | null) => {
    if (message) errors[path] ??= message;
  };

  const coding = form.type === 'coding';
  if (!form.body.trim()) add('body', coding ? 'Enter the problem statement' : 'Enter the question');
  add('body', tooLong(form.body, LIMITS.questionBodyMaxChars));
  if (coding && !form.title.trim()) add('title', 'Enter a title');
  add('title', tooLong(form.title, LIMITS.questionTitleMaxChars));
  add('section', tooLong(form.section, LIMITS.sectionMaxChars));
  add('explanation', tooLong(form.explanation, LIMITS.explanationMaxChars));
  add('marks', marksError(form.marks, 'marks', false));

  if (form.type === 'mcq') {
    add('negativeMarks', marksError(form.negativeMarks, 'negative marks', true));
    if (!errors.marks && Number(form.negativeMarks) > Number(form.marks)) {
      add('negativeMarks', `Enter at most ${formatScore(Number(form.marks))}, the marks of the question`);
    }
    const seen = new Map<string, number>();
    form.options.forEach((option, index) => {
      const path = `options.${index}.text`;
      const text = option.text.trim();
      if (!text) add(path, 'Enter the option, or remove it');
      add(path, tooLong(option.text, LIMITS.optionMaxChars));
      const first = seen.get(text);
      if (text && first !== undefined) add(path, `This is the same as option ${optionLetter(first)}`);
      else seen.set(text, index);
    });
    if (!form.options.some((o) => o.correct)) {
      add('correctOptionIndexes', 'Tick the correct option, or every correct option if there are several');
    }
  }

  if (form.type === 'subjective') {
    const words = form.maxWords.trim() === '' ? null : Number(form.maxWords);
    if (words !== null && (!Number.isInteger(words) || words < 1 || words > LIMITS.maxWordLimit)) {
      add(
        'maxWords',
        `Enter a whole number from 1 to ${formatNumber(LIMITS.maxWordLimit)}, or leave it empty`,
      );
    }
    add('modelAnswer', tooLong(form.modelAnswer, LIMITS.modelAnswerMaxChars));
  }

  if (coding) {
    add('starterCode', codeError(form.starterCode));
    add('referenceSolution', codeError(form.referenceSolution));
    add('timeLimitMs', timeLimitError(form.timeLimitSeconds));
    form.testCases.forEach((testCase, index) => {
      add(`testCases.${index}.input`, tooLong(testCase.input, LIMITS.testCaseInputMaxChars));
      add(
        `testCases.${index}.expectedOutput`,
        tooLong(testCase.expectedOutput, LIMITS.testCaseOutputMaxChars),
      );
      const weight = toNumber(testCase.weight);
      if (!(weight > 0 && weight <= MAX_CASE_WEIGHT)) {
        add(`testCases.${index}.weight`, `Enter a number above 0, up to ${formatNumber(MAX_CASE_WEIGHT)}`);
      }
    });
  }
  return errors;
}

export function codeError(code: string): string | null {
  const bytes = new TextEncoder().encode(code).length;
  return bytes > LIMITS.codeMaxBytes
    ? `Shorten the code to ${LIMITS.codeMaxBytes / 1024} KB. It is ${Math.ceil(bytes / 1024)} KB now.`
    : null;
}

export function timeLimitError(seconds: string): string | null {
  const value = toNumber(seconds);
  return value >= MIN_SECONDS && value <= MAX_SECONDS
    ? null
    : `Enter a number of seconds from ${MIN_SECONDS} to ${MAX_SECONDS}`;
}

export type FormCheck =
  { ok: true; input: QuestionInput; errors: FieldErrors } | { ok: false; input: null; errors: FieldErrors };

export function checkForm(form: QuestionForm): FormCheck {
  const errors = plainErrors(form);
  // The schema has the last word, so a rule missing above still stops at the field instead of the server.
  const checked = validate(questionInputSchema, toRawInput(form));
  if (checked.ok && Object.keys(errors).length === 0) {
    return { ok: true, input: checked.data as QuestionInput, errors: {} };
  }
  // A message at a field (an empty option) already says what to fix; the schema's remark about the whole
  // list (four empty options "are the same") would only count the same problem twice.
  const fromSchema = Object.entries(checked.errors).filter(
    ([path]) => !Object.keys(errors).some((own) => own.startsWith(`${path}.`)),
  );
  return { ok: false, input: null, errors: { ...Object.fromEntries(fromSchema), ...errors } };
}

/** Paths the editor shows a message for; anything else goes to the top of the form. */
export const FORM_FIELDS: Record<QuestionType, readonly string[]> = {
  mcq: [
    'title',
    'body',
    'section',
    'marks',
    'explanation',
    'negativeMarks',
    'options',
    'correctOptionIndexes',
  ],
  subjective: ['title', 'body', 'section', 'marks', 'explanation', 'maxWords', 'modelAnswer'],
  coding: [
    'title',
    'body',
    'section',
    'marks',
    'explanation',
    'starterCode',
    'referenceSolution',
    'timeLimitMs',
    'testCases',
  ],
};

/** Things that are allowed but usually a mistake; the editor asks before it saves them. */
export function saveWarnings(form: QuestionForm, initial: QuestionForm, published: boolean): string[] {
  if (form.type !== 'coding') return [];
  const warnings: string[] = [];
  if (form.testCases.length === 0) {
    warnings.push(
      published
        ? 'There are no test cases. This test is published, so every candidate would score 0 on this question.'
        : 'There are no test cases. The test cannot be published until this question has at least one.',
    );
  }
  const blankCases = (f: QuestionForm) =>
    f.testCases.flatMap((c, i) => (normalizeOutput(c.expectedOutput) === '' ? [i + 1] : []));
  const blank = blankCases(form);
  // Someone who saved it like this before does not need to be asked at every later edit.
  if (blank.length > 0 && String(blank) !== String(initial.type === 'coding' ? blankCases(initial) : [])) {
    warnings.push(
      `${blank.length === 1 ? 'Test case' : 'Test cases'} ${listOf(blank)} ${
        blank.length === 1 ? 'has' : 'have'
      } no expected output. Only a program that prints nothing will pass.`,
    );
  }
  return warnings;
}

/** [1, 2, 5] → "1, 2 and 5" */
export function listOf(items: readonly (string | number)[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

// ───────────────────────────── Scores ─────────────────────────────

/** Whether saving `next` over `before` can change the marks of candidates who already submitted. */
export function changesScores(before: Question, next: QuestionInput): boolean {
  if (before.type !== next.type || before.marks !== next.marks) return true;
  if (before.type === 'mcq' && next.type === 'mcq') {
    const correct = next.correctOptionIndexes.map((i) => next.options[i]?.id);
    return (
      before.negativeMarks !== (next.negativeMarks ?? 0) ||
      correct.length !== before.config.correctOptionIds.length ||
      correct.some((id) => id === undefined || !before.config.correctOptionIds.includes(id))
    );
  }
  if (before.type === 'coding' && next.type === 'coding') {
    const now = next.testCases;
    return (
      before.config.timeLimitMs !== next.timeLimitMs ||
      // Code equal to the starter code counts as unanswered.
      before.config.starterCode.trim() !== (next.starterCode ?? '').trim() ||
      before.testCases.length !== now.length ||
      before.testCases.some((c, i) => {
        const other = now[i]!;
        return (
          c.input !== other.input ||
          normalizeOutput(c.expectedOutput) !== normalizeOutput(other.expectedOutput) ||
          c.weight !== (other.weight ?? 1)
        );
      })
    );
  }
  return false;
}

// ───────────────────────────── Describing questions ─────────────────────────────

/** A stored question in the shape used by the importer, so both can be previewed the same way. */
export function toQuestionInput(question: Question): QuestionInput {
  const base = {
    title: question.title,
    body: question.body,
    section: question.section,
    marks: question.marks,
    difficulty: question.difficulty,
    explanation: question.explanation,
  };
  switch (question.type) {
    case 'mcq': {
      const { options, correctOptionIds, multiSelect } = question.config;
      return {
        ...base,
        type: 'mcq',
        negativeMarks: question.negativeMarks,
        options,
        correctOptionIndexes: options.flatMap((o, i) => (correctOptionIds.includes(o.id) ? [i] : [])),
        multiSelect,
      };
    }
    case 'subjective':
      return { ...base, type: 'subjective', ...question.config };
    case 'coding':
      return { ...base, type: 'coding', ...question.config, testCases: question.testCases };
  }
}

/** The title, or the first line of the text without its Markdown marks. */
export function questionLabel(question: { title?: string; body: string }): string {
  if (question.title?.trim()) return question.title.trim();
  const line = question.body.split('\n').find((l) => /[\p{L}\p{N}]/u.test(l) && !l.startsWith('```')) ?? '';
  const plain = line
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    // Only around a word: in "2 * 3 * 4" the asterisks mean something.
    .replace(/(^|[^\w*])([*_])(\S|\S.*?\S)\2(?![\w*])/g, '$1$3')
    .trim();
  return plain || 'Untitled question';
}

/** One line of facts for lists: "Several answers · 5 options". */
export function questionFacts(question: QuestionInput): string {
  switch (question.type) {
    case 'mcq': {
      const several = question.multiSelect || question.correctOptionIndexes.length > 1;
      return `${several ? 'Several answers' : 'One answer'} · ${plural(question.options.length, 'option')}`;
    }
    case 'subjective':
      return question.maxWords ? `Up to ${plural(question.maxWords, 'word')}` : 'No word limit';
    case 'coding': {
      const { testCases } = question;
      if (testCases.length === 0) return 'No test cases';
      const samples = testCases.filter((c) => c.isSample).length;
      return `${formatNumber(samples)} sample, ${formatNumber(testCases.length - samples)} hidden ${
        testCases.length === 1 ? 'test case' : 'test cases'
      }`;
    }
  }
}

export interface TypeTotals {
  count: number;
  marks: number;
}

export function totalsByType(
  questions: readonly { type: QuestionType; marks: number }[],
): Record<QuestionType | 'all', TypeTotals> {
  const totals = {
    all: { count: 0, marks: 0 },
    mcq: { count: 0, marks: 0 },
    subjective: { count: 0, marks: 0 },
    coding: { count: 0, marks: 0 },
  };
  for (const { type, marks } of questions) {
    for (const total of [totals.all, totals[type]]) {
      total.count += 1;
      total.marks = round2(total.marks + marks);
    }
  }
  return totals;
}

/** "2 marks", "1 mark", "0.5 marks" */
export const marksText = (marks: number) => `${formatScore(marks)} ${marks === 1 ? 'mark' : 'marks'}`;

export function sectionNames(questions: readonly { section?: string }[]): string[] {
  return [...new Set(questions.map((q) => q.section ?? '').filter(Boolean))];
}
