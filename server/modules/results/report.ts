/**
 * Excel results report (docs/SPEC.md §9 "Excel report"). A pure function over DTOs: it does not touch the
 * database, so it can be tested with hand-built fixtures. The results router loads the data and calls it.
 */
import { CANDIDATE_FIELD_LABELS, QUESTION_TYPES, SUBMIT_REASON_LABELS } from '../../../shared/constants';
import { INTEGRITY_LABELS } from '../../../shared/integrity';
import {
  eventDef,
  isEventEnabled,
  PROCTOR_EVENT_TYPES,
  VIOLATION_TYPES,
  type Severity,
} from '../../../shared/proctor';
import { round2 } from '../../../shared/scoring';
import type {
  AnswerReview,
  AttemptReport,
  AttemptSummary,
  IntegrityRating,
  Question,
  ResultRow,
  TestDetail,
} from '../../../shared/types';
import { EXCEL_CELL_CHAR_LIMIT, toExcelDateInTimeZone, utcOffsetLabel } from '../../lib/xlsx';
import {
  answerKeyText,
  answerText,
  eventDetails,
  GRADING_LABELS,
  optionsText,
  questionPreview,
  questionText,
  resultLabel,
  SEVERITY_LABELS,
  STATUS_LABELS,
  testCaseText,
  TYPE_LABELS,
} from './report-wording';
import {
  excelDuration,
  ReportWorkbook,
  type CellValue,
  type ReportColumn,
  type ReportSheet,
  type Tone,
} from './report-workbook';

export interface ReportInput {
  appName: string;
  test: TestDetail;
  /** The test's questions in canonical order. */
  questions: Question[];
  /** One row per candidate of the test, including those who never started (attempt = null). */
  rows: ResultRow[];
  /** Full reports for every candidate that has an attempt, in any order (match by candidate.id). */
  reports: AttemptReport[];
  /** IANA time zone used for every date-time cell, e.g. 'Asia/Kolkata'. Already validated. */
  timeZone: string;
  generatedAt: number;
  generatedBy: string;
}

/** One candidate with everything the sheets need, in the order used by all of them. */
interface Entry {
  row: ResultRow;
  attempt: AttemptSummary | null;
  submitted: boolean;
  /** Null for candidates without a submitted, scored attempt. */
  rank: number | null;
  report: AttemptReport | undefined;
}

interface Context {
  input: ReportInput;
  book: ReportWorkbook;
  entries: Entry[];
  questionNumbers: Map<number, number>;
  date(epochMs: number | null | undefined): Date | null;
  dateHeader(label: string): string;
}

/** A column together with the value it shows for one record, so that the two cannot drift apart. */
interface Field<T> extends ReportColumn {
  value(record: T): CellValue;
  tone?(record: T): Tone | undefined;
}

const PENDING = 'Pending';

const RESULT_TONES: Record<string, Tone> = { Pass: 'good', Fail: 'bad', Pending: 'caution' };
const INTEGRITY_TONES: Record<IntegrityRating, Tone> = {
  clean: 'good',
  review: 'caution',
  suspicious: 'bad',
};
const SEVERITY_TONES: Record<Severity, Tone | undefined> = {
  violation: 'bad',
  warning: 'caution',
  info: undefined,
};

/**
 * Builds the .xlsx workbook and returns its bytes. A large test takes seconds, during which the event loop
 * stays responsive (see report-workbook.ts).
 */
export async function buildReportWorkbook(input: ReportInput): Promise<Buffer> {
  const context: Context = {
    input,
    book: new ReportWorkbook({ creator: input.appName, createdAt: input.generatedAt }),
    entries: rankCandidates(input),
    questionNumbers: new Map(input.questions.map((question, index) => [question.id, index + 1])),
    date: (epochMs) => (epochMs == null ? null : toExcelDateInTimeZone(epochMs, input.timeZone)),
    dateHeader: (label) => `${label} (${input.timeZone})`,
  };
  const sheets = new Map<string, ReportSheet>();
  sheets.set('Summary', await writeSummary(context));
  sheets.set('Question Scores', await writeQuestionScores(context));
  sheets.set('Violations', await writeViolations(context));
  sheets.set('Responses', await writeResponses(context));
  sheets.set('Questions', await writeQuestions(context));
  await writeAbout(context, sheets);
  return context.book.finish();
}

