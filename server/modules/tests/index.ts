/**
 * Tests module — public surface.
 * Routes (relative to /api/admin): tests CRUD + status + duplicate, questions CRUD + bulk + reorder,
 * candidates create / bulk / patch / delete. See shared/api.ts.
 */
import { Router } from 'express';
import type { AppContext } from '../../context';
import type { TestDetail } from '../../../shared/types';

export function createTestsRouter(_ctx: AppContext): Router {
  return Router(); // TODO(tests module)
}

/** Full admin view of a test, or undefined when it does not exist. `origin` is used for shareUrl. */
export function loadTestDetail(_ctx: AppContext, _testId: number, _origin: string): TestDetail | undefined {
  throw new Error('not implemented'); // TODO(tests module)
}
