/** Hand-built inputs for the tests of the Excel report. The DTOs are derived the way the results API does. */
import { DEFAULT_TEST_SETTINGS } from '../../../shared/defaults';
import { rateIntegrity, totalAwayMs } from '../../../shared/integrity';
import { eventDef, type ProctorEventType } from '../../../shared/proctor';
import { isAnswered, percentOf, round2 } from '../../../shared/scoring';
import type {
  AnswerResponse,
  AnswerReview,
  AttemptReport,
  AttemptSummary,
  Candidate,
  CodingQuestion,
  McqQuestion,
  ProctorEvent,
  Question,
  ResultRow,
  SubjectiveQuestion,
  TestDetail,
} from '../../../shared/types';
import type { ReportInput } from './report';

/** 2026-07-01 10:00:00 UTC: 15:30 in Kolkata, 06:00 in New York (daylight saving time). */
export const STARTED_AT = Date.UTC(2026, 6, 1, 10, 0, 0);
export const MINUTE = 60_000;

const base = { testId: 1, section: '', title: '', negativeMarks: 0, difficulty: null, explanation: '' };
const stamps = { createdAt: STARTED_AT, updatedAt: STARTED_AT };

export function mcq(id: number, overrides: Partial<McqQuestion> = {}): McqQuestion {
  return {
    ...base,
    ...stamps,
    id,
    type: 'mcq',
    position: id - 1,
    body: `Pick the right one (${id})`,
    marks: 2,
    config: {
      options: [
        { id: 'o1', text: 'Red' },
        { id: 'o2', text: 'Green' },
        { id: 'o3', text: 'Blue' },
      ],
      correctOptionIds: ['o2'],
      multiSelect: false,
    },
    ...overrides,
  };
}

export function subjective(id: number, overrides: Partial<SubjectiveQuestion> = {}): SubjectiveQuestion {
  return {
    ...base,
    ...stamps,
    id,
    type: 'subjective',
    position: id - 1,
    body: `Explain it (${id})`,
    marks: 5,
    config: { maxWords: null, modelAnswer: 'A model answer.' },
    ...overrides,
  };
}

export function coding(id: number, overrides: Partial<CodingQuestion> = {}): CodingQuestion {
  return {
    ...base,
    ...stamps,
    id,
    type: 'coding',
    position: id - 1,
    title: `Program ${id}`,
    body: 'Read a number and print it.',
    marks: 10,
    config: { starterCode: '', referenceSolution: 'print(input())', timeLimitMs: 10_000 },
    testCases: [
      { id: 1, input: '1', expectedOutput: '1', isSample: true, weight: 1 },
      { id: 2, input: '2', expectedOutput: '2', isSample: false, weight: 1 },
    ],
    ...overrides,
  };
}

export function answer(
  question: Question,
  response: AnswerResponse | null,
  overrides: Partial<AnswerReview> = {},
): AnswerReview {
  return {
    answerId: question.id,
    question,
    response,
    answered: isAnswered(response, question.type === 'coding' ? question.config.starterCode : ''),
    score: null,
    maxScore: question.marks,
    autoScore: null,
    isManual: false,
    graderComment: '',
    gradedByName: null,
    gradedAt: null,
    timeSpentMs: 30_000,
    flagged: false,
    visited: true,
    grading: null,
    gradingPending: false,
    ...overrides,
  };
}

export function event(
  id: number,
  type: ProctorEventType,
  offsetMs: number,
  overrides: Partial<ProctorEvent> = {},
): ProctorEvent {
  return {
    id,
    type,
    severity: eventDef(type).severity,
    occurredAt: STARTED_AT + offsetMs,
    durationMs: null,
    questionId: null,
    meta: null,
    ...overrides,
  };
}

export interface CandidateSpec {
  name: string;
  profile?: Partial<Candidate>;
  /** Absent: the candidate never started. */
  attempt?: {
    answers?: AnswerReview[];
    events?: ProctorEvent[];
    summary?: Partial<AttemptSummary>;
  };
}

