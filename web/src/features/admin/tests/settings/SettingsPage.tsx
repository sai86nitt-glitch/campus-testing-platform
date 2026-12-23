import { useEffect, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  CANDIDATE_FIELD_LABELS,
  CANDIDATE_OPTIONAL_FIELDS,
  FIELD_MODES,
  LIMITS,
  type FieldMode,
} from '../../../../../../shared/constants';
import type { TestDetail, TestPatch } from '../../../../../../shared/types';
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  RadioGroup,
  Switch,
  Textarea,
  useToast,
} from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatNumber, fromDateTimeInput, plural } from '../../../../lib/format';
import { apiFieldErrors, errorMessage, focusFirstInvalid, type FieldErrors } from '../../../../lib/forms';
import { DeleteTestDialog, useDuplicateTest } from '../testActions';
import { useStoreTest } from '../useStoreTest';
import { countsViolations, joinWords, PROCTORING_RULES } from '../wording';
import { InstructionsField } from './InstructionsField';
import {
  buildPatch,
  changedKeys,
  SETTINGS_LABELS,
  toForm,
  toFormErrors,
  type SettingsForm,
  type SettingsKey,
} from './settingsForm';
import { useUnsavedChanges } from './useUnsavedChanges';

const FORM_ID = 'test-settings';

const SECTIONS = [
  ['basics', 'Basics'],
  ['access', 'Access'],
  ['registration', 'Registration form'],
  ['order', 'Question order'],
  ['proctoring', 'Proctoring'],
  ['danger', 'Duplicate or delete'],
] as const;

const FIELD_MODE_LABELS: Record<FieldMode, string> = {
  hidden: 'Hidden',
  optional: 'Optional',
  required: 'Required',
};

