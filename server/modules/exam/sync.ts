/**
 * Sync and submit: the candidate's answers, time per question and proctoring events (SPEC §6, §7).
 * Everything is synchronous and runs in one transaction per request.
 */
import type { z } from 'zod';
import type { AppContext } from '../../context';
import { parseJson, tx, type Db } from '../../db';
import { getAttemptRow, getTestRow, testSettings } from '../../db/queries';
import type { AttemptRow, ProctorEventRow } from '../../db/rows';
import { HttpError } from '../../lib/errors';
import type { FieldIssue } from '../../lib/validate';
import { LIMITS, type QuestionType } from '../../../shared/constants';
import {
  canUpgradeEventType,
  episodeClosedBy,
  eventDef,
  isClientEventType,
  isEventEnabled,
} from '../../../shared/proctor';
import type { syncSchema } from '../../../shared/schemas';
import type {
  AnswerResponse,
  McqConfig,
  ProctoringSettings,
  SubmitResponse,
  SyncResponse,
} from '../../../shared/types';
import { closeOpenEpisodes, finalizeAttempt } from '../lifecycle';
import { recordContact } from './attempts';

export type SyncBody = z.output<typeof syncSchema>;
type SyncAnswerBody = NonNullable<SyncBody['answers']>[number];
type SyncEventBody = NonNullable<SyncBody['events']>[number];

