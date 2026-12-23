/**
 * Form errors: one map of field path → message, whether the problem was found in the browser with a zod
 * schema or by the server (400 validation_error with details.issues).
 */
import type { z } from 'zod';
import { ApiError } from './api';

/** Keyed by path, e.g. `email` or `settings.proctoring.maxViolations` or `options.2.text`. */
export type FieldErrors = Record<string, string>;

type Validated<T> =
  { ok: true; data: T; errors: FieldErrors } | { ok: false; data: null; errors: FieldErrors };

/** Checks a form value against a schema from shared/schemas.ts. Keeps the first message per field. */
export function validate<S extends z.ZodType>(schema: S, value: unknown): Validated<z.output<S>> {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data, errors: {} };
  return {
    ok: false,
    data: null,
    errors: collect(
      result.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
    ),
  };
}

/** The issues of a validation_error as a field map; empty for any other error. */
export function apiFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiError) || error.code !== 'validation_error') return {};
  const issues = (error.details as { issues?: unknown } | undefined)?.issues;
  if (!Array.isArray(issues)) return {};
  return collect(
    issues.filter(
      (i): i is { path: string; message: string } =>
        typeof i?.path === 'string' && typeof i?.message === 'string',
    ),
  );
}

/**
 * Splits a failed request into messages to show at fields and one message for the top of the form.
 * `fields` lists the paths the form can show an error for (a path also covers everything under it).
 * `message` is null when every issue found its field.
 */
export function splitApiError(
  error: unknown,
  fields: readonly string[],
): { fields: FieldErrors; message: string | null } {
  const all = Object.entries(apiFieldErrors(error));
  if (all.length === 0) return { fields: {}, message: errorMessage(error) };
  const shown = all.filter(([path]) => fields.some((f) => path === f || path.startsWith(`${f}.`)));
  const rest = all.filter((entry) => !shown.includes(entry));
  return {
    fields: Object.fromEntries(shown),
    message:
      rest.length === 0
        ? null
        : rest.map(([path, message]) => (path ? `${path}: ${message}` : message)).join('. '),
  };
}

/** Text to show for any caught error. API messages are written for people; other errors are bugs. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError
    ? error.message
    : 'Something went wrong on this page. Reload it and try again.';
}

/** Moves focus to the first invalid control once React has rendered the errors. */
export function focusFirstInvalid(form: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const invalid = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
    // A radio group carries the attribute itself but cannot take focus; its first option can.
    const target = invalid?.getAttribute('role') === 'radiogroup' ? invalid.querySelector('input') : invalid;
    target?.focus();
  });
}

function collect(issues: { path: string; message: string }[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const { path, message } of issues) errors[path] ??= message;
  return errors;
}
