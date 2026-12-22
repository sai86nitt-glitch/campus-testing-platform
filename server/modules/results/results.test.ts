import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { finalizeAttempt } from '../lifecycle';
import {
  createHarness,
  seedAnswer,
  seedCandidate,
  seedEvent,
  seedTest,
  TEST_CLIENT_INFO,
  TEST_EPOCH,
  type Harness,
} from '../../testing';
import { EXAM } from '../../../shared/constants';
import type { ResultsResponse } from '../../../shared/types';
import {
  answerCode,
  answerMcq,
  answerText,
  getReport,
  getSummary,
  MINUTE,
  seedDrive,
  start,
  summingPython,
} from './fixtures';

let h: Harness;
beforeEach(async () => {
  h = await createHarness({ python: summingPython() });
});
afterEach(() => h.close());

const getResults = async (testId: number) =>
  (await h.agent.get(`/api/admin/tests/${testId}/results`).expect(200)).body as ResultsResponse;

describe('GET /tests/:id/results', () => {
  it('returns one row per candidate with the figures of each state', async () => {
    const drive = seedDrive(h, { title: 'Campus 2026', passPercent: 40 });
    // Seeded in this order to show that the rows are sorted by name.
    const submitted = start(h, drive, 'zoya khan');
    const open = start(h, drive, 'Bilal');
    const absent = seedCandidate(h.ctx, drive.test.id, { name: 'Asha', rollNumber: 'R-1' });
    // Another test's candidates must not leak in.
    start(h, seedDrive(h), 'Stranger');

    answerMcq(h, drive, submitted.attempt.id, 1);
    answerCode(h, drive, submitted.attempt.id);
    answerMcq(h, drive, open.attempt.id, 0);
    h.clock.advance(20 * MINUTE);
    h.ctx.db.prepare('UPDATE attempts SET last_heartbeat_at = ?').run(h.ctx.now());
    finalizeAttempt(h.ctx, submitted.attempt.id, 'candidate');
    await h.startGrader().whenIdle();
    h.clock.advance(5 * MINUTE);

    const body = await getResults(drive.test.id);
    expect(body.serverNow).toBe(TEST_EPOCH + 25 * MINUTE);
    expect(body.test).toMatchObject({
      id: drive.test.id,
      title: 'Campus 2026',
      shareUrl: `http://test.local/t/${drive.test.share_token}`,
    });
    expect(body.rows.map((row) => row.candidate.name)).toEqual(['Asha', 'Bilal', 'zoya khan']);

    expect(body.rows[0]).toMatchObject({
      candidate: {
        id: absent.id,
        rollNumber: 'R-1',
        inviteUrl: `http://test.local/c/${absent.invite_token}`,
      },
      attempt: null,
    });
    expect(body.rows[1]!.attempt).toMatchObject({
      id: open.attempt.id,
      status: 'in_progress',
      submitReason: null,
      submittedAt: null,
      timeTakenMs: 25 * MINUTE,
      gradingStatus: 'pending',
      score: null,
      percent: null,
      passed: null,
      answeredCount: 1,
      questionCount: 4,
      violationCount: 0,
      eventCounts: {},
      integrity: 'clean',
    });
    expect(body.rows[2]!.attempt).toEqual({
      id: submitted.attempt.id,
      status: 'submitted',
      submitReason: 'candidate',
      startedAt: TEST_EPOCH,
      deadlineAt: TEST_EPOCH + 60 * MINUTE,
      submittedAt: TEST_EPOCH + 20 * MINUTE,
      lastHeartbeatAt: TEST_EPOCH + 20 * MINUTE,
      timeTakenMs: 20 * MINUTE,
      gradingStatus: 'complete',
      score: 12,
      maxScore: 20,
      percent: 60,
      passed: true,
      scoreByType: {
        mcq: { score: 2, max: 5 },
        subjective: { score: 0, max: 5 },
        coding: { score: 10, max: 10 },
      },
      answeredCount: 2,
      questionCount: 4,
      violationCount: 0,
      eventCounts: { submitted: 1 },
      awayMs: 0,
      integrity: 'clean',
      ip: '203.0.113.7',
      browser: 'Chrome 131 on Windows',
    });
    expect(body.stats).toEqual({
      registered: 3,
      notStarted: 1,
      inProgress: 1,
      submitted: 1,
      averagePercent: 60,
      highestPercent: 60,
      passed: 1,
      flagged: 0,
      needsReview: 0,
      gradingPending: 0,
    });
  });

  it('orders equal names by id', async () => {
    const test = seedTest(h.ctx);
    const ids = ['Sam', 'sam', 'Ravi', 'Sam'].map((name) => seedCandidate(h.ctx, test.id, { name }).id);
    const { rows } = await getResults(test.id);
    expect(rows.map((row) => row.candidate.id)).toEqual([ids[2], ids[0], ids[1], ids[3]]);
  });

  it('aggregates submitted attempts only, and counts flagged attempts in any state', async () => {
    const drive = seedDrive(h);
    const finish = (name: string, prepare: (attemptId: number) => void) => {
      const { attempt } = start(h, drive, name);
      prepare(attempt.id);
      finalizeAttempt(h.ctx, attempt.id, 'candidate');
    };
    finish('A', (id) => answerMcq(h, drive, id, 1)); // 2/20 = 10 %
    finish('B', (id) => answerMcq(h, drive, id, 0)); // −0.5 → 0 %
    finish('C', (id) => answerText(h, drive, id)); // awaits marks, 0 %
    finish('D', (id) => {
      answerMcq(h, drive, id, 1);
      answerCode(h, drive, id); // no grader is running, so the job stays queued: 10 %
    });
    seedEvent(h.ctx, start(h, drive, 'E').attempt.id, 'multiple_monitors', { durationMs: 1 });

    const { stats } = await getResults(drive.test.id);
    expect(stats).toEqual({
      registered: 5,
      notStarted: 0,
      inProgress: 1,
      submitted: 4,
      averagePercent: 5,
      highestPercent: 10,
      passed: null, // the test has no pass mark
      flagged: 1,
      needsReview: 1,
      gradingPending: 1,
    });
  });

  it('has null averages and zero passes when nobody has submitted', async () => {
    const drive = seedDrive(h, { passPercent: 50 });
    start(h, drive);
    const { stats } = await getResults(drive.test.id);
    expect(stats).toMatchObject({ averagePercent: null, highestPercent: null, passed: 0, submitted: 0 });
  });

  it('finalises overdue attempts at their deadline once the grace period is over', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    answerMcq(h, drive, attempt.id, 1);

    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs);
    expect((await getResults(drive.test.id)).rows[0]!.attempt!.status).toBe('in_progress');

    h.clock.advance(1);
    const body = await getResults(drive.test.id);
    expect(body.rows[0]!.attempt).toMatchObject({
      status: 'submitted',
      submitReason: 'time_expired',
      submittedAt: attempt.deadline_at,
      timeTakenMs: 60 * MINUTE,
      score: 2,
    });
    expect(body.stats).toMatchObject({ inProgress: 0, submitted: 1 });
    expect(body.test.inProgressCount).toBe(0);
  });

  it('answers 404 for an unknown test', async () => {
    for (const id of ['999', 'abc']) {
      const res = await h.agent.get(`/api/admin/tests/${id}/results`).expect(404);
      expect(res.body.error).toEqual({ code: 'not_found', message: 'Test not found' });
    }
  });
});

