/** Sample data for the tests in this folder. */
import { DEFAULT_TEST_SETTINGS } from '../../../../../../shared/defaults';
import type {
  AttemptSummary,
  CodingQuestion,
  McqQuestion,
  Question,
  ResultRow,
  ResultsResponse,
  SubjectiveQuestion,
  TestDetail,
} from '../../../../../../shared/types';

const T0 = Date.UTC(2026, 0, 5);

const base = {
  testId: 3,
  section: '',
  title: '',
  marks: 2,
  negativeMarks: 0,
  difficulty: null,
  explanation: '',
  createdAt: T0,
  updatedAt: T0,
};

export function mcq(id: number, change: Partial<McqQuestion> = {}): McqQuestion {
  return {
    ...base,
    id,
    position: id - 1,
    type: 'mcq',
    body: `Question number ${id}`,
    config: {
      options: [
        { id: 'o1', text: 'Red' },
        { id: 'o2', text: 'Green' },
        { id: 'o3', text: 'Blue' },
      ],
      correctOptionIds: ['o2'],
      multiSelect: false,
    },
    ...change,
  };
}

export function subjective(id: number, change: Partial<SubjectiveQuestion> = {}): SubjectiveQuestion {
  return {
    ...base,
    id,
    position: id - 1,
    type: 'subjective',
    body: 'Explain recursion',
    config: { maxWords: 100, modelAnswer: 'Calls itself' },
    ...change,
  };
}

export function coding(id: number, change: Partial<CodingQuestion> = {}): CodingQuestion {
  return {
    ...base,
    id,
    position: id - 1,
    type: 'coding',
    title: 'Double it',
    body: 'Print the double',
    marks: 10,
    config: { starterCode: '', referenceSolution: 'print(int(input()) * 2)', timeLimitMs: 3000 },
    testCases: [
      { id: 1, input: '2\n', expectedOutput: '4\n', isSample: true, weight: 1 },
      { id: 2, input: '5\n', expectedOutput: '10\n', isSample: false, weight: 3 },
    ],
    ...change,
  };
}

export function testDetail(questions: Question[], change: Partial<TestDetail> = {}): TestDetail {
  return {
    id: 3,
    title: 'Java basics',
    status: 'draft',
    accessMode: 'open',
    durationMinutes: 60,
    startsAt: null,
    endsAt: null,
    createdAt: T0,
    updatedAt: T0,
    questionCounts: { mcq: 0, subjective: 0, coding: 0, total: questions.length },
    totalMarks: 0,
    candidateCount: 0,
    startedCount: 0,
    inProgressCount: 0,
    submittedCount: 0,
    description: '',
    instructions: '',
    shareToken: 'abc',
    shareUrl: 'http://localhost/t/abc',
    accessCode: null,
    passPercent: null,
    settings: DEFAULT_TEST_SETTINGS,
    hasAttempts: false,
    publishBlockers: [],
    ...change,
  };
}

/** Results with one submitted attempt per entry; only what the re-grade reads is filled in. */
export function results(
  attempts: (Pick<AttemptSummary, 'id' | 'score'> & Partial<AttemptSummary>)[],
): ResultsResponse {
  const rows = attempts.map((attempt) => ({
    candidate: { id: attempt.id },
    attempt: { status: 'submitted', gradingStatus: 'complete', maxScore: 10, ...attempt },
  }));
  return { rows: rows as ResultRow[] } as ResultsResponse;
}
