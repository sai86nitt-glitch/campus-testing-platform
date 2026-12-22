import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { LIMITS } from '../../../../shared/constants';
import { changePasswordSchema } from '../../../../shared/schemas';
import { Alert, Button, Card, Field, PageHeader, PasswordInput, useToast } from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { focusFirstInvalid, splitApiError, validate, type FieldErrors } from '../../lib/forms';
import { useCurrentAdmin } from '../../lib/session';
import { ROLE_LABELS } from './roles';

export default function AccountPage() {
  const { admin } = useCurrentAdmin();
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Account" />
      <div className="space-y-6">
        <Card title="Your details" description="An owner can change your role on the Team page.">
          <dl className="grid grid-cols-[6rem_1fr] gap-y-2">
            <Detail label="Name">{admin.name}</Detail>
            <Detail label="Email">{admin.email}</Detail>
            <Detail label="Role">{ROLE_LABELS[admin.role]}</Detail>
          </dl>
        </Card>
        <PasswordForm email={admin.email} />
      </div>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: string }) {
  return (
    <>
      <dt className="text-ink-secondary">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

const EMPTY = { currentPassword: '', newPassword: '', repeatPassword: '' };

function check(form: typeof EMPTY): FieldErrors {
  const errors = validate(changePasswordSchema, form).errors;
  if (!form.currentPassword) errors.currentPassword = 'Enter your current password';
  if (!errors.newPassword && form.newPassword !== form.repeatPassword) {
    errors.repeatPassword = 'The two new passwords do not match';
  }
  return errors;
}

function PasswordForm({ email }: { email: string }) {
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const change = useMutation({
    mutationFn: () =>
      api('POST /api/admin/auth/change-password', {
        body: { currentPassword: form.currentPassword, newPassword: form.newPassword },
      }),
    onSuccess: () => {
      setForm(EMPTY);
      toast.success('Password changed', { description: 'Your other sessions have been signed out.' });
    },
    onError: (error) => {
      if (isApiError(error, 'invalid_credentials')) {
        setErrors({ currentPassword: error.message });
      } else {
        const { fields, message } = splitApiError(error, ['currentPassword', 'newPassword']);
        setErrors(fields);
        setFormError(message);
      }
      focusFirstInvalid(formRef.current);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(form);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) focusFirstInvalid(formRef.current);
    else change.mutate();
  };

  const input = (name: keyof typeof EMPTY, autoComplete: string) => (
    <PasswordInput
      name={name}
      autoComplete={autoComplete}
      value={form[name]}
      onChange={(event) => setForm({ ...form, [name]: event.target.value })}
    />
  );

  return (
    <form ref={formRef} noValidate onSubmit={submit}>
      <Card
        title="Change password"
        description="You stay signed in here. All your other sessions are signed out."
        footer={
          <Button type="submit" variant="primary" loading={change.isPending}>
            Change password
          </Button>
        }
      >
        <div className="max-w-sm space-y-4">
          {formError && <Alert tone="danger">{formError}</Alert>}
          {/* Tells password managers which account the new password belongs to. */}
          <input type="text" name="username" autoComplete="username" value={email} readOnly hidden />
          <Field label="Current password" error={errors.currentPassword} required>
            {input('currentPassword', 'current-password')}
          </Field>
          <Field
            label="New password"
            hint={`At least ${LIMITS.passwordMinChars} characters.`}
            error={errors.newPassword}
            required
          >
            {input('newPassword', 'new-password')}
          </Field>
          <Field label="Repeat new password" error={errors.repeatPassword} required>
            {input('repeatPassword', 'new-password')}
          </Field>
        </div>
      </Card>
    </form>
  );
}
