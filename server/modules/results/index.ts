/**
 * Results module — public surface.
 * Routes (relative to /api/admin): GET /tests/:id/results, GET /tests/:id/report.xlsx, GET /attempts/:id,
 * POST /attempts/:id/extend, POST /attempts/:id/force-submit, POST /attempts/:id/reopen,
 * DELETE /attempts/:id, PUT /answers/:id/grade.
 */
import { Router } from 'express';
import type { AppContext } from '../../context';

export function createResultsRouter(_ctx: AppContext): Router {
  return Router(); // TODO(results module)
}
