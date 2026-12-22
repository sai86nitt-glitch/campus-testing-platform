/** Writes question workbooks: the template to fill in, and a test's questions in the same format. */
import type ExcelJS from 'exceljs';
import { LIMITS, PYTHON } from '../../../shared/constants';
import { normalizeOutput } from '../../../shared/scoring';
import type { Question } from '../../../shared/types';
import {
  EXAMPLE_MARKER,
  EXAMPLE_REF_PREFIX,
  NO_OUTPUT,
  OPTION_LETTERS,
  QUESTION_SHEET_TYPES,
  QUESTION_SHEETS,
  type QuestionSheetType,
} from './columns';
import { columnLetter } from './cells';
import {
  addDataSheet,
  addValidation,
  DocumentationSheet,
  isTooLongForCell,
  newWorkbook,
  toBuffer,
  type RowValues,
} from './styles';
import type { ColumnDef } from './table';

type SheetRows = Record<QuestionSheetType, RowValues[]>;

const count = (n: number) => n.toLocaleString('en-US');

/** The downloadable template: Instructions sheet + MCQ / Subjective / Coding / Coding Test Cases with examples. */
export async function buildQuestionTemplate(): Promise<Buffer> {
  const workbook = newWorkbook();
  const doc = new DocumentationSheet(workbook, 'Instructions');
  doc
    .title('Question upload template')
    .text(
      'Fill in the sheets of this workbook, then upload it in the admin console: open the test and choose Questions > Import from Excel. You see a preview with any problems listed row by row before anything is saved.',
    );
  writeInstructions(
    doc,
    `The coloured rows that start with ${EXAMPLE_MARKER} (or whose Ref starts with ${EXAMPLE_REF_PREFIX}) are examples. They are ignored when you upload the file, so you can keep them or delete them. Do not start your own questions with ${EXAMPLE_MARKER}.`,
  );
  addQuestionSheets(workbook, EXAMPLES, true);
  return toBuffer(workbook);
}

/** Writes questions in the template's format so the file can be edited and re-imported (round trip). */
export async function buildQuestionsExport(
  questions: Question[],
  meta: { testTitle: string },
): Promise<Buffer> {
  const rows = toRows(questions);
  const workbook = newWorkbook();
  const doc = new DocumentationSheet(workbook, 'Instructions');
  doc
    .title(`Questions of "${meta.testTitle}"`)
    .important(
      'This file contains the correct answers and the hidden test cases. Do not share it with candidates.',
    )
    .text(
      'Edit the sheets of this workbook, then upload it in the admin console: open a test and choose Questions > Import from Excel. You see a preview with any problems listed row by row before anything is saved.',
    );
  const cut = tooLongCells(rows);
  if (cut.length > 0) {
    doc.important(
      `An Excel cell holds at most 32,767 characters, so these cells were cut off: ${cut.slice(0, 20).join(', ')}${cut.length > 20 ? ` and ${cut.length - 20} more` : ''}. Their questions cannot be imported from this file. Edit them in the admin console instead.`,
    );
  }
  writeInstructions(doc, 'Every row below the header is one question (or one test case) of the test.');
  addQuestionSheets(workbook, rows, false);
  return toBuffer(workbook);
}

// ───────────────────────────── sheets ─────────────────────────────

/** Drop-downs and number checks reach a little beyond the import limit, for rows with examples or mistakes. */
const lastValidatedRow = (type: QuestionSheetType) =>
  type === 'testcases' ? LIMITS.maxQuestionsPerImport * 4 : LIMITS.maxQuestionsPerImport + 100;

/** The columns to write: the template's, plus extra ones that some row has a value for. */
function columnsFor(type: QuestionSheetType, rows: RowValues[]): ColumnDef[] {
  return QUESTION_SHEETS[type].columns.filter(
    (c) => !c.extra || rows.some((row) => row[c.key] !== undefined),
  );
}

function addQuestionSheets(workbook: ExcelJS.Workbook, rows: SheetRows, examples: boolean): void {
  for (const type of QUESTION_SHEET_TYPES) {
    const columns = columnsFor(type, rows[type]);
    const ws = addDataSheet(workbook, {
      def: QUESTION_SHEETS[type],
      columns,
      rows: rows[type],
      examples,
      freezeFirstColumn: columns[0]!.key === 'ref',
      ...(examples ? {} : { maxRowHeight: 240 }),
    });
    const lastRow = Math.max(lastValidatedRow(type), rows[type].length + 100);
    columns.forEach((column, i) => {
      const rule = validationFor(column);
      if (rule) addValidation(ws, i + 1, lastRow, rule);
    });
  }
}

