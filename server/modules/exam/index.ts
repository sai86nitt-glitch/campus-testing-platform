/**
 * Exam module — everything a candidate's browser talks to.
 * Routes (relative to /api): GET /public/tests/:shareToken, POST /public/tests/:shareToken/register,
 * GET /candidate/:inviteToken, POST /candidate/:inviteToken/start, GET /attempt, POST /attempt/sync,
 * POST /attempt/submit. See shared/api.ts and docs/SPEC.md §3, §6, §7.
 */
import { Router } from 'express';
import type { AppContext } from '../../context';

export function createExamRouter(_ctx: AppContext): Router {
  return Router(); // TODO(exam module)
}
