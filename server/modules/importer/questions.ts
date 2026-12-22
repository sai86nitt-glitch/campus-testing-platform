/**
 * Question bulk-upload format (docs/SPEC.md §5 "Bulk upload format"): template, parser and export.
 * Pure functions over file bytes and DTOs — no database access.
 */
import { LIMITS, PYTHON, type Difficulty } from '../../../shared/constants';
import { questionInputSchema } from '../../../shared/schemas';
import type {
  CodingQuestionInput,
  ImportedQuestion,
  McqQuestionInput,
  QuestionImportPreview,
  QuestionInput,
  SubjectiveQuestionInput,
  TestCaseInput,
} from '../../../shared/types';
import { cleanKey, codeWarnings, columnLetter, excerpt, isBlank } from './cells';
import {
  DEFAULT_MCQ_MARKS,
  NO_OUTPUT,
  OPTION_LETTERS,
  QUESTION_SHEET_TYPES,
  QUESTION_SHEETS,
  questionSheetTypeOf,
  type QuestionSheetType,
} from './columns';
import { parseCorrectAnswer } from './correct-answer';
import { openSource, type SourceSheet } from './source';
import {
  countWithinBytes,
  describeColumns,
  findHeader,
  isDocumentationSheet,
  IssueList,
  readTable,
  RowReader,
  type HeaderMatch,
  type Table,
} from './table';
import type { UploadedFile } from './upload';

export { buildQuestionsExport, buildQuestionTemplate } from './question-workbook';

/** Rows read per sheet. More could never be imported, whatever their content. */
const MAX_ROWS: Record<QuestionSheetType, number> = {
  mcq: LIMITS.maxQuestionsPerImport,
  subjective: LIMITS.maxQuestionsPerImport,
  coding: LIMITS.maxQuestionsPerImport,
  testcases: LIMITS.maxQuestionsPerImport * LIMITS.maxTestCases,
};

interface Draft extends ImportedQuestion {
  /** Value of the optional Order column. */
  order: number | null;
}

export interface ParseQuestionOptions {
  /** Size budget of the import request that will carry the preview back (default: the bulk-import limit). */
  maxBodyBytes?: number;
}

/** Parses and validates an uploaded .xlsx (all types) or .csv (MCQ only). Never throws for bad content. */
export async function parseQuestionFile(
  file: UploadedFile,
  options: ParseQuestionOptions = {},
): Promise<QuestionImportPreview> {
  const issues = new IssueList();
  const source = await openSource(file);
  if (!source.ok) {
    issues.error('', null, null, source.problem);
    return preview(file.name, [], issues);
  }
  for (const warning of source.warnings) issues.warn('', null, null, warning);

  const tables =
    file.kind === 'csv' ? readCsvTable(source.sheets[0]!, issues) : readWorkbookTables(source.sheets, issues);
  const drafts: Draft[] = [];
  for (const table of tables.filter((t) => t.def === QUESTION_SHEETS.mcq))
    readRows(table, issues, drafts, readMcq);
  for (const table of tables.filter((t) => t.def === QUESTION_SHEETS.subjective)) {
    readRows(table, issues, drafts, readSubjective);
  }
  readCoding(tables, issues, drafts);

  const questions = finish(drafts, issues, options.maxBodyBytes ?? LIMITS.adminBulkJsonBodyMaxBytes);
  reportExamplesAndEmptiness(tables, questions, issues);
  return preview(file.name, questions, issues);
}

function preview(fileName: string, questions: ImportedQuestion[], issues: IssueList): QuestionImportPreview {
  const count = (type: QuestionInput['type']) => questions.filter((q) => q.question.type === type).length;
  return {
    fileName,
    questions,
    ...issues.summary(),
    counts: {
      mcq: count('mcq'),
      subjective: count('subjective'),
      coding: count('coding'),
      total: questions.length,
    },
  };
}

// ───────────────────────────── finding the tables ─────────────────────────────

/** Order in which an unnamed sheet's headers are tried: the most specific set of required columns first. */
const GUESS_ORDER: QuestionSheetType[] = ['mcq', 'coding', 'subjective', 'testcases'];

