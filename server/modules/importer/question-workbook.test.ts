import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../../shared/constants';
import { questionInputSchema } from '../../../shared/schemas';
import { normalizeOutput } from '../../../shared/scoring';
import type { CodingQuestionInput, McqQuestionInput, Question, QuestionInput } from '../../../shared/types';
import { QUESTION_SHEET_TYPES, QUESTION_SHEETS } from './columns';
import { buildQuestionsExport, buildQuestionTemplate, parseQuestionFile } from './questions';
import { load, place, xlsxFile } from './testing';

const META = { testTitle: 'Campus "2026"' };

/** The stored question that a valid input becomes. */
function stored(input: QuestionInput, i: number): Question {
  const q = questionInputSchema.parse(input);
  const base = {
    id: i + 1,
    testId: 1,
    position: i,
    section: q.section ?? '',
    title: q.title ?? '',
    body: q.body,
    marks: q.marks,
    negativeMarks: q.type === 'mcq' ? (q.negativeMarks ?? 0) : 0,
    difficulty: q.difficulty ?? null,
    explanation: q.explanation ?? '',
    createdAt: 0,
    updatedAt: 0,
  };
  switch (q.type) {
    case 'mcq': {
      const options = q.options.map((o, n) => ({ id: `opt${n}`, text: o.text }));
      const correctOptionIds = q.correctOptionIndexes.map((n) => options[n]!.id);
      return {
        ...base,
        type: 'mcq',
        config: { options, correctOptionIds, multiSelect: q.multiSelect ?? correctOptionIds.length > 1 },
      };
    }
    case 'subjective':
      return {
        ...base,
        type: 'subjective',
        config: { maxWords: q.maxWords ?? null, modelAnswer: q.modelAnswer ?? '' },
      };
    case 'coding':
      return {
        ...base,
        type: 'coding',
        config: {
          starterCode: q.starterCode ?? '',
          referenceSolution: q.referenceSolution ?? '',
          timeLimitMs: q.timeLimitMs ?? 10_000,
        },
        testCases: q.testCases.map((t, n) => ({ ...t, id: n + 1, weight: t.weight ?? 1 })),
      };
  }
}

/**
 * All fields explicit, and white space that has no effect removed: the final newline of inputs, blank lines
 * before and white space after code, and what the grader ignores in outputs.
 */
function canonical(input: QuestionInput): QuestionInput {
  const common = {
    section: input.section ?? '',
    title: input.title ?? '',
    difficulty: input.difficulty ?? null,
    explanation: input.explanation ?? '',
  };
  switch (input.type) {
    case 'mcq':
      return {
        ...input,
        ...common,
        negativeMarks: input.negativeMarks ?? 0,
        multiSelect: input.multiSelect ?? input.correctOptionIndexes.length > 1,
      };
    case 'subjective':
      return { ...input, ...common, maxWords: input.maxWords ?? null, modelAnswer: input.modelAnswer ?? '' };
    case 'coding': {
      const code = (s = '') => (s.trim() ? `${s.replace(/^(?:[ \t]*\n)+/, '').trimEnd()}\n` : '');
      return {
        ...input,
        ...common,
        starterCode: code(input.starterCode),
        referenceSolution: code(input.referenceSolution),
        timeLimitMs: input.timeLimitMs ?? 10_000,
        testCases: input.testCases.map((t) => ({
          input: t.input === '' || t.input.endsWith('\n') ? t.input : `${t.input}\n`,
          expectedOutput: normalizeOutput(t.expectedOutput),
          isSample: t.isSample,
          weight: t.weight ?? 1,
        })),
      };
    }
  }
}

async function roundTrip(inputs: QuestionInput[]) {
  const data = await buildQuestionsExport(inputs.map(stored), META);
  const preview = await parseQuestionFile(xlsxFile(data));
  return { data, preview, questions: preview.questions.map((q) => canonical(q.question)) };
}

const mcq = (over: Partial<McqQuestionInput> = {}): McqQuestionInput => ({
  type: 'mcq',
  body: 'Pick one',
  marks: 1,
  options: [{ text: 'yes' }, { text: 'no' }],
  correctOptionIndexes: [0],
  ...over,
});
const coding = (over: Partial<CodingQuestionInput> = {}): CodingQuestionInput => ({
  type: 'coding',
  title: 'Echo',
  body: 'Print the input.',
  marks: 10,
  testCases: [{ input: 'a\n', expectedOutput: 'a\n', isSample: true }],
  ...over,
});