/** Submitted attempts by score (ranked 1, 2, 2, 4), then attempts in progress, then the rest; ties by name. */
function rankCandidates(input: ReportInput): Entry[] {
  const reports = new Map(input.reports.map((report) => [report.candidate.id, report]));
  const entries = input.rows.map<Entry>((row) => ({
    row,
    attempt: row.attempt,
    submitted: row.attempt?.status === 'submitted',
    rank: null,
    report: row.attempt ? reports.get(row.candidate.id) : undefined,
  }));
  const group = (entry: Entry) =>
    !entry.attempt ? 3 : !entry.submitted ? 2 : entry.attempt.score === null ? 1 : 0;
  const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  entries.sort(
    (a, b) =>
      group(a) - group(b) ||
      (group(a) === 0 ? b.attempt!.score! - a.attempt!.score! : 0) ||
      collator.compare(a.row.candidate.name, b.row.candidate.name) ||
      a.row.candidate.id - b.row.candidate.id,
  );
  entries.forEach((entry, index) => {
    if (group(entry) !== 0) return;
    const previous = entries[index - 1];
    entry.rank = previous && previous.attempt!.score === entry.attempt!.score ? previous.rank : index + 1;
  });
  return entries;
}

function tonesOf<T>(fields: Field<T>[], record: T): Record<number, Tone | undefined> {
  const tones: Record<number, Tone | undefined> = {};
  fields.forEach((field, index) => {
    if (field.tone) tones[index] = field.tone(record);
  });
  return tones;
}

async function addRecord<T>(sheet: ReportSheet, fields: Field<T>[], record: T): Promise<void> {
  await sheet.addRow(
    fields.map((field) => field.value(record)),
    tonesOf(fields, record),
  );
}

// ───────────────────────────── Summary ─────────────────────────────

