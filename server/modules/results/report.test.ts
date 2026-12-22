import { monitorEventLoopDelay } from 'node:perf_hooks';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { VIOLATION_TYPES, eventDef } from '../../../shared/proctor';
import { DEFAULT_TEST_SETTINGS } from '../../../shared/defaults';
import type { CodingGradingDetail, CodingQuestion, McqQuestion } from '../../../shared/types';
import { EXCEL_CELL_CHAR_LIMIT } from '../../lib/xlsx';
import { buildReportWorkbook, type ReportInput } from './report';
import {
  answer,
  buildInput,
  coding,
  event,
  mcq,
  MINUTE,
  subjective,
  type CandidateSpec,
} from './report-fixtures';

const DATA_SHEETS = ['Summary', 'Question Scores', 'Violations', 'Responses', 'Questions'];

async function open(input: ReportInput): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  const bytes = await buildReportWorkbook(input);
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  return workbook;
}

function sheetOf(workbook: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const sheet = workbook.getWorksheet(name);
  if (!sheet) throw new Error(`No sheet ${name}`);
  return sheet;
}

function headers(sheet: ExcelJS.Worksheet): string[] {
  return (sheet.getRow(1).values as string[]).slice(1);
}

/** The cell under a header, in the n-th record (1 = first row below the header). */
function cell(sheet: ExcelJS.Worksheet, record: number, header: string): ExcelJS.Cell {
  const column = headers(sheet).indexOf(header) + 1;
  if (column === 0) throw new Error(`No column "${header}" in ${sheet.name}: ${headers(sheet).join(' | ')}`);
  return sheet.getRow(record + 1).getCell(column);
}

function columnValues(sheet: ExcelJS.Worksheet, header: string): unknown[] {
  return Array.from({ length: sheet.rowCount - 1 }, (_, i) => cell(sheet, i + 1, header).value);
}

/** How ExcelJS reads a number formatted as [h]:mm:ss: as a time after Excel's day zero. */
const duration = (seconds: number) => new Date(Date.UTC(1899, 11, 30) + seconds * 1000);
const wall = (...parts: [number, number, number, number, number, number]) => new Date(Date.UTC(...parts));

function graded(question: CodingQuestion, statuses: CodingGradingDetail['cases'][number]['status'][]) {
  const passed = statuses.filter((status) => status === 'passed').length;
  return {
    kind: 'coding',
    cases: statuses.map((status, i) => ({
      testCaseId: question.testCases[i]?.id ?? i,
      isSample: question.testCases[i]?.isSample ?? false,
      weight: 1,
      status,
      timeMs: 12,
      stdout: '',
      stderr: '',
    })),
    passedCount: passed,
    totalCount: statuses.length,
    passedWeight: passed,
    totalWeight: statuses.length,
    gradedAt: 0,
  } satisfies CodingGradingDetail;
}

const Q1 = mcq(1, { negativeMarks: 0.5 });
const Q2 = subjective(2);
const Q3 = coding(3);
const PAPER = [Q1, Q2, Q3];
const pick = (...ids: string[]) => ({ type: 'mcq' as const, selectedOptionIds: ids });
const write = (text: string) => ({ type: 'subjective' as const, text });
const program = (code: string) => ({ type: 'coding' as const, code });

/** Submitted with a given score, without answers. */
const scored = (name: string, score: number, summary = {}): CandidateSpec => ({
  name,
  attempt: { summary: { score, ...summary } },
});

