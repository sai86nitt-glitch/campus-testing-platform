import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { HttpError } from './errors';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Allowed hits per window per key. */
  max: number;
  /** Key for the request; return null to skip limiting. Default: client IP. */
  key?: (req: Request) => string | null;
  message?: string;
}

/**
 * Small fixed-window in-memory limiter (single-process app). Keys default to the client IP; remember that
 * a whole campus can sit behind one NAT address, so keep per-IP limits on candidate routes generous.
 */
export interface RateLimiter extends RequestHandler {
  /** Forgets every count. */
  reset(): void;
  /**
   * Takes back the hit this request was counted with. For limits that exist to stop guessing (sign-in): a
   * request that turned out to be legitimate must not use up the attempts of the people who make it often.
   */
  refund(req: Request): void;
}

export function rateLimit(options: RateLimitOptions): RateLimiter {
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();
  const keyOf = (req: Request) => (options.key ? options.key(req) : (req.ip ?? 'unknown'));
  const handler = (req: Request, _res: Response, next: NextFunction) => {
    const key = keyOf(req);
    if (key == null) return next();
    const now = Date.now();
    if (now - lastSweep > options.windowMs) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      lastSweep = now;
    }
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (bucket.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      _res.setHeader('Retry-After', String(retryAfter));
      return next(
        new HttpError('rate_limited', options.message ?? 'Too many requests. Please try again shortly.'),
      );
    }
    next();
  };
  const refund = (req: Request) => {
    const key = keyOf(req);
    const bucket = key == null ? undefined : buckets.get(key);
    if (bucket && bucket.count > 0) bucket.count--;
  };
  return Object.assign(handler, { reset: () => buckets.clear(), refund });
}
