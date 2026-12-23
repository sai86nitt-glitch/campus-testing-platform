import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AppContext } from '../context';
import { HttpError } from '../lib/errors';
import { readCookie } from '../lib/http';
import type { AdminUser } from '../../shared/types';
import { ADMIN_COOKIE, authenticate } from './service';

declare module 'express-serve-static-core' {
  interface Request {
    /** Set by requireAdmin. */
    admin?: AdminUser;
    adminSessionId?: number;
  }
}

/** Requires a valid admin session; sets req.admin. */
export function requireAdmin(ctx: AppContext): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = readCookie(req, ADMIN_COOKIE);
    const session = token ? authenticate(ctx, token) : null;
    if (!session) return next(new HttpError('unauthenticated', 'Please sign in'));
    req.admin = session.admin;
    req.adminSessionId = session.sessionId;
    next();
  };
}

/** Use after requireAdmin. */
export const requireOwner: RequestHandler = (req, _res, next) => {
  if (req.admin?.role !== 'owner') return next(new HttpError('forbidden', 'Only an owner can do this'));
  next();
};

/** The signed-in admin of a request that passed requireAdmin. */
export function currentAdmin(req: Request): AdminUser {
  if (!req.admin) throw new HttpError('unauthenticated', 'Please sign in');
  return req.admin;
}
