/**
 * The HTTP API contract: every JSON route with its params, query, body and response type.
 *
 * - The server implements exactly these routes (server/app.ts mounts the routers).
 * - The web app calls them through the typed client in web/src/lib/api.ts, which is generic over this map.
 * - Errors use `ApiErrorBody` ({ error: { code, message, details? } }) with the status codes listed in
 *   ERROR_CODES below.
 * - Binary downloads and multipart uploads are listed in DOWNLOAD_ROUTES / UPLOAD_ROUTES.
 *
 * Auth: `/api/admin/*` needs the admin session cookie (except login); `/api/attempt/*` needs
 * `Authorization: Bearer <attemptToken>`; `/api/public/*` and `/api/candidate/*` need nothing but the
 * token in the path.
 */
import type { ImportMode, TestStatus } from './constants';
import type {
  AdminRunRequest,
  AdminRunResponse,
  AdminUser,
  AnswerReview,
  AppInfo,
  AttemptReport,
  AttemptSummary,
  Candidate,
  CandidateHome,
  CandidateImportPreview,
  CandidateInput,
  ExamPayload,
  GradeInput,
  PublicTestInfo,
  Question,
  QuestionImportPreview,
  QuestionInput,
  RegisterRequest,
  RegisterResponse,
  ResultsResponse,
  StartRequest,
  StartResponse,
  SubmitResponse,
  SyncRequest,
  SyncResponse,
  TestDetail,
  TestInput,
  TestPatch,
  TestSummary,
} from './types';
import type { AdminRole } from './constants';

type Ok = { ok: true };

export interface ApiRoutes {
  // ── public ──
  'GET /api/public/app': { response: AppInfo };
  'GET /api/public/tests/:shareToken': { params: { shareToken: string }; response: { test: PublicTestInfo } };
  'POST /api/public/tests/:shareToken/register': {
    params: { shareToken: string };
    body: RegisterRequest;
    response: RegisterResponse;
  };

  // ── candidate (personal link) ──
  'GET /api/candidate/:inviteToken': { params: { inviteToken: string }; response: CandidateHome };
  'POST /api/candidate/:inviteToken/start': {
    params: { inviteToken: string };
    body: StartRequest;
    response: StartResponse;
  };

  // ── attempt (Bearer attempt token) ──
  'GET /api/attempt': { response: { exam: ExamPayload } };
  'POST /api/attempt/sync': { body: SyncRequest; response: SyncResponse };
  'POST /api/attempt/submit': { body: SyncRequest; response: SubmitResponse };

  // ── admin: auth & team ──
  'POST /api/admin/auth/login': { body: { email: string; password: string }; response: { admin: AdminUser } };
  'POST /api/admin/auth/logout': { response: Ok };
  'GET /api/admin/auth/me': { response: { admin: AdminUser; appName: string } };
  'POST /api/admin/auth/change-password': {
    body: { currentPassword: string; newPassword: string };
    response: Ok;
  };
  'GET /api/admin/admins': { response: { admins: AdminUser[] } };
  'POST /api/admin/admins': {
    body: { email: string; name: string; password: string; role?: AdminRole };
    response: { admin: AdminUser };
  };
  'PATCH /api/admin/admins/:id': {
    params: { id: number };
    body: { name?: string; role?: AdminRole; isActive?: boolean; password?: string };
    response: { admin: AdminUser };
  };

  // ── admin: tests ──
  'GET /api/admin/tests': { response: { tests: TestSummary[] } };
  'POST /api/admin/tests': { body: TestInput; response: { test: TestDetail } };
  'GET /api/admin/tests/:id': { params: { id: number }; response: { test: TestDetail } };
  'PATCH /api/admin/tests/:id': { params: { id: number }; body: TestPatch; response: { test: TestDetail } };
  'DELETE /api/admin/tests/:id': { params: { id: number }; response: Ok };
  /** draft→published (needs publishable), published→closed, closed→published, →draft only without attempts. */
  'POST /api/admin/tests/:id/status': {
    params: { id: number };
    body: { status: TestStatus };
    response: { test: TestDetail };
  };
  'POST /api/admin/tests/:id/duplicate': { params: { id: number }; response: { test: TestDetail } };
  'POST /api/admin/tests/:id/regrade': {
    params: { id: number };
    response: { rescoredMcqAnswers: number; queuedCodingAnswers: number };
  };

  // ── admin: questions ──
  'GET /api/admin/tests/:id/questions': { params: { id: number }; response: { questions: Question[] } };
  'POST /api/admin/tests/:id/questions': {
    params: { id: number };
    body: QuestionInput;
    response: { question: Question };
  };
  'POST /api/admin/tests/:id/questions/bulk': {
    params: { id: number };
    body: { mode?: ImportMode; questions: QuestionInput[] };
    response: { created: number; questions: Question[] };
  };
  'POST /api/admin/tests/:id/questions/reorder': {
    params: { id: number };
    body: { orderedIds: number[] };
    response: { questions: Question[] };
  };
  'PUT /api/admin/questions/:id': {
    params: { id: number };
    body: QuestionInput;
    response: { question: Question };
  };
  'DELETE /api/admin/questions/:id': { params: { id: number }; response: Ok };
  /** Runs code in the sandbox against each input (reference-solution checks, expected-output generation). */
  'POST /api/admin/python/run': { body: AdminRunRequest; response: AdminRunResponse };