describe('pass or fail', () => {
  it('stays open while marks can still come in, then fails', async () => {
    const drive = seedDrive(h, { passPercent: 75 });
    const { attempt } = start(h, drive);
    const textId = answerText(h, drive, attempt.id);
    answerCode(h, drive, attempt.id);
    expect((await getSummary(h, attempt.id)).passed).toBeNull();

    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    expect(await getSummary(h, attempt.id)).toMatchObject({ gradingStatus: 'pending', passed: null });

    await h.startGrader().whenIdle();
    expect(await getSummary(h, attempt.id)).toMatchObject({
      gradingStatus: 'needs_review',
      percent: 50,
      passed: null,
    });

    const grade = (score: number) =>
      h.agent.put(`/api/admin/answers/${textId}/grade`).send({ score }).expect(200);
    // 14.99 / 20 is just below the pass mark, 15 / 20 is exactly on it.
    expect((await grade(4.99)).body.attempt).toMatchObject({
      gradingStatus: 'complete',
      percent: 74.95,
      passed: false,
    });
    expect((await grade(5)).body.attempt).toMatchObject({ percent: 75, passed: true });
  });

  it('is a pass as soon as the known marks are enough', async () => {
    const drive = seedDrive(h, { passPercent: 10 });
    const { attempt } = start(h, drive);
    answerMcq(h, drive, attempt.id, 1);
    answerText(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    expect(await getSummary(h, attempt.id)).toMatchObject({ gradingStatus: 'needs_review', passed: true });
  });
});

describe('live answered count', () => {
  it('counts non-blank stored answers and ignores untouched starter code', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    const answered = async () => (await getResults(drive.test.id)).rows[0]!.attempt!.answeredCount;
    expect(await answered()).toBe(0);

    seedAnswer(h.ctx, attempt.id, drive.questions[0].id, { type: 'mcq', selectedOptionIds: [] });
    seedAnswer(h.ctx, attempt.id, drive.questions[1].id, null);
    answerText(h, drive, attempt.id, '   ');
    answerCode(h, drive, attempt.id, 'a, b = map(int, input().split())\n');
    expect(await answered()).toBe(0);

    answerMcq(h, drive, attempt.id, 0);
    answerCode(h, drive, attempt.id, 'a, b = map(int, input().split())\nprint(a)');
    expect(await answered()).toBe(2);
    // The stored column is only written at submission, so the figure above cannot come from it.
    expect(h.ctx.db.prepare('SELECT answered_count FROM attempts').pluck().get()).toBe(0);
  });
});

