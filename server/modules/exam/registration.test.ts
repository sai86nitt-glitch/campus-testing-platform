import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CandidateRow } from '../../db/rows';
import {
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import type { PublicTestInfo } from '../../../shared/types';
import { createExamHarness, examClient } from './fixtures';

let h: Harness;
let client: ReturnType<typeof examClient>;

beforeEach(async () => {
  h = await createExamHarness();
  client = examClient(h);
});

afterEach(async () => {
  await h.close();
});

const HOUR = 3_600_000;

/** A test as publishing leaves it: with a question. Candidates cannot register for an empty paper. */
function readyTest(options: Parameters<typeof seedTest>[1] = {}) {
  const test = seedTest(h.ctx, options);
  seedQuestion(h.ctx, test.id, {
    type: 'mcq',
    body: 'Pick one',
    marks: 1,
    options: [{ text: 'A' }, { text: 'B' }],
    correctOptionIndexes: [0],
  });
  return test;
}

function candidatesOf(testId: number): CandidateRow[] {
  return h.ctx.db
    .prepare('SELECT * FROM candidates WHERE test_id = ? ORDER BY id')
    .all(testId) as CandidateRow[];
}

describe('GET /api/public/tests/:shareToken', () => {
  it('describes the test without anything an admin keeps private', async () => {
    const test = seedTest(h.ctx, {
      title: 'Campus drive 2026',
      description: 'Aptitude and coding round',
      instructions: 'Shown only on the personal page',
      durationMinutes: 90,
      accessCode: 'DRIVE-2026',
      passPercent: 40,
      startsAt: h.clock.now() - HOUR,
      endsAt: h.clock.now() + HOUR,
      settings: {
        candidateFields: { rollNumber: 'required', phone: 'optional' },
        proctoring: { maxViolations: 3 },
      },
    });
    seedSampleQuestions(h.ctx, test.id);

    const res = await client.publicTest(test.share_token);
    expect(res.status).toBe(200);
    const info: PublicTestInfo = res.body.test;
    expect(info).toEqual({
      title: 'Campus drive 2026',
      description: 'Aptitude and coding round',
      durationMinutes: 90,
      accessMode: 'open',
      questionCounts: { mcq: 2, subjective: 1, coding: 1, total: 4 },
      totalMarks: 20,
      candidateFields: { rollNumber: 'required', college: 'optional', branch: 'hidden', phone: 'optional' },
      accessCodeRequired: true,
      proctoring: {
        detectTabSwitch: true,
        requireFullscreen: true,
        blockMultipleMonitors: true,
        blockCopyPaste: true,
        desktopOnly: true,
        maxViolations: 3,
      },
      availability: { open: true },
      startsAt: h.clock.now() - HOUR,
      endsAt: h.clock.now() + HOUR,
      serverNow: h.clock.now(),
      appName: h.ctx.config.appName,
    });
    // The code itself must not be readable from the page that asks for it.
    expect(JSON.stringify(res.body)).not.toContain('DRIVE-2026');
  });

  it('answers 404 for a share token that does not exist', async () => {
    const res = await client.publicTest('no-such-token');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('says no access code is needed when the test has none', async () => {
    const test = readyTest();
    const res = await client.publicTest(test.share_token);
    expect(res.body.test.accessCodeRequired).toBe(false);
  });

  it('describes an invite-only test too, so its landing page can explain what to do', async () => {
    const test = readyTest({ accessMode: 'invite', accessCode: 'UNUSED' });
    const res = await client.publicTest(test.share_token);
    expect(res.status).toBe(200);
    expect(res.body.test.accessMode).toBe('invite');
    // There is no registration on an invite-only test, so there is no code to ask for.
    expect(res.body.test.accessCodeRequired).toBe(false);
  });

  describe('availability', () => {
    const availabilityOf = async (options: Parameters<typeof seedTest>[1]) => {
      const test = readyTest(options);
      return (await client.publicTest(test.share_token)).body.test.availability;
    };

    it('is not_published for a draft, even inside its window', async () => {
      expect(await availabilityOf({ status: 'draft', startsAt: h.clock.now() - HOUR })).toEqual({
        open: false,
        reason: 'not_published',
      });
    });

    it('is closed for a closed test, even inside its window', async () => {
      expect(await availabilityOf({ status: 'closed', endsAt: h.clock.now() + HOUR })).toEqual({
        open: false,
        reason: 'closed',
      });
    });

    it('is not_started_yet before the window opens', async () => {
      expect(await availabilityOf({ startsAt: h.clock.now() + 1 })).toEqual({
        open: false,
        reason: 'not_started_yet',
      });
    });

    it('is window_closed after the window ends', async () => {
      expect(await availabilityOf({ startsAt: h.clock.now() - HOUR, endsAt: h.clock.now() - 1 })).toEqual({
        open: false,
        reason: 'window_closed',
      });
    });

    it('is open at the first and at the last moment of the window', async () => {
      expect(await availabilityOf({ startsAt: h.clock.now() })).toEqual({ open: true });
      expect(await availabilityOf({ endsAt: h.clock.now() })).toEqual({ open: true });
    });

    it('is computed at the time of the request', async () => {
      const test = readyTest({ startsAt: h.clock.now() + HOUR, endsAt: h.clock.now() + 2 * HOUR });
      const at = async () => (await client.publicTest(test.share_token)).body.test.availability;
      expect(await at()).toEqual({ open: false, reason: 'not_started_yet' });
      h.clock.advance(HOUR);
      expect(await at()).toEqual({ open: true });
      h.clock.advance(HOUR + 1);
      expect(await at()).toEqual({ open: false, reason: 'window_closed' });
    });
  });
});

describe('POST /api/public/tests/:shareToken/register', () => {
  const asha = { name: 'Asha Rao', email: 'asha@example.com' };

  it('creates a self-registered candidate and returns the personal link token', async () => {
    const test = readyTest();
    const res = await client.register(test.share_token, {
      name: '  Asha Rao ',
      email: ' Asha@Example.COM ',
      rollNumber: ' 21CS042 ',
      college: 'NIT Trichy',
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ inviteToken: expect.any(String) });

    const [candidate, ...others] = candidatesOf(test.id);
    expect(others).toEqual([]);
    expect(candidate).toMatchObject({
      name: 'Asha Rao',
      email: 'asha@example.com',
      roll_number: '21CS042',
      college: 'NIT Trichy',
      branch: '',
      phone: '',
      source: 'self',
      invite_token: res.body.inviteToken,
      created_at: h.clock.now(),
    });
    // The token is a working personal link.
    expect((await client.home(res.body.inviteToken)).status).toBe(200);
  });

  it('answers 404 for a share token that does not exist', async () => {
    const res = await client.register('no-such-token', asha);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });

  it('refuses registration on an invite-only test and points to the personal link', async () => {
    const test = readyTest({ accessMode: 'invite' });
    const res = await client.register(test.share_token, asha);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
    expect(res.body.error.message).toMatch(/personal link/i);
    expect(candidatesOf(test.id)).toEqual([]);
  });

  it('rejects a body without a name or with a malformed email, naming the fields', async () => {
    const test = readyTest();
    const res = await client.register(test.share_token, { name: '   ', email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(res.body.error.details.issues.map((i: { path: string }) => i.path).sort()).toEqual([
      'email',
      'name',
    ]);
    expect(candidatesOf(test.id)).toEqual([]);
  });

  describe('when the test is not open', () => {
    it('accepts registration before the window opens', async () => {
      const test = readyTest({ startsAt: h.clock.now() + HOUR });
      const res = await client.register(test.share_token, asha);
      expect(res.status).toBe(201);
      // ...but the candidate cannot start yet.
      const home = await client.home(res.body.inviteToken);
      expect(home.body.test.availability).toEqual({ open: false, reason: 'not_started_yet' });
    });

    it.each([
      ['not_published', { status: 'draft' }],
      ['closed', { status: 'closed' }],
      ['window_closed', { endsAt: -1 }],
    ] as const)('refuses with test_not_available (%s)', async (reason, options) => {
      const test = readyTest({
        ...options,
        ...('endsAt' in options ? { endsAt: h.clock.now() + options.endsAt } : {}),
      });
      const res = await client.register(test.share_token, asha);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('test_not_available');
      expect(res.body.error.details).toEqual({ reason });
      expect(candidatesOf(test.id)).toEqual([]);
    });
  });

  describe('access code', () => {
    it('refuses a wrong code and a missing code', async () => {
      const test = readyTest({ accessCode: 'Drive2026' });
      for (const body of [{ ...asha, accessCode: 'Drive2025' }, { ...asha, accessCode: '' }, asha]) {
        const res = await client.register(test.share_token, body);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('invalid_access_code');
      }
      expect(candidatesOf(test.id)).toEqual([]);
    });

    it('accepts the right code', async () => {
      const test = readyTest({ accessCode: 'Drive2026' });
      const res = await client.register(test.share_token, { ...asha, accessCode: 'Drive2026' });
      expect(res.status).toBe(201);
    });

    it('ignores capitalisation and surrounding spaces', async () => {
      const test = readyTest({ accessCode: 'Drive2026' });
      const res = await client.register(test.share_token, { ...asha, accessCode: '  dRIVE2026\t' });
      expect(res.status).toBe(201);
    });

    it('does not accept a code that only starts like the right one', async () => {
      const test = readyTest({ accessCode: 'Drive2026' });
      for (const accessCode of ['Drive', 'Drive20261', 'Drive 2026']) {
        const res = await client.register(test.share_token, { ...asha, accessCode });
        expect(res.body.error?.code).toBe('invalid_access_code');
      }
    });

    it('needs no code when the test has none, and ignores one that is sent', async () => {
      const test = readyTest();
      const res = await client.register(test.share_token, { ...asha, accessCode: 'whatever' });
      expect(res.status).toBe(201);
    });
  });

  describe('configured fields', () => {
    it('rejects an empty required field with the issue list of a validation error', async () => {
      const test = readyTest({
        settings: { candidateFields: { rollNumber: 'required', college: 'required', phone: 'required' } },
      });
      const res = await client.register(test.share_token, {
        ...asha,
        rollNumber: '   ',
        phone: '98400 12345',
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_error');
      expect(res.body.error.details).toEqual({
        issues: [
          { path: 'rollNumber', message: 'Roll number is required' },
          { path: 'college', message: 'College is required' },
        ],
      });
      expect(res.body.error.message).toBe('rollNumber: Roll number is required');
      expect(candidatesOf(test.id)).toEqual([]);
    });

    it('accepts the registration once every required field is filled', async () => {
      const test = readyTest({
        settings: { candidateFields: { rollNumber: 'required', branch: 'required' } },
      });
      const res = await client.register(test.share_token, { ...asha, rollNumber: '21CS042', branch: 'CSE' });
      expect(res.status).toBe(201);
      expect(candidatesOf(test.id)[0]).toMatchObject({ roll_number: '21CS042', branch: 'CSE' });
    });

    it('leaves an optional field empty when it is not sent', async () => {
      const test = readyTest({ settings: { candidateFields: { rollNumber: 'optional' } } });
      const res = await client.register(test.share_token, asha);
      expect(res.status).toBe(201);
      expect(candidatesOf(test.id)[0]).toMatchObject({ roll_number: '' });
    });

    it("stores a hidden field as '' even when the request carries a value", async () => {
      const test = readyTest({
        settings: { candidateFields: { rollNumber: 'hidden', college: 'hidden' } },
      });
      const res = await client.register(test.share_token, {
        ...asha,
        rollNumber: 'SNEAKY',
        college: 'Nowhere',
      });
      expect(res.status).toBe(201);
      expect(candidatesOf(test.id)[0]).toMatchObject({ roll_number: '', college: '' });
    });

    it('checks the access code before the fields, so the form is not probed without the code', async () => {
      const test = readyTest({
        accessCode: 'Drive2026',
        settings: { candidateFields: { rollNumber: 'required' } },
      });
      const res = await client.register(test.share_token, { ...asha, accessCode: 'nope' });
      expect(res.body.error.code).toBe('invalid_access_code');
    });
  });

  describe('an email that is already registered', () => {
    // The personal link is the credential, and anybody can type a classmate's email address.
    it('answers 409 and gives away neither the link nor a change of details before the test is started', async () => {
      const test = readyTest({
        settings: { candidateFields: { rollNumber: 'optional', college: 'optional' } },
      });
      const first = await client.register(test.share_token, {
        ...asha,
        rollNumber: '21CS042',
        college: 'NIT',
      });
      expect(first.status).toBe(201);

      const again = await client.register(test.share_token, {
        name: 'Somebody Else',
        email: 'ASHA@example.com',
        rollNumber: '21CS043',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('already_registered');
      expect(again.body.error.message).toContain('ask the organisers for your personal link');
      expect(JSON.stringify(again.body)).not.toContain(first.body.inviteToken);

      expect(candidatesOf(test.id)).toHaveLength(1);
      expect(candidatesOf(test.id)[0]).toMatchObject({
        name: 'Asha Rao',
        email: 'asha@example.com',
        roll_number: '21CS042',
        college: 'NIT',
        source: 'self',
        invite_token: first.body.inviteToken,
      });
    });

    it('does not hand out the link of a candidate the organisers added either', async () => {
      const test = readyTest({ settings: { candidateFields: { college: 'optional' } } });
      const invited = seedCandidate(h.ctx, test.id, {
        email: asha.email,
        name: 'A. Rao',
        college: 'Old College',
      });
      const res = await client.register(test.share_token, { ...asha, college: 'New College' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_registered');
      expect(JSON.stringify(res.body)).not.toContain(invited.invite_token);
      expect(candidatesOf(test.id)[0]).toMatchObject({
        name: 'A. Rao',
        college: 'Old College',
        source: 'invited',
        invite_token: invited.invite_token,
      });
    });

    it('still checks the access code and the required fields first', async () => {
      const test = readyTest({
        accessCode: 'Drive2026',
        settings: { candidateFields: { rollNumber: 'required' } },
      });
      const first = await client.register(test.share_token, {
        ...asha,
        accessCode: 'Drive2026',
        rollNumber: '1',
      });
      expect(first.status).toBe(201);
      const noCode = await client.register(test.share_token, { ...asha, rollNumber: '2' });
      expect(noCode.body.error.code).toBe('invalid_access_code');
      const noRoll = await client.register(test.share_token, { ...asha, accessCode: 'Drive2026' });
      expect(noRoll.body.error.code).toBe('validation_error');
      expect(candidatesOf(test.id)[0]).toMatchObject({ roll_number: '1' });
    });

    it('does not tell whether the test has been started', async () => {
      const test = readyTest();
      seedSampleQuestions(h.ctx, test.id);
      const waiting = await client.register(test.share_token, asha);
      const other = { name: 'Vikram Shah', email: 'vikram@example.com' };
      const started = await client.register(test.share_token, other);
      expect((await client.start(started.body.inviteToken)).status).toBe(201);

      const first = await client.register(test.share_token, asha);
      const second = await client.register(test.share_token, other);
      expect(first.status).toBe(409);
      expect(second.body).toEqual(first.body);
      expect(waiting.status).toBe(201);
    });

    it('answers 409 already_registered once the test has been started, and changes nothing', async () => {
      const test = readyTest();
      seedSampleQuestions(h.ctx, test.id);
      const first = await client.register(test.share_token, asha);
      expect((await client.start(first.body.inviteToken)).status).toBe(201);

      const again = await client.register(test.share_token, {
        name: 'Somebody Else',
        email: 'Asha@example.com',
      });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('already_registered');
      // Nothing in the refusal helps a stranger who only knows the email address into the attempt.
      expect(JSON.stringify(again.body)).not.toContain(first.body.inviteToken);
      expect(candidatesOf(test.id)).toHaveLength(1);
      expect(candidatesOf(test.id)[0]).toMatchObject({ name: 'Asha Rao' });
    });

    it('answers 409 for a submitted attempt as well', async () => {
      const test = readyTest();
      const candidate = seedCandidate(h.ctx, test.id, { email: asha.email });
      const { attempt } = seedAttempt(h.ctx, candidate);
      h.ctx.db
        .prepare("UPDATE attempts SET status = 'submitted', submit_reason = 'candidate' WHERE id = ?")
        .run(attempt.id);
      const res = await client.register(test.share_token, asha);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('already_registered');
    });

    it('is a different candidate in a different test', async () => {
      const one = readyTest();
      const two = readyTest();
      const first = await client.register(one.share_token, asha);
      const second = await client.register(two.share_token, asha);
      expect(second.status).toBe(201);
      expect(second.body.inviteToken).not.toBe(first.body.inviteToken);
    });
  });
});
