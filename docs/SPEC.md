# Campus Testing Platform — Product & Technical Specification

This document is the single source of truth for behaviour. `shared/` holds the machine-readable half of
the contract (types, zod schemas, constants); if this document and `shared/` disagree, `shared/` wins and
this document must be fixed.

## 1. What we are building

A self-hosted assessment tool for campus hiring, in the spirit of HackerRank tests:

1. **Admins** (the hiring team) create a test, **bulk-upload questions from Excel** (MCQ, subjective,
   Python coding), tune the rules and share a link.
2. **Candidates** (students) open the link on their own PC/laptop, register, pass a system check and take
   the test in a **proctored browser session**: the page records tab/window switches, enforces fullscreen,
   blocks a second monitor, blocks copy/paste, and enforces the time limit.
3. Answers are **scored**: MCQ instantly, Python code against hidden test cases in a sandbox, subjective
   answers manually by an admin.
4. Admins see **results and an integrity report** (every recorded event) in the web console and can
   **download everything as a formatted Excel workbook**.

Non-goals for v1: webcam/audio proctoring, languages other than Python, email delivery of invites (links
are exported to Excel for mail-merge), candidate-visible scores, question banks shared across tests
(tests can be duplicated instead), plagiarism/similarity detection.

## 2. Architecture

- **One Node.js 22 process** (Express 5, TypeScript) serving a JSON API under `/api` and the built React
  SPA. **SQLite** (better-sqlite3, WAL) in `DATA_DIR`. No other services.
- **Web**: React 19 + Vite + Tailwind 4 + React Router 7 + TanStack Query + CodeMirror 6.
- **Python execution**: CPython 3.12 compiled to WASI (`runtime/python/python.wasm`, 256 MiB memory cap
  baked in) executed through a pure-JS WASI shim with an in-memory file system
  (`@bjorn3/browser_wasi_shim`). The **same engine** runs
  - in the candidate's browser (Web Worker) for the **Run** button — sample test cases and custom input,
    no server load; and
  - on the server (`worker_threads` pool) for **authoritative grading** against all test cases after
    submission.
  The program sees only an in-memory `/sandbox` directory and the bundled standard library; there is no
  network, process or host-file access, and each run is a fresh interpreter. Wall-clock limits are
  enforced by terminating the worker. WASM CPython is roughly 5–10x slower than native CPython; time
  limits are defined in terms of this engine, and since candidates run the same engine, what they see is
  what grading sees.
- **Excel**: ExcelJS for the question template, bulk import, question export and the results report.

```
shared/        contract: constants, types, zod schemas, pure logic used by both sides
server/        Express app (see §10 for the module map)
web/           React SPA (admin console + candidate exam UI)
runtime/python vendored python.wasm (see runtime/python/README.md)
scripts/       build + admin CLI + demo seed
e2e/           Playwright end-to-end tests
docs/          this spec, the question-upload guide, deployment guide
```

## 3. Roles and identity

### Admins
- Email + password accounts stored in `admins` (scrypt hashes). Roles: `owner` (can manage admins) and
  `admin`. Sessions are random tokens in an `httpOnly`, `SameSite=Lax` cookie (`ctp_admin`), stored hashed
  in `admin_sessions`, 7-day sliding expiry.
- First admin: created at startup from `ADMIN_EMAIL` / `ADMIN_PASSWORD` if the table is empty, or with
  `npm run create-admin`. In non-production mode with no env set, a dev account
  `admin@example.com` / `admin12345` is created and a warning is logged.
- All `/api/admin/*` routes require a session, except `POST /api/admin/auth/login`. Non-GET admin requests
  must be same-origin (Origin header check).

### Candidates
- A candidate belongs to exactly one test (`candidates` row, unique email per test) and has a secret
  **personal link** `/c/:inviteToken`. The invite token is the candidate's credential.
