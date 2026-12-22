import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTestDetail } from './index';
import { auditLog, codingInput, count, mcqInput, questionsOf } from './fixtures';
import {
  createHarness,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedEvent,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  TEST_EPOCH,
  type Harness,
} from '../../testing';
import { LIMITS, type TestStatus } from '../../../shared/constants';
import { DEFAULT_TEST_SETTINGS } from '../../../shared/defaults';
import type { TestDetail, TestSettings, TestSummary } from '../../../shared/types';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(() => h.close());

const customSettings: TestSettings = {
  shuffleQuestions: true,
  shuffleOptions: true,
  candidateFields: { rollNumber: 'required', college: 'hidden', branch: 'optional', phone: 'required' },
  proctoring: { ...DEFAULT_TEST_SETTINGS.proctoring, requireFullscreen: false, maxViolations: 0 },
};

const getTest = async (id: number) =>
  (await h.agent.get(`/api/admin/tests/${id}`).expect(200)).body.test as TestDetail;

describe('access control', () => {
  const routes = [
    ['get', '/tests'],
    ['post', '/tests'],
    ['get', '/tests/1'],
    ['patch', '/tests/1'],
    ['delete', '/tests/1'],
    ['post', '/tests/1/status'],
    ['post', '/tests/1/duplicate'],
    ['get', '/tests/1/questions'],
    ['post', '/tests/1/questions'],
    ['post', '/tests/1/questions/bulk'],
    ['post', '/tests/1/questions/reorder'],
    ['put', '/questions/1'],
    ['delete', '/questions/1'],
    ['post', '/tests/1/candidates'],
    ['post', '/tests/1/candidates/bulk'],
    ['patch', '/candidates/1'],
    ['delete', '/candidates/1'],
  ] as const;

  it.each(routes)('%s %s needs a session', async (method, path) => {
    const res = await h.anon[method](`/api/admin${path}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it('refuses a cross-site delete even with a session', async () => {
    const test = seedTest(h.ctx);
    const res = await h.agent.delete(`/api/admin/tests/${test.id}`).set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(count(h, 'tests')).toBe(1);
  });

  it.each([
    ['get', '/tests/999', undefined],
    ['patch', '/tests/999', { title: 'X' }],
    ['patch', '/tests/999', {}],
    ['delete', '/tests/999', undefined],
    ['post', '/tests/999/status', { status: 'draft' }],
    ['post', '/tests/999/duplicate', undefined],
    ['get', '/tests/abc', undefined],
  ] as const)('%s %s answers 404', async (method, path, body) => {
    seedTest(h.ctx);
    const res = await h.agent[method](`/api/admin${path}`).send(body);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'not_found', message: 'Test not found' });
  });
});

describe('GET /tests', () => {
  it('is empty without tests', async () => {
    const res = await h.agent.get('/api/admin/tests').expect(200);
    expect(res.body).toEqual({ tests: [] });
  });

  it('counts questions, marks, candidates and attempts per test, newest test first', async () => {
    const older = seedTest(h.ctx, { title: 'Older', accessMode: 'invite', durationMinutes: 45 });
    seedSampleQuestions(h.ctx, older.id);
    seedQuestion(h.ctx, older.id, mcqInput({ marks: 0.1 }));
    seedQuestion(h.ctx, older.id, mcqInput({ marks: 0.2 }));
    const candidates = [1, 2, 3, 4, 5, 6].map(() => seedCandidate(h.ctx, older.id));
    seedAttempt(h.ctx, candidates[0]!);
    const done = [1, 2, 3].map((i) => seedAttempt(h.ctx, candidates[i]!).attempt.id);
    for (const id of done) h.ctx.db.prepare("UPDATE attempts SET status = 'submitted' WHERE id = ?").run(id);

    h.clock.advance(1000);
    const newer = seedTest(h.ctx, { title: 'Newer', status: 'draft', startsAt: 5, endsAt: 10 });
    const sameInstant = seedTest(h.ctx, { title: 'Newest' });
    seedAttempt(h.ctx, seedCandidate(h.ctx, sameInstant.id));

    const res = await h.agent.get('/api/admin/tests').expect(200);
    const tests = res.body.tests as TestSummary[];
    expect(tests.map((t) => t.title)).toEqual(['Newest', 'Newer', 'Older']);
    expect(tests[2]).toEqual({
      id: older.id,
      title: 'Older',
      status: 'published',
      accessMode: 'invite',
      durationMinutes: 45,
      startsAt: null,
      endsAt: null,
      createdAt: TEST_EPOCH,
      updatedAt: TEST_EPOCH,
      questionCounts: { mcq: 4, subjective: 1, coding: 1, total: 6 },
      totalMarks: 20.3,
      candidateCount: 6,
      startedCount: 4,
      inProgressCount: 1,
      submittedCount: 3,
    });
    expect(tests[1]).toMatchObject({
      id: newer.id,
      startsAt: 5,
      endsAt: 10,
      questionCounts: { mcq: 0, subjective: 0, coding: 0, total: 0 },
      totalMarks: 0,
      candidateCount: 0,
      startedCount: 0,
    });
    expect(tests[0]).toMatchObject({
      candidateCount: 1,
      startedCount: 1,
      inProgressCount: 1,
      submittedCount: 0,
    });
  });

  it('runs the same number of queries however many tests there are', async () => {
    const countQueries = async (): Promise<number> => {
      const original = h.ctx.db.prepare.bind(h.ctx.db);
      let n = 0;
      h.ctx.db.prepare = ((sql: string) => {
        n += 1;
        return original(sql);
      }) as typeof h.ctx.db.prepare;
      await h.agent.get('/api/admin/tests').expect(200);
      h.ctx.db.prepare = original;
      return n;
    };
    seedSampleQuestions(h.ctx, seedTest(h.ctx).id);
    const withOne = await countQueries();
    for (let i = 0; i < 5; i++) seedSampleQuestions(h.ctx, seedTest(h.ctx).id);
    expect(await countQueries()).toBe(withOne);
  });
});

describe('POST /tests', () => {
  it('creates an open draft with defaults', async () => {
    const res = await h.agent.post('/api/admin/tests').send({ title: '  Campus 2026 ', durationMinutes: 90 });
    expect(res.status).toBe(201);
    const test = res.body.test as TestDetail;
    expect(test).toMatchObject({
      title: 'Campus 2026',
      status: 'draft',
      accessMode: 'open',
      description: '',
      instructions: '',
      durationMinutes: 90,
      accessCode: null,
      startsAt: null,
      endsAt: null,
      passPercent: null,
      settings: DEFAULT_TEST_SETTINGS,
      createdAt: TEST_EPOCH,
      updatedAt: TEST_EPOCH,
      hasAttempts: false,
    });
    expect(test.shareUrl).toBe(`http://test.local/t/${test.shareToken}`);
    expect(await getTest(test.id)).toEqual(test);
    expect(h.ctx.db.prepare('SELECT created_by FROM tests WHERE id = ?').pluck().get(test.id)).toBe(
      h.admin.id,
    );
    expect(auditLog(h)).toMatchObject([
      { action: 'test.create', admin_id: h.admin.id, entity_type: 'test', entity_id: test.id },
    ]);
  });

  it('gives every test its own URL-safe share token of at least 16 bytes', async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const res = await h.agent.post('/api/admin/tests').send({ title: 'T', durationMinutes: 1 }).expect(201);
      const token = res.body.test.shareToken as string;
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(Buffer.from(token, 'base64url').length).toBeGreaterThanOrEqual(16);
      tokens.add(token);
    }
    expect(tokens.size).toBe(3);
  });

  it('stores every field', async () => {
    const input = {
      title: 'Full',
      description: 'About',
      instructions: '# Read me',
      durationMinutes: 30,
      accessMode: 'invite',
      startsAt: TEST_EPOCH,
      endsAt: TEST_EPOCH + 1,
      passPercent: 40.5,
      settings: customSettings,
    };
    const res = await h.agent.post('/api/admin/tests').send({ ...input, accessCode: ' LET-ME-IN ' });
    expect(res.status).toBe(201);
    expect(res.body.test).toMatchObject({ ...input, accessCode: 'LET-ME-IN' });
  });

  it.each(['', '   ', null])('stores the access code %j as NULL', async (accessCode) => {
    const res = await h.agent.post('/api/admin/tests').send({ title: 'T', durationMinutes: 10, accessCode });
    expect(res.status).toBe(201);
    expect(h.ctx.db.prepare('SELECT access_code FROM tests').pluck().get()).toBeNull();
  });

  it.each([
    ['a blank title', { title: '  ' }, 'title'],
    ['a title over the limit', { title: 'x'.repeat(LIMITS.titleMaxChars + 1) }, 'title'],
    ['no duration', { durationMinutes: undefined }, 'durationMinutes'],
    ['a zero duration', { durationMinutes: 0 }, 'durationMinutes'],
    ['a duration over the limit', { durationMinutes: LIMITS.maxDurationMinutes + 1 }, 'durationMinutes'],
    ['an unknown access mode', { accessMode: 'secret' }, 'accessMode'],
    ['a pass mark over 100', { passPercent: 101 }, 'passPercent'],
    ['a window that ends before it starts', { startsAt: 20, endsAt: 10 }, 'endsAt'],
    ['incomplete settings', { settings: { shuffleQuestions: true } }, 'settings.proctoring'],
  ])('rejects %s', async (_name, overrides, path) => {
    const res = await h.agent
      .post('/api/admin/tests')
      .send({ title: 'T', durationMinutes: 10, ...overrides });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(res.body.error.details.issues.map((i: { path: string }) => i.path)).toContain(path);
    expect(count(h, 'tests')).toBe(0);
  });
});

