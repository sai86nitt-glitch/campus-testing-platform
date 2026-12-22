import { useRef, useState, type ComponentProps } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  CANDIDATE_FIELD_LABELS,
  CANDIDATE_OPTIONAL_FIELDS,
  LIMITS,
} from '../../../../../../shared/constants';
import { candidateInputSchema } from '../../../../../../shared/schemas';
import type { Candidate, CandidateInput, TestDetail } from '../../../../../../shared/types';
import { Alert, Button, CopyButton, Dialog, Field, Input, useToast } from '../../../../components/ui';
import { api, isApiError } from '../../../../lib/api';
import { focusFirstInvalid, splitApiError, validate, type FieldErrors } from '../../../../lib/forms';
import { useRefreshCandidates } from './useRefreshCandidates';

const EMPTY: Required<CandidateInput> = {
  name: '',
  email: '',
  rollNumber: '',
  college: '',
  branch: '',
  phone: '',
};
const FIELDS = Object.keys(EMPTY);

/** Adds one candidate, or edits `candidate`. After adding, it stays open to hand over the personal link. */
export function CandidateDialog({
  test,
  candidate,
  onClose,
}: {
  test: TestDetail;
  candidate?: Candidate;
  onClose: () => void;
}) {
  const refresh = useRefreshCandidates(test.id);
  const toast = useToast();
  const body = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<Required<CandidateInput>>(() =>
    candidate
      ? {
          name: candidate.name,
          email: candidate.email,
          rollNumber: candidate.rollNumber,
          college: candidate.college,
          branch: candidate.branch,
          phone: candidate.phone,
        }
      : EMPTY,
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [added, setAdded] = useState<Candidate | null>(null);

  const save = useMutation({
    mutationFn: (input: CandidateInput) =>
      candidate
        ? api('PATCH /api/admin/candidates/:id', { params: { id: candidate.id }, body: input })
        : api('POST /api/admin/tests/:id/candidates', { params: { id: test.id }, body: input }),
    onSuccess: async ({ candidate: saved }) => {
      await refresh();
      if (candidate) {
        toast.success(`Saved the details of ${saved.name}`);
        onClose();
      } else setAdded(saved);
    },
    onError: (error) => {
      if (isApiError(error, 'conflict')) setErrors({ email: error.message });
      else {
        const split = splitApiError(error, FIELDS);
        setErrors(split.fields);
        setFormError(split.message);
      }
      focusFirstInvalid(body.current);
    },
  });

  const submit = () => {
    const checked = validate(candidateInputSchema, form);
    const found = { ...checked.errors };
    if (!form.name.trim()) found.name = 'Enter a name';
    if (!form.email.trim()) found.email = 'Enter an email address';
    setErrors(found);
    setFormError(null);
    if (checked.ok) save.mutate(checked.data);
    else focusFirstInvalid(body.current);
  };

  if (added) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={`${added.name} was added`}
        description="Send them their personal link. It opens the test for them without a password, so give it to nobody else."
        footer={
          <>
            <Button
              onClick={() => {
                setForm(EMPTY);
                setAdded(null);
              }}
            >
              Add another
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Personal link">
            <div className="flex gap-2">
              <Input readOnly value={added.inviteUrl} onFocus={(event) => event.target.select()} />
              <CopyButton value={added.inviteUrl} label="Copy link" />
            </div>
          </Field>
          {test.status === 'draft' && (
            <Alert tone="info">They cannot start until you publish the test.</Alert>
          )}
        </div>
      </Dialog>
    );
  }

  const input = (field: keyof CandidateInput, props: ComponentProps<typeof Input> = {}) => (
    <Input
      autoComplete="off"
      maxLength={LIMITS.candidateFieldMaxChars}
      value={form[field]}
      onChange={(event) => setForm({ ...form, [field]: event.target.value })}
      {...props}
    />
  );

  return (
    <Dialog
      key="form"
      open
      onClose={onClose}
      onSubmit={submit}
      title={candidate ? `Edit ${candidate.name}` : 'Add candidate'}
      description={
        candidate
          ? 'The personal link stays the same.'
          : 'They get a personal link that you can copy and send. No email is sent.'
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {candidate ? 'Save changes' : 'Add candidate'}
          </Button>
        </>
      }
    >
      <div ref={body} className="space-y-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field label="Name" error={errors.name} required>
          {input('name', { maxLength: LIMITS.nameMaxChars })}
        </Field>
        <Field label="Email" error={errors.email} required>
          {input('email', { type: 'email', maxLength: LIMITS.emailMaxChars })}
        </Field>
        <div className="grid grid-cols-2 gap-4">
          {CANDIDATE_OPTIONAL_FIELDS.map((field) => (
            <Field key={field} label={CANDIDATE_FIELD_LABELS[field]} error={errors[field]} optional>
              {input(field)}
            </Field>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