describe('integrity figures', () => {
  it('derives counts, away time and rating from the stored events', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    seedEvent(h.ctx, attempt.id, 'tab_switch', { durationMs: 20_000 });
    seedEvent(h.ctx, attempt.id, 'tab_switch', { durationMs: 5_000 });
    seedEvent(h.ctx, attempt.id, 'paste_blocked');
    seedEvent(h.ctx, attempt.id, 'connection_lost', { durationMs: 500_000 });
    // The column is the counter toward the auto-submit limit and must not be what is reported.
    h.ctx.db.prepare('UPDATE attempts SET violation_count = 0').run();

    expect(await getSummary(h, attempt.id)).toMatchObject({
      violationCount: 2,
      eventCounts: { tab_switch: 2, paste_blocked: 1, connection_lost: 1 },
      awayMs: 25_000,
      integrity: 'review',
    });
  });

  it('counts an episode that never ended up to now, and up to the submission afterwards', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    seedEvent(h.ctx, attempt.id, 'focus_lost');
    h.clock.advance(59_999);
    expect(await getSummary(h, attempt.id)).toMatchObject({ awayMs: 59_999, integrity: 'review' });
    h.clock.advance(1);
    expect(await getSummary(h, attempt.id)).toMatchObject({ awayMs: 60_000, integrity: 'suspicious' });

    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    h.clock.advance(10 * MINUTE);
    expect((await getSummary(h, attempt.id)).awayMs).toBe(60_000);
  });

  it('rates an attempt closed by the violation limit as suspicious', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    seedEvent(h.ctx, attempt.id, 'fullscreen_exit', { durationMs: 1_000 });
    finalizeAttempt(h.ctx, attempt.id, 'violation_limit');
    expect(await getSummary(h, attempt.id)).toMatchObject({ violationCount: 1, integrity: 'suspicious' });
  });

  it('keeps the events of two candidates apart', async () => {
    const drive = seedDrive(h);
    const a = start(h, drive, 'A');
    start(h, drive, 'B');
    seedEvent(h.ctx, a.attempt.id, 'tab_switch', { durationMs: 1_000 });
    const { rows } = await getResults(drive.test.id);
    expect(rows.map((row) => [row.attempt!.violationCount, row.attempt!.awayMs])).toEqual([
      [1, 1_000],
      [0, 0],
    ]);
  });
});