function validationFor(column: ColumnDef): ExcelJS.DataValidation | null {
  if (column.choices) {
    return {
      type: 'list',
      formulae: [`"${column.choices.join(',')}"`],
      errorTitle: column.header,
      error: `Choose one of: ${column.choices.join(', ')}.`,
    };
  }
  const number = (
    type: 'decimal' | 'whole',
    operator: ExcelJS.DataValidationOperator,
    formulae: number[],
    error: string,
  ): ExcelJS.DataValidation => ({ type, operator, formulae, errorTitle: column.header, error });
  const minSeconds = PYTHON.minTimeLimitMs / 1000;
  const maxSeconds = PYTHON.maxTimeLimitMs / 1000;
  switch (column.key) {
    case 'marks':
    case 'weight':
      return number('decimal', 'greaterThan', [0], `${column.header} must be a number greater than 0.`);
    case 'negativeMarks':
      return number('decimal', 'greaterThanOrEqual', [0], 'Type 0 or a positive number such as 0.25.');
    case 'timeLimit':
      return number(
        'decimal',
        'between',
        [minSeconds, maxSeconds],
        `Type a number of seconds from ${minSeconds} to ${maxSeconds}.`,
      );
    case 'wordLimit':
      return number(
        'whole',
        'between',
        [1, LIMITS.maxWordLimit],
        `Type a whole number from 1 to ${count(LIMITS.maxWordLimit)}.`,
      );
    default:
      return null;
  }
}

// ───────────────────────────── questions → rows ─────────────────────────────

const optional = (text: string) => (text === '' ? undefined : text);

/** A stored question that starts like an example row would be skipped on import; "\[" looks the same in Markdown. */
const escapeExample = (body: string) => body.replace(/^\[(?=\s*example\s*\])/i, '\\[');

function toRows(questions: Question[]): SheetRows {
  const rows: SheetRows = { mcq: [], subjective: [], coding: [], testcases: [] };
  const types = questions.map((q) => QUESTION_SHEET_TYPES.indexOf(q.type));
  // Without the Order column, an import reads the questions sheet by sheet.
  const mixed = types.some((type, i) => i > 0 && type < types[i - 1]!);

  questions.forEach((q, i) => {
    const common = {
      marks: q.marks,
      section: q.section,
      difficulty: q.difficulty ? q.difficulty.charAt(0).toUpperCase() + q.difficulty.slice(1) : '',
      explanation: optional(q.explanation),
      title: optional(q.title),
      order: mixed ? i + 1 : undefined,
    };
    switch (q.type) {
      case 'mcq': {
        const { options, correctOptionIds, multiSelect } = q.config;
        const correct = OPTION_LETTERS.filter(
          (_, n) => options[n] && correctOptionIds.includes(options[n].id),
        );
        rows.mcq.push({
          ...common,
          question: escapeExample(q.body),
          ...Object.fromEntries(options.map((option, n) => [`option${OPTION_LETTERS[n]}`, option.text])),
          correct: correct.join(','),
          negativeMarks: q.negativeMarks,
          multiSelect: multiSelect && correct.length < 2 ? 'Yes' : undefined,
        });
        break;
      }
      case 'subjective':
        rows.subjective.push({
          ...common,
          question: escapeExample(q.body),
          wordLimit: q.config.maxWords ?? undefined,
          modelAnswer: q.config.modelAnswer,
        });
        break;
      case 'coding': {
        const ref = `C${rows.coding.length + 1}`;
        rows.coding.push({
          ...common,
          ref,
          statement: q.body,
          starterCode: q.config.starterCode,
          referenceSolution: q.config.referenceSolution,
          timeLimit: q.config.timeLimitMs / 1000,
        });
        for (const testCase of q.testCases) {
          rows.testcases.push({
            ref,
            input: testCase.input,
            expected: normalizeOutput(testCase.expectedOutput) === '' ? NO_OUTPUT : testCase.expectedOutput,
            visibility: testCase.isSample ? 'Sample' : 'Hidden',
            weight: testCase.weight,
          });
        }
        break;
      }
    }
  });
  return rows;
}

/** "Coding F2" style names of the cells whose text does not fit. */
function tooLongCells(rows: SheetRows): string[] {
  return QUESTION_SHEET_TYPES.flatMap((type) => {
    const columns = columnsFor(type, rows[type]);
    return rows[type].flatMap((row, r) =>
      columns.flatMap((column, c) => {
        const value = row[column.key];
        return typeof value === 'string' && isTooLongForCell(value)
          ? [`${QUESTION_SHEETS[type].name} ${columnLetter(c + 1)}${r + 2}`]
          : [];
      }),
    );
  });
}

// ───────────────────────────── instructions ─────────────────────────────

const FENCE = '```';

