import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, codingInput, count, mcqInput, questionsOf, subjectiveInput } from './fixtures';
import {
  createHarness,
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  TEST_EPOCH,
  type Harness,
} from '../../testing';
import type { TestRow } from '../../db/rows';
import { LIMITS, PYTHON } from '../../../shared/constants';
import type { CodingQuestion, McqQuestion, McqQuestionInput, Question } from '../../../shared/types';

let h: Harness;
let test: TestRow;
beforeEach(async () => {
  h = await createHarness();
  test = seedTest(h.ctx, { status: 'draft' });
});
afterEach(() => h.close());

const create = (body: object, testId = test.id) =>
  h.agent.post(`/api/admin/tests/${testId}/questions`).send(body);
const bulk = (body: object, testId = test.id) =>
  h.agent.post(`/api/admin/tests/${testId}/questions/bulk`).send(body);
const reorder = (orderedIds: unknown, testId = test.id) =>
  h.agent.post(`/api/admin/tests/${testId}/questions/reorder`).send({ orderedIds });
const put = (id: number, body: object) => h.agent.put(`/api/admin/questions/${id}`).send(body);
const seedMcq = (overrides: Partial<McqQuestionInput> = {}) =>
  seedQuestion(h.ctx, test.id, mcqInput(overrides)) as McqQuestion;
const startAttempt = () => seedAttempt(h.ctx, seedCandidate(h.ctx, test.id));
const testUpdatedAt = () =>
  h.ctx.db.prepare('SELECT updated_at FROM tests WHERE id = ?').pluck().get(test.id);

/** Fills the test with `n` minimal questions, quickly. */
function fill(n: number): void {
  const insert = h.ctx.db.prepare(
    `INSERT INTO questions (test_id, position, type, body, marks, config, created_at, updated_at)
     VALUES (?, ?, 'subjective', 'Q', 1, '{}', 0, 0)`,
  );
  h.ctx.db.transaction(() => {
    for (let i = 0; i < n; i++) insert.run(test.id, i);
  })();
}

function expectHasAttempts(res: { status: number; body: { error: { code: string } } }): void {
  expect(res.status).toBe(409);
  expect(res.body.error.code).toBe('has_attempts');
}

describe('GET /tests/:id/questions', () => {
  it('returns the questions in order with their admin-only data', async () => {
    const seeded = seedSampleQuestions(h.ctx, test.id);
    expect(await questionsOf(h, test.id)).toEqual(seeded);
  });

  it('answers 404 for an unknown test', async () => {
    await h.agent.get('/api/admin/tests/999/questions').expect(404);
  });
});