describe('GET /attempts/:id', () => {
  it('describes the test, the candidate and the browser', async () => {
    const drive = seedDrive(h, { title: 'Campus 2026', passPercent: 40, durationMinutes: 45 });
    const { candidate, attempt } = start(h, drive, 'Asha Rao');
    h.clock.advance(MINUTE);
    const report = await getReport(h, attempt.id);
    expect(report.test).toMatchObject({
      id: drive.test.id,
      title: 'Campus 2026',
      durationMinutes: 45,
      passPercent: 40,
      settings: { proctoring: { maxViolations: 5 } },
    });
    expect(report.candidate).toMatchObject({
      id: candidate.id,
      name: 'Asha Rao',
      inviteUrl: `http://test.local/c/${candidate.invite_token}`,
    });
    expect(report.attempt).toMatchObject({
      id: attempt.id,
      userAgent: TEST_CLIENT_INFO.userAgent,
      clientInfo: TEST_CLIENT_INFO,
      extraTimeMs: 0,
    });
    expect(report.serverNow).toBe(TEST_EPOCH + MINUTE);
  });

  it('lists every question in the order of the test and creates the missing answer rows', async () => {
    const drive = seedDrive(h);
    const [q1, q2, q3, q4] = drive.questions;
    // Canonical order is the stored position, not the id and not the attempt's shuffled order.
    h.ctx.db.prepare('UPDATE questions SET position = 99 WHERE id = ?').run(q1.id);
    const { attempt } = start(h, drive);
    h.ctx.db
      .prepare('UPDATE attempts SET question_order = ?')
      .run(JSON.stringify([q4.id, q3.id, q2.id, q1.id]));
    const textId = seedAnswer(
      h.ctx,
      attempt.id,
      q3.id,
      { type: 'subjective', text: 'Hello' },
      { flagged: true, timeSpentMs: 4_200 },
    );

    const { answers } = await getReport(h, attempt.id);
    expect(answers.map((answer) => answer.question.id)).toEqual([q2.id, q3.id, q4.id, q1.id]);
    expect(answers[1]).toMatchObject({
      answerId: textId,
      response: { type: 'subjective', text: 'Hello' },
      answered: true,
      score: null,
      maxScore: 5,
      flagged: true,
      visited: true,
      timeSpentMs: 4_200,
    });
    expect(answers[2]).toMatchObject({
      question: { type: 'coding', testCases: [{ isSample: true }, { isSample: false }, { weight: 2 }] },
      response: null,
      answered: false,
      visited: false,
    });
    const stored = h.ctx.db.prepare('SELECT id FROM answers WHERE attempt_id = ?').pluck().all(attempt.id);
    expect([...stored].sort()).toEqual(answers.map((answer) => answer.answerId).sort());

    // Reading again reuses the rows.
    const again = await getReport(h, attempt.id);
    expect(again.answers.map((a) => a.answerId)).toEqual(answers.map((a) => a.answerId));
  });

  it('shows whether code still waits for the grader, then the per-case detail', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    answerCode(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');

    expect((await getReport(h, attempt.id)).answers.map((a) => a.gradingPending)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    h.ctx.db.prepare("UPDATE grading_jobs SET status = 'running'").run();
    expect((await getReport(h, attempt.id)).answers[3]).toMatchObject({
      gradingPending: true,
      score: null,
      grading: null,
    });

    h.ctx.db.prepare("UPDATE grading_jobs SET status = 'queued'").run();
    await h.startGrader().whenIdle();
    expect((await getReport(h, attempt.id)).answers[3]).toMatchObject({
      gradingPending: false,
      score: 10,
      autoScore: 10,
      isManual: false,
      gradedByName: null,
      gradedAt: null,
      grading: { kind: 'coding', passedCount: 3, totalCount: 3 },
    });
  });

  it('lists the events by time, then by insertion', async () => {
    const drive = seedDrive(h);
    const { attempt } = start(h, drive);
    const at = TEST_EPOCH + MINUTE;
    const late = seedEvent(h.ctx, attempt.id, 'copy_blocked', {
      occurredAt: at + 1,
      questionId: drive.questions[0].id,
      meta: { length: 12 },
    });
    const first = seedEvent(h.ctx, attempt.id, 'tab_switch', { occurredAt: at, durationMs: 900 });
    const second = seedEvent(h.ctx, attempt.id, 'page_reload', { occurredAt: at });
    const { events } = await getReport(h, attempt.id);
    expect(events.map((event) => event.id)).toEqual([first, second, late]);
    expect(events[2]).toEqual({
      id: late,
      type: 'copy_blocked',
      severity: 'warning',
      occurredAt: at + 1,
      durationMs: null,
      questionId: drive.questions[0].id,
      meta: { length: 12 },
    });
  });

  it('finalises the attempt first when it is overdue', async () => {
    const { attempt } = start(h, seedDrive(h));
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    const report = await getReport(h, attempt.id);
    expect(report.attempt).toMatchObject({
      status: 'submitted',
      submitReason: 'time_expired',
      submittedAt: attempt.deadline_at,
    });
    expect(report.events.map((event) => event.type)).toContain('submitted');
  });
});
