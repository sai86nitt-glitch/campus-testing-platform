import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAttemptRow } from '../../db/queries';
import { finalizeAttempt } from '../lifecycle';
import { createHarness, seedAttempt, seedEvent, TEST_ADMIN, TEST_EPOCH, type Harness } from '../../testing';
import { EXAM, LIMITS } from '../../../shared/constants';
import {
  answerCode,
  answerMcq,
  answerText,
  auditLog,
  getReport,
  getSummary,
  MINUTE,
  seedDrive,
  start,
  summingPython,
  type Drive,
} from './fixtures';

let h: Harness;
let drive: Drive;
beforeEach(async () => {
  h = await createHarness({ python: summingPython() });
  drive = seedDrive(h);
});
afterEach(() => h.close());

const post = (path: string, body?: object) => h.agent.post(`/api/admin/attempts/${path}`).send(body);
const grade = (answerId: number, body: object) =>
  h.agent.put(`/api/admin/answers/${answerId}/grade`).send(body);

describe('access and unknown ids', () => {
  const routes = [
    ['get', '/tests/999/results', 'Test', undefined],
    ['get', '/tests/999/report.xlsx', 'Test', undefined],
    ['get', '/attempts/999', 'Attempt', undefined],
    ['post', '/attempts/999/extend', 'Attempt', { minutes: 5 }],
    ['post', '/attempts/999/force-submit', 'Attempt', undefined],
    ['post', '/attempts/999/reopen', 'Attempt', { minutes: 5 }],
    ['delete', '/attempts/999', 'Attempt', undefined],
    ['put', '/answers/999/grade', 'Answer', { score: 1 }],
  ] as const;

  it.each(routes)('%s %s needs a session', async (method, path, _what, body) => {
    const res = await h.anon[method](`/api/admin${path}`).send(body);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it.each(routes)('%s %s answers 404', async (method, path, what, body) => {
    for (const url of [path, path.replace('999', 'nope')]) {
      const res = await h.agent[method](`/api/admin${url}`).send(body);
      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({ code: 'not_found', message: `${what} not found` });
    }
    expect(auditLog(h)).toEqual([]);
  });
});

describe('extend', () => {
  it('moves the deadline, adds up the extra time and records who did it', async () => {
    const { attempt } = start(h, drive);
    h.clock.advance(MINUTE);
    const res = await post(`${attempt.id}/extend`, { minutes: 10 }).expect(200);
    expect(res.body.attempt).toMatchObject({
      status: 'in_progress',
      deadlineAt: attempt.deadline_at + 10 * MINUTE,
      eventCounts: { time_extended: 1 },
    });
    await post(`${attempt.id}/extend`, { minutes: 5 }).expect(200);

    const report = await getReport(h, attempt.id);
    expect(report.attempt).toMatchObject({
      deadlineAt: attempt.deadline_at + 15 * MINUTE,
      extraTimeMs: 15 * MINUTE,
    });
    expect(report.events[0]).toMatchObject({
      type: 'time_extended',
      severity: 'info',
      occurredAt: TEST_EPOCH + MINUTE,
      meta: { minutes: 10, by: TEST_ADMIN.name },
    });
    expect(auditLog(h)[0]).toEqual({
      action: 'attempt.extend',
      admin_id: h.admin.id,
      entity_type: 'attempt',
      entity_id: attempt.id,
      detail: { minutes: 10 },
    });
  });

  it('is refused for a submitted attempt', async () => {
    const { attempt } = start(h, drive);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    const res = await post(`${attempt.id}/extend`, { minutes: 10 }).expect(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      deadline_at: attempt.deadline_at,
      extra_time_ms: 0,
    });
    expect(auditLog(h)).toEqual([]);
  });

  it('works during the grace period; after it the attempt is finalised and the request refused', async () => {
    const { attempt } = start(h, drive);
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs);
    await post(`${attempt.id}/extend`, { minutes: 1 }).expect(200);

    h.clock.set(attempt.deadline_at + MINUTE + EXAM.submitGraceMs + 1);
    const res = await post(`${attempt.id}/extend`, { minutes: 10 }).expect(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      status: 'submitted',
      submit_reason: 'time_expired',
      submitted_at: attempt.deadline_at + MINUTE,
    });
  });

  it.each([{}, { minutes: 0 }, { minutes: 1.5 }, { minutes: LIMITS.maxExtendMinutes + 1 }])(
    'rejects %j for extend and reopen',
    async (body) => {
      const { attempt } = start(h, drive);
      for (const action of ['extend', 'reopen']) {
        const res = await post(`${attempt.id}/${action}`, body).expect(400);
        expect(res.body.error).toMatchObject({
          code: 'validation_error',
          details: { issues: [{ path: 'minutes' }] },
        });
      }
    },
  );
});