describe('GET /tests/:id', () => {
  it('derives share links from the request when no base URL is configured', async () => {
    const other = await createHarness({ config: { baseUrl: null } });
    try {
      const test = seedTest(other.ctx);
      const res = await other.agent.get(`/api/admin/tests/${test.id}`).set('Host', 'exam.example:8080');
      expect(res.body.test.shareUrl).toBe(`http://exam.example:8080/t/${test.share_token}`);
    } finally {
      await other.close();
    }
  });

  it('reports attempts once one exists', async () => {
    const test = seedTest(h.ctx);
    const candidate = seedCandidate(h.ctx, test.id);
    expect((await getTest(test.id)).hasAttempts).toBe(false);
    seedAttempt(h.ctx, candidate);
    expect(await getTest(test.id)).toMatchObject({ hasAttempts: true, startedCount: 1, candidateCount: 1 });
  });

  it('lists one publish blocker per problem, naming the question by number and title', async () => {
    const test = seedTest(h.ctx, { status: 'draft' });
    let blockers = (await getTest(test.id)).publishBlockers;
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toContain('no questions');

    seedQuestion(h.ctx, test.id, mcqInput());
    seedQuestion(h.ctx, test.id, codingInput({ title: 'Alpha', testCases: [] }));
    seedQuestion(h.ctx, test.id, codingInput({ title: 'Fine' }));
    const beta = seedQuestion(h.ctx, test.id, codingInput({ title: 'Beta', testCases: [] }));
    blockers = (await getTest(test.id)).publishBlockers;
    expect(blockers).toHaveLength(2);
    expect(blockers[0]).toContain('Question 2 ("Alpha")');
    expect(blockers[1]).toContain('Question 4 ("Beta")');

    await h.agent
      .put(`/api/admin/questions/${beta.id}`)
      .send(codingInput({ title: 'Beta' }))
      .expect(200);
    expect((await getTest(test.id)).publishBlockers).toEqual([blockers[0]]);
  });

  it('is available to other modules as loadTestDetail', () => {
    const test = seedTest(h.ctx);
    expect(loadTestDetail(h.ctx, test.id, 'https://x.example')?.shareUrl).toBe(
      `https://x.example/t/${test.share_token}`,
    );
    expect(loadTestDetail(h.ctx, 999, 'https://x.example')).toBeUndefined();
  });
});

