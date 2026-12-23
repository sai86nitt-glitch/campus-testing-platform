import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Alert, Button, Field, Input, PasswordInput } from '../../components/ui';
import { api, isApiError } from '../../lib/api';
import { useAppName } from '../../lib/appInfo';
import { plural } from '../../lib/format';
import { errorMessage, focusFirstInvalid, splitApiError, type FieldErrors } from '../../lib/forms';
import { queryKeys } from '../../lib/queryClient';
import { adminSessionQuery, safeNextPath } from '../../lib/session';
import { useDocumentTitle } from '../../lib/useDocumentTitle';

function check(email: string, password: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!email.trim()) errors.email = 'Enter your email address';
  else if (!/^\S+@\S+$/.test(email.trim())) errors.email = 'Enter a valid email address';
  if (!password) errors.password = 'Enter your password';
  return errors;
}

function signInErrorMessage(error: unknown): string {
  if (isApiError(error, 'rate_limited') && error.retryAfterMs) {
    return `Too many sign-in attempts. Try again in ${plural(Math.ceil(error.retryAfterMs / 60_000), 'minute')}.`;
  }
  return errorMessage(error);
}

export default function LoginPage() {
  const appName = useAppName();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const next = safeNextPath(searchParams.get('next'));
  const form = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  useDocumentTitle('Sign in');

  const signIn = useMutation({
    mutationFn: async () => {
      await api('POST /api/admin/auth/login', { body: { email, password } });
      // Nothing cached for a previous account may show up in this one.
      queryClient.removeQueries({ queryKey: queryKeys.admin });
      await queryClient.fetchQuery(adminSessionQuery);
      await navigate(next, { replace: true });
    },
    onError: (error) => {
      setErrors(splitApiError(error, ['email', 'password']).fields);
      focusFirstInvalid(form.current);
    },
  });

  // Only what is already known, e.g. after the Back button. Asking the server here would log a 401 on
  // every normal visit to this page.
  if (signIn.isIdle && queryClient.getQueryData(queryKeys.session)) return <Navigate to={next} replace />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = check(email, password);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      signIn.reset();
      focusFirstInvalid(form.current);
      return;
    }
    signIn.mutate();
  };

  const formError =
    signIn.error && Object.keys(errors).length === 0 ? signInErrorMessage(signIn.error) : null;

  return (
    <main className="flex min-h-dvh flex-col items-center px-6 pt-[16vh] pb-10">
      <div className="w-full max-w-sm">
        <p className="h-5 text-center font-medium text-ink-secondary">{appName}</p>
        <h1 className="mt-1 mb-6 text-center text-2xl font-semibold tracking-tight">Sign in</h1>
        <form
          ref={form}
          noValidate
          onSubmit={submit}
          className="space-y-4 rounded-lg border border-line bg-surface p-6"
        >
          {formError && <Alert tone="danger">{formError}</Alert>}
          <Field label="Email" error={errors.email} required>
            <Input
              type="email"
              name="email"
              autoComplete="username"
              autoFocus
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field label="Password" error={errors.password} required>
            <PasswordInput
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" loading={signIn.isPending} className="w-full">
            Sign in
          </Button>
        </form>
        <p className="mt-4 text-center text-[13px] text-ink-muted">
          Forgot your password? Ask an owner of this console to set a new one.
        </p>
      </div>
    </main>
  );
}
