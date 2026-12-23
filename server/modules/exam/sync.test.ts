import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnswerRow } from '../../db/rows';
import {
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  type Harness,
  type SeedTestOptions,
} from '../../testing';
import { EXAM, LIMITS } from '../../../shared/constants';
import type {
  AnswerResponse,
  CodingQuestion,
  McqQuestion,
  SubjectiveQuestion,
  SyncAnswer,
  SyncResponse,
} from '../../../shared/types';
import { finalizeAttempt } from '../lifecycle';
import {
  attemptRow,
  clientEvent,
  createExamHarness,
  eventRows,
  eventTypes,
  examClient,
  HOME_IP,
  OTHER_IP,
} from './fixtures';
import { eventDuration, eventMetaJson, eventServerTime } from './sync';

let h: Harness;
let client: ReturnType<typeof examClient>;

beforeEach(async () => {
  h = await createExamHarness();
  client = examClient(h);
});

afterEach(async () => {
  await h.close();
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** A 60-minute test with the sample questions and one attempt that has just started from HOME_IP. */
function running(options: SeedTestOptions = {}) {
  const test = seedTest(h.ctx, options);
  const [single, multi, written, coding] = seedSampleQuestions(h.ctx, test.id) as [
    McqQuestion,
    McqQuestion,
    SubjectiveQuestion,
    CodingQuestion,
  ];
  const candidate = seedCandidate(h.ctx, test.id);
  const { attempt, token } = seedAttempt(h.ctx, candidate);
  return { test, single, multi, written, coding, candidate, attempt, token };
}

function answer(
  questionId: number,
  response: AnswerResponse | null,
  seq: number,
  extra: Partial<Pick<SyncAnswer, 'flagged' | 'visited'>> = {},
): SyncAnswer {
  return { questionId, response, seq, flagged: false, visited: true, ...extra };
}

const text = (value: string): AnswerResponse => ({ type: 'subjective', text: value });
const pick = (...selectedOptionIds: string[]): AnswerResponse => ({ type: 'mcq', selectedOptionIds });

function answerRow(attemptId: number, questionId: number): AnswerRow | undefined {
  return h.ctx.db
    .prepare('SELECT * FROM answers WHERE attempt_id = ? AND question_id = ?')
    .get(attemptId, questionId) as AnswerRow | undefined;
}

function answerCount(attemptId: number): number {
  return (
    h.ctx.db.prepare('SELECT COUNT(*) AS n FROM answers WHERE attempt_id = ?').get(attemptId) as { n: number }
  ).n;
}

/** Client events only (the server's own markers such as `started` and `submitted` are left out). */
function clientEventRows(attemptId: number) {
  return eventRows(h, attemptId).filter((event) => event.client_event_id !== null);
}

describe('POST /api/attempt/sync — answers', () => {
  it('stores a write with a higher sequence number than the stored one', async () => {
    const { attempt, token, written } = running();
    await client.sync(token, { answers: [answer(written.id, text('first draft'), 1)] });
    h.clock.advance(2 * SECOND);
    const res = await client.sync(token, {
      answers: [answer(written.id, text('second draft'), 2, { flagged: true })],
    });

    expect(res.status).toBe(200);
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 2 });
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('second draft')),
      flagged: 1,
      visited: 1,
      client_seq: 2,
      updated_at: h.clock.now(),
    });
  });

  it('ignores a stale write and reports the sequence number it has', async () => {
    const { attempt, token, written } = running();
    await client.sync(token, { answers: [answer(written.id, text('newest'), 5, { flagged: true })] });
    const storedAt = h.clock.now();
    h.clock.advance(2 * SECOND);
    const res = await client.sync(token, { answers: [answer(written.id, text('older, arrived late'), 3)] });

    expect(res.status).toBe(200);
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 5 });
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('newest')),
      flagged: 1,
      client_seq: 5,
      updated_at: storedAt,
    });
  });

  it('ignores a duplicate of the stored sequence number, whatever it carries', async () => {
    const { attempt, token, written } = running();
    await client.sync(token, { answers: [answer(written.id, text('original'), 4)] });
    const res = await client.sync(token, {
      answers: [answer(written.id, text('same seq, different text'), 4, { flagged: true, visited: false })],
    });
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 4 });
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('original')),
      flagged: 0,
      visited: 1,
      client_seq: 4,
    });
  });

  it('clears the response when a newer write carries null', async () => {
    const { attempt, token, single } = running();
    await client.sync(token, {
      answers: [answer(single.id, pick(single.config.options[0]!.id), 1, { flagged: true })],
    });
    const res = await client.sync(token, { answers: [answer(single.id, null, 2, { flagged: true })] });
    expect(res.body.ackedSeqs).toEqual({ [single.id]: 2 });
    expect(answerRow(attempt.id, single.id)).toMatchObject({
      response: null,
      flagged: 1,
      visited: 1,
      client_seq: 2,
    });
    const exam = await client.exam(token);
    expect(exam.body.exam.answers[single.id]).toMatchObject({ response: null, flagged: true, seq: 2 });
  });

  it('lets the highest sequence number win inside one request, whatever the order', async () => {
    const { attempt, token, written } = running();
    const res = await client.sync(token, {
      answers: [answer(written.id, text('seq 9'), 9), answer(written.id, text('seq 7'), 7)],
    });
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 9 });
    expect(answerRow(attempt.id, written.id)?.response).toBe(JSON.stringify(text('seq 9')));
  });

  it('stores all three kinds of response as sent', async () => {
    const { attempt, token, multi, written, coding } = running();
    const [first, , third] = multi.config.options;
    const code = 'print("hi")\r\nprint("there")\r\n';
    const res = await client.sync(token, {
      answers: [
        answer(multi.id, pick(third!.id, first!.id), 1),
        answer(written.id, text('  spaces are kept  '), 1),
        answer(coding.id, { type: 'coding', code }, 1),
      ],
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(answerRow(attempt.id, multi.id)!.response!)).toEqual(pick(third!.id, first!.id));
    expect(JSON.parse(answerRow(attempt.id, written.id)!.response!)).toEqual(text('  spaces are kept  '));
    // Code is stored with Unix line endings (the schema normalises them).
    expect(JSON.parse(answerRow(attempt.id, coding.id)!.response!)).toEqual({
      type: 'coding',
      code: 'print("hi")\nprint("there")\n',
    });
  });

  it('ignores an answer to a question that is not part of this test, without acknowledging it', async () => {
    const { attempt, token, written } = running();
    const otherTest = seedTest(h.ctx);
    const foreign = seedSampleQuestions(h.ctx, otherTest.id)[2]!;
    const res = await client.sync(token, {
      answers: [
        answer(foreign.id, text('for another test'), 1),
        // Not even validated: a response of the wrong kind for a question we do not have is just dropped.
        answer(987_654, pick('x', 'y'), 1),
        answer(written.id, text('mine'), 1),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 1 });
    expect(answerCount(attempt.id)).toBe(1);
    expect(answerRow(attempt.id, foreign.id)).toBeUndefined();
  });

  it('keeps the sequence numbers of two attempts apart', async () => {
    const { test, attempt, token, written } = running();
    const other = seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
    await client.sync(token, { answers: [answer(written.id, text('mine'), 50)] });
    const res = await client.sync(other.token, { answers: [answer(written.id, text('theirs'), 1)] });
    expect(res.body.ackedSeqs).toEqual({ [written.id]: 1 });
    expect(answerRow(other.attempt.id, written.id)?.response).toBe(JSON.stringify(text('theirs')));
    expect(answerRow(attempt.id, written.id)?.response).toBe(JSON.stringify(text('mine')));
  });

  it('remembers the question on screen when it belongs to this test', async () => {
    const { attempt, token, coding } = running();
    await client.sync(token, { currentQuestionId: coding.id });
    expect(attemptRow(h, attempt.id).current_question_id).toBe(coding.id);
    // An id from elsewhere, or none, leaves the stored question alone.
    await client.sync(token, { currentQuestionId: 987_654 });
    await client.sync(token, { currentQuestionId: null });
    await client.sync(token);
    expect(attemptRow(h, attempt.id).current_question_id).toBe(coding.id);
  });
});