function findQuestionHeader(type: QuestionSheetType, sheet: SourceSheet): HeaderMatch | null {
  const keyColumn = QUESTION_SHEETS[type].columns[0]!.key;
  return findHeader(
    QUESTION_SHEETS[type],
    sheet,
    ({ columns }) => columns.has(keyColumn) || columns.size >= 2,
  );
}

/** Recognises a data sheet by its headers when its name does not tell (for example "Sheet1"). */
function guessSheet(sheet: SourceSheet): { type: QuestionSheetType; header: HeaderMatch } | null {
  for (const type of GUESS_ORDER) {
    const def = QUESTION_SHEETS[type];
    const header = findHeader(
      def,
      sheet,
      ({ columns }) =>
        def.columns.every((c) => !c.required || columns.has(c.key)) &&
        // A lone Ref column is too weak a signal for a test-case sheet.
        (type !== 'testcases' || columns.has('input') || columns.has('expected')),
    );
    if (header) return { type, header };
  }
  return null;
}

function readWorkbookTables(sheets: SourceSheet[], issues: IssueList): Table[] {
  const tables: Table[] = [];
  const unrecognised: string[] = [];
  let recognised = false;
  for (const sheet of sheets) {
    const named = questionSheetTypeOf(sheet.name);
    if (sheet.rows.length === 0) {
      // An empty MCQ sheet is fine: that question type is simply not used.
      recognised ||= named !== null;
      continue;
    }
    if (isDocumentationSheet(sheet.name)) continue;
    if (sheet.hidden) {
      issues.warn(
        sheet.name,
        null,
        null,
        `The sheet "${sheet.name}" is hidden and was ignored. Unhide it if it contains questions.`,
      );
      continue;
    }
    const found = named ? { type: named, header: findQuestionHeader(named, sheet) } : guessSheet(sheet);
    if (!found) {
      unrecognised.push(sheet.name);
      continue;
    }
    recognised = true;
    const def = QUESTION_SHEETS[found.type];
    if (!found.header) {
      issues.error(
        sheet.name,
        null,
        null,
        `The header row was not found in the sheet "${sheet.name}". Row 1 must contain the column names: ${describeColumns(def)}.`,
      );
      continue;
    }
    if (!named) {
      issues.warn(
        sheet.name,
        null,
        null,
        `The sheet "${sheet.name}" was read as a "${def.name}" sheet because of its column headers. Rename it to "${def.name}" to avoid this message.`,
      );
    }
    const table = readTable(def, sheet, found.header, MAX_ROWS[found.type], issues);
    if (table) tables.push(table);
  }
  if (!recognised) {
    const names = QUESTION_SHEET_TYPES.map((type) => `"${QUESTION_SHEETS[type].name}"`).join(', ');
    issues.error(
      '',
      null,
      null,
      `No question sheets were found in this workbook. It needs sheets named ${names} (only the ones you use) with the column names of the template in row 1. Sheets found: ${sheets.map((s) => `"${excerpt(s.name)}"`).join(', ') || 'none'}. Download the question template and copy your questions into it.`,
    );
  } else {
    for (const name of unrecognised) {
      issues.warn(
        name,
        null,
        null,
        `The sheet "${name}" does not look like a question sheet and was ignored.`,
      );
    }
  }
  return tables;
}

function readCsvTable(sheet: SourceSheet, issues: IssueList): Table[] {
  if (sheet.rows.length === 0) return [];
  const def = QUESTION_SHEETS.mcq;
  const header = findQuestionHeader('mcq', sheet);
  if (!header) {
    issues.error(
      sheet.name,
      sheet.rows[0]!.rowNumber,
      null,
      `The first row of a CSV file must contain the MCQ column names: ${describeColumns(def)}. A CSV file can only hold MCQs, so use the Excel template for other question types.`,
    );
    return [];
  }
  const table = readTable(def, sheet, header, MAX_ROWS.mcq, issues);
  return table ? [table] : [];
}

// ───────────────────────────── rows ─────────────────────────────

/** Reads every row; a row with any error contributes no question. */
function readRows<Q extends QuestionInput>(
  table: Table,
  issues: IssueList,
  drafts: Draft[],
  read: (reader: RowReader) => Q,
): void {
  for (const row of table.rows) {
    const reader = new RowReader(table, row, issues);
    const question = read(reader);
    const order = readOrder(reader);
    if (!reader.failed) {
      drafts.push({ source: { sheet: table.sheet, row: row.rowNumber }, question, order });
    }
  }
}

