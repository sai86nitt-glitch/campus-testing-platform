/** Loading, authenticating, starting and resuming attempts (SPEC §3, §6). */
import { randomInt } from 'node:crypto';
import type { Request } from 'express';
import type { AppContext } from '../../context';
import { parseJson, tx } from '../../db';
import {
  getAttemptRow,
  getAttemptRowByCandidate,
  getTestRow,
  questionCounts,
  testSettings,
} from '../../db/queries';
import type { AttemptRow, CandidateRow, TestRow } from '../../db/rows';
import { randomToken, seededRandom, sha256, shuffled } from '../../lib/crypto';
import { HttpError } from '../../lib/errors';
import { bearerToken } from '../../lib/http';
import { EXAM } from '../../../shared/constants';
import { checkClientRequirements } from '../../../shared/device';
import type { ClientInfo, Question, StartResponse, TestSettings } from '../../../shared/types';
import { recomputeAttemptScore } from '../grading';
import { closeOpenEpisodes, finalizeAttempt, recordServerEvent } from '../lifecycle';
import { testAvailability, unavailableError } from './availability';
import { buildExamPayload, listTestQuestions } from './payload';

/** SPEC §11: attempt tokens are 32 random bytes; only their SHA-256 is stored. */
const ATTEMPT_TOKEN_BYTES = 32;
/** A user-agent header has no length limit of its own; reports only need enough to name the browser. */
const USER_AGENT_MAX_CHARS = 500;

/**
 * Lazy expiry: an attempt still open after its deadline plus the grace period is finalised here, exactly
 * as the sweeper would (time_expired, submittedAt = deadline), so no request ever acts on an attempt
 * whose time is up — whether or not the sweeper has got to it yet.
 *
 * Call it before opening the handler's own transaction: the finalisation commits by itself and a later
 * error in the handler (a 409, a validation error) cannot roll it back.
 */
export function expireIfOverdue(ctx: AppContext, attempt: AttemptRow): AttemptRow {
  if (attempt.status !== 'in_progress') return attempt;
  if (ctx.now() <= attempt.deadline_at + EXAM.submitGraceMs) return attempt;
  finalizeAttempt(ctx, attempt.id, 'time_expired', attempt.deadline_at);
  return getAttemptRow(ctx.db, attempt.id) ?? attempt;
}

export function getCandidateAttempt(ctx: AppContext, candidateId: number): AttemptRow | undefined {
  const attempt = getAttemptRowByCandidate(ctx.db, candidateId);
  return attempt && expireIfOverdue(ctx, attempt);
}

/** The attempt the request's Bearer token belongs to (after lazy expiry), or a 401. */
export function authenticateAttempt(ctx: AppContext, req: Request): AttemptRow {
  const token = bearerToken(req);
  if (!token) {
    throw new HttpError(
      'unauthenticated',
      'This request did not carry a test session. Open your personal test link to start or resume the test.',
    );
  }
  const attempt = ctx.db.prepare('SELECT * FROM attempts WHERE token_hash = ?').get(sha256(token)) as
    AttemptRow | undefined;
  if (!attempt) {
    // Only the newest token of an attempt is stored, so an unknown token is, in practice, an older
    // session of an attempt that has since been resumed somewhere else.
    throw new HttpError(
      'session_superseded',
      'This test was opened in another window or device. Continue there, or open your personal link again to resume here.',
    );
  }
  return expireIfOverdue(ctx, attempt);
}

/**
 * Notes that the candidate's browser was heard from now, on the attempt row as it was before this
 * request: a silence longer than EXAM.heartbeatGapMs becomes a connection_lost event covering the gap,
 * and a different client address becomes an ip_changed event.
 */
export function recordContact(ctx: AppContext, attempt: AttemptRow, ip: string | null): void {
  const now = ctx.now();
  const lastSeenAt = attempt.last_heartbeat_at ?? attempt.started_at;
  const quietMs = now - lastSeenAt;
  if (quietMs > EXAM.heartbeatGapMs) {
    recordServerEvent(ctx, attempt.id, 'connection_lost', { occurredAt: lastSeenAt, durationMs: quietMs });
  }
  if (ip === null || ip === attempt.ip) {
    ctx.db.prepare('UPDATE attempts SET last_heartbeat_at = ? WHERE id = ?').run(now, attempt.id);
    return;
  }
  // An attempt without a stored address has nothing to have changed from.
  if (attempt.ip !== null) {
    recordServerEvent(ctx, attempt.id, 'ip_changed', { meta: { from: attempt.ip, to: ip } });
  }
  ctx.db.prepare('UPDATE attempts SET last_heartbeat_at = ?, ip = ? WHERE id = ?').run(now, ip, attempt.id);
}