- **Invite-only tests**: admins create candidates (single or bulk upload) and distribute personal links.
- **Open-link tests**: anyone with the share link `/t/:shareToken` (plus the optional access code)
  self-registers, which creates the candidate and redirects to the personal link. The browser remembers
  the personal link (localStorage) so reopening the share link resumes.
  - Registering an email that already exists (self-registered or added by an admin, started or not)
    answers `409 already_registered` and changes nothing. The personal link is a credential and anybody
    can type somebody else's address, so it is never handed out for an email: the student uses the
    original browser, or gets the personal link from the organisers (admins can copy it from the console).
    An open link cannot stop someone registering an address before its owner does; the owner is then
    refused and the organisers delete that candidate. Invite-only tests do not have this limit.
- An **attempt** is created when the candidate presses Start (one attempt per candidate). Starting or
  resuming issues a fresh **attempt token** (Bearer token, stored hashed); issuing a new one invalidates
  the previous one, so only one browser session is live at a time. A stale session gets
  `401 session_superseded` and shows "This test was opened in another window or device".

## 4. Tests

Fields: title, description (shown on the landing page), instructions (Markdown, shown before start),
duration (minutes), status, access mode, optional access code (open mode), optional window
(`startsAt`/`endsAt`), optional pass percentage, settings.

- **Status**: `draft` → `published` → `closed` (and back to `published`). Only published tests can be
  started. Publishing requires at least one question, and every coding question must have at least one
  test case.
- **Window**: a candidate can *start* only while `startsAt <= now <= endsAt` (when set). `endsAt` is the
  last moment to start; a started attempt always gets its full duration. Closing a test stops new starts
  but does not cut off attempts in progress (admins can force-submit).
- **Settings** (`TestSettings` in `shared/`): shuffle questions, shuffle MCQ options, which optional
  registration fields to collect (roll number, college, branch, phone: hidden / optional / required), and
  proctoring rules (§7).
- **Editing after attempts exist**: text, answer keys, marks, test cases and time limits may still be
  edited (answer keys do turn out to be wrong), followed by **Re-grade**. Adding/deleting questions,
  changing a question's type, or adding/removing MCQ options is blocked once any attempt exists.
- **Duplicate** copies the test (as a draft, new share token) with all questions and test cases, without
  candidates.
- **Delete** removes the test and everything under it.

## 5. Questions

All question text (`body`) is Markdown (GitHub-flavoured, no raw HTML). Common fields: section (free-text
label used to group questions), marks (> 0, up to 2 decimals), difficulty (easy/medium/hard, optional),
explanation (admin-only notes).

- **MCQ**: 2–6 options, one or more correct. `multiSelect` is true when more than one option is correct
  (or explicitly set). Scoring: exact match of the selected set → `+marks`; any other non-empty selection
  → `-negativeMarks`; nothing selected → 0. No partial credit.
- **Subjective**: free text, optional word limit (soft: the UI shows a counter and warns; nothing is
  truncated), optional model answer for evaluators. Scored manually (0..marks, 2 decimals) with an
  optional comment. A blank answer scores 0 automatically.
- **Coding (Python 3.12)**: title, problem statement, optional starter code, optional reference solution
  (admin-only), per-test-case time limit (1–60 s, default 10 s) and test cases. A test case has stdin
  input, expected stdout, `isSample` (visible to candidates and used by Run) and a weight.
  Programs read stdin and write stdout.
  - A test case **passes** when the program exits with code 0 within the time limit and its stdout equals
    the expected output after normalisation: CRLF → LF, trailing whitespace removed from every line,
    trailing blank lines removed.
  - Score = `marks × (sum of weights of passed cases ÷ sum of all weights)`, rounded to 2 decimals.
  - Limits per run: 256 MiB memory, 1 MiB combined output, the question's time limit.
  - Code that is blank scores 0 without running.

### Bulk upload format (Excel)
The template (`GET /api/admin/question-template.xlsx`) has an Instructions sheet and four data sheets.
`*` marks required columns. Header matching ignores case, spacing and the asterisk; sheets may be missing.

