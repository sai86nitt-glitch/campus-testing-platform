/**
 * Database schema as an ordered list of migrations. NEVER edit a migration that has shipped; append a new
 * one. All timestamps are epoch milliseconds. Booleans are 0/1 integers. JSON columns hold the shapes named
 * in the comments (see shared/types.ts).
 */
export const MIGRATIONS: string[] = [
  /* 1: initial schema */ `
  CREATE TABLE admins (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin')),
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );

  CREATE TABLE admin_sessions (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX admin_sessions_admin ON admin_sessions(admin_id);

  CREATE TABLE tests (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
    access_mode TEXT NOT NULL DEFAULT 'open' CHECK (access_mode IN ('open', 'invite')),
    share_token TEXT NOT NULL UNIQUE,
    access_code TEXT,
    starts_at INTEGER,
    ends_at INTEGER,
    pass_percent REAL,
    settings TEXT NOT NULL,                      -- JSON TestSettings
    created_by INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE questions (
    id INTEGER PRIMARY KEY,
    test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,                   -- 0-based canonical order within the test
    type TEXT NOT NULL CHECK (type IN ('mcq', 'subjective', 'coding')),
    section TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    marks REAL NOT NULL CHECK (marks > 0),
    negative_marks REAL NOT NULL DEFAULT 0 CHECK (negative_marks >= 0),
    difficulty TEXT CHECK (difficulty IS NULL OR difficulty IN ('easy', 'medium', 'hard')),
    config TEXT NOT NULL,                        -- JSON McqConfig | SubjectiveConfig | CodingConfig
    explanation TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX questions_test ON questions(test_id, position);

  CREATE TABLE test_cases (
    id INTEGER PRIMARY KEY,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    input TEXT NOT NULL DEFAULT '',
    expected_output TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0,
    weight REAL NOT NULL DEFAULT 1 CHECK (weight > 0)
  );
  CREATE INDEX test_cases_question ON test_cases(question_id, position);

  CREATE TABLE candidates (
    id INTEGER PRIMARY KEY,
    test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    roll_number TEXT NOT NULL DEFAULT '',
    college TEXT NOT NULL DEFAULT '',
    branch TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    invite_token TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL CHECK (source IN ('invited', 'self')),
    created_at INTEGER NOT NULL,
    UNIQUE (test_id, email)
  );

  CREATE TABLE attempts (
    id INTEGER PRIMARY KEY,
    test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
    candidate_id INTEGER NOT NULL UNIQUE REFERENCES candidates(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,             -- sha256 of the current attempt token (rotates on resume)
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted')),
    submit_reason TEXT CHECK (submit_reason IS NULL OR submit_reason IN ('candidate', 'time_expired', 'violation_limit', 'admin')),
    started_at INTEGER NOT NULL,
    deadline_at INTEGER NOT NULL,                -- includes any extra time
    extra_time_ms INTEGER NOT NULL DEFAULT 0,    -- total extra time granted by admins
    submitted_at INTEGER,
    question_order TEXT NOT NULL,                -- JSON number[] (question ids in display order)
    option_order TEXT NOT NULL,                  -- JSON { [questionId]: optionId[] }
    current_question_id INTEGER,
    ip TEXT,
    user_agent TEXT NOT NULL DEFAULT '',
    client_info TEXT,                            -- JSON ClientInfo
    last_heartbeat_at INTEGER,
    violation_count INTEGER NOT NULL DEFAULT 0,
    grading_status TEXT NOT NULL DEFAULT 'pending' CHECK (grading_status IN ('pending', 'needs_review', 'complete')),
    score REAL,                                  -- NULL while in progress; sum of known answer scores after submission
    max_score REAL NOT NULL DEFAULT 0,
    score_mcq REAL NOT NULL DEFAULT 0,
    max_mcq REAL NOT NULL DEFAULT 0,
    score_subjective REAL NOT NULL DEFAULT 0,
    max_subjective REAL NOT NULL DEFAULT 0,
    score_coding REAL NOT NULL DEFAULT 0,
    max_coding REAL NOT NULL DEFAULT 0,
    answered_count INTEGER NOT NULL DEFAULT 0,
    question_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX attempts_test ON attempts(test_id);
  CREATE INDEX attempts_open ON attempts(status, deadline_at);

  CREATE TABLE answers (
    id INTEGER PRIMARY KEY,
    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    response TEXT,                               -- JSON AnswerResponse, NULL = no response
    flagged INTEGER NOT NULL DEFAULT 0,
    visited INTEGER NOT NULL DEFAULT 0,
    client_seq INTEGER NOT NULL DEFAULT 0,       -- last accepted per-question sequence number
    time_spent_ms INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER,
    auto_score REAL,                             -- set by automatic grading (NULL = not graded yet / needs manual)
    manual_score REAL,                           -- set by an admin; overrides auto_score
    score REAL GENERATED ALWAYS AS (COALESCE(manual_score, auto_score)) VIRTUAL,
    graded_by INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    graded_at INTEGER,
    grader_comment TEXT NOT NULL DEFAULT '',
    grading_detail TEXT,                         -- JSON CodingGradingDetail
    UNIQUE (attempt_id, question_id)
  );
  CREATE INDEX answers_question ON answers(question_id);

  CREATE TABLE proctor_events (
    id INTEGER PRIMARY KEY,
    attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('violation', 'warning', 'info')),
    occurred_at INTEGER NOT NULL,                -- server-clock time of the event / start of the episode
    duration_ms INTEGER,                         -- NULL for instantaneous events and unfinished episodes
    question_id INTEGER,
    meta TEXT,                                   -- JSON object
    client_event_id TEXT,                        -- client-generated id for idempotent upserts
    created_at INTEGER NOT NULL
  );
  CREATE INDEX proctor_events_attempt ON proctor_events(attempt_id, occurred_at);
  CREATE UNIQUE INDEX proctor_events_client ON proctor_events(attempt_id, client_event_id) WHERE client_event_id IS NOT NULL;

  CREATE TABLE grading_jobs (
    id INTEGER PRIMARY KEY,
    answer_id INTEGER NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    tries INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER
  );
  CREATE INDEX grading_jobs_status ON grading_jobs(status, id);
  CREATE INDEX grading_jobs_answer ON grading_jobs(answer_id);

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    action TEXT NOT NULL,                        -- e.g. 'test.publish', 'attempt.extend', 'answer.grade'
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    detail TEXT,                                 -- JSON
    created_at INTEGER NOT NULL
  );
  CREATE INDEX audit_log_entity ON audit_log(entity_type, entity_id);
  `,
];