describe('question template', () => {
  it('can be uploaded untouched: no questions, no errors', async () => {
    const preview = await parseQuestionFile(xlsxFile(await buildQuestionTemplate()));
    expect(preview).toMatchObject({ questions: [], errorCount: 0 });
    expect(preview.issues.map(place)).toEqual(['warning !-']);
  });

  it('has the sheets and columns of the spec, ready to be filled in', async () => {
    const wb = await load(await buildQuestionTemplate());
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Instructions',
      'MCQ',
      'Subjective',
      'Coding',
      'Coding Test Cases',
    ]);
    const headers = (name: string) => (wb.getWorksheet(name)!.getRow(1).values as string[]).slice(1);
    expect(headers('Coding')).toEqual([
      'Ref*',
      'Title*',
      'Problem Statement*',
      'Marks*',
      'Starter Code',
      'Reference Solution',
      'Time Limit (sec)',
      'Section',
      'Difficulty',
    ]);
    expect(headers('Coding Test Cases')).toEqual([
      'Ref*',
      'Input',
      'Expected Output',
      'Visibility',
      'Weight',
    ]);

    const ws = wb.getWorksheet('MCQ')!;
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    // The Text format must also apply to rows that are still empty.
    expect(ws.getColumn(1).numFmt).toBe('@');
    expect(ws.getColumn(1).alignment).toMatchObject({ wrapText: true });
    expect(ws.getCell('L300').dataValidation).toMatchObject({
      type: 'list',
      formulae: ['"Easy,Medium,Hard"'],
    });
    expect(wb.getWorksheet('Coding Test Cases')!.getCell('D300').dataValidation).toMatchObject({
      formulae: ['"Sample,Hidden"'],
    });
  });

  it('has examples that are valid questions once their marker is removed', async () => {
    const wb = await load(await buildQuestionTemplate());
    for (const type of QUESTION_SHEET_TYPES) {
      const ws = wb.getWorksheet(QUESTION_SHEETS[type].name)!;
      for (let r = 2; r <= ws.rowCount; r++) {
        const cell = ws.getCell(r, 1);
        cell.value = String(cell.value).replace('[EXAMPLE] ', '').replace('EXAMPLE-', 'C');
      }
    }
    const preview = await parseQuestionFile(xlsxFile(Buffer.from(await wb.xlsx.writeBuffer())));
    expect(preview.issues).toEqual([]);
    expect(preview.counts).toEqual({ mcq: 3, subjective: 2, coding: 2, total: 7 });
    expect(preview.questions[6]!.missingExpectedOutputs).toEqual([1]);
  });

  it('imports a row typed below the examples', async () => {
    const wb = await load(await buildQuestionTemplate());
    wb.getWorksheet('MCQ')!.getRow(6).values = ['Real question?', 'a', 'b', null, null, null, null, 'B'];
    const preview = await parseQuestionFile(xlsxFile(Buffer.from(await wb.xlsx.writeBuffer())));
    expect(preview.errorCount).toBe(0);
    expect(preview.questions.map((q) => q.source)).toEqual([{ sheet: 'MCQ', row: 6 }]);
  });
});

