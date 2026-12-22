import { useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CANDIDATE_FIELD_LABELS, LIMITS, type CandidateOptionalField } from '../../../../shared/constants';
import type { PublicTestInfo, RegisterRequest } from '../../../../shared/types';
import { Alert, Button, Card, Field, Input } from '../../components/ui';
import { api } from '../../lib/api';
import { focusFirstInvalid, type FieldErrors } from '../../lib/forms';
import {
  checkRegistration,
  EMPTY_REGISTRATION,
  meansTestChanged,
  registrationErrors,
  visibleFields,
  type RegistrationField,
} from './registration';

const INPUT_PROPS: Record<CandidateOptionalField, { type?: string; autoComplete?: string }> = {
  rollNumber: { autoComplete: 'off' },
  college: { autoComplete: 'organization' },
  branch: { autoComplete: 'off' },
  phone: { type: 'tel', autoComplete: 'tel' },
};

export function RegistrationForm({
  shareToken,
  test,
  onRegistered,
  onTestChanged,
}: {
  shareToken: string;
  test: PublicTestInfo;
  onRegistered: (inviteToken: string) => void;
  /** The refusal suggests that the test on screen is out of date. */
  onTestChanged: () => void;
}) {
  const [values, setValues] = useState(EMPTY_REGISTRATION);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const register = useMutation({
    mutationFn: (body: RegisterRequest) =>
      api('POST /api/public/tests/:shareToken/register', { params: { shareToken }, body }),
    onSuccess: ({ inviteToken }) => onRegistered(inviteToken),
    onError: (error) => {
      const split = registrationErrors(error);
      setErrors(split.fields);
      setFormError(split.message);
      if (meansTestChanged(error)) onTestChanged();
      focusFirstInvalid(formRef.current);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (register.isPending) return;
    const checked = checkRegistration(values, test);
    setErrors(checked.errors);
    setFormError(null);
    if (Object.keys(checked.errors).length === 0) register.mutate(checked.body);
    else focusFirstInvalid(formRef.current);
  };

  const bind = (field: RegistrationField) => ({
    size: 'lg' as const,
    value: values[field],
    onChange: (event: { target: { value: string } }) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      setErrors(({ [field]: _fixed, ...others }) => others);
    },
  });

  return (
    <Card title="Register" description="You get a personal page from which you start the test.">
      <form ref={formRef} noValidate onSubmit={submit} className="space-y-4" aria-label="Register">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field label="Full name" error={errors.name} required>
          <Input autoComplete="name" maxLength={LIMITS.nameMaxChars} {...bind('name')} />
        </Field>
        <Field
          label="Email"
          hint="Check the spelling. The organisers use it to identify you."
          error={errors.email}
          required
        >
          <Input
            type="email"
            autoComplete="email"
            maxLength={LIMITS.emailMaxChars}
            spellCheck={false}
            {...bind('email')}
          />
        </Field>
        {visibleFields(test).map(({ field, required }) => (
          <Field
            key={field}
            label={CANDIDATE_FIELD_LABELS[field]}
            error={errors[field]}
            required={required}
            optional={!required}
          >
            <Input maxLength={LIMITS.candidateFieldMaxChars} {...INPUT_PROPS[field]} {...bind(field)} />
          </Field>
        ))}
        {test.accessCodeRequired && (
          <Field
            label="Access code"
            hint="The organisers give you this code. Capital letters do not matter."
            error={errors.accessCode}
            required
          >
            <Input
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={LIMITS.accessCodeMaxChars}
              {...bind('accessCode')}
            />
          </Field>
        )}
        <Button type="submit" variant="primary" size="lg" loading={register.isPending} className="w-full">
          Register
        </Button>
        <p className="text-[13px] text-ink-muted">
          Registering does not start the test. The timer starts only when you press Start on your personal
          page.
        </p>
      </form>
    </Card>
  );
}
