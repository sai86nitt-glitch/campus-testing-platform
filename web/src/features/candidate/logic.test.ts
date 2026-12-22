import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { formatDateTimeZone } from '../../lib/format';
import type { SystemCheckResult } from '../exam/engine';
import { candidateHome, NOW, publicTest, RELAXED, STRICT } from './fixtures';
import { forgetPersonalLink, recallPersonalLink, rememberPersonalLink, shareTokenOf } from './personalLink';
import { refetchWhenDue, untilHomeChange, untilWindowChange } from './refresh';
import { checkRegistration, EMPTY_REGISTRATION, registrationErrors } from './registration';
import { checkLines, checkSummary } from './systemCheck';
import { questionKinds, rulesOf, waitText, windowText } from './wording';

const MIN = 60_000;

describe('rules in plain words', () => {
  const text = (p: Partial<typeof STRICT>) =>
    rulesOf({ ...RELAXED, ...p })
      .map((rule) => `${rule.title}. ${rule.text}`)
      .join('\n');

  it('mentions only the rules that are on', () => {
    expect(rulesOf(RELAXED)).toEqual([]);
    expect(rulesOf({ ...RELAXED, blockCopyPaste: true }).map((r) => r.id)).toEqual(['clipboard']);
    expect(rulesOf(STRICT)).toHaveLength(6);
  });

  it('says how many violations end the test, and which ones count', () => {
    expect(text({ detectTabSwitch: true, maxViolations: 3 })).toContain('At violation 3');
    expect(text({ detectTabSwitch: true, maxViolations: 3 })).toContain(
      'Leaving the test window counts as a violation',
    );
    expect(text({ detectTabSwitch: true, maxViolations: 1 })).toContain('The first violation ends the test');
    expect(text({ detectTabSwitch: true, maxViolations: 0 })).toContain('do not end the test');
  });

  it('does not announce a limit when nothing can count towards it', () => {
    expect(text({ blockCopyPaste: true, desktopOnly: true, maxViolations: 5 })).not.toMatch(/violation/i);
  });
});

describe('wording', () => {
  it('names only the kinds of question the test has', () => {
    expect(questionKinds({ ...publicTest().questionCounts, mcq: 6, subjective: 1, coding: 2 })).toBe(
      '6 multiple choice, 1 written answer and 2 Python coding problems',
    );
    expect(questionKinds({ ...publicTest().questionCounts, mcq: 0, subjective: 0, coding: 1 })).toBe(
      '1 Python coding problem',
    );
  });

  it('describes a window with one or two ends', () => {
    expect(windowText({ startsAt: null, endsAt: null })).toBeNull();
    expect(windowText({ startsAt: NOW, endsAt: null })).toBe(`Opens on ${formatDateTimeZone(NOW)}`);
    expect(windowText({ startsAt: null, endsAt: NOW })).toBe(`Start before ${formatDateTimeZone(NOW)}`);
  });

  it.each([
    [-5, 'in less than a minute'],
    [59 * MIN, 'in 59 min'],
    [60 * MIN, 'in 1 h'],
    [185 * MIN, 'in 3 h 5 min'],
    [50 * 60 * MIN, 'in 2 days'],
  ])('waitText(%i) is "%s"', (ms, expected) => expect(waitText(ms)).toBe(expected));
});

describe('registration form', () => {
  const test = publicTest({
    candidateFields: { rollNumber: 'required', college: 'optional', branch: 'hidden', phone: 'hidden' },
    accessCodeRequired: true,
  });

  it('asks for the fields as configured', () => {
    const { errors } = checkRegistration({ ...EMPTY_REGISTRATION, name: '   ', email: 'asha@example' }, test);
    expect(Object.keys(errors).sort()).toEqual(['accessCode', 'email', 'name', 'rollNumber']);
  });

  it('sends trimmed values and never a hidden field', () => {
    const { errors, body } = checkRegistration(
      {
        name: ' Asha ',
        email: ' a@b.in ',
        rollNumber: ' 7 ',
        college: '',
        branch: 'x',
        phone: 'y',
        accessCode: ' K1 ',
      },
      test,
    );
    expect(errors).toEqual({});
    expect(body).toEqual({ name: 'Asha', email: 'a@b.in', rollNumber: '7', college: '', accessCode: 'K1' });
  });

  const error = (code: string, status: number, extra: object = {}) =>
    new ApiError({ code, status, message: `about ${code}`, ...extra });

  it('puts refusals at the field that caused them', () => {
    expect(registrationErrors(error('invalid_access_code', 403)).fields).toEqual({
      accessCode: 'about invalid_access_code',
    });
    expect(registrationErrors(error('already_registered', 409)).fields).toEqual({
      email: 'about already_registered',
    });
    const issues = [{ path: 'college', message: 'College is required' }];
    expect(registrationErrors(error('validation_error', 400, { details: { issues } }))).toEqual({
      fields: { college: 'College is required' },
      message: null,
    });
  });

  it('says when to try again after too many requests', () => {
    expect(registrationErrors(error('rate_limited', 429, { retryAfterMs: 7 * MIN })).message).toContain(
      'Try again in 7 min',
    );
  });
});