const readOrder = (r: RowReader) => r.number('order', {});

const DIFFICULTY_WORDS: Record<string, Difficulty> = { easy: 'easy', medium: 'medium', hard: 'hard' };

function readCommon(r: RowReader) {
  return {
    section: r.text('section', 'line', { maxChars: LIMITS.sectionMaxChars }),
    difficulty: r.choice('difficulty', DIFFICULTY_WORDS),
    explanation: r.text('explanation', 'text', { maxChars: LIMITS.explanationMaxChars }),
  };
}

const readTitle = (r: RowReader, required: boolean) =>
  r.text('title', 'line', { required, maxChars: LIMITS.questionTitleMaxChars });

const readBody = (r: RowReader, key: string) =>
  r.text(key, 'text', { required: true, maxChars: LIMITS.questionBodyMaxChars });

/** Null when empty or invalid. An invalid cell drops the row, so the readers below may then use any number. */
const readMarks = (r: RowReader, required: boolean) =>
  r.number('marks', { required, above: 0, max: LIMITS.maxMarks, decimals: 2 });

function readMcq(r: RowReader): McqQuestionInput {
  const body = readBody(r, 'question');
  const options: Record<string, string> = {};
  OPTION_LETTERS.forEach((letter, i) => {
    options[letter] = r.text(`option${letter}`, 'text', {
      required: i < LIMITS.minOptions,
      maxChars: LIMITS.optionMaxChars,
    });
  });
  const filled = OPTION_LETTERS.filter((letter) => options[letter]);
  const last = filled.at(-1);
  for (const letter of OPTION_LETTERS.slice(LIMITS.minOptions)) {
    if (last && letter < last && !options[letter]) {
      r.error(
        `option${letter}`,
        `Option ${letter} is empty but Option ${last} is filled. Fill the options from left to right without gaps.`,
      );
    }
  }
  filled.forEach((letter, i) => {
    const earlier = filled.slice(0, i);
    const same = earlier.find((other) => options[other] === options[letter]);
    const similar = earlier.find((other) => looseText(options[other]!) === looseText(options[letter]!));
    if (same) {
      r.error(
        `option${letter}`,
        `Option ${letter} has the same text as Option ${same} ("${excerpt(options[letter]!)}"). Options must be different from each other.`,
      );
    } else if (similar) {
      r.warn(
        `option${letter}`,
        `Option ${letter} differs from Option ${similar} only in capital letters or spacing ("${excerpt(options[letter]!)}").`,
      );
    }
  });

  const letters = readCorrectLetters(r, options);
  if (letters.length > 1 && letters.length === filled.length) {
    r.warn('correct', 'Every option is marked as correct.');
  }
  const wantsMulti = r.choice('multiSelect', {
    yes: true,
    y: true,
    true: true,
    no: false,
    n: false,
    false: false,
  });
  if (wantsMulti === false && letters.length > 1) {
    r.error('multiSelect', 'Multi Select cannot be No for a question with several correct answers.');
  }

  const marks = readMarks(r, false) ?? (isBlank(r.cell('marks')) ? DEFAULT_MCQ_MARKS : null);
  let negativeMarks =
    r.number('negativeMarks', { min: -LIMITS.maxMarks, max: LIMITS.maxMarks, decimals: 2 }) ?? 0;
  if (negativeMarks < 0) {
    negativeMarks = -negativeMarks;
    r.warn(
      'negativeMarks',
      `Negative Marks was typed as -${negativeMarks} and is read as a deduction of ${negativeMarks}. Type it as a positive number.`,
    );
  }
  if (marks !== null && negativeMarks > marks) {
    r.error('negativeMarks', `Negative Marks (${negativeMarks}) cannot be more than Marks (${marks}).`);
  }
  return {
    type: 'mcq',
    ...readCommon(r),
    title: readTitle(r, false),
    body,
    marks: marks ?? 0,
    negativeMarks,
    options: filled.map((letter) => ({ text: options[letter]! })),
    correctOptionIndexes: letters.map((letter) => filled.findIndex((f) => f === letter)),
    multiSelect: letters.length > 1 || wantsMulti === true,
  };
}

