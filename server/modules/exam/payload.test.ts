import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedCandidate, seedQuestion, seedTest, type Harness } from '../../testing';
import type {
  CodingQuestion,
  ExamCodingQuestion,
  ExamPayload,
  McqQuestion,
  StartResponse,
  SubjectiveQuestion,
} from '../../../shared/types';
import { clientEvent, createExamHarness, examClient } from './fixtures';

let h: Harness;
let client: ReturnType<typeof examClient>;

beforeEach(async () => {
  h = await createExamHarness();
  client = examClient(h);
});

afterEach(async () => {
  await h.close();
});

/** Markers planted in everything a candidate must never receive (SPEC §11). */
const SECRET = {
  explanation: 'EXPLANATION-ONLY-FOR-ADMINS',
  modelAnswer: 'MODEL-ANSWER-ONLY-FOR-EVALUATORS',
  referenceSolution: 'REFERENCE-SOLUTION-ONLY-FOR-ADMINS',
  hiddenInput: 'HIDDEN-CASE-INPUT',
  hiddenOutput: 'HIDDEN-CASE-OUTPUT',
};

function secretiveTest() {
  const test = seedTest(h.ctx, { settings: { shuffleOptions: true } });
  const single = seedQuestion(h.ctx, test.id, {
    type: 'mcq',
    section: 'Aptitude',
    body: 'Pick one',
    marks: 2,
    negativeMarks: 0.5,
    options: [{ text: 'red' }, { text: 'green' }, { text: 'blue' }, { text: 'black' }],
    correctOptionIndexes: [2],
    explanation: `${SECRET.explanation} (single)`,
    difficulty: 'hard',
  }) as McqQuestion;
  const multi = seedQuestion(h.ctx, test.id, {
    type: 'mcq',
    section: 'Aptitude',
    body: 'Pick several',
    marks: 3,
    options: [{ text: 'one' }, { text: 'two' }, { text: 'three' }, { text: 'four' }],
    correctOptionIndexes: [1, 3],
    explanation: `${SECRET.explanation} (multi)`,
  }) as McqQuestion;
  const written = seedQuestion(h.ctx, test.id, {
    type: 'subjective',
    section: 'Written',
    body: 'Explain',
    marks: 5,
    maxWords: 120,
    modelAnswer: SECRET.modelAnswer,
    explanation: `${SECRET.explanation} (written)`,
  }) as SubjectiveQuestion;
  const coding = seedQuestion(h.ctx, test.id, {
    type: 'coding',
    section: 'Coding',
    title: 'Echo',
    body: 'Print the input',
    marks: 10,
    starterCode: 'import sys\n',
    referenceSolution: `# ${SECRET.referenceSolution}\nimport sys\nprint(sys.stdin.read())\n`,
    timeLimitMs: 4000,
    explanation: `${SECRET.explanation} (coding)`,
    testCases: [
      { input: `${SECRET.hiddenInput}-1\n`, expectedOutput: `${SECRET.hiddenOutput}-1\n`, isSample: false },
      { input: 'SAMPLE-IN-1\n', expectedOutput: 'SAMPLE-OUT-1\n', isSample: true },
      {
        input: `${SECRET.hiddenInput}-2\n`,
        expectedOutput: `${SECRET.hiddenOutput}-2\n`,
        isSample: false,
        weight: 3,
      },
      { input: 'SAMPLE-IN-2\n', expectedOutput: 'SAMPLE-OUT-2\n', isSample: true },
    ],
  }) as CodingQuestion;
  const candidate = seedCandidate(h.ctx, test.id);
  return { test, single, multi, written, coding, candidate };
}

interface Leaf {
  path: string;
  key: string;
  value: unknown;
}

/** Every key and every primitive value of a JSON document, with the path that leads to it. */
function walk(value: unknown, path = '', out: { keys: Leaf[]; leaves: Leaf[] } = { keys: [], leaves: [] }) {
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      out.keys.push({ path: childPath, key, value: child });
      walk(child, childPath, out);
    }
  } else {
    out.leaves.push({ path, key: path.split('.').at(-1) ?? '', value });
  }
  return out;
}

const FORBIDDEN_KEYS =
  /correct|explanation|modelanswer|reference|solution|testcases|hidden|issample|weight|difficulty|config|score|percent|passed|grading/i;

function expectNoSecrets(body: unknown): void {
  const { keys, leaves } = walk(body);
  const text = JSON.stringify(body);
  for (const marker of Object.values(SECRET)) expect(text).not.toContain(marker);
  expect(keys.filter((entry) => FORBIDDEN_KEYS.test(entry.key)).map((entry) => entry.path)).toEqual([]);
  // Nothing sensitive hides in a value either (for example a serialised config).
  for (const leaf of leaves) {
    if (typeof leaf.value === 'string') expect(leaf.value).not.toMatch(/correctOptionIds|referenceSolution/);
  }
}