async function writeSummary({ input, book, entries, date, dateHeader }: Context): Promise<ReportSheet> {
  const { test } = input;
  /** A value of the attempt that only means something once it is submitted. */
  const whenSubmitted =
    (value: (attempt: AttemptSummary) => CellValue) =>
    ({ submitted, attempt }: Entry) =>
      submitted && attempt ? value(attempt) : null;
  const whenStarted =
    (value: (attempt: AttemptSummary) => CellValue) =>
    ({ attempt }: Entry) =>
      attempt ? value(attempt) : null;

  const fields: Field<Entry>[] = [
    { header: 'Rank', width: 8, format: 'integer', align: 'center', value: (e) => e.rank },
    { header: 'Name', width: 26, value: (e) => e.row.candidate.name },
    { header: 'Email', width: 32, value: (e) => e.row.candidate.email },
    { header: CANDIDATE_FIELD_LABELS.rollNumber, width: 14, value: (e) => e.row.candidate.rollNumber },
    { header: CANDIDATE_FIELD_LABELS.college, width: 24, value: (e) => e.row.candidate.college },
    { header: CANDIDATE_FIELD_LABELS.branch, width: 16, value: (e) => e.row.candidate.branch },
    { header: CANDIDATE_FIELD_LABELS.phone, width: 16, value: (e) => e.row.candidate.phone },
    {
      header: 'Status',
      width: 13,
      value: (e) => STATUS_LABELS[e.attempt?.status ?? 'not_started'],
      tone: (e) => (e.submitted ? undefined : 'muted'),
    },
    { header: 'Score', width: 10, format: 'score', value: whenSubmitted((a) => a.score) },
    // The maximum is fixed when the attempt is scored; until then it is 0, which would read as "out of 0".
    { header: 'Max score', width: 11, format: 'score', value: whenSubmitted((a) => a.maxScore) },
    {
      header: 'Percent',
      width: 11,
      format: 'percent',
      value: whenSubmitted((a) => (a.percent === null ? null : round2(a.percent * 100) / 10_000)),
    },
    {
      header: 'Result',
      width: 11,
      align: 'center',
      value: (e) => resultLabel(e.attempt, test.passPercent),
      tone: (e) => RESULT_TONES[resultLabel(e.attempt, test.passPercent)],
    },
    ...QUESTION_TYPES.map<Field<Entry>>((type) => ({
      header: `${TYPE_LABELS[type]} score`,
      width: 12,
      format: 'score',
      value: whenSubmitted((a) => (a.scoreByType[type].max > 0 ? a.scoreByType[type].score : null)),
    })),
    { header: 'Grading status', width: 25, value: whenSubmitted((a) => GRADING_LABELS[a.gradingStatus]) },
    {
      header: 'Time taken (h:mm:ss)',
      width: 13,
      format: 'duration',
      value: whenSubmitted((a) => excelDuration(a.timeTakenMs)),
    },
    {
      header: dateHeader('Started'),
      width: 20,
      format: 'dateTime',
      align: 'left',
      value: whenStarted((a) => date(a.startedAt)),
    },
    {
      header: dateHeader('Submitted'),
      width: 20,
      format: 'dateTime',
      align: 'left',
      value: whenSubmitted((a) => date(a.submittedAt)),
    },
    {
      header: 'How the attempt ended',
      width: 40,
      value: whenSubmitted((a) => (a.submitReason ? SUBMIT_REASON_LABELS[a.submitReason] : null)),
    },
    ...VIOLATION_TYPES.map<Field<Entry>>((type) => ({
      header: eventDef(type).label,
      width: 13,
      format: 'integer',
      // A zero would claim that nothing happened although nobody was watching for it.
      value: whenStarted(
        (a) => a.eventCounts[type] ?? (isEventEnabled(type, test.settings.proctoring) ? 0 : null),
      ),
    })),
    { header: 'Total violations', width: 12, format: 'integer', value: whenStarted((a) => a.violationCount) },
    // Warnings lower the integrity rating too: without them "Review" next to zero violations looks wrong.
    { header: 'Other warnings', width: 11, format: 'integer', value: whenStarted(warningCount) },
    {
      header: 'Total time away (h:mm:ss)',
      width: 13,
      format: 'duration',
      value: whenStarted((a) => excelDuration(a.awayMs)),
    },
    {
      header: 'Integrity rating',
      width: 16,
      align: 'center',
      value: whenStarted((a) => INTEGRITY_LABELS[a.integrity]),
      tone: (e) => (e.attempt ? INTEGRITY_TONES[e.attempt.integrity] : undefined),
    },
    { header: 'IP address', width: 17, value: whenStarted((a) => a.ip) },
    { header: 'Browser and operating system', width: 28, value: whenStarted((a) => a.browser) },
  ];
  const sheet = book.addSheet('Summary', fields, { frozenColumns: 2, pagesWide: 3 });
  for (const entry of entries) await addRecord(sheet, fields, entry);
  sheet.finish();
  return sheet;
}

function warningCount(attempt: AttemptSummary): number {
  return PROCTOR_EVENT_TYPES.reduce(
    (sum, type) => sum + (eventDef(type).severity === 'warning' ? (attempt.eventCounts[type] ?? 0) : 0),
    0,
  );
}

// ───────────────────────────── Question Scores ─────────────────────────────