describe('force-submit', () => {
  it('ends the attempt now and scores it', async () => {
    const { attempt } = start(h, drive);
    answerMcq(h, drive, attempt.id, 1);
    h.clock.advance(MINUTE);
    const res = await post(`${attempt.id}/force-submit`).expect(200);
    expect(res.body.attempt).toMatchObject({
      status: 'submitted',
      submitReason: 'admin',
      submittedAt: TEST_EPOCH + MINUTE,
      gradingStatus: 'complete',
      score: 2,
      answeredCount: 1,
    });
    expect(auditLog(h)).toMatchObject([{ action: 'attempt.force_submit', entity_id: attempt.id }]);
  });

  it('is refused when the attempt is already submitted, and leaves no audit entry', async () => {
    const { attempt } = start(h, drive);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    const res = await post(`${attempt.id}/force-submit`).expect(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect(getAttemptRow(h.ctx.db, attempt.id)!.submit_reason).toBe('candidate');
    expect(auditLog(h)).toEqual([]);
  });

  it('keeps an overdue attempt as time_expired', async () => {
    const { attempt } = start(h, drive);
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    await post(`${attempt.id}/force-submit`).expect(409);
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      submit_reason: 'time_expired',
      submitted_at: attempt.deadline_at,
    });
  });
});