| Sheet | Columns |
|---|---|
| MCQ | Question*, Option A*, Option B*, Option C, Option D, Option E, Option F, Correct Answer* (letters, e.g. `B` or `A,C`), Marks (default 1), Negative Marks (default 0), Section, Difficulty, Explanation |
| Subjective | Question*, Marks*, Word Limit, Model Answer, Section, Difficulty |
| Coding | Ref* (e.g. `C1`), Title*, Problem Statement*, Marks*, Starter Code, Reference Solution, Time Limit (sec) (default 10), Section, Difficulty |
| Coding Test Cases | Ref* (matches a Coding row), Input, Expected Output (required unless the question has a Reference Solution), Visibility (Sample/Hidden, default Hidden), Weight (default 1) |

A CSV file is accepted for MCQ-only uploads (same columns as the MCQ sheet).

Optional columns that are understood on every question sheet although the blank template does not show
them: **Title** (a short name), **Order** (position in the test, so that a paper mixing question types
keeps its order; questions without a number come last) and **Explanation**; on the MCQ sheet also
**Multi Select** (Yes lets candidates tick several options although only one is correct). The export
writes them when a question needs them. In **Expected Output**, an empty cell means "not filled in"; a
program that must print nothing is written as `[no output]`. The template's sample rows — a question
that starts with `[EXAMPLE]`, or a coding Ref that starts with `EXAMPLE` — are skipped.

Flow: upload → **preview** (parsed questions + row-level errors and warnings; nothing is saved) →
**import** (the admin confirms; valid questions are appended to the test, or replace all existing
questions when the test has no attempts and the admin chooses "replace"). Rows with errors are skipped
and listed. When a coding question has a reference solution, the preview offers to run it to fill in
missing expected outputs and to verify the provided ones.

The same workbook format is produced by **Export questions**, so a test's questions can be edited in
Excel and re-imported, or moved to another test.

## 6. Taking a test (candidate flow)

1. **Landing** `/t/:shareToken` (open mode): test title, description, duration, question counts,
   registration form (name, email, configured fields, access code if set). If the browser already holds a
   personal link for this test it redirects there.
