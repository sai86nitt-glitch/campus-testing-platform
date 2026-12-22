/** Row shapes exactly as stored in SQLite (snake_case, 0/1 booleans, JSON as text). */
import type {
  AccessMode,
  AdminRole,
  AttemptStatus,
  CandidateSource,
  Difficulty,
  GradingStatus,
  QuestionType,
  SubmitReason,
  TestStatus,
} from '../../shared/constants';
import type { ProctorEventType, Severity } from '../../shared/proctor';

export interface AdminRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  role: AdminRole;
  is_active: number;
  created_at: number;
  last_login_at: number | null;
}

export interface TestRow {
  id: number;
  title: string;
  description: string;
  instructions: string;
  duration_minutes: number;
  status: TestStatus;
  access_mode: AccessMode;
  share_token: string;
  access_code: string | null;
  starts_at: number | null;
  ends_at: number | null;
  pass_percent: number | null;
  settings: string;
  created_by: number | null;
  created_at: number;
  updated_at: number;
}

export interface QuestionRow {
  id: number;
  test_id: number;
  position: number;
  type: QuestionType;
  section: string;
  title: string;
  body: string;
  marks: number;
  negative_marks: number;
  difficulty: Difficulty | null;
  config: string;
  explanation: string;
  created_at: number;
  updated_at: number;
}

export interface TestCaseRow {
  id: number;
  question_id: number;
  position: number;
  input: string;
  expected_output: string;
  is_sample: number;
  weight: number;
}

export interface CandidateRow {
  id: number;
  test_id: number;
  name: string;
  email: string;
  roll_number: string;
  college: string;
  branch: string;
  phone: string;
  invite_token: string;
  source: CandidateSource;
  created_at: number;
}

export interface AttemptRow {
  id: number;
  test_id: number;
  candidate_id: number;
  token_hash: string;
  status: AttemptStatus;
  submit_reason: SubmitReason | null;
  started_at: number;
  deadline_at: number;
  extra_time_ms: number;
  submitted_at: number | null;
  question_order: string;
  option_order: string;
  current_question_id: number | null;
  ip: string | null;
  user_agent: string;
  client_info: string | null;
  last_heartbeat_at: number | null;
  violation_count: number;
  grading_status: GradingStatus;
  score: number | null;
  max_score: number;
  score_mcq: number;
  max_mcq: number;
  score_subjective: number;
  max_subjective: number;
  score_coding: number;
  max_coding: number;
  answered_count: number;
  question_count: number;
  created_at: number;
}

export interface AnswerRow {
  id: number;
  attempt_id: number;
  question_id: number;
  response: string | null;
  flagged: number;
  visited: number;
  client_seq: number;
  time_spent_ms: number;
  updated_at: number | null;
  auto_score: number | null;
  manual_score: number | null;
  /** Generated: COALESCE(manual_score, auto_score). */
  score: number | null;
  graded_by: number | null;
  graded_at: number | null;
  grader_comment: string;
  grading_detail: string | null;
}

export interface ProctorEventRow {
  id: number;
  attempt_id: number;
  type: ProctorEventType;
  severity: Severity;
  occurred_at: number;
  duration_ms: number | null;
  question_id: number | null;
  meta: string | null;
  client_event_id: string | null;
  created_at: number;
}

export interface GradingJobRow {
  id: number;
  answer_id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  tries: number;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}