describe('question export', () => {
  const code =
    '\n    # leading spaces\ndef solve(n):\n\tif n:\t# tab\n\t\treturn "=1+1"\n\n\n    return \'_x0041_\'   \nprint(solve(1))\n\n';
  const awkward: QuestionInput[] = [
    mcq({
      body: '=SUM(A1:A2) is *not* a formula here\n\n```python\nif x:\n\n    print("a  b")\n```\nend',
      options: ['=1+1', '+91', '-5', '@home', '007', '3.50'].map((text) => ({ text })),
      correctOptionIndexes: [0, 3, 5],
      marks: 2.25,
      negativeMarks: 0.75,
      section: '+Aptitude',
      difficulty: 'hard',
      explanation: '- first\n- second',
    }),
    mcq({
      title: 'Named',
      body: 'Emoji 👨‍👩‍👧‍👦 हिन्दी क्‍ष 你好 “quotes” ₹ <b>&amp;</b> \u{1F600}',
      options: [
        { text: 'TRUE' },
        { text: 'true' },
        { text: '1/2' },
        { text: '2026-01-15' },
        { text: 'x\n  y' },
      ],
      correctOptionIndexes: [1],
      multiSelect: true,
    }),
    mcq({
      body: '1234567890123456789',
      options: [{ text: '1e5' }, { text: '#N/A' }],
      correctOptionIndexes: [1],
    }),
    {
      type: 'subjective',
      body: '@mention '.repeat(2_200).trim().slice(0, LIMITS.questionBodyMaxChars),
      marks: 0.5,
    },
    {
      type: 'subjective',
      title: 'Essay',
      body: 'x'.repeat(LIMITS.questionBodyMaxChars),
      marks: LIMITS.maxMarks,
      maxWords: LIMITS.maxWordLimit,
      modelAnswer: '=not a formula\n\n    indented\t\ttabs',
      explanation: 'For evaluators',
      difficulty: 'easy',
    },
    coding({
      title: '-Sum- of  two',
      starterCode: code,
      referenceSolution: code,
      timeLimitMs: 2500,
      explanation: 'O(n)',
      testCases: [
        { input: '', expectedOutput: '  *\n ***\n', isSample: true, weight: 1 },
        { input: '  3 4 \n\n5', expectedOutput: '007', isSample: true, weight: 0.5 },
        { input: '2\n\n\n', expectedOutput: '3.50\n\n', isSample: false, weight: 12.125 },
        { input: '\n', expectedOutput: '', isSample: false, weight: 1000 },
        { input: '=A1\n\ttab\n', expectedOutput: '=A1', isSample: false },
        { input: '[1, 2]\n', expectedOutput: '👍 ok', isSample: false },
      ],
    }),
    coding({ body: 'Second problem', marks: 33.33, timeLimitMs: 60_000 }),
  ];

  it('is read back as the same questions, without errors', async () => {
    const { preview, questions } = await roundTrip(awkward);
    expect(preview.errorCount).toBe(0);
    expect(questions).toEqual(awkward.map((q) => canonical(questionInputSchema.parse(q))));
    expect(preview.questions.some((q) => q.missingExpectedOutputs)).toBe(false);
  });

  it('is stable: exporting the imported questions gives the same questions again', async () => {
    const first = await roundTrip(awkward);
    const second = await roundTrip(first.preview.questions.map((q) => q.question));
    expect(second.preview.questions).toEqual(first.preview.questions);
  });

  it('keeps the order of a test that mixes question types', async () => {
    const mixed = [
      coding({ body: 'first' }),
      mcq({ body: 'second' }),
      coding({ body: 'third' }),
      mcq({ body: 'fourth' }),
    ];
    const { preview } = await roundTrip(mixed);
    expect(preview.issues).toEqual([]);
    expect(preview.questions.map((q) => q.question.body)).toEqual(['first', 'second', 'third', 'fourth']);
  });

  it('has the columns of the template unless a question needs more', async () => {
    const plain = await load((await roundTrip([mcq()])).data);
    expect(plain.getWorksheet('MCQ')!.getRow(1).cellCount).toBe(13);
    const named = await load((await roundTrip([mcq({ title: 'Named' })])).data);
    expect(named.getWorksheet('MCQ')!.getCell('N1').value).toBe('Title');
  });

  it('keeps a question that looks like an example row', async () => {
    const { preview } = await roundTrip([mcq({ body: '[EXAMPLE] a real question' })]);
    expect(preview.questions.map((q) => q.question.body)).toEqual(['\\[EXAMPLE] a real question']);
  });

  it('writes text as text, never as a formula', async () => {
    const { data } = await roundTrip([mcq({ body: '=HYPERLINK("http://evil","x")' })]);
    const cell = (await load(data)).getWorksheet('MCQ')!.getCell('A2');
    expect(cell.value).toBe('=HYPERLINK("http://evil","x")');
    expect(cell.formula).toBeUndefined();
  });

  it('marks text that no cell can hold, and refuses to import the damaged question', async () => {
    const long = '1 2 3\n'.repeat(10_000);
    const { data, preview } = await roundTrip([
      coding({ body: 'fits' }),
      coding({ body: 'too long', testCases: [{ input: long, expectedOutput: '6', isSample: true }] }),
    ]);
    expect(preview.questions.map((q) => q.question.body)).toEqual(['fits']);
    expect(preview.issues.map(place)).toEqual(['error Coding Test Cases!3 Input', 'warning Coding!3 Ref']);
    expect(preview.issues[0]!.message).toMatch(/cut off when it was exported/);
    const instructions = (await load(data)).getWorksheet('Instructions')!;
    const texts: string[] = [];
    instructions.eachRow((row) => void texts.push(String(row.getCell(1).value)));
    expect(texts.join('\n')).toContain('Coding Test Cases B3');
    expect(texts.join('\n')).toContain('Do not share it with candidates');
  });

  it('works for a test without questions', async () => {
    const { preview } = await roundTrip([]);
    expect(preview.questions).toEqual([]);
  });

  it('handles the largest test', async () => {
    const many = Array.from({ length: LIMITS.maxQuestionsPerTest }, (_, i) =>
      i % 5 === 0
        ? coding({
            body: `Problem ${i}`,
            testCases: Array.from({ length: LIMITS.maxTestCases }, (_, n) => ({
              input: `${n}\n`,
              expectedOutput: `${n}`,
              isSample: n === 0,
            })),
          })
        : mcq({ body: `Question ${i}` }),
    );
    const { preview } = await roundTrip(many);
    expect(preview.issues).toEqual([]);
    expect(preview.questions.map((q) => q.question.body)).toEqual(many.map((q) => q.body));
  });
});