describe('PATCH /tests/:id', () => {
  it('changes only the fields present', async () => {
    const test = seedTest(h.ctx, {
      title: 'Before',
      description: 'Keep',
      accessCode: 'abc',
      passPercent: 50,
      startsAt: 100,
      endsAt: 200,
    });
    const before = await getTest(test.id);
    h.clock.advance(5000);
    const res = await h.agent
      .patch(`/api/admin/tests/${test.id}`)
      .send({ title: 'After', passPercent: null });
    expect(res.status).toBe(200);
    expect(res.body.test).toEqual({
      ...before,
      title: 'After',
      passPercent: null,
      updatedAt: TEST_EPOCH + 5000,
    });
    expect(await getTest(test.id)).toEqual(res.body.test);
    expect(auditLog(h)).toMatchObject([
      { action: 'test.update', entity_id: test.id, detail: { fields: ['title', 'passPercent'] } },
    ]);
  });

  it('replaces the whole settings object', async () => {
    const test = seedTest(h.ctx);
    const res = await h.agent.patch(`/api/admin/tests/${test.id}`).send({ settings: customSettings });
    expect(res.status).toBe(200);
    expect(res.body.test.settings).toEqual(customSettings);
  });

  it('trims the access code and clears it with whitespace or null', async () => {
    const test = seedTest(h.ctx, { accessCode: 'old' });
    const patch = async (accessCode: string | null) =>
      (await h.agent.patch(`/api/admin/tests/${test.id}`).send({ accessCode }).expect(200)).body.test
        .accessCode;
    expect(await patch(' new ')).toBe('new');
    expect(await patch('   ')).toBeNull();
    await patch('again');
    expect(await patch(null)).toBeNull();
  });

  it('checks the window against the stored other end', async () => {
    const test = seedTest(h.ctx, { startsAt: 1000, endsAt: 2000 });
    const patch = (body: object) => h.agent.patch(`/api/admin/tests/${test.id}`).send(body);
    for (const body of [{ endsAt: 1000 }, { endsAt: 500 }, { startsAt: 2000 }, { startsAt: 9, endsAt: 8 }]) {
      const res = await patch({ ...body, title: 'Nope' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: 'validation_error',
        details: { issues: [{ path: 'endsAt' }] },
      });
    }
    expect(await getTest(test.id)).toMatchObject({ title: 'Sample test', startsAt: 1000, endsAt: 2000 });

    // Moving both ends past the stored window, or removing one end, is fine.
    await patch({ startsAt: 3000, endsAt: 4000 }).expect(200);
    await patch({ startsAt: null }).expect(200);
    const res = await patch({ endsAt: 5 }).expect(200);
    expect(res.body.test).toMatchObject({ startsAt: null, endsAt: 5 });
  });

  it.each([
    { title: '' },
    { durationMinutes: 1.5 },
    { passPercent: -1 },
    { settings: null },
    { startsAt: 'soon' },
  ])('rejects %j', async (body) => {
    const test = seedTest(h.ctx);
    const res = await h.agent.patch(`/api/admin/tests/${test.id}`).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });
});