export function SettingsPage({ test }: { test: TestDetail }) {
  const storeTest = useStoreTest();
  const toast = useToast();
  const formElement = useRef<HTMLFormElement>(null);
  const saveBar = useRef<HTMLDivElement>(null);
  // Only what was typed is kept here, on top of the stored values: when the test is refreshed in the
  // background, untouched fields follow it and edits stay.
  const [edits, setEdits] = useState<Partial<SettingsForm>>({});
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const stored = toForm(test);
  const form: SettingsForm = { ...stored, ...edits };
  const changed = changedKeys(form, stored);
  const dirty = changed.length > 0;
  const allowLeaving = useUnsavedChanges(dirty);
  useScrollToHash();

  const set = <K extends SettingsKey>(key: K, value: SettingsForm[K]) => {
    setEdits((previous) => ({ ...previous, [key]: value }));
    setErrors(({ [key]: _fixed, ...rest }) => rest);
  };

  // An edit that matches the stored value (saved, or typed back) is no edit: left in place, it would turn
  // into an unsaved change when a colleague changes that setting.
  useEffect(() => {
    const now = toForm(test);
    setEdits((previous) => {
      const kept = Object.entries(previous).filter(([key, value]) => value !== now[key as SettingsKey]);
      return kept.length === Object.keys(previous).length ? previous : Object.fromEntries(kept);
    });
  }, [test]);

  const save = useMutation({
    mutationFn: ({ patch }: { patch: TestPatch; submitted: SettingsForm }) =>
      api('PATCH /api/admin/tests/:id', { params: { id: test.id }, body: patch }),
    onSuccess: ({ test: updated }, { submitted }) => {
      // The bar with the focused button is about to disappear; keep keyboard users on the page.
      if (saveBar.current?.contains(document.activeElement)) formElement.current?.focus();
      storeTest(updated);
      // The API trims texts, so show what it stored. Anything typed while the request ran stays an edit.
      const saved = toForm(updated);
      setEdits((previous) =>
        Object.fromEntries(
          Object.entries(previous).map(([key, value]) =>
            value === submitted[key as SettingsKey] ? [key, saved[key as SettingsKey]] : [key, value],
          ),
        ),
      );
      toast.success('Settings saved');
    },
    onError: (error) => {
      const atFields = toFormErrors(apiFieldErrors(error));
      const unplaced = Object.keys(atFields).filter((key) => !(key in stored));
      setErrors(atFields);
      setFormError(
        Object.keys(atFields).length === 0
          ? errorMessage(error)
          : unplaced.map((key) => atFields[key]).join(' ') || null,
      );
      focusFirstInvalid(formElement.current);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty) return;
    const checked = buildPatch(form, changed, test);
    const found = { ...(checked.ok ? {} : checked.errors), ...incompleteInputs(formElement.current) };
    setErrors(found);
    setFormError(null);
    if (checked.ok && Object.keys(found).length === 0) save.mutate({ patch: checked.patch, submitted: form });
    else focusFirstInvalid(formElement.current);
  };

  const discard = () => {
    if (saveBar.current?.contains(document.activeElement)) formElement.current?.focus();
    setEdits({});
    setErrors({});
    setFormError(null);
    // A half-typed date is an empty value to React, so it does not clear the box itself.
    for (const input of badInputs(formElement.current)) input.value = '';
  };

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[11rem_minmax(0,48rem)]">
      <nav aria-label="Settings sections" className="sticky top-22 hidden lg:block">
        <ul className="space-y-0.5">
          {SECTIONS.map(([id, label]) => (
            <li key={id}>
              <Link
                to={`#${id}`}
                replace
                className="block rounded-md px-3 py-1.5 text-ink-secondary hover:bg-subtle hover:text-ink"
              >
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="min-w-0 space-y-6">
        {test.hasAttempts && <AfterStartNotice test={test} />}
        <form
          id={FORM_ID}
          ref={formElement}
          noValidate
          tabIndex={-1}
          aria-label="Test settings"
          onSubmit={submit}
          className="space-y-6 outline-none"
        >
          <Section id="basics" title="Basics">
            <Field label="Title" hint="Candidates see this name." error={errors.title} required>
              <Input
                name="title"
                autoComplete="off"
                maxLength={LIMITS.titleMaxChars}
                value={form.title}
                onChange={(event) => set('title', event.target.value)}
              />
            </Field>
            <Field
              label="Description"
              optional
              hint="Shown on the page where candidates register. One or two sentences about the test."
              error={errors.description}
            >
              <Textarea
                name="description"
                autoGrow
                rows={2}
                maxRows={10}
                maxLength={LIMITS.descriptionMaxChars}
                value={form.description}
                onChange={(event) => set('description', event.target.value)}
              />
            </Field>
            <InstructionsField
              value={form.instructions}
              onChange={(value) => set('instructions', value)}
              error={errors.instructions}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Duration in minutes"
                hint={
                  test.hasAttempts
                    ? 'A change applies to candidates who start from now on. For anyone already in the test, use Extend time on the Results tab.'
                    : 'Every candidate gets this long, counted from the moment they start.'
                }
                error={errors.durationMinutes}
                required
              >
                <Input
                  name="durationMinutes"
                  type="number"
                  inputMode="numeric"
                  min={LIMITS.minDurationMinutes}
                  max={LIMITS.maxDurationMinutes}
                  suffix="minutes"
                  value={form.durationMinutes}
                  onChange={(event) => set('durationMinutes', event.target.value)}
                />
              </Field>
              <Field
                label="Pass mark"
                optional
                hint={
                  test.hasAttempts
                    ? 'Percent of the total marks. A change applies at once to every result, including submitted ones.'
                    : 'Percent of the total marks. Results then show who passed. Candidates never see it.'
                }
                error={errors.passPercent}
              >
                <Input
                  name="passPercent"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  suffix="%"
                  value={form.passPercent}
                  onChange={(event) => set('passPercent', event.target.value)}
                />
              </Field>
            </div>
          </Section>

          <AccessSection test={test} form={form} set={set} errors={errors} />

          <Section
            id="registration"
            title="Registration form"
            description={
              form.accessMode === 'open'
                ? 'What candidates fill in when they open the share link. Name and email are always required.'
                : 'Used only when the test has an open link. Candidates you add yourself do not see this form.'
            }
          >
            <div className="divide-y divide-line">
              {CANDIDATE_OPTIONAL_FIELDS.map((field) => (
                <div
                  key={field}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3 first:pt-0 last:pb-0"
                >
                  {/* The radio group is named by the same words; this copy is for the eye. */}
                  <span aria-hidden className="font-medium">
                    {CANDIDATE_FIELD_LABELS[field]}
                  </span>
                  <RadioGroup
                    label={CANDIDATE_FIELD_LABELS[field]}
                    hideLabel
                    orientation="horizontal"
                    options={FIELD_MODES.map((mode) => ({ value: mode, label: FIELD_MODE_LABELS[mode] }))}
                    value={form[field]}
                    onValueChange={(mode) => set(field, mode)}
                    error={errors[field]}
                  />
                </div>
              ))}
            </div>
          </Section>

          <Section
            id="order"
            title="Question order"
            description={
              test.hasAttempts
                ? 'Each candidate’s order is fixed when they start, so a change only affects candidates who start later.'
                : undefined
            }
          >
            <Switch
              checked={form.shuffleQuestions}
              onCheckedChange={(on) => set('shuffleQuestions', on)}
              label="Shuffle questions"
              hint="Each candidate gets the questions in a different order. Sections stay together and keep their order."
            />
            <Switch
              checked={form.shuffleOptions}
              onCheckedChange={(on) => set('shuffleOptions', on)}
              label="Shuffle answer options"
              hint="Each candidate sees the options of multiple-choice questions in a different order. Avoid it if options refer to each other, such as “Both A and B”."
            />
          </Section>

          <ProctoringSection test={test} form={form} set={set} errors={errors} />
        </form>

        <DangerSection test={test} dirty={dirty} onDeleted={allowLeaving} />

        <SaveBar
          ref={saveBar}
          changed={changed}
          error={formError}
          hasFieldErrors={Object.keys(errors).length > 0}
          saving={save.isPending}
          onDiscard={discard}
        />
      </div>
    </div>
  );
}

type SetField = <K extends SettingsKey>(key: K, value: SettingsForm[K]) => void;

interface SectionProps {
  test: TestDetail;
  form: SettingsForm;
  set: SetField;
  errors: FieldErrors;
}

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    // The margin keeps the heading clear of the bar at the top of the page when a link jumps here.
    <div id={id} className="scroll-mt-22">
      <Card title={title} description={description}>
        <div className="space-y-5">{children}</div>
      </Card>
    </div>
  );
}

function AfterStartNotice({ test }: { test: TestDetail }) {
  return (
    <Alert
      tone="info"
      title={`${plural(test.startedCount, 'candidate has', 'candidates have')} already started this test`}
    >
      You can still change every setting. Where a change treats those candidates differently, the setting says
      so. Questions can be corrected, but not added or deleted.
    </Alert>
  );
}

// ───────────────────────────── access ─────────────────────────────

function AccessSection({ test, form, set, errors }: SectionProps) {
  const endsAt = fromDateTimeInput(form.endsAt);
  const closesOpenLink = test.accessMode === 'open' && form.accessMode === 'invite';
  return (
    <Section id="access" title="Access">
      <RadioGroup
        label="Who can take the test"
        variant="cards"
        value={form.accessMode}
        onValueChange={(mode) => set('accessMode', mode)}
        error={errors.accessMode}
        options={[
          {
            value: 'open',
            label: 'Open link',
            hint: 'Anyone with the share link can register. You can protect it with an access code.',
          },
          {
            value: 'invite',
            label: 'Invite-only',
            hint: 'Only candidates you add can take the test, each with a personal link.',
          },
        ]}
      />
      {closesOpenLink && (
        <Alert tone="warning">
          After saving, the share link no longer registers anyone.{' '}
          {test.candidateCount > 0 &&
            `The ${plural(test.candidateCount, 'candidate')} already on the list can still use their personal links.`}
        </Alert>
      )}
      {form.accessMode === 'open' && (
        <Field
          label="Access code"
          optional
          hint="Candidates type it to register, for example a word you announce in the room. Capital letters do not matter. Leave it empty to let in anyone with the link."
          error={errors.accessCode}
        >
          <Input
            name="accessCode"
            autoComplete="off"
            spellCheck={false}
            maxLength={LIMITS.accessCodeMaxChars}
            className="max-w-72"
            value={form.accessCode}
            onChange={(event) => set('accessCode', event.target.value)}
          />
        </Field>
      )}
      <div role="group" aria-labelledby="window-heading">
        <h3 id="window-heading" className="font-medium">
          Start window
        </h3>
        <p className="mt-0.5 mb-3 text-[13px] text-ink-muted">
          Candidates can only start between these times. Whoever starts in time gets the full duration, even
          past the end. Times are in your time zone: {timeZoneName()}.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First moment to start" optional error={errors.startsAt}>
            <Input
              name="startsAt"
              type="datetime-local"
              value={form.startsAt}
              onChange={(event) => set('startsAt', event.target.value)}
            />
          </Field>
          <Field label="Last moment to start" optional error={errors.endsAt}>
            <Input
              name="endsAt"
              type="datetime-local"
              value={form.endsAt}
              onChange={(event) => set('endsAt', event.target.value)}
            />
          </Field>
        </div>
        {endsAt !== null && endsAt < Date.now() && !errors.endsAt && (
          <Alert tone="warning" className="mt-3">
            The last moment to start is in the past, so nobody can start the test.
          </Alert>
        )}
      </div>
    </Section>
  );
}

// ───────────────────────────── proctoring ─────────────────────────────

function ProctoringSection({ test, form, set, errors }: SectionProps) {
  const limit = Number(form.maxViolations);
  const { maxViolations: storedLimit } = test.settings.proctoring;
  const counts = countsViolations({ ...form, maxViolations: 0 });
  // The server compares every running attempt with the current limit at its next contact.
  const stricter = limit > 0 && (storedLimit === 0 || limit < storedLimit);
  return (
    <Section
      id="proctoring"
      title="Proctoring"
      description="These rules record what the browser can see and show it in the results. They support an invigilator; they do not replace one."
    >
      {test.inProgressCount > 0 && (
        <Alert tone="info">
          {plural(test.inProgressCount, 'candidate is', 'candidates are')} taking the test now. For them, a
          rule you switch on or off only takes full effect after they reload the page. A new violation limit
          applies within seconds.
        </Alert>
      )}
      <div className="divide-y divide-line">
        {PROCTORING_RULES.map(({ rule, label, effect, limit: blindSpot }) => (
          <Switch
            key={rule}
            className="py-4 first:pt-0"
            checked={form[rule]}
            onCheckedChange={(on) => set(rule, on)}
            label={label}
            hint={
              <>
                {effect} <span className="mt-1 block">{blindSpot}</span>
              </>
            }
          />
        ))}
        <div className="pt-4">
          <Field
            label="Violation limit"
            hint={
              counts
                ? 'The test is submitted automatically when a candidate reaches this many violations. 0 means record only: violations appear in the results, and the test goes on.'
                : 'None of the rules that are on count violations, so this limit has no effect.'
            }
            error={errors.maxViolations}
            required
          >
            <Input
              name="maxViolations"
              type="number"
              inputMode="numeric"
              min={0}
              suffix="violations"
              className="w-44"
              value={form.maxViolations}
              onChange={(event) => set('maxViolations', event.target.value)}
            />
          </Field>
          {test.inProgressCount > 0 && stricter && (
            <Alert tone="warning" className="mt-3">
              After saving, anyone taking the test who already has {plural(limit, 'violation')} or more is
              submitted automatically.
            </Alert>
          )}
        </div>
      </div>
    </Section>
  );
}

// ───────────────────────────── duplicate and delete ─────────────────────────────

function DangerSection({
  test,
  dirty,
  onDeleted,
}: {
  test: TestDetail;
  dirty: boolean;
  onDeleted: () => void;
}) {
  const navigate = useNavigate();
  const duplicate = useDuplicateTest();
  const [deleting, setDeleting] = useState(false);
  return (
    <Section id="danger" title="Duplicate or delete">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 className="font-medium">Duplicate this test</h3>
          <p className="mt-0.5 text-[13px] text-ink-muted">
            Makes a new draft with the same questions and settings, a new share link and no candidates.
            {dirty && ' Changes you have not saved are not copied.'}
          </p>
        </div>
        <Button icon={Copy} loading={duplicate.isPending} onClick={() => duplicate.mutate(test)}>
          Duplicate test
        </Button>
      </div>
      <div className="flex items-start justify-between gap-6 border-t border-line pt-5">
        <div>
          <h3 className="font-medium">Delete this test</h3>
          <p className="mt-0.5 text-[13px] text-ink-muted">
            Removes the test for good, with its {plural(test.questionCounts.total, 'question')},{' '}
            {plural(test.candidateCount, 'candidate')} and {plural(test.startedCount, 'attempt')}. To only
            stop new candidates from starting, close the test instead.
          </p>
        </div>
        <Button variant="danger" icon={Trash2} onClick={() => setDeleting(true)}>
          Delete test
        </Button>
      </div>
      {deleting && (
        <DeleteTestDialog
          test={test}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            onDeleted();
            return navigate('/admin');
          }}
        />
      )}
    </Section>
  );
}

