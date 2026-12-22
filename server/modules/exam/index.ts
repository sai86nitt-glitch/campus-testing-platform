/**
 * Exam module — everything a candidate's browser talks to.
 * Routes (relative to /api): GET /public/tests/:shareToken, POST /public/tests/:shareToken/register,
 * GET /candidate/:inviteToken, POST /candidate/:inviteToken/start, GET /attempt, POST /attempt/sync,
 * POST /attempt/submit. See shared/api.ts and docs/SPEC.md §3, §6, §7.
 *
 *  - ./availability  when a test can be started, and the public description of a test
 *  - ./registration  self-registration through the share link
 *  - ./attempts      lazy expiry, attempt-token authentication, start and resume
 *  - ./payload       the exam as the candidate sees it (never anything from SPEC §11)
 *  - ./sync          answers, time per question, proctoring events, submit
 */
import { Router, type ErrorRequestHandler } from 'express';
import type { AppContext } from '../../context';
import {
  getCandidateRow,
  getCandidateRowByInviteToken,
  getTestRow,
  getTestRowByShareToken,
} from '../../db/queries';
import type { CandidateRow } from '../../db/rows';
import { HttpError } from '../../lib/errors';
import { clientIp } from '../../lib/http';
import { rateLimit } from '../../lib/rate-limit';
import { parse } from '../../lib/validate';
import type { RouteResponse } from '../../../shared/api';
import { startSchema, syncSchema } from '../../../shared/schemas';
import { authenticateAttempt, getCandidateAttempt, startOrResumeAttempt } from './attempts';
import { publicTestInfo } from './availability';
import { buildExamPayload } from './payload';
import { registerCandidate, unknownTestLink } from './registration';
import { submitAttempt, syncAttempt } from './sync';

const RATE_WINDOW_MS = 15 * 60_000;
// Per address and deliberately generous: a whole college often reaches the server through one NAT
// address, and a few hundred students opening the same link in the same minute is the normal case.
const RATE_LIMITS = { publicTest: 3000, register: 1000, candidateHome: 3000, start: 1000 } as const;
const RATE_LIMIT_MESSAGE = 'Too many requests from your network right now. Wait a few minutes and try again.';

/** A path parameter as a plain string; anything else is a token that matches nothing. */
const pathToken = (value: unknown): string => (typeof value === 'string' ? value : '');

function requireCandidate(ctx: AppContext, inviteToken: unknown): CandidateRow {
  const candidate = getCandidateRowByInviteToken(ctx.db, pathToken(inviteToken));
  if (!candidate) {
    throw new HttpError(
      'not_found',
      'This personal test link is not valid. Check the link you were sent, or ask the organisers for your link.',
    );
  }
  return candidate;
}

/**
 * A link that was cut off or mangled on its way to the student ("…/c/abc%") is not valid percent-encoding.
 * Express fails to decode such a path parameter before any handler runs; for the candidate it is one more
 * link that does not work, not a server fault. Only errors raised inside this router arrive here.
 */
const malformedLink: ErrorRequestHandler = (err, _req, _res, next) => {
  next(
    err instanceof URIError
      ? new HttpError('not_found', 'This link is not valid. Check the link you were given and try again.')
      : err,
  );
};

export function createExamRouter(ctx: AppContext): Router {
  const router = Router();
  const limit = (max: number) => rateLimit({ windowMs: RATE_WINDOW_MS, max, message: RATE_LIMIT_MESSAGE });

  // ── public (share link) ──

  router.get('/public/tests/:shareToken', limit(RATE_LIMITS.publicTest), (req, res) => {
    const test = getTestRowByShareToken(ctx.db, pathToken(req.params.shareToken));
    if (!test) throw unknownTestLink();
    const response: RouteResponse<'GET /api/public/tests/:shareToken'> = { test: publicTestInfo(ctx, test) };
    res.json(response);
  });

  router.post('/public/tests/:shareToken/register', limit(RATE_LIMITS.register), (req, res) => {
    const result = registerCandidate(ctx, pathToken(req.params.shareToken), req.body);
    const response: RouteResponse<'POST /api/public/tests/:shareToken/register'> = {
      inviteToken: result.inviteToken,
    };
    res.status(result.created ? 201 : 200).json(response);
  });

  // ── candidate (personal link) ──

  router.get('/candidate/:inviteToken', limit(RATE_LIMITS.candidateHome), (req, res) => {
    const candidate = requireCandidate(ctx, req.params.inviteToken);
    const test = getTestRow(ctx.db, candidate.test_id)!;
    const attempt = getCandidateAttempt(ctx, candidate.id);
    const now = ctx.now();
    const response: RouteResponse<'GET /api/candidate/:inviteToken'> = {
      candidate: { name: candidate.name, email: candidate.email },
      test: { ...publicTestInfo(ctx, test), instructions: test.instructions },
      attemptState: attempt ? attempt.status : 'not_started',
      remainingMs: attempt?.status === 'in_progress' ? Math.max(0, attempt.deadline_at - now) : null,
      submittedAt: attempt?.status === 'submitted' ? attempt.submitted_at : null,
      submitReason: attempt?.status === 'submitted' ? attempt.submit_reason : null,
    };
    res.json(response);
  });

  router.post('/candidate/:inviteToken/start', limit(RATE_LIMITS.start), (req, res) => {
    const candidate = requireCandidate(ctx, req.params.inviteToken);
    const body = parse(startSchema, req.body);
    const result = startOrResumeAttempt(ctx, candidate, body.clientInfo, {
      ip: clientIp(req),
      userAgent: req.get('user-agent'),
    });
    const response: RouteResponse<'POST /api/candidate/:inviteToken/start'> = result.response;
    res.status(result.created ? 201 : 200).json(response);
  });

  // ── attempt (Bearer attempt token) ──
  // No rate limit here: every candidate of a drive syncs every few seconds, often from one address.

  router.get('/attempt', (req, res) => {
    const attempt = authenticateAttempt(ctx, req);
    const test = getTestRow(ctx.db, attempt.test_id)!;
    const candidate = getCandidateRow(ctx.db, attempt.candidate_id)!;
    const response: RouteResponse<'GET /api/attempt'> = {
      exam: buildExamPayload(ctx, attempt, test, candidate),
    };
    res.json(response);
  });

  router.post('/attempt/sync', (req, res) => {
    const attempt = authenticateAttempt(ctx, req);
    const body = parse(syncSchema, req.body);
    const response: RouteResponse<'POST /api/attempt/sync'> = syncAttempt(ctx, attempt, body, clientIp(req));
    res.json(response);
  });

  router.post('/attempt/submit', (req, res) => {
    const attempt = authenticateAttempt(ctx, req);
    const body = parse(syncSchema, req.body);
    const response: RouteResponse<'POST /api/attempt/submit'> = submitAttempt(
      ctx,
      attempt,
      body,
      clientIp(req),
    );
    res.json(response);
  });

  router.use(malformedLink);
  return router;
}