describe('POST /tests/:id/status', () => {
  const setStatus = (id: number, status: string) =>
    h.agent.post(`/api/admin/tests/${id}/status`).send({ status });

  function seedWith(status: TestStatus, options: { attempt?: boolean } = {}): number {
    const test = seedTest(h.ctx, { status });
    seedSampleQuestions(h.ctx, test.id);
    if (options.attempt) seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
    return test.id;
  }

  it.each([
    ['draft', 'published'],
    ['published', 'closed'],
    ['closed', 'published'],
    ['published', 'draft'],
    ['closed', 'draft'],
  ] as const)('moves %s to %s', async (from, to) => {
    const id = seedWith(from);
    h.clock.advance(1000);
    const res = await setStatus(id, to);
    expect(res.status).toBe(200);
    expect(res.body.test).toMatchObject({ id, status: to, updatedAt: TEST_EPOCH + 1000 });
    expect((await getTest(id)).status).toBe(to);
    expect(auditLog(h)).toMatchObject([{ action: 'test.status', entity_id: id, detail: { from, to } }]);
  });

  it.each(['draft', 'published', 'closed'] as const)('%s to itself changes nothing', async (status) => {
    // No questions and an attempt: the checks of a real transition would refuse this.
    const test = seedTest(h.ctx, { status });
    seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
    h.clock.advance(1000);
    const res = await setStatus(test.id, status);
    expect(res.status).toBe(200);
    expect(res.body.test).toMatchObject({ status, updatedAt: TEST_EPOCH });
    expect(auditLog(h)).toEqual([]);
  });

  it.each([
    ['published', 'closed'],
    ['closed', 'published'],
  ] as const)('moves %s to %s with attempts present', async (from, to) => {
    const res = await setStatus(seedWith(from, { attempt: true }), to);
    expect(res.status).toBe(200);
    expect(res.body.test.status).toBe(to);
  });

  it.each(['draft', 'closed'] as const)('refuses to publish a %s test with blockers', async (from) => {
    const test = seedTest(h.ctx, { status: from });
    seedQuestion(h.ctx, test.id, codingInput({ title: 'Alpha', testCases: [] }));
    const res = await setStatus(test.id, 'published');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_publishable');
    const detail = await getTest(test.id);
    expect(res.body.error.details).toEqual({ blockers: detail.publishBlockers });
    expect(detail.publishBlockers).toHaveLength(1);
    expect(detail.status).toBe(from);
  });

  it('closes a published test even when it could not be published any more', async () => {
    const res = await setStatus(seedTest(h.ctx, { status: 'published' }).id, 'closed');
    expect(res.status).toBe(200);
  });

  it('refuses to close a draft', async () => {
    const id = seedWith('draft');
    const res = await setStatus(id, 'closed');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(res.body.error.message).toMatch(/publish it first/i);
    expect((await getTest(id)).status).toBe('draft');
  });

  it.each(['published', 'closed'] as const)('refuses %s to draft once an attempt exists', async (from) => {
    const id = seedWith(from, { attempt: true });
    const res = await setStatus(id, 'draft');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('has_attempts');
    expect((await getTest(id)).status).toBe(from);
  });

  it('rejects an unknown status', async () => {
    const res = await setStatus(seedWith('draft'), 'archived');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
  });
});