describe('workbook layout', () => {
  it('has the sheets of the spec in order, each with a frozen, filtered header row', async () => {
    const workbook = await open(
      buildInput({ questions: PAPER, candidates: [scored('Asha', 9), { name: 'Bilal' }] }),
    );
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([...DATA_SHEETS, 'About']);
    for (const name of DATA_SHEETS) {
      const sheet = sheetOf(workbook, name);
      expect(sheet.views[0], name).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect(sheet.getCell('A1').font.bold, name).toBe(true);
      expect(sheet.getCell('A1').fill, name).toMatchObject({ pattern: 'solid' });
      expect((sheet.model as unknown as { merges: string[] }).merges, name).toEqual([]);
      for (let i = 1; i <= sheet.columnCount; i++) expect(sheet.getColumn(i).width, name).toBeGreaterThan(7);
      const lastCell = sheet.getRow(sheet.rowCount).getCell(sheet.columnCount).address;
      expect(sheet.autoFilter, name).toBe(`A1:${lastCell}`);
    }
    expect(sheetOf(workbook, 'Summary').rowCount).toBe(3);
  });

  it('heads every column in plain words', async () => {
    const workbook = await open(buildInput({ questions: PAPER, candidates: [{ name: 'Asha' }] }));
    expect(headers(sheetOf(workbook, 'Summary'))).toEqual([
      'Rank',
      'Name',
      'Email',
      'Roll number',
      'College',
      'Branch',
      'Phone',
      'Status',
      'Score',
      'Max score',
      'Percent',
      'Result',
      'MCQ score',
      'Subjective score',
      'Coding score',
      'Grading status',
      'Time taken (h:mm:ss)',
      'Started (Asia/Kolkata)',
      'Submitted (Asia/Kolkata)',
      'How the attempt ended',
      ...VIOLATION_TYPES.map((type) => eventDef(type).label),
      'Total violations',
      'Other warnings',
      'Total time away (h:mm:ss)',
      'Integrity rating',
      'IP address',
      'Browser and operating system',
    ]);
    expect(headers(sheetOf(workbook, 'Question Scores'))).toEqual([
      'Rank',
      'Name',
      'Email',
      'Roll number',
      'Status',
      'Q1 MCQ (max 2)',
      'Q2 Subjective (max 5)',
      'Q3 Coding (max 10)',
      'Total score',
    ]);
    expect(headers(sheetOf(workbook, 'Violations'))).toEqual([
      'Candidate',
      'Email',
      'Time (Asia/Kolkata)',
      'Event',
      'Severity',
      'Duration (h:mm:ss)',
      'Question no.',
      'Details',
    ]);
  });

  it('describes the test, the time zone and the report on the About sheet', async () => {
    const about = sheetOf(
      await open(buildInput({ questions: PAPER, candidates: [{ name: 'Asha' }] })),
      'About',
    );
    const items = new Map<unknown, ExcelJS.CellValue>();
    about.eachRow((row) => items.set(row.getCell(1).value, row.getCell(2).value));
    expect(items.get('Test')).toBe('Campus Drive 2026');
    expect(items.get('Duration in minutes')).toBe(60);
    expect(items.get('Total marks')).toBe(17);
    expect(items.get('Pass mark')).toBe('50%');
    expect(items.get('Report generated at')).toEqual(wall(2026, 6, 1, 16, 30, 0));
    expect(items.get('Report generated by')).toBe('Asha Admin');
    expect(items.get('Time zone')).toMatch(/^Asia\/Kolkata \(UTC\+05:30 /);
  });

  it.each([
    ['no candidates and no questions', buildInput()],
    ['questions but no candidates', buildInput({ questions: PAPER })],
    ['candidates but no questions', buildInput({ candidates: [{ name: 'Asha' }, scored('Bilal', 0)] })],
  ])('is a valid workbook with %s', async (_name, input) => {
    const workbook = await open(input);
    expect(workbook.worksheets).toHaveLength(6);
    expect(sheetOf(workbook, 'Summary').rowCount).toBe(1 + input.rows.length);
    expect(sheetOf(workbook, 'Questions').rowCount).toBe(1 + input.questions.length);
    expect(sheetOf(workbook, 'Violations').rowCount).toBe(1);
  });
});

describe('Summary', () => {
  const candidate: CandidateSpec = {
    name: 'Zoë 李伟',
    attempt: {
      answers: [
        answer(Q1, pick('o2'), { score: 2, autoScore: 2 }),
        answer(Q2, write('Because.'), { score: 3.5, isManual: true }),
        answer(Q3, program('print(1)'), {
          score: 5,
          autoScore: 5,
          grading: graded(Q3, ['passed', 'timeout']),
        }),
      ],
      events: [
        event(1, 'tab_switch', 5 * MINUTE, { durationMs: 20_000 }),
        event(2, 'tab_switch', 6 * MINUTE, { durationMs: 10_000 }),
        event(3, 'fullscreen_exit', 7 * MINUTE, { durationMs: 5_000 }),
        event(4, 'paste_blocked', 8 * MINUTE, { meta: { length: 412 } }),
        event(5, 'context_menu_blocked', 9 * MINUTE),
      ],
    },
  };

  it('writes every value with its type and number format', async () => {
    const summary = sheetOf(await open(buildInput({ questions: PAPER, candidates: [candidate] })), 'Summary');
    const row = Object.fromEntries(headers(summary).map((h) => [h, cell(summary, 1, h).value]));
    expect(row).toEqual({
      Rank: 1,
      Name: 'Zoë 李伟',
      Email: 'candidate1@college.example',
      'Roll number': 'R1',
      College: 'NIT Trichy',
      Branch: 'CSE',
      Phone: '+91 98765 43210',
      Status: 'Submitted',
      Score: 10.5,
      'Max score': 17,
      Percent: 0.6176,
      Result: 'Pass',
      'MCQ score': 2,
      'Subjective score': 3.5,
      'Coding score': 5,
      'Grading status': 'Complete',
      'Time taken (h:mm:ss)': duration(42 * 60 + 5),
      'Started (Asia/Kolkata)': wall(2026, 6, 1, 15, 30, 0),
      'Submitted (Asia/Kolkata)': wall(2026, 6, 1, 16, 12, 5),
      'How the attempt ended': 'Submitted by candidate',
      'Switched tab or window': 2,
      'Left the test window': 0,
      'Exited fullscreen': 1,
      'Extra monitor connected': 0,
      'Total violations': 3,
      'Other warnings': 1,
      'Total time away (h:mm:ss)': duration(35),
      'Integrity rating': 'Suspicious',
      'IP address': '10.1.2.3',
      'Browser and operating system': 'Chrome 131 on Windows',
    });
    const format = (header: string) => cell(summary, 1, header).numFmt;
    expect(format('Rank')).toBe('0');
    expect(format('Score')).toBe('0.00');
    expect(format('Percent')).toBe('0.00%');
    expect(format('Time taken (h:mm:ss)')).toBe('[h]:mm:ss');
    expect(format('Total time away (h:mm:ss)')).toBe('[h]:mm:ss');
    expect(format('Started (Asia/Kolkata)')).toBe('yyyy-mm-dd hh:mm:ss');
  });

  it('shows wall-clock times of the requested zone, following daylight saving', async () => {
    const at = async (startedAt: number) => {
      const input = buildInput({
        timeZone: 'America/New_York',
        candidates: [scored('Asha', 0, { startedAt })],
      });
      return cell(sheetOf(await open(input), 'Summary'), 1, 'Started (America/New_York)').value;
    };
    expect(await at(Date.UTC(2026, 6, 1, 10, 0, 0))).toEqual(wall(2026, 6, 1, 6, 0, 0));
    expect(await at(Date.UTC(2026, 0, 1, 3, 0, 0))).toEqual(wall(2025, 11, 31, 22, 0, 0));
  });

  it('ranks submitted attempts 1, 2, 2, 4 and lists everyone else after them', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        { name: 'Never Started' },
        scored('Low', 3),
        scored('Tie B', 8),
        { name: 'Still Writing', attempt: { summary: { status: 'in_progress' } } },
        scored('Top', 12),
        scored('Tie A', 8),
      ],
    });
    const summary = sheetOf(await open(input), 'Summary');
    expect(columnValues(summary, 'Name')).toEqual([
      'Top',
      'Tie A',
      'Tie B',
      'Low',
      'Still Writing',
      'Never Started',
    ]);
    expect(columnValues(summary, 'Rank')).toEqual([1, 2, 2, 4, null, null]);
    // A test that is still being written has no score yet, and is not "out of 0" either.
    expect(columnValues(summary, 'Score')).toEqual([12, 8, 8, 3, null, null]);
    expect(columnValues(summary, 'Max score').slice(4)).toEqual([null, null]);
  });

  it('says Pass, Fail, Pending or nothing', async () => {
    const candidates = [
      scored('A passed', 17),
      scored('B passed already', 10, { gradingStatus: 'needs_review' }),
      scored('C pending', 5, { gradingStatus: 'pending' }),
      scored('D failed', 1),
      { name: 'E writing', attempt: { summary: { status: 'in_progress' as const } } },
    ];
    const summary = sheetOf(await open(buildInput({ questions: PAPER, candidates })), 'Summary');
    expect(columnValues(summary, 'Result')).toEqual(['Pass', 'Pass', 'Pending', 'Fail', null]);
    expect(columnValues(summary, 'Grading status')).toEqual([
      'Complete',
      'Waiting for manual marks',
      'Code being graded',
      'Complete',
      null,
    ]);
    const fills = [1, 3, 4].map((i) => JSON.stringify(cell(summary, i, 'Result').fill));
    expect(new Set(fills).size).toBe(3);

    const noPassMark = buildInput({ questions: PAPER, candidates, test: { passPercent: null } });
    expect(columnValues(sheetOf(await open(noPassMark), 'Summary'), 'Result')).toEqual(Array(5).fill(null));
  });

  it('leaves results blank for candidates who have not finished or never started', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        {
          name: 'Writing',
          attempt: { summary: { status: 'in_progress' }, events: [event(1, 'focus_lost', MINUTE)] },
        },
        { name: 'Waiting' },
      ],
    });
    const summary = sheetOf(await open(input), 'Summary');
    expect(columnValues(summary, 'Status')).toEqual(['In progress', 'Not started']);
    for (const header of ['Score', 'Percent', 'MCQ score', 'Time taken (h:mm:ss)', 'How the attempt ended']) {
      expect(columnValues(summary, header), header).toEqual([null, null]);
    }
    expect(columnValues(summary, 'Total violations')).toEqual([1, null]);
    expect(columnValues(summary, 'Integrity rating')).toEqual(['Suspicious', null]);
    expect(columnValues(summary, 'Started (Asia/Kolkata)')).toEqual([wall(2026, 6, 1, 15, 30, 0), null]);
  });

  it('does not claim zero violations for a rule that was switched off', async () => {
    const proctoring = { ...DEFAULT_TEST_SETTINGS.proctoring, blockMultipleMonitors: false };
    const input = buildInput({
      candidates: [scored('Asha', 0)],
      test: { settings: { ...DEFAULT_TEST_SETTINGS, proctoring } },
    });
    const summary = sheetOf(await open(input), 'Summary');
    expect(cell(summary, 1, 'Extra monitor connected').value).toBeNull();
    expect(cell(summary, 1, 'Exited fullscreen').value).toBe(0);
  });
});