describe('POST /tests/:id/questions', () => {
  it('appends questions of every type', async () => {
    h.clock.advance(1000);
    const mcq = await create(mcqInput({ section: ' Aptitude ', negativeMarks: 0.5, difficulty: 'easy' }));
    expect(mcq.status).toBe(201);
    const { options, correctOptionIds } = mcq.body.question.config;
    expect(mcq.body.question).toMatchObject({
      testId: test.id,
      position: 0,
      type: 'mcq',
      section: 'Aptitude',
      marks: 2,
      negativeMarks: 0.5,
      difficulty: 'easy',
      config: { multiSelect: false },
      createdAt: TEST_EPOCH + 1000,
    });
    expect(options.map((o: { text: string }) => o.text)).toEqual(['1', '2', '3']);
    expect(new Set(options.map((o: { id: string }) => o.id)).size).toBe(3);
    expect(correctOptionIds).toEqual([options[1].id]);

    const subjective = await create(subjectiveInput({ maxWords: 100, modelAnswer: 'M' })).expect(201);
    expect(subjective.body.question).toMatchObject({
      position: 1,
      config: { maxWords: 100, modelAnswer: 'M' },
      negativeMarks: 0,
    });

    const coding = await create(codingInput({ starterCode: 'x = 1\r\n' })).expect(201);
    expect(coding.body.question).toMatchObject({
      position: 2,
      title: 'Echo',
      config: { starterCode: 'x = 1\n', referenceSolution: '', timeLimitMs: PYTHON.defaultTimeLimitMs },
      testCases: [
        { input: 'a\n', expectedOutput: 'a\n', isSample: true, weight: 1 },
        { input: 'b\n', expectedOutput: 'b\n', isSample: false, weight: 3 },
      ],
    });

    expect(await questionsOf(h, test.id)).toEqual([
      mcq.body.question,
      subjective.body.question,
      coding.body.question,
    ]);
    expect(testUpdatedAt()).toBe(TEST_EPOCH + 1000);
    expect(auditLog(h).map((e) => [e.action, e.entity_id])).toEqual([
      ['question.create', mcq.body.question.id],
      ['question.create', subjective.body.question.id],
      ['question.create', coding.body.question.id],
    ]);
  });

  it('issues its own option ids instead of taking them from the body', async () => {
    const res = await create(mcqInput({ options: [{ id: 'mine', text: 'a' }, { text: 'b' }] })).expect(201);
    expect(res.body.question.config.options.map((o: { id: string }) => o.id)).not.toContain('mine');
  });

  it.each([
    ['one option', mcqInput({ options: [{ text: 'a' }], correctOptionIndexes: [0] }), 'options'],
    [
      'too many options',
      mcqInput({ options: Array.from({ length: LIMITS.maxOptions + 1 }, (_, i) => ({ text: `o${i}` })) }),
      'options',
    ],
    ['equal options', mcqInput({ options: [{ text: 'a' }, { text: ' a ' }] }), 'options'],
    ['a blank option', mcqInput({ options: [{ text: 'a' }, { text: '' }] }), 'options.1.text'],
    ['no correct option', mcqInput({ correctOptionIndexes: [] }), 'correctOptionIndexes'],
    ['a correct option out of range', mcqInput({ correctOptionIndexes: [3] }), 'correctOptionIndexes'],
    ['a repeated correct option', mcqInput({ correctOptionIndexes: [1, 1] }), 'correctOptionIndexes'],
    [
      'single-select with two correct options',
      mcqInput({ correctOptionIndexes: [0, 1], multiSelect: false }),
      'multiSelect',
    ],
    ['negative marks above the marks', mcqInput({ marks: 1, negativeMarks: 1.5 }), 'negativeMarks'],
    ['zero marks', subjectiveInput({ marks: 0 }), 'marks'],
    ['marks with three decimals', subjectiveInput({ marks: 1.005 }), 'marks'],
    ['a blank body', subjectiveInput({ body: ' \n ' }), 'body'],
    ['a coding question without a title', codingInput({ title: ' ' }), 'title'],
    ['a time limit over the maximum', codingInput({ timeLimitMs: PYTHON.maxTimeLimitMs + 1 }), 'timeLimitMs'],
    [
      'a test case with zero weight',
      codingInput({ testCases: [{ input: '', expectedOutput: '', isSample: true, weight: 0 }] }),
      'testCases.0.weight',
    ],
    ['an unknown type', { ...subjectiveInput(), type: 'essay' }, 'type'],
  ])('rejects %s', async (_name, body, path) => {
    const res = await create(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(res.body.error.details.issues.map((i: { path: string }) => i.path)).toContain(path);
    expect(count(h, 'questions')).toBe(0);
  });

  it('enforces the question limit of a test', async () => {
    fill(LIMITS.maxQuestionsPerTest - 1);
    await create(subjectiveInput()).expect(201);
    const res = await create(subjectiveInput());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(res.body.error.message).toContain(String(LIMITS.maxQuestionsPerTest));
    expect(count(h, 'questions')).toBe(LIMITS.maxQuestionsPerTest);
  });

  it('is blocked once an attempt exists', async () => {
    seedMcq();
    startAttempt();
    expectHasAttempts(await create(subjectiveInput()));
    expect(count(h, 'questions')).toBe(1);
  });

  it('answers 404 for an unknown test', async () => {
    await create(subjectiveInput(), 999).expect(404);
  });
});

describe('POST /tests/:id/questions/bulk', () => {
  it('appends by default and returns the full list', async () => {
    const existing = seedMcq();
    const res = await bulk({ questions: [subjectiveInput({ body: 'New 1' }), codingInput()] });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(2);
    const questions = res.body.questions as Question[];
    expect(questions.map((q) => [q.position, q.type])).toEqual([
      [0, 'mcq'],
      [1, 'subjective'],
      [2, 'coding'],
    ]);
    expect(questions[0]).toEqual(existing);
    expect((questions[2] as CodingQuestion).testCases).toHaveLength(2);
    expect(await questionsOf(h, test.id)).toEqual(questions);
    expect(auditLog(h)).toMatchObject([
      {
        action: 'question.bulk_create',
        entity_id: test.id,
        detail: { mode: 'append', created: 2, removed: 0 },
      },
    ]);
  });

  it('replaces the existing questions and their test cases of this test only', async () => {
    const other = seedTest(h.ctx);
    const kept = seedSampleQuestions(h.ctx, other.id);
    seedSampleQuestions(h.ctx, test.id);
    const res = await bulk({ mode: 'replace', questions: [mcqInput(), subjectiveInput()] });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(2);
    expect((res.body.questions as Question[]).map((q) => [q.position, q.type])).toEqual([
      [0, 'mcq'],
      [1, 'subjective'],
    ]);
    expect(await questionsOf(h, other.id)).toEqual(kept);
    expect(count(h, 'test_cases')).toBe(3);
  });

  it.each(['append', 'replace'])('%s stores nothing when one question is invalid', async (mode) => {
    const before = seedSampleQuestions(h.ctx, test.id);
    const res = await bulk({ mode, questions: [subjectiveInput(), mcqInput({ correctOptionIndexes: [9] })] });
    expect(res.status).toBe(400);
    expect(res.body.error.details.issues).toMatchObject([{ path: 'questions.1.correctOptionIndexes' }]);
    expect(await questionsOf(h, test.id)).toEqual(before);
  });

  it.each(['append', 'replace'])('%s rolls back when the database fails half-way', async (mode) => {
    const before = seedSampleQuestions(h.ctx, test.id);
    h.ctx.db.exec(`CREATE TRIGGER fail BEFORE INSERT ON questions WHEN NEW.body = 'boom'
                   BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    const res = await bulk({ mode, questions: [subjectiveInput(), subjectiveInput({ body: 'boom' })] });
    expect(res.status).toBe(500);
    expect(await questionsOf(h, test.id)).toEqual(before);
    expect(auditLog(h)).toEqual([]);
  });

  it('enforces the question limit when appending, but not against replaced questions', async () => {
    fill(LIMITS.maxQuestionsPerTest - 1);
    const two = [subjectiveInput(), subjectiveInput()];
    const res = await bulk({ questions: two });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('conflict');
    expect(count(h, 'questions')).toBe(LIMITS.maxQuestionsPerTest - 1);
    await bulk({ mode: 'replace', questions: two }).expect(201);
    expect(count(h, 'questions')).toBe(2);
  });

  it.each(['append', 'replace'])('%s is blocked once an attempt exists', async (mode) => {
    const before = seedSampleQuestions(h.ctx, test.id);
    startAttempt();
    expectHasAttempts(await bulk({ mode, questions: [subjectiveInput()] }));
    expect(await questionsOf(h, test.id)).toEqual(before);
  });

  it('rejects an empty list, an unknown mode and an unknown test', async () => {
    await bulk({ questions: [] }).expect(400);
    await bulk({ mode: 'merge', questions: [subjectiveInput()] }).expect(400);
    await bulk({ questions: [subjectiveInput()] }, 999).expect(404);
  });
});

describe('PUT /questions/:id', () => {
  it('replaces the content, keeping position, creation time and option ids', async () => {
    seedMcq();
    const mcq = seedMcq({ section: 'Old', explanation: 'Old', difficulty: 'hard' });
    const [one, two, three] = mcq.config.options;
    h.clock.advance(1000);
    // Option "1" is removed, "3" moves first, "2" gets a new text and a new option is added.
    const res = await put(
      mcq.id,
      mcqInput({
        body: 'Edited',
        marks: 4,
        negativeMarks: 1,
        options: [
          { id: three!.id, text: '3' },
          { id: two!.id, text: 'two' },
          { text: 'new' },
          { id: 'forged', text: 'x' },
        ],
        correctOptionIndexes: [1, 2],
      }),
    );
    expect(res.status).toBe(200);
    const question = res.body.question as McqQuestion;
    expect(question).toMatchObject({
      id: mcq.id,
      position: 1,
      section: '',
      body: 'Edited',
      marks: 4,
      negativeMarks: 1,
      difficulty: null,
      explanation: '',
      createdAt: TEST_EPOCH,
      updatedAt: TEST_EPOCH + 1000,
    });
    const ids = question.config.options.map((o) => o.id);
    expect(ids.slice(0, 2)).toEqual([three!.id, two!.id]);
    expect(ids).not.toContain(one!.id);
    expect(ids).not.toContain('forged');
    expect(question.config).toMatchObject({ correctOptionIds: [ids[1], ids[2]], multiSelect: true });
    expect((await questionsOf(h, test.id))[1]).toEqual(question);
    expect(testUpdatedAt()).toBe(TEST_EPOCH + 1000);
    expect(auditLog(h)).toMatchObject([{ action: 'question.update', entity_id: mcq.id }]);
  });

  it('replaces the test cases of a coding question', async () => {
    const coding = seedQuestion(h.ctx, test.id, codingInput());
    const testCases = [{ input: 'z', expectedOutput: 'Z', isSample: false, weight: 2 }];
    const res = await put(coding.id, codingInput({ testCases, timeLimitMs: 2000 })).expect(200);
    expect(res.body.question).toMatchObject({ config: { timeLimitMs: 2000 }, testCases });
    expect(res.body.question.testCases).toHaveLength(1);
    expect(count(h, 'test_cases')).toBe(1);
  });

  it('keeps the ids of test cases that did not change, so stored results still match them', async () => {
    const coding = seedQuestion(h.ctx, test.id, codingInput()) as CodingQuestion;
    let res = await put(coding.id, codingInput({ body: 'Typo fixed' })).expect(200);
    expect(res.body.question.body).toBe('Typo fixed');
    expect(res.body.question.testCases).toEqual(coding.testCases);
    const changed = codingInput().testCases.map((c) => ({ ...c, isSample: true }));
    res = await put(coding.id, codingInput({ testCases: changed })).expect(200);
    expect(res.body.question.testCases.map((c: { isSample: boolean }) => c.isSample)).toEqual([true, true]);
  });

  it('changes the type while nobody has started', async () => {
    const coding = seedQuestion(h.ctx, test.id, codingInput());
    const res = await put(coding.id, mcqInput({ negativeMarks: 1 })).expect(200);
    expect(res.body.question).toMatchObject({ id: coding.id, type: 'mcq', negativeMarks: 1 });
    expect(count(h, 'test_cases')).toBe(0);
    const back = await put(coding.id, codingInput()).expect(200);
    expect(back.body.question).toMatchObject({ type: 'coding', negativeMarks: 0 });
    expect(back.body.question.testCases).toHaveLength(2);
  });

  it('rejects an invalid question and an unknown id', async () => {
    const mcq = seedMcq();
    const res = await put(mcq.id, mcqInput({ correctOptionIndexes: [7] }));
    expect(res.status).toBe(400);
    expect(await questionsOf(h, test.id)).toEqual([mcq]);
    const missing = await put(999, mcqInput());
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe('Question not found');
  });

  describe('with attempts', () => {
    it('still edits texts, order, answer key and marks of an MCQ', async () => {
      const mcq = seedMcq();
      startAttempt();
      const [one, two, three] = mcq.config.options;
      const res = await put(
        mcq.id,
        mcqInput({
          body: 'Better wording',
          marks: 3,
          negativeMarks: 0.25,
          section: 'S',
          difficulty: 'medium',
          explanation: 'E',
          options: [
            { id: two!.id, text: 'two' },
            { id: one!.id, text: '1' },
            { id: three!.id, text: '3' },
          ],
          correctOptionIndexes: [1],
        }),
      );
      expect(res.status).toBe(200);
      expect(res.body.question).toMatchObject({
        body: 'Better wording',
        marks: 3,
        negativeMarks: 0.25,
        section: 'S',
        difficulty: 'medium',
        explanation: 'E',
        config: {
          options: [
            { id: two!.id, text: 'two' },
            { id: one!.id, text: '1' },
            { id: three!.id, text: '3' },
          ],
          correctOptionIds: [one!.id],
        },
      });
    });

    it.each<[string, (o: McqQuestion['config']['options']) => { id?: string; text: string }[]]>([
      ['adding an option', (o) => [...o, { text: 'new' }]],
      ['removing an option', (o) => o.slice(0, 2)],
      ['swapping an option for a new one', (o) => [o[0]!, o[1]!, { text: 'new' }]],
      ['an unknown option id', (o) => [o[0]!, o[1]!, { id: 'forged', text: 'new' }]],
      [
        'the same option id twice',
        (o) => [
          { id: o[0]!.id, text: 'x' },
          { id: o[0]!.id, text: 'y' },
          { id: o[1]!.id, text: 'z' },
        ],
      ],
      ['options without ids', (o) => o.map(({ text }) => ({ text }))],
    ])('refuses %s', async (_name, change) => {
      const mcq = seedMcq();
      startAttempt();
      expectHasAttempts(await put(mcq.id, mcqInput({ options: change(mcq.config.options) })));
      expect(await questionsOf(h, test.id)).toEqual([mcq]);
    });

    it('refuses a type change', async () => {
      const mcq = seedMcq();
      startAttempt();
      expectHasAttempts(await put(mcq.id, subjectiveInput()));
      expect(await questionsOf(h, test.id)).toEqual([mcq]);
    });

    it('still edits test cases, time limit and code of a coding question', async () => {
      const coding = seedQuestion(h.ctx, test.id, codingInput());
      startAttempt();
      const edited = {
        starterCode: 's',
        referenceSolution: 'r',
        timeLimitMs: 3000,
        testCases: [{ input: 'q', expectedOutput: 'q', isSample: true, weight: 1 }],
      };
      const res = await put(coding.id, codingInput(edited)).expect(200);
      const { testCases, ...config } = edited;
      expect(res.body.question).toMatchObject({ config, testCases });
    });
  });
});

describe('DELETE /questions/:id', () => {
  it('deletes the question and closes the gap in the positions', async () => {
    const [a, b, c, d] = seedSampleQuestions(h.ctx, test.id);
    h.clock.advance(1000);
    const res = await h.agent.delete(`/api/admin/questions/${b!.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    const left = await questionsOf(h, test.id);
    expect(left.map((q) => [q.id, q.position])).toEqual([
      [a!.id, 0],
      [c!.id, 1],
      [d!.id, 2],
    ]);
    expect(testUpdatedAt()).toBe(TEST_EPOCH + 1000);
    expect(auditLog(h)).toMatchObject([{ action: 'question.delete', entity_id: b!.id }]);

    const added = await create(subjectiveInput()).expect(201);
    expect(added.body.question.position).toBe(3);
  });

  it('is blocked once an attempt exists', async () => {
    const mcq = seedMcq();
    startAttempt();
    expectHasAttempts(await h.agent.delete(`/api/admin/questions/${mcq.id}`));
    expect(count(h, 'questions')).toBe(1);
  });

  it('answers 404 for an unknown question', async () => {
    await h.agent.delete('/api/admin/questions/999').expect(404);
  });
});

describe('POST /tests/:id/questions/reorder', () => {
  it('stores the new order, also when attempts exist', async () => {
    const [a, b, c, d] = seedSampleQuestions(h.ctx, test.id).map((q) => q.id);
    const order = [d, b, a, c];
    const res = await reorder(order);
    expect(res.status).toBe(200);
    expect(res.body.questions.map((q: Question) => [q.id, q.position])).toEqual(
      order.map((id, i) => [id, i]),
    );
    expect((await questionsOf(h, test.id)).map((q) => q.id)).toEqual(order);
    expect(auditLog(h)).toMatchObject([{ action: 'question.reorder', entity_id: test.id }]);

    const { attempt } = startAttempt();
    await reorder([a, b, c, d]).expect(200);
    expect((await questionsOf(h, test.id)).map((q) => q.id)).toEqual([a, b, c, d]);
    const stored = h.ctx.db
      .prepare('SELECT question_order FROM attempts WHERE id = ?')
      .pluck()
      .get(attempt.id);
    expect(JSON.parse(stored as string)).toEqual(order);
  });

  it('refuses anything that is not a permutation of the questions', async () => {
    const [a, b, c, d] = seedSampleQuestions(h.ctx, test.id).map((q) => q.id) as [
      number,
      number,
      number,
      number,
    ];
    const foreign = seedQuestion(h.ctx, seedTest(h.ctx).id, mcqInput()).id;
    for (const order of [
      [d, c, b],
      [d, c, b, b],
      [d, c, b, a, a],
      [d, c, b, foreign],
      [d, c, b, a, foreign],
    ]) {
      const res = await reorder(order);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('bad_request');
    }
    expect((await questionsOf(h, test.id)).map((q) => q.id)).toEqual([a, b, c, d]);
  });

  it('rejects a malformed body and an unknown test', async () => {
    expect((await reorder([])).body.error.code).toBe('validation_error');
    expect((await reorder(['x'])).body.error.code).toBe('validation_error');
    await reorder([1], 999).expect(404);
  });
});

describe('a published test stays ready to take', () => {
  const setStatus = (status: 'draft' | 'published' | 'closed') =>
    h.ctx.db.prepare('UPDATE tests SET status = ? WHERE id = ?').run(status, test.id);
  const remove = (id: number) => h.agent.delete(`/api/admin/questions/${id}`);

  it('refuses to delete the only question and keeps it', async () => {
    const only = seedMcq();
    setStatus('published');
    const res = await remove(only.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_publishable');
    expect(res.body.error.message).toMatch(/only question/);
    expect(await questionsOf(h, test.id)).toHaveLength(1);
  });

  it('lets a question go while another one remains', async () => {
    const first = seedMcq();
    seedMcq({ body: 'Second' });
    setStatus('published');
    await remove(first.id).expect(200);
    expect((await questionsOf(h, test.id)).map((q) => q.body)).toEqual(['Second']);
  });

  it('refuses a coding question without test cases, whichever way it arrives', async () => {
    const coding = seedQuestion(h.ctx, test.id, codingInput()) as CodingQuestion;
    setStatus('published');
    const untestable = codingInput({ title: 'No cases', testCases: [] });

    const created = await create(untestable);
    expect(created.status).toBe(409);
    expect(created.body.error.code).toBe('not_publishable');
    expect(created.body.error.message).toMatch(
      /Question 2 \("No cases"\) is a coding question without test cases/,
    );

    const imported = await bulk({ mode: 'append', questions: [mcqInput(), untestable] });
    expect(imported.status).toBe(409);
    expect(imported.body.error.code).toBe('not_publishable');

    const saved = await put(coding.id, codingInput({ testCases: [] }));
    expect(saved.status).toBe(409);
    expect(saved.body.error.code).toBe('not_publishable');

    // Nothing of the three refused requests was stored.
    const questions = await questionsOf(h, test.id);
    expect(questions).toHaveLength(1);
    expect((questions[0] as CodingQuestion).testCases).toHaveLength(2);
  });

  it('leaves drafts and closed tests alone: they are checked when they are published', async () => {
    const only = seedMcq();
    await create(codingInput({ testCases: [] })).expect(201);
    setStatus('closed');
    await create(codingInput({ title: 'Later', testCases: [] })).expect(201);
    await remove(only.id).expect(200);
    const publish = await h.agent.post(`/api/admin/tests/${test.id}/status`).send({ status: 'published' });
    expect(publish.status).toBe(409);
    expect(publish.body.error.code).toBe('not_publishable');
  });
});