describe('system check lines', () => {
  const item = (id: string, status = 'pass', required = true) => ({
    id,
    label: id,
    status,
    required,
    message: status === 'pass' ? null : `${id} message`,
  });
  const result = (...items: object[]) =>
    ({ ok: true, clientInfo: {}, items }) as unknown as SystemCheckResult;

  it('leaves out requirements the test does not have', () => {
    const lines = checkLines(result(item('desktop', 'pass', false), item('storage', 'warning', false)), null);
    expect(lines.map((line) => [line.id, line.status])).toEqual([['storage', 'warning']]);
    expect(checkSummary(lines)).toContain('You can start the test');
  });

  it('does not claim a single screen in a browser that cannot tell', () => {
    const lines = checkLines(result(item('browser', 'fail'), item('single_monitor')), null);
    expect(lines[1]).toMatchObject({ id: 'single_monitor', status: 'skipped' });
  });

  it('reduces everything to one line on the wrong device', () => {
    const lines = checkLines(result(item('desktop', 'fail'), item('browser', 'fail')), { status: 'idle' });
    expect(lines.map((line) => line.id)).toEqual(['desktop']);
    expect(checkSummary(lines)).toContain('laptop or desktop');
  });

  it('reports a Python problem as a warning with the reason', () => {
    const lines = checkLines(result(item('desktop')), { status: 'warning', reason: 'No WebAssembly.' });
    expect(lines[1]).toMatchObject({ id: 'python', status: 'warning' });
    expect(lines[1]!.message).toContain('No WebAssembly.');
  });
});

describe('when a page asks the server again', () => {
  it('plans for the opening and for the end of the window', () => {
    const upcoming = publicTest({
      availability: { open: false, reason: 'not_started_yet' },
      startsAt: NOW + 10 * MIN,
    });
    expect(untilWindowChange(upcoming)).toBe(10 * MIN + 500);
    expect(untilWindowChange(publicTest({ endsAt: NOW + MIN }))).toBe(MIN + 500);
    expect(
      untilWindowChange(publicTest({ availability: { open: false, reason: 'closed' }, endsAt: NOW })),
    ).toBeNull();
  });

  it('follows a running attempt until it is submitted', () => {
    expect(untilHomeChange(candidateHome({ attemptState: 'in_progress', remainingMs: MIN }))).toBe(MIN + 500);
    expect(untilHomeChange(candidateHome({ attemptState: 'in_progress', remainingMs: 0 }))).toBe(5_000);
    expect(
      untilHomeChange(candidateHome({ attemptState: 'submitted', test: { endsAt: NOW + MIN } })),
    ).toBeNull();
  });

  it('retries soon after a failed refresh and never waits longer than a timer can', () => {
    const interval = refetchWhenDue((wait: number) => wait);
    const query = (data: number | undefined, status: string) =>
      ({ state: { data, status } }) as Parameters<typeof interval>[0];
    expect(interval(query(undefined, 'pending'))).toBe(false);
    expect(interval(query(60 * MIN, 'error'))).toBe(15_000);
    expect(interval(query(40 * 24 * 60 * MIN, 'success'))).toBe(6 * 60 * MIN);
  });
});

describe('remembered personal links', () => {
  it('finds, reverses and forgets the link of one share link', () => {
    rememberPersonalLink('share-a', 'invite-a');
    rememberPersonalLink('share-b', 'invite-b');
    expect(recallPersonalLink('share-a')).toBe('invite-a');
    expect(shareTokenOf('invite-b')).toBe('share-b');
    forgetPersonalLink('share-a');
    expect(recallPersonalLink('share-a')).toBeNull();
    expect(shareTokenOf('invite-a')).toBeNull();
    expect(recallPersonalLink('share-b')).toBe('invite-b');
  });
});
