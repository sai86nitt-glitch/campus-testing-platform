import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAttemptRow, listAnswerRows } from '../../db/queries';
import type { AnswerRow, AttemptRow, GradingJobRow } from '../../db/rows';
import {
  createHarness,
  seedAnswer,
  seedAttempt,
  seedCandidate,
  seedQuestion,
  seedSampleQuestions,
  seedTest,
  type Harness,
} from '../../testing';
import type { AnswerResponse, CodingQuestion, McqQuestion, SubjectiveQuestion } from '../../../shared/types';
import { gradeAttemptOnSubmit, recomputeAttemptScore, regradeTest, resetAttemptGrading } from './index';

const STARTER = 'a, b = map(int, input().split())\n';
const REAL_CODE = 'a, b = map(int, input().split())\nprint(a + b)\n';

interface Sample {
  testId: number;
  single: McqQuestion;
  multi: McqQuestion;
  subjective: SubjectiveQuestion;
  coding: CodingQuestion;
}

/** The sample set: single MCQ (2 marks, −0.5), multi-select MCQ (3), subjective (5), coding (10) = 20 marks. */
function sampleTest(h: Harness): Sample {
  const testId = seedTest(h.ctx).id;
  const [single, multi, subjective, coding] = seedSampleQuestions(h.ctx, testId);
  if (
    single?.type !== 'mcq' ||
    multi?.type !== 'mcq' ||
    subjective?.type !== 'subjective' ||
    coding?.type !== 'coding'
  ) {
    throw new Error('unexpected sample questions');
  }
  return { testId, single, multi, subjective, coding };
}

function newAttempt(h: Harness, testId: number): AttemptRow {
  return seedAttempt(h.ctx, seedCandidate(h.ctx, testId)).attempt;
}

/** Marks the attempt submitted and applies submit-time grading, as finalizeAttempt does. */
function submit(h: Harness, attemptId: number): void {
  h.ctx.db
    .prepare(
      "UPDATE attempts SET status = 'submitted', submit_reason = 'candidate', submitted_at = ? WHERE id = ?",
    )
    .run(h.ctx.now(), attemptId);
  gradeAttemptOnSubmit(h.ctx, attemptId);
}

function answerOf(h: Harness, attemptId: number, questionId: number): AnswerRow {
  const row = listAnswerRows(h.ctx.db, attemptId).find((a) => a.question_id === questionId);
  if (!row) throw new Error(`no answer for question ${questionId}`);
  return row;
}

function jobsOf(h: Harness, answerId?: number): GradingJobRow[] {
  const all = h.ctx.db.prepare('SELECT * FROM grading_jobs ORDER BY id').all() as GradingJobRow[];
  return answerId === undefined ? all : all.filter((j) => j.answer_id === answerId);
}

function totals(h: Harness, attemptId: number) {
  const a = getAttemptRow(h.ctx.db, attemptId)!;
  return {
    gradingStatus: a.grading_status,
    score: a.score,
    max: a.max_score,
    mcq: [a.score_mcq, a.max_mcq],
    subjective: [a.score_subjective, a.max_subjective],
    coding: [a.score_coding, a.max_coding],
    answered: a.answered_count,
    questions: a.question_count,
  };
}

function wrongOption(q: McqQuestion): string {
  return q.config.options.find((o) => !q.config.correctOptionIds.includes(o.id))!.id;
}

function setManual(h: Harness, answerId: number, score: number | null, comment = ''): void {
  h.ctx.db
    .prepare(
      'UPDATE answers SET manual_score = ?, graded_by = ?, graded_at = ?, grader_comment = ? WHERE id = ?',
    )
    .run(score, h.admin.id, h.ctx.now(), comment, answerId);
}