async function writeQuestionScores({ input, book, entries }: Context): Promise<ReportSheet> {
  const { questions } = input;
  const columns: ReportColumn[] = [
    { header: 'Rank', width: 8, format: 'integer', align: 'center' },
    { header: 'Name', width: 26 },
    { header: 'Email', width: 32 },
    { header: CANDIDATE_FIELD_LABELS.rollNumber, width: 14 },
    { header: 'Status', width: 13 },
    ...questions.map<ReportColumn>((question, index) => ({
      header: `Q${index + 1} ${TYPE_LABELS[question.type]} (max ${question.marks})`,
      width: 15,
      format: 'score',
      align: 'right',
    })),
    { header: 'Total score', width: 11, format: 'score' },
  ];
  const sheet = book.addSheet('Question Scores', columns, {
    frozenColumns: 2,
    pagesWide: Math.max(1, Math.ceil(questions.length / 15)),
  });
  for (const { row, attempt, submitted, rank, report } of entries) {
    const answers = answersByQuestion(report);
    const scores = questions.map((question) => scoreCell(answers.get(question.id), submitted));
    const tones: Record<number, Tone | undefined> = { 4: submitted ? undefined : 'muted' };
    scores.forEach((score, index) => {
      if (score === PENDING) tones[5 + index] = 'caution';
    });
    await sheet.addRow(
      [
        rank,
        row.candidate.name,
        row.candidate.email,
        row.candidate.rollNumber,
        STATUS_LABELS[attempt?.status ?? 'not_started'],
        ...scores,
        submitted && attempt ? attempt.score : null,
      ],
      tones,
    );
  }
  sheet.finish();
  return sheet;
}

function answersByQuestion(report: AttemptReport | undefined): Map<number, AnswerReview> {
  return new Map(report?.answers.map((answer) => [answer.question.id, answer]));
}

/**
 * Blank for "nothing to score", so that averages over a column count only real answers. Marks that exist
 * without an answer (given by hand, or earned by unchanged starter code) still have to show: they are part
 * of the total.
 */
function scoreCell(answer: AnswerReview | undefined, submitted: boolean): number | typeof PENDING | null {
  if (!answer || !submitted) return null;
  if (!answer.answered && !answer.isManual && !answer.score) return null;
  return answer.score ?? PENDING;
}

// ───────────────────────────── Violations ─────────────────────────────

async function writeViolations({
  book,
  entries,
  questionNumbers,
  date,
  dateHeader,
}: Context): Promise<ReportSheet> {
  const columns: ReportColumn[] = [
    { header: 'Candidate', width: 26 },
    { header: 'Email', width: 32 },
    { header: dateHeader('Time'), width: 20, format: 'dateTime', align: 'left' },
    { header: 'Event', width: 34 },
    { header: 'Severity', width: 13, align: 'center' },
    { header: 'Duration (h:mm:ss)', width: 12, format: 'duration' },
    { header: 'Question no.', width: 13, format: 'integer', align: 'center' },
    { header: 'Details', width: 70, wrap: true },
  ];
  const sheet = book.addSheet('Violations', columns, { frozenColumns: 1 });
  for (const { row, submitted, report } of entries) {
    const events = [...(report?.events ?? [])].sort((a, b) => a.occurredAt - b.occurredAt || a.id - b.id);
    for (const event of events) {
      await sheet.addRow(
        [
          row.candidate.name,
          row.candidate.email,
          date(event.occurredAt),
          eventDef(event.type).label,
          SEVERITY_LABELS[event.severity],
          excelDuration(event.durationMs),
          event.questionId === null ? null : (questionNumbers.get(event.questionId) ?? null),
          eventDetails(event, submitted),
        ],
        { 4: SEVERITY_TONES[event.severity] },
      );
    }
  }
  sheet.finish();
  return sheet;
}

// ───────────────────────────── Responses ─────────────────────────────

