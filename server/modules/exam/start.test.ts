import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../../lib/crypto';
import {
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  TEST_CLIENT_INFO,
  type Harness,
} from '../../testing';
import { EXAM } from '../../../shared/constants';
import type {
  CandidateHome,
  ExamMcqQuestion,
  ExamPayload,
  McqQuestion,
  StartResponse,
} from '../../../shared/types';
import { finalizeAttempt, recordServerEvent } from '../lifecycle';
import {
  attemptRow,
  createExamHarness,
  eventRows,
  eventTypes,
  examClient,
  HOME_IP,
  OTHER_IP,
} from './fixtures';

let h: Harness;
let client: ReturnType<typeof examClient>;

beforeEach(async () => {
  h = await createExamHarness();
  client = examClient(h);
});

afterEach(async () => {
  await h.close();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function attemptCount(testId: number): number {
  return (
    h.ctx.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE test_id = ?').get(testId) as { n: number }
  ).n;
}

/** A published test with the sample questions and one invited candidate. */
function readyTest(options: Parameters<typeof seedTest>[1] = {}) {
  const test = seedTest(h.ctx, options);
  const questions = seedSampleQuestions(h.ctx, test.id);
  const candidate = seedCandidate(h.ctx, test.id, { name: 'Asha Rao', email: 'asha@example.com' });
  return { test, questions, candidate };
}

async function startExam(inviteToken: string): Promise<StartResponse> {
  const res = await client.start(inviteToken);
  expect(res.status).toBe(201);
  return res.body;
}

describe('GET /api/candidate/:inviteToken', () => {
  it('answers 404 for a personal link that does not exist', async () => {
    const res = await client.home('no-such-token');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('carries exactly the fields of CandidateHome', async () => {
    const { candidate } = readyTest({ instructions: 'No calculators.' });
    seedCandidate(h.ctx, candidate.test_id, { name: 'Someone Else', email: 'else@example.com' });
    const res = await client.home(candidate.invite_token);
    expect(Object.keys(res.body).sort()).toEqual(
      ['attemptState', 'candidate', 'remainingMs', 'submitReason', 'submittedAt', 'test'].sort(),
    );
    expect(res.body.candidate).toEqual({ name: 'Asha Rao', email: 'asha@example.com' });
    expect(res.body.test.instructions).toBe('No calculators.');
    expect(JSON.stringify(res.body)).not.toContain('else@example.com');
  });

  it('shows the time left while the attempt is in progress', async () => {
    const { candidate } = readyTest({ durationMinutes: 30 });
    await startExam(candidate.invite_token);
    h.clock.advance(12 * MINUTE);
    const home: CandidateHome = (await client.home(candidate.invite_token)).body;
    expect(home.attemptState).toBe('in_progress');
    expect(home.remainingMs).toBe(18 * MINUTE);
    expect(home.submittedAt).toBeNull();
    expect(home.submitReason).toBeNull();
  });

  it('reports whether a NEW attempt could start, independent of this candidate being in progress', async () => {
    const { test, candidate } = readyTest();
    await startExam(candidate.invite_token);
    h.ctx.db.prepare("UPDATE tests SET status = 'closed' WHERE id = ?").run(test.id);
    const home: CandidateHome = (await client.home(candidate.invite_token)).body;
    expect(home.attemptState).toBe('in_progress');
    expect(home.test.availability).toEqual({ open: false, reason: 'closed' });
  });

  it('keeps the attempt open through the grace period, with no time left', async () => {
    const { candidate } = readyTest({ durationMinutes: 30 });
    const { exam } = await startExam(candidate.invite_token);
    h.clock.set(exam.deadlineAt + EXAM.submitGraceMs);
    const home: CandidateHome = (await client.home(candidate.invite_token)).body;
    expect(home.attemptState).toBe('in_progress');
    expect(home.remainingMs).toBe(0);
  });

  it('finalises an attempt that is past its deadline and the grace period', async () => {
    const { candidate } = readyTest({ durationMinutes: 30 });
    const { exam } = await startExam(candidate.invite_token);
    h.clock.set(exam.deadlineAt + EXAM.submitGraceMs + 1);
    const home: CandidateHome = (await client.home(candidate.invite_token)).body;
    expect(home.attemptState).toBe('submitted');
    expect(home.submitReason).toBe('time_expired');
    expect(home.submittedAt).toBe(exam.deadlineAt);
    expect(home.remainingMs).toBeNull();
    expect(attemptRow(h, exam.attemptId)).toMatchObject({
      status: 'submitted',
      submit_reason: 'time_expired',
      submitted_at: exam.deadlineAt,
    });
  });
});

describe('a link that was mangled on the way', () => {
  it('answers 404, not a server error, when the token is not valid percent-encoding', async () => {
    for (const res of [
      await h.anon.get('/api/candidate/abc%'),
      await h.anon.get('/api/public/tests/%E0%A4%A'),
      await h.anon.post('/api/candidate/abc%2/start').send({ clientInfo: TEST_CLIENT_INFO }),
      await h.anon.post('/api/public/tests/%zz/register').send({ name: 'A', email: 'a@example.com' }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    }
  });
});

describe('POST /api/candidate/:inviteToken/start — a new attempt', () => {
  it('answers 404 for a personal link that does not exist', async () => {
    const res = await client.start('no-such-token');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('rejects a request without the system-check report', async () => {
    const { test, candidate } = readyTest();
    const res = await h.anon.post(`/api/candidate/${candidate.invite_token}/start`).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(attemptCount(test.id)).toBe(0);
  });

  it('creates the attempt with its deadline, client details and a started event', async () => {
    const { test, questions, candidate } = readyTest({ durationMinutes: 45 });
    const now = h.clock.now();
    const { attemptToken, exam } = await startExam(candidate.invite_token);

    const row = attemptRow(h, exam.attemptId);
    expect(row).toMatchObject({
      test_id: test.id,
      candidate_id: candidate.id,
      status: 'in_progress',
      started_at: now,
      deadline_at: now + 45 * MINUTE,
      last_heartbeat_at: now,
      ip: HOME_IP,
      user_agent: TEST_CLIENT_INFO.userAgent,
      violation_count: 0,
      question_count: questions.length,
      score: null,
    });
    expect(JSON.parse(row.client_info!)).toEqual(TEST_CLIENT_INFO);
    // Only the hash of the token is stored, and the token is a fresh 32-byte value.
    expect(row.token_hash).toBe(sha256(attemptToken));
    expect(Buffer.from(attemptToken, 'base64url')).toHaveLength(32);
    expect(JSON.stringify(row)).not.toContain(attemptToken);

    const events = eventRows(h, exam.attemptId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'started', severity: 'info', occurred_at: now });

    expect(exam).toMatchObject({
      status: 'in_progress',
      submitReason: null,
      candidate: { name: 'Asha Rao', email: 'asha@example.com' },
      startedAt: now,
      deadlineAt: now + 45 * MINUTE,
      serverNow: now,
      remainingMs: 45 * MINUTE,
      violationCount: 0,
      maxViolations: 5,
      appName: h.ctx.config.appName,
    });
    expect(exam.test).toEqual({
      title: test.title,
      instructions: test.instructions,
      durationMinutes: 45,
      proctoring: {
        detectTabSwitch: true,
        requireFullscreen: true,
        blockMultipleMonitors: true,
        blockCopyPaste: true,
        desktopOnly: true,
        maxViolations: 5,
      },
    });
  });

  it("stores the browser's User-Agent header, cut to 500 characters", async () => {
    const { candidate } = readyTest();
    const header = `Mozilla/5.0 (X11; Linux x86_64) ${'x'.repeat(600)}`;
    const res = await client.start(candidate.invite_token).set('User-Agent', header);
    expect(res.status).toBe(201);
    expect(attemptRow(h, res.body.exam.attemptId).user_agent).toBe(header.slice(0, 500));
  });

  it('gives the full duration even when the window ends during the attempt', async () => {
    const { candidate } = readyTest({ durationMinutes: 60, endsAt: h.clock.now() });
    const now = h.clock.now();
    const { exam } = await startExam(candidate.invite_token);
    expect(exam.deadlineAt).toBe(now + HOUR);
  });

  it.each([
    ['not_published', { status: 'draft' as const }],
    ['closed', { status: 'closed' as const }],
    ['not_started_yet', { startsIn: MINUTE }],
    ['window_closed', { endsIn: -1 }],
  ])('refuses with test_not_available (%s) and creates nothing', async (reason, when) => {
    const { test, candidate } = readyTest({
      ...('status' in when ? { status: when.status } : {}),
      ...('startsIn' in when ? { startsAt: h.clock.now() + when.startsIn } : {}),
      ...('endsIn' in when ? { endsAt: h.clock.now() + when.endsIn } : {}),
    });
    const res = await client.start(candidate.invite_token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('test_not_available');
    expect(res.body.error.details).toEqual({ reason });
    expect(attemptCount(test.id)).toBe(0);
  });

  it('reports a test that cannot be started before it reports the device', async () => {
    const { candidate } = readyTest({ status: 'closed' });
    const res = await client.start(candidate.invite_token, { userAgent: MOBILE_UA });
    expect(res.body.error.code).toBe('test_not_available');
  });
});

describe('POST /api/candidate/:inviteToken/start — device requirements', () => {
  const failureIds = (body: { error: { details: { failures: { id: string }[] } } }) =>
    body.error.details.failures.map((failure) => failure.id);

  it('refuses a phone when the test is desktop-only', async () => {
    const { test, candidate } = readyTest();
    const res = await client.start(candidate.invite_token, { userAgent: MOBILE_UA });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('requirements_not_met');
    expect(failureIds(res.body)).toEqual(['desktop']);
    expect(res.body.error.message).toMatch(/laptop or desktop/);
    expect(attemptCount(test.id)).toBe(0);
  });

  it('refuses an extended display when extra monitors are blocked', async () => {
    const { test, candidate } = readyTest();
    const res = await client.start(candidate.invite_token, { isExtended: true });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('requirements_not_met');
    expect(failureIds(res.body)).toEqual(['single_monitor']);
    expect(attemptCount(test.id)).toBe(0);
  });

  it('refuses a browser that cannot report extra monitors (isExtended null)', async () => {
    const { test, candidate } = readyTest();
    const res = await client.start(candidate.invite_token, { isExtended: null });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('requirements_not_met');
    expect(failureIds(res.body)).toEqual(['browser']);
    expect(attemptCount(test.id)).toBe(0);
  });

  it('lists every failure at once', async () => {
    const { candidate } = readyTest();
    const res = await client.start(candidate.invite_token, { userAgent: MOBILE_UA, isExtended: true });
    expect(failureIds(res.body)).toEqual(['desktop', 'single_monitor']);
  });

  it('lets a phone in when the desktop-only rule is off', async () => {
    const { candidate } = readyTest({ settings: { proctoring: { desktopOnly: false } } });
    const res = await client.start(candidate.invite_token, { userAgent: MOBILE_UA });
    expect(res.status).toBe(201);
  });

  it('lets an extended display and an unsupported browser in when the monitor rule is off', async () => {
    const { test } = readyTest({ settings: { proctoring: { blockMultipleMonitors: false } } });
    const extended = seedCandidate(h.ctx, test.id);
    const unknown = seedCandidate(h.ctx, test.id);
    expect((await client.start(extended.invite_token, { isExtended: true })).status).toBe(201);
    expect((await client.start(unknown.invite_token, { isExtended: null })).status).toBe(201);
  });

  it('checks again on resume, and a refused resume leaves the running session untouched', async () => {
    const { candidate } = readyTest();
    const { attemptToken, exam } = await startExam(candidate.invite_token);
    h.clock.advance(MINUTE);

    const res = await client.start(candidate.invite_token, { isExtended: true });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('requirements_not_met');

    expect((await client.exam(attemptToken)).status).toBe(200);
    expect(eventTypes(h, exam.attemptId)).toEqual(['started']);
    expect(attemptRow(h, exam.attemptId).last_heartbeat_at).toBe(exam.startedAt);
  });
});

describe('POST /api/candidate/:inviteToken/start — resuming', () => {
  it('answers 200 with a new token; the old token stops working at once', async () => {
    const { candidate } = readyTest();
    const first = await startExam(candidate.invite_token);
    h.clock.advance(5 * MINUTE);

    const resumed = await client.start(candidate.invite_token);
    expect(resumed.status).toBe(200);
    const second: StartResponse = resumed.body;
    expect(second.attemptToken).not.toBe(first.attemptToken);
    expect(second.exam.attemptId).toBe(first.exam.attemptId);
    // The clock never pauses: the deadline is the one fixed at the first start.
    expect(second.exam.deadlineAt).toBe(first.exam.deadlineAt);
    expect(second.exam.remainingMs).toBe(55 * MINUTE);
    expect(attemptRow(h, first.exam.attemptId).token_hash).toBe(sha256(second.attemptToken));

    for (const res of [
      await client.exam(first.attemptToken),
      await client.sync(first.attemptToken),
      await client.submit(first.attemptToken),
    ]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('session_superseded');
    }
    // The stale session's submit must not have ended the attempt.
    expect(attemptRow(h, first.exam.attemptId).status).toBe('in_progress');
    expect((await client.exam(second.attemptToken)).status).toBe(200);
  });

  it('returns the answers saved so far', async () => {
    const { candidate, questions } = readyTest();
    const written = questions[2]!;
    const first = await startExam(candidate.invite_token);
    await client.sync(first.attemptToken, {
      answers: [
        {
          questionId: written.id,
          response: { type: 'subjective', text: 'Half an answer' },
          flagged: true,
          visited: true,
          seq: 4,
        },
      ],
    });
    const second: StartResponse = (await client.start(candidate.invite_token)).body;
    expect(second.exam.answers[written.id]).toEqual({
      response: { type: 'subjective', text: 'Half an answer' },
      flagged: true,
      visited: true,
      seq: 4,
      timeSpentMs: 0,
    });
  });

  it('records session_takeover when the previous session was heard from within the alive window', async () => {
    const { candidate } = readyTest();
    const { attemptToken, exam } = await startExam(candidate.invite_token);
    h.clock.advance(10 * MINUTE);
    await client.sync(attemptToken);
    h.clock.advance(EXAM.sessionAliveMs);

    expect((await client.start(candidate.invite_token)).status).toBe(200);
    const events = eventRows(h, exam.attemptId);
    expect(events.map((e) => e.type)).toEqual(['started', 'connection_lost', 'session_takeover']);
    expect(events[2]).toMatchObject({ severity: 'warning', occurred_at: h.clock.now() });
  });

  it('records session_resumed when the previous session had gone quiet', async () => {
    const { candidate } = readyTest();
    const { attemptToken, exam } = await startExam(candidate.invite_token);
    await client.sync(attemptToken);
    h.clock.advance(EXAM.sessionAliveMs + 1);

    expect((await client.start(candidate.invite_token)).status).toBe(200);
    const events = eventRows(h, exam.attemptId);
    expect(events.map((e) => e.type)).toEqual(['started', 'session_resumed']);
    expect(events[1]).toMatchObject({ severity: 'info', occurred_at: h.clock.now() });
  });

  it('measures the silence from the start when no sync ever arrived', async () => {
    const { candidate } = readyTest();
    const { exam } = await startExam(candidate.invite_token);
    h.clock.advance(1000);
    await client.start(candidate.invite_token);
    expect(eventTypes(h, exam.attemptId)).toEqual(['started', 'session_takeover']);
  });

  it('also records the lost connection when the silence before the resume was long', async () => {
    const { candidate } = readyTest();
    const { attemptToken, exam } = await startExam(candidate.invite_token);
    h.clock.advance(MINUTE);
    await client.sync(attemptToken);
    const lastSeenAt = h.clock.now();
    h.clock.advance(7 * MINUTE);

    await client.start(candidate.invite_token);
    const events = eventRows(h, exam.attemptId);
    expect(events.map((e) => e.type)).toEqual(['started', 'connection_lost', 'session_resumed']);
    expect(events[1]).toMatchObject({
      occurred_at: lastSeenAt,
      duration_ms: 7 * MINUTE,
      severity: 'warning',
    });

    // The resume counts as contact: the next sync does not report the same gap again.
    const second: StartResponse = (await client.start(candidate.invite_token)).body;
    await client.sync(second.attemptToken);
    expect(eventTypes(h, exam.attemptId).filter((type) => type === 'connection_lost')).toHaveLength(1);
  });

  it('is a resume, not a takeover, right after an admin reopened the attempt', async () => {
    const { candidate } = readyTest();
    const { exam } = await startExam(candidate.invite_token);
    finalizeAttempt(h.ctx, exam.attemptId, 'admin');
    h.clock.advance(20 * MINUTE);
    // What the reopen action leaves behind: in progress again, heartbeat stamped, a reopened event.
    h.ctx.db
      .prepare(
        "UPDATE attempts SET status = 'in_progress', submit_reason = NULL, submitted_at = NULL, deadline_at = ?, last_heartbeat_at = ? WHERE id = ?",
      )
      .run(h.clock.now() + 10 * MINUTE, h.clock.now(), exam.attemptId);
    recordServerEvent(h.ctx, exam.attemptId, 'reopened');
    h.clock.advance(5000);

    const resumed = await client.start(candidate.invite_token);
    expect(resumed.status).toBe(200);
    expect(eventTypes(h, exam.attemptId).at(-1)).toBe('session_resumed');

    // From here on the reopened attempt has a live session again, and a second resume is a takeover.
    h.clock.advance(5000);
    await client.start(candidate.invite_token);
    expect(eventTypes(h, exam.attemptId).at(-1)).toBe('session_takeover');
  });

  it('updates the heartbeat, the user agent and the client details', async () => {
    const { candidate } = readyTest();
    const { exam } = await startExam(candidate.invite_token);
    h.clock.advance(3 * MINUTE);
    const edge = `${TEST_CLIENT_INFO.userAgent} Edg/131.0.0.0`;
    const res = await client
      .start(candidate.invite_token, { userAgent: edge, screenWidth: 1366, screenHeight: 768 })
      .set('User-Agent', edge);
    expect(res.status).toBe(200);
    const row = attemptRow(h, exam.attemptId);
    expect(row.last_heartbeat_at).toBe(h.clock.now());
    expect(row.user_agent).toBe(edge);
    expect(JSON.parse(row.client_info!)).toMatchObject({
      userAgent: edge,
      screenWidth: 1366,
      screenHeight: 768,
    });
    // What does not change on a resume.
    expect(row.started_at).toBe(exam.startedAt);
    expect(row.deadline_at).toBe(exam.deadlineAt);
  });

  it('records ip_changed when the attempt is resumed from another address', async () => {
    const { candidate } = readyTest();
    const { exam } = await startExam(candidate.invite_token);
    h.clock.advance(MINUTE);
    const res = await examClient(h, OTHER_IP).start(candidate.invite_token);
    expect(res.status).toBe(200);
    const changed = eventRows(h, exam.attemptId).filter((e) => e.type === 'ip_changed');
    expect(changed).toHaveLength(1);
    expect(JSON.parse(changed[0]!.meta!)).toEqual({ from: HOME_IP, to: OTHER_IP });
    expect(attemptRow(h, exam.attemptId).ip).toBe(OTHER_IP);
  });

  it('still works when the test has been closed or its window has ended', async () => {
    const { test, candidate } = readyTest({ endsAt: h.clock.now() + MINUTE });
    await startExam(candidate.invite_token);
    h.clock.advance(2 * MINUTE);
    expect((await client.start(candidate.invite_token)).status).toBe(200);
    h.ctx.db.prepare("UPDATE tests SET status = 'closed' WHERE id = ?").run(test.id);
    expect((await client.start(candidate.invite_token)).status).toBe(200);
  });

  it('answers 409 invalid_attempt_state once the attempt is submitted, whatever the device says', async () => {
    const { candidate } = readyTest();
    const { attemptToken, exam } = await startExam(candidate.invite_token);
    await client.submit(attemptToken);
    const before = eventTypes(h, exam.attemptId);

    for (const info of [{}, { userAgent: MOBILE_UA }]) {
      const res = await client.start(candidate.invite_token, info);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('invalid_attempt_state');
    }
    // The submitted attempt keeps its token and gains no session events.
    expect(attemptRow(h, exam.attemptId).token_hash).toBe(sha256(attemptToken));
    expect(eventTypes(h, exam.attemptId)).toEqual(before);
  });

  it('finalises an overdue attempt instead of resuming it, and the finalisation is kept', async () => {
    const { candidate } = readyTest({ durationMinutes: 30 });
    const { exam } = await startExam(candidate.invite_token);
    h.clock.set(exam.deadlineAt + EXAM.submitGraceMs + 1);

    const res = await client.start(candidate.invite_token);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('invalid_attempt_state');
    expect(attemptRow(h, exam.attemptId)).toMatchObject({
      status: 'submitted',
      submit_reason: 'time_expired',
      submitted_at: exam.deadlineAt,
    });
  });

  it('can still be resumed inside the grace period', async () => {
    const { candidate } = readyTest({ durationMinutes: 30 });
    const { exam } = await startExam(candidate.invite_token);
    h.clock.set(exam.deadlineAt + EXAM.submitGraceMs);
    const res = await client.start(candidate.invite_token);
    expect(res.status).toBe(200);
    expect(res.body.exam.remainingMs).toBe(0);
  });
});

describe('question and option order', () => {
  const optionTexts = ['A', 'B', 'C', 'D', 'E', 'F'];

  function seedMcq(testId: number, section: string, label: string): McqQuestion {
    return seedQuestion(h.ctx, testId, {
      type: 'mcq',
      section,
      body: `Question ${label}`,
      marks: 1,
      options: optionTexts.map((text) => ({ text: `${label}-${text}` })),
      correctOptionIndexes: [0],
    }) as McqQuestion;
  }

  /** Three sections that are interleaved in the canonical order: A A B A B C A … */
  function sectionedTest(settings: { shuffleQuestions?: boolean; shuffleOptions?: boolean }) {
    const test = seedTest(h.ctx, { settings });
    const questions: McqQuestion[] = [];
    for (let i = 0; i < 8; i++) {
      questions.push(seedMcq(test.id, 'Section A', `a${i}`));
      if (i >= 1) questions.push(seedMcq(test.id, 'Section B', `b${i}`));
      if (i >= 2) questions.push(seedMcq(test.id, 'Section C', `c${i}`));
    }
    return { test, questions };
  }

  const ids = (exam: ExamPayload) => exam.questions.map((q) => q.id);
  const optionIds = (exam: ExamPayload) =>
    Object.fromEntries(exam.questions.map((q) => [q.id, (q as ExamMcqQuestion).options.map((o) => o.id)]));

  it('keeps the canonical order of questions and options when shuffling is off', async () => {
    const { test, questions } = sectionedTest({});
    const candidate = seedCandidate(h.ctx, test.id);
    const { exam } = await startExam(candidate.invite_token);
    expect(ids(exam)).toEqual(questions.map((q) => q.id));
    expect(optionIds(exam)).toEqual(
      Object.fromEntries(questions.map((q) => [q.id, q.config.options.map((o) => o.id)])),
    );
  });

  it('shuffles questions inside their section and keeps the sections in order of first appearance', async () => {
    const { test, questions } = sectionedTest({ shuffleQuestions: true });
    const candidate = seedCandidate(h.ctx, test.id);
    const { exam } = await startExam(candidate.invite_token);

    // Every question exactly once.
    expect([...ids(exam)].sort((a, b) => a - b)).toEqual(questions.map((q) => q.id).sort((a, b) => a - b));
    // The sections come as three unbroken blocks, in the order A, B, C.
    const sections = exam.questions.map((q) => q.section);
    expect(sections).toEqual([
      ...Array<string>(8).fill('Section A'),
      ...Array<string>(7).fill('Section B'),
      ...Array<string>(6).fill('Section C'),
    ]);
    // Inside a section the order is no longer the canonical one (8! orders: equal by chance never happens).
    const canonicalA = questions.filter((q) => q.section === 'Section A').map((q) => q.id);
    expect(ids(exam).slice(0, 8)).not.toEqual(canonicalA);
    // Option order is a separate setting.
    expect(optionIds(exam)).toEqual(
      Object.fromEntries(questions.map((q) => [q.id, q.config.options.map((o) => o.id)])),
    );
  });

  it('treats a test without sections as one group', async () => {
    const test = seedTest(h.ctx, { settings: { shuffleQuestions: true } });
    const questions = Array.from({ length: 12 }, (_, i) => seedMcq(test.id, '', `q${i}`));
    const candidate = seedCandidate(h.ctx, test.id);
    const { exam } = await startExam(candidate.invite_token);
    expect([...ids(exam)].sort((a, b) => a - b)).toEqual(questions.map((q) => q.id));
    expect(ids(exam)).not.toEqual(questions.map((q) => q.id));
  });

  it('shuffles the options of each MCQ without losing or repeating one', async () => {
    const { test, questions } = sectionedTest({ shuffleOptions: true });
    const candidate = seedCandidate(h.ctx, test.id);
    const { exam } = await startExam(candidate.invite_token);

    expect(ids(exam)).toEqual(questions.map((q) => q.id));
    const shown = optionIds(exam);
    let moved = 0;
    for (const question of questions) {
      const canonical = question.config.options.map((o) => o.id);
      expect([...shown[question.id]!].sort()).toEqual([...canonical].sort());
      if (shown[question.id]!.join() !== canonical.join()) moved += 1;
    }
    // 21 questions with 6 options each: some keep their order by chance, never all of them.
    expect(moved).toBeGreaterThan(questions.length / 2);
    // The text travels with its id.
    const first = exam.questions[0] as ExamMcqQuestion;
    const stored = new Map(questions[0]!.config.options.map((o) => [o.id, o.text]));
    for (const option of first.options) expect(option.text).toBe(stored.get(option.id));
  });

  it('fixes the order at the start: resume and reload show the same order', async () => {
    const { test } = sectionedTest({ shuffleQuestions: true, shuffleOptions: true });
    const candidate = seedCandidate(h.ctx, test.id);
    const first = await startExam(candidate.invite_token);

    const reloaded: ExamPayload = (await client.exam(first.attemptToken)).body.exam;
    expect(ids(reloaded)).toEqual(ids(first.exam));
    expect(optionIds(reloaded)).toEqual(optionIds(first.exam));

    h.clock.advance(MINUTE);
    const resumed: StartResponse = (await client.start(candidate.invite_token)).body;
    expect(ids(resumed.exam)).toEqual(ids(first.exam));
    expect(optionIds(resumed.exam)).toEqual(optionIds(first.exam));
  });

  it('gives each candidate their own order', async () => {
    const { test } = sectionedTest({ shuffleQuestions: true });
    const one = await startExam(seedCandidate(h.ctx, test.id).invite_token);
    const two = await startExam(seedCandidate(h.ctx, test.id).invite_token);
    expect(ids(one.exam)).not.toEqual(ids(two.exam));
  });

  it('skips a stored question that no longer exists and appends one the stored order does not know', async () => {
    const test = seedTest(h.ctx);
    const [q1, q2, q3] = [
      seedMcq(test.id, '', 'one'),
      seedMcq(test.id, '', 'two'),
      seedMcq(test.id, '', 'three'),
    ];
    const candidate = seedCandidate(h.ctx, test.id);
    const { attempt, token } = seedAttempt(h.ctx, candidate);
    h.ctx.db
      .prepare('UPDATE attempts SET question_order = ? WHERE id = ?')
      .run(JSON.stringify([q3.id, 999_999, q1.id]), attempt.id);

    const exam: ExamPayload = (await client.exam(token)).body.exam;
    expect(ids(exam)).toEqual([q3.id, q1.id, q2.id]);
    expect(
      Object.keys(exam.answers)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual([q1.id, q2.id, q3.id]);
  });

  it('repairs a stored option order the same way', async () => {
    const test = seedTest(h.ctx);
    const question = seedMcq(test.id, '', 'one');
    const [a, b, c, d, e, f] = question.config.options.map((o) => o.id) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const candidate = seedCandidate(h.ctx, test.id);
    const { attempt, token } = seedAttempt(h.ctx, candidate);
    h.ctx.db
      .prepare('UPDATE attempts SET option_order = ? WHERE id = ?')
      .run(JSON.stringify({ [question.id]: [d, 'gone', b, d] }), attempt.id);

    const exam: ExamPayload = (await client.exam(token)).body.exam;
    expect((exam.questions[0] as ExamMcqQuestion).options.map((o) => o.id)).toEqual([d, b, a, c, e, f]);
  });

  it('survives an unreadable stored order by falling back to the canonical one', async () => {
    const test = seedTest(h.ctx);
    const questions = [seedMcq(test.id, '', 'one'), seedMcq(test.id, '', 'two')];
    const candidate = seedCandidate(h.ctx, test.id);
    const { attempt, token } = seedAttempt(h.ctx, candidate);
    h.ctx.db
      .prepare("UPDATE attempts SET question_order = 'not json', option_order = '[1, 2]' WHERE id = ?")
      .run(attempt.id);
    const res = await client.exam(token);
    expect(res.status).toBe(200);
    expect(ids(res.body.exam)).toEqual(questions.map((q) => q.id));
  });
});