describe('Question Scores', () => {
  it('tells unanswered, pending and graded apart', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        {
          name: 'Asha',
          attempt: {
            answers: [
              answer(Q1, pick('o1'), { score: -0.5, autoScore: -0.5 }),
              answer(Q2, write('Text')),
              answer(Q3, null, { score: 0, autoScore: 0 }),
            ],
          },
        },
        {
          name: 'Bilal',
          attempt: {
            answers: [
              answer(Q1, pick('o3'), { score: 0, autoScore: 0 }),
              answer(Q2, write(''), { score: 0 }),
              answer(Q3, program('x'), { gradingPending: true }),
            ],
            summary: { score: -1 },
          },
        },
        {
          name: 'Chen',
          attempt: { answers: [answer(Q1, pick('o2'))], summary: { status: 'in_progress' } },
        },
        { name: 'Divya' },
      ],
    });
    const sheet = sheetOf(await open(input), 'Question Scores');
    const scores = (record: number) =>
      ['Q1 MCQ (max 2)', 'Q2 Subjective (max 5)', 'Q3 Coding (max 10)', 'Total score'].map(
        (header) => cell(sheet, record, header).value,
      );
    expect(columnValues(sheet, 'Name')).toEqual(['Asha', 'Bilal', 'Chen', 'Divya']);
    expect(scores(1)).toEqual([-0.5, 'Pending', null, -0.5]);
    expect(scores(2)).toEqual([0, null, 'Pending', -1]);
    expect(scores(3)).toEqual([null, null, null, null]);
    expect(scores(4)).toEqual([null, null, null, null]);
    expect(cell(sheet, 1, 'Q1 MCQ (max 2)').numFmt).toBe('0.00');
  });

  it('shows marks given by hand to an empty answer, because the total contains them', async () => {
    const input = buildInput({
      questions: [Q2],
      candidates: [{ name: 'Asha', attempt: { answers: [answer(Q2, null, { score: 0, isManual: true })] } }],
    });
    const sheet = sheetOf(await open(input), 'Question Scores');
    expect(cell(sheet, 1, 'Q1 Subjective (max 5)').value).toBe(0);
  });
});

