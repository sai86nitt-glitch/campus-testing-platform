/** Enumerations and limits shared by server and web. Keep this file free of runtime dependencies. */

export const QUESTION_TYPES = ['mcq', 'subjective', 'coding'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const TEST_STATUSES = ['draft', 'published', 'closed'] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];

export const ACCESS_MODES = ['open', 'invite'] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

export const FIELD_MODES = ['hidden', 'optional', 'required'] as const;
export type FieldMode = (typeof FIELD_MODES)[number];

export const CANDIDATE_OPTIONAL_FIELDS = ['rollNumber', 'college', 'branch', 'phone'] as const;
export type CandidateOptionalField = (typeof CANDIDATE_OPTIONAL_FIELDS)[number];

export const CANDIDATE_FIELD_LABELS: Record<CandidateOptionalField, string> = {
  rollNumber: 'Roll number',
  college: 'College',
  branch: 'Branch',
  phone: 'Phone',
};

export const ATTEMPT_STATUSES = ['in_progress', 'submitted'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export const SUBMIT_REASONS = ['candidate', 'time_expired', 'violation_limit', 'admin'] as const;
export type SubmitReason = (typeof SUBMIT_REASONS)[number];

export const SUBMIT_REASON_LABELS: Record<SubmitReason, string> = {
  candidate: 'Submitted by candidate',
  time_expired: 'Auto-submitted: time expired',
  violation_limit: 'Auto-submitted: violation limit reached',
  admin: 'Submitted by an admin',
};

export const GRADING_STATUSES = ['pending', 'needs_review', 'complete'] as const;
export type GradingStatus = (typeof GRADING_STATUSES)[number];

export const ADMIN_ROLES = ['owner', 'admin'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const CANDIDATE_SOURCES = ['invited', 'self'] as const;
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number];

export const IMPORT_MODES = ['append', 'replace'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

/** Size and range limits. Validation on both sides must use these. */
export const LIMITS = {
  titleMaxChars: 200,
  descriptionMaxChars: 5_000,
  instructionsMaxChars: 20_000,
  sectionMaxChars: 80,
  questionTitleMaxChars: 200,
  questionBodyMaxChars: 20_000,
  explanationMaxChars: 10_000,
  optionMaxChars: 2_000,
  minOptions: 2,
  maxOptions: 6,
  maxMarks: 1_000,
  subjectiveMaxChars: 20_000,
  modelAnswerMaxChars: 20_000,
  maxWordLimit: 5_000,
  codeMaxBytes: 64 * 1024,
  maxTestCases: 30,
  maxTestCaseWeight: 1_000,
  testCaseInputMaxChars: 200_000,
  testCaseOutputMaxChars: 200_000,
  minDurationMinutes: 1,
  maxDurationMinutes: 600,
  maxQuestionsPerTest: 500,
  maxQuestionsPerImport: 500,
  maxCandidatesPerImport: 5_000,
  uploadMaxBytes: 10 * 1024 * 1024,
  nameMaxChars: 120,
  emailMaxChars: 254,
  candidateFieldMaxChars: 120,
  accessCodeMaxChars: 64,
  passwordMinChars: 10,
  passwordMaxChars: 200,
  graderCommentMaxChars: 5_000,
  maxExtendMinutes: 600,
  /** Max proctor events accepted in a single sync request. */
  maxEventsPerSync: 50,
  /** Max proctor events stored per attempt (further client events are dropped). */
  maxEventsPerAttempt: 2_000,
  eventMetaMaxBytes: 2_000,
  jsonBodyMaxBytes: 2 * 1024 * 1024,
  /** Bulk imports by a signed-in admin (the preview of a 10 MiB workbook is posted back as JSON). */
  adminBulkJsonBodyMaxBytes: 16 * 1024 * 1024,
} as const;

/** Python execution limits (same engine in the browser and on the server). */
export const PYTHON = {
  version: '3.12',
  defaultTimeLimitMs: 10_000,
  minTimeLimitMs: 1_000,
  maxTimeLimitMs: 60_000,
  memoryLimitMb: 256,
  /** Combined stdout + stderr cap per run. */
  maxOutputBytes: 1024 * 1024,
  /** How much of stdout/stderr is kept per test case in grading results. */
  storedOutputChars: 4_000,
  /** Total wall-clock budget for grading one answer across all its test cases. */
  maxGradingMsPerAnswer: 120_000,
  /** Custom stdin size cap for candidate runs. */
  customInputMaxChars: 100_000,
} as const;

/** Timing constants of the exam protocol. */
export const EXAM = {
  /** Heartbeat / max interval between syncs while the exam page is open. */
  heartbeatMs: 15_000,
  /** Debounce before syncing typed text or code. */
  typingDebounceMs: 1_500,
  /** The server accepts writes this long after the deadline (final flush). */
  submitGraceMs: 30_000,
  /** The sweeper finalises attempts this long after their deadline. */
  sweepAfterMs: 35_000,
  /** How often the sweeper runs. */
  sweepIntervalMs: 10_000,
  /** A gap between syncs longer than this is recorded as connection_lost. */
  heartbeatGapMs: 90_000,
  /** A session whose last sync is newer than this is considered alive (takeover vs resume, online dot). */
  sessionAliveMs: 45_000,
  /** Countdown warnings. */
  warnAtMs: [5 * 60_000, 60_000],
} as const;

export const DEFAULT_APP_NAME = 'Campus Testing Platform';
