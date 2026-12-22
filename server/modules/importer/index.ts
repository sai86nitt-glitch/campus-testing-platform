/**
 * Importer module — Excel/CSV in and out for questions and candidate lists.
 * Routes (relative to /api/admin): GET /question-template.xlsx, GET /candidate-template.xlsx,
 * POST /tests/:id/questions/import/preview, GET /tests/:id/questions/export.xlsx,
 * POST /tests/:id/candidates/import/preview, GET /tests/:id/candidates/export.xlsx.
 *
 * Previews save nothing: the console shows the preview and then calls the JSON bulk endpoints of the tests
 * module (POST /tests/:id/questions/bulk, POST /tests/:id/candidates/bulk).
 */
import { Router } from 'express';
import type { AppContext } from '../../context';
import { publicOrigin } from '../../context';
import { getTestRow, listQuestions, toCandidate } from '../../db/queries';
import type { CandidateRow } from '../../db/rows';
import { notFound } from '../../lib/errors';
import { fileSlug, sendDownload, XLSX_MIME } from '../../lib/http';
import { idParam } from '../../lib/validate';
import type { CandidateAttemptState } from '../../../shared/types';
import {
  buildCandidateLinksExport,
  buildCandidateTemplate,
  parseCandidateFile,
  type CandidateLinkRow,
} from './candidates';
import { buildQuestionsExport, buildQuestionTemplate, parseQuestionFile } from './questions';
import { singleFileUpload, uploadedFile } from './upload';

export function createImporterRouter(ctx: AppContext): Router {
  const router = Router();

  const requireTest = (rawId: unknown) => {
    const test = getTestRow(ctx.db, idParam(rawId, 'Test'));
    if (!test) throw notFound('Test');
    return test;
  };

  router.get('/question-template.xlsx', async (_req, res) => {
    sendDownload(res, 'question-upload-template.xlsx', XLSX_MIME, await buildQuestionTemplate());
  });

  router.get('/candidate-template.xlsx', async (_req, res) => {
    sendDownload(res, 'candidate-upload-template.xlsx', XLSX_MIME, await buildCandidateTemplate());
  });

  router.post('/tests/:id/questions/import/preview', singleFileUpload, async (req, res) => {
    requireTest(req.params.id);
    res.json(await parseQuestionFile(uploadedFile(req)));
  });

  router.get('/tests/:id/questions/export.xlsx', async (req, res) => {
    const test = requireTest(req.params.id);
    const data = await buildQuestionsExport(listQuestions(ctx.db, test.id), { testTitle: test.title });
    sendDownload(res, `${fileSlug(test.title)}-questions.xlsx`, XLSX_MIME, data);
  });

  router.post('/tests/:id/candidates/import/preview', singleFileUpload, async (req, res) => {
    const test = requireTest(req.params.id);
    const existing = ctx.db
      .prepare('SELECT lower(email) AS email FROM candidates WHERE test_id = ?')
      .all(test.id) as {
      email: string;
    }[];
    res.json(
      await parseCandidateFile(uploadedFile(req), { existingEmails: new Set(existing.map((r) => r.email)) }),
    );
  });

  router.get('/tests/:id/candidates/export.xlsx', async (req, res) => {
    const test = requireTest(req.params.id);
    const origin = publicOrigin(ctx, req);
    const rows = ctx.db
      .prepare(
        `SELECT c.*, a.status AS attempt_status
           FROM candidates c LEFT JOIN attempts a ON a.candidate_id = c.id
          WHERE c.test_id = ? ORDER BY c.name COLLATE NOCASE, c.id`,
      )
      .all(test.id) as (CandidateRow & { attempt_status: 'in_progress' | 'submitted' | null })[];
    const linkRows: CandidateLinkRow[] = rows.map((row) => ({
      candidate: toCandidate(row, origin),
      status: (row.attempt_status ?? 'not_started') satisfies CandidateAttemptState,
    }));
    const data = await buildCandidateLinksExport({
      testTitle: test.title,
      durationMinutes: test.duration_minutes,
      rows: linkRows,
    });
    sendDownload(res, `${fileSlug(test.title)}-candidate-links.xlsx`, XLSX_MIME, data);
  });

  return router;
}