describe('what the candidate receives never contains the answer key', () => {
  it('builds each question from the candidate-facing fields only', async () => {
    const { single, multi, written, coding, candidate } = secretiveTest();
    const { exam }: StartResponse = (await client.start(candidate.invite_token)).body;

    const byId = new Map(exam.questions.map((q) => [q.id, q]));
    expect(Object.keys(byId.get(single.id)!).sort()).toEqual(
      ['body', 'id', 'marks', 'multiSelect', 'negativeMarks', 'options', 'section', 'title', 'type'].sort(),
    );
    expect(byId.get(single.id)).toMatchObject({
      type: 'mcq',
      multiSelect: false,
      negativeMarks: 0.5,
      marks: 2,
    });
    expect(byId.get(multi.id)).toMatchObject({ type: 'mcq', multiSelect: true, negativeMarks: 0 });
    expect(byId.get(written.id)).toEqual({
      id: written.id,
      type: 'subjective',
      section: 'Written',
      title: '',
      body: 'Explain',
      marks: 5,
      maxWords: 120,
    });
    expect(byId.get(coding.id)).toEqual({
      id: coding.id,
      type: 'coding',
      section: 'Coding',
      title: 'Echo',
      body: 'Print the input',
      marks: 10,
      starterCode: 'import sys\n',
      timeLimitMs: 4000,
      // Sample cases only, in their stored order, with nothing but input and expected output.
      sampleCases: [
        { input: 'SAMPLE-IN-1\n', expectedOutput: 'SAMPLE-OUT-1\n' },
        { input: 'SAMPLE-IN-2\n', expectedOutput: 'SAMPLE-OUT-2\n' },
      ],
    });
    for (const question of exam.questions) {
      if (question.type !== 'mcq') continue;
      for (const option of question.options) expect(Object.keys(option).sort()).toEqual(['id', 'text']);
    }
  });

  it('does not let a correct option be told apart from a wrong one', async () => {
    const { single, multi, candidate } = secretiveTest();
    const { exam }: StartResponse = (await client.start(candidate.invite_token)).body;
    const { leaves } = walk(exam);
    for (const question of [single, multi]) {
      for (const option of question.config.options) {
        // Each option id occurs exactly once in the whole payload: as the id of an option of its question.
        const places = leaves.filter((leaf) => leaf.value === option.id).map((leaf) => leaf.path);
        expect(places).toHaveLength(1);
        expect(places[0]).toMatch(/^questions\.\d+\.options\.\d+\.id$/);
      }
    }
  });

  it('keeps every secret out of every candidate-facing response of a whole attempt', async () => {
    const { test, single, written, coding, candidate } = secretiveTest();

    const publicInfo = await client.publicTest(test.share_token);
    const homeBefore = await client.home(candidate.invite_token);
    const started = await client.start(candidate.invite_token);
    const { attemptToken }: StartResponse = started.body;
    const synced = await client.sync(attemptToken, {
      currentQuestionId: coding.id,
      answers: [
        {
          questionId: single.id,
          response: { type: 'mcq', selectedOptionIds: [single.config.options[0]!.id] },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: written.id,
          response: { type: 'subjective', text: 'My answer' },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: coding.id,
          response: { type: 'coding', code: 'print(input())' },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
      events: [clientEvent(h, 'tab_switch', { durationMs: 1000 })],
    });
    const reloaded = await client.exam(attemptToken);
    const resumed = await client.start(candidate.invite_token);
    const submitted = await client.submit(resumed.body.attemptToken);
    const finished = await client.exam(resumed.body.attemptToken);
    const homeAfter = await client.home(candidate.invite_token);

    const responses = {
      publicInfo,
      homeBefore,
      started,
      synced,
      reloaded,
      resumed,
      submitted,
      finished,
      homeAfter,
    };
    for (const [name, res] of Object.entries(responses)) {
      expect(res.status, name).toBeLessThan(300);
      expectNoSecrets(res.body);
    }
    // The check above is not vacuous: the payloads do carry the questions and the sample cases.
    const exam: ExamPayload = reloaded.body.exam;
    expect(exam.questions).toHaveLength(4);
    const shownCoding = exam.questions.find((q) => q.id === coding.id) as ExamCodingQuestion;
    expect(shownCoding.sampleCases).toHaveLength(2);
    expect(JSON.stringify(exam)).toContain('SAMPLE-OUT-2');
  });

  it('does not leak through error responses either', async () => {
    const { single, coding, candidate } = secretiveTest();
    const { attemptToken }: StartResponse = (await client.start(candidate.invite_token)).body;
    const rejected = await client.sync(attemptToken, {
      answers: [
        {
          questionId: single.id,
          response: { type: 'mcq', selectedOptionIds: ['not-an-option'] },
          flagged: false,
          visited: true,
          seq: 1,
        },
        {
          questionId: coding.id,
          response: { type: 'subjective', text: 'wrong kind' },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
    });
    expect(rejected.status).toBe(400);
    expectNoSecrets(rejected.body);
    for (const option of single.config.options)
      expect(JSON.stringify(rejected.body)).not.toContain(option.id);
  });

  it('shows only the candidate their own answers', async () => {
    const { test, written, candidate } = secretiveTest();
    const other = seedCandidate(h.ctx, test.id, { name: 'Other Person', email: 'other@example.com' });
    const mine: StartResponse = (await client.start(candidate.invite_token)).body;
    const theirs: StartResponse = (await client.start(other.invite_token)).body;
    await client.sync(theirs.attemptToken, {
      answers: [
        {
          questionId: written.id,
          response: { type: 'subjective', text: 'THE-OTHER-CANDIDATES-ANSWER' },
          flagged: false,
          visited: true,
          seq: 1,
        },
      ],
    });
    const exam = await client.exam(mine.attemptToken);
    expect(exam.body.exam.answers[written.id].response).toBeNull();
    const text = JSON.stringify(exam.body);
    expect(text).not.toContain('THE-OTHER-CANDIDATES-ANSWER');
    expect(text).not.toContain('other@example.com');
  });
});