async function writeResponses({ input, book, entries }: Context): Promise<ReportSheet> {
  const columns: ReportColumn[] = [
    { header: 'Candidate', width: 26 },
    { header: 'Email', width: 32 },
    { header: CANDIDATE_FIELD_LABELS.rollNumber, width: 14 },
    { header: 'Question no.', width: 13, format: 'integer', align: 'center' },
    { header: 'Type', width: 12 },
    { header: 'Question', width: 40, wrap: true },
    { header: 'Answered', width: 11, align: 'center' },
    { header: 'Answer', width: 70, wrap: true, monospace: true },
    { header: 'Score', width: 10, format: 'score', align: 'right' },
    { header: 'Automatic score', width: 11, format: 'score' },
    { header: 'Manual score', width: 10, format: 'score' },
    { header: 'Max score', width: 11, format: 'score' },
    { header: 'Grader comment', width: 36, wrap: true },
    { header: 'Test case results', width: 34, wrap: true },
    { header: 'Time spent (h:mm:ss)', width: 12, format: 'duration' },
  ];
  const sheet = book.addSheet('Responses', columns, { frozenColumns: 1, pagesWide: 2 });
  const previews = input.questions.map((question) => questionPreview(question));
  for (const { row, submitted, report } of entries) {
    if (!report) continue;
    const answers = answersByQuestion(report);
    for (const [index, question] of input.questions.entries()) {
      const answer = answers.get(question.id);
      const score = scoreCell(answer, submitted);
      await sheet.addRow(
        [
          row.candidate.name,
          row.candidate.email,
          row.candidate.rollNumber,
          index + 1,
          TYPE_LABELS[question.type],
          previews[index]!,
          answer?.answered ? 'Yes' : 'No',
          answerText(question, answer?.response ?? null),
          // Here an unanswered question shows its 0, because "Answered" already says why.
          score ?? (submitted ? (answer?.score ?? null) : null),
          answer?.autoScore ?? null,
          answer?.isManual ? answer.score : null,
          answer?.maxScore ?? question.marks,
          answer?.graderComment ?? null,
          answer ? testCaseText(answer, submitted) : null,
          answer ? excelDuration(answer.timeSpentMs) : null,
        ],
        { 6: answer?.answered ? undefined : 'muted', 8: score === PENDING ? 'caution' : undefined },
      );
    }
  }
  sheet.finish();
  return sheet;
}

// ───────────────────────────── Questions ─────────────────────────────

interface QuestionStats {
  attempted: number;
  timeSpentMs: number;
  graded: number;
  scoreSum: number;
  fullMarks: number;
}

/** Over submitted attempts, counting only candidates who answered the question. */
async function questionStatistics({ book, entries }: Context): Promise<Map<number, QuestionStats>> {
  const stats = new Map<number, QuestionStats>();
  for (const { submitted, report } of entries) {
    if (!submitted || !report) continue;
    for (const answer of report.answers) {
      if (!answer.answered) continue;
      let entry = stats.get(answer.question.id);
      if (!entry) {
        entry = { attempted: 0, timeSpentMs: 0, graded: 0, scoreSum: 0, fullMarks: 0 };
        stats.set(answer.question.id, entry);
      }
      entry.attempted += 1;
      entry.timeSpentMs += answer.timeSpentMs;
      if (answer.score === null) continue;
      entry.graded += 1;
      entry.scoreSum += answer.score;
      if (answer.score >= answer.maxScore) entry.fullMarks += 1;
    }
    await book.breathe();
  }
  return stats;
}

async function writeQuestions(context: Context): Promise<ReportSheet> {
  const columns: ReportColumn[] = [
    { header: 'Question no.', width: 13, format: 'integer', align: 'center' },
    { header: 'Section', width: 18, wrap: true },
    { header: 'Type', width: 12 },
    { header: 'Question', width: 60, wrap: true },
    { header: 'Options', width: 40, wrap: true },
    { header: 'Correct answer / model answer', width: 50, wrap: true },
    { header: 'Marks', width: 10, format: 'score' },
    { header: 'Negative marks', width: 11, format: 'score' },
    { header: 'Candidates who answered', width: 13, format: 'integer' },
    { header: 'Average score', width: 11, format: 'score' },
    { header: 'Fully correct', width: 14, format: 'percent' },
    { header: 'Average time (h:mm:ss)', width: 12, format: 'duration' },
  ];
  const sheet = context.book.addSheet('Questions', columns, { frozenColumns: 1, maxLines: 20 });
  const statistics = await questionStatistics(context);
  for (const [index, question] of context.input.questions.entries()) {
    const stats = statistics.get(question.id);
    await sheet.addRow([
      index + 1,
      question.section,
      TYPE_LABELS[question.type],
      questionText(question),
      optionsText(question),
      answerKeyText(question),
      question.marks,
      question.negativeMarks,
      stats?.attempted ?? 0,
      stats?.graded ? round2(stats.scoreSum / stats.graded) : null,
      stats?.graded ? stats.fullMarks / stats.graded : null,
      stats ? excelDuration(stats.timeSpentMs / stats.attempted) : null,
    ]);
  }
  sheet.finish();
  return sheet;
}