describe('POST /api/attempt/sync — responses must fit their question', () => {
  const issuePaths = (body: { error: { details: { issues: { path: string }[] } } }) =>
    body.error.details.issues.map((issue) => issue.path);

  it('rejects a response of the wrong type and stores nothing of the request', async () => {
    const { attempt, token, single, written } = running();
    h.clock.advance(10 * SECOND);
    const res = await client.sync(token, {
      currentQuestionId: written.id,
      answers: [answer(written.id, text('a valid answer'), 1), answer(single.id, text('not an option'), 1)],
      timeSpentMs: { [written.id]: 5000 },
      events: [clientEvent(h, 'tab_switch')],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(issuePaths(res.body)).toEqual(['answers.1.response.type']);

    expect(answerCount(attempt.id)).toBe(0);
    expect(clientEventRows(attempt.id)).toEqual([]);
    expect(attemptRow(h, attempt.id)).toMatchObject({
      current_question_id: null,
      violation_count: 0,
      last_heartbeat_at: attempt.started_at,
    });
  });

  it.each<[string, 'written' | 'coding' | 'multi', AnswerResponse]>([
    ['a coding response to a written question', 'written', { type: 'coding', code: 'print(1)' }],
    ['an MCQ response to a coding question', 'coding', { type: 'mcq', selectedOptionIds: [] }],
    ['a written response to an MCQ question', 'multi', { type: 'subjective', text: 'x' }],
  ])('rejects %s', async (_name, target, response) => {
    const setup = running();
    const res = await client.sync(setup.token, { answers: [answer(setup[target].id, response, 1)] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(answerCount(setup.attempt.id)).toBe(0);
  });

  it('rejects an option id that belongs to another question', async () => {
    const { attempt, token, single, multi } = running();
    const res = await client.sync(token, {
      answers: [answer(single.id, pick(multi.config.options[0]!.id), 1)],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(issuePaths(res.body)).toEqual(['answers.0.response.selectedOptionIds']);
    expect(answerCount(attempt.id)).toBe(0);
  });

  it('rejects two options on a single-select question', async () => {
    const { attempt, token, single } = running();
    const [a, b] = single.config.options;
    const res = await client.sync(token, { answers: [answer(single.id, pick(a!.id, b!.id), 1)] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(issuePaths(res.body)).toEqual(['answers.0.response.selectedOptionIds']);
    expect(answerCount(attempt.id)).toBe(0);
  });

  it('accepts several options on a multi-select question and one or none on a single-select one', async () => {
    const { attempt, token, single, multi } = running();
    const res = await client.sync(token, {
      answers: [
        answer(multi.id, pick(...multi.config.options.map((o) => o.id)), 1),
        answer(single.id, pick(single.config.options[3]!.id), 1),
      ],
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(answerRow(attempt.id, multi.id)!.response!).selectedOptionIds).toHaveLength(4);

    const none = await client.sync(token, { answers: [answer(single.id, pick(), 2)] });
    expect(none.status).toBe(200);
    expect(JSON.parse(answerRow(attempt.id, single.id)!.response!)).toEqual(pick());
  });

  it('stores an option once when the request repeats it', async () => {
    const { attempt, token, single } = running();
    const id = single.config.options[1]!.id;
    const res = await client.sync(token, { answers: [answer(single.id, pick(id, id), 1)] });
    expect(res.status).toBe(200);
    expect(JSON.parse(answerRow(attempt.id, single.id)!.response!)).toEqual(pick(id));
  });

  it('reports every bad answer of the request', async () => {
    const { token, single, coding } = running();
    const res = await client.sync(token, {
      answers: [answer(single.id, pick('nope'), 1), answer(coding.id, text('prose'), 1)],
    });
    expect(issuePaths(res.body)).toEqual(['answers.0.response.selectedOptionIds', 'answers.1.response.type']);
  });

  it.each([
    ['a body without clientNow', { answers: [] }],
    [
      'a sequence number of 0',
      { clientNow: 1, answers: [{ questionId: 1, response: null, flagged: false, visited: true, seq: 0 }] },
    ],
    [
      'an event of a server-only type',
      { clientNow: 1, events: [{ id: 'event-server-type', type: 'session_takeover', clientTime: 1 }] },
    ],
    [
      'an event type that does not exist',
      { clientNow: 1, events: [{ id: 'event-unknown-type', type: 'alt_tab', clientTime: 1 }] },
    ],
    [
      'more events than one request may carry',
      {
        clientNow: 1,
        events: Array.from({ length: LIMITS.maxEventsPerSync + 1 }, (_, i) => ({
          id: `event-bulk-${String(i).padStart(4, '0')}`,
          type: 'shortcut_blocked',
          clientTime: 1,
        })),
      },
    ],
    [
      'event details larger than the limit',
      {
        clientNow: 1,
        events: [
          {
            id: 'event-big-meta',
            type: 'shortcut_blocked',
            clientTime: 1,
            meta: { keys: 'k'.repeat(LIMITS.eventMetaMaxBytes) },
          },
        ],
      },
    ],
  ])('rejects %s with a validation error and stores nothing', async (_name, body) => {
    const { attempt, token } = running();
    const res = await h.anon.post('/api/attempt/sync').set('Authorization', `Bearer ${token}`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(clientEventRows(attempt.id)).toEqual([]);
    expect(answerCount(attempt.id)).toBe(0);
  });
});

describe('POST /api/attempt/sync — time per question', () => {
  it('only ever moves a total forward', async () => {
    const { attempt, token, written } = running();
    h.clock.advance(10 * MINUTE);
    await client.sync(token, { timeSpentMs: { [written.id]: 5000 } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(5000);
    await client.sync(token, { timeSpentMs: { [written.id]: 3000 } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(5000);
    await client.sync(token, { timeSpentMs: { [written.id]: 5000 } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(5000);
    await client.sync(token, { timeSpentMs: { [written.id]: 8000 } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(8000);
  });

  it('caps a total at the time the attempt has been running', async () => {
    const { attempt, token, written, coding } = running();
    h.clock.advance(MINUTE);
    await client.sync(token, { timeSpentMs: { [written.id]: 10 * MINUTE, [coding.id]: 59 * SECOND } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(MINUTE);
    expect(answerRow(attempt.id, coding.id)?.time_spent_ms).toBe(59 * SECOND);
    // Later, the larger total becomes believable up to the new elapsed time.
    h.clock.advance(2 * MINUTE);
    await client.sync(token, { timeSpentMs: { [written.id]: 10 * MINUTE } });
    expect(answerRow(attempt.id, written.id)?.time_spent_ms).toBe(3 * MINUTE);
  });

  it('creates the answer row when the question has none, and leaves a stored answer alone', async () => {
    const { attempt, token, written, coding } = running();
    h.clock.advance(MINUTE);
    await client.sync(token, { answers: [answer(written.id, text('kept'), 3, { flagged: true })] });
    await client.sync(token, { timeSpentMs: { [written.id]: 20_000, [coding.id]: 15_000 } });

    expect(answerRow(attempt.id, coding.id)).toMatchObject({
      response: null,
      client_seq: 0,
      visited: 0,
      flagged: 0,
      time_spent_ms: 15_000,
    });
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('kept')),
      client_seq: 3,
      flagged: 1,
      time_spent_ms: 20_000,
    });
    const exam = await client.exam(token);
    expect(exam.body.exam.answers[coding.id]).toEqual({
      response: null,
      flagged: false,
      visited: false,
      seq: 0,
      timeSpentMs: 15_000,
    });
  });

  it('ignores totals for questions that are not part of this test', async () => {
    const { attempt, token } = running();
    const foreign = seedSampleQuestions(h.ctx, seedTest(h.ctx).id)[0]!;
    h.clock.advance(MINUTE);
    const res = await client.sync(token, { timeSpentMs: { [foreign.id]: 5000, 987_654: 5000 } });
    expect(res.status).toBe(200);
    expect(answerCount(attempt.id)).toBe(0);
  });

  it('keeps the time when a later write clears or replaces the answer', async () => {
    const { attempt, token, written } = running();
    h.clock.advance(MINUTE);
    await client.sync(token, {
      timeSpentMs: { [written.id]: 30_000 },
      answers: [answer(written.id, text('x'), 1)],
    });
    await client.sync(token, { answers: [answer(written.id, null, 2)] });
    expect(answerRow(attempt.id, written.id)).toMatchObject({ response: null, time_spent_ms: 30_000 });
  });
});

describe('POST /api/attempt/sync — proctoring events', () => {
  it("translates the browser's event time to the server clock", async () => {
    const { attempt, token, coding } = running();
    h.clock.advance(5 * MINUTE);
    // This browser's clock runs an hour fast; the event happened 20 s before the request was sent.
    const clientNow = h.clock.now() + 60 * MINUTE;
    const event = clientEvent(h, 'paste_blocked', {
      clientTime: clientNow - 20 * SECOND,
      questionId: coding.id,
      meta: { length: 512 },
    });
    const res = await client.sync(token, { clientNow, events: [event] });
    expect(res.status).toBe(200);
    expect(res.body.ackedEventIds).toEqual([event.id]);

    const [stored, ...rest] = clientEventRows(attempt.id);
    expect(rest).toEqual([]);
    expect(stored).toMatchObject({
      type: 'paste_blocked',
      severity: 'warning',
      occurred_at: h.clock.now() - 20 * SECOND,
      duration_ms: null,
      question_id: coding.id,
      meta: JSON.stringify({ length: 512 }),
      client_event_id: event.id,
      created_at: h.clock.now(),
    });
  });

  it('clamps an event time to the span of the attempt so far', async () => {
    const { attempt, token } = running();
    h.clock.advance(5 * MINUTE);
    const now = h.clock.now();
    const beforeStart = clientEvent(h, 'copy_blocked', { clientTime: now - 10 * MINUTE });
    const inTheFuture = clientEvent(h, 'cut_blocked', { clientTime: now + 10 * MINUTE });
    const fractional = clientEvent(h, 'drop_blocked', { clientTime: now - 1500.4 });
    await client.sync(token, { clientNow: now, events: [beforeStart, inTheFuture, fractional] });

    const at = new Map(
      clientEventRows(attempt.id).map((event) => [event.client_event_id, event.occurred_at]),
    );
    expect(at.get(beforeStart.id)).toBe(attempt.started_at);
    expect(at.get(inTheFuture.id)).toBe(now);
    expect(at.get(fractional.id)).toBe(now - 1500);
  });

  it('clamps a duration to the time since the event began', async () => {
    const { attempt, token } = running();
    h.clock.advance(5 * MINUTE);
    const now = h.clock.now();
    const tooLong = clientEvent(h, 'tab_switch', { clientTime: now - 20 * SECOND, durationMs: 60 * SECOND });
    const fine = clientEvent(h, 'focus_lost', { clientTime: now - 20 * SECOND, durationMs: 7 * SECOND });
    await client.sync(token, { events: [tooLong, fine] });

    const durations = new Map(clientEventRows(attempt.id).map((e) => [e.client_event_id, e.duration_ms]));
    expect(durations.get(tooLong.id)).toBe(20 * SECOND);
    expect(durations.get(fine.id)).toBe(7 * SECOND);
  });

  it('updates a known event instead of storing or counting it again', async () => {
    const { attempt, token, written, coding } = running();
    h.clock.advance(MINUTE);
    const began = h.clock.now();
    const episode = clientEvent(h, 'tab_switch', { questionId: written.id, meta: { via: 'blur' } });
    const first = await client.sync(token, { events: [episode] });
    expect(first.body.violationCount).toBe(1);
    expect(clientEventRows(attempt.id)[0]).toMatchObject({ duration_ms: null, occurred_at: began });

    // The episode ends 12 s later; the browser re-sends the event under the same id with its duration.
    h.clock.advance(12 * SECOND);
    const second = await client.sync(token, {
      events: [
        {
          ...episode,
          // None of these may change the stored event.
          type: 'focus_lost',
          clientTime: h.clock.now(),
          questionId: coding.id,
          durationMs: 12 * SECOND,
          meta: { via: 'blur', endedBy: 'focus' },
        },
      ],
    });
    expect(second.status).toBe(200);
    expect(second.body.ackedEventIds).toEqual([episode.id]);
    expect(second.body.violationCount).toBe(1);

    const rows = clientEventRows(attempt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'tab_switch',
      severity: 'violation',
      occurred_at: began,
      question_id: written.id,
      duration_ms: 12 * SECOND,
      meta: JSON.stringify({ via: 'blur', endedBy: 'focus' }),
    });
    expect(attemptRow(h, attempt.id).violation_count).toBe(1);
  });

  it('keeps the stored duration and details when a re-sent event carries none', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'fullscreen_exit', { durationMs: 0, meta: { reason: 'escape' } });
    await client.sync(token, { events: [episode] });
    h.clock.advance(9 * SECOND);
    await client.sync(token, { events: [{ ...episode, durationMs: 9 * SECOND }] });
    await client.sync(token, {
      events: [{ id: episode.id, type: episode.type, clientTime: episode.clientTime, durationMs: null }],
    });

    const rows = clientEventRows(attempt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ duration_ms: 9 * SECOND, meta: JSON.stringify({ reason: 'escape' }) });
  });

  it('limits the duration of a re-sent event to the time since the stored start', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [episode] });
    h.clock.advance(5 * SECOND);
    await client.sync(token, { events: [{ ...episode, durationMs: 10 * MINUTE }] });
    expect(clientEventRows(attempt.id)[0]?.duration_ms).toBe(5 * SECOND);
  });

  it('stores the same id once when one request carries it twice', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'tab_switch', { clientTime: h.clock.now() - 10 * SECOND });
    const res = await client.sync(token, { events: [episode, { ...episode, durationMs: 4 * SECOND }] });
    expect(res.body.ackedEventIds).toEqual([episode.id]);
    expect(res.body.violationCount).toBe(1);
    expect(clientEventRows(attempt.id)).toHaveLength(1);
    expect(clientEventRows(attempt.id)[0]?.duration_ms).toBe(4 * SECOND);
  });

  it('takes the severity from the taxonomy, whatever the browser claims', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const events = [
      { ...clientEvent(h, 'tab_switch'), severity: 'info' },
      { ...clientEvent(h, 'paste_blocked'), severity: 'violation' },
      { ...clientEvent(h, 'shortcut_blocked'), severity: 'violation' },
      { ...clientEvent(h, 'second_tab'), severity: 'info' },
    ];
    const res = await client.sync(token, { events });
    expect(res.status).toBe(200);
    expect(clientEventRows(attempt.id).map((e) => [e.type, e.severity])).toEqual([
      ['tab_switch', 'violation'],
      ['paste_blocked', 'warning'],
      ['shortcut_blocked', 'info'],
      ['second_tab', 'warning'],
    ]);
    // Only the real violation counts toward the limit.
    expect(res.body.violationCount).toBe(1);
    expect(attemptRow(h, attempt.id).violation_count).toBe(1);
  });

  it('drops events of a rule that is switched off, but acknowledges them', async () => {
    const { attempt, token } = running({
      settings: { proctoring: { detectTabSwitch: false, blockCopyPaste: false, maxViolations: 1 } },
    });
    h.clock.advance(MINUTE);
    const off = [
      clientEvent(h, 'tab_switch', { durationMs: 1000 }),
      clientEvent(h, 'focus_lost'),
      clientEvent(h, 'paste_blocked'),
      clientEvent(h, 'context_menu_blocked'),
    ];
    // Rules that are still on, and a type that belongs to no rule.
    const on = [
      clientEvent(h, 'second_tab'),
      clientEvent(h, 'page_reload'),
      clientEvent(h, 'shortcut_blocked'),
    ];
    const res = await client.sync(token, { events: [...off, ...on] });

    expect(res.status).toBe(200);
    expect([...res.body.ackedEventIds].sort()).toEqual([...off, ...on].map((e) => e.id).sort());
    expect(clientEventRows(attempt.id).map((e) => e.type)).toEqual([
      'second_tab',
      'page_reload',
      'shortcut_blocked',
    ]);
    // The dropped violations did not count: with a limit of 1 the attempt would otherwise be over.
    expect(res.body.violationCount).toBe(0);
    expect(res.body.status).toBe('in_progress');
  });

  it('stores the events of the rules that are on while others are off', async () => {
    const { attempt, token } = running({ settings: { proctoring: { detectTabSwitch: false } } });
    h.clock.advance(MINUTE);
    const res = await client.sync(token, {
      events: [
        clientEvent(h, 'fullscreen_exit'),
        clientEvent(h, 'multiple_monitors'),
        clientEvent(h, 'tab_switch'),
      ],
    });
    expect(clientEventRows(attempt.id).map((e) => e.type)).toEqual(['fullscreen_exit', 'multiple_monitors']);
    expect(res.body.violationCount).toBe(2);
  });

  it('keeps the question of an event only when it is a question of this test', async () => {
    const { attempt, token, single } = running();
    const foreign = seedSampleQuestions(h.ctx, seedTest(h.ctx).id)[0]!;
    h.clock.advance(MINUTE);
    const mine = clientEvent(h, 'copy_blocked', { questionId: single.id });
    const theirs = clientEvent(h, 'copy_blocked', { questionId: foreign.id });
    const none = clientEvent(h, 'copy_blocked');
    await client.sync(token, { events: [mine, theirs, none] });
    const questionOf = new Map(clientEventRows(attempt.id).map((e) => [e.client_event_id, e.question_id]));
    expect(questionOf.get(mine.id)).toBe(single.id);
    expect(questionOf.get(theirs.id)).toBeNull();
    expect(questionOf.get(none.id)).toBeNull();
  });

  it('keeps the events of two attempts apart even when their ids collide', async () => {
    const { test, attempt, token } = running();
    const other = seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
    h.clock.advance(MINUTE);
    const event = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [event] });
    const res = await client.sync(other.token, { events: [event] });
    expect(res.body.violationCount).toBe(1);
    expect(clientEventRows(attempt.id)).toHaveLength(1);
    expect(clientEventRows(other.attempt.id)).toHaveLength(1);
  });

  describe('the per-attempt cap', () => {
    function fillEvents(attemptId: number, count: number): void {
      const insert = h.ctx.db.prepare(
        `INSERT INTO proctor_events (attempt_id, type, severity, occurred_at, client_event_id, created_at)
         VALUES (?, 'shortcut_blocked', 'info', ?, ?, ?)`,
      );
      h.ctx.db.transaction(() => {
        for (let i = 0; i < count; i++) insert.run(attemptId, h.clock.now(), `filler-${i}`, h.clock.now());
      })();
    }
    const storedCount = (attemptId: number) =>
      (
        h.ctx.db.prepare('SELECT COUNT(*) AS n FROM proctor_events WHERE attempt_id = ?').get(attemptId) as {
          n: number;
        }
      ).n;

    it('stores events up to the cap and drops the rest, acknowledging all of them', async () => {
      const { attempt, token } = running({ settings: { proctoring: { maxViolations: 0 } } });
      fillEvents(attempt.id, LIMITS.maxEventsPerAttempt - 1);
      h.clock.advance(MINUTE);
      const lastThatFits = clientEvent(h, 'tab_switch');
      const overTheCap = clientEvent(h, 'focus_lost');
      const res = await client.sync(token, { events: [lastThatFits, overTheCap] });

      expect(res.status).toBe(200);
      expect(res.body.ackedEventIds).toEqual([lastThatFits.id, overTheCap.id]);
      expect(storedCount(attempt.id)).toBe(LIMITS.maxEventsPerAttempt);
      const kept = clientEventRows(attempt.id).filter((e) => !e.client_event_id!.startsWith('filler-'));
      expect(kept.map((e) => e.client_event_id)).toEqual([lastThatFits.id]);
      // A dropped violation is not counted.
      expect(res.body.violationCount).toBe(1);

      const later = clientEvent(h, 'tab_switch');
      const again = await client.sync(token, { events: [later] });
      expect(again.body.ackedEventIds).toEqual([later.id]);
      expect(storedCount(attempt.id)).toBe(LIMITS.maxEventsPerAttempt);
      expect(again.body.violationCount).toBe(1);
    });

    it('still lets an episode that is already stored receive its duration', async () => {
      const { attempt, token } = running({ settings: { proctoring: { maxViolations: 0 } } });
      fillEvents(attempt.id, LIMITS.maxEventsPerAttempt - 1);
      h.clock.advance(MINUTE);
      const episode = clientEvent(h, 'tab_switch');
      await client.sync(token, { events: [episode] });
      h.clock.advance(6 * SECOND);
      await client.sync(token, { events: [{ ...episode, durationMs: 6 * SECOND }] });
      const stored = clientEventRows(attempt.id).find((e) => e.client_event_id === episode.id);
      expect(stored?.duration_ms).toBe(6 * SECOND);
      expect(storedCount(attempt.id)).toBe(LIMITS.maxEventsPerAttempt);
    });
  });
});

describe('POST /api/attempt/sync — the violation limit', () => {
  it('submits the attempt exactly when the limit is reached', async () => {
    const { attempt, token, single } = running({ settings: { proctoring: { maxViolations: 3 } } });
    h.clock.advance(MINUTE);
    const first = await client.sync(token, { events: [clientEvent(h, 'tab_switch')] });
    expect(first.body).toMatchObject({ status: 'in_progress', violationCount: 1, maxViolations: 3 });
    h.clock.advance(MINUTE);
    const second = await client.sync(token, { events: [clientEvent(h, 'fullscreen_exit')] });
    expect(second.body).toMatchObject({ status: 'in_progress', violationCount: 2, submitReason: null });
    expect(attemptRow(h, attempt.id).status).toBe('in_progress');

    h.clock.advance(MINUTE);
    const third = await client.sync(token, {
      // The answer that travels with the last violation is still saved and scored.
      answers: [answer(single.id, pick(...single.config.correctOptionIds), 1)],
      events: [clientEvent(h, 'focus_lost')],
    });
    expect(third.status).toBe(200);
    const body: SyncResponse = third.body;
    expect(body).toMatchObject({
      status: 'submitted',
      submitReason: 'violation_limit',
      violationCount: 3,
      maxViolations: 3,
      remainingMs: 0,
      ackedSeqs: { [single.id]: 1 },
    });
    expect(attemptRow(h, attempt.id)).toMatchObject({
      status: 'submitted',
      submit_reason: 'violation_limit',
      submitted_at: h.clock.now(),
      violation_count: 3,
      score_mcq: 2,
      answered_count: 1,
    });
    expect(eventTypes(h, attempt.id).at(-1)).toBe('submitted');
  });

  it('submits when one request carries the attempt past the limit', async () => {
    const { attempt, token } = running({ settings: { proctoring: { maxViolations: 2 } } });
    h.clock.advance(MINUTE);
    const events = [
      clientEvent(h, 'tab_switch'),
      clientEvent(h, 'focus_lost'),
      clientEvent(h, 'fullscreen_exit'),
    ];
    const res = await client.sync(token, { events });
    expect(res.body).toMatchObject({
      status: 'submitted',
      submitReason: 'violation_limit',
      violationCount: 3,
    });
    expect(res.body.ackedEventIds).toEqual(events.map((e) => e.id));
    expect(clientEventRows(attempt.id)).toHaveLength(3);
  });

  it('never submits when the limit is 0 (record only)', async () => {
    const { attempt, token } = running({ settings: { proctoring: { maxViolations: 0 } } });
    h.clock.advance(MINUTE);
    const events = Array.from({ length: 12 }, () => clientEvent(h, 'tab_switch'));
    const res = await client.sync(token, { events });
    expect(res.body).toMatchObject({ status: 'in_progress', violationCount: 12, maxViolations: 0 });
    expect(attemptRow(h, attempt.id).status).toBe('in_progress');
  });

  it('applies the limit that is configured now, on the next sync', async () => {
    const { test, attempt, token } = running({ settings: { proctoring: { maxViolations: 5 } } });
    h.clock.advance(MINUTE);
    const before = await client.sync(token, {
      events: [clientEvent(h, 'tab_switch'), clientEvent(h, 'focus_lost')],
    });
    expect(before.body).toMatchObject({ status: 'in_progress', violationCount: 2, maxViolations: 5 });

    // The admin tightens the rule while the test is running.
    const settings = JSON.parse(test.settings);
    settings.proctoring.maxViolations = 2;
    h.ctx.db.prepare('UPDATE tests SET settings = ? WHERE id = ?').run(JSON.stringify(settings), test.id);

    h.clock.advance(15 * SECOND);
    const res = await client.sync(token);
    expect(res.body).toMatchObject({
      status: 'submitted',
      submitReason: 'violation_limit',
      violationCount: 2,
      maxViolations: 2,
    });
    expect(attemptRow(h, attempt.id).submit_reason).toBe('violation_limit');
  });

  it('does not count warnings and info events toward the limit', async () => {
    const { token } = running({ settings: { proctoring: { maxViolations: 1 } } });
    h.clock.advance(MINUTE);
    const res = await client.sync(token, {
      events: [
        clientEvent(h, 'paste_blocked'),
        clientEvent(h, 'copy_blocked'),
        clientEvent(h, 'second_tab'),
        clientEvent(h, 'page_reload'),
        clientEvent(h, 'shortcut_blocked'),
      ],
    });
    expect(res.body).toMatchObject({ status: 'in_progress', violationCount: 0 });
  });

  it('does not count the end of an episode as a second violation', async () => {
    const { token } = running({ settings: { proctoring: { maxViolations: 2 } } });
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [episode] });
    h.clock.advance(3 * SECOND);
    const res = await client.sync(token, { events: [{ ...episode, durationMs: 3 * SECOND }] });
    expect(res.body).toMatchObject({ status: 'in_progress', violationCount: 1 });
  });
});

describe('POST /api/attempt/sync — heartbeat', () => {
  it('reports the clock on every sync', async () => {
    const { attempt, token } = running();
    h.clock.advance(25 * MINUTE);
    const res = await client.sync(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'in_progress',
      submitReason: null,
      serverNow: h.clock.now(),
      deadlineAt: attempt.deadline_at,
      remainingMs: 35 * MINUTE,
      violationCount: 0,
      maxViolations: 5,
      ackedSeqs: {},
      ackedEventIds: [],
    });
  });

  it('records connection_lost when nothing was heard for longer than the gap', async () => {
    const { attempt, token } = running();
    h.clock.advance(15 * SECOND);
    await client.sync(token);
    const lastSeenAt = h.clock.now();
    h.clock.advance(EXAM.heartbeatGapMs + 1);
    await client.sync(token);

    const lost = eventRows(h, attempt.id).filter((e) => e.type === 'connection_lost');
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({
      severity: 'warning',
      occurred_at: lastSeenAt,
      duration_ms: EXAM.heartbeatGapMs + 1,
      client_event_id: null,
      meta: null,
    });
    expect(attemptRow(h, attempt.id).last_heartbeat_at).toBe(h.clock.now());

    // The gap is reported once: the next regular heartbeat adds nothing.
    h.clock.advance(15 * SECOND);
    await client.sync(token);
    expect(eventRows(h, attempt.id).filter((e) => e.type === 'connection_lost')).toHaveLength(1);
  });

  it('does not record a gap of exactly the limit', async () => {
    const { attempt, token } = running();
    h.clock.advance(EXAM.heartbeatGapMs);
    await client.sync(token);
    expect(eventTypes(h, attempt.id)).not.toContain('connection_lost');
    expect(attemptRow(h, attempt.id).last_heartbeat_at).toBe(h.clock.now());
  });

  it('measures the first gap from the start of the attempt', async () => {
    const { attempt, token } = running();
    h.ctx.db.prepare('UPDATE attempts SET last_heartbeat_at = NULL WHERE id = ?').run(attempt.id);
    h.clock.advance(4 * MINUTE);
    await client.sync(token);
    const lost = eventRows(h, attempt.id).filter((e) => e.type === 'connection_lost');
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ occurred_at: attempt.started_at, duration_ms: 4 * MINUTE });
  });

  it('records ip_changed once when the address changes, and stores the new address', async () => {
    const { attempt, token } = running();
    h.clock.advance(15 * SECOND);
    await client.sync(token);
    expect(eventTypes(h, attempt.id)).not.toContain('ip_changed');

    h.clock.advance(15 * SECOND);
    const elsewhere = examClient(h, OTHER_IP);
    await elsewhere.sync(token);
    const changed = eventRows(h, attempt.id).filter((e) => e.type === 'ip_changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ severity: 'info', occurred_at: h.clock.now() });
    expect(JSON.parse(changed[0]!.meta!)).toEqual({ from: HOME_IP, to: OTHER_IP });
    expect(attemptRow(h, attempt.id).ip).toBe(OTHER_IP);

    h.clock.advance(15 * SECOND);
    await elsewhere.sync(token);
    expect(eventRows(h, attempt.id).filter((e) => e.type === 'ip_changed')).toHaveLength(1);

    // Going back is a change again.
    await client.sync(token);
    const all = eventRows(h, attempt.id).filter((e) => e.type === 'ip_changed');
    expect(all).toHaveLength(2);
    expect(JSON.parse(all[1]!.meta!)).toEqual({ from: OTHER_IP, to: HOME_IP });
  });

  it('stores the address of an attempt that had none without calling it a change', async () => {
    const { attempt, token } = running();
    h.ctx.db.prepare('UPDATE attempts SET ip = NULL WHERE id = ?').run(attempt.id);
    await client.sync(token);
    expect(attemptRow(h, attempt.id).ip).toBe(HOME_IP);
    expect(eventTypes(h, attempt.id)).not.toContain('ip_changed');
  });
});

describe('the deadline', () => {
  it('accepts writes until the end of the grace period', async () => {
    const { attempt, token, written } = running();
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs);
    const res = await client.sync(token, {
      answers: [answer(written.id, text('the final flush'), 1)],
      events: [clientEvent(h, 'page_reload')],
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'in_progress', remainingMs: 0, ackedSeqs: { [written.id]: 1 } });
    expect(answerRow(attempt.id, written.id)?.response).toBe(JSON.stringify(text('the final flush')));
    expect(clientEventRows(attempt.id)).toHaveLength(1);
  });

  it('expires the attempt one millisecond later: time_expired at the deadline, and the write is not stored', async () => {
    const { attempt, token, written } = running();
    await client.sync(token, { answers: [answer(written.id, text('saved in time'), 1)] });
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    const event = clientEvent(h, 'tab_switch');
    const res = await client.sync(token, {
      answers: [answer(written.id, text('too late'), 2)],
      timeSpentMs: { [written.id]: 60_000 },
      events: [event],
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'submitted',
      submitReason: 'time_expired',
      serverNow: h.clock.now(),
      deadlineAt: attempt.deadline_at,
      remainingMs: 0,
      violationCount: 0,
      maxViolations: 5,
      ackedSeqs: {},
      ackedEventIds: [event.id],
    });
    expect(attemptRow(h, attempt.id)).toMatchObject({
      status: 'submitted',
      submit_reason: 'time_expired',
      submitted_at: attempt.deadline_at,
      violation_count: 0,
    });
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('saved in time')),
      client_seq: 1,
      time_spent_ms: 0,
    });
    expect(clientEventRows(attempt.id)).toEqual([]);
  });

  it('expires the attempt on GET /api/attempt as well', async () => {
    const { attempt, token } = running();
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    const res = await client.exam(token);
    expect(res.status).toBe(200);
    expect(res.body.exam).toMatchObject({
      status: 'submitted',
      submitReason: 'time_expired',
      questions: [],
      answers: {},
    });
    expect(attemptRow(h, attempt.id).submitted_at).toBe(attempt.deadline_at);
  });

  it('honours extra time: the deadline on the attempt row is what counts', async () => {
    const { attempt, token } = running();
    h.ctx.db
      .prepare('UPDATE attempts SET deadline_at = deadline_at + ?, extra_time_ms = ? WHERE id = ?')
      .run(10 * MINUTE, 10 * MINUTE, attempt.id);
    h.clock.set(attempt.deadline_at + 5 * MINUTE);
    const res = await client.sync(token);
    expect(res.body).toMatchObject({
      status: 'in_progress',
      remainingMs: 5 * MINUTE,
      deadlineAt: attempt.deadline_at + 10 * MINUTE,
    });
  });
});