// ───────────────────────────── saving ─────────────────────────────

function SaveBar({
  ref,
  changed,
  error,
  hasFieldErrors,
  saving,
  onDiscard,
}: {
  ref: Ref<HTMLDivElement>;
  changed: SettingsKey[];
  error: string | null;
  hasFieldErrors: boolean;
  saving: boolean;
  onDiscard: () => void;
}) {
  const names = changed.slice(0, 3).map((key) => SETTINGS_LABELS[key]);
  if (changed.length > 3) names.push(`${formatNumber(changed.length - 3)} more`);
  return (
    // Keeps its place while empty, so the page does not jump when the bar appears.
    <div ref={ref} className="sticky bottom-0 z-20 -mt-2 h-20">
      {changed.length > 0 && (
        <div className="absolute inset-x-0 bottom-4 rounded-lg border border-line-strong bg-surface px-4 py-3 shadow-popover">
          {error && (
            <Alert tone="danger" className="mb-3" title="The settings were not saved">
              {error}
            </Alert>
          )}
          <div className="flex items-center gap-2">
            <p role="status" className="mr-auto min-w-0 truncate">
              {hasFieldErrors ? (
                <span className="font-medium text-danger-ink">
                  Correct the marked fields, then save again.
                </span>
              ) : (
                <>
                  <span className="font-medium">Unsaved changes:</span>{' '}
                  <span className="text-ink-secondary">{joinWords(names)}</span>
                </>
              )}
            </p>
            <Button onClick={onDiscard} disabled={saving}>
              Discard
            </Button>
            <Button type="submit" form={FORM_ID} variant="primary" loading={saving}>
              Save changes
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A half-typed date, or letters in a number box, reach React as an empty value. Saving that would clear the
 * field without a word, so ask the inputs themselves.
 */
function incompleteInputs(form: HTMLFormElement | null): FieldErrors {
  return Object.fromEntries(
    badInputs(form).map((input) => [
      input.name,
      input.type === 'datetime-local'
        ? 'Enter the complete date and time, or clear the field'
        : 'Enter a number',
    ]),
  );
}

const badInputs = (form: HTMLFormElement | null) =>
  [...(form?.querySelectorAll('input') ?? [])].filter((input) => input.validity.badInput);

/** "India Standard Time". The IANA name would do, but Chrome still calls that zone "Asia/Calcutta". */
function timeZoneName(): string {
  const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: 'longGeneric' }).formatToParts();
  return parts.find((part) => part.type === 'timeZoneName')?.value ?? 'local time';
}

/** Links from other tabs point at a section; it exists only once the test has loaded. */
function useScrollToHash() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);
}
