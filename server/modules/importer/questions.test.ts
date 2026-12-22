import type ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { LIMITS, PYTHON } from '../../../shared/constants';
import { questionInputSchema } from '../../../shared/schemas';
import type {
  CodingQuestionInput,
  McqQuestionInput,
  QuestionImportPreview,
  SubjectiveQuestionInput,
} from '../../../shared/types';
import { QUESTION_SHEET_TYPES, QUESTION_SHEETS } from './columns';
import { normalizeHeader } from './cells';
import { parseQuestionFile } from './questions';
import { headerLookup } from './table';
import { escapeXml, fixture, place, rawWorkbook, workbook, xlsxFile, type Cells } from './testing';

const MCQ_HEADER = [
  'Question*',
  'Option A*',
  'Option B*',
  'Option C',
  'Option D',
  'Option E',
  'Option F',
  'Correct Answer*',
  'Marks',
  'Negative Marks',
  'Section',
  'Difficulty',
  'Explanation',
];
const SUBJECTIVE_HEADER = ['Question*', 'Marks*', 'Word Limit', 'Model Answer', 'Section', 'Difficulty'];
const CODING_HEADER = [
  'Ref*',
  'Title*',
  'Problem Statement*',
  'Marks*',
  'Starter Code',
  'Reference Solution',
  'Time Limit (sec)',
  'Section',
  'Difficulty',
];
const CASES_HEADER = ['Ref*', 'Input', 'Expected Output', 'Visibility', 'Weight'];

const MCQ_KEYS = [
  'q',
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'ans',
  'marks',
  'neg',
  'section',
  'diff',
  'expl',
] as const;
type McqCells = Partial<Record<(typeof MCQ_KEYS)[number], unknown>>;
let questionNumber = 0;
function mcq(cells: McqCells = {}): unknown[] {
  const row: McqCells = { q: `Question ${++questionNumber}?`, A: 'alpha', B: 'beta', ans: 'A', ...cells };
  return MCQ_KEYS.map((key) => row[key]);
}

/** Every preview must be internally consistent and importable unchanged. */
function check(preview: QuestionImportPreview): QuestionImportPreview {
  const { questions, issues, counts } = preview;
  expect(preview.errorCount).toBe(issues.filter((i) => i.level === 'error').length);
  expect(preview.warningCount).toBe(issues.filter((i) => i.level === 'warning').length);
  expect(counts.total).toBe(questions.length);
  expect(counts.mcq + counts.subjective + counts.coding).toBe(counts.total);
  for (const { question } of questions) expect(questionInputSchema.parse(question)).toEqual(question);
  return preview;
}

const parse = async (sheets: Record<string, Cells>, tweak?: (wb: ExcelJS.Workbook) => void) =>
  check(await parseQuestionFile(await workbook(sheets, tweak)));

const places = (preview: QuestionImportPreview) => preview.issues.map(place);
const questionsOf = <T>(preview: QuestionImportPreview) => preview.questions.map((q) => q.question) as T[];
const bodies = (preview: QuestionImportPreview) => preview.questions.map((q) => q.question.body);

describe('column definitions', () => {
  it.each(QUESTION_SHEET_TYPES)('%s: no spelling stands for two columns', (type) => {
    const def = QUESTION_SHEETS[type];
    const lookup = headerLookup(def);
    for (const column of def.columns) {
      for (const spelling of [column.header, ...column.aliases]) {
        expect(lookup.get(normalizeHeader(spelling))?.key, spelling).toBe(column.key);
      }
    }
  });
});