describe('after the attempt has ended', () => {
  it('answers a sync with the final state, acknowledges its events and stores nothing', async () => {
    const { attempt, token, written } = running();
    h.clock.advance(MINUTE);
    await client.sync(token, { answers: [answer(written.id, text('before the end'), 1)] });
    finalizeAttempt(h.ctx, attempt.id, 'admin');
    const ended = attemptRow(h, attempt.id);
    const eventsBefore = eventRows(h, attempt.id).length;

    h.clock.advance(30 * SECOND);
    const events = [clientEvent(h, 'tab_switch'), clientEvent(h, 'paste_blocked')];
    for (let round = 0; round < 2; round++) {
      const res = await examClient(h, OTHER_IP).sync(token, {
        currentQuestionId: written.id,
        answers: [answer(written.id, text('after the end'), 2)],
        timeSpentMs: { [written.id]: 60_000 },
        events,
      });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        status: 'submitted',
        submitReason: 'admin',
        serverNow: h.clock.now(),
        deadlineAt: attempt.deadline_at,
        remainingMs: 0,
        violationCount: 0,
        maxViolations: 5,
        ackedSeqs: {},
        ackedEventIds: events.map((e) => e.id),
      });
    }
    // Not the answers, not the events, not even the heartbeat or the address.
    expect(attemptRow(h, attempt.id)).toEqual(ended);
    expect(eventRows(h, attempt.id)).toHaveLength(eventsBefore);
    expect(answerRow(attempt.id, written.id)).toMatchObject({
      response: JSON.stringify(text('before the end')),
      client_seq: 1,
      time_spent_ms: 0,
    });
  });

  it('does not validate what it will not store', async () => {
    const { attempt, token, single } = running();
    finalizeAttempt(h.ctx, attempt.id, 'admin');
    const res = await client.sync(token, { answers: [answer(single.id, text('wrong kind'), 1)] });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('submitted');
  });
});

