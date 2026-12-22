/**
 * Grading module — public surface.
 * Routes (relative to /api/admin): POST /python/run, POST /tests/:id/regrade.
 *
 *  - ./scoring  synchronous scoring and attempt totals (safe inside a caller's transaction)
 *  - ./grader   the asynchronous loop that runs coding answers in the sandbox
 *  - ./router   the two admin routes
 */
export { createGradingRouter } from './router';
export { gradeAttemptOnSubmit, recomputeAttemptScore, regradeTest, resetAttemptGrading } from './scoring';
export { MAX_GRADING_TRIES, startGrader, type GraderHandle } from './grader';