function writeInstructions(doc: DocumentationSheet, aboutRows: string): void {
  const kilobytes = count(LIMITS.codeMaxBytes / 1024);
  doc
    .heading('How to use this file')
    .text(
      '1. Use one sheet per question type: "MCQ", "Subjective" and "Coding" (with "Coding Test Cases"). Leave a sheet empty or delete it if you do not need that type.',
      '2. Enter one question per row, below the header row. Do not rename, merge or delete the header cells in row 1. Columns marked with * are required. Columns may be in any order.',
    )
    .important(`3. ${aboutRows}`)
    .text(
      '4. To start a new line inside a cell, press Alt+Enter (Windows) or Control+Option+Return (Mac).',
      '5. Point at a header cell (small red triangle) to see what the column expects.',
      `6. Save the file as "Excel Workbook (*.xlsx)". Old .xls files, files with a password and files larger than ${LIMITS.uploadMaxBytes / 1024 / 1024} MB cannot be uploaded.`,
    )

    .heading('Formatting questions (Markdown)')
    .text('Question text, problem statements, options, explanations and model answers support Markdown:')
    .code('**bold**   *italic*   `inline code`   - bullet point   1. numbered point')
    .text(
      'For a block of code, put a line with three backticks before and after it. Indentation inside the block is kept exactly:',
    )
    .code(`${FENCE}python\nfor i in range(3):\n    print(i)\n${FENCE}`)

    .heading('MCQ sheet')
    .text(
      `- Fill at least Option A and Option B. Use Option C to Option F for more choices, from left to right without gaps. Options must differ from each other.`,
      '- Correct Answer is the LETTER of the correct option, for example B. If several options are correct, list all their letters separated by commas, for example A,C. Candidates then have to tick exactly those options to score.',
      '- Marks is 1 if you leave it empty. Negative Marks is 0 if you leave it empty. Type it as a positive number: 0.25 deducts a quarter mark for a wrong answer.',
    )

    .heading('Subjective sheet')
    .text(
      '- Candidates type an answer in free text, and an evaluator scores it. Marks is the most an evaluator can give.',
      '- Word Limit and Model Answer are optional. Only evaluators see the model answer.',
    )

    .heading('Coding sheet and Coding Test Cases sheet')
    .text(
      `- Candidates write Python ${PYTHON.version}. Their program reads from standard input and prints to standard output.`,
      `- Give every coding question a short Ref of your choice (C1, C2, …). In the "Coding Test Cases" sheet, add one row per test case and repeat that Ref in the first column. Every coding question needs at least one test case.`,
      '- Sample test cases are shown to candidates. Hidden ones are used only for scoring. Add at least one Sample.',
      `- Expected Output is exactly what a correct program prints. If the question has a Reference Solution you may leave Expected Output empty and fill it in from the solution in the preview. If a correct program prints nothing, type ${NO_OUTPUT}.`,
      '- Weight divides the marks of the question between its test cases: a test case with weight 2 is worth twice as much as one with weight 1.',
      '- Type or paste code with its line breaks into one cell and use spaces for indentation. The text columns of this file have the Text format, so Excel does not change what you type.',
    )

    .heading('Limits')
    .text(
      `- One file: up to ${count(LIMITS.maxQuestionsPerImport)} questions. A coding question: up to ${LIMITS.maxTestCases} test cases.`,
      `- Question text: ${count(LIMITS.questionBodyMaxChars)} characters. Option: ${count(LIMITS.optionMaxChars)}. Title: ${LIMITS.questionTitleMaxChars}. Section: ${LIMITS.sectionMaxChars}. Explanation: ${count(LIMITS.explanationMaxChars)}. Model answer: ${count(LIMITS.modelAnswerMaxChars)}.`,
      `- Code: ${kilobytes} KB. Marks: up to ${count(LIMITS.maxMarks)}. Any Excel cell: 32,767 characters.`,
    )

    .heading('Tips')
    .text(
      '- If you use a new workbook instead of this file, Excel may change what you type: 1/2 becomes a date, 007 becomes 7 and 3.50 becomes 3.5. Give such cells the Text format first (Home > Number > Text).',
      '- Check code that you paste from Word or a web page: curly quotes (“ ”) and special spaces break Python programs.',
      '- MCQs can also be uploaded as a CSV file with the columns of the MCQ sheet. In Excel, save it as "CSV UTF-8 (Comma delimited)".',
    )

    .heading('Column reference')
    .columnReference(QUESTION_SHEET_TYPES.map((type) => QUESTION_SHEETS[type]));
}

// ───────────────────────────── example rows ─────────────────────────────