export function buildInput(
  options: {
    questions?: Question[];
    candidates?: CandidateSpec[];
    test?: Partial<TestDetail>;
    timeZone?: string;
  } = {},
): ReportInput {
  const questions = options.questions ?? [];
  const totalMarks = questions.reduce((sum, question) => sum + question.marks, 0);
  const ofType = (type: Question['type']) => questions.filter((question) => question.type === type);
  const test: TestDetail = {
    ...stamps,
    id: 1,
    title: 'Campus Drive 2026',
    status: 'published',
    accessMode: 'open',
    durationMinutes: 60,
    startsAt: null,
    endsAt: null,
    questionCounts: {
      mcq: ofType('mcq').length,
      subjective: ofType('subjective').length,
      coding: ofType('coding').length,
      total: questions.length,
    },
    totalMarks,
    candidateCount: options.candidates?.length ?? 0,
    startedCount: 0,
    inProgressCount: 0,
    submittedCount: 0,
    description: '',
    instructions: '',
    shareToken: 'share',
    shareUrl: 'https://tests.example/t/share',
    accessCode: null,
    passPercent: 50,
    settings: DEFAULT_TEST_SETTINGS,
    hasAttempts: false,
    publishBlockers: [],
    ...options.test,
  };

  const rows: ResultRow[] = [];
  const reports: AttemptReport[] = [];
  (options.candidates ?? []).forEach((spec, index) => {
    const id = index + 1;
    const candidate: Candidate = {
      id,
      testId: 1,
      name: spec.name,
      email: `candidate${id}@college.example`,
      rollNumber: `R${id}`,
      college: 'NIT Trichy',
      branch: 'CSE',
      phone: '+91 98765 43210',
      source: 'self',
      inviteUrl: `https://tests.example/c/${id}`,
      createdAt: STARTED_AT - MINUTE,
      ...spec.profile,
    };
    if (!spec.attempt) {
      rows.push({ candidate, attempt: null });
      return;
    }
    const { answers = [], events = [] } = spec.attempt;
    const attempt = summarize(id, questions, answers, events, test.passPercent, spec.attempt.summary ?? {});
    rows.push({ candidate, attempt });
    reports.push({
      test,
      candidate,
      attempt: { ...attempt, userAgent: 'test', clientInfo: null, extraTimeMs: 0 },
      answers,
      events,
      serverNow: STARTED_AT + 60 * MINUTE,
    });
  });
  return {
    appName: 'Campus Testing Platform',
    test,
    questions,
    rows,
    // The builder must not depend on the order of the reports.
    reports: reports.reverse(),
    timeZone: options.timeZone ?? 'Asia/Kolkata',
    generatedAt: STARTED_AT + 60 * MINUTE,
    generatedBy: 'Asha Admin',
  };
}

function summarize(
  id: number,
  questions: Question[],
  answers: AnswerReview[],
  events: ProctorEvent[],
  passPercent: number | null,
  overrides: Partial<AttemptSummary>,
): AttemptSummary {
  const status = overrides.status ?? 'submitted';
  const submitted = status === 'submitted';
  const submittedAt = submitted ? (overrides.submittedAt ?? STARTED_AT + 42 * MINUTE + 5_000) : null;
  const submitReason = submitted ? (overrides.submitReason ?? 'candidate') : null;
  const sum = (type?: Question['type']) =>
    round2(
      answers
        .filter((a) => !type || a.question.type === type)
        .reduce((total, a) => total + (a.score ?? 0), 0),
    );
  const max = (type?: Question['type']) =>
    questions.filter((q) => !type || q.type === type).reduce((total, q) => total + q.marks, 0);
  const gradingStatus =
    overrides.gradingStatus ??
    (answers.some((a) => a.gradingPending)
      ? 'pending'
      : answers.some((a) => a.answered && a.score === null)
        ? 'needs_review'
        : 'complete');
  const score = submitted ? (overrides.score ?? sum()) : null;
  const percent = percentOf(score, max());
  const eventCounts: AttemptSummary['eventCounts'] = {};
  for (const e of events) eventCounts[e.type] = (eventCounts[e.type] ?? 0) + 1;
  const violationCount = events.filter((e) => e.severity === 'violation').length;
  const awayMs = totalAwayMs(events, submittedAt ?? STARTED_AT + 60 * MINUTE);
  const reached = percent !== null && passPercent !== null && percent >= passPercent;
  return {
    id,
    status,
    submitReason,
    startedAt: STARTED_AT,
    deadlineAt: STARTED_AT + 60 * MINUTE,
    submittedAt,
    lastHeartbeatAt: submittedAt,
    timeTakenMs: (submittedAt ?? STARTED_AT + 60 * MINUTE) - STARTED_AT,
    gradingStatus,
    score,
    maxScore: max(),
    percent,
    passed:
      !submitted || passPercent === null || percent === null
        ? null
        : reached
          ? true
          : gradingStatus === 'complete'
            ? false
            : null,
    scoreByType: {
      mcq: { score: sum('mcq'), max: max('mcq') },
      subjective: { score: sum('subjective'), max: max('subjective') },
      coding: { score: sum('coding'), max: max('coding') },
    },
    answeredCount: answers.filter((a) => a.answered).length,
    questionCount: questions.length,
    violationCount,
    eventCounts,
    awayMs,
    integrity: rateIntegrity({ violationCount, awayMs, eventCounts, submitReason }),
    ip: '10.1.2.3',
    browser: 'Chrome 131 on Windows',
    ...overrides,
  };
}