describe('Violations', () => {
  it('lists every event of every attempt in order of time', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        {
          name: 'Asha',
          attempt: {
            events: [
              event(3, 'paste_blocked', 3 * MINUTE, { questionId: 2, meta: { length: 412 } }),
              event(1, 'started', 0),
              event(2, 'tab_switch', MINUTE, { questionId: 3, durationMs: 83_400 }),
              event(4, 'tab_switch', 4 * MINUTE),
            ],
          },
        },
        { name: 'Bilal', attempt: { summary: { score: -1 }, events: [event(5, 'ip_changed', MINUTE)] } },
      ],
    });
    const sheet = sheetOf(await open(input), 'Violations');
    expect(columnValues(sheet, 'Candidate')).toEqual(['Asha', 'Asha', 'Asha', 'Asha', 'Bilal']);
    expect(columnValues(sheet, 'Event')).toEqual([
      'Test started',
      'Switched tab or window',
      'Paste blocked',
      'Switched tab or window',
      'IP address changed',
    ]);
    expect(columnValues(sheet, 'Severity')).toEqual([
      'Information',
      'Violation',
      'Warning',
      'Violation',
      'Information',
    ]);
    expect(columnValues(sheet, 'Question no.')).toEqual([null, 3, 2, null, null]);
    expect(cell(sheet, 2, 'Time (Asia/Kolkata)').value).toEqual(wall(2026, 6, 1, 15, 31, 0));
    expect(cell(sheet, 2, 'Time (Asia/Kolkata)').numFmt).toBe('yyyy-mm-dd hh:mm:ss');
    expect(cell(sheet, 2, 'Duration (h:mm:ss)').value).toEqual(duration(83));
    expect(cell(sheet, 3, 'Details').value).toContain('Length of the text: 412 characters.');
    expect(cell(sheet, 4, 'Duration (h:mm:ss)').value).toBeNull();
    expect(cell(sheet, 4, 'Details').value).toContain('did not return');
  });
});

