import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakePython, seedCandidate, seedSampleQuestions, seedTest, type Harness } from '../../testing';
import type {
  CandidateHome,
  CodingQuestion,
  ExamPayload,
  McqQuestion,
  StartResponse,
  SubjectiveQuestion,
  SubmitResponse,
  SyncResponse,
} from '../../../shared/types';
import { attemptRow, createExamHarness, eventTypes, examClient } from './fixtures';

let h: Harness;
let client: ReturnType<typeof examClient>;

beforeEach(async () => {
  // Stands in for the candidate's program: prints the sum of the two numbers on stdin.
  const python = new FakePython((run) => {
    const [a, b] = (run.stdin ?? '').trim().split(/\s+/).map(Number);
    return { stdout: `${(a ?? 0) + (b ?? 0)}\n` };
  });
  h = await createExamHarness({ python });
  client = examClient(h);
});

afterEach(async () => {
  await h.close();
});

function sampleTest() {
  const test = seedTest(h.ctx, { title: 'Campus drive', instructions: 'Answer every question.' });
  const [single, multi, written, coding] = seedSampleQuestions(h.ctx, test.id) as [
    McqQuestion,
    McqQuestion,
    SubjectiveQuestion,
    CodingQuestion,
  ];
  return { test, single, multi, written, coding };
}