const looseText = (s: string) => s.replace(/\s+/g, ' ').toLowerCase();

function readCorrectLetters(r: RowReader, options: Record<string, string>): string[] {
  const cellText = r.text('correct', 'line', { required: true });
  if (!cellText) return [];
  const answer = parseCorrectAnswer(cellText, options);
  if (!answer.ok) {
    r.error('correct', answer.message);
    return [];
  }
  for (const warning of answer.warnings) r.warn('correct', warning);
  return answer.letters;
}

function readSubjective(r: RowReader): SubjectiveQuestionInput {
  return {
    type: 'subjective',
    body: readBody(r, 'question'),
    marks: readMarks(r, true) ?? 0,
    maxWords: r.number('wordLimit', { integer: true, min: 1, max: LIMITS.maxWordLimit }),
    modelAnswer: r.text('modelAnswer', 'text', { maxChars: LIMITS.modelAnswerMaxChars }),
    ...readCommon(r),
    title: readTitle(r, false),
  };
}

// ───────────────────────────── coding questions and their test cases ─────────────────────────────

interface CodingEntry {
  ref: string;
  sheet: string;
  row: number;
  /** Null when the row has errors. */
  question: CodingQuestionInput | null;
  order: number | null;
  hasSolution: boolean;
  /** Test-case rows that name this Ref, including the ones with errors. */
  caseCount: number;
  testCases: TestCaseInput[];
  missingExpectedOutputs: number[];
  /** Why the question must be left out although its own row is fine. */
  rejection: string | null;
}

/** Refs are matched without regard to case. */
const refKey = (ref: string) => ref.toUpperCase();
const readRef = (r: RowReader) => cleanKey(r.text('ref', 'line', { required: true, maxChars: 30 }));

function readCoding(tables: Table[], issues: IssueList, drafts: Draft[]): void {
  const entries = new Map<string, CodingEntry>();
  for (const table of tables.filter((t) => t.def === QUESTION_SHEETS.coding)) {
    for (const row of table.rows) readCodingRow(table, new RowReader(table, row, issues), entries);
  }
  const caseTables = tables.filter((t) => t.def === QUESTION_SHEETS.testcases);
  for (const table of caseTables) {
    for (const row of table.rows) readTestCaseRow(table, new RowReader(table, row, issues), entries);
    warnAboutNumberCells(table, issues);
  }

  for (const entry of entries.values()) {
    const { ref, sheet, row, question } = entry;
    if (entry.caseCount === 0 && !entry.rejection) {
      const hint = caseTables.length === 0 ? ' (there is no such sheet in this file)' : '';
      issues.error(
        sheet,
        row,
        'Ref',
        `This coding question has no test cases. Add at least one row with the Ref "${ref}" to the "${QUESTION_SHEETS.testcases.name}" sheet${hint}.`,
      );
      continue;
    }
    if (!question) continue;
    if (entry.rejection) {
      issues.warn(sheet, row, 'Ref', `Question "${ref}" was left out because ${entry.rejection}.`);
      continue;
    }
    if (!entry.testCases.some((t) => t.isSample)) {
      issues.warn(
        sheet,
        row,
        'Ref',
        'This coding question has no Sample test case, so candidates see no example and cannot check their code before submitting.',
      );
    }
    drafts.push({
      source: { sheet, row, ref },
      question: { ...question, testCases: entry.testCases },
      ...(entry.missingExpectedOutputs.length > 0
        ? { missingExpectedOutputs: entry.missingExpectedOutputs }
        : {}),
      order: entry.order,
    });
  }
}

