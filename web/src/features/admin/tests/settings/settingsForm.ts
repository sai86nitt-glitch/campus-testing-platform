/**
 * The settings form as data: flat fields holding what is typed, their stored values, the check on save and
 * the smallest PATCH body for what changed.
 */
import { CANDIDATE_OPTIONAL_FIELDS } from '../../../../../../shared/constants';
import type { AccessMode, CandidateOptionalField, FieldMode } from '../../../../../../shared/constants';
import { proctoringSettingsSchema, testPatchSchema } from '../../../../../../shared/schemas';
import type { TestDetail, TestPatch } from '../../../../../../shared/types';
import { fromDateTimeInput, toDateTimeInput } from '../../../../lib/format';
import { validate, type FieldErrors } from '../../../../lib/forms';
import { parseDuration, parsePassPercent, parseWhole } from '../numbers';
import { PROCTORING_RULES, type ProctoringRule } from '../wording';

export type SettingsForm = {
  title: string;
  description: string;
  instructions: string;
  durationMinutes: string;
  passPercent: string;
  accessMode: AccessMode;
  accessCode: string;
  /** Values of datetime-local inputs, in the viewer's time zone. */
  startsAt: string;
  endsAt: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  maxViolations: string;
} & Record<CandidateOptionalField, FieldMode> &
  Record<ProctoringRule, boolean>;

export type SettingsKey = keyof SettingsForm;

/** For "Unsaved changes: …". */
export const SETTINGS_LABELS: Record<SettingsKey, string> = {
  title: 'title',
  description: 'description',
  instructions: 'instructions',
  durationMinutes: 'duration',
  passPercent: 'pass mark',
  accessMode: 'access',
  accessCode: 'access code',
  startsAt: 'first moment to start',
  endsAt: 'last moment to start',
  shuffleQuestions: 'question order',
  shuffleOptions: 'option order',
  rollNumber: 'roll number field',
  college: 'college field',
  branch: 'branch field',
  phone: 'phone field',
  detectTabSwitch: 'leaving the test',
  requireFullscreen: 'fullscreen',
  blockMultipleMonitors: 'one screen only',
  blockCopyPaste: 'copy and paste',
  desktopOnly: 'computers only',
  maxViolations: 'violation limit',
};

export const MAX_VIOLATION_LIMIT = proctoringSettingsSchema.shape.maxViolations.maxValue ?? Infinity;

export function toForm(test: TestDetail): SettingsForm {
  const { settings } = test;
  return {
    title: test.title,
    description: test.description,
    instructions: test.instructions,
    durationMinutes: String(test.durationMinutes),
    passPercent: test.passPercent === null ? '' : String(test.passPercent),
    accessMode: test.accessMode,
    accessCode: test.accessCode ?? '',
    startsAt: toDateTimeInput(test.startsAt),
    endsAt: toDateTimeInput(test.endsAt),
    shuffleQuestions: settings.shuffleQuestions,
    shuffleOptions: settings.shuffleOptions,
    rollNumber: settings.candidateFields.rollNumber,
    college: settings.candidateFields.college,
    branch: settings.candidateFields.branch,
    phone: settings.candidateFields.phone,
    detectTabSwitch: settings.proctoring.detectTabSwitch,
    requireFullscreen: settings.proctoring.requireFullscreen,
    blockMultipleMonitors: settings.proctoring.blockMultipleMonitors,
    blockCopyPaste: settings.proctoring.blockCopyPaste,
    desktopOnly: settings.proctoring.desktopOnly,
    maxViolations: String(settings.proctoring.maxViolations),
  };
}

export function changedKeys(form: SettingsForm, stored: SettingsForm): SettingsKey[] {
  return (Object.keys(stored) as SettingsKey[]).filter((key) => form[key] !== stored[key]);
}

type Checked = { ok: true; patch: TestPatch } | { ok: false; errors: FieldErrors };

/**
 * Checks what changed and builds the PATCH body from it. Fields nobody touched are left out, so a save
 * cannot undo what a colleague changed in the meantime, and a stored window keeps its seconds.
 */
export function buildPatch(
  form: SettingsForm,
  changed: readonly SettingsKey[],
  test: Pick<TestDetail, 'startsAt' | 'endsAt'>,
): Checked {
  const has = (key: SettingsKey) => changed.includes(key);
  const errors: FieldErrors = {};
  const patch: TestPatch = {};

  if (has('title')) {
    if (form.title.trim()) patch.title = form.title;
    else errors.title = 'Enter a title';
  }
  if (has('description')) patch.description = form.description;
  if (has('instructions')) patch.instructions = form.instructions;
  if (has('durationMinutes')) {
    const parsed = parseDuration(form.durationMinutes);
    if (parsed.ok) patch.durationMinutes = parsed.value;
    else errors.durationMinutes = parsed.error;
  }
  if (has('passPercent')) {
    const parsed = parsePassPercent(form.passPercent);
    if (parsed.ok) patch.passPercent = parsed.value;
    else errors.passPercent = parsed.error;
  }
  if (has('accessMode')) patch.accessMode = form.accessMode;
  if (has('accessCode')) patch.accessCode = form.accessCode;

  const startsAt = has('startsAt') ? fromDateTimeInput(form.startsAt) : test.startsAt;
  const endsAt = has('endsAt') ? fromDateTimeInput(form.endsAt) : test.endsAt;
  if (has('startsAt')) patch.startsAt = startsAt;
  if (has('endsAt')) patch.endsAt = endsAt;
  if ((has('startsAt') || has('endsAt')) && startsAt !== null && endsAt !== null && endsAt <= startsAt) {
    errors.endsAt = 'The last moment to start must be after the first';
  }

  const maxViolations = parseWhole(
    form.maxViolations,
    0,
    MAX_VIOLATION_LIMIT,
    `Enter a whole number from 0 to ${MAX_VIOLATION_LIMIT}. 0 means record only.`,
  );
  if (!maxViolations.ok) errors.maxViolations = maxViolations.error;

  const settingsKeys: SettingsKey[] = [
    'shuffleQuestions',
    'shuffleOptions',
    'maxViolations',
    ...CANDIDATE_OPTIONAL_FIELDS,
    ...PROCTORING_RULES.map(({ rule }) => rule),
  ];
  if (maxViolations.ok && settingsKeys.some(has)) {
    // The API replaces the whole settings object, so it always gets a complete one.
    patch.settings = {
      shuffleQuestions: form.shuffleQuestions,
      shuffleOptions: form.shuffleOptions,
      candidateFields: {
        rollNumber: form.rollNumber,
        college: form.college,
        branch: form.branch,
        phone: form.phone,
      },
      proctoring: {
        detectTabSwitch: form.detectTabSwitch,
        requireFullscreen: form.requireFullscreen,
        blockMultipleMonitors: form.blockMultipleMonitors,
        blockCopyPaste: form.blockCopyPaste,
        desktopOnly: form.desktopOnly,
        maxViolations: maxViolations.value,
      },
    };
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  // Catches whatever the checks above do not word themselves, with the server's own rules.
  const checked = validate(testPatchSchema, patch);
  return checked.ok ? { ok: true, patch } : { ok: false, errors: toFormErrors(checked.errors) };
}

/** `settings.proctoring.maxViolations` → `maxViolations`: every leaf of the settings is a form field. */
export function toFormErrors(errors: FieldErrors): FieldErrors {
  return Object.fromEntries(
    Object.entries(errors).map(([path, message]) => [
      path.startsWith('settings.') ? path.slice(path.lastIndexOf('.') + 1) : path,
      message,
    ]),
  );
}
