/**
 * The parts of the attempt protocol where the stored record has to say what truly happened: who ended the
 * attempt, what kind of episode it was and when it ended, and who came back when a test is resumed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProctorEventRow } from '../../db/rows';
import {
  seedAttempt,
  seedCandidate,
  seedSampleQuestions,
  seedTest,
  type Harness,
  type SeedTestOptions,
} from '../../testing';
import { EXAM } from '../../../shared/constants';
import type { StartResponse } from '../../../shared/types';
import { finalizeAttempt } from '../lifecycle';
import { matchBrowser, resumeEventType } from './attempts';
import { attemptRow, clientEvent, createExamHarness, eventRows, examClient, OTHER_IP } from './fixtures';
import { mergeEventRecord } from './sync';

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
const BROWSER_A = 'browser-aaaaaaaaaaaa';
const BROWSER_B = 'browser-bbbbbbbbbbbb';

function running(options: SeedTestOptions = {}) {
  const test = seedTest(h.ctx, options);
  const questions = seedSampleQuestions(h.ctx, test.id);
  const candidate = seedCandidate(h.ctx, test.id);
  const { attempt, token } = seedAttempt(h.ctx, candidate);
  return { test, questions, candidate, attempt, token };
}

interface StoredEvent {
  type: string;
  duration: number | null;
  meta: Record<string, unknown> | null;
}

const view = (event: ProctorEventRow): StoredEvent => ({
  type: event.type,
  duration: event.duration_ms,
  meta: event.meta === null ? null : (JSON.parse(event.meta) as Record<string, unknown>),
});

const clientEvents = (attemptId: number) =>
  eventRows(h, attemptId)
    .filter((event) => event.client_event_id !== null)
    .map(view);

const serverEvents = (attemptId: number) =>
  eventRows(h, attemptId)
    .filter((event) => event.client_event_id === null)
    .map(view);

describe('POST /api/attempt/submit — who ended the attempt', () => {
  it('records a submit before the deadline as the candidate’s, at the time it arrived', async () => {
    const { attempt, token } = running();
    h.clock.set(attempt.deadline_at - 1);
    const res = await client.submit(token);
    expect(res.body).toMatchObject({ submitReason: 'candidate', submittedAt: attempt.deadline_at - 1 });
    expect(attemptRow(h, attempt.id)).toMatchObject({
      submit_reason: 'candidate',
      submitted_at: attempt.deadline_at - 1,
    });
  });

  it('records a submit at the very deadline as time_expired', async () => {
    const { attempt, token } = running();
    h.clock.set(attempt.deadline_at);
    const res = await client.submit(token);
    expect(res.body).toMatchObject({ submitReason: 'time_expired', submittedAt: attempt.deadline_at });
  });

  it('records the automatic submit inside the grace period as time_expired at the deadline, with its answers', async () => {
    const { attempt, token, questions } = running();
    const written = questions[2]!;
    h.clock.set(attempt.deadline_at + EXAM.submitGraceMs);
    const res = await client.submit(token, {
      answers: [
        {
          questionId: written.id,
          response: { type: 'subjective', text: 'the last sentence' },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
    });
    expect(res.body).toMatchObject({
      status: 'submitted',
      submitReason: 'time_expired',
      submittedAt: attempt.deadline_at,
      answeredCount: 1,
      ackedSeqs: { [written.id]: 1 },
    });
    const stored = attemptRow(h, attempt.id);
    expect(stored).toMatchObject({ submit_reason: 'time_expired', submitted_at: attempt.deadline_at });
    // The timeline says the same as the attempt.
    const submitted = eventRows(h, attempt.id).find((event) => event.type === 'submitted');
    expect(submitted).toMatchObject({
      occurred_at: attempt.deadline_at,
      meta: JSON.stringify({ reason: 'time_expired' }),
    });
  });

  it('uses the extended deadline, not the original one', async () => {
    const { attempt, token } = running();
    h.ctx.db
      .prepare('UPDATE attempts SET deadline_at = deadline_at + ? WHERE id = ?')
      .run(10 * MINUTE, attempt.id);
    h.clock.set(attempt.deadline_at + MINUTE);
    expect((await client.submit(token)).body.submitReason).toBe('candidate');
  });

  it('keeps violation_limit as the reason for a violation that arrives after the deadline, but ends the attempt at the deadline', async () => {
    const { attempt, token } = running({ settings: { proctoring: { maxViolations: 1 } } });
    h.clock.set(attempt.deadline_at + 5 * SECOND);
    const res = await client.sync(token, {
      events: [clientEvent(h, 'tab_switch', { clientTime: h.clock.now() - 20 * SECOND })],
    });
    expect(res.body).toMatchObject({ status: 'submitted', submitReason: 'violation_limit' });
    expect(attemptRow(h, attempt.id).submitted_at).toBe(attempt.deadline_at);
  });
});

describe('POST /api/attempt/sync — later records of an episode', () => {
  it('turns a stored focus_lost into a tab_switch when the page was hidden after all, counting it once', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'focus_lost');
    expect((await client.sync(token, { events: [episode] })).body.violationCount).toBe(1);
    h.clock.advance(3 * SECOND);
    const hidden = { ...episode, type: 'tab_switch' as const, meta: { pageHidden: true } };
    expect((await client.sync(token, { events: [hidden] })).body.violationCount).toBe(1);
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: null, meta: { pageHidden: true } },
    ]);

    h.clock.advance(7 * SECOND);
    await client.sync(token, { events: [{ ...hidden, durationMs: 10 * SECOND }] });
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 10 * SECOND, meta: { pageHidden: true } },
    ]);
    // The results count what is stored.
    const summary = await h.agent.get(`/api/admin/attempts/${attempt.id}`);
    expect(summary.body.attempt.eventCounts).toMatchObject({ tab_switch: 1 });
    expect(summary.body.attempt.eventCounts.focus_lost).toBeUndefined();
  });

  it('never turns a tab_switch back into a focus_lost, whichever record arrives last', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [episode] });
    await client.sync(token, { events: [{ ...episode, type: 'focus_lost' }] });
    expect(clientEvents(attempt.id)[0]?.type).toBe('tab_switch');
  });

  it('does not change the type to anything else', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const episode = clientEvent(h, 'focus_lost');
    await client.sync(token, { events: [episode] });
    for (const type of ['fullscreen_exit', 'multiple_monitors', 'paste_blocked'] as const) {
      await client.sync(token, { events: [{ ...episode, type }] });
    }
    expect(clientEvents(attempt.id)).toEqual([{ type: 'focus_lost', duration: null, meta: null }]);
    expect(attemptRow(h, attempt.id).violation_count).toBe(1);
  });

  it('ignores a delayed "still away" record that arrives after the end of the episode', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const open = clientEvent(h, 'focus_lost', { meta: { early: true } });
    h.clock.advance(8 * SECOND);
    const final = {
      ...open,
      type: 'tab_switch' as const,
      durationMs: 8 * SECOND,
      meta: { pageHidden: true },
    };
    // The first request timed out in the browser and reaches the server after the second one.
    await client.sync(token, { events: [final] });
    await client.sync(token, { events: [open] });
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 8 * SECOND, meta: { pageHidden: true } },
    ]);
  });

  it('accepts the new information-only types and the print attempt with the severity of the taxonomy', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const res = await client.sync(token, {
      events: [
        clientEvent(h, 'print_attempt', { meta: { combo: 'Mod+P', prevented: true } }),
        clientEvent(h, 'network_offline', { durationMs: 12 * SECOND, clientTime: h.clock.now() - 12_000 }),
        clientEvent(h, 'page_stalled', { durationMs: 20 * SECOND, clientTime: h.clock.now() - 20_000 }),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.violationCount).toBe(0);
    expect(
      eventRows(h, attempt.id)
        .filter((event) => event.client_event_id !== null)
        .map((event) => [event.type, event.severity, event.duration_ms]),
    ).toEqual([
      // In the order in which they happened.
      ['page_stalled', 'info', 20 * SECOND],
      ['network_offline', 'info', 12 * SECOND],
      ['print_attempt', 'warning', null],
    ]);
  });

  it('drops a print attempt when the test does not block copying, and acknowledges it', async () => {
    const { attempt, token } = running({ settings: { proctoring: { blockCopyPaste: false } } });
    const event = clientEvent(h, 'print_attempt');
    const res = await client.sync(token, { events: [event] });
    expect(res.body.ackedEventIds).toEqual([event.id]);
    expect(clientEvents(attempt.id)).toEqual([]);
  });

  it('refuses the server’s own event types from a browser', async () => {
    const { token } = running();
    const res = await client.sync(token, {
      events: [{ ...clientEvent(h, 'tab_switch'), type: 'session_moved' as never }],
    });
    expect(res.status).toBe(400);
  });
});

describe('episodes whose page is gone', () => {
  it('ends the open episodes of the page before a reload when the new page reports in', async () => {
    const { attempt, token } = running();
    h.clock.advance(MINUTE);
    const away = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [away] });
    // The browser crashed while the candidate was away; 40 s later the restored tab loads the test again.
    h.clock.advance(40 * SECOND);
    const reload = clientEvent(h, 'page_reload', { meta: { navType: 'reload', resumed: true } });
    h.clock.advance(2 * SECOND);
    // A new episode of the new page, reported together with the reload, stays open.
    const again = clientEvent(h, 'focus_lost');
    await client.sync(token, { events: [reload, again] });
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 40 * SECOND, meta: { closedBy: 'page_reload' } },
      { type: 'page_reload', duration: null, meta: { navType: 'reload', resumed: true } },
      { type: 'focus_lost', duration: null, meta: null },
    ]);
  });

  it('lets the old page’s own last record shorten an episode the server closed, never extend it', async () => {
    const { attempt, token, candidate } = running();
    h.clock.advance(MINUTE);
    const first = clientEvent(h, 'tab_switch');
    const second = clientEvent(h, 'fullscreen_exit');
    await client.sync(token, { events: [first, second] });
    h.clock.advance(30 * SECOND);
    const resumed: StartResponse = (await client.start(candidate.invite_token)).body;
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 30 * SECOND, meta: { closedBy: 'new_session' } },
      { type: 'fullscreen_exit', duration: 30 * SECOND, meta: { closedBy: 'new_session' } },
    ]);

    // The backup of the old page, sent by the new one: the first episode really ended after 12 s; the
    // second record claims that the candidate was away for longer than the server knows.
    h.clock.advance(5 * SECOND);
    await client.sync(resumed.attemptToken, {
      events: [
        { ...first, durationMs: 12 * SECOND, meta: { endedBy: 'pagehide' } },
        { ...second, durationMs: 35 * SECOND, meta: { endedBy: 'pagehide' } },
      ],
    });
    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 12 * SECOND, meta: { endedBy: 'pagehide' } },
      { type: 'fullscreen_exit', duration: 30 * SECOND, meta: { closedBy: 'new_session' } },
    ]);
  });

  it('does not count the time an attempt spent submitted when it is reopened and the old page reports late', async () => {
    const { attempt, token } = running();
    h.clock.advance(10 * MINUTE);
    const away = clientEvent(h, 'tab_switch');
    await client.sync(token, { events: [away] });
    h.clock.advance(20 * SECOND);
    finalizeAttempt(h.ctx, attempt.id, 'admin');

    // A day later the attempt is reopened; the old page (asleep all the while) reports that the candidate
    // has just come back.
    h.clock.advance(24 * 60 * MINUTE);
    const reopened = await h.agent.post(`/api/admin/attempts/${attempt.id}/reopen`).send({ minutes: 30 });
    expect(reopened.status).toBe(200);
    expect(reopened.body.attempt).toMatchObject({ status: 'in_progress', awayMs: 20 * SECOND });
    h.clock.advance(MINUTE);
    await client.sync(token, { events: [{ ...away, durationMs: 24 * 60 * MINUTE }] });

    expect(clientEvents(attempt.id)).toEqual([
      { type: 'tab_switch', duration: 20 * SECOND, meta: { closedBy: 'attempt_end' } },
    ]);
    const report = await h.agent.get(`/api/admin/attempts/${attempt.id}`);
    expect(report.body.attempt).toMatchObject({ awayMs: 20 * SECOND, integrity: 'review' });
  });
});

describe('mergeEventRecord', () => {
  const stored = (
    overrides: Partial<Parameters<typeof mergeEventRecord>[0]> = {},
  ): Parameters<typeof mergeEventRecord>[0] => ({
    id: 1,
    type: 'focus_lost',
    occurred_at: 1_000,
    duration_ms: null,
    meta: null,
    ...overrides,
  });

  it('returns null when nothing changes', () => {
    expect(mergeEventRecord(stored(), { type: 'focus_lost', durationMs: null, meta: null })).toBeNull();
    expect(
      mergeEventRecord(stored({ duration_ms: 500, meta: '{"a":1}' }), {
        type: 'focus_lost',
        durationMs: 500,
        meta: '{"a":1}',
      }),
    ).toBeNull();
  });

  it('keeps stored details when the later record has none', () => {
    expect(
      mergeEventRecord(stored({ meta: '{"also":"fullscreen_exit"}' }), {
        type: 'focus_lost',
        durationMs: 900,
        meta: null,
      }),
    ).toEqual({ type: 'focus_lost', durationMs: 900, meta: '{"also":"fullscreen_exit"}' });
  });

  it('upgrades the type even when the server’s closure of the episode stands', () => {
    expect(
      mergeEventRecord(stored({ duration_ms: 400, meta: '{"closedBy":"attempt_end"}' }), {
        type: 'tab_switch',
        durationMs: 9_000,
        meta: '{"pageHidden":true}',
      }),
    ).toEqual({ type: 'tab_switch', durationMs: 400, meta: '{"closedBy":"attempt_end"}' });
  });

  it('treats an unknown closedBy value as the browser’s own data', () => {
    expect(
      mergeEventRecord(stored({ duration_ms: 400, meta: '{"closedBy":"me"}' }), {
        type: 'focus_lost',
        durationMs: 9_000,
        meta: null,
      }),
    ).toEqual({ type: 'focus_lost', durationMs: 9_000, meta: '{"closedBy":"me"}' });
  });
});

describe('POST /api/candidate/:inviteToken/start — who came back', () => {
  async function started(browserId: string | undefined) {
    const test = seedTest(h.ctx);
    seedSampleQuestions(h.ctx, test.id);
    const candidate = seedCandidate(h.ctx, test.id);
    const res = await client.start(candidate.invite_token, browserId ? { browserId } : {});
    expect(res.status).toBe(201);
    const first: StartResponse = res.body;
    return { candidate, first, attemptId: first.exam.attemptId };
  }

  const lastServerEvent = (attemptId: number) => serverEvents(attemptId).at(-1);

  it('says whether the attempt was created or continued', async () => {
    const { candidate, first } = await started(BROWSER_A);
    expect(first.resumed).toBe(false);
    // Within the same second, where a guess from the timestamps would call it a new attempt.
    const again: StartResponse = (await client.start(candidate.invite_token, { browserId: BROWSER_A })).body;
    expect(again.resumed).toBe(true);
    expect(again.exam.startedAt).toBe(again.exam.serverNow);
  });

  it('records the same browser coming back as session_resumed, even while the old page was just heard from', async () => {
    const { candidate, first, attemptId } = await started(BROWSER_A);
    h.clock.advance(MINUTE);
    await client.sync(first.attemptToken);
    h.clock.advance(5 * SECOND);

    const res = await client.start(candidate.invite_token, { browserId: BROWSER_A });
    expect(res.status).toBe(200);
    expect(lastServerEvent(attemptId)).toEqual({
      type: 'session_resumed',
      duration: null,
      meta: { browser: 'same', previousSessionAlive: true },
    });
    const report = await h.agent.get(`/api/admin/attempts/${attemptId}`);
    expect(report.body.attempt.integrity).toBe('clean');
    expect(report.body.attempt.eventCounts.session_takeover).toBeUndefined();
    // The old page is superseded all the same: one live session at a time.
    expect((await client.sync(first.attemptToken)).body.error.code).toBe('session_superseded');
  });

  it('records another browser while the first session is alive as session_takeover', async () => {
    const { candidate, first, attemptId } = await started(BROWSER_A);
    h.clock.advance(10 * MINUTE);
    await client.sync(first.attemptToken);
    h.clock.advance(EXAM.sessionAliveMs);

    await examClient(h, OTHER_IP).start(candidate.invite_token, { browserId: BROWSER_B });
    expect(lastServerEvent(attemptId)).toEqual({
      type: 'session_takeover',
      duration: null,
      meta: { browser: 'different', previousSessionAlive: true },
    });
    const report = await h.agent.get(`/api/admin/attempts/${attemptId}`);
    expect(report.body.attempt.integrity).toBe('suspicious');
  });

  it('records another browser after the first went quiet as session_moved, which asks for a review', async () => {
    const { candidate, first, attemptId } = await started(BROWSER_A);
    await client.sync(first.attemptToken);
    h.clock.advance(EXAM.sessionAliveMs + 1);

    await client.start(candidate.invite_token, { browserId: BROWSER_B });
    expect(lastServerEvent(attemptId)).toEqual({
      type: 'session_moved',
      duration: null,
      meta: { browser: 'different', previousSessionAlive: false },
    });
    const report = await h.agent.get(`/api/admin/attempts/${attemptId}`);
    expect(report.body.attempt.integrity).toBe('review');
    // The next resume is compared with the browser that holds the attempt now.
    h.clock.advance(MINUTE);
    await client.start(candidate.invite_token, { browserId: BROWSER_B });
    expect(lastServerEvent(attemptId)?.type).toBe('session_resumed');
  });

  it('falls back to the alive rule when either browser sent no identifier', async () => {
    const { candidate, first, attemptId } = await started(undefined);
    h.clock.advance(MINUTE);
    await client.sync(first.attemptToken);
    await client.start(candidate.invite_token, { browserId: BROWSER_A });
    expect(lastServerEvent(attemptId)).toEqual({
      type: 'session_takeover',
      duration: null,
      meta: { browser: 'unknown', previousSessionAlive: true },
    });
    h.clock.advance(EXAM.sessionAliveMs + 1);
    await client.start(candidate.invite_token);
    expect(lastServerEvent(attemptId)).toEqual({
      type: 'session_resumed',
      duration: null,
      meta: { browser: 'unknown', previousSessionAlive: false },
    });
  });

  it('rejects an identifier that is not a plain token', async () => {
    const { candidate } = await started(BROWSER_A);
    for (const browserId of ['short', 'has spaces in it', 'x'.repeat(65), '<script>alert(1)</script>']) {
      const res = await client.start(candidate.invite_token, { browserId });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
    }
  });

  it('classifies every combination', () => {
    expect(resumeEventType('same', true)).toBe('session_resumed');
    expect(resumeEventType('same', false)).toBe('session_resumed');
    expect(resumeEventType('different', true)).toBe('session_takeover');
    expect(resumeEventType('different', false)).toBe('session_moved');
    expect(resumeEventType('unknown', true)).toBe('session_takeover');
    expect(resumeEventType('unknown', false)).toBe('session_resumed');
  });

  it('compares identifiers only when both sides have one, whatever is stored', () => {
    const info = (browserId?: string) => ({ browserId }) as Parameters<typeof matchBrowser>[1];
    expect(matchBrowser(JSON.stringify({ browserId: BROWSER_A }), info(BROWSER_A))).toBe('same');
    expect(matchBrowser(JSON.stringify({ browserId: BROWSER_A }), info(BROWSER_B))).toBe('different');
    expect(matchBrowser(JSON.stringify({ browserId: BROWSER_A }), info())).toBe('unknown');
    expect(matchBrowser(JSON.stringify({}), info(BROWSER_A))).toBe('unknown');
    expect(matchBrowser(JSON.stringify({ browserId: 42 }), info(BROWSER_A))).toBe('unknown');
    expect(matchBrowser(null, info(BROWSER_A))).toBe('unknown');
    expect(matchBrowser('not json', info(BROWSER_A))).toBe('unknown');
  });
});

describe('a test without questions', () => {
  function emptyTest(options: SeedTestOptions = {}) {
    const test = seedTest(h.ctx, options);
    const candidate = seedCandidate(h.ctx, test.id);
    return { test, candidate };
  }

  it('cannot be started: 403 test_not_available, and no attempt is created', async () => {
    const { test, candidate } = emptyTest();
    const res = await client.start(candidate.invite_token);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({
      code: 'test_not_available',
      details: { reason: 'not_published' },
    });
    expect(res.body.error.message).toMatch(/no questions/);
    expect(h.ctx.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE test_id = ?').get(test.id)).toEqual({
      n: 0,
    });
  });

  it('is shown as not open on the candidate’s page and on the share link, and takes no registrations', async () => {
    const { test, candidate } = emptyTest();
    const closed = { open: false, reason: 'not_published' };
    expect((await client.home(candidate.invite_token)).body.test.availability).toEqual(closed);
    expect((await client.publicTest(test.share_token)).body.test.availability).toEqual(closed);
    const res = await client.register(test.share_token, { name: 'New Person', email: 'new@example.com' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('test_not_available');
    expect(res.body.error.message).toMatch(/no questions/);
  });

  it('keeps the reason of its window when that is what stops the candidate', async () => {
    const before = emptyTest({ startsAt: h.clock.now() + MINUTE });
    expect((await client.home(before.candidate.invite_token)).body.test.availability).toEqual({
      open: false,
      reason: 'not_started_yet',
    });
    const after = emptyTest({ endsAt: h.clock.now() - 1 });
    const res = await client.start(after.candidate.invite_token);
    expect(res.body.error).toMatchObject({ details: { reason: 'window_closed' } });
    expect(res.body.error.message).not.toMatch(/no questions/);
  });

  it('can be started as soon as it has a question', async () => {
    const { test, candidate } = emptyTest();
    expect((await client.start(candidate.invite_token)).status).toBe(403);
    seedSampleQuestions(h.ctx, test.id);
    expect((await client.home(candidate.invite_token)).body.test.availability).toEqual({ open: true });
    expect((await client.start(candidate.invite_token)).status).toBe(201);
  });

  it('does not stop a candidate who already has an attempt', async () => {
    const { candidate, attempt } = running();
    h.ctx.db.prepare('DELETE FROM questions WHERE test_id = ?').run(attempt.test_id);
    const res = await client.start(candidate.invite_token);
    expect(res.status).toBe(200);
    expect(res.body.exam.questions).toEqual([]);
  });
});