describe('gradeAttemptOnSubmit', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('creates an empty, zero-scored answer for every question the candidate never opened', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    submit(h, attempt.id);

    const answers = listAnswerRows(h.ctx.db, attempt.id);
    expect(answers.map((a) => a.question_id).sort()).toEqual(
      [s.single.id, s.multi.id, s.subjective.id, s.coding.id].sort(),
    );
    for (const a of answers) {
      expect(a).toMatchObject({
        response: null,
        auto_score: 0,
        manual_score: null,
        score: 0,
        grading_detail: null,
      });
    }
    expect(jobsOf(h)).toEqual([]);
    expect(totals(h, attempt.id)).toMatchObject({
      gradingStatus: 'complete',
      score: 0,
      max: 20,
      answered: 0,
      questions: 4,
    });
  });

  it('scores every MCQ outcome: exact match, wrong, partial, blank and negative marks', () => {
    const s = sampleTest(h);
    const multiNegative = seedQuestion(h.ctx, s.testId, {
      type: 'mcq',
      body: 'Which are even?',
      marks: 4,
      negativeMarks: 1,
      options: [{ text: '2' }, { text: '3' }, { text: '4' }, { text: '5' }],
      correctOptionIndexes: [0, 2],
    }) as McqQuestion;
    const [singleCorrect] = s.single.config.correctOptionIds;
    const [multiA, multiB] = s.multi.config.correctOptionIds;
    const [negA, negB] = multiNegative.config.correctOptionIds;

    const cases: { name: string; question: McqQuestion; selected: string[] | null; expected: number }[] = [
      { name: 'single: correct option', question: s.single, selected: [singleCorrect!], expected: 2 },
      {
        name: 'single: wrong option costs the negative marks',
        question: s.single,
        selected: [wrongOption(s.single)],
        expected: -0.5,
      },
      {
        name: 'single: correct plus another option is wrong',
        question: s.single,
        selected: [singleCorrect!, wrongOption(s.single)],
        expected: -0.5,
      },
      { name: 'single: empty selection', question: s.single, selected: [], expected: 0 },
      { name: 'single: no response at all', question: s.single, selected: null, expected: 0 },
      {
        name: 'single: only an option id that does not exist',
        question: s.single,
        selected: ['nope'],
        expected: 0,
      },
      {
        name: 'multi: exact set in another order',
        question: s.multi,
        selected: [multiB!, multiA!],
        expected: 3,
      },
      {
        name: 'multi: only one of the two (no partial credit, no negative marks set)',
        question: s.multi,
        selected: [multiA!],
        expected: 0,
      },
      {
        name: 'multi: wrong set without negative marks',
        question: s.multi,
        selected: [wrongOption(s.multi)],
        expected: 0,
      },
      {
        name: 'multi with negative marks: exact set',
        question: multiNegative,
        selected: [negA!, negB!],
        expected: 4,
      },
      { name: 'multi with negative marks: subset', question: multiNegative, selected: [negA!], expected: -1 },
      {
        name: 'multi with negative marks: superset',
        question: multiNegative,
        selected: [negA!, negB!, wrongOption(multiNegative)],
        expected: -1,
      },
    ];
    for (const c of cases) {
      const attempt = newAttempt(h, s.testId);
      if (c.selected)
        seedAnswer(h.ctx, attempt.id, c.question.id, { type: 'mcq', selectedOptionIds: c.selected });
      submit(h, attempt.id);
      expect(answerOf(h, attempt.id, c.question.id).auto_score, c.name).toBe(c.expected);
      expect(getAttemptRow(h.ctx.db, attempt.id)!.score, c.name).toBe(c.expected);
      expect(getAttemptRow(h.ctx.db, attempt.id)!.grading_status, c.name).toBe('complete');
    }
  });

  it('gives a blank subjective answer 0 and leaves a written one for manual marking', () => {
    const s = sampleTest(h);
    const texts: { text: string | null; auto: number | null; status: string }[] = [
      { text: null, auto: 0, status: 'complete' },
      { text: '', auto: 0, status: 'complete' },
      { text: '  \n\t ', auto: 0, status: 'complete' },
      { text: 'A process owns its address space.', auto: null, status: 'needs_review' },
    ];
    for (const t of texts) {
      const attempt = newAttempt(h, s.testId);
      if (t.text !== null)
        seedAnswer(h.ctx, attempt.id, s.subjective.id, { type: 'subjective', text: t.text });
      submit(h, attempt.id);
      expect(answerOf(h, attempt.id, s.subjective.id).auto_score, JSON.stringify(t.text)).toBe(t.auto);
      expect(getAttemptRow(h.ctx.db, attempt.id)!.grading_status, JSON.stringify(t.text)).toBe(t.status);
    }
  });

  it('scores blank or starter-only code 0 without a job, and queues exactly one job for real code', () => {
    const s = sampleTest(h);
    const blank: (string | null)[] = [
      null,
      '',
      '   \n\n',
      STARTER,
      `\r\n${STARTER.replace(/\n/g, '\r\n')}  \r\n`,
    ];
    for (const code of blank) {
      const attempt = newAttempt(h, s.testId);
      if (code !== null) seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code });
      submit(h, attempt.id);
      const answer = answerOf(h, attempt.id, s.coding.id);
      expect(answer, JSON.stringify(code)).toMatchObject({ auto_score: 0, grading_detail: null });
      expect(jobsOf(h, answer.id), JSON.stringify(code)).toEqual([]);
      expect(totals(h, attempt.id), JSON.stringify(code)).toMatchObject({
        gradingStatus: 'complete',
        answered: 0,
      });
    }

    h.clock.advance(1000);
    const attempt = newAttempt(h, s.testId);
    const answerId = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, attempt.id);
    expect(answerOf(h, attempt.id, s.coding.id)).toMatchObject({
      auto_score: null,
      grading_detail: null,
      score: null,
    });
    expect(jobsOf(h, answerId)).toEqual([
      expect.objectContaining({
        status: 'queued',
        tries: 0,
        error: null,
        created_at: h.ctx.now(),
        started_at: null,
        finished_at: null,
      }),
    ]);
    expect(totals(h, attempt.id)).toMatchObject({
      gradingStatus: 'pending',
      score: 0,
      coding: [0, 10],
      answered: 1,
    });
  });

  it('ignores a stored response of the wrong type instead of scoring it', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    seedAnswer(h.ctx, attempt.id, s.single.id, { type: 'subjective', text: 'not an option' });
    seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'subjective', text: 'print(1)' });
    submit(h, attempt.id);
    expect(answerOf(h, attempt.id, s.single.id).auto_score).toBe(0);
    expect(answerOf(h, attempt.id, s.coding.id).auto_score).toBe(0);
    expect(jobsOf(h)).toEqual([]);
  });

  it('never touches a manual score, and never leaves two jobs for one answer', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const mcqAnswer = seedAnswer(h.ctx, attempt.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    const codingAnswer = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    setManual(h, mcqAnswer, 1.25, 'half credit');
    submit(h, attempt.id);
    gradeAttemptOnSubmit(h.ctx, attempt.id);

    expect(answerOf(h, attempt.id, s.single.id)).toMatchObject({
      auto_score: 2,
      manual_score: 1.25,
      score: 1.25,
      graded_by: h.admin.id,
      grader_comment: 'half credit',
    });
    expect(jobsOf(h, codingAnswer).map((j) => j.status)).toEqual(['queued']);
    expect(totals(h, attempt.id)).toMatchObject({ score: 1.25, mcq: [1.25, 5] });
  });

  it('does nothing for an attempt that does not exist', () => {
    expect(() => gradeAttemptOnSubmit(h.ctx, 777)).not.toThrow();
    expect(h.ctx.db.prepare('SELECT COUNT(*) AS n FROM answers').get()).toEqual({ n: 0 });
  });
});

