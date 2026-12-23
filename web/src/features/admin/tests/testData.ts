/** Fixtures for the unit tests of this folder. */
import { DEFAULT_TEST_SETTINGS } from '../../../../../shared/defaults';
import type {
  AttemptSummary,
  Candidate,
  ResultRow,
  ResultsResponse,
  TestDetail,
} from '../../../../../shared/types';

const DAY = 24 * 3_600_000;
export const CREATED = Date.UTC(2026, 0, 5, 9);

export function testDetail(overrides: Partial<TestDetail> = {}): TestDetail {
  return {
    id: 3,
    title: 'Campus test',
    status: 'draft',
    accessMode: 'open',
    durationMinutes: 60,
    startsAt: null,
    endsAt: null,
    createdAt: CREATED,
    updatedAt: CREATED + DAY,
    questionCounts: { mcq: 4, subjective: 0, coding: 1, total: 5 },
    totalMarks: 20,
    candidateCount: 0,
    startedCount: 0,
    inProgressCount: 0,
    submittedCount: 0,
    description: 'About the test',
    instructions: '',
    shareToken: 'share',
    shareUrl: 'https://tests.example.com/t/share',
    accessCode: null,
    passPercent: null,
    settings: structuredClone(DEFAULT_TEST_SETTINGS),
    hasAttempts: false,
    publishBlockers: [],
    ...overrides,
  };
}

export function candidate(id: number, overrides: Partial<Candidate> = {}): Candidate {
  return {
    id,
    testId: 3,
    name: `Candidate ${id}`,
    email: `candidate${id}@example.edu`,
    rollNumber: '',
    college: '',
    branch: '',
    phone: '',
    source: 'invited',
    inviteUrl: `https://tests.example.com/c/invite${id}`,
    createdAt: CREATED,
    ...overrides,
  };
}

const none = { score: 0, max: 0 };
export const attempt = (status: AttemptSummary['status']): AttemptSummary => ({
  id: 70,
  status,
  submitReason: status === 'submitted' ? 'candidate' : null,
  startedAt: CREATED,
  deadlineAt: CREATED + DAY,
  submittedAt: null,
  lastHeartbeatAt: null,
  timeTakenMs: 0,
  gradingStatus: 'complete',
  score: null,
  maxScore: 20,
  percent: null,
  passed: null,
  scoreByType: { mcq: none, subjective: none, coding: none },
  answeredCount: 0,
  questionCount: 5,
  violationCount: 0,
  eventCounts: {},
  awayMs: 0,
  integrity: 'clean',
  ip: null,
  browser: '',
});

export function results(rows: ResultRow[], test: TestDetail = testDetail()): ResultsResponse {
  const count = (status: AttemptSummary['status']) =>
    rows.filter((row) => row.attempt?.status === status).length;
  return {
    test: { ...test, candidateCount: rows.length },
    rows,
    stats: {
      registered: rows.length,
      notStarted: rows.filter((row) => !row.attempt).length,
      inProgress: count('in_progress'),
      submitted: count('submitted'),
      averagePercent: null,
      highestPercent: null,
      passed: null,
      flagged: 0,
      needsReview: 0,
      gradingPending: 0,
    },
    serverNow: CREATED,
  };
}