describe('POST /api/attempt/submit', () => {
  it('stores what the request carries, then submits', async () => {
    const { attempt, token, single, written, coding } = running();
    h.clock.advance(20 * MINUTE);
    const event = clientEvent(h, 'paste_blocked');
    const res = await client.submit(token, {
      currentQuestionId: coding.id,
      answers: [
        answer(single.id, pick(...single.config.correctOptionIds), 1),
        answer(written.id, text('done'), 1),
      ],
      timeSpentMs: { [written.id]: 90_000 },
      events: [event],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'submitted',
      submitReason: 'candidate',
      submittedAt: h.clock.now(),
      answeredCount: 2,
      questionCount: 4,
      serverNow: h.clock.now(),
      deadlineAt: attempt.deadline_at,
      remainingMs: 0,
      violationCount: 0,
      maxViolations: 5,
      ackedSeqs: { [single.id]: 1, [written.id]: 1 },
      ackedEventIds: [event.id],
    });
    expect(attemptRow(h, attempt.id)).toMatchObject({
      status: 'submitted',
      submit_reason: 'candidate',
      submitted_at: h.clock.now(),
      current_question_id: coding.id,
      score_mcq: 2,
      // The written answer waits for an evaluator.
      grading_status: 'needs_review',
    });
    expect(answerRow(attempt.id, written.id)).toMatchObject({ time_spent_ms: 90_000 });
    expect(clientEventRows(attempt.id).map((e) => e.type)).toEqual(['paste_blocked']);
    // finalizeAttempt gives every question an answer row.
    expect(answerCount(attempt.id)).toBe(4);
  });

  it('is idempotent: a repeated submit reports the same outcome and changes nothing', async () => {
    const { attempt, token, written } = running();
    h.clock.advance(20 * MINUTE);
    const first = await client.submit(token, { answers: [answer(written.id, text('final'), 1)] });
    const stored = attemptRow(h, attempt.id);
    const eventsBefore = eventRows(h, attempt.id).length;

    h.clock.advance(MINUTE);
    const event = clientEvent(h, 'tab_switch');
    const again = await client.submit(token, {
      answers: [answer(written.id, text('changed my mind'), 2)],
      events: [event],
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      ...first.body,
      serverNow: h.clock.now(),
      ackedSeqs: {},
      ackedEventIds: [event.id],
    });
    expect(again.body.submittedAt).toBe(first.body.submittedAt);
    expect(attemptRow(h, attempt.id)).toEqual(stored);
    expect(eventRows(h, attempt.id)).toHaveLength(eventsBefore);
    expect(eventTypes(h, attempt.id).filter((type) => type === 'submitted')).toHaveLength(1);
    expect(answerRow(attempt.id, written.id)?.response).toBe(JSON.stringify(text('final')));
  });

  it.each(['admin', 'violation_limit', 'time_expired'] as const)(
    'reports the stored outcome when the attempt was already ended (%s)',
    async (reason) => {
      const { attempt, token, written } = running();
      h.clock.advance(20 * MINUTE);
      finalizeAttempt(h.ctx, attempt.id, reason);
      const endedAt = h.clock.now();
      h.clock.advance(MINUTE);

      const res = await client.submit(token, { answers: [answer(written.id, text('too late'), 1)] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'submitted',
        submitReason: reason,
        submittedAt: endedAt,
        answeredCount: 0,
        questionCount: 4,
        remainingMs: 0,
        ackedSeqs: {},
      });
      expect(answerRow(attempt.id, written.id)?.response).toBeNull();
    },
  );

  it('ends an overdue attempt as time_expired at its deadline instead of as a candidate submit', async () => {
    const { attempt, token, written } = running();
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs + 1);
    const res = await client.submit(token, { answers: [answer(written.id, text('too late'), 1)] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'submitted',
      submitReason: 'time_expired',
      submittedAt: attempt.deadline_at,
      answeredCount: 0,
      ackedSeqs: {},
    });
    expect(answerRow(attempt.id, written.id)?.response).toBeNull();
  });

  it('accepts the final flush inside the grace period, as the time running out', async () => {
    const { attempt, token, written } = running();
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs);
    const res = await client.submit(token, { answers: [answer(written.id, text('just in time'), 1)] });
    expect(res.body).toMatchObject({
      submitReason: 'time_expired',
      answeredCount: 1,
      ackedSeqs: { [written.id]: 1 },
    });
    expect(attemptRow(h, attempt.id).submitted_at).toBe(attempt.deadline_at);
  });

  it('keeps violation_limit as the reason when the submit itself reaches the limit', async () => {
    const { attempt, token } = running({ settings: { proctoring: { maxViolations: 1 } } });
    h.clock.advance(MINUTE);
    const res = await client.submit(token, { events: [clientEvent(h, 'tab_switch')] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'submitted',
      submitReason: 'violation_limit',
      violationCount: 1,
    });
    expect(attemptRow(h, attempt.id).submit_reason).toBe('violation_limit');
    expect(eventTypes(h, attempt.id).filter((type) => type === 'submitted')).toHaveLength(1);
  });

  it('rejects a body that does not fit and leaves the attempt in progress', async () => {
    const { attempt, token, single } = running();
    const res = await client.submit(token, { answers: [answer(single.id, text('wrong kind'), 1)] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(attemptRow(h, attempt.id).status).toBe('in_progress');
    expect(eventTypes(h, attempt.id)).not.toContain('submitted');

    const empty = await h.anon.post('/api/attempt/submit').set('Authorization', `Bearer ${token}`).send({});
    expect(empty.status).toBe(400);
    expect(attemptRow(h, attempt.id).status).toBe('in_progress');
  });

  it('records the silence before a late submit as one ordinary gap', async () => {
    const { attempt, token } = running();
    h.clock.advance(10 * MINUTE);
    await client.submit(token);
    const lost = eventRows(h, attempt.id).filter((e) => e.type === 'connection_lost');
    expect(lost).toHaveLength(1);
    // The browser did come back (to submit), so this is not the "never returned" gap of the lifecycle.
    expect(lost[0]).toMatchObject({ occurred_at: attempt.started_at, duration_ms: 10 * MINUTE, meta: null });
  });
});

