import type { Request } from 'express';
import type { Config } from './config';
import type { Db } from './db';
import type { Logger } from './lib/logger';
import type { PythonRunner } from './sandbox/pool';

/** Everything a module needs, created once at startup (or per test) and passed to router factories. */
export interface AppContext {
  config: Config;
  db: Db;
  /** Current time in epoch ms. Always use this instead of Date.now() so tests can control the clock. */
  now: () => number;
  python: PythonRunner;
  logger: Logger;
  /** Set by startGrader(); wakes the grading loop after jobs are queued. No-op until the grader starts. */
  kickGrader: () => void;
}

/** Public origin for building absolute links (share link, personal links). */
export function publicOrigin(ctx: AppContext, req: Request): string {
  return ctx.config.baseUrl ?? `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}
