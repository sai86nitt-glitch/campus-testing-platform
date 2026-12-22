/**
 * Results module — public surface.
 * Routes (relative to /api/admin): GET /tests/:id/results, GET /tests/:id/report.xlsx, GET /attempts/:id,
 * POST /attempts/:id/extend, POST /attempts/:id/force-submit, POST /attempts/:id/reopen,
 * DELETE /attempts/:id, PUT /answers/:id/grade.
 *
 *  - ./summary  AttemptSummary, the figures of one attempt
 *  - ./reports  results table, candidate reports, input of the Excel report
 *  - ./report   the Excel workbook
 *  - ./actions  everything that changes an attempt
 *  - ./overdue  finalises attempts whose time is up before they are read or changed
 */
import { Router } from 'express';
import { currentAdmin } from '../../auth/middleware';
import { publicOrigin, type AppContext } from '../../context';
import { audit } from '../../db/queries';
import { fileSlug, sendDownload, XLSX_MIME } from '../../lib/http';
import { idParam, parse } from '../../lib/validate';
import type { RouteResponse } from '../../../shared/api';
import { gradeSchema, minutesSchema } from '../../../shared/schemas';
import {
  deleteAttempt,
  extendAttempt,
  forceSubmitAttempt,
  gradeAnswer,
  loadAttemptSummary,
  reopenAttempt,
} from './actions';
import { buildReportWorkbook } from './report';
import { loadAttemptReport, loadReportInput, loadResults, resolveTimeZone } from './reports';

export function createResultsRouter(ctx: AppContext): Router {
  const router = Router();

  router.get('/tests/:id/results', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const response: RouteResponse<'GET /api/admin/tests/:id/results'> = loadResults(
      ctx,
      id,
      publicOrigin(ctx, req),
    );
    res.json(response);
  });

  router.get('/tests/:id/report.xlsx', async (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const admin = currentAdmin(req);
    const input = loadReportInput(ctx, id, {
      origin: publicOrigin(ctx, req),
      timeZone: resolveTimeZone(req.query.tz, ctx.config.defaultTimezone),
      generatedBy: admin.name,
    });
    const workbook = await buildReportWorkbook(input);
    audit(ctx.db, ctx.now(), admin.id, 'test.report_download', 'test', id, { timeZone: input.timeZone });
    sendDownload(res, `${fileSlug(input.test.title)}-results.xlsx`, XLSX_MIME, workbook);
  });

  router.get('/attempts/:id', (req, res) => {
    const id = idParam(req.params.id, 'Attempt');
    const response: RouteResponse<'GET /api/admin/attempts/:id'> = loadAttemptReport(
      ctx,
      id,
      publicOrigin(ctx, req),
    );
    res.json(response);
  });

  router.post('/attempts/:id/extend', (req, res) => {
    const id = idParam(req.params.id, 'Attempt');
    const { minutes } = parse(minutesSchema, req.body);
    extendAttempt(ctx, currentAdmin(req), id, minutes);
    const response: RouteResponse<'POST /api/admin/attempts/:id/extend'> = {
      attempt: loadAttemptSummary(ctx, id),
    };
    res.json(response);
  });

  router.post('/attempts/:id/force-submit', (req, res) => {
    const id = idParam(req.params.id, 'Attempt');
    forceSubmitAttempt(ctx, currentAdmin(req), id);
    const response: RouteResponse<'POST /api/admin/attempts/:id/force-submit'> = {
      attempt: loadAttemptSummary(ctx, id),
    };
    res.json(response);
  });

  router.post('/attempts/:id/reopen', (req, res) => {
    const id = idParam(req.params.id, 'Attempt');
    const { minutes } = parse(minutesSchema, req.body);
    reopenAttempt(ctx, currentAdmin(req), id, minutes);
    const response: RouteResponse<'POST /api/admin/attempts/:id/reopen'> = {
      attempt: loadAttemptSummary(ctx, id),
    };
    res.json(response);
  });

  router.delete('/attempts/:id', (req, res) => {
    const id = idParam(req.params.id, 'Attempt');
    deleteAttempt(ctx, currentAdmin(req), id);
    const response: RouteResponse<'DELETE /api/admin/attempts/:id'> = { ok: true };
    res.json(response);
  });

  router.put('/answers/:id/grade', (req, res) => {
    const id = idParam(req.params.id, 'Answer');
    const body = parse(gradeSchema, req.body);
    const response: RouteResponse<'PUT /api/admin/answers/:id/grade'> = gradeAnswer(
      ctx,
      currentAdmin(req),
      id,
      body,
    );
    res.json(response);
  });

  return router;
}