function readCodingRow(table: Table, r: RowReader, entries: Map<string, CodingEntry>): void {
  const ref = readRef(r);
  const code = (key: string, label: string) => {
    const text = r.text(key, 'code', { maxBytes: LIMITS.codeMaxBytes });
    for (const warning of codeWarnings(text)) r.warn(key, `${label} ${warning}.`);
    return text;
  };
  const question: CodingQuestionInput = {
    type: 'coding',
    title: readTitle(r, true),
    body: readBody(r, 'statement'),
    marks: readMarks(r, true) ?? 0,
    starterCode: code('starterCode', 'Starter Code'),
    referenceSolution: code('referenceSolution', 'Reference Solution'),
    timeLimitMs: Math.round(
      (r.number('timeLimit', {
        min: PYTHON.minTimeLimitMs / 1000,
        max: PYTHON.maxTimeLimitMs / 1000,
        decimals: 3,
      }) ?? PYTHON.defaultTimeLimitMs / 1000) * 1000,
    ),
    ...readCommon(r),
    testCases: [],
  };
  const order = readOrder(r);
  if (!ref) return;

  const earlier = entries.get(refKey(ref));
  if (earlier) {
    const where = earlier.sheet === table.sheet ? '' : ` of the sheet "${earlier.sheet}"`;
    r.error(
      'ref',
      `Ref "${ref}" is already used in row ${earlier.row}${where}. Every coding question needs its own Ref.`,
    );
    // Its test cases cannot be told apart from those of the second question.
    earlier.rejection ??= `row ${r.rowNumber} uses the same Ref, so it is not clear which test cases belong to it`;
    return;
  }
  entries.set(refKey(ref), {
    ref,
    sheet: table.sheet,
    row: r.rowNumber,
    question: r.failed ? null : question,
    order,
    hasSolution: !isBlank(r.cell('referenceSolution')),
    caseCount: 0,
    testCases: [],
    missingExpectedOutputs: [],
    rejection: null,
  });
}

/** As in testCaseInputSchema (shared/schemas.ts), which has no named constant for it. */
const MAX_WEIGHT = 1000;

const VISIBILITY_WORDS: Record<string, 'sample' | 'hidden'> = {
  sample: 'sample',
  public: 'sample',
  visible: 'sample',
  example: 'sample',
  hidden: 'hidden',
  private: 'hidden',
  secret: 'hidden',
};

function readTestCaseRow(table: Table, r: RowReader, entries: Map<string, CodingEntry>): void {
  const ref = readRef(r);
  const entry = entries.get(refKey(ref));
  if (ref && !entry) {
    const known = [...entries.values()].map((e) => e.ref);
    const hint =
      known.length > 0
        ? `Refs in use: ${known.slice(0, 8).join(', ')}${known.length > 8 ? ', …' : ''}`
        : 'there are no coding questions in this file';
    r.error(
      'ref',
      `Ref "${ref}" does not match any question in the "${QUESTION_SHEETS.coding.name}" sheet (${hint}).`,
    );
  }
  if (entry) {
    entry.caseCount += 1;
    if (entry.caseCount > LIMITS.maxTestCases) {
      // One message is enough, however many rows follow.
      if (entry.caseCount === LIMITS.maxTestCases + 1) {
        r.error(
          'ref',
          `Question "${entry.ref}" has more than ${LIMITS.maxTestCases} test cases, which is the limit. Delete the extra rows.`,
        );
        entry.rejection ??= 'it has too many test cases';
      }
      return;
    }
  }

  const input = r.text('input', 'stdin', { maxChars: LIMITS.testCaseInputMaxChars });
  const typedOutput = r.text('expected', 'expected', { maxChars: LIMITS.testCaseOutputMaxChars });
  const noOutput = cleanKey(typedOutput.slice(0, 100)).toLowerCase() === NO_OUTPUT;
  const missing = typedOutput.trim() === '' && r.cell('expected').kind !== 'error';
  if (missing && entry && !entry.hasSolution) {
    r.error(
      'expected',
      `Expected Output is required because question "${entry.ref}" has no Reference Solution to generate it from. If a correct program prints nothing, type ${NO_OUTPUT}.`,
    );
  }
  const visibility = r.choice('visibility', VISIBILITY_WORDS);
  const weight = r.number('weight', { above: 0, max: MAX_WEIGHT }) ?? 1;
  if (!entry) return;
  if (r.failed) {
    entry.rejection ??= `row ${r.rowNumber} of the sheet "${table.sheet}" has an error`;
    return;
  }
  if (missing) entry.missingExpectedOutputs.push(entry.testCases.length);
  entry.testCases.push({
    input,
    expectedOutput: missing || noOutput ? '' : typedOutput,
    isSample: visibility === 'sample',
    weight,
  });
}