describe('Responses', () => {
  const multi: McqQuestion = mcq(1, {
    config: { ...Q1.config, correctOptionIds: ['o1', 'o3'], multiSelect: true },
  });
  const code = '# größe 数 😀\nfor i in range(3):\n\tif i:\n\t\tprint("<a & b>", i)\n';

  it('writes one readable row per question for each type', async () => {
    const input = buildInput({
      questions: [multi, Q2, Q3],
      candidates: [
        {
          name: 'Asha',
          attempt: {
            answers: [
              answer(multi, pick('o3', 'o1'), { score: 2, autoScore: 2, timeSpentMs: 61_000 }),
              answer(Q2, write('First line\nSecond line'), {
                score: 4,
                isManual: true,
                graderComment: 'Good, but short.',
              }),
              answer(Q3, program(code), {
                score: 5,
                autoScore: 5,
                grading: graded(Q3, ['passed', 'wrong_answer']),
              }),
            ],
          },
        },
        { name: 'Never Started' },
      ],
    });
    const sheet = sheetOf(await open(input), 'Responses');
    expect(sheet.rowCount).toBe(4);
    expect(columnValues(sheet, 'Question no.')).toEqual([1, 2, 3]);
    expect(columnValues(sheet, 'Type')).toEqual(['MCQ', 'Subjective', 'Coding']);
    expect(columnValues(sheet, 'Answer')).toEqual(['A. Red\nC. Blue', 'First line\nSecond line', code]);
    expect(columnValues(sheet, 'Score')).toEqual([2, 4, 5]);
    expect(columnValues(sheet, 'Automatic score')).toEqual([2, null, 5]);
    expect(columnValues(sheet, 'Manual score')).toEqual([null, 4, null]);
    expect(columnValues(sheet, 'Max score')).toEqual([2, 5, 10]);
    expect(columnValues(sheet, 'Grader comment')).toEqual([null, 'Good, but short.', null]);
    expect(columnValues(sheet, 'Test case results')).toEqual([
      null,
      null,
      '1 of 2 passed\nCase 1 (sample): Passed\nCase 2: Wrong answer',
    ]);
    expect(cell(sheet, 1, 'Time spent (h:mm:ss)').value).toEqual(duration(61));
    expect(cell(sheet, 3, 'Answer').alignment.wrapText).toBe(true);
  });

  it('marks unanswered and ungraded answers', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        {
          name: 'Asha',
          attempt: {
            answers: [
              answer(Q1, null, { score: 0, autoScore: 0 }),
              answer(Q2, write('Text')),
              answer(Q3, program('x'), { gradingPending: true }),
            ],
          },
        },
      ],
    });
    const sheet = sheetOf(await open(input), 'Responses');
    expect(columnValues(sheet, 'Answered')).toEqual(['No', 'Yes', 'Yes']);
    expect(columnValues(sheet, 'Score')).toEqual([0, 'Pending', 'Pending']);
    expect(cell(sheet, 3, 'Test case results').value).toBe('Waiting to be graded');
  });

  it('keeps text that looks like a formula as text, everywhere', async () => {
    const formula = '=HYPERLINK("http://evil.example","Click")';
    const input = buildInput({
      questions: [subjective(1, { body: '=1+1' })],
      candidates: [
        {
          name: formula,
          profile: { rollNumber: '007', college: '@SUM(A1)', phone: '+1', email: '-x@y.example' },
          attempt: { answers: [answer(Q2, write(formula), { score: 1, graderComment: '=2' })] },
        },
      ],
    });
    input.reports[0]!.answers[0]!.question = input.questions[0]!;
    const workbook = await open(input);
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => row.eachCell((c) => expect(c.type).not.toBe(ExcelJS.ValueType.Formula)));
    }
    const summary = sheetOf(workbook, 'Summary');
    for (const [header, value] of [
      ['Name', formula],
      ['Roll number', '007'],
      ['College', '@SUM(A1)'],
      ['Phone', '+1'],
      ['Email', '-x@y.example'],
    ]) {
      expect(cell(summary, 1, header!).type).toBe(ExcelJS.ValueType.String);
      expect(cell(summary, 1, header!).value).toBe(value);
    }
    expect(cell(sheetOf(workbook, 'Responses'), 1, 'Answer').value).toBe(formula);
  });

  it('cuts an answer that does not fit into a cell and survives broken text', async () => {
    const input = buildInput({
      questions: PAPER,
      candidates: [
        {
          name: 'Asha',
          attempt: {
            answers: [
              answer(Q2, write('x'.repeat(40_000)), { score: 1 }),
              answer(Q3, program('a\u0000\u001b\uffff\ud83d b _x0041_ \r\nend'), { score: 1 }),
            ],
          },
        },
      ],
    });
    const sheet = sheetOf(await open(input), 'Responses');
    const long = cell(sheet, 2, 'Answer').value as string;
    expect(long.length).toBeLessThanOrEqual(EXCEL_CELL_CHAR_LIMIT);
    expect(long).toContain('[TRUNCATED: 40,000 characters in total');
    expect(cell(sheet, 3, 'Answer').value).toBe('a\ufffd b _x0041_ \nend');
  });
});

