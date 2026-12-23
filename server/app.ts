import compression from 'compression';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import { createAuthRouter } from './auth/router';
import { requireAdmin } from './auth/middleware';
import type { AppContext } from './context';
import { HttpError } from './lib/errors';
import { requireSameOrigin } from './lib/http';
import { errorFields } from './lib/logger';
import { createExamRouter } from './modules/exam';
import { createGradingRouter } from './modules/grading';
import { createImporterRouter } from './modules/importer';
import { createResultsRouter } from './modules/results';
import { createTestsRouter } from './modules/tests';
import { mountStatic } from './static';
import type { RouteResponse } from '../shared/api';
import { LIMITS } from '../shared/constants';
import type { ApiErrorBody } from '../shared/types';

export const APP_VERSION = '0.1.0';

const BULK_IMPORT_ROUTE = /^\/admin\/tests\/[^/]+\/(questions|candidates)\/bulk\/?$/;

/**
 * Builds the Express app. This is the only place routers are mounted:
 *   /api/public/*, /api/candidate/*, /api/attempt/*   → exam router (paths relative to /api)
 *   /api/admin/*                                     → auth router, then (session required) module routers
 *                                                      (paths relative to /api/admin)
 */
export function createApp(ctx: AppContext): Express {
  const app = express();
  app.set('trust proxy', ctx.config.trustProxy);
  app.disable('x-powered-by');
  app.set('etag', false);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
          workerSrc: ["'self'", 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      // Personal links carry the candidate's token in the path: never leak them in Referer headers.
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: { maxAge: 15552000, includeSubDomains: false },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'fullscreen=(self), window-management=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    );
    next();
  });

  const api = express.Router();
  api.use(compression());
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Bulk imports carry a whole question paper as JSON: they get a larger limit, but only after the admin
  // session check further down, so an anonymous client can never make the server buffer a large body.
  const smallJson = express.json({ limit: LIMITS.jsonBodyMaxBytes });
  api.use((req, res, next) => (BULK_IMPORT_ROUTE.test(req.path) ? next() : smallJson(req, res, next)));

  api.get('/public/app', (_req, res) => {
    const response: RouteResponse<'GET /api/public/app'> = {
      appName: ctx.config.appName,
      version: APP_VERSION,
    };
    res.json(response);
  });
  api.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  api.use(createExamRouter(ctx));

  const admin = express.Router();
  admin.use(requireSameOrigin(ctx));
  admin.use(createAuthRouter(ctx));
  admin.use(requireAdmin(ctx));
  admin.use(express.json({ limit: LIMITS.adminBulkJsonBodyMaxBytes }));
  admin.use(createTestsRouter(ctx));
  admin.use(createImporterRouter(ctx));
  admin.use(createGradingRouter(ctx));
  admin.use(createResultsRouter(ctx));
  api.use('/admin', admin);

  const apiNotFound: RequestHandler = (_req, _res, next) =>
    next(new HttpError('not_found', 'Route not found'));
  api.use(apiNotFound);
  app.use('/api', api);

  mountStatic(app, ctx);

  app.use(errorHandler(ctx));
  return app;
}

function errorHandler(ctx: AppContext): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let status = 500;
    let body: ApiErrorBody = {
      error: { code: 'internal_error', message: 'Something went wrong on the server' },
    };
    if (err instanceof HttpError) {
      status = err.status;
      body = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      };
    } else if (err instanceof URIError) {
      // Express could not decode a path parameter (e.g. "%E0%A4%A"): a malformed address, not a server fault.
      status = 400;
      body = { error: { code: 'bad_request', message: 'The address is not valid' } };
    } else if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
      status = 413;
      body = { error: { code: 'payload_too_large', message: 'The request or file is too large' } };
    } else if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      status = 400;
      body = { error: { code: 'bad_request', message: 'The request body is not valid JSON' } };
    } else if (typeof err?.code === 'string' && err.code.startsWith('LIMIT_')) {
      status = 400;
      body = { error: { code: 'bad_request', message: 'Unexpected upload' } };
    } else {
      // A share link or a personal link in the path is a credential: it does not belong in a log file.
      const path = req.path.replace(/^(\/api\/(?:candidate|public\/tests)\/)[^/]+/, '$1…');
      ctx.logger.error('Unhandled error', { method: req.method, path, ...errorFields(err) });
    }
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(status).json(body);
  };
}