const EXAMPLES: SheetRows = {
  mcq: [
    {
      question: `${EXAMPLE_MARKER} What does this code print?\n\n${FENCE}python\nnums = [1, 2, 3]\nfor n in nums:\n    if n % 2 == 0:\n        print(n * 10)\n${FENCE}`,
      optionA: '10',
      optionB: '20',
      optionC: '30',
      optionD: 'Nothing is printed',
      correct: 'B',
      marks: 1,
      negativeMarks: 0.25,
      section: 'Python Basics',
      difficulty: 'Easy',
      explanation: 'Only `2` is even, so the loop prints `2 * 10 = 20`.',
    },
    {
      question: `${EXAMPLE_MARKER} Which of these Python types are **mutable**? (Select all that apply)`,
      optionA: 'list',
      optionB: 'tuple',
      optionC: 'dict',
      optionD: 'str',
      optionE: 'set',
      correct: 'A,C,E',
      marks: 2,
      negativeMarks: 0,
      section: 'Python Basics',
      difficulty: 'Medium',
      explanation: 'Lists, dictionaries and sets can be changed in place. Tuples and strings cannot.',
    },
    {
      question: `${EXAMPLE_MARKER} A train covers 120 km in 1.5 hours. What is its average speed?`,
      optionA: '60 km/h',
      optionB: '80 km/h',
      optionC: '90 km/h',
      optionD: '180 km/h',
      correct: 'B',
      marks: 1,
      negativeMarks: 0.25,
      section: 'Aptitude',
      difficulty: 'Easy',
      explanation: 'Speed = distance / time = 120 / 1.5 = 80 km/h.',
    },
  ],
  subjective: [
    {
      question: `${EXAMPLE_MARKER} Explain the difference between a **process** and a **thread**.\nGive one situation in which you would choose threads over processes.`,
      marks: 5,
      wordLimit: 200,
      modelAnswer:
        'Key points to look for:\n- A process has its own memory space. Threads of one process share memory.\n- Threads are cheaper to create and to switch between.\n- Example: a web server that handles many requests that wait for a database.',
      section: 'Operating Systems',
      difficulty: 'Medium',
    },
    {
      question: `${EXAMPLE_MARKER} Review the function below and describe **two** problems with it.\n\n${FENCE}python\ndef average(nums):\n    return sum(nums) / len(nums)\n${FENCE}`,
      marks: 10,
      wordLimit: 300,
      modelAnswer:
        '1. Division by zero when `nums` is empty.\n2. No handling of items that are not numbers.\n\nGive full marks for any two valid problems with a fix.',
      section: 'Code Review',
      difficulty: 'Hard',
    },
  ],
  coding: [
    {
      ref: `${EXAMPLE_REF_PREFIX}-1`,
      title: 'Sum of two numbers',
      statement: `Read two integers \`a\` and \`b\` from standard input (one per line) and print their sum.\n\n**Example**\n\nInput:\n${FENCE}\n3\n4\n${FENCE}\nOutput:\n${FENCE}\n7\n${FENCE}`,
      marks: 10,
      starterCode:
        'def solve(a, b):\n    # Write your code here\n    return 0\n\n\na = int(input())\nb = int(input())\nprint(solve(a, b))\n',
      referenceSolution:
        'def solve(a, b):\n    return a + b\n\n\na = int(input())\nb = int(input())\nprint(solve(a, b))\n',
      timeLimit: PYTHON.defaultTimeLimitMs / 1000,
      section: 'Coding',
      difficulty: 'Easy',
    },
    {
      ref: `${EXAMPLE_REF_PREFIX}-2`,
      title: 'Count the vowels',
      statement:
        'Read one line of text and print how many vowels (`a e i o u`, upper or lower case) it contains.\n\n**Constraints**\n- The line has at most 10,000 characters.',
      marks: 20,
      starterCode: 'text = input()\n# Write your code here\n',
      referenceSolution: 'text = input().lower()\nprint(sum(ch in "aeiou" for ch in text))\n',
      timeLimit: 5,
      section: 'Coding',
      difficulty: 'Medium',
    },
  ],
  testcases: [
    { ref: `${EXAMPLE_REF_PREFIX}-1`, input: '3\n4', expected: '7', visibility: 'Sample', weight: 1 },
    { ref: `${EXAMPLE_REF_PREFIX}-1`, input: '-5\n5', expected: '0', visibility: 'Hidden', weight: 1 },
    {
      ref: `${EXAMPLE_REF_PREFIX}-1`,
      input: '1000000\n2000000',
      expected: '3000000',
      visibility: 'Hidden',
      weight: 2,
    },
    { ref: `${EXAMPLE_REF_PREFIX}-2`, input: 'Hello World', expected: '3', visibility: 'Sample', weight: 1 },
    // No Expected Output on purpose: it can be generated from the reference solution.
    { ref: `${EXAMPLE_REF_PREFIX}-2`, input: 'rhythm', visibility: 'Hidden', weight: 1 },
  ],
};
