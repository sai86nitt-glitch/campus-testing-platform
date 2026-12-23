import { describe, expect, it } from 'vitest';
import { createAdminSchema } from '../../../shared/schemas';
import { ApiError } from './api';
import { errorMessage, splitApiError, validate } from './forms';

const invalid = (issues: unknown) =>
  new ApiError({ status: 400, code: 'validation_error', message: 'summary', details: { issues } });

describe('validate()', () => {
  it('returns the parsed value, or one message per field', () => {
    const good = validate(createAdminSchema, {
      name: ' Ana ',
      email: 'ANA@example.com',
      password: 'long enough',
    });
    expect(good).toMatchObject({
      ok: true,
      data: { name: 'Ana', email: 'ana@example.com', role: 'admin' },
      errors: {},
    });

    const bad = validate(createAdminSchema, { name: 'Ana', email: 'nope', password: 'short' });
    expect(bad.ok).toBe(false);
    expect(Object.keys(bad.errors).sort()).toEqual(['email', 'password']);
  });
});

describe('splitApiError()', () => {
  it('puts known paths at their fields and the rest into the message', () => {
    const error = invalid([
      { path: 'email', message: 'Bad email' },
      { path: 'options.2.text', message: 'Required' },
      { path: 'secret', message: 'Not allowed' },
    ]);
    expect(splitApiError(error, ['email', 'options'])).toEqual({
      fields: { email: 'Bad email', 'options.2.text': 'Required' },
      message: 'secret: Not allowed',
    });
  });

  it('has no message when every issue found its field', () => {
    expect(splitApiError(invalid([{ path: 'email', message: 'Bad' }]), ['email']).message).toBeNull();
  });

  it('shows the message of other errors, and survives malformed details', () => {
    const conflict = new ApiError({ status: 409, code: 'conflict', message: 'Already exists' });
    expect(splitApiError(conflict, ['email'])).toEqual({ fields: {}, message: 'Already exists' });
    expect(splitApiError(invalid('what'), ['email'])).toEqual({ fields: {}, message: 'summary' });
  });
});

describe('errorMessage()', () => {
  it('does not show programming errors to people', () => {
    expect(errorMessage(new TypeError("Cannot read properties of undefined (reading 'x')"))).not.toContain(
      'undefined',
    );
  });
});