describe('Questions', () => {
  it('shows the answer key and how candidates did', async () => {
    const attempt = (score: number, timeSpentMs: number, q2: Partial<ReturnType<typeof answer>>) => ({
      answers: [
        answer(Q1, pick(score > 0 ? 'o2' : 'o1'), { score, autoScore: score, timeSpentMs }),
        answer(Q2, write('Text'), q2),
        answer(Q3, null, { score: 0, autoScore: 0 }),
      ],
    });
    const input = buildInput({
      questions: PAPER,
      candidates: [
        { name: 'Asha', attempt: attempt(2, 10_000, { score: 3, isManual: true }) },
        { name: 'Bilal', attempt: attempt(-0.5, 30_000, {}) },
        // Not submitted: must not count.
        { name: 'Chen', attempt: { ...attempt(2, 90_000, {}), summary: { status: 'in_progress' } } },
      ],
    });
    const sheet = sheetOf(await open(input), 'Questions');
    expect(columnValues(sheet, 'Question')).toEqual([
      'Pick the right one (1)',
      'Explain it (2)',
      'Program 3\n\nRead a number and print it.',
    ]);
    expect(columnValues(sheet, 'Options')).toEqual(['A. Red\nB. Green\nC. Blue', null, null]);
    expect(columnValues(sheet, 'Correct answer / model answer')).toEqual([
      'B. Green',
      'A model answer.',
      'Scored by 2 test cases (1 sample, 1 hidden).\n\nReference solution:\nprint(input())',
    ]);
    expect(columnValues(sheet, 'Marks')).toEqual([2, 5, 10]);
    expect(columnValues(sheet, 'Negative marks')).toEqual([0.5, 0, 0]);
    expect(columnValues(sheet, 'Candidates who answered')).toEqual([2, 2, 0]);
    expect(columnValues(sheet, 'Average score')).toEqual([0.75, 3, null]);
    expect(columnValues(sheet, 'Fully correct')).toEqual([0.5, 0, null]);
    expect(cell(sheet, 1, 'Fully correct').numFmt).toBe('0.00%');
    expect(cell(sheet, 1, 'Average time (h:mm:ss)').value).toEqual(duration(20));
  });
});

