import { describe, expect, it } from 'vitest';
import { testDetail } from '../testData';
import { buildPatch, changedKeys, toForm, toFormErrors, type SettingsForm } from './settingsForm';

const stored = testDetail({ accessCode: 'TIGER', passPercent: 40 });

function patchFor(edits: Partial<SettingsForm>, test = stored) {
  const base = toForm(test);
  const form = { ...base, ...edits };
  return buildPatch(form, changedKeys(form, base), test);
}
const errorsFor = (edits: Partial<SettingsForm>, test = stored) => {
  const result = patchFor(edits, test);
  return result.ok ? {} : result.errors;
};

describe('buildPatch', () => {
  it('sends only what changed', () => {
    expect(patchFor({ title: 'New name', durationMinutes: '90' })).toEqual({
      ok: true,
      patch: { title: 'New name', durationMinutes: 90 },
    });
  });

  it('sends the complete settings object when one rule changes, because the API replaces it', () => {
    expect(patchFor({ requireFullscreen: false, phone: 'required', maxViolations: '3' })).toEqual({
      ok: true,
      patch: {
        settings: {
          ...stored.settings,
          candidateFields: { ...stored.settings.candidateFields, phone: 'required' },
          proctoring: { ...stored.settings.proctoring, requireFullscreen: false, maxViolations: 3 },
        },
      },
    });
  });

  it('clears the pass mark and the window with null', () => {
    const start = new Date(2027, 0, 5, 10).getTime();
    const test = testDetail({ passPercent: 40, startsAt: start });
    expect(patchFor({ passPercent: '', startsAt: '' }, test)).toEqual({
      ok: true,
      patch: { passPercent: null, startsAt: null },
    });
  });

  it('reads dates in the time zone of the viewer', () => {
    expect(patchFor({ startsAt: '2027-01-05T10:00' })).toEqual({
      ok: true,
      patch: { startsAt: new Date(2027, 0, 5, 10, 0).getTime() },
    });
  });

  it('checks one end of the window against the stored other end', () => {
    const test = testDetail({ startsAt: new Date(2027, 0, 5, 10).getTime() });
    expect(errorsFor({ endsAt: '2027-01-05T10:00' }, test)).toHaveProperty('endsAt');
    expect(errorsFor({ endsAt: '2027-01-05T10:01' }, test)).toEqual({});
  });

  it.each([
    [{ title: '   ' }, 'title'],
    [{ durationMinutes: '' }, 'durationMinutes'],
    [{ durationMinutes: '0' }, 'durationMinutes'],
    [{ durationMinutes: '601' }, 'durationMinutes'],
    [{ durationMinutes: '45.5' }, 'durationMinutes'],
    [{ passPercent: '101' }, 'passPercent'],
    [{ passPercent: '-1' }, 'passPercent'],
    [{ maxViolations: '' }, 'maxViolations'],
    [{ maxViolations: '101' }, 'maxViolations'],
  ] satisfies [Partial<SettingsForm>, string][])('refuses %j at the field', (edits, field) => {
    expect(Object.keys(errorsFor(edits))).toEqual([field]);
  });
});

it('puts the server’s nested paths at the flat fields of the form', () => {
  expect(toFormErrors({ 'settings.proctoring.maxViolations': 'Too big', endsAt: 'Too early' })).toEqual({
    maxViolations: 'Too big',
    endsAt: 'Too early',
  });
});
