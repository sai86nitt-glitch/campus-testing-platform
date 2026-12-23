import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { LIMITS } from '../../../../../shared/constants';
import { Alert, Button, Dialog, Field, Input } from '../../../components/ui';
import { api } from '../../../lib/api';
import { focusFirstInvalid, splitApiError, type FieldErrors } from '../../../lib/forms';
import { parseDuration } from './numbers';
import { useStoreTest } from './useStoreTest';

/** Title and duration are enough to start; the rest has defaults that Settings can change. */
export function NewTestDialog({ onClose }: { onClose: () => void }) {
  const storeTest = useStoreTest();
  const navigate = useNavigate();
  const body = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState('');
  const [duration, setDuration] = useState('60');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (input: { title: string; durationMinutes: number }) =>
      api('POST /api/admin/tests', { body: input }),
    onSuccess: ({ test }) => {
      storeTest(test);
      void navigate(`/admin/tests/${test.id}`);
    },
    onError: (error) => {
      const split = splitApiError(error, ['title', 'durationMinutes']);
      setErrors(split.fields);
      setFormError(split.message);
      focusFirstInvalid(body.current);
    },
  });

  const submit = () => {
    const minutes = parseDuration(duration);
    const found: FieldErrors = {};
    if (!title.trim()) found.title = 'Enter a title';
    if (!minutes.ok) found.durationMinutes = minutes.error;
    setErrors(found);
    setFormError(null);
    if (minutes.ok && !found.title) create.mutate({ title: title.trim(), durationMinutes: minutes.value });
    else focusFirstInvalid(body.current);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={submit}
      title="New test"
      description="It starts as a draft that candidates cannot see. You can change everything later."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            Create test
          </Button>
        </>
      }
    >
      <div ref={body} className="space-y-4">
        {formError && <Alert tone="danger">{formError}</Alert>}
        <Field label="Title" hint="Candidates see this name." error={errors.title} required>
          <Input
            autoComplete="off"
            maxLength={LIMITS.titleMaxChars}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field
          label="Duration in minutes"
          hint="Every candidate gets this long, counted from the moment they start."
          error={errors.durationMinutes}
          required
        >
          <Input
            type="number"
            inputMode="numeric"
            min={LIMITS.minDurationMinutes}
            max={LIMITS.maxDurationMinutes}
            suffix="minutes"
            className="w-44"
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}