describe('size', () => {
  it('builds 300 candidates x 30 questions without freezing the process', { timeout: 60_000 }, async () => {
    const questions = Array.from({ length: 30 }, (_, i) =>
      i < 20 ? mcq(i + 1) : i < 25 ? subjective(i + 1) : coding(i + 1),
    );
    const input = buildInput({
      questions,
      candidates: Array.from({ length: 300 }, (_, c) => ({
        name: `Candidate ${c}`,
        attempt: {
          answers: questions.map((q) =>
            q.type === 'mcq'
              ? answer(q, pick(c % 2 ? 'o2' : 'o1'), { score: c % 2 ? 2 : 0 })
              : q.type === 'subjective'
                ? answer(q, write(`Essay of ${c} on ${q.id}. ${'More words. '.repeat(100)}`), { score: 3 })
                : answer(q, program(`# ${c} ${q.id}\n${'print("hello")\n'.repeat(60)}`), {
                    score: 5,
                    grading: graded(q, ['passed', 'timeout']),
                  }),
          ),
          events: Array.from({ length: 10 }, (_, e) => event(c * 10 + e, 'tab_switch', e * MINUTE)),
        },
      })),
    });
    const delay = monitorEventLoopDelay({ resolution: 5 });
    // The monitor only counts between two turns of the event loop, so give it one before and one after.
    const turn = () => new Promise((resolve) => setTimeout(resolve, 20));
    delay.enable();
    await turn();
    const startedAt = performance.now();
    const bytes = await buildReportWorkbook(input);
    const elapsed = performance.now() - startedAt;
    await turn();
    delay.disable();
    const longestStallMs = delay.max / 1e6;
    // Typically well under a second with stalls of about 15 ms. Without the pauses the longest stall is
    // most of the total, so a share of it catches that on fast and slow machines alike.
    expect(elapsed).toBeLessThan(30_000);
    expect(longestStallMs).toBeLessThan(Math.max(100, elapsed / 3));

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    expect(sheetOf(workbook, 'Responses').rowCount).toBe(1 + 300 * 30);
    expect(sheetOf(workbook, 'Violations').rowCount).toBe(1 + 300 * 10);
  });
});