/**
 * Display order of the questions for a new attempt. Shuffling happens inside each section and the
 * sections keep the order in which they first appear, so the paper keeps its structure (a test without
 * sections is one group and is shuffled as a whole).
 */
export function buildQuestionOrder(
  questions: readonly Pick<Question, 'id' | 'section'>[],
  shuffle: boolean,
  random: () => number,
): number[] {
  if (!shuffle) return questions.map((question) => question.id);
  const sections = new Map<string, number[]>();
  for (const question of questions) {
    const ids = sections.get(question.section);
    if (ids) ids.push(question.id);
    else sections.set(question.section, [question.id]);
  }
  return [...sections.values()].flatMap((ids) => shuffled(ids, random));
}

/** Display order of the options of every MCQ question for a new attempt. */
export function buildOptionOrder(
  questions: readonly Question[],
  shuffle: boolean,
  random: () => number,
): Record<number, string[]> {
  const order: Record<number, string[]> = {};
  for (const question of questions) {
    if (question.type !== 'mcq') continue;
    const ids = question.config.options.map((option) => option.id);
    order[question.id] = shuffle ? shuffled(ids, random) : ids;
  }
  return order;
}

interface ClientSession {
  ip: string | null;
  userAgent: string;
  clientInfo: ClientInfo;
}