describe('a candidate takes a test from the share link to the confirmation', () => {
  it('registers, starts, saves answers of all three types, submits and sees the confirmation', async () => {
    const { test, single, multi, written, coding } = sampleTest();

    const registered = await client.register(test.share_token, {
      name: ' Asha Rao ',
      email: 'Asha@Example.com',
    });
    expect(registered.status).toBe(201);
    const inviteToken: string = registered.body.inviteToken;
    expect(inviteToken).toMatch(/^[\w-]{20,}$/);

    const before = await client.home(inviteToken);
    expect(before.status).toBe(200);
    const homeBefore: CandidateHome = before.body;
    expect(homeBefore.candidate).toEqual({ name: 'Asha Rao', email: 'asha@example.com' });
    expect(homeBefore.attemptState).toBe('not_started');
    expect(homeBefore.remainingMs).toBeNull();
    expect(homeBefore.submittedAt).toBeNull();
    expect(homeBefore.test.title).toBe('Campus drive');
    expect(homeBefore.test.instructions).toBe('Answer every question.');
    expect(homeBefore.test.availability).toEqual({ open: true });

    const startedAt = h.clock.now();
    const started = await client.start(inviteToken);
    expect(started.status).toBe(201);
    const { attemptToken, exam }: StartResponse = started.body;
    expect(exam.status).toBe('in_progress');
    expect(exam.startedAt).toBe(startedAt);
    expect(exam.deadlineAt).toBe(startedAt + 60 * 60_000);
    expect(exam.remainingMs).toBe(60 * 60_000);
    expect(exam.questions.map((q) => q.id)).toEqual([single.id, multi.id, written.id, coding.id]);
    for (const question of exam.questions) {
      expect(exam.answers[question.id]).toEqual({
        response: null,
        flagged: false,
        visited: false,
        seq: 0,
        timeSpentMs: 0,
      });
    }
    expect(eventTypes(h, exam.attemptId)).toEqual(['started']);

    h.clock.advance(10 * 60_000);
    const code = 'a, b = map(int, input().split())\nprint(a + b)\n';
    const synced = await client.sync(attemptToken, {
      currentQuestionId: coding.id,
      answers: [
        {
          questionId: single.id,
          response: { type: 'mcq', selectedOptionIds: single.config.correctOptionIds },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: multi.id,
          response: { type: 'mcq', selectedOptionIds: multi.config.correctOptionIds },
          flagged: true,
          visited: true,
          seq: 1,
        },
        {
          questionId: written.id,
          response: { type: 'subjective', text: 'Threads share memory.' },
          flagged: false,
          visited: true,
          seq: 3,
        },
        { questionId: coding.id, response: { type: 'coding', code }, flagged: false, visited: true, seq: 7 },
      ],
      timeSpentMs: { [single.id]: 60_000, [coding.id]: 300_000 },
    });
    expect(synced.status).toBe(200);
    const sync: SyncResponse = synced.body;
    expect(sync.status).toBe('in_progress');
    expect(sync.remainingMs).toBe(50 * 60_000);
    expect(sync.ackedSeqs).toEqual({ [single.id]: 1, [multi.id]: 1, [written.id]: 3, [coding.id]: 7 });
    expect(attemptRow(h, exam.attemptId).current_question_id).toBe(coding.id);

    // A reload of the exam page gets everything back exactly as saved.
    const reloaded = await client.exam(attemptToken);
    expect(reloaded.status).toBe(200);
    const saved: ExamPayload = reloaded.body.exam;
    expect(saved.remainingMs).toBe(50 * 60_000);
    expect(saved.answers[multi.id]).toEqual({
      response: { type: 'mcq', selectedOptionIds: multi.config.correctOptionIds },
      flagged: true,
      visited: true,
      seq: 1,
      timeSpentMs: 0,
    });
    expect(saved.answers[written.id]?.response).toEqual({
      type: 'subjective',
      text: 'Threads share memory.',
    });
    expect(saved.answers[coding.id]).toEqual({
      response: { type: 'coding', code },
      flagged: false,
      visited: true,
      seq: 7,
      timeSpentMs: 300_000,
    });

    h.clock.advance(5 * 60_000);
    const submitted = await client.submit(attemptToken);
    expect(submitted.status).toBe(200);
    const result: SubmitResponse = submitted.body;
    expect(result.status).toBe('submitted');
    expect(result.submitReason).toBe('candidate');
    expect(result.submittedAt).toBe(startedAt + 15 * 60_000);
    expect(result.remainingMs).toBe(0);
    expect(result.answeredCount).toBe(4);
    expect(result.questionCount).toBe(4);

    const after = await client.home(inviteToken);
    const homeAfter: CandidateHome = after.body;
    expect(homeAfter.attemptState).toBe('submitted');
    expect(homeAfter.submittedAt).toBe(startedAt + 15 * 60_000);
    expect(homeAfter.submitReason).toBe('candidate');
    expect(homeAfter.remainingMs).toBeNull();

    // The exam page of a finished attempt has nothing left to show.
    const finished = await client.exam(attemptToken);
    expect(finished.status).toBe(200);
    expect(finished.body.exam.status).toBe('submitted');
    expect(finished.body.exam.submitReason).toBe('candidate');
    expect(finished.body.exam.questions).toEqual([]);
    expect(finished.body.exam.answers).toEqual({});
    expect(finished.body.exam.remainingMs).toBe(0);
  });

  it('scores the attempt when it is submitted', async () => {
    const { test, single, multi, written, coding } = sampleTest();
    const candidate = seedCandidate(h.ctx, test.id);
    const { attemptToken, exam }: StartResponse = (await client.start(candidate.invite_token)).body;

    const wrongOption = single.config.options.find((o) => !single.config.correctOptionIds.includes(o.id))!;
    const submitted = await client.submit(attemptToken, {
      answers: [
        {
          questionId: single.id,
          response: { type: 'mcq', selectedOptionIds: [wrongOption.id] },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: multi.id,
          response: { type: 'mcq', selectedOptionIds: multi.config.correctOptionIds },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: coding.id,
          response: { type: 'coding', code: 'print(sum(map(int, input().split())))\n' },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
    });
    expect(submitted.status).toBe(200);
    expect(submitted.body.ackedSeqs).toEqual({ [single.id]: 1, [multi.id]: 1, [coding.id]: 1 });
    expect(submitted.body.answeredCount).toBe(3);

    // MCQ marks are on the attempt as soon as the submit request returns: −0.5 for the wrong single-select
    // answer, +3 for the exact multi-select answer. The code waits for the grader (not running yet).
    const atSubmit = attemptRow(h, exam.attemptId);
    expect(atSubmit.status).toBe('submitted');
    expect(atSubmit.score_mcq).toBe(2.5);
    expect(atSubmit.score).toBe(2.5);
    expect(atSubmit.max_score).toBe(20);
    expect(atSubmit.grading_status).toBe('pending');

    await h.startGrader().whenIdle();
    const graded = attemptRow(h, exam.attemptId);
    expect(graded.score_coding).toBe(10);
    expect(graded.score).toBe(12.5);
    // The written answer was left blank, so nothing waits for manual marks.
    expect(graded.grading_status).toBe('complete');
    expect(written.marks).toBe(5);
  });

  it('never tells the candidate a score', async () => {
    const { test, single } = sampleTest();
    const candidate = seedCandidate(h.ctx, test.id);
    const { attemptToken }: StartResponse = (await client.start(candidate.invite_token)).body;
    const submitted = await client.submit(attemptToken, {
      answers: [
        {
          questionId: single.id,
          response: { type: 'mcq', selectedOptionIds: single.config.correctOptionIds },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
    });
    const home = await client.home(candidate.invite_token);
    const exam = await client.exam(attemptToken);
    for (const body of [submitted.body, home.body, exam.body]) {
      const keys = JSON.stringify(body).toLowerCase();
      expect(keys).not.toContain('score');
      expect(keys).not.toContain('percent');
      expect(keys).not.toContain('grading');
    }
  });
});

describe('attempt routes need the attempt token', () => {
  it('answers 401 unauthenticated without an Authorization header', async () => {
    for (const res of [
      await h.anon.get('/api/attempt'),
      await h.anon.post('/api/attempt/sync').send({ clientNow: h.clock.now() }),
      await h.anon.post('/api/attempt/submit').send({ clientNow: h.clock.now() }),
    ]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('unauthenticated');
    }
  });

  it('answers 401 unauthenticated when the header is not a Bearer token', async () => {
    const res = await h.anon.get('/api/attempt').set('Authorization', 'Basic YWRtaW46YWRtaW4=');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it('answers 401 session_superseded for a token that belongs to no attempt', async () => {
    for (const res of [
      await client.exam('not-a-real-token'),
      await client.sync('not-a-real-token'),
      await client.submit('not-a-real-token'),
    ]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('session_superseded');
    }
  });

  it('does not accept the admin session in place of an attempt token', async () => {
    const res = await h.agent.get('/api/attempt');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });
});
