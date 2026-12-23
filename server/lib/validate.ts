import type { z } from 'zod';
import { HttpError } from './errors';
import { idParamSchema } from '../../shared/schemas';

export interface FieldIssue {
  path: string;
  message: string;
}

/** Parses `data` with a zod schema or throws a 400 validation_error listing every issue. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issues: FieldIssue[] = result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
  const first = issues[0];
  const summary = first ? (first.path ? `${first.path}: ${first.message}` : first.message) : 'Invalid input';
  throw new HttpError('validation_error', summary, { issues });
}

/** Parses a positive integer route parameter (e.g. req.params.id) or throws 404. */
export function idParam(value: unknown, what = 'Resource'): number {
  const result = idParamSchema.safeParse(value);
  if (!result.success) throw new HttpError('not_found', `${what} not found`);
  return result.data;
}
