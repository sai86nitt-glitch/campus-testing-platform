import { Router } from 'express';
import { currentAdmin } from '../../auth/middleware';
import type { AppContext } from '../../context';
import { audit, getTestRow } from '../../db/queries';
import { notFound } from '../../lib/errors';
import { errorFields } from '../../lib/logger';
import { idParam, parse } from '../../lib/validate';
import type { RouteResponse } from '../../../shared/api';
import { LIMITS, PYTHON } from '../../../shared/constants';
import { adminRunSchema } from '../../../shared/schemas';
import type { RunResult } from '../../../shared/types';
import { regradeTest } from './scoring';

/**
 * Admins use the run endpoint to produce expected outputs from a reference solution, so stdout has to
 * arrive complete up to the size a test case may store; only what could not be saved anyway is cut.
 */
function clipForTestCase(result: RunResult): RunResult {
  const max = LIMITS.testCaseOutputMaxChars;
  if (result.stdout.length <= max && result.stderr.length <= max) return result;
  return {
    ...result,
    stdout: result.stdout.slice(0, max),
    stderr: result.stderr.slice(0, max),
    outputTruncated: true,
  };
}

/** Routes relative to /api/admin (the admin session is already required there). */
export function createGradingRouter(ctx: AppContext): Router {
  const router = Router();

  router.post('/python/run', async (req, res) => {
    const body = parse(adminRunSchema, req.body);
    const results: RunResult[] = [];
    let spentMs = 0;
    // One input after another: a reference solution with 30 inputs must not occupy every sandbox worker
    // while candidates' answers are waiting to be graded.
    for (const input of body.inputs) {
      // The admin closed the page or the proxy gave up: nobody is left to read the remaining results.
      if (req.socket.destroyed) return;
      // The same total budget as grading one answer: 30 inputs at the longest time limit would otherwise
      // keep this request and a sandbox worker busy for half an hour.
      if (spentMs > PYTHON.maxGradingMsPerAnswer) {
        results.push({
          status: 'timeout',
          exitCode: null,
          stdout: '',
          stderr: `Not run: the inputs before this one used up the ${PYTHON.maxGradingMsPerAnswer / 1000} seconds that one request may take. Run the remaining inputs again on their own.`,
          timeMs: 0,
          outputTruncated: false,
        });
        continue;
      }
      try {
        const result = await ctx.python.run({
          code: body.code,
          stdin: input,
          timeLimitMs: body.timeLimitMs ?? PYTHON.defaultTimeLimitMs,
          maxOutputBytes: PYTHON.maxOutputBytes,
        });
        spentMs += result.timeMs;
        results.push(clipForTestCase(result));
      } catch (error) {
        ctx.logger.error('Admin code run failed', errorFields(error));
        results.push({
          status: 'internal_error',
          exitCode: null,
          stdout: '',
          stderr:
            'The Python runner could not run this code. Try again; if it keeps failing, check the server log.',
          timeMs: 0,
          outputTruncated: false,
        });
      }
    }
    const response: RouteResponse<'POST /api/admin/python/run'> = { results };
    res.json(response);
  });

  router.post('/tests/:id/regrade', (req, res) => {
    const id = idParam(req.params.id, 'Test');
    if (!getTestRow(ctx.db, id)) throw notFound('Test');
    const result = regradeTest(ctx, id);
    audit(ctx.db, ctx.now(), currentAdmin(req).id, 'test.regrade', 'test', id, result);
    const response: RouteResponse<'POST /api/admin/tests/:id/regrade'> = result;
    res.json(response);
  });

  return router;
}
