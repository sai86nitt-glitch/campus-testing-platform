import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tx } from '../../db';
import { getAttemptRow, listAnswerRows, listProctorEventRows } from '../../db/queries';
import type { AttemptRow, GradingJobRow } from '../../db/rows';
import { silentLogger } from '../../lib/logger';
import {
  createHarness,
  createTestContext,
  FakePython,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedEvent,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import { EXAM } from '../../../shared/constants';
import type { Question } from '../../../shared/types';
import { closeOpenEpisodes, finalizeAttempt, recordServerEvent, startSweeper } from './index';

const MINUTE = 60_000;

interface Fixture {
  testId: number;
  questions: Question[];
  attempt: AttemptRow;
}

/** A 30-minute test with the sample questions and one candidate who has just started. */
function startAttempt(h: Harness, testId?: number): Fixture {
  const id = testId ?? seedTest(h.ctx, { durationMinutes: 30 }).id;
  const questions = testId === undefined ? seedSampleQuestions(h.ctx, id) : [];
  const { attempt } = seedAttempt(h.ctx, seedCandidate(h.ctx, id));
  return { testId: id, questions, attempt };
}

function heartbeat(h: Harness, attemptId: number, at: number | null = h.ctx.now()): void {
  h.ctx.db.prepare('UPDATE attempts SET last_heartbeat_at = ? WHERE id = ?').run(at, attemptId);
}

function jobs(h: Harness): GradingJobRow[] {
  return h.ctx.db.prepare('SELECT * FROM grading_jobs ORDER BY id').all() as GradingJobRow[];
}

describe('recordServerEvent', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('stores the event with the severity of the taxonomy and the given details', () => {
    const { attempt, questions } = startAttempt(h);
    h.clock.advance(5 * MINUTE);
    recordServerEvent(h.ctx, attempt.id, 'connection_lost', {
      occurredAt: attempt.started_at + MINUTE,
      durationMs: 120_000,
      questionId: questions[0]!.id,
      meta: { reason: 'test' },
    });
    const [row] = listProctorEventRows(h.ctx.db, attempt.id);
    expect(row).toMatchObject({
      attempt_id: attempt.id,
      type: 'connection_lost',
      severity: 'warning',
      occurred_at: attempt.started_at + MINUTE,
      duration_ms: 120_000,
      question_id: questions[0]!.id,
      meta: JSON.stringify({ reason: 'test' }),
      client_event_id: null,
      created_at: attempt.started_at + 5 * MINUTE,
    });
  });

  it('defaults to now, no duration, no question and no details', () => {
    const { attempt } = startAttempt(h);
    h.clock.advance(1234);
    recordServerEvent(h.ctx, attempt.id, 'time_extended');
    const [row] = listProctorEventRows(h.ctx.db, attempt.id);
    expect(row).toMatchObject({
      type: 'time_extended',
      severity: 'info',
      occurred_at: attempt.started_at + 1234,
      duration_ms: null,
      question_id: null,
      meta: null,
      client_event_id: null,
    });
  });

  it('never counts toward the violation limit, whatever the severity of the type', () => {
    const { attempt } = startAttempt(h);
    seedEvent(h.ctx, attempt.id, 'tab_switch');
    recordServerEvent(h.ctx, attempt.id, 'session_takeover');
    recordServerEvent(h.ctx, attempt.id, 'tab_switch');
    expect(getAttemptRow(h.ctx.db, attempt.id)!.violation_count).toBe(1);
    expect(listProctorEventRows(h.ctx.db, attempt.id).map((e) => [e.type, e.severity])).toEqual([
      ['tab_switch', 'violation'],
      ['session_takeover', 'warning'],
      ['tab_switch', 'violation'],
    ]);
  });

  it('refuses an event for an attempt that does not exist', () => {
    expect(() => recordServerEvent(h.ctx, 9999, 'started')).toThrow(/FOREIGN KEY/);
  });
});