describe('event translation helpers', () => {
  const clock = { serverNow: 1_000_000, clientNow: 5_000_000, startedAt: 900_000 };

  it('moves a client time onto the server clock', () => {
    expect(eventServerTime(4_990_000, clock)).toBe(990_000);
    expect(eventServerTime(5_000_000, clock)).toBe(1_000_000);
  });

  it('never leaves the attempt, even for absurd clocks', () => {
    expect(eventServerTime(0, clock)).toBe(900_000);
    expect(eventServerTime(9e15, clock)).toBe(1_000_000);
    expect(eventServerTime(-1e308, { ...clock, clientNow: 1e308 })).toBe(900_000);
    expect(eventServerTime(1e308, { ...clock, clientNow: -1e308 })).toBe(1_000_000);
  });

  it('keeps an unknown duration unknown and bounds a known one', () => {
    expect(eventDuration(null, 990_000, 1_000_000)).toBeNull();
    expect(eventDuration(undefined, 990_000, 1_000_000)).toBeNull();
    expect(eventDuration(4_000, 990_000, 1_000_000)).toBe(4_000);
    expect(eventDuration(40_000, 990_000, 1_000_000)).toBe(10_000);
    expect(eventDuration(-5, 990_000, 1_000_000)).toBe(0);
    expect(eventDuration(500, 1_000_000, 1_000_000)).toBe(0);
  });

  it('drops details that are larger than the limit and keeps the rest', () => {
    expect(eventMetaJson(null)).toBeNull();
    expect(eventMetaJson(undefined)).toBeNull();
    expect(eventMetaJson({ length: 12 })).toBe('{"length":12}');
    const padding = LIMITS.eventMetaMaxBytes - '{"k":""}'.length;
    expect(eventMetaJson({ k: 'x'.repeat(padding) })).toHaveLength(LIMITS.eventMetaMaxBytes);
    expect(eventMetaJson({ k: 'x'.repeat(padding + 1) })).toBeNull();
    // The limit is in bytes: these characters take three bytes each.
    expect(eventMetaJson({ k: '€'.repeat(Math.ceil(padding / 3) + 1) })).toBeNull();
  });
});