2. **Candidate home** `/c/:inviteToken`: greeting, instructions, the rules that apply (generated from the
   proctoring settings), a **system check**, an honour-code checkbox and the **Start** button. States:
   not started / in progress (shows Resume) / submitted (shows a confirmation) / not available (test not
   published, outside the window) .
   System check items (only those required by the test's settings are blocking):
   desktop device; supported browser; single monitor; fullscreen available; Python runtime loads and
   runs (only when the test has coding questions — a failure here is a warning, not a blocker: answers are
   still graded on the server).
3. **Start** enters fullscreen (when required) and calls the API, which creates the attempt:
   `deadlineAt = startedAt + duration`. The question order and MCQ option order are fixed per attempt at
   this moment (shuffled when configured).
4. **Exam** UI: top bar (title, candidate, countdown, save indicator, Submit), question palette grouped by
   section with per-question state (not visited / visited / answered / marked for review), question
   panel, Previous / Next / Mark for review / Clear response. Coding questions show the statement, a
   Python editor, **Run** (custom input) and **Run sample tests** with pass/fail per sample and an
   expected-vs-actual view. All navigation is free (any question, any time).
5. **Saving**: every change is saved through `POST /api/attempt/sync` (immediately for MCQ, debounced
   ~1.5 s for typing, and at least every 15 s as a heartbeat). Unsynced state is mirrored in
   localStorage so a crash or reload loses nothing. If the network drops, a banner appears, the timer
   keeps running and syncing retries with backoff.
6. **Time**: the server is the clock. Each sync returns `remainingMs`; the client counts down with a
   monotonic clock and corrects drift. Warnings at 5 minutes and 1 minute. At zero the client submits
   automatically. The server accepts writes until `deadlineAt + 30 s` (grace for the final flush); a
   sweeper finalises any attempt still open after that with `submitReason = time_expired` and
   `submittedAt = deadlineAt`.
7. **Submit**: a confirmation dialog summarises answered / unanswered / marked questions. After
   submission the candidate sees a confirmation screen (no scores).
8. **Reload / crash / second device**: opening the personal link again shows Resume. Resuming rotates the
   attempt token and records `session_resumed` (or `session_takeover` when the previous session was still
   alive), then requires re-entering fullscreen. The timer never pauses.

## 7. Proctoring

Rules per test (`TestSettings.proctoring`):

| Setting | Default | Effect |
|---|---|---|
| `detectTabSwitch` | on | Record every time the candidate leaves the test tab/window |
| `requireFullscreen` | on | Test runs in fullscreen; leaving it is recorded and blocks the test until re-entered |
| `blockMultipleMonitors` | on | Start is blocked while an extended display is connected; connecting one mid-test is recorded and blocks the test until removed. Needs Chrome or Edge (`screen.isExtended`); other browsers are refused when this is on |
| `blockCopyPaste` | on | Copy/cut/paste/drag-drop and the context menu are blocked and recorded. Inside the test, copy/cut/paste works through an internal clipboard only (text copied in the test can be pasted in the test; nothing enters from or leaves to the system clipboard) |
| `desktopOnly` | on | Phones and tablets are refused |
| `maxViolations` | 5 | After this many violations the attempt is submitted automatically. 0 = record only |

### Events
Every event is stored in `proctor_events` with type, severity, time, optional duration, the question on
screen and details. Severities: **violation** (counts toward `maxViolations`), **warning** (recorded,
shown in reports), **info** (timeline only). The taxonomy lives in `shared/proctor.ts`:

| Type | Severity | Source | Meaning |
|---|---|---|---|
| `tab_switch` | violation | client | The page became hidden (other tab, minimised, other desktop). Duration = time away |
| `focus_lost` | violation | client | The window lost focus while still visible (clicked another window/monitor). Duration = time away |
| `fullscreen_exit` | violation | client | Fullscreen was left. Duration = time until re-entered |
| `multiple_monitors` | violation | client | An extended display was detected during the test. Duration = time until removed |
| `paste_blocked`, `copy_blocked`, `cut_blocked`, `drop_blocked` | warning | client | Clipboard / drag-drop attempt from or to outside the test (details: length of the text) |
| `context_menu_blocked`, `shortcut_blocked` | info | client | Right-click or a blocked keyboard shortcut (details: which) |
| `second_tab` | warning | client | The same attempt was opened in another tab of the same browser |
| `page_reload` | warning | client | The exam page was reloaded or reopened |
| `connection_lost` | warning | server | No heartbeat for more than 90 s. Duration = length of the gap |
| `session_takeover` | warning | server | The attempt was resumed elsewhere while the previous session was still alive |
| `session_resumed` | info | server | The attempt was resumed after the previous session had gone quiet |
| `ip_changed` | info | server | Client IP changed during the attempt |
| `started`, `submitted`, `time_extended`, `reopened` | info | server | Lifecycle markers for the timeline |

Rules:
- Leaving is recorded as **one episode**: it starts at the first of "window blur" / "page hidden" and ends
  when the page is visible *and* focused again. It is a `tab_switch` if the page was hidden at any point
  during the episode, otherwise a `focus_lost`. Episodes shorter than the debounce threshold in
  `shared/proctor.ts` are ignored.
- Episode events are sent **when they start** (duration unknown) and updated when they end, using a
  client-generated event id; the server upserts on `(attemptId, clientEventId)`. An episode that never
  ends keeps a null duration and is reported as "did not return".
- The **server assigns severity** from the taxonomy (client input is not trusted for severity) and counts
  a violation once, when the event is first stored. When `violationCount >= maxViolations > 0` the server
  finalises the attempt with `submitReason = violation_limit`; the client learns this from the sync
  response.
- After each violation episode ends the candidate sees a modal: what happened, that it was recorded, and
  "warning N of M". While not in fullscreen / while a second monitor is connected, a blocking overlay
  hides the questions.
- Client events are queued in localStorage until acknowledged, so offline periods and reloads do not
  drop them. On page hide the client flushes with a `keepalive` request.
- Event times are stored as server time: `occurredAt = serverNow - (clientNow - clientTime)`, clamped to
  `[startedAt, serverNow]`.

### Integrity rating
A derived label used in the console and the Excel report (`shared/integrity.ts`):
`clean` (no violations, no clipboard warnings, no takeover), `review` (anything in between),
`suspicious` (3+ violations, or 60 s+ total away time, or auto-submitted for violations, or a
`multiple_monitors` / `session_takeover` event).

### Honest limits
A web page cannot see: a second device (phone), another person in the room, mirrored displays,
virtual machines or remote-desktop tools, screen recording, or browser extensions. The product records
what the browser can observe and reports it; it does not claim more.

## 8. Scoring and grading

On submission (`finalizeAttempt`):
1. An `answers` row exists for every question of the test (created empty if the candidate never opened it).
2. MCQ answers are scored immediately.
3. Coding answers with non-blank code get a `grading_jobs` row; the in-process grader (pool of
   `GRADER_CONCURRENCY` Python workers) runs every test case, stores per-case results in
   `answers.grading_detail` (status, time, truncated stdout/stderr) and the score. Total grading time per
   answer is capped (120 s); cases not run count as failed.
4. Subjective answers that are non-blank wait for manual marks.
5. Attempt totals are recomputed whenever any answer score changes (`recomputeAttemptScore`).

`attempts.gradingStatus`: `pending` (coding jobs outstanding) → `needs_review` (subjective answers await
marks) → `complete`. `score`, `maxScore` and per-type sub-totals are stored on the attempt; `percent` and
pass/fail are derived (`passPercent` on the test).

Admins can override any answer's score manually (recorded with grader, time and comment; a manual score
is never overwritten by re-grading unless the override is cleared). **Re-grade** (per test) re-scores all
MCQ answers and re-queues all coding answers.