describe('finalizeAttempt', () => {
  let h: Harness;
  let python: FakePython;
  beforeEach(async () => {
    python = new FakePython();
    h = await createHarness({ python });
  });
  afterEach(async () => {
    await h.close();
  });

  it('submits the attempt, records the submitted event, grades and wakes the grader', () => {
    const { attempt, questions } = startAttempt(h);
    const kick = vi.fn();
    h.ctx.kickGrader = kick;
    const [single] = questions;
    if (single?.type !== 'mcq') throw new Error('expected an MCQ first');
    seedAnswer(h.ctx, attempt.id, single.id, {
      type: 'mcq',
      selectedOptionIds: single.config.correctOptionIds,
    });
    h.clock.advance(10 * MINUTE);
    heartbeat(h, attempt.id);

    expect(finalizeAttempt(h.ctx, attempt.id, 'candidate')).toBe(true);

    const after = getAttemptRow(h.ctx.db, attempt.id)!;
    expect(after).toMatchObject({
      status: 'submitted',
      submit_reason: 'candidate',
      submitted_at: attempt.started_at + 10 * MINUTE,
      score: 2,
      max_score: 20,
      question_count: 4,
      answered_count: 1,
      grading_status: 'complete',
      violation_count: 0,
    });
    const events = listProctorEventRows(h.ctx.db, attempt.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'submitted',
      severity: 'info',
      occurred_at: attempt.started_at + 10 * MINUTE,
      duration_ms: null,
      meta: JSON.stringify({ reason: 'candidate' }),
    });
    // gradeAttemptOnSubmit ran: every question has an answers row now.
    expect(
      listAnswerRows(h.ctx.db, attempt.id)
        .map((a) => a.question_id)
        .sort(),
    ).toEqual(questions.map((q) => q.id).sort());
    expect(kick).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: a second call returns false and changes nothing', () => {
    const { attempt } = startAttempt(h);
    h.clock.advance(MINUTE);
    heartbeat(h, attempt.id);
    expect(finalizeAttempt(h.ctx, attempt.id, 'violation_limit')).toBe(true);
    const first = getAttemptRow(h.ctx.db, attempt.id)!;
    const kick = vi.fn();
    h.ctx.kickGrader = kick;

    h.clock.advance(5 * MINUTE);
    expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(false);
    expect(finalizeAttempt(h.ctx, attempt.id, 'time_expired', first.deadline_at)).toBe(false);

    expect(getAttemptRow(h.ctx.db, attempt.id)).toEqual(first);
    expect(first.submit_reason).toBe('violation_limit');
    expect(listProctorEventRows(h.ctx.db, attempt.id).map((e) => e.type)).toEqual(['submitted']);
    expect(kick).not.toHaveBeenCalled();
  });

  it('returns false for an attempt that does not exist', () => {
    const kick = vi.fn();
    h.ctx.kickGrader = kick;
    expect(finalizeAttempt(h.ctx, 4242, 'admin')).toBe(false);
    expect(kick).not.toHaveBeenCalled();
  });

  it('uses the given submission time, but never one before the start', () => {
    const a = startAttempt(h);
    h.clock.advance(20 * MINUTE);
    heartbeat(h, a.attempt.id);
    expect(finalizeAttempt(h.ctx, a.attempt.id, 'admin', a.attempt.started_at + 7 * MINUTE)).toBe(true);
    expect(getAttemptRow(h.ctx.db, a.attempt.id)!.submitted_at).toBe(a.attempt.started_at + 7 * MINUTE);
    expect(listProctorEventRows(h.ctx.db, a.attempt.id)[0]!.occurred_at).toBe(
      a.attempt.started_at + 7 * MINUTE,
    );

    const b = startAttempt(h, a.testId);
    expect(finalizeAttempt(h.ctx, b.attempt.id, 'admin', b.attempt.started_at - 5000)).toBe(true);
    expect(getAttemptRow(h.ctx.db, b.attempt.id)!.submitted_at).toBe(b.attempt.started_at);
    expect(listProctorEventRows(h.ctx.db, b.attempt.id).map((e) => [e.type, e.occurred_at])).toEqual([
      ['submitted', b.attempt.started_at],
    ]);
  });

  it('records connection_lost for an attempt that had gone quiet before it ended', () => {
    const { attempt } = startAttempt(h);
    const lastSeen = attempt.started_at + 2 * MINUTE;
    heartbeat(h, attempt.id, lastSeen);
    h.clock.set(lastSeen + EXAM.heartbeatGapMs + 1);

    expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(true);

    const events = listProctorEventRows(h.ctx.db, attempt.id);
    expect(events.map((e) => e.type)).toEqual(['connection_lost', 'submitted']);
    expect(events[0]).toMatchObject({
      severity: 'warning',
      occurred_at: lastSeen,
      duration_ms: EXAM.heartbeatGapMs + 1,
      meta: JSON.stringify({ untilSubmission: true }),
      client_event_id: null,
    });
    expect(getAttemptRow(h.ctx.db, attempt.id)!.violation_count).toBe(0);
  });

  it('does not record connection_lost when the gap is exactly the allowed heartbeat gap', () => {
    const { attempt } = startAttempt(h);
    heartbeat(h, attempt.id, attempt.started_at + MINUTE);
    h.clock.set(attempt.started_at + MINUTE + EXAM.heartbeatGapMs);
    expect(finalizeAttempt(h.ctx, attempt.id, 'candidate')).toBe(true);
    expect(listProctorEventRows(h.ctx.db, attempt.id).map((e) => e.type)).toEqual(['submitted']);
  });

  it('measures the quiet period from the start when no heartbeat was ever stored, up to the submission time', () => {
    const { attempt } = startAttempt(h);
    heartbeat(h, attempt.id, null);
    h.clock.advance(60 * MINUTE);
    // The sweeper passes the deadline as the submission time: the gap ends there, not "now".
    expect(finalizeAttempt(h.ctx, attempt.id, 'time_expired', attempt.deadline_at)).toBe(true);
    const [lost] = listProctorEventRows(h.ctx.db, attempt.id);
    expect(lost).toMatchObject({
      type: 'connection_lost',
      occurred_at: attempt.started_at,
      duration_ms: attempt.deadline_at - attempt.started_at,
    });
  });

  it('does not record connection_lost when the last heartbeat is later than the submission time', () => {
    const { attempt } = startAttempt(h);
    h.clock.set(attempt.deadline_at + 20_000);
    heartbeat(h, attempt.id);
    expect(finalizeAttempt(h.ctx, attempt.id, 'time_expired', attempt.deadline_at)).toBe(true);
    expect(listProctorEventRows(h.ctx.db, attempt.id).map((e) => e.type)).toEqual(['submitted']);
  });

  it('leaves no trace when it runs inside an outer transaction that later fails', async () => {
    const grader = h.startGrader();
    const { attempt, questions } = startAttempt(h);
    const coding = questions.find((q) => q.type === 'coding')!;
    const answerId = seedAnswer(h.ctx, attempt.id, coding.id, { type: 'coding', code: 'print(input())' });
    h.clock.advance(3 * MINUTE);
    const before = getAttemptRow(h.ctx.db, attempt.id)!;

    expect(() =>
      tx(h.ctx.db, () => {
        expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(true);
        // Inside the transaction the work is visible …
        expect(getAttemptRow(h.ctx.db, attempt.id)!.status).toBe('submitted');
        expect(jobs(h)).toHaveLength(1);
        throw new Error('outer transaction failed');
      }),
    ).toThrow('outer transaction failed');
    await grader.whenIdle();

    // … and afterwards nothing of it remains.
    expect(getAttemptRow(h.ctx.db, attempt.id)).toEqual(before);
    expect(before.status).toBe('in_progress');
    expect(listProctorEventRows(h.ctx.db, attempt.id)).toEqual([]);
    expect(jobs(h)).toEqual([]);
    const answers = listAnswerRows(h.ctx.db, attempt.id);
    expect(answers.map((a) => a.id)).toEqual([answerId]);
    expect(answers[0]).toMatchObject({ auto_score: null, grading_detail: null });
    expect(python.calls).toHaveLength(0);

    // The attempt can still be finalised normally afterwards.
    expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(true);
    await grader.whenIdle();
    expect(getAttemptRow(h.ctx.db, attempt.id)!.status).toBe('submitted');
    expect(jobs(h).map((j) => j.status)).toEqual(['done']);
  });

  it('commits together with an outer transaction that succeeds, and grading starts only after it', async () => {
    const grader = h.startGrader();
    const { attempt, questions } = startAttempt(h);
    const coding = questions.find((q) => q.type === 'coding')!;
    seedAnswer(h.ctx, attempt.id, coding.id, { type: 'coding', code: 'print(input())' });

    tx(h.ctx.db, () => {
      expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(true);
      // kickGrader was called while this transaction is open; the queued job must still be untouched.
      expect(jobs(h).map((j) => [j.status, j.tries])).toEqual([['queued', 0]]);
    });
    expect(python.calls).toHaveLength(0);
    await grader.whenIdle();

    expect(jobs(h).map((j) => j.status)).toEqual(['done']);
    expect(python.calls).toHaveLength(3);
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      status: 'submitted',
      grading_status: 'complete',
    });
  });
});