/** What a request's sender may stop re-sending. */
export interface SyncAcks {
  ackedSeqs: Record<number, number>;
  ackedEventIds: string[];
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const eventIds = (body: SyncBody): string[] => [...new Set((body.events ?? []).map((event) => event.id))];

/**
 * The answer to a request that arrives after the attempt has ended: nothing is stored, and every event is
 * acknowledged so the browser empties its retry queue instead of sending the same events forever.
 */
function nothingStored(body: SyncBody): SyncAcks {
  return { ackedSeqs: {}, ackedEventIds: eventIds(body) };
}

// ───────────────────────────── answers ─────────────────────────────

function questionTypes(db: Db, testId: number): Map<number, QuestionType> {
  const rows = db.prepare('SELECT id, type FROM questions WHERE test_id = ?').all(testId) as {
    id: number;
    type: QuestionType;
  }[];
  return new Map(rows.map((row) => [row.id, row.type] as const));
}

const QUESTION_KIND: Record<QuestionType, string> = {
  mcq: 'a multiple-choice',
  subjective: 'a written-answer',
  coding: 'a coding',
};

interface AnswerWrite {
  questionId: number;
  /** JSON AnswerResponse, or null when the candidate cleared the answer. */
  response: string | null;
  flagged: boolean;
  visited: boolean;
  seq: number;
}

/**
 * Checks every answer of the request against its question and returns the rows to write. Answers to
 * questions outside this test are left out (they are neither stored nor acknowledged). Any answer that
 * does not fit its question fails the whole request before anything is written, so a client never has to
 * guess which half of a rejected request was stored.
 */
function prepareAnswers(
  db: Db,
  answers: readonly SyncAnswerBody[],
  types: ReadonlyMap<number, QuestionType>,
): AnswerWrite[] {
  const issues: FieldIssue[] = [];
  const writes: AnswerWrite[] = [];
  const mcqConfig = db.prepare("SELECT config FROM questions WHERE id = ? AND type = 'mcq'");

  answers.forEach((answer, index) => {
    const type = types.get(answer.questionId);
    if (type === undefined) return;
    const path = `answers.${index}.response`;
    let response: AnswerResponse | null = null;
    if (answer.response !== null) {
      if (answer.response.type !== type) {
        issues.push({
          path: `${path}.type`,
          message: `Question ${answer.questionId} is ${QUESTION_KIND[type]} question and cannot store ${QUESTION_KIND[answer.response.type]} answer`,
        });
        return;
      }
      switch (answer.response.type) {
        case 'mcq': {
          const row = mcqConfig.get(answer.questionId) as { config: string } | undefined;
          const config = parseJson<Partial<McqConfig>>(row?.config, {});
          const known = new Set((config.options ?? []).map((option) => option.id));
          const selected = [...new Set(answer.response.selectedOptionIds)];
          if (selected.some((id) => !known.has(id))) {
            issues.push({
              path: `${path}.selectedOptionIds`,
              message: `A selected option is not one of the options of question ${answer.questionId}`,
            });
            return;
          }
          if (config.multiSelect !== true && selected.length > 1) {
            issues.push({
              path: `${path}.selectedOptionIds`,
              message: `Question ${answer.questionId} accepts only one selected option`,
            });
            return;
          }
          response = { type: 'mcq', selectedOptionIds: selected };
          break;
        }
        case 'subjective':
          response = { type: 'subjective', text: answer.response.text };
          break;
        case 'coding':
          response = { type: 'coding', code: answer.response.code };
          break;
      }
    }
    writes.push({
      questionId: answer.questionId,
      response: response === null ? null : JSON.stringify(response),
      flagged: answer.flagged,
      visited: answer.visited,
      seq: answer.seq,
    });
  });

  if (issues.length > 0) {
    const first = issues[0]!;
    throw new HttpError('validation_error', `${first.path}: ${first.message}`, { issues });
  }
  return writes;
}

/** Stores the answer writes and returns the stored sequence number of every question they name. */
function storeAnswers(
  db: Db,
  attemptId: number,
  writes: readonly AnswerWrite[],
  now: number,
): Record<number, number> {
  const acked: Record<number, number> = {};
  if (writes.length === 0) return acked;
  // The WHERE clause is the whole ordering rule: a write wins only with a higher sequence number than the
  // stored one, so a retry (same seq) or a delayed older request (lower seq) changes nothing.
  const upsert = db.prepare(
    `INSERT INTO answers (attempt_id, question_id, response, flagged, visited, client_seq, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (attempt_id, question_id) DO UPDATE SET
       response = excluded.response, flagged = excluded.flagged, visited = excluded.visited,
       client_seq = excluded.client_seq, updated_at = excluded.updated_at
     WHERE excluded.client_seq > answers.client_seq`,
  );
  const storedSeq = db.prepare('SELECT client_seq FROM answers WHERE attempt_id = ? AND question_id = ?');
  for (const write of writes) {
    upsert.run(
      attemptId,
      write.questionId,
      write.response,
      write.flagged ? 1 : 0,
      write.visited ? 1 : 0,
      write.seq,
      now,
    );
  }
  for (const write of writes) {
    if (write.questionId in acked) continue;
    const row = storedSeq.get(attemptId, write.questionId) as { client_seq: number } | undefined;
    if (row) acked[write.questionId] = row.client_seq;
  }
  return acked;
}

/**
 * Time per question arrives as running totals, so the stored value only ever grows (a late or repeated
 * request cannot take time away) and can never exceed the time the attempt has existed.
 */
function storeTimeSpent(
  db: Db,
  attempt: AttemptRow,
  totals: Readonly<Record<string, number>>,
  types: ReadonlyMap<number, QuestionType>,
  now: number,
): void {
  const elapsedMs = Math.max(0, now - attempt.started_at);
  const upsert = db.prepare(
    `INSERT INTO answers (attempt_id, question_id, time_spent_ms) VALUES (?, ?, ?)
     ON CONFLICT (attempt_id, question_id) DO UPDATE SET
       time_spent_ms = MAX(answers.time_spent_ms, excluded.time_spent_ms)`,
  );
  for (const [key, total] of Object.entries(totals)) {
    const questionId = Number(key);
    const capped = Math.min(total, elapsedMs);
    // Zero adds nothing to a stored total and is no reason to create a row.
    if (!types.has(questionId) || capped <= 0) continue;
    upsert.run(attempt.id, questionId, capped);
  }
}

// ───────────────────────────── proctoring events ─────────────────────────────

export interface EventClock {
  /** ctx.now() of the request. */
  serverNow: number;
  /** The browser's wall clock when it sent the request. */
  clientNow: number;
  startedAt: number;
}

/**
 * SPEC §7: an event's time is stored on the server's clock. The browser's clock may be wrong by any
 * amount, but the distance between "when it happened" and "when it was sent" is measured on one clock and
 * can be trusted, so that distance is subtracted from the server's own time. The result is kept inside
 * the attempt: nothing happened before the start or after now.
 */
export function eventServerTime(clientTime: number, clock: EventClock): number {
  const at = Math.round(clock.serverNow - (clock.clientNow - clientTime));
  return clamp(at, clock.startedAt, clock.serverNow);
}

/** An episode cannot have lasted longer than the time since it began. */
export function eventDuration(
  durationMs: number | null | undefined,
  occurredAt: number,
  serverNow: number,
): number | null {
  if (durationMs == null) return null;
  return clamp(Math.round(durationMs), 0, Math.max(0, serverNow - occurredAt));
}

/** The details of an event as stored; oversized details are dropped rather than failing the event. */
export function eventMetaJson(meta: Record<string, unknown> | null | undefined): string | null {
  if (meta == null) return null;
  const json = JSON.stringify(meta);
  return Buffer.byteLength(json, 'utf8') > LIMITS.eventMetaMaxBytes ? null : json;
}

type KnownEvent = Pick<ProctorEventRow, 'id' | 'type' | 'occurred_at' | 'duration_ms' | 'meta'>;

/**
 * What a further record of an already stored event changes. Records of one episode can arrive more than
 * once and in any order (a request that timed out in the browser may still reach the server later), so
 * the outcome must not depend on the order:
 * - the type only ever moves along EVENT_TYPE_UPGRADES (a focus loss that turned out to be a tab switch);
 * - once the end of the episode is stored, a record from before the end changes nothing;
 * - an episode the server itself had to end (closeOpenEpisodes) can only be shortened by the browser's
 *   own end, never extended over time in which the attempt was over or ran in another page.
 * Returns null when the stored row stays as it is.
 */
export function mergeEventRecord(
  known: KnownEvent,
  incoming: { type: string; durationMs: number | null; meta: string | null },
): { type: ProctorEventRow['type']; durationMs: number | null; meta: string | null } | null {
  const type =
    isClientEventType(incoming.type) && canUpgradeEventType(known.type, incoming.type)
      ? incoming.type
      : known.type;
  let { duration_ms: durationMs, meta } = known;
  if (incoming.durationMs === null) {
    // A record from while the episode was running: it has nothing to add once the end is known.
    if (known.duration_ms === null) meta = incoming.meta ?? meta;
  } else {
    const closedByServer =
      known.duration_ms !== null &&
      episodeClosedBy(parseJson<Record<string, unknown> | null>(known.meta, null)) !== null;
    if (!closedByServer || incoming.durationMs < known.duration_ms!) {
      durationMs = incoming.durationMs;
      meta = incoming.meta ?? meta;
    }
  }
  if (type === known.type && durationMs === known.duration_ms && meta === known.meta) return null;
  return { type, durationMs, meta };
}

/**
 * Stores the client's events and returns the attempt's violation count afterwards. An event id the
 * attempt already knows is a further record of that event (usually the end of an episode): see
 * mergeEventRecord. It is never counted a second time.
 */
function storeEvents(
  ctx: AppContext,
  attempt: AttemptRow,
  events: readonly SyncEventBody[],
  proctoring: ProctoringSettings,
  clock: EventClock,
  types: ReadonlyMap<number, QuestionType>,
): number {
  if (events.length === 0) return attempt.violation_count;
  const { db } = ctx;
  const find = db.prepare(
    `SELECT id, type, occurred_at, duration_ms, meta FROM proctor_events
      WHERE attempt_id = ? AND client_event_id = ?`,
  );
  const update = db.prepare('UPDATE proctor_events SET type = ?, duration_ms = ?, meta = ? WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO proctor_events (attempt_id, type, severity, occurred_at, duration_ms, question_id, meta,
                                 client_event_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let stored = (
    db.prepare('SELECT COUNT(*) AS n FROM proctor_events WHERE attempt_id = ?').get(attempt.id) as {
      n: number;
    }
  ).n;
  let newViolations = 0;

  for (const event of events) {
    // Server-sourced types are never accepted from a browser, and a rule that is switched off for this
    // test produces no events even if a stale or modified page still reports them.
    if (!isClientEventType(event.type) || !isEventEnabled(event.type, proctoring)) continue;

    const known = find.get(attempt.id, event.id) as KnownEvent | undefined;
    if (known) {
      const merged = mergeEventRecord(known, {
        type: event.type,
        durationMs: eventDuration(event.durationMs, known.occurred_at, clock.serverNow),
        meta: eventMetaJson(event.meta),
      });
      if (merged) update.run(merged.type, merged.durationMs, merged.meta, known.id);
      continue;
    }

    // A page stuck in a loop must not be able to fill the database; what is already stored stays useful.
    if (stored >= LIMITS.maxEventsPerAttempt) continue;

    const severity = eventDef(event.type).severity;
    const occurredAt = eventServerTime(event.clientTime, clock);
    // A new page load of the test has reported in, so the page before it is gone: whatever episode that
    // page left open can never be ended by it. (Its own last records, kept in the browser's backup, are
    // sent ahead of this event and have been applied by now.)
    if (event.type === 'page_reload') {
      closeOpenEpisodes(ctx, attempt.id, occurredAt, 'page_reload', { startedBy: occurredAt });
    }
    insert.run(
      attempt.id,
      event.type,
      severity,
      occurredAt,
      eventDuration(event.durationMs, occurredAt, clock.serverNow),
      event.questionId != null && types.has(event.questionId) ? event.questionId : null,
      eventMetaJson(event.meta),
      event.id,
      clock.serverNow,
    );
    stored += 1;
    if (severity === 'violation') newViolations += 1;
  }

  if (newViolations > 0) {
    db.prepare('UPDATE attempts SET violation_count = violation_count + ? WHERE id = ?').run(
      newViolations,
      attempt.id,
    );
  }
  return attempt.violation_count + newViolations;
}

// ───────────────────────────── one request ─────────────────────────────

/**
 * Applies a sync request to an in-progress attempt (the row as loaded for this request). May end the
 * attempt: reaching the violation limit submits it. Call inside a transaction.
 */
function applySync(ctx: AppContext, attempt: AttemptRow, body: SyncBody, ip: string | null): SyncAcks {
  const { db } = ctx;
  const now = ctx.now();
  const test = getTestRow(db, attempt.test_id)!;
  const proctoring = testSettings(test).proctoring;
  const types = questionTypes(db, attempt.test_id);
  const writes = prepareAnswers(db, body.answers ?? [], types);

  // Before anything that could end the attempt: finalizeAttempt reports a silence up to the submission
  // from the stored heartbeat, and this request is the proof that the browser is back.
  recordContact(ctx, attempt, ip);
  if (body.currentQuestionId != null && types.has(body.currentQuestionId)) {
    db.prepare('UPDATE attempts SET current_question_id = ? WHERE id = ?').run(
      body.currentQuestionId,
      attempt.id,
    );
  }

  const ackedSeqs = storeAnswers(db, attempt.id, writes, now);
  if (body.timeSpentMs) storeTimeSpent(db, attempt, body.timeSpentMs, types, now);
  const violationCount = storeEvents(
    ctx,
    attempt,
    body.events ?? [],
    proctoring,
    { serverNow: now, clientNow: body.clientNow, startedAt: attempt.started_at },
    types,
  );

  // SPEC §7: checked on every sync, not only when this request added a violation, so the limit that is
  // configured now is the one that applies.
  if (proctoring.maxViolations > 0 && violationCount >= proctoring.maxViolations) {
    // A violation that arrives with the final flush after the deadline still ends the attempt for that
    // reason, but no attempt lasts longer than its time.
    finalizeAttempt(ctx, attempt.id, 'violation_limit', Math.min(now, attempt.deadline_at));
  }
  return { ackedSeqs, ackedEventIds: eventIds(body) };
}

function syncResponse(ctx: AppContext, attemptId: number, acks: SyncAcks): SyncResponse {
  const attempt = getAttemptRow(ctx.db, attemptId)!;
  const test = getTestRow(ctx.db, attempt.test_id)!;
  const now = ctx.now();
  return {
    status: attempt.status,
    submitReason: attempt.submit_reason,
    serverNow: now,
    deadlineAt: attempt.deadline_at,
    remainingMs: attempt.status === 'in_progress' ? Math.max(0, attempt.deadline_at - now) : 0,
    violationCount: attempt.violation_count,
    maxViolations: testSettings(test).proctoring.maxViolations,
    ackedSeqs: acks.ackedSeqs,
    ackedEventIds: acks.ackedEventIds,
  };
}

/** POST /attempt/sync. `attempt` is the authenticated attempt, already past lazy expiry. */
export function syncAttempt(
  ctx: AppContext,
  attempt: AttemptRow,
  body: SyncBody,
  ip: string | null,
): SyncResponse {
  return tx(ctx.db, () => {
    const acks = attempt.status === 'in_progress' ? applySync(ctx, attempt, body, ip) : nothingStored(body);
    return syncResponse(ctx, attempt.id, acks);
  });
}

/**
 * POST /attempt/submit. The request carries the candidate's last changes: they are stored like a sync and
 * then the attempt is submitted. When the attempt has already ended (time, violation limit, an admin, or
 * an earlier submit whose answer was lost on the way) the stored outcome is reported again.
 *
 * A submit that arrives at or after the deadline (the page submits by itself at zero, and the grace
 * period lets that last request in) is the time running out, not the candidate's decision: it is
 * recorded as time_expired at the deadline, exactly as the sweeper would have recorded it.
 */
export function submitAttempt(
  ctx: AppContext,
  attempt: AttemptRow,
  body: SyncBody,
  ip: string | null,
): SubmitResponse {
  return tx(ctx.db, () => {
    let acks = nothingStored(body);
    if (attempt.status === 'in_progress') {
      acks = applySync(ctx, attempt, body, ip);
      // No effect when the violation limit has just ended the attempt: that reason stands.
      if (ctx.now() >= attempt.deadline_at) {
        finalizeAttempt(ctx, attempt.id, 'time_expired', attempt.deadline_at);
      } else {
        finalizeAttempt(ctx, attempt.id, 'candidate');
      }
    }
    const response = syncResponse(ctx, attempt.id, acks);
    const final = getAttemptRow(ctx.db, attempt.id)!;
    return {
      ...response,
      status: 'submitted',
      remainingMs: 0,
      submittedAt: final.submitted_at ?? response.serverNow,
      answeredCount: final.answered_count,
      questionCount: final.question_count,
    };
  });
}