The grader resumes unfinished jobs after a restart. Jobs that hit an internal error are retried twice.

## 9. Admin console

- **Login**, **Account** (change password), **Team** (owner: add/disable admins).
- **Tests** dashboard: cards/table with status, duration, question count, candidates started / submitted,
  quick actions (open, duplicate, delete). "New test".
- **Test workspace** `/admin/tests/:id` with tabs:
  - **Overview**: status + publish/close, the share link (copy button) and access code, key numbers,
    checklist of what is missing before publishing.
  - **Questions**: ordered list grouped by section with type, marks, and a rendered preview; add/edit
    (forms per type; coding editor with test-case table and "run reference solution"); reorder; delete;
    **Import from Excel** (upload → preview → import), **Download template**, **Export questions**.
  - **Candidates**: add one, **bulk upload** (xlsx/csv: Name*, Email*, Roll Number, College, Branch,
    Phone), copy personal link, **export links** to Excel, delete (only before an attempt exists; deleting
    a candidate with an attempt requires "reset attempt" first).
  - **Results**: one row per candidate — status (not started / in progress with time left and online
    indicator / submitted with reason), score, percent, pass/fail, per-type scores, time taken, violation
    count, away time, integrity rating; search, filters (status, integrity), sorting; auto-refresh while
    attempts are in progress; **Download Excel report**; row actions: open report, extend time, force
    submit, reopen, reset attempt. Summary tiles (registered, started, submitted, average score, flagged).
  - **Settings**: all test fields and proctoring rules.
- **Candidate report** `/admin/tests/:id/attempts/:attemptId`: header (identity, score, time, status,
  IP, browser), integrity summary (counts by type, total away time, rating), question-by-question review
  (MCQ: chosen vs correct; subjective: text + marks/comment form + model answer; coding: code viewer,
  per-test-case results, score override), and the full event timeline (time, offset from start, type,
  duration, question on screen, details).