describe('files written by other programs', () => {
  it('reads a workbook from openpyxl: inline strings, CRLF, odd cell types, aliases', async () => {
    const preview = check(await parseQuestionFile(xlsxFile(fixture('questions-openpyxl.xlsx'))));
    expect(preview.counts).toEqual({ mcq: 4, subjective: 2, coding: 2, total: 8 });
    // A Marks formula without a saved result is an error, never a silent default.
    expect(places(preview).filter((p) => p.startsWith('error'))).toEqual(['error mcq!6 Marks']);
    expect(preview.issues.find((i) => i.row === 1)?.message).toContain('Reviewer comments');

    const [first, second, third, fourth] = questionsOf<McqQuestionInput>(preview);
    expect(first).toMatchObject({
      body: 'What is printed?\n\n```python\nfor i in range(2):\n    print(i * 21)\n```',
      options: [{ text: '42' }, { text: '3' }, { text: '3.50' }, { text: '0\n21' }],
      correctOptionIndexes: [3],
      marks: 2,
      negativeMarks: 0.5,
      section: 'Python',
      difficulty: 'easy',
    });
    expect(second).toMatchObject({
      body: 'Which of these are not Python keywords?',
      correctOptionIndexes: [0, 2],
      multiSelect: true,
      marks: 1,
      negativeMarks: 0,
    });
    expect(third).toMatchObject({
      options: [{ text: 'TRUE' }, { text: 'FALSE' }],
      correctOptionIndexes: [0],
    });
    expect(places(preview)).toContain('warning mcq!4 Correct Answer');
    expect(fourth!.options.map((o) => o.text)).toEqual(['50%', '25%', '2026-02-01', 'none']);
    expect(places(preview)).toContain('warning mcq!5 Option C');

    const [essay, bigO] = questionsOf<SubjectiveQuestionInput>(preview).slice(4);
    expect(essay).toMatchObject({
      body: 'Describe REST in your own words.\nMention two HTTP verbs.',
      maxWords: 150,
      modelAnswer: 'GET reads, POST creates.\n- stateless\n- resources',
    });
    expect(bigO).toMatchObject({ marks: 2.5, maxWords: null });

    const [double, echo] = preview.questions.slice(6);
    expect(double).toMatchObject({
      source: { sheet: 'coding', row: 2, ref: 'c1' },
      missingExpectedOutputs: [1],
      question: {
        starterCode: 'def solve(n):\n\t# tab-indented on purpose\n\treturn 0\n\nprint(solve(int(input())))\n',
        timeLimitMs: 2000,
        testCases: [
          { input: '21\n', expectedOutput: '42', isSample: true, weight: 1 },
          { input: '-4\n', expectedOutput: '', isSample: false, weight: 2 },
        ],
      },
    });
    expect(echo).not.toHaveProperty('missingExpectedOutputs');
    expect(echo).toMatchObject({
      question: {
        timeLimitMs: PYTHON.defaultTimeLimitMs,
        testCases: [
          {
            input: '  padded line  \nsecond\n',
            expectedOutput: '  padded line  \nsecond',
            isSample: true,
            weight: 1,
          },
          { input: '007\n', expectedOutput: '007', isSample: false, weight: 1 },
        ],
      },
    });
    expect(places(preview)).toEqual(
      expect.arrayContaining(['warning Test Cases!- Input', 'warning Test Cases!- Expected Output']),
    );
  });

  it('reads a workbook saved by LibreOffice without any issue', async () => {
    const preview = check(await parseQuestionFile(xlsxFile(fixture('questions-libreoffice.xlsx'))));
    expect(preview.issues).toEqual([]);
    expect(preview.counts).toEqual({ mcq: 3, subjective: 2, coding: 2, total: 7 });
    expect(preview.questions[0]!.question.body).toBe(
      'What does this code print?\n\n```python\nnums = [1, 2, 3]\nfor n in nums:\n    if n % 2 == 0:\n        print(n * 10)\n```',
    );
    const [sum, vowels] = questionsOf<CodingQuestionInput>(preview).slice(5);
    expect(sum!.starterCode).toMatch(
      /^def solve\(a, b\):\n {4}# Write your code here\n {4}return 0\n\n\nif /,
    );
    expect(sum!.testCases.map((t) => [t.input, t.expectedOutput, t.isSample, t.weight])).toEqual([
      ['3\n4\n', '7', true, 1],
      ['-5\n5\n', '0', false, 1],
      ['1000000\n2000000\n', '3000000', false, 2],
    ]);
    expect(vowels!.timeLimitMs).toBe(2000);
  });

  it('turns the CRLF escapes of Excel (_x000D_) into plain line breaks', async () => {
    const strings: string[] = [];
    const cell = (ref: string, text: string) => {
      strings.push(`<si><t xml:space="preserve">${escapeXml(text)}</t></si>`);
      return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`;
    };
    const row = (n: number, texts: string[]) =>
      `<row r="${n}">${texts.map((t, i) => cell(`${String.fromCharCode(65 + i)}${n}`, t)).join('')}</row>`;
    const preview = check(
      await parseQuestionFile(
        rawWorkbook(
          [
            {
              name: 'Coding',
              rows:
                row(1, CODING_HEADER) +
                row(2, [
                  'C1',
                  'CRLF code',
                  'Line one_x000D_\nLine two_x000D_\n_x000D_\n```_x000D_\n  keep_x000D_\n```',
                  '10',
                  'def f():_x000D_\n    if True:_x000D_\n        return 1_x000D_\n',
                  'print(1)_x000D_\n',
                ]),
            },
            {
              name: 'Coding Test Cases',
              rows:
                row(1, CASES_HEADER) + row(2, ['C1', '1 2_x000D_\n3 4_x000D_\n', '10_x000D_\n', 'Sample']),
            },
          ],
          strings,
        ),
      ),
    );
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]!.question).toMatchObject({
      body: 'Line one\nLine two\n\n```\n  keep\n```',
      starterCode: 'def f():\n    if True:\n        return 1\n',
      testCases: [{ input: '1 2\n3 4\n', expectedOutput: '10' }],
    });
  });
});

describe('header row', () => {
  it('ignores case, spacing, asterisks and order, knows aliases and lets optional columns be missing', async () => {
    const preview = await parse({
      MCQ: [
        ['  correct answers ', 'OPTION B', 'option a*', 'QUESTION', 'neg marks'],
        ['b', 'no', 'yes', 'Tolerant headers?', 0.5],
      ],
    });
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]!.question).toEqual({
      type: 'mcq',
      title: '',
      body: 'Tolerant headers?',
      options: [{ text: 'yes' }, { text: 'no' }],
      correctOptionIndexes: [1],
      multiSelect: false,
      marks: 1,
      negativeMarks: 0.5,
      section: '',
      difficulty: null,
      explanation: '',
    });
    const short = await parse({
      MCQ: [
        ['Question', 'A', 'B', 'C', 'Answer', 'Points', 'Topic', 'Level'],
        ['Short headers?', 'x', 'y', 'z', 'C', 3, 'T', 'Hard'],
      ],
    });
    expect(short.questions[0]!.question).toMatchObject({
      correctOptionIndexes: [2],
      marks: 3,
      section: 'T',
      difficulty: 'hard',
    });
  });

  it('names unknown columns in one warning and stays silent about serial numbers', async () => {
    const preview = await parse({
      MCQ: [
        ['S.No', ...MCQ_HEADER, 'Internal ID', 'Author'],
        [1, ...mcq(), 'X', 'me'],
      ],
    });
    expect(places(preview)).toEqual(['warning MCQ!1']);
    expect(preview.issues[0]!.message).toMatch(/"Internal ID" \(O\), "Author" \(P\)/);
    expect(preview.counts.mcq).toBe(1);
  });

  it('suggests the right name for a misspelt required column', async () => {
    const preview = await parse({
      MCQ: [
        ['Question', 'Option A', 'Option B', 'Corect Answer'],
        ['Q?', 'x', 'y', 'A'],
      ],
    });
    expect(places(preview)).toEqual(['error MCQ!1 Correct Answer']);
    expect(preview.issues[0]!.message).toMatch(
      /Column D is named "Corect Answer". Did you mean "Correct Answer"/,
    );
    expect(preview.questions).toEqual([]);
  });

  it('refuses a sheet in which two columns mean the same', async () => {
    const preview = await parse({
      MCQ: [
        ['Question', 'Option A', 'Option B', 'Answer', 'Correct Answer'],
        ['Q?', 'x', 'y', 'A', 'B'],
      ],
    });
    expect(places(preview)).toEqual(['error MCQ!1 Correct Answer']);
    expect(preview.issues[0]!.message).toMatch(/twice \(columns D and E\)/);
  });

  it('finds a header below title rows and keeps the row numbers of the sheet', async () => {
    const preview = await parse({
      MCQ: [['Campus drive 2026'], [], MCQ_HEADER, mcq({ q: 'Header in row 3?' }), mcq({ ans: 'Z' })],
    });
    expect(places(preview)).toEqual(['error MCQ!5 Correct Answer', 'warning MCQ!3']);
    expect(preview.questions.map((q) => q.source)).toEqual([{ sheet: 'MCQ', row: 4 }]);
  });

  it('lists the expected columns when there is no header row', async () => {
    const preview = await parse({ MCQ: [mcq(), mcq()] });
    expect(places(preview)).toEqual(['error MCQ!-']);
    expect(preview.issues[0]!.message).toContain('Question*, Option A*');
    expect(preview.issues[0]!.message).not.toContain('Multi Select');
  });

  it('skips a second header row in the middle of the data', async () => {
    const preview = await parse({ MCQ: [MCQ_HEADER, mcq({ q: 'one' }), MCQ_HEADER, mcq({ q: 'two' })] });
    expect(places(preview)).toEqual(['warning MCQ!3']);
    expect(bodies(preview)).toEqual(['one', 'two']);
  });
});

describe('sheets', () => {
  it('matches sheet names loosely', async () => {
    const preview = await parse({
      ' mcqs ': [MCQ_HEADER, mcq()],
      SUBJECTIVE: [SUBJECTIVE_HEADER, ['Essay?', 5]],
      'coding questions': [CODING_HEADER, ['C1', 'T', 'S', 10]],
      Coding_Test_Cases: [CASES_HEADER, ['C1', '1', '1', 'Sample']],
    });
    expect(preview.issues).toEqual([]);
    expect(preview.counts).toEqual({ mcq: 1, subjective: 1, coding: 1, total: 3 });
    expect(preview.questions[0]!.source.sheet).toBe(' mcqs ');
  });

  it('recognises sheets by their headers when the name does not help, and says so', async () => {
    const mcqs = await parse({ Sheet1: [MCQ_HEADER, mcq()] });
    expect(mcqs.counts.mcq).toBe(1);
    expect(places(mcqs)).toEqual(['warning Sheet1!-']);
    const coding = await parse({
      Sheet1: [CODING_HEADER, ['C1', 'T', 'S', 10]],
      Sheet2: [CASES_HEADER, ['C1', '1', '1', 'Sample']],
    });
    expect(coding.counts.coding).toBe(1);
    expect(coding.errorCount).toBe(0);
  });

  it('gives one clear error for a workbook without question sheets', async () => {
    const preview = await parse({
      Sheet1: [
        ['Name', 'Email', 'Phone'],
        ['A', 'a@x.com', 123],
      ],
      Sheet2: [['foo']],
    });
    expect(places(preview)).toEqual(['error !-']);
    expect(preview.issues[0]!.message).toContain('Sheets found: "Sheet1", "Sheet2"');
  });

  it('ignores Instructions silently, other sheets and hidden sheets with a warning', async () => {
    const preview = await parse(
      {
        MCQ: [MCQ_HEADER, mcq()],
        Subjective: [SUBJECTIVE_HEADER, ['Hidden essay?', 5]],
        Scratch: [['todo', 'ask R.']],
        Instructions: [['anything']],
      },
      (wb) => (wb.getWorksheet('Subjective')!.state = 'hidden'),
    );
    expect(preview.counts).toMatchObject({ mcq: 1, subjective: 0 });
    expect(places(preview)).toEqual(['warning Subjective!-', 'warning Scratch!-']);
  });

  it('accepts empty and header-only sheets next to a used one, but not a file without rows', async () => {
    const preview = await parse({
      MCQ: [MCQ_HEADER],
      Subjective: [SUBJECTIVE_HEADER, ['Only essay?', 5]],
      Coding: [],
      'Coding Test Cases': [CASES_HEADER],
    });
    expect(preview.issues).toEqual([]);
    expect(preview.counts.total).toBe(1);
    const empty = await parse({ MCQ: [MCQ_HEADER], Subjective: [] });
    expect(places(empty)).toEqual(['error !-']);
    expect(empty.issues[0]!.message).toMatch(/No questions were found/);
    expect(places(await parse({ MCQ: [] }))).toEqual(['error !-']);
  });
});

describe('rows', () => {
  it('skips empty and blank rows without shifting row numbers', async () => {
    const preview = await parse({
      MCQ: [MCQ_HEADER, mcq({ q: 'two' }), [], ['   ', null, ' '], mcq({ q: 'five' }), [], mcq({ ans: 'Q' })],
    });
    expect(preview.questions.map((q) => q.source.row)).toEqual([2, 5]);
    expect(places(preview)).toEqual(['error MCQ!7 Correct Answer']);
  });

  it('skips marked examples only', async () => {
    const preview = await parse({
      MCQ: [
        MCQ_HEADER,
        mcq({ q: '[EXAMPLE] skipped' }),
        mcq({ q: '  [ example ] skipped too' }),
        mcq({ q: 'For example, this one is real?' }),
        mcq({ q: 'Example: also real?' }),
      ],
      Coding: [CODING_HEADER, ['EXAMPLE-1', 'T', 'S', 5], ['example2', 'T', 'S2', 5], ['C1', 'T', 'S3', 5]],
      'Coding Test Cases': [
        CASES_HEADER,
        ['EXAMPLE-1', '1', '1'],
        ['Example2', '1', '1'],
        ['C1', '1', '1', 'Sample'],
      ],
    });
    expect(bodies(preview)).toEqual(['For example, this one is real?', 'Example: also real?', 'S3']);
    expect(places(preview)).toEqual(['warning MCQ!-', 'warning Coding!-', 'warning Coding Test Cases!-']);
  });

  it('reads hidden rows and says so', async () => {
    const preview = await parse(
      { MCQ: [MCQ_HEADER, mcq({ q: 'shown' }), mcq({ q: 'filtered out' })] },
      (wb) => (wb.getWorksheet('MCQ')!.getRow(3).hidden = true),
    );
    expect(bodies(preview)).toEqual(['shown', 'filtered out']);
    expect(preview.issues.map((i) => i.message)).toEqual([expect.stringContaining('rows 3')]);
  });

  it('explains merged cells and reads only their first cell', async () => {
    const preview = await parse({ MCQ: [MCQ_HEADER, mcq({ section: 'Aptitude' }), mcq(), mcq()] }, (wb) =>
      wb.getWorksheet('MCQ')!.mergeCells('K2:K4'),
    );
    expect(preview.questions.map((q) => q.question.section)).toEqual(['Aptitude', '', '']);
    expect(places(preview)).toEqual(['warning MCQ!-']);

    const banner = await parse({ MCQ: [MCQ_HEADER, ['SECTION 1'], mcq({ q: 'after the banner?' })] }, (wb) =>
      wb.getWorksheet('MCQ')!.mergeCells('A2:M2'),
    );
    expect(bodies(banner)).toEqual(['after the banner?']);
    expect(places(banner)).toContain('error MCQ!2 Option A');
  });

  it('reports every problem of a row, not only the first', async () => {
    const preview = await parse({
      MCQ: [MCQ_HEADER, mcq({ q: null, A: null, ans: 'X', marks: 0, diff: 'no' })],
    });
    expect(places(preview).sort()).toEqual([
      'error MCQ!2 Correct Answer',
      'error MCQ!2 Difficulty',
      'error MCQ!2 Marks',
      'error MCQ!2 Option A',
      'error MCQ!2 Question',
    ]);
  });

  it('warns about a repeated question on the later row', async () => {
    const preview = await parse({
      MCQ: [MCQ_HEADER, mcq({ q: 'Same  question?' }), mcq(), mcq({ q: 'same question?' })],
    });
    expect(preview.counts.mcq).toBe(3);
    expect(places(preview)).toEqual(['warning MCQ!4 Question']);
    expect(preview.issues[0]!.message).toContain('row 2');
  });

  it('follows the Order column when there is one; rows without a number come last', async () => {
    const preview = await parse({
      MCQ: [
        [...MCQ_HEADER, 'Order'],
        [...mcq({ q: 'third' }), 3],
        [...mcq({ q: 'last' }), null],
      ],
      Subjective: [
        ['Question', 'Marks', 'Order'],
        ['first', 1, 1],
        ['second', 1, 2],
      ],
    });
    expect(bodies(preview)).toEqual(['first', 'second', 'third', 'last']);
  });
});

describe('MCQ rules', () => {
  const long = (n: number) => 'x'.repeat(n);
  it.each<[string, McqCells, string, RegExp]>([
    ['empty question', { q: null }, 'Question', /required/],
    ['empty option A', { A: null, ans: 'B' }, 'Option A', /required/],
    ['blank option B', { B: '   ' }, 'Option B', /required/],
    ['a gap between options', { D: 'delta' }, 'Option C', /Option D is filled/],
    ['two equal options', { C: 'alpha' }, 'Option C', /same text as Option A/],
    ['a long option', { B: long(LIMITS.optionMaxChars + 1) }, 'Option B', /limit is 2,000/],
    ['a long question', { q: long(LIMITS.questionBodyMaxChars + 1) }, 'Question', /20,001 characters/],
    ['a long section', { section: long(LIMITS.sectionMaxChars + 1) }, 'Section', /limit is 80/],
    ['a long explanation', { expl: long(LIMITS.explanationMaxChars + 1) }, 'Explanation', /limit is 10,000/],
    ['no correct answer', { ans: null }, 'Correct Answer', /required/],
    ['an answer that is an empty option', { ans: 'C' }, 'Correct Answer', /that option is empty/],
    ['a number as the answer', { ans: 2 }, 'Correct Answer', /is a number/],
    ['an unreadable answer', { ans: 'A or B' }, 'Correct Answer', /not valid/],
    ['marks of 0', { marks: 0 }, 'Marks', /greater than 0 \(found 0\)/],
    ['negative marks value', { marks: -1 }, 'Marks', /greater than 0/],
    ['too many marks', { marks: LIMITS.maxMarks + 1 }, 'Marks', /at most 1,000/],
    ['marks with 3 decimals', { marks: 1.125 }, 'Marks', /at most 2 decimal places/],
    ['marks in words', { marks: 'two' }, 'Marks', /"two" is not a number/],
    ['a decimal comma', { marks: '1,5' }, 'Marks', /for example 1\.5/],
    ['marks turned into a date', { marks: new Date(Date.UTC(2026, 0, 2)) }, 'Marks', /into a date/],
    ['negative marks above marks', { marks: 1, neg: 2 }, 'Negative Marks', /cannot be more than Marks/],
    ['negative marks with 3 decimals', { neg: 0.333 }, 'Negative Marks', /2 decimal places/],
    ['an unknown difficulty', { diff: 'Tough' }, 'Difficulty', /Easy, Medium, Hard \(found "Tough"\)/],
    ['an Excel error', { q: { error: '#REF!' } }, 'Question', /#REF!/],
    [
      'an Excel error as the answer',
      { ans: { formula: '1/0', result: { error: '#DIV/0!' } } },
      'Correct Answer',
      /#DIV\/0!/,
    ],
  ])('refuses %s', async (_name, cells, column, message) => {
    const preview = await parse({ MCQ: [MCQ_HEADER, mcq(cells)] });
    expect(preview.questions).toEqual([]);
    expect(preview.issues[0]).toMatchObject({ level: 'error', sheet: 'MCQ', row: 2, column });
    expect(preview.issues[0]!.message).toMatch(message);
    expect(preview.errorCount).toBe(1);
  });

  it.each<[string, McqCells, Partial<McqQuestionInput>]>([
    ['the defaults', {}, { marks: 1, negativeMarks: 0, section: '', difficulty: null, multiSelect: false }],
    ['2 decimals', { marks: 2.25, neg: 0.75 }, { marks: 2.25, negativeMarks: 0.75 }],
    ['marks typed as text', { marks: ' 2.5 ' }, { marks: 2.5 }],
    ['marks from a formula', { marks: { formula: '1+1', result: 2 } }, { marks: 2 }],
    ['negative marks equal to marks', { marks: 1, neg: 1 }, { negativeMarks: 1 }],
    ['a floating point artefact', { marks: 0.1 + 0.2 }, { marks: 0.3 }],
    ['difficulty in any case', { diff: ' hARD ' }, { difficulty: 'hard' }],
    ['the longest question', { q: long(LIMITS.questionBodyMaxChars) }, { marks: 1 }],
    [
      'rich text and links',
      {
        q: { richText: [{ text: 'Rich ' }, { font: { bold: true }, text: 'question?' }] },
        A: { text: 'https://example.com', hyperlink: 'https://example.com' },
      },
      { body: 'Rich question?', options: [{ text: 'https://example.com' }, { text: 'beta' }] },
    ],
    [
      'six options',
      { C: 'c', D: 'd', E: 'e', F: 'f', ans: 'f, a' },
      { correctOptionIndexes: [0, 5], multiSelect: true },
    ],
    [
      'inner white space',
      { q: '  \n Q  with   gaps? \n\n', A: '  a  b ' },
      { body: 'Q  with   gaps?', options: [{ text: 'a  b' }, { text: 'beta' }] },
    ],
  ])('accepts %s', async (_name, cells, expected) => {
    const preview = await parse({ MCQ: [MCQ_HEADER, mcq(cells)] });
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]!.question).toMatchObject(expected);
  });

  it.each<[string, McqCells, string, Partial<McqQuestionInput>]>([
    ['negative marks typed with a minus', { neg: -0.25 }, 'Negative Marks', { negativeMarks: 0.25 }],
    ['options that differ only in case', { B: 'Alpha' }, 'Option B', {}],
    ['all options correct', { ans: 'A,B' }, 'Correct Answer', { multiSelect: true }],
  ])('accepts %s with a warning', async (_name, cells, column, expected) => {
    const preview = await parse({ MCQ: [MCQ_HEADER, mcq(cells)] });
    expect(places(preview)).toEqual([`warning MCQ!2 ${column}`]);
    expect(preview.questions[0]!.question).toMatchObject(expected);
  });

  it('understands the optional Title and Multi Select columns', async () => {
    const preview = await parse({
      MCQ: [
        [...MCQ_HEADER, 'Title', 'Multi Select'],
        [...mcq(), 'Named', 'yes'],
        [...mcq({ ans: 'A,B', C: 'c' }), null, 'No'],
      ],
    });
    expect(preview.questions.map((q) => q.question)).toEqual([
      expect.objectContaining({ title: 'Named', multiSelect: true, correctOptionIndexes: [0] }),
    ]);
    expect(places(preview)).toEqual(['error MCQ!3 Multi Select']);
  });
});

describe('Subjective rules', () => {
  const one = (row: unknown[]) => parse({ Subjective: [SUBJECTIVE_HEADER, row] });

  it.each<[string, unknown[], string]>([
    ['no marks', ['Q?', null], 'Marks'],
    ['a word limit of 0', ['Q?', 5, 0], 'Word Limit'],
    ['a fractional word limit', ['Q?', 5, 2.5], 'Word Limit'],
    ['a huge word limit', ['Q?', 5, LIMITS.maxWordLimit + 1], 'Word Limit'],
    ['a word limit in words', ['Q?', 5, 'two hundred'], 'Word Limit'],
    ['a long model answer', ['Q?', 5, null, 'x'.repeat(LIMITS.modelAnswerMaxChars + 1)], 'Model Answer'],
  ])('refuses %s', async (_name, row, column) => {
    const preview = await one(row);
    expect(places(preview)).toEqual([`error Subjective!2 ${column}`]);
    expect(preview.questions).toEqual([]);
  });

  it('reads a complete row', async () => {
    const preview = await one(['Q?', 7.5, 250, 'Model', 'Sec', 'Medium']);
    expect(preview.questions).toEqual([
      {
        source: { sheet: 'Subjective', row: 2 },
        question: {
          type: 'subjective',
          title: '',
          body: 'Q?',
          marks: 7.5,
          maxWords: 250,
          modelAnswer: 'Model',
          section: 'Sec',
          difficulty: 'medium',
          explanation: '',
        },
      },
    ]);
  });
});

describe('Coding rules', () => {
  const C = (ref: string, extra: unknown[] = []) => [ref, `Title ${ref}`, `Statement ${ref}`, 10, ...extra];
  const both = (coding: Cells, cases: Cells | null) =>
    parse({
      Coding: [CODING_HEADER, ...coding],
      ...(cases ? { 'Coding Test Cases': [CASES_HEADER, ...cases] } : {}),
    });
  const CASE = ['C1', '1', '1', 'Sample'];
  const refs = (preview: QuestionImportPreview) => preview.questions.map((q) => q.source.ref);

  it('reads a minimal question with the default time limit', async () => {
    const preview = await both([C('C1')], [CASE]);
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]).toEqual({
      source: { sheet: 'Coding', row: 2, ref: 'C1' },
      question: {
        type: 'coding',
        title: 'Title C1',
        body: 'Statement C1',
        marks: 10,
        starterCode: '',
        referenceSolution: '',
        timeLimitMs: PYTHON.defaultTimeLimitMs,
        section: '',
        difficulty: null,
        explanation: '',
        testCases: [{ input: '1\n', expectedOutput: '1', isSample: true, weight: 1 }],
      },
    });
  });

  it('leaves out a question without test cases, but not the others', async () => {
    const preview = await both([C('C1'), C('C2')], [CASE]);
    expect(places(preview)).toEqual(['error Coding!3 Ref']);
    expect(preview.issues[0]!.message).toMatch(/no test cases.*Ref "C2"/);
    expect(refs(preview)).toEqual(['C1']);
    expect((await both([C('C1')], null)).issues[0]!.message).toMatch(/there is no such sheet/);
  });

  it('leaves out both questions when a Ref is used twice, because their test cases are mixed up', async () => {
    const preview = await both([C('C1'), C('c1'), C('C2')], [CASE, ['C2', '1', '1', 'Sample']]);
    expect(places(preview)).toEqual(['error Coding!3 Ref', 'warning Coding!2 Ref']);
    expect(refs(preview)).toEqual(['C2']);
  });

  it('reports test cases whose Ref matches no question', async () => {
    const preview = await both([C('C1')], [CASE, ['C9', '1', '1'], [null, '1', '1']]);
    expect(places(preview)).toEqual(['error Coding Test Cases!3 Ref', 'error Coding Test Cases!4 Ref']);
    expect(preview.issues[0]!.message).toMatch(/Refs in use: C1/);
    expect(refs(preview)).toEqual(['C1']);
    const orphan = await parse({ 'Coding Test Cases': [CASES_HEADER, CASE] });
    expect(places(orphan)).toEqual(['error Coding Test Cases!2 Ref']);
  });

  it('warns when there is no sample', async () => {
    const preview = await both(
      [C('C1')],
      [
        ['C1', '1', '1', 'Hidden'],
        ['C1', '2', '2'],
      ],
    );
    expect(places(preview)).toEqual(['warning Coding!2 Ref']);
    expect(preview.counts.coding).toBe(1);
  });

  it('needs an expected output unless there is a reference solution', async () => {
    const without = await both([C('C1')], [CASE, ['C1', '1', null]]);
    expect(places(without)).toEqual(['error Coding Test Cases!3 Expected Output', 'warning Coding!2 Ref']);
    expect(without.questions).toEqual([]);

    const withSolution = await both(
      [C('C1', [null, 'print(int(input())*2)'])],
      [
        ['C1', '1', null, 'Sample'],
        ['C1', '2', '4'],
        ['C1', '3', '  '],
      ],
    );
    expect(withSolution.issues).toEqual([]);
    expect(withSolution.questions[0]!.missingExpectedOutputs).toEqual([0, 2]);
  });

  it('takes [no output] as the output of a program that prints nothing', async () => {
    const preview = await both([C('C1', [null, 'pass'])], [['C1', '1', '[No Output]', 'Sample']]);
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]).not.toHaveProperty('missingExpectedOutputs');
    expect(preview.questions[0]!.question).toMatchObject({ testCases: [{ expectedOutput: '' }] });
  });

  it('allows an empty input', async () => {
    const preview = await both([C('C1')], [['C1', null, 'hello', 'Sample']]);
    expect(preview.issues).toEqual([]);
    expect(preview.questions[0]!.question).toMatchObject({ testCases: [{ input: '' }] });
  });

  it.each<[string, unknown[], string]>([
    ['a weight of 0', ['C1', '1', '1', 'Sample', 0], 'Weight'],
    ['a negative weight', ['C1', '1', '1', 'Sample', -1], 'Weight'],
    ['a weight in words', ['C1', '1', '1', 'Sample', 'heavy'], 'Weight'],
    ['a misspelt visibility', ['C1', '1', '1', 'Smaple'], 'Visibility'],
  ])('leaves out the question when a test case has %s', async (_name, row, column) => {
    const preview = await both([C('C1')], [CASE, row]);
    expect(places(preview)).toEqual([`error Coding Test Cases!3 ${column}`, 'warning Coding!2 Ref']);
    expect(preview.issues[1]!.message).toMatch(/left out because row 3 of the sheet "Coding Test Cases"/);
    expect(preview.questions).toEqual([]);
  });

  it.each([0, 0.5, PYTHON.maxTimeLimitMs / 1000 + 1, 'fast'])('refuses a time limit of %s', async (limit) => {
    const preview = await both([C('C1', [null, null, limit])], [CASE]);
    expect(places(preview)).toEqual(['error Coding!2 Time Limit (sec)']);
  });

  it.each([1, 2.5, PYTHON.maxTimeLimitMs / 1000])('accepts a time limit of %s seconds', async (limit) => {
    const preview = await both([C('C1', [null, null, limit])], [CASE]);
    expect(preview.questions[0]!.question).toMatchObject({ timeLimitMs: limit * 1000 });
  });

  it.each<[unknown[], string]>([
    [['C1', null, 'S', 10], 'Title'],
    [['C1', 'T', null, 10], 'Problem Statement'],
    [['C1', 'T', 'S', null], 'Marks'],
    [['C1', 'x'.repeat(LIMITS.questionTitleMaxChars + 1), 'S', 10], 'Title'],
    [['C1', 'T', 'S', 10, `#${'é'.repeat(LIMITS.codeMaxBytes / 2)}`], 'Starter Code'],
  ])('reports one bad cell in the Coding sheet (%#)', async (row, column) => {
    const preview = await both([row], [CASE]);
    expect(places(preview)).toEqual([`error Coding!2 ${column}`]);
    expect(preview.questions).toEqual([]);
  });

  it('reports a missing Ref', async () => {
    expect(places(await both([[null, 'T', 'S', 10]], [CASE]))).toContain('error Coding!2 Ref');
  });

  it('limits the number of test cases, with one message', async () => {
    const cases = (n: number) => Array.from({ length: n }, (_, i) => ['C1', `${i}`, `${i}`, 'Sample']);
    const most = await both([C('C1')], cases(LIMITS.maxTestCases));
    expect(most.issues).toEqual([]);
    const tooMany = await both([C('C1')], cases(LIMITS.maxTestCases + 5));
    expect(places(tooMany)).toEqual([
      `error Coding Test Cases!${LIMITS.maxTestCases + 2} Ref`,
      'warning Coding!2 Ref',
    ]);
    expect(tooMany.questions).toEqual([]);
  });

  it('warns about code that copy-paste has damaged', async () => {
    const preview = await both(
      [C('C1', ['def f():\n    x = “hi”\n\treturn x\n', 'x\u00a0= 1\nprint(x)'])],
      [CASE],
    );
    expect(places(preview)).toEqual([
      'warning Coding!2 Starter Code',
      'warning Coding!2 Starter Code',
      'warning Coding!2 Reference Solution',
    ]);
    expect(preview.counts.coding).toBe(1);
  });
});

describe('import limits', () => {
  it('stops at the row limit of a sheet', async () => {
    const max = LIMITS.maxQuestionsPerImport;
    const preview = await parse({ MCQ: [MCQ_HEADER, ...Array.from({ length: max + 3 }, () => mcq())] });
    expect(preview.counts.total).toBe(max);
    expect(places(preview)).toEqual([`error MCQ!${max + 2}`]);
  });

  it('keeps the first questions when several sheets hold too many together', async () => {
    const max = LIMITS.maxQuestionsPerImport;
    const preview = await parse({
      MCQ: [MCQ_HEADER, ...Array.from({ length: max - 1 }, () => mcq())],
      Subjective: [SUBJECTIVE_HEADER, ['kept', 1], ['left out', 1], ['left out too', 1]],
    });
    expect(preview.counts).toMatchObject({ mcq: max - 1, subjective: 1, total: max });
    expect(places(preview)).toEqual(['error Subjective!3']);
    expect(preview.issues[0]!.message).toMatch(/This question and the 1 after it were left out/);
  });

  it('keeps the preview small enough to be sent back in one request', async () => {
    const maxBodyBytes = 2 * 1024 * 1024;
    const file = await workbook({
      Subjective: [
        SUBJECTIVE_HEADER,
        ...Array.from({ length: 150 }, (_, i) => [`${i} ${'x'.repeat(19_000)}`, 1]),
      ],
    });
    const preview = check(await parseQuestionFile(file, { maxBodyBytes }));
    const body = JSON.stringify({ mode: 'append', questions: preview.questions.map((q) => q.question) });
    expect(Buffer.byteLength(body)).toBeLessThan(maxBodyBytes);
    expect(preview.counts.total).toBeGreaterThan(80);
    expect(preview.issues.map((i) => i.message)).toEqual([
      expect.stringContaining('too large to import together'),
    ]);
    // With the real limit of the bulk-import route the same file fits completely.
    const whole = check(await parseQuestionFile(file));
    expect(whole.counts.total).toBe(150);
    expect(whole.errorCount).toBe(0);
  });
});