describe('recomputeAttemptScore', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  /** One attempt that answered everything: single correct, multi wrong, subjective written, real code. */
  function answeredAttempt(s: Sample) {
    const attempt = newAttempt(h, s.testId);
    const ids = {
      single: seedAnswer(h.ctx, attempt.id, s.single.id, {
        type: 'mcq',
        selectedOptionIds: s.single.config.correctOptionIds,
      }),
      multi: seedAnswer(h.ctx, attempt.id, s.multi.id, {
        type: 'mcq',
        selectedOptionIds: [wrongOption(s.multi)],
      }),
      subjective: seedAnswer(h.ctx, attempt.id, s.subjective.id, {
        type: 'subjective',
        text: 'Threads share memory.',
      }),
      coding: seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE }),
    };
    return { attempt, ids };
  }

  function finishJob(
    answerId: number,
    status: 'running' | 'done' | 'failed',
    autoScore: number | null,
  ): void {
    h.ctx.db.prepare('UPDATE grading_jobs SET status = ? WHERE answer_id = ?').run(status, answerId);
    h.ctx.db.prepare('UPDATE answers SET auto_score = ? WHERE id = ?').run(autoScore, answerId);
  }

  it('stores totals, per-type sub-totals and counts, and walks pending → needs_review → complete', () => {
    const s = sampleTest(h);
    const { attempt, ids } = answeredAttempt(s);
    submit(h, attempt.id);
    expect(totals(h, attempt.id)).toEqual({
      gradingStatus: 'pending',
      score: 2,
      max: 20,
      mcq: [2, 5],
      subjective: [0, 5],
      coding: [0, 10],
      answered: 4,
      questions: 4,
    });

    // Still pending while the job is running.
    finishJob(ids.coding, 'running', null);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'pending', score: 2 });

    // The coding job finished: only the subjective answer still waits for marks.
    finishJob(ids.coding, 'done', 7.5);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({
      gradingStatus: 'needs_review',
      score: 9.5,
      coding: [7.5, 10],
    });

    setManual(h, ids.subjective, 3.25);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toEqual({
      gradingStatus: 'complete',
      score: 12.75,
      max: 20,
      mcq: [2, 5],
      subjective: [3.25, 5],
      coding: [7.5, 10],
      answered: 4,
      questions: 4,
    });

    // Clearing the manual mark makes the answer wait for review again.
    setManual(h, ids.subjective, null);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({
      gradingStatus: 'needs_review',
      score: 9.5,
      subjective: [0, 5],
    });
  });

  it('reports needs_review when a coding job failed, and complete once an admin marks that answer', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const coding = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, attempt.id);
    expect(totals(h, attempt.id).gradingStatus).toBe('pending');

    finishJob(coding, 'failed', null);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'needs_review', score: 0 });

    setManual(h, coding, 6);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'complete', score: 6, coding: [6, 10] });
  });

  it('stays pending while a job is outstanding even when a manual score already covers that answer', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const coding = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, attempt.id);
    setManual(h, coding, 4);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'pending', score: 4 });
  });

  it('lets a manual score override the automatic one in the totals, including a manual 0', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const single = seedAnswer(h.ctx, attempt.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    const multi = seedAnswer(h.ctx, attempt.id, s.multi.id, {
      type: 'mcq',
      selectedOptionIds: s.multi.config.correctOptionIds,
    });
    submit(h, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ score: 5, mcq: [5, 5] });

    setManual(h, single, 0.5);
    setManual(h, multi, 0);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(answerOf(h, attempt.id, s.single.id)).toMatchObject({ auto_score: 2, manual_score: 0.5 });
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'complete', score: 0.5, mcq: [0.5, 5] });
  });

  it('stores a negative total as it is', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    seedAnswer(h.ctx, attempt.id, s.single.id, { type: 'mcq', selectedOptionIds: [wrongOption(s.single)] });
    submit(h, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({
      gradingStatus: 'complete',
      score: -0.5,
      mcq: [-0.5, 5],
      subjective: [0, 5],
    });
  });

  it('rounds sums of decimal marks to two places', () => {
    const testId = seedTest(h.ctx).id;
    const marks = [0.1, 0.2, 0.3];
    const questions = marks.map(
      (m) =>
        seedQuestion(h.ctx, testId, {
          type: 'mcq',
          body: `Worth ${m}`,
          marks: m,
          options: [{ text: 'yes' }, { text: 'no' }],
          correctOptionIndexes: [0],
        }) as McqQuestion,
    );
    const attempt = newAttempt(h, testId);
    for (const q of questions)
      seedAnswer(h.ctx, attempt.id, q.id, { type: 'mcq', selectedOptionIds: q.config.correctOptionIds });
    submit(h, attempt.id);
    // 0.1 + 0.2 + 0.3 is 0.6000000000000001 in floating point.
    expect(totals(h, attempt.id)).toMatchObject({ score: 0.6, max: 0.6, mcq: [0.6, 0.6] });
  });

  it('keeps an in-progress attempt without a score but with current maxima and counts', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    seedAnswer(h.ctx, attempt.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    seedAnswer(h.ctx, attempt.id, s.multi.id, { type: 'mcq', selectedOptionIds: [] });
    seedAnswer(h.ctx, attempt.id, s.subjective.id, { type: 'subjective', text: '   ' });
    seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: STARTER });
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toEqual({
      gradingStatus: 'pending',
      score: null,
      max: 20,
      mcq: [0, 5],
      subjective: [0, 5],
      coding: [0, 10],
      answered: 1,
      questions: 4,
    });

    seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    seedAnswer(h.ctx, attempt.id, s.subjective.id, { type: 'subjective', text: 'Now written.' });
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ score: null, gradingStatus: 'pending', answered: 3 });
  });

  it('picks up later edits to question marks', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    submit(h, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({ max: 20, coding: [0, 10], mcq: [0, 5] });
    h.ctx.db.prepare('UPDATE questions SET marks = 12.5 WHERE id = ?').run(s.coding.id);
    h.ctx.db.prepare('UPDATE questions SET marks = 1 WHERE id = ?').run(s.multi.id);
    recomputeAttemptScore(h.ctx, attempt.id);
    expect(totals(h, attempt.id)).toMatchObject({
      max: 20.5,
      coding: [0, 12.5],
      mcq: [0, 3],
      subjective: [0, 5],
    });
  });

  it('does nothing for an attempt that does not exist', () => {
    expect(() => recomputeAttemptScore(h.ctx, 31337)).not.toThrow();
  });
});