describe('episodes the browser left open', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  const eventsOf = (attemptId: number) =>
    listProctorEventRows(h.ctx.db, attemptId).map((event) => ({
      type: event.type,
      duration: event.duration_ms,
      meta: event.meta === null ? null : (JSON.parse(event.meta) as Record<string, unknown>),
    }));

  it('ends them with the attempt: the duration runs up to the submission and says who closed it', () => {
    const { attempt } = startAttempt(h);
    h.clock.advance(10 * MINUTE);
    seedEvent(h.ctx, attempt.id, 'tab_switch', { meta: { also: 'fullscreen_exit' } });
    h.clock.advance(MINUTE);
    seedEvent(h.ctx, attempt.id, 'multiple_monitors');
    seedEvent(h.ctx, attempt.id, 'network_offline');
    heartbeat(h, attempt.id);
    h.clock.advance(30_000);

    expect(finalizeAttempt(h.ctx, attempt.id, 'admin')).toBe(true);
    expect(eventsOf(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 90_000, meta: { also: 'fullscreen_exit', closedBy: 'attempt_end' } },
      { type: 'multiple_monitors', duration: 30_000, meta: { closedBy: 'attempt_end' } },
      { type: 'network_offline', duration: 30_000, meta: { closedBy: 'attempt_end' } },
      { type: 'submitted', duration: null, meta: { reason: 'admin' } },
    ]);
  });

  it('uses the submission time, not the time of the call, when the sweeper ends the attempt later', () => {
    const { attempt } = startAttempt(h);
    h.clock.set(attempt.deadline_at - MINUTE);
    seedEvent(h.ctx, attempt.id, 'focus_lost');
    heartbeat(h, attempt.id);
    h.clock.set(attempt.deadline_at + EXAM.sweepAfterMs);

    finalizeAttempt(h.ctx, attempt.id, 'time_expired', attempt.deadline_at);
    expect(eventsOf(attempt.id)[0]).toEqual({
      type: 'focus_lost',
      duration: MINUTE,
      meta: { closedBy: 'attempt_end' },
    });
  });

  it("leaves alone episodes that have ended, events without a duration and the server's own events", () => {
    const { attempt } = startAttempt(h);
    h.clock.advance(MINUTE);
    seedEvent(h.ctx, attempt.id, 'tab_switch', { durationMs: 4_000, meta: { endedBy: 'pagehide' } });
    seedEvent(h.ctx, attempt.id, 'paste_blocked', { meta: { length: 12 } });
    recordServerEvent(h.ctx, attempt.id, 'session_resumed');
    heartbeat(h, attempt.id);
    h.clock.advance(MINUTE);

    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    expect(eventsOf(attempt.id).slice(0, 3)).toEqual([
      { type: 'tab_switch', duration: 4_000, meta: { endedBy: 'pagehide' } },
      { type: 'paste_blocked', duration: null, meta: { length: 12 } },
      { type: 'session_resumed', duration: null, meta: null },
    ]);
  });

  it('closeOpenEpisodes closes only episodes that began by the given time, and counts them', () => {
    const { attempt } = startAttempt(h);
    h.clock.advance(MINUTE);
    seedEvent(h.ctx, attempt.id, 'fullscreen_exit');
    const reloadAt = h.clock.now() + 20_000;
    h.clock.advance(40_000);
    seedEvent(h.ctx, attempt.id, 'tab_switch');

    expect(closeOpenEpisodes(h.ctx, attempt.id, reloadAt, 'page_reload', { startedBy: reloadAt })).toBe(1);
    expect(eventsOf(attempt.id)).toEqual([
      { type: 'fullscreen_exit', duration: 20_000, meta: { closedBy: 'page_reload' } },
      { type: 'tab_switch', duration: null, meta: null },
    ]);
    expect(closeOpenEpisodes(h.ctx, attempt.id, h.clock.now(), 'new_session')).toBe(1);
    expect(closeOpenEpisodes(h.ctx, attempt.id, h.clock.now(), 'new_session')).toBe(0);
  });

  it('replaces details that are not an object instead of failing on them', () => {
    const { attempt } = startAttempt(h);
    const id = seedEvent(h.ctx, attempt.id, 'tab_switch');
    h.ctx.db.prepare('UPDATE proctor_events SET meta = ? WHERE id = ?').run('[1,2', id);
    h.clock.advance(5_000);
    expect(closeOpenEpisodes(h.ctx, attempt.id, h.clock.now(), 'attempt_end')).toBe(1);
    expect(eventsOf(attempt.id)[0]).toEqual({
      type: 'tab_switch',
      duration: 5_000,
      meta: { closedBy: 'attempt_end' },
    });
  });
});

