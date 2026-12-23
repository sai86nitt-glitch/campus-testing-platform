import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../../../../../shared/constants';
import {
  changesScores,
  checkForm,
  emptyCase,
  emptyForm,
  formFromQuestion,
  questionLabel,
  sameForm,
  saveWarnings,
  totalsByType,
  toQuestionInput,
  type QuestionForm,
} from './model';
import { coding, mcq, subjective } from './testData';

const errorsOf = (form: QuestionForm) => checkForm(form).errors;

describe('checkForm', () => {
  it.each([mcq(1), subjective(2), coding(3)])('sends a stored $type question back unchanged', (question) => {
    const checked = checkForm(formFromQuestion(question));
    expect(checked.errors).toEqual({});
    expect(changesScores(question, checked.input!)).toBe(false);
    expect(checked.input).toMatchObject({ type: question.type, body: question.body, marks: question.marks });
  });

  it('keeps the ids of stored options and sends new ones without', () => {
    const form = formFromQuestion(mcq(1));
    form.options = [form.options[2]!, form.options[1]!, { key: 'new', text: 'Pink', correct: true }];
    const { input } = checkForm(form);
    expect(input).toMatchObject({
      options: [{ id: 'o3', text: 'Blue' }, { id: 'o2', text: 'Green' }, { text: 'Pink' }],
      correctOptionIndexes: [1, 2],
      multiSelect: true,
    });
    expect((input as { options: object[] }).options[2]).not.toHaveProperty('id');
  });

  it('names every empty field of a new multiple choice question', () => {
    expect(errorsOf({ ...emptyForm('mcq'), marks: '' })).toMatchObject({
      body: 'Enter the question',
      marks: 'Enter the marks',
      'options.0.text': 'Enter the option, or remove it',
      'options.3.text': 'Enter the option, or remove it',
      correctOptionIndexes: expect.stringMatching(/Tick the correct option/),
    });
  });

  it('points at the repeated option, ignoring spaces around it', () => {
    const form = formFromQuestion(mcq(1));
    form.options[2]!.text = ' Red ';
    expect(errorsOf(form)['options.2.text']).toBe('This is the same as option A');
  });

  it.each([
    ['0', 'Enter a number greater than 0'],
    ['-1', 'Enter a number greater than 0'],
    ['1,5', 'Enter a number, for example 2 or 0.5'],
    ['1.234', 'Use at most 2 decimal places'],
    [String(LIMITS.maxMarks + 1), 'Enter at most 1,000'],
  ])('refuses %s marks', (marks, message) => {
    expect(errorsOf({ ...formFromQuestion(mcq(1)), marks }).marks).toBe(message);
  });

  it('limits negative marks to the marks and treats an empty box as none', () => {
    const form = formFromQuestion(mcq(1));
    expect(errorsOf({ ...form, negativeMarks: '2.5' }).negativeMarks).toMatch(/at most 2/);
    expect(checkForm({ ...form, negativeMarks: '' }).input).toMatchObject({ negativeMarks: 0 });
  });

  it('accepts no word limit but not a fraction', () => {
    const form = formFromQuestion(subjective(1));
    expect(checkForm({ ...form, maxWords: '' }).input).toMatchObject({ maxWords: null });
    expect(errorsOf({ ...form, maxWords: '2.5' }).maxWords).toMatch(/whole number/);
  });

  it('checks title, time limit, code size and each test case of a coding question', () => {
    const form = formFromQuestion(coding(1));
    form.testCases[1]!.weight = '0';
    expect(
      errorsOf({
        ...form,
        title: ' ',
        timeLimitSeconds: '61',
        starterCode: 'é'.repeat(LIMITS.codeMaxBytes / 2 + 1),
      }),
    ).toEqual({
      title: 'Enter a title',
      timeLimitMs: 'Enter a number of seconds from 1 to 60',
      starterCode: expect.stringMatching(/64 KB/),
      'testCases.1.weight': expect.stringMatching(/above 0/),
    });
    expect(checkForm({ ...form, testCases: [], timeLimitSeconds: '1.5' }).input).toMatchObject({
      timeLimitMs: 1500,
    });
  });

  it('ignores mistakes in the fields of the other types', () => {
    expect(checkForm({ ...formFromQuestion(subjective(1)), timeLimitSeconds: 'x' }).ok).toBe(true);
  });
});