/** Excel drops the exact characters of numbers typed into General cells (3.50 → 3.5, 007 → 7). */
function warnAboutNumberCells(table: Table, issues: IssueList): void {
  for (const key of ['input', 'expected']) {
    const column = table.columns.get(key);
    if (column === undefined) continue;
    const { header } = table.def.columns.find((c) => c.key === key)!;
    const cells = table.rows
      .map((row) => ({ row: row.rowNumber, cell: row.cell(column) }))
      .filter(({ cell }) => cell.kind === 'number')
      .map(({ row, cell }) => `${columnLetter(column)}${row} = ${cell.text}`);
    if (cells.length === 0) continue;
    issues.warn(
      table.sheet,
      null,
      header,
      `${cells.length === 1 ? 'One cell holds a number' : `${cells.length} cells hold numbers`} instead of text (${cells.slice(0, 3).join(', ')}${cells.length > 3 ? ', …' : ''}) and ${cells.length === 1 ? 'is' : 'are'} read as shown here. If the exact characters matter (3.50, 007), format the column as Text and type them again.`,
    );
  }
}

// ───────────────────────────── final checks ─────────────────────────────

/** Orders the questions, reports duplicates and keeps only what the bulk endpoint will accept. */
function finish(drafts: Draft[], issues: IssueList, maxBodyBytes: number): ImportedQuestion[] {
  const valid: ImportedQuestion[] = [];
  const firstByText = new Map<string, ImportedQuestion['source']>();
  const inOrder = drafts.toSorted((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || 0);
  for (const { order: _order, ...imported } of inOrder) {
    const { source, question } = imported;
    // The rows were checked field by field above. This makes sure that whatever the preview offers is
    // accepted unchanged when the console posts it back, even if the contract gains a rule.
    const checked = questionInputSchema.safeParse(question);
    if (!checked.success) {
      const problem = checked.error.issues[0]!;
      const field = problem.path.join('.');
      issues.error(
        source.sheet,
        source.row,
        null,
        `This question is not valid: ${problem.message} (${field}).`,
      );
      continue;
    }
    const text = `${question.type} ${looseText(question.body)}`;
    const first = firstByText.get(text);
    if (first) {
      const where = first.sheet === source.sheet ? '' : ` of the sheet "${first.sheet}"`;
      issues.warn(
        source.sheet,
        source.row,
        question.type === 'coding' ? 'Problem Statement' : 'Question',
        `This question has the same text as row ${first.row}${where} ("${excerpt(question.body)}").`,
      );
    } else {
      firstByText.set(text, source);
    }
    valid.push({ ...imported, question: checked.data });
  }

  // Leave room for the rest of the request body and for outputs generated from reference solutions.
  const sendable = countWithinBytes(
    valid.map((q) => q.question),
    maxBodyBytes * 0.9,
  );
  const kept = Math.min(sendable, LIMITS.maxQuestionsPerImport);
  const next = valid[kept];
  if (next) {
    const reason =
      sendable < LIMITS.maxQuestionsPerImport
        ? 'The questions in this file are too large to import together'
        : `A file can hold at most ${LIMITS.maxQuestionsPerImport} questions`;
    issues.error(
      next.source.sheet,
      next.source.row,
      null,
      `${reason}. ${valid.length - kept === 1 ? 'This question was' : `This question and the ${valid.length - kept - 1} after it were`} left out. Put them in a second file.`,
    );
  }
  return valid.slice(0, kept);
}

function reportExamplesAndEmptiness(tables: Table[], questions: ImportedQuestion[], issues: IssueList): void {
  const withExamples = tables.filter((t) => t.skippedExamples > 0);
  if (questions.length === 0 && issues.errorCount === 0) {
    if (withExamples.length > 0) {
      // The untouched template is a normal thing to try, not a broken file.
      issues.warn(
        '',
        null,
        null,
        'This file only contains the example rows of the template, which are ignored. Add your own questions below the examples and upload it again.',
      );
    } else {
      issues.error(
        '',
        null,
        null,
        'No questions were found. Add at least one below the header row and upload the file again.',
      );
    }
    return;
  }
  for (const table of withExamples) {
    const n = table.skippedExamples;
    issues.warn(
      table.sheet,
      null,
      null,
      `${n === 1 ? 'One example row was' : `${n} example rows were`} skipped.`,
    );
  }
}