function createAttempt(
  ctx: AppContext,
  test: TestRow,
  settings: TestSettings,
  candidate: CandidateRow,
  session: ClientSession,
  token: string,
): AttemptRow {
  const now = ctx.now();
  const questions = listTestQuestions(ctx.db, test.id);
  const random = seededRandom(randomInt(2 ** 32));
  const info = ctx.db
    .prepare(
      `INSERT INTO attempts (test_id, candidate_id, token_hash, started_at, deadline_at, question_order,
                             option_order, ip, user_agent, client_info, last_heartbeat_at, question_count,
                             created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      test.id,
      candidate.id,
      sha256(token),
      now,
      now + test.duration_minutes * 60_000,
      JSON.stringify(buildQuestionOrder(questions, settings.shuffleQuestions, random)),
      JSON.stringify(buildOptionOrder(questions, settings.shuffleOptions, random)),
      session.ip,
      session.userAgent,
      JSON.stringify(session.clientInfo),
      now,
      questions.length,
      now,
    );
  const attemptId = Number(info.lastInsertRowid);
  recordServerEvent(ctx, attemptId, 'started');
  // Fills in max_score and the per-type maxima, so the console can show "out of" while the test is running.
  recomputeAttemptScore(ctx, attemptId);
  return getAttemptRow(ctx.db, attemptId)!;
}

/**
 * Whether a browser session of this attempt was live just now. An admin's reopen also stamps
 * last_heartbeat_at (so the time spent submitted is not reported as a lost connection); until a real
 * heartbeat follows it, nobody has the reopened test on screen and resuming it is not a takeover.
 */
function previousSessionAlive(ctx: AppContext, attempt: AttemptRow): boolean {
  const lastSeenAt = attempt.last_heartbeat_at ?? attempt.started_at;
  if (ctx.now() - lastSeenAt > EXAM.sessionAliveMs) return false;
  const reopened = ctx.db
    .prepare("SELECT MAX(occurred_at) AS at FROM proctor_events WHERE attempt_id = ? AND type = 'reopened'")
    .get(attempt.id) as { at: number | null };
  return reopened.at === null || lastSeenAt > reopened.at;
}

/** How the browser that asks to resume relates to the one that ran the attempt until now. */
export type BrowserMatch = 'same' | 'different' | 'unknown';

/** Compares the per-browser identifiers (ClientInfo.browserId); `unknown` when either side has none. */
export function matchBrowser(storedClientInfo: string | null, clientInfo: ClientInfo): BrowserMatch {
  const previous = parseJson<Partial<ClientInfo> | null>(storedClientInfo, null)?.browserId;
  const current = clientInfo.browserId;
  if (typeof previous !== 'string' || previous === '' || !current) return 'unknown';
  return previous === current ? 'same' : 'different';
}

/**
 * What a resume is recorded as (SPEC §6, §7):
 * - the same browser coming back (a reload through the personal link, a tab closed by accident, a crash):
 *   session_resumed, however recently the old page was heard from. One person, one computer.
 * - another browser or device while the previous session is alive: session_takeover.
 * - another browser or device after the previous session went quiet: session_moved.
 * - a browser that sends no identifier (storage blocked) cannot be told apart: takeover while the previous
 *   session is alive, a plain resume otherwise, as before the identifier existed.
 */
export function resumeEventType(
  browser: BrowserMatch,
  previousAlive: boolean,
): 'session_resumed' | 'session_takeover' | 'session_moved' {
  if (browser === 'same') return 'session_resumed';
  if (previousAlive) return 'session_takeover';
  return browser === 'different' ? 'session_moved' : 'session_resumed';
}

function resumeAttempt(
  ctx: AppContext,
  attempt: AttemptRow,
  session: ClientSession,
  token: string,
): AttemptRow {
  const previousSessionWasAlive = previousSessionAlive(ctx, attempt);
  const browser = matchBrowser(attempt.client_info, session.clientInfo);
  recordContact(ctx, attempt, session.ip);
  // The page that ran the attempt until now cannot report any more (its token dies below), so the
  // episodes it left open end here: the candidate is, at the least, looking at the test again.
  closeOpenEpisodes(ctx, attempt.id, ctx.now(), 'new_session');
  recordServerEvent(ctx, attempt.id, resumeEventType(browser, previousSessionWasAlive), {
    meta: { browser, previousSessionAlive: previousSessionWasAlive },
  });
  // Replacing the hash is what ends the previous session: its token matches nothing from now on.
  ctx.db
    .prepare('UPDATE attempts SET token_hash = ?, user_agent = ?, client_info = ? WHERE id = ?')
    .run(sha256(token), session.userAgent, JSON.stringify(session.clientInfo), attempt.id);
  return getAttemptRow(ctx.db, attempt.id)!;
}

export interface StartResult {
  /** True when this request created the attempt (answer 201), false when it resumed one (200). */
  created: boolean;
  response: StartResponse;
}

export function startOrResumeAttempt(
  ctx: AppContext,
  candidate: CandidateRow,
  clientInfo: ClientInfo,
  request: { ip: string | null; userAgent: string | undefined },
): StartResult {
  const existing = getCandidateAttempt(ctx, candidate.id);
  return tx(ctx.db, () => {
    if (existing?.status === 'submitted') {
      throw new HttpError(
        'invalid_attempt_state',
        'This test has already been submitted. It cannot be started again.',
      );
    }
    const test = getTestRow(ctx.db, candidate.test_id)!;
    const settings = testSettings(test);
    // The window and the status only gate NEW attempts: closing a test or reaching the end of its window
    // never cuts off a candidate who has already started (SPEC §4).
    if (!existing) {
      // Publishing needs a question, but should a published test ever be without one: an attempt on an
      // empty paper could only be submitted empty, and its candidate could never start again.
      const questionCount = questionCounts(ctx.db, test.id).total;
      const availability = testAvailability(test, ctx.now(), questionCount);
      if (!availability.open) throw unavailableError(test, availability.reason, questionCount);
    }
    const failures = checkClientRequirements(settings.proctoring, clientInfo);
    if (failures.length > 0) {
      throw new HttpError('requirements_not_met', failures.map((failure) => failure.message).join(' '), {
        failures,
      });
    }

    const session: ClientSession = {
      ip: request.ip,
      // Browsers send the same string in the header and in navigator.userAgent; the header is preferred
      // because it is what the server itself saw.
      userAgent: (request.userAgent || clientInfo.userAgent).slice(0, USER_AGENT_MAX_CHARS),
      clientInfo,
    };
    const token = randomToken(ATTEMPT_TOKEN_BYTES);
    const attempt = existing
      ? resumeAttempt(ctx, existing, session, token)
      : createAttempt(ctx, test, settings, candidate, session, token);
    return {
      created: !existing,
      response: {
        attemptToken: token,
        exam: buildExamPayload(ctx, attempt, test, candidate),
        resumed: existing !== undefined,
      },
    };
  });
}
