import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  LIMITS,
  PYTHON,
  QUESTION_TYPES,
  type Difficulty,
  type QuestionType,
} from '../../../../../../shared/constants';
import type { Question, QuestionInput } from '../../../../../../shared/types';
import { Alert, Button, Dialog, Field, Input, Select, Textarea, useConfirm } from '../../../../components/ui';
import { api, isApiError } from '../../../../lib/api';
import { focusFirstInvalid, splitApiError, type FieldErrors } from '../../../../lib/forms';
import { formatBytes } from '../../../../lib/format';
import { useCurrentAdmin } from '../../../../lib/session';
import { CodingFields } from './CodingFields';
import { useRefreshTest } from './data';
import { clearDraft, saveDraft, type QuestionDraft } from './draft';
import { lengthNote, MARKDOWN_HINT, MarkdownField } from './MarkdownField';
import { McqFields } from './McqFields';
import {
  checkForm,
  DIFFICULTY_OPTIONS,
  emptyForm,
  FORM_FIELDS,
  formFromQuestion,
  sameForm,
  saveWarnings,
  TYPE_LABELS,
  type QuestionForm,
} from './model';
import { useUnsavedGuard } from './useUnsavedGuard';

const DRAFT_DELAY_MS = 800;
const TYPE_OPTIONS = QUESTION_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] }));

/** What the type-specific part of a question is called, for the note about changing the type. */
const TYPE_CONTENT: Record<QuestionType, string> = {
  mcq: 'options, answer key and negative marks',
  subjective: 'word limit and model answer',
  coding: 'code and test cases',
};

export interface QuestionEditorProps {
  testId: number;
  /** Null for a new question. */
  question: Question | null;
  /** Position in the list, for the title. */
  number: number;
  /** Type of a new question. */
  newType: QuestionType;
  /** Continue with this instead of the saved question. */
  draft?: QuestionDraft | null;
  /** Section names used in the test, as suggestions. */
  sections: string[];
  hasAttempts: boolean;
  published: boolean;
  onSaved: (question: Question, input: QuestionInput, addAnother: boolean) => void;
  onClose: () => void;
}