describe('deadline sweeper', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await h.close();
  });

  it('leaves an attempt alone until sweepAfterMs past its deadline, then submits it as of the deadline', () => {
    const { attempt } = startAttempt(h);
    const sweeper = startSweeper(h.ctx);
    try {
      h.clock.set(attempt.deadline_at + EXAM.sweepAfterMs - 1);
      heartbeat(h, attempt.id, attempt.deadline_at);
      expect(sweeper.sweepOnce()).toBe(0);
      expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
        status: 'in_progress',
        submitted_at: null,
      });
      expect(listProctorEventRows(h.ctx.db, attempt.id)).toEqual([]);

      h.clock.set(attempt.deadline_at + EXAM.sweepAfterMs);
      expect(sweeper.sweepOnce()).toBe(1);
      expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
        status: 'submitted',
        submit_reason: 'time_expired',
        submitted_at: attempt.deadline_at,
        grading_status: 'complete',
        score: 0,
      });
      const events = listProctorEventRows(h.ctx.db, attempt.id);
      expect(events.map((e) => [e.type, e.occurred_at, e.meta])).toEqual([
        ['submitted', attempt.deadline_at, JSON.stringify({ reason: 'time_expired' })],
      ]);

      expect(sweeper.sweepOnce()).toBe(0);
    } finally {
      sweeper.stop();
    }
  });

  it('respects a deadline that was extended', () => {
    const { attempt } = startAttempt(h);
    const extended = attempt.deadline_at + 10 * MINUTE;
    h.ctx.db
      .prepare('UPDATE attempts SET deadline_at = ?, extra_time_ms = ? WHERE id = ?')
      .run(extended, 10 * MINUTE, attempt.id);
    const sweeper = startSweeper(h.ctx);
    try {
      h.clock.set(attempt.deadline_at + 5 * MINUTE);
      heartbeat(h, attempt.id);
      expect(sweeper.sweepOnce()).toBe(0);
      h.clock.set(extended + EXAM.sweepAfterMs);
      expect(sweeper.sweepOnce()).toBe(1);
      expect(getAttemptRow(h.ctx.db, attempt.id)!.submitted_at).toBe(extended);
    } finally {
      sweeper.stop();
    }
  });

  it('finalises only overdue in-progress attempts and reports how many', () => {
    const testId = seedTest(h.ctx, { durationMinutes: 30 }).id;
    seedSampleQuestions(h.ctx, testId);
    const overdueA = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 10 * MINUTE }).attempt;
    const overdueB = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 12 * MINUTE }).attempt;
    const stillRunning = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), {
      durationMs: 30 * MINUTE,
    }).attempt;
    const alreadyDone = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 10 * MINUTE }).attempt;
    h.clock.advance(5 * MINUTE);
    heartbeat(h, alreadyDone.id);
    expect(finalizeAttempt(h.ctx, alreadyDone.id, 'candidate')).toBe(true);
    const doneRow = getAttemptRow(h.ctx.db, alreadyDone.id)!;

    const sweeper = startSweeper(h.ctx);
    try {
      h.clock.set(overdueB.deadline_at + EXAM.sweepAfterMs);
      expect(sweeper.sweepOnce()).toBe(2);
    } finally {
      sweeper.stop();
    }
    expect(getAttemptRow(h.ctx.db, overdueA.id)).toMatchObject({
      status: 'submitted',
      submitted_at: overdueA.deadline_at,
    });
    expect(getAttemptRow(h.ctx.db, overdueB.id)).toMatchObject({
      status: 'submitted',
      submitted_at: overdueB.deadline_at,
    });
    expect(getAttemptRow(h.ctx.db, stillRunning.id)!.status).toBe('in_progress');
    expect(getAttemptRow(h.ctx.db, alreadyDone.id)).toEqual(doneRow);
    expect(doneRow.submit_reason).toBe('candidate');
  });

  it('records the lost connection of a candidate who went quiet before the deadline', () => {
    const { attempt } = startAttempt(h);
    const lastSeen = attempt.started_at + 4 * MINUTE;
    heartbeat(h, attempt.id, lastSeen);
    const sweeper = startSweeper(h.ctx);
    try {
      h.clock.set(attempt.deadline_at + EXAM.sweepAfterMs);
      expect(sweeper.sweepOnce()).toBe(1);
    } finally {
      sweeper.stop();
    }
    expect(
      listProctorEventRows(h.ctx.db, attempt.id).map((e) => [e.type, e.occurred_at, e.duration_ms]),
    ).toEqual([
      ['connection_lost', lastSeen, attempt.deadline_at - lastSeen],
      ['submitted', attempt.deadline_at, null],
    ]);
  });

  it('keeps going when one attempt cannot be finalised, and logs that attempt', () => {
    const testId = seedTest(h.ctx, { durationMinutes: 30 }).id;
    seedSampleQuestions(h.ctx, testId);
    const first = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 10 * MINUTE }).attempt;
    const broken = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 11 * MINUTE }).attempt;
    const last = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 12 * MINUTE }).attempt;
    // Make the database refuse to submit exactly one attempt.
    h.ctx.db.exec(
      `CREATE TEMP TRIGGER refuse_submit BEFORE UPDATE OF status ON attempts WHEN NEW.id = ${broken.id}
       BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`,
    );
    const error = vi.fn();
    h.ctx.logger = { ...silentLogger, error };

    const sweeper = startSweeper(h.ctx);
    try {
      h.clock.set(last.deadline_at + EXAM.sweepAfterMs);
      expect(sweeper.sweepOnce()).toBe(2);
      expect(getAttemptRow(h.ctx.db, first.id)!.status).toBe('submitted');
      expect(getAttemptRow(h.ctx.db, last.id)!.status).toBe('submitted');
      // The failed attempt is untouched (its partial work was rolled back) …
      expect(getAttemptRow(h.ctx.db, broken.id)).toEqual(broken);
      expect(listProctorEventRows(h.ctx.db, broken.id)).toEqual([]);
      expect(listAnswerRows(h.ctx.db, broken.id)).toEqual([]);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]![1]).toMatchObject({ attemptId: broken.id, error: 'simulated failure' });

      // … and is picked up by a later sweep once the cause is gone.
      h.ctx.db.exec('DROP TRIGGER refuse_submit');
      expect(sweeper.sweepOnce()).toBe(1);
      expect(getAttemptRow(h.ctx.db, broken.id)).toMatchObject({
        status: 'submitted',
        submitted_at: broken.deadline_at,
      });
    } finally {
      sweeper.stop();
    }
  });

  it('sweeps once at start-up, then on every interval, until it is stopped', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const testId = seedTest(h.ctx, { durationMinutes: 30 }).id;
    seedSampleQuestions(h.ctx, testId);
    const atStart = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 10 * MINUTE }).attempt;
    const onInterval = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 20 * MINUTE }).attempt;
    const afterStop = seedAttempt(h.ctx, seedCandidate(h.ctx, testId), { durationMs: 30 * MINUTE }).attempt;
    const status = (id: number) => getAttemptRow(h.ctx.db, id)!.status;

    h.clock.set(atStart.deadline_at + EXAM.sweepAfterMs);
    const sweeper = startSweeper(h.ctx);
    expect(status(atStart.id)).toBe('submitted');
    expect(status(onInterval.id)).toBe('in_progress');

    h.clock.set(onInterval.deadline_at + EXAM.sweepAfterMs);
    vi.advanceTimersByTime(EXAM.sweepIntervalMs - 1);
    expect(status(onInterval.id)).toBe('in_progress');
    vi.advanceTimersByTime(1);
    expect(status(onInterval.id)).toBe('submitted');

    sweeper.stop();
    h.clock.set(afterStop.deadline_at + EXAM.sweepAfterMs);
    vi.advanceTimersByTime(5 * EXAM.sweepIntervalMs);
    expect(status(afterStop.id)).toBe('in_progress');
  });

  it('logs instead of throwing when a scheduled sweep cannot read the database', () => {
    const { ctx } = createTestContext();
    const error = vi.fn();
    ctx.logger = { ...silentLogger, error };
    ctx.db.close();
    const sweeper = startSweeper(ctx);
    sweeper.stop();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]![0]).toBe('Sweeper run failed');
  });
});
