/**
 * Domain and API data shapes shared by server and web.
 * All timestamps are epoch milliseconds (UTC). All ids are integers unless noted.
 */
import type {
  AccessMode,
  AdminRole,
  AttemptStatus,
  CandidateSource,
  Difficulty,
  FieldMode,
  GradingStatus,
  QuestionType,
  SubmitReason,
  TestStatus,
} from './constants';
import type { ProctorEventType, Severity } from './proctor';

// ───────────────────────────── Admins ─────────────────────────────

export interface AdminUser {
  id: number;
  email: string;
  name: string;
  role: AdminRole;
  isActive: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

// ───────────────────────────── Tests ─────────────────────────────

export interface ProctoringSettings {
  detectTabSwitch: boolean;
  requireFullscreen: boolean;
  blockMultipleMonitors: boolean;
  blockCopyPaste: boolean;
  desktopOnly: boolean;
  /** Violations before automatic submission; 0 = record only. */
  maxViolations: number;
}

export interface CandidateFieldSettings {
  rollNumber: FieldMode;
  college: FieldMode;
  branch: FieldMode;
  phone: FieldMode;
}

export interface TestSettings {
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  candidateFields: CandidateFieldSettings;
  proctoring: ProctoringSettings;
}

export interface QuestionCounts {
  mcq: number;
  subjective: number;
  coding: number;
  total: number;
}

export interface TestSummary {
  id: number;
  title: string;
  status: TestStatus;
  accessMode: AccessMode;
  durationMinutes: number;
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
  updatedAt: number;
  questionCounts: QuestionCounts;
  totalMarks: number;
  candidateCount: number;
  /** Attempts created (in progress + submitted). */
  startedCount: number;
  inProgressCount: number;
  submittedCount: number;
}

export interface TestDetail extends TestSummary {
  description: string;
  instructions: string;
  shareToken: string;
  /** Absolute URL of the open link (/t/:shareToken). Present for both access modes. */
  shareUrl: string;
  accessCode: string | null;
  passPercent: number | null;
  settings: TestSettings;
  /** True once any attempt exists: structural question edits are blocked (SPEC §4). */
  hasAttempts: boolean;
  /** Reasons the test cannot be published yet (empty when publishable). */
  publishBlockers: string[];
}

export interface TestInput {
  title: string;
  description?: string;
  instructions?: string;
  durationMinutes: number;
  accessMode?: AccessMode;
  accessCode?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
  passPercent?: number | null;
  settings?: TestSettings;
}

export type TestPatch = Partial<TestInput>;

// ───────────────────────────── Questions (admin view) ─────────────────────────────

export interface McqOption {
  /** Stable id (answers reference it). */
  id: string;
  text: string;
}

export interface McqConfig {
  options: McqOption[];
  correctOptionIds: string[];
  multiSelect: boolean;
}

export interface SubjectiveConfig {
  maxWords: number | null;
  modelAnswer: string;
}

export interface CodingConfig {
  starterCode: string;
  referenceSolution: string;
  timeLimitMs: number;
}

export interface TestCase {
  id: number;
  input: string;
  expectedOutput: string;
  isSample: boolean;
  weight: number;
}

interface QuestionBase {
  id: number;
  testId: number;
  /** 0-based position in the test's canonical order. */
  position: number;
  section: string;
  /** Short title; required for coding questions, optional otherwise. */
  title: string;
  /** Markdown. */
  body: string;
  marks: number;
  /** Deducted for a wrong MCQ answer; 0 for other types. */
  negativeMarks: number;
  difficulty: Difficulty | null;
  explanation: string;
  createdAt: number;
  updatedAt: number;
}

export interface McqQuestion extends QuestionBase {
  type: 'mcq';
  config: McqConfig;
}
export interface SubjectiveQuestion extends QuestionBase {
  type: 'subjective';
  config: SubjectiveConfig;
}
export interface CodingQuestion extends QuestionBase {
  type: 'coding';
  config: CodingConfig;
  testCases: TestCase[];
}
export type Question = McqQuestion | SubjectiveQuestion | CodingQuestion;

// Inputs (create / update / bulk import). Validated by shared/schemas.ts.

interface QuestionInputBase {
  section?: string;
  title?: string;
  body: string;
  marks: number;
  difficulty?: Difficulty | null;
  explanation?: string;
}

export interface McqQuestionInput extends QuestionInputBase {
  type: 'mcq';
  negativeMarks?: number;
  /** `id` is present only when updating an existing option; new options get ids from the server. */
  options: { id?: string; text: string }[];
  /** Indexes into `options`. */
  correctOptionIndexes: number[];
  /** Defaults to `correctOptionIndexes.length > 1`. Must be true when more than one option is correct. */
  multiSelect?: boolean;
}

export interface SubjectiveQuestionInput extends QuestionInputBase {
  type: 'subjective';
  maxWords?: number | null;
  modelAnswer?: string;
}

export interface TestCaseInput {
  input: string;
  expectedOutput: string;
  isSample: boolean;
  weight?: number;
}

export interface CodingQuestionInput extends QuestionInputBase {
  type: 'coding';
  starterCode?: string;
  referenceSolution?: string;
  timeLimitMs?: number;
  testCases: TestCaseInput[];
}

export type QuestionInput = McqQuestionInput | SubjectiveQuestionInput | CodingQuestionInput;

// ───────────────────────────── Import (Excel / CSV) ─────────────────────────────

export interface ImportIssue {
  level: 'error' | 'warning';
  /** Sheet name as it appears in the file ('' for file-level issues). */
  sheet: string;
  /** 1-based spreadsheet row, or null for sheet/file-level issues. */
  row: number | null;
  /** Column header as shown in the template, or null. */
  column: string | null;
  message: string;
}

export interface ImportedQuestion {
  /** Where the question came from, for the preview table. */
  source: { sheet: string; row: number; ref?: string };
  question: QuestionInput;
  /**
   * Coding only: indexes of test cases whose expected output is missing and must be generated from the
   * reference solution before the question can be imported.
   */
  missingExpectedOutputs?: number[];
}

export interface QuestionImportPreview {
  fileName: string;
  questions: ImportedQuestion[];
  issues: ImportIssue[];
  counts: QuestionCounts;
  errorCount: number;
  warningCount: number;
}

export interface CandidateInput {
  name: string;
  email: string;
  rollNumber?: string;
  college?: string;
  branch?: string;
  phone?: string;
}

export interface CandidateImportPreview {
  fileName: string;
  candidates: { source: { row: number }; candidate: CandidateInput }[];
  issues: ImportIssue[];
  errorCount: number;
  warningCount: number;
}

// ───────────────────────────── Candidates & attempts (admin view) ─────────────────────────────

export interface Candidate {
  id: number;
  testId: number;
  name: string;
  email: string;
  rollNumber: string;
  college: string;
  branch: string;
  phone: string;
  source: CandidateSource;
  /** Absolute URL of the personal link (/c/:inviteToken). */
  inviteUrl: string;
  createdAt: number;
}

export interface ScorePart {
  score: number;
  max: number;
}

export type IntegrityRating = 'clean' | 'review' | 'suspicious';

export interface AttemptSummary {
  id: number;
  status: AttemptStatus;
  submitReason: SubmitReason | null;
  startedAt: number;
  deadlineAt: number;
  submittedAt: number | null;
  lastHeartbeatAt: number | null;
  /** submittedAt − startedAt for submitted attempts; now − startedAt while in progress. */
  timeTakenMs: number;
  gradingStatus: GradingStatus;
  /**
   * Null while the attempt is in progress. After submission: the sum of the answer scores known so far
   * (answers still waiting for the grader or for manual marks count as 0); `gradingStatus` says whether
   * it is final.
   */
  score: number | null;
  maxScore: number;
  /** score ÷ maxScore × 100, 2 decimals; null when score is null or maxScore is 0. */
  percent: number | null;
  /**
   * Null when the test has no pass mark or the attempt is in progress. Otherwise true as soon as
   * percent >= passPercent, false only once gradingStatus is 'complete', and null in between.
   */
  passed: boolean | null;
  scoreByType: Record<QuestionType, ScorePart>;
  answeredCount: number;
  questionCount: number;
  violationCount: number;
  /** Count of stored events per type (types with zero occurrences may be absent). */
  eventCounts: Partial<Record<ProctorEventType, number>>;
  /** Total duration of away episodes (tab_switch + focus_lost + fullscreen_exit). */
  awayMs: number;
  integrity: IntegrityRating;
  ip: string | null;
  /** Human-readable browser/OS summary, e.g. "Chrome 131 on Windows". */
  browser: string;
}

export interface ResultRow {
  candidate: Candidate;
  attempt: AttemptSummary | null;
}

export interface ResultsStats {
  registered: number;
  notStarted: number;
  inProgress: number;
  submitted: number;
  /** Over submitted attempts with a score. */
  averagePercent: number | null;
  highestPercent: number | null;
  passed: number | null;
  flagged: number;
  needsReview: number;
  gradingPending: number;
}

export interface ResultsResponse {
  test: TestDetail;
  rows: ResultRow[];
  stats: ResultsStats;
  serverNow: number;
}

// ───────────────────────────── Answers ─────────────────────────────

export type AnswerResponse =
  | { type: 'mcq'; selectedOptionIds: string[] }
  | { type: 'subjective'; text: string }
  | { type: 'coding'; code: string };

export type CaseStatus =
  | 'passed'
  | 'wrong_answer'
  | 'runtime_error'
  | 'timeout'
  | 'memory_limit'
  | 'output_limit'
  | 'internal_error'
  | 'not_run';

export interface CaseResult {
  testCaseId: number;
  isSample: boolean;
  weight: number;
  status: CaseStatus;
  timeMs: number;
  /** Truncated to PYTHON.storedOutputChars. */
  stdout: string;
  stderr: string;
}

export interface CodingGradingDetail {
  kind: 'coding';
  cases: CaseResult[];
  passedCount: number;
  totalCount: number;
  passedWeight: number;
  totalWeight: number;
  gradedAt: number;
  /** Set when grading could not run at all (after retries). */
  error?: string;
}

export interface AnswerReview {
  answerId: number;
  question: Question;
  response: AnswerResponse | null;
  /** True when the candidate gave a non-blank response. */
  answered: boolean;
  /** Null while grading is pending (coding) or awaiting manual marks (subjective). */
  score: number | null;
  maxScore: number;
  /** The automatic score, kept even when a manual override exists (null when not auto-gradable/graded). */
  autoScore: number | null;
  isManual: boolean;
  graderComment: string;
  gradedByName: string | null;
  gradedAt: number | null;
  timeSpentMs: number;
  flagged: boolean;
  visited: boolean;
  grading: CodingGradingDetail | null;
  /** Coding only: whether a grading job is queued or running. */
  gradingPending: boolean;
}

export interface ProctorEvent {
  id: number;
  type: ProctorEventType;
  severity: Severity;
  occurredAt: number;
  /** Null for instantaneous events and for episodes that never ended. */
  durationMs: number | null;
  questionId: number | null;
  meta: Record<string, unknown> | null;
}

export interface AttemptReport {
  test: Pick<TestDetail, 'id' | 'title' | 'durationMinutes' | 'passPercent' | 'settings'>;
  candidate: Candidate;
  attempt: AttemptSummary & { userAgent: string; clientInfo: ClientInfo | null; extraTimeMs: number };
  answers: AnswerReview[];
  events: ProctorEvent[];
  serverNow: number;
}

export interface GradeInput {
  /** Null clears a manual override (the automatic score applies again). */
  score: number | null;
  comment?: string;
}

// ───────────────────────────── Candidate-facing ─────────────────────────────

export interface PublicTestInfo {
  title: string;
  description: string;
  durationMinutes: number;
  accessMode: AccessMode;
  questionCounts: QuestionCounts;
  totalMarks: number;
  candidateFields: CandidateFieldSettings;
  accessCodeRequired: boolean;
  proctoring: ProctoringSettings;
  /** Whether a new attempt could start right now, and if not, why. */
  availability: TestAvailability;
  startsAt: number | null;
  endsAt: number | null;
  serverNow: number;
  appName: string;
}

export type TestAvailability =
  { open: true } | { open: false; reason: 'not_published' | 'not_started_yet' | 'window_closed' | 'closed' };

export interface RegisterRequest extends CandidateInput {
  accessCode?: string;
}

export interface RegisterResponse {
  inviteToken: string;
}

export type CandidateAttemptState = 'not_started' | 'in_progress' | 'submitted';

export interface CandidateHome {
  candidate: { name: string; email: string };
  test: PublicTestInfo & { instructions: string };
  attemptState: CandidateAttemptState;
  /** Present when in progress. */
  remainingMs: number | null;
  /** Present when submitted. */
  submittedAt: number | null;
  submitReason: SubmitReason | null;
}

export interface ClientInfo {
  userAgent: string;
  platform: string;
  language: string;
  timeZone: string;
  screenWidth: number;
  screenHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  /** screen.isExtended when the browser supports it, else null. */
  isExtended: boolean | null;
  touchPoints: number;
  /** navigator.userAgentData?.mobile (Chromium browsers); null or absent when the browser does not expose it. */
  uaMobile?: boolean | null;
  /** matchMedia('(pointer: coarse)'): the PRIMARY pointer is a finger (touchscreen laptops report false). */
  pointerCoarse?: boolean;
  /** matchMedia('(hover: none)'): the primary pointer cannot hover. */
  hoverNone?: boolean;
  /**
   * A random identifier this browser profile keeps in localStorage (no meaning beyond "the same browser as
   * before"). Lets a resume tell a candidate coming back in the same browser from the test being opened in
   * another one. Absent when the browser does not allow storage.
   */
  browserId?: string;
}

export interface StartRequest {
  clientInfo: ClientInfo;
}

export interface StartResponse {
  attemptToken: string;
  exam: ExamPayload;
  /** False when this request created the attempt, true when it continued one. Absent on older servers. */
  resumed?: boolean;
}

interface ExamQuestionBase {
  id: number;
  section: string;
  title: string;
  body: string;
  marks: number;
}

export interface ExamMcqQuestion extends ExamQuestionBase {
  type: 'mcq';
  negativeMarks: number;
  /** In this attempt's display order. */
  options: McqOption[];
  multiSelect: boolean;
}
export interface ExamSubjectiveQuestion extends ExamQuestionBase {
  type: 'subjective';
  maxWords: number | null;
}
export interface ExamCodingQuestion extends ExamQuestionBase {
  type: 'coding';
  starterCode: string;
  timeLimitMs: number;
  sampleCases: { input: string; expectedOutput: string }[];
}
export type ExamQuestion = ExamMcqQuestion | ExamSubjectiveQuestion | ExamCodingQuestion;

export interface ExamAnswerState {
  response: AnswerResponse | null;
  flagged: boolean;
  visited: boolean;
  /** Last sequence number the server stored for this question (client continues above it). */
  seq: number;
  timeSpentMs: number;
}

export interface ExamPayload {
  attemptId: number;
  status: AttemptStatus;
  submitReason: SubmitReason | null;
  candidate: { name: string; email: string };
  test: { title: string; instructions: string; durationMinutes: number; proctoring: ProctoringSettings };
  /** In this attempt's order. */
  questions: ExamQuestion[];
  /** Keyed by question id. Every question has an entry. */
  answers: Record<number, ExamAnswerState>;
  startedAt: number;
  deadlineAt: number;
  serverNow: number;
  remainingMs: number;
  violationCount: number;
  maxViolations: number;
  appName: string;
}

export interface SyncAnswer {
  questionId: number;
  /** Null = cleared. */
  response: AnswerResponse | null;
  flagged: boolean;
  visited: boolean;
  /** Per-question counter, strictly increasing on every local change. Stale writes are ignored. */
  seq: number;
}

export interface ProctorEventInput {
  /** Client-generated unique id (uuid); re-sending the same id updates the stored event. */
  id: string;
  type: ProctorEventType;
  /** Client wall-clock time (epoch ms) when the event or episode started. */
  clientTime: number;
  /** Null while an episode is still ongoing. */
  durationMs?: number | null;
  questionId?: number | null;
  meta?: Record<string, unknown> | null;
}

export interface SyncRequest {
  /** Client wall clock at send time; used to translate event times to server time. */
  clientNow: number;
  currentQuestionId?: number | null;
  answers?: SyncAnswer[];
  /** Cumulative milliseconds spent per question id (absolute totals, idempotent). */
  timeSpentMs?: Record<number, number>;
  events?: ProctorEventInput[];
}

export interface SyncResponse {
  status: AttemptStatus;
  submitReason: SubmitReason | null;
  serverNow: number;
  deadlineAt: number;
  remainingMs: number;
  violationCount: number;
  maxViolations: number;
  /** Highest stored seq per question id for the answers in this request. */
  ackedSeqs: Record<number, number>;
  /** Client event ids stored (or already known) from this request. */
  ackedEventIds: string[];
}

export interface SubmitResponse extends SyncResponse {
  status: 'submitted';
  submittedAt: number;
  answeredCount: number;
  questionCount: number;
}

// ───────────────────────────── Python runner ─────────────────────────────

export type RunStatus =
  'ok' | 'runtime_error' | 'timeout' | 'memory_limit' | 'output_limit' | 'internal_error';

export interface RunResult {
  status: RunStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timeMs: number;
  outputTruncated: boolean;
}

export interface AdminRunRequest {
  code: string;
  inputs: string[];
  timeLimitMs?: number;
}

export interface AdminRunResponse {
  results: RunResult[];
}

// ───────────────────────────── Misc ─────────────────────────────

export interface AppInfo {
  appName: string;
  version: string;
}

export interface ApiErrorBody {
  error: {
    /** Stable machine-readable code, e.g. 'validation_error', 'not_found', 'session_superseded'. */
    code: string;
    message: string;
    details?: unknown;
  };
}