describe('reopen', () => {
  it('puts the attempt back in progress with a new deadline and without scores', async () => {
    const { attempt } = start(h, drive);
    answerMcq(h, drive, attempt.id, 1);
    const textId = answerText(h, drive, attempt.id);
    answerCode(h, drive, attempt.id);
    for (let i = 0; i < 5; i += 1) seedEvent(h.ctx, attempt.id, 'tab_switch', { durationMs: 100 });
    h.clock.advance(MINUTE);
    finalizeAttempt(h.ctx, attempt.id, 'violation_limit');
    await h.startGrader().whenIdle();
    await grade(textId, { score: 4, comment: 'Good' }).expect(200);
    expect((await getSummary(h, attempt.id)).score).toBe(16);

    h.clock.advance(2 * 60 * MINUTE);
    const reopenedAt = h.ctx.now();
    const res = await post(`${attempt.id}/reopen`, { minutes: 15 }).expect(200);
    expect(res.body.attempt).toMatchObject({
      status: 'in_progress',
      submitReason: null,
      submittedAt: null,
      deadlineAt: reopenedAt + 15 * MINUTE,
      lastHeartbeatAt: reopenedAt,
      gradingStatus: 'pending',
      score: null,
      percent: null,
      scoreByType: { mcq: { score: 0 }, subjective: { score: 0 }, coding: { score: 0 } },
      answeredCount: 3,
      // What was recorded stays on record; only the counter toward the limit starts again.
      violationCount: 5,
    });
    expect(getAttemptRow(h.ctx.db, attempt.id)).toMatchObject({
      violation_count: 0,
      extra_time_ms: 15 * MINUTE,
    });

    const report = await getReport(h, attempt.id);
    expect(report.answers[2]).toMatchObject({
      response: { type: 'subjective' },
      score: null,
      isManual: false,
      graderComment: '',
      gradedByName: null,
      gradedAt: null,
    });
    expect(report.answers[3]).toMatchObject({ autoScore: null, grading: null, gradingPending: false });
    expect(report.events.at(-1)).toMatchObject({
      type: 'reopened',
      occurredAt: reopenedAt,
      meta: { minutes: 15, by: TEST_ADMIN.name },
    });
    expect(auditLog(h).at(-1)).toMatchObject({
      action: 'attempt.reopen',
      admin_id: h.admin.id,
      entity_id: attempt.id,
      detail: { minutes: 15, submitReason: 'violation_limit', score: 16, maxScore: 20 },
    });

    // The next submission scores it from scratch.
    await post(`${attempt.id}/force-submit`).expect(200);
    await h.startGrader().whenIdle();
    expect(await getSummary(h, attempt.id)).toMatchObject({ score: 12, gradingStatus: 'needs_review' });
  });

  it('is refused while the attempt is in progress', async () => {
    const { attempt } = start(h, drive);
    const res = await post(`${attempt.id}/reopen`, { minutes: 15 }).expect(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect(getAttemptRow(h.ctx.db, attempt.id)).toEqual(attempt);
    expect(auditLog(h)).toEqual([]);
  });

  it('works on an attempt whose time ran out before anyone finalised it', async () => {
    const { attempt } = start(h, drive);
    h.clock.set(attempt.deadline_at + 10 * MINUTE);
    const res = await post(`${attempt.id}/reopen`, { minutes: 5 }).expect(200);
    expect(res.body.attempt).toMatchObject({
      status: 'in_progress',
      deadlineAt: attempt.deadline_at + 15 * MINUTE,
      eventCounts: { submitted: 1, reopened: 1 },
    });
  });
});

describe('delete', () => {
  it('removes everything of the attempt so that the candidate can start again', async () => {
    const { candidate, attempt } = start(h, drive);
    const other = start(h, drive, 'Bilal');
    answerCode(h, drive, attempt.id);
    seedEvent(h.ctx, attempt.id, 'tab_switch');
    seedEvent(h.ctx, other.attempt.id, 'tab_switch');
    finalizeAttempt(h.ctx, attempt.id, 'candidate');

    const res = await h.agent.delete(`/api/admin/attempts/${attempt.id}`).expect(200);
    expect(res.body).toEqual({ ok: true });
    const count = (sql: string) => h.ctx.db.prepare(sql).pluck().get();
    expect(count('SELECT COUNT(*) FROM answers')).toBe(0);
    expect(count('SELECT COUNT(*) FROM grading_jobs')).toBe(0);
    expect(count('SELECT COUNT(*) FROM proctor_events')).toBe(1); // the other candidate's

    const { rows } = (await h.agent.get(`/api/admin/tests/${drive.test.id}/results`).expect(200)).body;
    expect(rows).toMatchObject([
      { candidate: { id: candidate.id }, attempt: null },
      { candidate: { id: other.candidate.id }, attempt: { id: other.attempt.id } },
    ]);
    expect(auditLog(h)).toMatchObject([
      {
        action: 'attempt.delete',
        entity_id: attempt.id,
        detail: { testId: drive.test.id, candidateId: candidate.id, status: 'submitted' },
      },
    ]);
    // One attempt per candidate is a database constraint: this insert fails if the old one were left.
    expect(() => seedAttempt(h.ctx, candidate)).not.toThrow();
  });
});

describe('PUT /answers/:id/grade', () => {
  it('marks a subjective answer and completes the grading', async () => {
    const { attempt } = start(h, drive);
    answerMcq(h, drive, attempt.id, 1);
    const answerId = answerText(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    expect(await getSummary(h, attempt.id)).toMatchObject({ gradingStatus: 'needs_review', score: 2 });

    h.clock.advance(MINUTE);
    const res = await grade(answerId, { score: 3.5, comment: ' Clear, but no example. ' }).expect(200);
    expect(res.body.answer).toMatchObject({
      answerId,
      question: { id: drive.questions[2].id },
      score: 3.5,
      maxScore: 5,
      autoScore: null,
      isManual: true,
      graderComment: 'Clear, but no example.',
      gradedByName: TEST_ADMIN.name,
      gradedAt: TEST_EPOCH + MINUTE,
    });
    expect(res.body.attempt).toMatchObject({
      id: attempt.id,
      gradingStatus: 'complete',
      score: 5.5,
      percent: 27.5,
      scoreByType: { subjective: { score: 3.5, max: 5 } },
    });
    expect(auditLog(h)).toEqual([
      {
        action: 'answer.grade',
        admin_id: h.admin.id,
        entity_type: 'answer',
        entity_id: answerId,
        detail: {
          attemptId: attempt.id,
          questionId: drive.questions[2].id,
          score: 3.5,
          previousManualScore: null,
        },
      },
    ]);
  });

  it('overrides a coding score, then goes back to the automatic one', async () => {
    const { attempt } = start(h, drive);
    const answerId = answerCode(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    await h.startGrader().whenIdle();

    const overridden = (await grade(answerId, { score: 0, comment: 'Hard-coded' }).expect(200)).body;
    expect(overridden.answer).toMatchObject({ score: 0, autoScore: 10, isManual: true });
    expect(overridden.answer.grading.passedCount).toBe(3);
    expect(overridden.attempt.score).toBe(0);

    // Changing the score without sending a comment keeps the comment.
    const changed = (await grade(answerId, { score: 1 }).expect(200)).body;
    expect(changed.answer).toMatchObject({ score: 1, graderComment: 'Hard-coded' });

    const cleared = (await grade(answerId, { score: null }).expect(200)).body;
    expect(cleared.answer).toMatchObject({
      score: 10,
      autoScore: 10,
      isManual: false,
      gradedByName: null,
      gradedAt: null,
      graderComment: 'Hard-coded',
    });
    expect(cleared.attempt.score).toBe(10);

    const recommented = (await grade(answerId, { score: null, comment: '' }).expect(200)).body;
    expect(recommented.answer.graderComment).toBe('');
  });

  it('overrides an MCQ score, and clearing manual marks reopens the review of a subjective answer', async () => {
    const { attempt } = start(h, drive);
    const mcqId = answerMcq(h, drive, attempt.id, 0);
    const textId = answerText(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    const mcq = (await grade(mcqId, { score: 2 }).expect(200)).body;
    expect(mcq.answer).toMatchObject({ score: 2, autoScore: -0.5 });

    await grade(textId, { score: 5 }).expect(200);
    const res = (await grade(textId, { score: null }).expect(200)).body;
    expect(res.answer.score).toBeNull();
    expect(res.attempt).toMatchObject({ gradingStatus: 'needs_review', score: 2 });
  });

  it.each([-1, 5.01, 6, 1.234, 'x', undefined])('rejects the score %s for a 5-mark answer', async (score) => {
    const { attempt } = start(h, drive);
    const answerId = answerText(h, drive, attempt.id);
    finalizeAttempt(h.ctx, attempt.id, 'candidate');
    const res = await grade(answerId, { score, comment: 'x' }).expect(400);
    expect(res.body.error).toMatchObject({
      code: 'validation_error',
      details: { issues: [{ path: 'score' }] },
    });
    expect((await getReport(h, attempt.id)).answers[2]).toMatchObject({ score: null, graderComment: '' });
    expect(auditLog(h)).toEqual([]);
  });

  it('is refused while the attempt is in progress', async () => {
    const { attempt } = start(h, drive);
    const answerId = answerText(h, drive, attempt.id);
    const res = await grade(answerId, { score: 3 }).expect(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect((await getReport(h, attempt.id)).answers[2]).toMatchObject({ isManual: false, score: null });
  });
});