### Excel report (`GET /api/admin/tests/:id/report.xlsx?tz=<IANA zone>`)
Sheets: **Summary** (one row per candidate: rank, identity, status, score, max, percent, result,
per-type scores, time taken, started, submitted, submit reason, violation counts by type, total away
time, integrity rating, IP, browser), **Question Scores** (candidates × questions), **Violations** (one
row per recorded event), **Responses** (one row per candidate × question with the full response),
**Questions** (answer key, max marks, attempt and correctness statistics), and **About** (the test, when
and in which time zone the report was made, and how to read each sheet). Summary also counts the recorded
warnings that are not violations. Timestamps are written as real Excel date-times in the requested time
zone (default `DEFAULT_TIMEZONE`, `Asia/Kolkata`). Header rows are styled and frozen, filters are on,
widths are set, long text wraps. A cell holds at most 32,767 characters: longer answers are cut with a
note that the full text is in the console.

## 10. Server module map and ownership

```
server/index.ts            bootstrap: config, db, grader, sweeper, listen
server/app.ts              createApp(deps): middleware + route mounting (the only place routers are mounted)
server/config.ts           env parsing
server/context.ts          AppContext type (db, config, clock, pythonPool, logger)
server/db/                 connection, migrations (schema), row types + mappers, core queries
server/lib/                errors, validation, crypto, cookies, rate limiting, logging, user-agent, time
server/auth/               admin login/logout/me/change-password, requireAdmin, admin management
server/sandbox/            Python worker pool (node:worker_threads) around shared/python/runner-core
server/modules/tests/      tests CRUD + lifecycle, questions CRUD/reorder/bulk create, candidates admin CRUD
server/modules/importer/   Excel/CSV parsing + validation, question template, question export,
                           candidate list parsing + template, candidate links export
server/modules/exam/       public test info, registration, candidate home, start/resume, exam payload,
                           sync (answers + time + proctor events), submit
server/modules/lifecycle/  ending an attempt (finalisation, idempotent), server-recorded proctor events,
                           the deadline sweeper
server/modules/grading/    MCQ scoring, coding grader + job queue, attempt score aggregation, re-grade,
                           admin "run code" endpoint
server/modules/results/    results table, attempt report, manual grading, attempt admin actions
                           (extend, force-submit, reopen, reset), Excel report
```

Every route, request and response type is declared in `shared/api.ts`. Conventions are in `CLAUDE.md`.

## 11. Security requirements

- Candidate-facing payloads never contain: correct options, hidden test cases, reference solutions, model
  answers, explanations, other candidates' data, or scores.
- All inputs validated with zod; size limits from `shared/constants.ts`.
- Tokens (admin session, attempt) are 32 random bytes, stored only as SHA-256 hashes. Invite and share
  tokens are random URL-safe strings stored in clear (they are shown to admins as links).
- Login is rate-limited per IP and per email. Registration and public lookups are rate-limited per IP
  generously (a whole college may share one NAT address).
- Security headers and CSP (`script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self' blob:`,
  `frame-ancestors 'none'`), `Permissions-Policy: fullscreen=(self), window-management=(self)`.
- Question Markdown is rendered without raw HTML. Candidate text is always rendered as text.
- Excel: candidate-supplied strings are written as string cells only; uploads are size-capped and
  admin-only.
- Untrusted Python runs only inside the WASM sandbox with time, memory and output limits, on a bounded
  worker pool.

## 12. Configuration (environment)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | HTTP port |
| `DATA_DIR` | `./data` | SQLite database location |
| `BASE_URL` | derived from request | Public origin used when building share/personal links |
| `APP_NAME` | Campus Testing Platform | Shown in the UI |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | – | First admin (created only when no admin exists) |
| `TRUST_PROXY` | 0 | Express `trust proxy` (set to 1 behind one reverse proxy) |
| `COOKIE_SECURE` | auto | Force the Secure cookie flag (`true`/`false`); auto = request is HTTPS |
| `GRADER_CONCURRENCY` | min(4, cores − 1), at least 1 | Python grading workers |
| `DEFAULT_TIMEZONE` | Asia/Kolkata | Time zone for Excel timestamps when the browser does not send one |
| `NODE_ENV` | development | `production` enables static serving of `dist/web` and strict startup checks |

HTTPS is required in production: fullscreen works without it, but `screen.isExtended` (multi-monitor
detection) only exists in secure contexts (HTTPS or localhost).
