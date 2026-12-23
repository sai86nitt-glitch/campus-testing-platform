/**
 * Tests module — public surface.
 * Routes (relative to /api/admin): tests CRUD + status + duplicate, questions CRUD + bulk + reorder,
 * candidates create / bulk / patch / delete. See shared/api.ts.
 */
import { Router, type Request } from 'express';
import { currentAdmin } from '../../auth/middleware';
import { publicOrigin, type AppContext } from '../../context';
import { toCandidate } from '../../db/queries';
import { notFound } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import type { RouteResponse } from '../../../shared/api';
import {
  bulkCandidatesSchema,
  bulkQuestionsSchema,
  candidateInputSchema,
  candidatePatchSchema,
  questionInputSchema,
  reorderQuestionsSchema,
  testInputSchema,
  testPatchSchema,
  testStatusSchema,
} from '../../../shared/schemas';
import type { TestDetail } from '../../../shared/types';
import { bulkCreateCandidates, createCandidate, deleteCandidate, patchCandidate } from './candidates';
import {
  bulkCreateQuestions,
  createQuestion,
  deleteQuestion,
  getTestQuestions,
  reorderQuestions,
  updateQuestion,
} from './questions';
import {
  createTest,
  deleteTest,
  duplicateTest,
  listTestSummaries,
  loadTestDetail,
  patchTest,
  setTestStatus,
} from './tests';

export { loadTestDetail };

export function createTestsRouter(ctx: AppContext): Router {
  const router = Router();

  const testDetail = (req: Request, testId: number): TestDetail => {
    const test = loadTestDetail(ctx, testId, publicOrigin(ctx, req));
    if (!test) throw notFound('Test');
    return test;
  };

  // ── tests ──

  router.get('/tests', (_req, res) => {
    const response: RouteResponse<'GET /api/admin/tests'> = { tests: listTestSummaries(ctx) };
    res.json(response);
  });

  router.post('/tests', (req, res) => {
    const body = parse(testInputSchema, req.body);
    const id = createTest(ctx, currentAdmin(req).id, body);
    const response: RouteResponse<'POST /api/admin/tests'> = { test: testDetail(req, id) };
    res.status(201).json(response);
  });

  router.get('/tests/:id', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const response: RouteResponse<'GET /api/admin/tests/:id'> = { test: testDetail(req, id) };
    res.json(response);
  });

  router.patch('/tests/:id', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const body = parse(testPatchSchema, req.body);
    patchTest(ctx, currentAdmin(req).id, id, body);
    const response: RouteResponse<'PATCH /api/admin/tests/:id'> = { test: testDetail(req, id) };
    res.json(response);
  });

  router.delete('/tests/:id', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    deleteTest(ctx, currentAdmin(req).id, id);
    const response: RouteResponse<'DELETE /api/admin/tests/:id'> = { ok: true };
    res.json(response);
  });

  router.post('/tests/:id/status', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const { status } = parse(testStatusSchema, req.body);
    setTestStatus(ctx, currentAdmin(req).id, id, status);
    const response: RouteResponse<'POST /api/admin/tests/:id/status'> = { test: testDetail(req, id) };
    res.json(response);
  });

  router.post('/tests/:id/duplicate', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const copyId = duplicateTest(ctx, currentAdmin(req).id, id);
    const response: RouteResponse<'POST /api/admin/tests/:id/duplicate'> = { test: testDetail(req, copyId) };
    res.status(201).json(response);
  });

  // ── questions ──

  router.get('/tests/:id/questions', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const response: RouteResponse<'GET /api/admin/tests/:id/questions'> = {
      questions: getTestQuestions(ctx, id),
    };
    res.json(response);
  });

  router.post('/tests/:id/questions', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const body = parse(questionInputSchema, req.body);
    const response: RouteResponse<'POST /api/admin/tests/:id/questions'> = {
      question: createQuestion(ctx, currentAdmin(req).id, id, body),
    };
    res.status(201).json(response);
  });

  router.post('/tests/:id/questions/bulk', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const body = parse(bulkQuestionsSchema, req.body);
    const response: RouteResponse<'POST /api/admin/tests/:id/questions/bulk'> = bulkCreateQuestions(
      ctx,
      currentAdmin(req).id,
      id,
      body.mode,
      body.questions,
    );
    res.status(201).json(response);
  });

  router.post('/tests/:id/questions/reorder', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const { orderedIds } = parse(reorderQuestionsSchema, req.body);
    const response: RouteResponse<'POST /api/admin/tests/:id/questions/reorder'> = {
      questions: reorderQuestions(ctx, currentAdmin(req).id, id, orderedIds),
    };
    res.json(response);
  });

  router.put('/questions/:id', (req, res) => {
    const id = idParam(req.params.id, 'Question');
    const body = parse(questionInputSchema, req.body);
    const response: RouteResponse<'PUT /api/admin/questions/:id'> = {
      question: updateQuestion(ctx, currentAdmin(req).id, id, body),
    };
    res.json(response);
  });

  router.delete('/questions/:id', (req, res) => {
    const id = idParam(req.params.id, 'Question');
    deleteQuestion(ctx, currentAdmin(req).id, id);
    const response: RouteResponse<'DELETE /api/admin/questions/:id'> = { ok: true };
    res.json(response);
  });

  // ── candidates ──

  router.post('/tests/:id/candidates', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const body = parse(candidateInputSchema, req.body);
    const row = createCandidate(ctx, currentAdmin(req).id, id, body);
    const response: RouteResponse<'POST /api/admin/tests/:id/candidates'> = {
      candidate: toCandidate(row, publicOrigin(ctx, req)),
    };
    res.status(201).json(response);
  });

  router.post('/tests/:id/candidates/bulk', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    const body = parse(bulkCandidatesSchema, req.body);
    const response: RouteResponse<'POST /api/admin/tests/:id/candidates/bulk'> = bulkCreateCandidates(
      ctx,
      currentAdmin(req).id,
      id,
      body.candidates,
    );
    res.status(201).json(response);
  });

  router.patch('/candidates/:id', (req, res) => {
    const id = idParam(req.params.id, 'Candidate');
    const body = parse(candidatePatchSchema, req.body);
    const row = patchCandidate(ctx, currentAdmin(req).id, id, body);
    const response: RouteResponse<'PATCH /api/admin/candidates/:id'> = {
      candidate: toCandidate(row, publicOrigin(ctx, req)),
    };
    res.json(response);
  });

  router.delete('/candidates/:id', (req, res) => {
    const id = idParam(req.params.id, 'Candidate');
    deleteCandidate(ctx, currentAdmin(req).id, id);
    const response: RouteResponse<'DELETE /api/admin/candidates/:id'> = { ok: true };
    res.json(response);
  });

  return router;
}
