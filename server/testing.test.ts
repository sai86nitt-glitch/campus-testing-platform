import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listAnswerRows, listProctorEventRows, getAttemptRow } from './db/queries';
import {
  createHarness,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedEvent,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from './testing';

describe('test seeding helpers', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('builds a consistent test → questions → candidate → attempt → answers → events graph', () => {
    const test = seedTest(h.ctx, { durationMinutes: 30, settings: { proctoring: { maxViolations: 2 } } });
    expect(test.status).toBe('published');
    expect(JSON.parse(test.settings).proctoring).toMatchObject({ maxViolations: 2, requireFullscreen: true });

    const questions = seedSampleQuestions(h.ctx, test.id);
    expect(questions.map((q) => [q.type, q.position])).toEqual([
      ['mcq', 0],
      ['mcq', 1],
      ['subjective', 2],
      ['coding', 3],
    ]);
    const [single, multi, , coding] = questions;
    if (single!.type !== 'mcq' || multi!.type !== 'mcq' || coding!.type !== 'coding')
      throw new Error('unexpected types');
    expect(single!.config.multiSelect).toBe(false);
    expect(multi!.config.multiSelect).toBe(true);
    expect(multi!.config.correctOptionIds).toHaveLength(2);
    expect(coding!.testCases.map((c) => c.isSample)).toEqual([true, false, false]);
    expect(coding!.config.starterCode).toBe('a, b = map(int, input().split())\n');

    const candidate = seedCandidate(h.ctx, test.id, { email: 'Asha@Example.com' });
    expect(candidate.email).toBe('asha@example.com');
    const { attempt, token } = seedAttempt(h.ctx, candidate);
    expect(token).toHaveLength(43);
    expect(attempt.deadline_at - attempt.started_at).toBe(30 * 60_000);
    expect(JSON.parse(attempt.question_order)).toEqual(questions.map((q) => q.id));

    const answerId = seedAnswer(h.ctx, attempt.id, single!.id, {
      type: 'mcq',
      selectedOptionIds: [single!.config.correctOptionIds[0]!],
    });
    expect(seedAnswer(h.ctx, attempt.id, single!.id, null)).toBe(answerId);
    expect(listAnswerRows(h.ctx.db, attempt.id)).toHaveLength(1);

    seedEvent(h.ctx, attempt.id, 'tab_switch', { durationMs: 4000 });
    seedEvent(h.ctx, attempt.id, 'paste_blocked');
    expect(getAttemptRow(h.ctx.db, attempt.id)!.violation_count).toBe(1);
    expect(
      listProctorEventRows(h.ctx.db, attempt.id)
        .map((e) => e.severity)
        .sort(),
    ).toEqual(['violation', 'warning']);
  });
});