// ───────────────────────────── About ─────────────────────────────

async function writeAbout(
  { input, book, entries, date }: Context,
  sheets: Map<string, ReportSheet>,
): Promise<void> {
  const { test, questions, timeZone, generatedAt } = input;
  const sheet = book.addSheet(
    'About',
    [
      { header: 'Item', width: 30 },
      { header: 'Value', width: 100, wrap: true, align: 'left' },
    ],
    { autoFilter: false, maxLines: 20 },
  );
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const totalMarks = round2(questions.reduce((sum, question) => sum + question.marks, 0));
  const submitted = entries.filter((entry) => entry.submitted).length;
  const inProgress = entries.filter((entry) => entry.attempt && !entry.submitted).length;
  const unfinished = entries.filter(
    (entry) => entry.submitted && entry.attempt?.gradingStatus !== 'complete',
  ).length;

  const lines: [string, CellValue][] = [
    ['Test', test.title],
    ['Duration in minutes', test.durationMinutes],
    ['Questions', questions.length],
    ['Total marks', totalMarks],
    ['Pass mark', test.passPercent === null ? 'No pass mark is set for this test' : `${test.passPercent}%`],
    [
      'Candidates',
      `${entries.length} in total: ${submitted} submitted, ${inProgress} in progress, ` +
        `${entries.length - submitted - inProgress} not started`,
    ],
    [
      'Grading',
      unfinished === 0
        ? 'Complete for every submitted attempt'
        : `${plural(unfinished, 'submitted attempt')} not fully graded yet: scores and ranks can still change`,
    ],
    ['Report generated at', date(generatedAt)],
    ['Report generated by', input.generatedBy],
    ['Generated with', input.appName],
    [
      'Time zone',
      `${timeZone} (${utcOffsetLabel(generatedAt, timeZone)} when this report was generated). ` +
        'All dates and times in this file are local times of this zone.',
    ],
    [
      'Summary sheet',
      'One row per candidate, best score first. Candidates with the same score share a rank. "Pending" means ' +
        'that the pass mark is not reached yet but some answers still wait for marks. A blank violation count ' +
        'means that the rule was switched off for this test.',
    ],
    [
      'Question Scores sheet',
      'The score of every candidate for every question. Blank: not answered. Pending: waiting for marks.',
    ],
    [
      'Violations sheet',
      'Every event recorded during the test. Only events with the severity "Violation" count as violations; ' +
        'warnings and information are listed for context.',
    ],
    [
      'Responses sheet',
      'The answer of every candidate who started, question by question. Rows show the first lines of a long ' +
        'answer: select the cell or make the row taller to read the rest. Answers longer than ' +
        `${EXCEL_CELL_CHAR_LIMIT.toLocaleString('en-US')} characters, the limit of Excel, are cut and marked.`,
    ],
    [
      'Questions sheet',
      'The question paper with the answer key. The figures cover submitted attempts and only candidates who ' +
        'answered the question; averages leave out answers that still wait for marks.',
    ],
    [
      'Integrity rating',
      'Clean: nothing notable was recorded. Review: some violations or warnings, look at the Violations sheet. ' +
        'Suspicious: repeated or long absences, an extra monitor, a second device, or an automatic submission ' +
        'after too many violations. It is a prompt to look closer, not proof of cheating.',
    ],
  ];
  for (const [name, { omittedRows }] of sheets) {
    if (omittedRows > 0) {
      lines.push([
        `${name} sheet is incomplete`,
        `${omittedRows.toLocaleString('en-US')} rows were left out because an Excel sheet cannot hold more rows.`,
      ]);
    }
  }
  for (const line of lines) await sheet.addRow(line);
  sheet.finish();
}
