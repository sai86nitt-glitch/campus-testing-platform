/** The registration form without its markup: what it asks for, its checks and the server's answers. */
import {
  CANDIDATE_FIELD_LABELS,
  CANDIDATE_OPTIONAL_FIELDS,
  type CandidateOptionalField,
} from '../../../../shared/constants';
import type { PublicTestInfo, RegisterRequest } from '../../../../shared/types';
import { isApiError } from '../../lib/api';
import { splitApiError, type FieldErrors } from '../../lib/forms';
import { waitText } from './wording';

export type RegistrationField = 'name' | 'email' | CandidateOptionalField | 'accessCode';
export type RegistrationValues = Record<RegistrationField, string>;

export const EMPTY_REGISTRATION: RegistrationValues = {
  name: '',
  email: '',
  rollNumber: '',
  college: '',
  branch: '',
  phone: '',
  accessCode: '',
};

type FormRules = Pick<PublicTestInfo, 'candidateFields' | 'accessCodeRequired'>;

/** The optional fields this test shows, in a fixed order. */
export function visibleFields(test: FormRules): { field: CandidateOptionalField; required: boolean }[] {
  return CANDIDATE_OPTIONAL_FIELDS.filter((field) => test.candidateFields[field] !== 'hidden').map(
    (field) => ({
      field,
      required: test.candidateFields[field] === 'required',
    }),
  );
}

/**
 * Hand-written instead of the zod schema, which would add 25 KB to the page students open first, often on a
 * phone. The server repeats every check; this only answers the common mistakes at once.
 */
export function checkRegistration(
  values: RegistrationValues,
  test: FormRules,
): { errors: FieldErrors; body: RegisterRequest } {
  const errors: FieldErrors = {};
  const body: RegisterRequest = { name: values.name.trim(), email: values.email.trim() };
  if (!body.name) errors.name = 'Enter your name';
  if (!body.email) errors.email = 'Enter your email address';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))
    errors.email = 'Enter a complete email address, such as name@example.com';
  for (const { field, required } of visibleFields(test)) {
    const value = values[field].trim();
    if (required && !value) errors[field] = `Enter your ${CANDIDATE_FIELD_LABELS[field].toLowerCase()}`;
    body[field] = value;
  }
  if (test.accessCodeRequired) {
    body.accessCode = values.accessCode.trim();
    if (!body.accessCode) errors.accessCode = 'Enter the access code';
  }
  return { errors, body };
}

const FORM_FIELDS: readonly RegistrationField[] = [
  'name',
  'email',
  ...CANDIDATE_OPTIONAL_FIELDS,
  'accessCode',
];

/** Where to show a refused registration: at the field that caused it, or above the form. */
export function registrationErrors(error: unknown): { fields: FieldErrors; message: string | null } {
  if (isApiError(error, 'invalid_access_code'))
    return { fields: { accessCode: error.message }, message: null };
  if (isApiError(error, 'already_registered')) return { fields: { email: error.message }, message: null };
  if (isApiError(error, 'rate_limited') && error.retryAfterMs)
    return {
      fields: {},
      message: `Too many people are registering from your network right now. Try again ${waitText(error.retryAfterMs)}.`,
    };
  return splitApiError(error, FORM_FIELDS);
}

/**
 * The organisers changed the test after this page was loaded: it was closed or made invite-only, or it now asks
 * for something the form does not show. Loading the test again brings the page in line.
 */
export function meansTestChanged(error: unknown): boolean {
  return isApiError(
    error,
    'test_not_available',
    'forbidden',
    'not_found',
    'invalid_access_code',
    'validation_error',
  );
}