describe('POST /tests/:id/duplicate', () => {
  /** What a copy must share with its original: everything but ids and timestamps. */
  const content = (questions: Awaited<ReturnType<typeof questionsOf>>) =>
    questions.map(({ id: _id, testId: _testId, createdAt: _c, updatedAt: _u, ...question }) =>
      question.type === 'coding'
        ? { ...question, testCases: question.testCases.map(({ id: _caseId, ...testCase }) => testCase) }
        : question,
    );

  it('copies settings, questions and test cases into an independent draft', async () => {
    const source = seedTest(h.ctx, {
      title: 'Round 1',
      description: 'D',
      instructions: 'I',
      status: 'closed',
      durationMinutes: 75,
      accessMode: 'invite',
      accessCode: 'code',
      passPercent: 60,
      startsAt: 1,
      endsAt: 2,
      settings: customSettings,
    });
    seedSampleQuestions(h.ctx, source.id);
    seedQuestion(
      h.ctx,
      source.id,
      mcqInput({ multiSelect: true, difficulty: 'hard', explanation: 'Because', title: 'T' }),
    );
    seedAttempt(h.ctx, seedCandidate(h.ctx, source.id));
    const sourceQuestions = await questionsOf(h, source.id);

    h.clock.advance(1000);
    const res = await h.agent.post(`/api/admin/tests/${source.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = res.body.test as TestDetail;
    expect(copy).toMatchObject({
      title: 'Copy of Round 1',
      description: 'D',
      instructions: 'I',
      status: 'draft',
      durationMinutes: 75,
      accessMode: 'invite',
      accessCode: 'code',
      passPercent: 60,
      startsAt: null,
      endsAt: null,
      settings: customSettings,
      candidateCount: 0,
      hasAttempts: false,
      createdAt: TEST_EPOCH + 1000,
    });
    expect(copy.id).not.toBe(source.id);
    expect(copy.shareToken).not.toBe(source.share_token);
    expect(h.ctx.db.prepare('SELECT created_by FROM tests WHERE id = ?').pluck().get(copy.id)).toBe(
      h.admin.id,
    );
    expect(auditLog(h)).toMatchObject([
      { action: 'test.duplicate', entity_id: copy.id, detail: { sourceTestId: source.id } },
    ]);

    const copied = await questionsOf(h, copy.id);
    expect(content(copied)).toEqual(content(sourceQuestions));
    const sourceIds = new Set(sourceQuestions.map((q) => q.id));
    expect(copied.some((q) => sourceIds.has(q.id))).toBe(false);

    // Changing the copy leaves the original alone, although the original has attempts.
    const coding = copied.find((q) => q.type === 'coding')!;
    await h.agent
      .put(`/api/admin/questions/${coding.id}`)
      .send(codingInput({ title: 'Changed', testCases: [] }))
      .expect(200);
    await h.agent.delete(`/api/admin/questions/${copied[0]!.id}`).expect(200);
    expect(await questionsOf(h, source.id)).toEqual(sourceQuestions);
    await h.agent.delete(`/api/admin/tests/${source.id}`).expect(200);
    expect(await questionsOf(h, copy.id)).toHaveLength(sourceQuestions.length - 1);
  });

  it('cuts the title to the limit without splitting a surrogate pair', async () => {
    const plain = seedTest(h.ctx, { title: 'x'.repeat(LIMITS.titleMaxChars) });
    let res = await h.agent.post(`/api/admin/tests/${plain.id}/duplicate`).expect(201);
    expect(res.body.test.title).toBe(`Copy of ${'x'.repeat(LIMITS.titleMaxChars - 8)}`);

    // The pair straddles the limit: its first half would be the last character kept.
    const pair = '\u{1F600}';
    const emoji = seedTest(h.ctx, { title: `${'x'.repeat(LIMITS.titleMaxChars - 9)}${pair}` });
    res = await h.agent.post(`/api/admin/tests/${emoji.id}/duplicate`).expect(201);
    expect(res.body.test.title).toBe(`Copy of ${'x'.repeat(LIMITS.titleMaxChars - 9)}`);
  });

  it('copies a test without questions', async () => {
    const res = await h.agent.post(`/api/admin/tests/${seedTest(h.ctx).id}/duplicate`).expect(201);
    expect(res.body.test.questionCounts.total).toBe(0);
  });
});

describe('DELETE /tests/:id', () => {
  it.each(['draft', 'published', 'closed'] as const)(
    'removes a %s test and everything under it',
    async (status) => {
      const other = seedTest(h.ctx);
      seedSampleQuestions(h.ctx, other.id);
      seedAttempt(h.ctx, seedCandidate(h.ctx, other.id));

      const test = seedTest(h.ctx, { status, title: 'Gone' });
      const questions = seedSampleQuestions(h.ctx, test.id);
      const { attempt } = seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
      seedAnswer(h.ctx, attempt.id, questions[2]!.id, { type: 'subjective', text: 'x' });
      seedEvent(h.ctx, attempt.id, 'tab_switch');

      const res = await h.agent.delete(`/api/admin/tests/${test.id}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      await h.agent.get(`/api/admin/tests/${test.id}`).expect(404);
      // Only the other test's rows are left.
      expect(count(h, 'tests')).toBe(1);
      expect(count(h, 'questions')).toBe(4);
      expect(count(h, 'test_cases')).toBe(3);
      expect(count(h, 'candidates')).toBe(1);
      expect(count(h, 'attempts')).toBe(1);
      expect(h.ctx.db.prepare('SELECT COUNT(*) FROM answers').pluck().get()).toBe(0);
      expect(h.ctx.db.prepare('SELECT COUNT(*) FROM proctor_events').pluck().get()).toBe(0);
      expect(auditLog(h)).toMatchObject([
        { action: 'test.delete', entity_id: test.id, detail: { title: 'Gone', questions: 4, attempts: 1 } },
      ]);
    },
  );
});