describe('sameForm', () => {
  it('sees content, not the identity of rows', () => {
    const form = formFromQuestion(coding(1));
    const copy = { ...form, testCases: form.testCases.map((c) => ({ ...c, key: `${c.key}x` })) };
    expect(sameForm(form, copy)).toBe(true);
    copy.testCases[0]!.input = '3';
    expect(sameForm(form, copy)).toBe(false);
  });
});

describe('saveWarnings', () => {
  it('asks about blank expected outputs only when they are new', () => {
    const initial = formFromQuestion(coding(1));
    const form = { ...initial, testCases: [...initial.testCases, emptyCase()] };
    expect(saveWarnings(form, initial, false)).toEqual([
      expect.stringMatching(/^Test case 3 has no expected/),
    ]);
    expect(saveWarnings(form, form, false)).toEqual([]);
    expect(saveWarnings(initial, initial, false)).toEqual([]);
  });

  it('says what no test cases mean for a draft and for a published test', () => {
    const form = { ...formFromQuestion(coding(1)), testCases: [] };
    expect(saveWarnings(form, form, false)[0]).toMatch(/cannot be published/);
    expect(saveWarnings(form, form, true)[0]).toMatch(/would score 0/);
  });
});

describe('changesScores', () => {
  const save = (question: Parameters<typeof formFromQuestion>[0], change: (f: QuestionForm) => void) => {
    const form = formFromQuestion(question);
    change(form);
    return changesScores(question, checkForm(form).input!);
  };

  it('is false for wording, order of options, samples and trailing blanks', () => {
    expect(save(mcq(1), (f) => (f.body = 'Reworded'))).toBe(false);
    expect(save(mcq(1), (f) => f.options.reverse())).toBe(false);
    expect(save(subjective(1), (f) => (f.modelAnswer = 'Other'))).toBe(false);
    expect(save(coding(1), (f) => (f.testCases[0]!.isSample = false))).toBe(false);
    expect(save(coding(1), (f) => (f.testCases[0]!.expectedOutput = '4'))).toBe(false);
  });

  it('is true for marks, answer key, negative marks, time limit and test cases', () => {
    expect(save(subjective(1), (f) => (f.marks = '3'))).toBe(true);
    expect(save(mcq(1), (f) => (f.options[0]!.correct = true))).toBe(true);
    expect(
      save(mcq(1), (f) => {
        f.options[0]!.correct = true;
        f.options[1]!.correct = false;
      }),
    ).toBe(true);
    expect(save(mcq(1), (f) => (f.negativeMarks = '1'))).toBe(true);
    expect(save(coding(1), (f) => (f.timeLimitSeconds = '4'))).toBe(true);
    expect(save(coding(1), (f) => (f.testCases[1]!.expectedOutput = '11'))).toBe(true);
    expect(save(coding(1), (f) => (f.testCases[1]!.weight = '2'))).toBe(true);
    expect(save(coding(1), (f) => f.testCases.pop())).toBe(true);
  });
});

describe('describing questions', () => {
  it.each([
    ['## What is **this**?\nmore', 'What is this?'],
    ['\n- Use `print` and [docs](http://x.y)', 'Use print and docs'],
    ['Explain *recursion*.', 'Explain recursion.'],
    ['What is 2 * 3 * 4 and snake_case_name?', 'What is 2 * 3 * 4 and snake_case_name?'],
    ['```\ncode\n```', 'code'],
    ['***', 'Untitled question'],
  ])('shortens %j to %j', (body, label) => {
    expect(questionLabel({ body })).toBe(label);
  });

  it('adds up marks without binary fractions', () => {
    const totals = totalsByType([mcq(1, { marks: 0.1 }), mcq(2, { marks: 0.2 }), coding(3)]);
    expect(totals.mcq).toEqual({ count: 2, marks: 0.3 });
    expect(totals.all).toEqual({ count: 3, marks: 10.3 });
    expect(totals.subjective.count).toBe(0);
  });

  it('marks the correct options of a stored question by position', () => {
    expect(toQuestionInput(mcq(1))).toMatchObject({ correctOptionIndexes: [1] });
  });
});