describe('resetAttemptGrading', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('clears scores, grader details and jobs of that attempt only, and resets its totals', () => {
    const s = sampleTest(h);
    const mine = newAttempt(h, s.testId);
    const other = newAttempt(h, s.testId);
    const responses: Record<string, AnswerResponse> = {
      single: { type: 'mcq', selectedOptionIds: s.single.config.correctOptionIds },
      subjective: { type: 'subjective', text: 'Threads share memory.' },
      coding: { type: 'coding', code: REAL_CODE },
    };
    for (const attempt of [mine, other]) {
      seedAnswer(h.ctx, attempt.id, s.single.id, responses.single!);
      seedAnswer(h.ctx, attempt.id, s.subjective.id, responses.subjective!);
      seedAnswer(h.ctx, attempt.id, s.coding.id, responses.coding!);
      submit(h, attempt.id);
      setManual(h, answerOf(h, attempt.id, s.subjective.id).id, 4, 'good');
      h.ctx.db
        .prepare('UPDATE answers SET auto_score = 5, grading_detail = \'{"kind":"coding"}\' WHERE id = ?')
        .run(answerOf(h, attempt.id, s.coding.id).id);
      h.ctx.db
        .prepare("UPDATE grading_jobs SET status = 'done' WHERE answer_id = ?")
        .run(answerOf(h, attempt.id, s.coding.id).id);
      recomputeAttemptScore(h.ctx, attempt.id);
    }
    expect(totals(h, mine.id)).toMatchObject({ gradingStatus: 'complete', score: 11 });
    const otherBefore = {
      attempt: getAttemptRow(h.ctx.db, other.id),
      answers: listAnswerRows(h.ctx.db, other.id),
      jobs: jobsOf(h),
    };

    // The attempt is still 'submitted' here: the reset must not depend on the status being flipped first.
    resetAttemptGrading(h.ctx, mine.id);

    for (const a of listAnswerRows(h.ctx.db, mine.id)) {
      expect(a).toMatchObject({
        auto_score: null,
        manual_score: null,
        score: null,
        graded_by: null,
        graded_at: null,
        grader_comment: '',
        grading_detail: null,
      });
    }
    // Responses are the candidate's work: they stay.
    expect(answerOf(h, mine.id, s.coding.id).response).toBe(JSON.stringify(responses.coding));
    expect(answerOf(h, mine.id, s.subjective.id).response).toBe(JSON.stringify(responses.subjective));
    expect(totals(h, mine.id)).toEqual({
      gradingStatus: 'pending',
      score: null,
      max: 20,
      mcq: [0, 5],
      subjective: [0, 5],
      coding: [0, 10],
      answered: 3,
      questions: 4,
    });
    expect(jobsOf(h, answerOf(h, mine.id, s.coding.id).id)).toEqual([]);

    expect(getAttemptRow(h.ctx.db, other.id)).toEqual(otherBefore.attempt);
    expect(listAnswerRows(h.ctx.db, other.id)).toEqual(otherBefore.answers);
    expect(jobsOf(h)).toEqual(
      otherBefore.jobs.filter((j) => j.answer_id === answerOf(h, other.id, s.coding.id).id),
    );
  });

  it('removes queued jobs too, so a reopened attempt is graded from scratch on the next submission', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const coding = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, attempt.id);
    expect(jobsOf(h, coding)).toHaveLength(1);

    h.ctx.db
      .prepare(
        "UPDATE attempts SET status = 'in_progress', submit_reason = NULL, submitted_at = NULL WHERE id = ?",
      )
      .run(attempt.id);
    resetAttemptGrading(h.ctx, attempt.id);
    expect(jobsOf(h)).toEqual([]);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'pending', score: null, answered: 1 });

    seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: STARTER });
    submit(h, attempt.id);
    expect(jobsOf(h)).toEqual([]);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'complete', score: 0, answered: 0 });
  });
});