  // ── admin: candidates ──
  'POST /api/admin/tests/:id/candidates': {
    params: { id: number };
    body: CandidateInput;
    response: { candidate: Candidate };
  };
  /** Emails that already exist for the test are skipped, not updated. */
  'POST /api/admin/tests/:id/candidates/bulk': {
    params: { id: number };
    body: { candidates: CandidateInput[] };
    response: { created: number; skippedExisting: number };
  };
  'PATCH /api/admin/candidates/:id': {
    params: { id: number };
    body: Partial<CandidateInput>;
    response: { candidate: Candidate };
  };
  /** 409 has_attempt when the candidate has an attempt (reset the attempt first). */
  'DELETE /api/admin/candidates/:id': { params: { id: number }; response: Ok };

  // ── admin: results ──
  'GET /api/admin/tests/:id/results': { params: { id: number }; response: ResultsResponse };
  'GET /api/admin/attempts/:id': { params: { id: number }; response: AttemptReport };
  'POST /api/admin/attempts/:id/extend': {
    params: { id: number };
    body: { minutes: number };
    response: { attempt: AttemptSummary };
  };
  'POST /api/admin/attempts/:id/force-submit': {
    params: { id: number };
    response: { attempt: AttemptSummary };
  };
  /** Puts a submitted attempt back in progress with `minutes` on the clock. Scores are cleared. */
  'POST /api/admin/attempts/:id/reopen': {
    params: { id: number };
    body: { minutes: number };
    response: { attempt: AttemptSummary };
  };
  /** Deletes the attempt with its answers and events; the candidate can start again. */
  'DELETE /api/admin/attempts/:id': { params: { id: number }; response: Ok };
  'PUT /api/admin/answers/:id/grade': {
    params: { id: number };
    body: GradeInput;
    response: { answer: AnswerReview; attempt: AttemptSummary };
  };
}

export type RouteKey = keyof ApiRoutes;
export type RouteResponse<K extends RouteKey> = ApiRoutes[K]['response'];
export type RouteBody<K extends RouteKey> = ApiRoutes[K] extends { body: infer B } ? B : undefined;
export type RouteParams<K extends RouteKey> = ApiRoutes[K] extends { params: infer P } ? P : undefined;

/** Multipart uploads (field name `file`). */
export interface UploadRoutes {
  /** .xlsx (all question types) or .csv (MCQ only). Parses and validates; saves nothing. */
  'POST /api/admin/tests/:id/questions/import/preview': {
    params: { id: number };
    response: QuestionImportPreview;
  };
  /** .xlsx or .csv with Name*, Email*, Roll Number, College, Branch, Phone. Saves nothing. */
  'POST /api/admin/tests/:id/candidates/import/preview': {
    params: { id: number };
    response: CandidateImportPreview;
  };
}

/** Binary downloads (Content-Disposition: attachment). Paths only; the web app links to them directly. */
export const DOWNLOAD_ROUTES = {
  questionTemplate: () => '/api/admin/question-template.xlsx',
  candidateTemplate: () => '/api/admin/candidate-template.xlsx',
  questionsExport: (testId: number) => `/api/admin/tests/${testId}/questions/export.xlsx`,
  candidateLinksExport: (testId: number) => `/api/admin/tests/${testId}/candidates/export.xlsx`,
  /** `tz` is an IANA time zone, e.g. Asia/Kolkata. */
  report: (testId: number, tz: string) =>
    `/api/admin/tests/${testId}/report.xlsx?tz=${encodeURIComponent(tz)}`,
} as const;

/** Stable error codes. `status` is the HTTP status the server uses for each. */
export const ERROR_CODES = {
  validation_error: 400,
  bad_request: 400,
  unauthenticated: 401,
  /** The attempt token was replaced by a newer session (opened elsewhere). */
  session_superseded: 401,
  invalid_credentials: 401,
  forbidden: 403,
  invalid_access_code: 403,
  /** The test cannot be started right now; details.reason is a TestAvailability reason. */
  test_not_available: 403,
  /** System-check rule failed on the server side (e.g. extended display reported at start). */
  requirements_not_met: 403,
  not_found: 404,
  conflict: 409,
  already_registered: 409,
  /** Structural change blocked because attempts exist. */
  has_attempts: 409,
  has_attempt: 409,
  not_publishable: 409,
  /** Operation needs an in-progress (or submitted) attempt and it is not. */
  invalid_attempt_state: 409,
  payload_too_large: 413,
  unsupported_file: 415,
  rate_limited: 429,
  internal_error: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