export function QuestionEditor({
  testId,
  question,
  number,
  newType,
  draft,
  sections,
  hasAttempts,
  published,
  onSaved,
  onClose,
}: QuestionEditorProps) {
  const sectionListId = useId();
  const confirm = useConfirm();
  const refresh = useRefreshTest();
  const { admin } = useCurrentAdmin();
  const top = useRef<HTMLDivElement>(null);

  const [initial, setInitial] = useState<QuestionForm>(() =>
    question ? formFromQuestion(question) : emptyForm(newType),
  );
  const [form, setForm] = useState<QuestionForm>(() => draft?.form ?? initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  /** Counts the questions added in a row; a new number starts with fresh editors and scroll position. */
  const [round, setRound] = useState(0);

  const dirty = useMemo(() => !sameForm(form, initial), [form, initial]);
  const update = useCallback(
    (change: Partial<QuestionForm> | ((form: QuestionForm) => Partial<QuestionForm>)) =>
      setForm((old) => ({ ...old, ...(typeof change === 'function' ? change(old) : change) })),
    [],
  );

  // ── The copy that survives an expired session or a crash (see draft.ts) ──
  const latest = useRef({ dirty, form });
  /** Saved or discarded on purpose: nothing to keep. */
  const settled = useRef(false);
  useEffect(() => {
    latest.current = { dirty, form };
  });
  const questionId = question?.id ?? null;
  const storeDraft = useCallback(() => {
    const { dirty: isDirty, form: current } = latest.current;
    if (isDirty && !settled.current)
      saveDraft(admin.id, testId, { questionId, form: current, savedAt: Date.now() });
  }, [admin.id, testId, questionId]);
  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(storeDraft, DRAFT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [form, dirty, storeDraft]);
  // Expired sessions remove the whole page at once; what was typed in the last moment is saved here.
  useEffect(() => storeDraft, [storeDraft]);

  const finish = () => {
    settled.current = true;
    clearDraft(admin.id, testId);
  };

  useEffect(() => {
    settled.current = false;
    if (round > 0) top.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, [round]);

  const save = useMutation({
    mutationFn: async ({ input }: { input: QuestionInput; addAnother: boolean }) =>
      question
        ? (await api('PUT /api/admin/questions/:id', { params: { id: question.id }, body: input })).question
        : (await api('POST /api/admin/tests/:id/questions', { params: { id: testId }, body: input }))
            .question,
    onSuccess: (saved, { input, addAnother }) => {
      finish();
      onSaved(saved, input, addAnother);
      if (!addAnother) {
        onClose();
        return;
      }
      const next: QuestionForm = {
        ...emptyForm(form.type),
        section: form.section,
        difficulty: form.difficulty,
        marks: form.marks,
        negativeMarks: form.negativeMarks,
      };
      setInitial(next);
      setForm(next);
      setRound((n) => n + 1);
    },
    onError: (error) => {
      if (isApiError(error, 'has_attempts', 'not_found')) refresh();
      if (isApiError(error, 'payload_too_large')) {
        setFormError(
          `This question is larger than the ${formatBytes(LIMITS.jsonBodyMaxBytes)} the server accepts at once. Shorten the longest test cases.`,
        );
      } else if (question && isApiError(error, 'not_found')) {
        setFormError(
          'This question no longer exists: another admin deleted it. Copy what you need before you close this window.',
        );
      } else {
        const split = splitApiError(error, FORM_FIELDS[form.type]);
        setErrors(split.fields);
        setFormError(split.message);
        if (split.message === null) focusFirstInvalid(top.current?.closest('form') ?? null);
      }
      top.current?.scrollIntoView({ block: 'nearest' });
    },
  });

  const submit = async (addAnother: boolean) => {
    if (save.isPending) return;
    const checked = checkForm(form);
    setErrors(checked.errors);
    setFormError(null);
    if (!checked.ok) {
      const own = FORM_FIELDS[form.type];
      const rest = Object.entries(checked.errors).filter(
        ([path]) => !own.some((f) => path === f || path.startsWith(`${f}.`)),
      );
      if (rest.length > 0) setFormError(rest.map(([, message]) => message).join('. '));
      focusFirstInvalid(top.current?.closest('form') ?? null);
      return;
    }
    const warnings = saveWarnings(form, initial, published);
    if (
      warnings.length > 0 &&
      !(await confirm({
        title: 'Save this question as it is?',
        message: warnings.map((warning) => (
          <p key={warning} className="not-first:mt-2">
            {warning}
          </p>
        )),
        confirmLabel: 'Save anyway',
        cancelLabel: 'Keep editing',
      }))
    ) {
      return;
    }
    save.mutate({ input: checked.input, addAnother });
  };

  const close = async () => {
    if (save.isPending) return;
    if (
      dirty &&
      !(await confirm({
        title: question ? `Discard your changes to question ${number}?` : 'Discard this question?',
        message: question
          ? 'What you changed since the last save will be lost.'
          : 'It has not been saved, so everything you entered will be lost.',
        confirmLabel: question ? 'Discard changes' : 'Discard question',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      }))
    ) {
      return;
    }
    finish();
    onClose();
  };

  const guard = useUnsavedGuard(
    dirty && !save.isPending,
    'The question you are editing has not been saved. If you leave, you can still continue it in this browser tab.',
  );

  const coding = form.type === 'coding';
  const showTitle = coding || Boolean(initial.title || form.title);
  const errorCount = Object.keys(errors).length;

  return (
    <Dialog
      open
      size="xl"
      onClose={() => void close()}
      onSubmit={() => void submit(false)}
      title={
        question
          ? `Edit question ${number}`
          : form.type === 'mcq'
            ? 'New multiple choice question'
            : `New ${TYPE_LABELS[form.type].toLowerCase()} question`
      }
      footer={
        <>
          {errorCount > 0 && (
            <p role="status" className="mr-auto text-danger-ink">
              {errorCount === 1 ? '1 field needs' : `${errorCount} fields need`} your attention.
            </p>
          )}
          {/* Not a toast: it would cover the buttons needed for the next question. */}
          {errorCount === 0 && round > 0 && !dirty && (
            <p role="status" className="mr-auto text-success-ink">
              Question added. You can enter the next one.
            </p>
          )}
          <Button onClick={() => void close()} disabled={save.isPending}>
            Cancel
          </Button>
          {!question && (
            <Button
              onClick={() => void submit(true)}
              loading={save.isPending && save.variables.addAnother}
              disabled={save.isPending && !save.variables.addAnother}
            >
              Save and add another
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            loading={save.isPending && !save.variables.addAnother}
            disabled={save.isPending && save.variables.addAnother}
          >
            {question ? 'Save changes' : 'Add question'}
          </Button>
        </>
      }
    >
      <div key={round} ref={top} className="space-y-6 [&_:is(input,textarea,select)]:scroll-my-12">
        {formError && <Alert tone="danger">{formError}</Alert>}
        {hasAttempts && question && (
          <Alert>
            Candidates have started this test. You can correct text, answers, marks and test cases, but not
            the type{form.type === 'mcq' && ' or the number of options'}. Scores of submitted answers change
            only when you re-grade.
          </Alert>
        )}

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.5fr)]">
          <Field label="Type">
            <Select
              options={TYPE_OPTIONS}
              value={form.type}
              disabled={hasAttempts}
              onValueChange={(type) =>
                // An untouched default mark follows the type; a mark somebody chose stays.
                update({
                  type,
                  ...(form.marks === emptyForm(form.type).marks && !question
                    ? { marks: emptyForm(type).marks }
                    : {}),
                })
              }
            />
          </Field>
          <Field label="Marks" error={errors.marks} required>
            <Input
              inputMode="decimal"
              value={form.marks}
              onChange={(event) => update({ marks: event.target.value })}
            />
          </Field>
          {form.type === 'mcq' && (
            <Field label="Negative marks" error={errors.negativeMarks}>
              <Input
                inputMode="decimal"
                value={form.negativeMarks}
                onChange={(event) => update({ negativeMarks: event.target.value })}
              />
            </Field>
          )}
          {form.type === 'subjective' && (
            <Field label="Word limit" optional error={errors.maxWords}>
              <Input
                inputMode="numeric"
                suffix="words"
                value={form.maxWords}
                onChange={(event) => update({ maxWords: event.target.value })}
              />
            </Field>
          )}
          {coding && (
            <Field label="Time limit per case" error={errors.timeLimitMs} required>
              <Input
                inputMode="decimal"
                suffix="seconds"
                value={form.timeLimitSeconds}
                onChange={(event) => update({ timeLimitSeconds: event.target.value })}
              />
            </Field>
          )}
          <Field label="Difficulty" optional>
            <Select<Difficulty | ''>
              options={DIFFICULTY_OPTIONS}
              value={form.difficulty}
              onValueChange={(difficulty) => update({ difficulty })}
            />
          </Field>
          <Field label="Section" optional error={errors.section}>
            <Input
              list={sectionListId}
              maxLength={LIMITS.sectionMaxChars}
              placeholder={sections[0] ? `For example ${sections[0]}` : 'For example Aptitude'}
              value={form.section}
              onChange={(event) => update({ section: event.target.value })}
            />
          </Field>
          <datalist id={sectionListId}>
            {sections.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        <p className="-mt-3 text-[13px] text-ink-muted">{typeNote(form.type)}</p>

        {question && form.type !== question.type && (
          <Alert tone="warning">
            Saving as a {TYPE_LABELS[form.type].toLowerCase()} question removes the{' '}
            {TYPE_CONTENT[question.type]} of this question.
          </Alert>
        )}

        {showTitle && (
          <Field
            label="Title"
            error={errors.title}
            required={coding}
            optional={!coding}
            hint={coding ? undefined : 'Candidates see it above the question.'}
          >
            <Input
              maxLength={LIMITS.questionTitleMaxChars}
              value={form.title}
              onChange={(event) => update({ title: event.target.value })}
              data-autofocus={coding ? '' : undefined}
            />
          </Field>
        )}

        <MarkdownField
          label={coding ? 'Problem statement' : 'Question'}
          value={form.body}
          onChange={(body) => update({ body })}
          max={LIMITS.questionBodyMaxChars}
          error={errors.body}
          hint={MARKDOWN_HINT}
          rows={coding ? 12 : 6}
          autoFocus={!coding}
        />

        {form.type === 'mcq' && (
          <McqFields form={form} errors={errors} update={update} optionsLocked={hasAttempts} />
        )}
        {form.type === 'subjective' && (
          <Field
            label="Model answer"
            optional
            hint="Shown to evaluators next to each candidate's answer. Candidates never see it."
            aside={lengthNote(form.modelAnswer, LIMITS.modelAnswerMaxChars)}
            error={errors.modelAnswer}
          >
            <Textarea
              autoGrow
              rows={5}
              value={form.modelAnswer}
              onChange={(event) => update({ modelAnswer: event.target.value })}
            />
          </Field>
        )}
        {coding && <CodingFields form={form} errors={errors} update={update} />}

        <Field
          label={form.type === 'mcq' ? 'Explanation' : 'Notes for evaluators'}
          optional
          hint="Only admins see this."
          aside={lengthNote(form.explanation, LIMITS.explanationMaxChars)}
          error={errors.explanation}
        >
          <Textarea
            autoGrow
            rows={3}
            value={form.explanation}
            onChange={(event) => update({ explanation: event.target.value })}
          />
        </Field>
      </div>
      {guard}
    </Dialog>
  );
}

function typeNote(type: QuestionType): string {
  switch (type) {
    case 'mcq':
      return 'Scored automatically. Negative marks are taken off for a wrong answer; a question left blank scores 0.';
    case 'subjective':
      return 'Marked by hand after the test. Candidates see a word counter; longer answers are still accepted in full.';
    case 'coding':
      return `Scored automatically by running the program in Python ${PYTHON.version} against the test cases. Programs read standard input and print the answer.`;
  }
}