describe('regradeTest', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  function setCorrectOptions(question: McqQuestion, correctOptionIds: string[]): void {
    h.ctx.db
      .prepare('UPDATE questions SET config = ? WHERE id = ?')
      .run(JSON.stringify({ ...question.config, correctOptionIds }), question.id);
  }

  it('re-scores MCQ answers of submitted attempts after an answer-key change and skips attempts in progress', () => {
    const s = sampleTest(h);
    const other = wrongOption(s.single);
    const pickedOld = newAttempt(h, s.testId);
    seedAnswer(h.ctx, pickedOld.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    submit(h, pickedOld.id);
    const pickedNew = newAttempt(h, s.testId);
    seedAnswer(h.ctx, pickedNew.id, s.single.id, { type: 'mcq', selectedOptionIds: [other] });
    submit(h, pickedNew.id);
    const inProgress = newAttempt(h, s.testId);
    const inProgressAnswer = seedAnswer(h.ctx, inProgress.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: [other],
    });
    expect(totals(h, pickedOld.id).score).toBe(2);
    expect(totals(h, pickedNew.id).score).toBe(-0.5);

    // The key turned out to be wrong.
    setCorrectOptions(s.single, [other]);
    const kick = vi.fn();
    h.ctx.kickGrader = kick;
    const result = regradeTest(h.ctx, s.testId);

    // Two MCQ questions in each of the two submitted attempts; nobody wrote code.
    expect(result).toEqual({ rescoredMcqAnswers: 4, queuedCodingAnswers: 0 });
    expect(answerOf(h, pickedOld.id, s.single.id).auto_score).toBe(-0.5);
    expect(answerOf(h, pickedNew.id, s.single.id).auto_score).toBe(2);
    expect(totals(h, pickedOld.id)).toMatchObject({ score: -0.5, mcq: [-0.5, 5], gradingStatus: 'complete' });
    expect(totals(h, pickedNew.id)).toMatchObject({ score: 2, mcq: [2, 5], gradingStatus: 'complete' });
    expect(kick).toHaveBeenCalledTimes(1);

    const untouched = listAnswerRows(h.ctx.db, inProgress.id);
    expect(untouched.map((a) => a.id)).toEqual([inProgressAnswer]);
    expect(untouched[0]!.auto_score).toBeNull();
    expect(totals(h, inProgress.id)).toMatchObject({ score: null, gradingStatus: 'pending' });
  });

  it('applies a marks change and leaves a manual override exactly as it was', () => {
    const s = sampleTest(h);
    const overridden = newAttempt(h, s.testId);
    const overriddenAnswer = seedAnswer(h.ctx, overridden.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    submit(h, overridden.id);
    const plain = newAttempt(h, s.testId);
    seedAnswer(h.ctx, plain.id, s.single.id, {
      type: 'mcq',
      selectedOptionIds: s.single.config.correctOptionIds,
    });
    submit(h, plain.id);
    h.clock.advance(5000);
    setManual(h, overriddenAnswer, 1.5, 'ambiguous wording');
    recomputeAttemptScore(h.ctx, overridden.id);
    const gradedAt = h.ctx.now();

    h.clock.advance(60_000);
    h.ctx.db.prepare('UPDATE questions SET marks = 4, negative_marks = 1 WHERE id = ?').run(s.single.id);
    expect(regradeTest(h.ctx, s.testId)).toEqual({ rescoredMcqAnswers: 4, queuedCodingAnswers: 0 });

    expect(answerOf(h, overridden.id, s.single.id)).toMatchObject({
      auto_score: 4,
      manual_score: 1.5,
      score: 1.5,
      graded_by: h.admin.id,
      graded_at: gradedAt,
      grader_comment: 'ambiguous wording',
    });
    expect(totals(h, overridden.id)).toMatchObject({ score: 1.5, max: 22, mcq: [1.5, 7] });
    expect(answerOf(h, plain.id, s.single.id)).toMatchObject({ auto_score: 4, manual_score: null });
    expect(totals(h, plain.id)).toMatchObject({ score: 4, max: 22, mcq: [4, 7] });
  });

  it('resets subjective auto scores by blankness and keeps manual marks', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const written = seedAnswer(h.ctx, attempt.id, s.subjective.id, {
      type: 'subjective',
      text: 'Threads share memory.',
    });
    submit(h, attempt.id);
    setManual(h, written, 3, 'ok');
    // Corrupt both auto scores to prove the re-grade restores them.
    h.ctx.db.prepare('UPDATE answers SET auto_score = 1 WHERE attempt_id = ?').run(attempt.id);

    regradeTest(h.ctx, s.testId);
    expect(answerOf(h, attempt.id, s.subjective.id)).toMatchObject({
      auto_score: null,
      manual_score: 3,
      score: 3,
      grader_comment: 'ok',
    });
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'complete', score: 3, subjective: [3, 5] });

    const blank = newAttempt(h, s.testId);
    submit(h, blank.id);
    h.ctx.db.prepare('UPDATE answers SET auto_score = NULL WHERE attempt_id = ?').run(blank.id);
    regradeTest(h.ctx, s.testId);
    expect(answerOf(h, blank.id, s.subjective.id).auto_score).toBe(0);
    expect(totals(h, blank.id)).toMatchObject({ gradingStatus: 'complete', score: 0 });
  });

  it('re-queues every non-blank coding answer with a clean slate and zero-scores blank ones', () => {
    const s = sampleTest(h);
    const coder = newAttempt(h, s.testId);
    const coderAnswer = seedAnswer(h.ctx, coder.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, coder.id);
    const starterOnly = newAttempt(h, s.testId);
    const starterAnswer = seedAnswer(h.ctx, starterOnly.id, s.coding.id, { type: 'coding', code: STARTER });
    submit(h, starterOnly.id);
    // Pretend an earlier grading run finished for one and left junk on the other.
    const staleDetail = JSON.stringify({
      kind: 'coding',
      cases: [],
      passedCount: 0,
      totalCount: 0,
      passedWeight: 0,
      totalWeight: 0,
      gradedAt: 1,
    });
    h.ctx.db
      .prepare('UPDATE answers SET auto_score = 10, grading_detail = ? WHERE id IN (?, ?)')
      .run(staleDetail, coderAnswer, starterAnswer);
    h.ctx.db
      .prepare("UPDATE grading_jobs SET status = 'done', tries = 1, finished_at = ? WHERE answer_id = ?")
      .run(h.ctx.now(), coderAnswer);
    setManual(h, coderAnswer, 8, 'style');
    recomputeAttemptScore(h.ctx, coder.id);
    expect(totals(h, coder.id)).toMatchObject({ gradingStatus: 'complete', score: 8 });

    h.clock.advance(1000);
    expect(regradeTest(h.ctx, s.testId)).toEqual({ rescoredMcqAnswers: 4, queuedCodingAnswers: 1 });

    expect(answerOf(h, coder.id, s.coding.id)).toMatchObject({
      auto_score: null,
      grading_detail: null,
      manual_score: 8,
      grader_comment: 'style',
    });
    expect(jobsOf(h, coderAnswer)).toEqual([
      expect.objectContaining({ status: 'queued', tries: 0, created_at: h.ctx.now(), finished_at: null }),
    ]);
    expect(totals(h, coder.id)).toMatchObject({ gradingStatus: 'pending', score: 8, coding: [8, 10] });

    expect(answerOf(h, starterOnly.id, s.coding.id)).toMatchObject({ auto_score: 0, grading_detail: null });
    expect(jobsOf(h, starterAnswer)).toEqual([]);
    expect(totals(h, starterOnly.id)).toMatchObject({ gradingStatus: 'complete', score: 0 });

    // A second re-grade while the job is still queued must not add another one.
    expect(regradeTest(h.ctx, s.testId)).toEqual({ rescoredMcqAnswers: 4, queuedCodingAnswers: 1 });
    expect(jobsOf(h).map((j) => [j.answer_id, j.status])).toEqual([[coderAnswer, 'queued']]);
  });

  it('treats code as blank once the starter code is edited to match it', () => {
    const s = sampleTest(h);
    const attempt = newAttempt(h, s.testId);
    const answer = seedAnswer(h.ctx, attempt.id, s.coding.id, { type: 'coding', code: REAL_CODE });
    submit(h, attempt.id);
    expect(jobsOf(h, answer)).toHaveLength(1);
    h.ctx.db
      .prepare('UPDATE questions SET config = ? WHERE id = ?')
      .run(JSON.stringify({ ...s.coding.config, starterCode: REAL_CODE }), s.coding.id);

    expect(regradeTest(h.ctx, s.testId).queuedCodingAnswers).toBe(0);
    expect(jobsOf(h)).toEqual([]);
    expect(answerOf(h, attempt.id, s.coding.id).auto_score).toBe(0);
    expect(totals(h, attempt.id)).toMatchObject({ gradingStatus: 'complete', answered: 0 });
  });

  it('returns zero counts for a test without submitted attempts or an unknown test', () => {
    const s = sampleTest(h);
    newAttempt(h, s.testId);
    const kick = vi.fn();
    h.ctx.kickGrader = kick;
    expect(regradeTest(h.ctx, s.testId)).toEqual({ rescoredMcqAnswers: 0, queuedCodingAnswers: 0 });
    expect(regradeTest(h.ctx, 9999)).toEqual({ rescoredMcqAnswers: 0, queuedCodingAnswers: 0 });
    expect(h.ctx.db.prepare('SELECT COUNT(*) AS n FROM answers').get()).toEqual({ n: 0 });
  });

  it('only touches the attempts of the given test', () => {
    const a = sampleTest(h);
    const b = sampleTest(h);
    const inA = newAttempt(h, a.testId);
    seedAnswer(h.ctx, inA.id, a.single.id, {
      type: 'mcq',
      selectedOptionIds: a.single.config.correctOptionIds,
    });
    submit(h, inA.id);
    const inB = newAttempt(h, b.testId);
    seedAnswer(h.ctx, inB.id, b.single.id, {
      type: 'mcq',
      selectedOptionIds: b.single.config.correctOptionIds,
    });
    submit(h, inB.id);
    setCorrectOptions(a.single, [wrongOption(a.single)]);
    setCorrectOptions(b.single, [wrongOption(b.single)]);

    expect(regradeTest(h.ctx, a.testId)).toEqual({ rescoredMcqAnswers: 2, queuedCodingAnswers: 0 });
    expect(totals(h, inA.id).score).toBe(-0.5);
    expect(totals(h, inB.id).score).toBe(2);
  });
});
