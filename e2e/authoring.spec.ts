/**
 * The organiser's side from an empty console: create a test, upload the questions as an Excel workbook,
 * publish, hand out the link; a student registers behind that link and starts.
 */
import ExcelJS from 'exceljs';
import { expect, signInAsAdmin, test } from './support/test';
import { startTest } from './support/exam';

/** A workbook in the upload format, with one broken row and one expected output left to the reference solution. */
async function questionWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('MCQ').addRows([
    [
      'Question*',
      'Option A*',
      'Option B*',
      'Option C',
      'Option D',
      'Correct Answer*',
      'Marks',
      'Negative Marks',
      'Section',
    ],
    ['What is 2 + 2?', '3', '4', '5', '22', 'B', 2, 0.5, 'Aptitude'],
    ['Which of these are prime?', '2', '4', '7', '9', 'A,C', 3, 0, 'Aptitude'],
    ['A row without its answer', 'x', 'y', '', '', '', 1, 0, 'Aptitude'],
  ]);
  workbook.addWorksheet('Subjective').addRows([
    ['Question*', 'Marks*', 'Word Limit', 'Model Answer', 'Section'],
    ['Explain what a deadlock is.', 5, 150, 'Two parties wait for each other for ever.', 'CS'],
  ]);
  workbook.addWorksheet('Coding').addRows([
    [
      'Ref*',
      'Title*',
      'Problem Statement*',
      'Marks*',
      'Starter Code',
      'Reference Solution',
      'Time Limit (sec)',
      'Section',
    ],
    [
      'C1',
      'Sum two numbers',
      'Read two integers from one line and print their sum.',
      10,
      '',
      'a, b = map(int, input().split())\nprint(a + b)',
      5,
      'Coding',
    ],
  ]);
  workbook.addWorksheet('Coding Test Cases').addRows([
    ['Ref*', 'Input', 'Expected Output', 'Visibility', 'Weight'],
    ['C1', '2 2', '4', 'Sample', 1],
    ['C1', '20 22', '', 'Hidden', 1],
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('an admin builds a test from an Excel file and a student gets in through the share link', async ({
  page,
  api,
  browser,
}) => {
  test.setTimeout(180_000);
  await signInAsAdmin(page);

  // ── Create ──
  await page.getByRole('button', { name: 'New test' }).click();
  const create = page.getByRole('dialog', { name: 'New test' });
  await create.getByLabel('Title').fill('Authoring: campus drive');
  await create.getByLabel('Duration in minutes').fill('30');
  await create.getByRole('button', { name: 'Create test' }).click();
  await page.waitForURL(/\/admin\/tests\/\d+$/);
  const testId = Number(/\/admin\/tests\/(\d+)$/.exec(page.url())![1]);
  await expect(page.getByRole('heading', { name: 'Not ready to publish' })).toBeVisible();

  // ── Upload the questions ──
  await page.getByRole('link', { name: /^Questions/ }).click();
  await page.getByRole('button', { name: 'Import from Excel' }).click();
  const upload = page.getByRole('dialog', { name: 'Import questions from Excel' });
  await upload.locator('input[type=file]').setInputFiles({
    name: 'questions.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await questionWorkbook(),
  });
  // The preview: what was found, what is wrong and where, and nothing saved yet.
  await expect(upload).toContainText('1 problem in the file');
  await expect(upload.getByRole('row').filter({ hasText: 'Correct Answer is required' })).toContainText(
    'MCQ',
  );
  await expect(upload.getByRole('row').filter({ hasText: 'Sum two numbers' })).toContainText(
    'Skipped: outputs missing',
  );
  await expect(upload.getByRole('button', { name: 'Import 3 questions' })).toBeVisible();
  expect(
    (await api.call('GET /api/admin/tests/:id/questions', { params: { id: testId } })).questions,
  ).toEqual([]);

  // The reference solution fills in the expected output that the file left empty.
  await upload.getByRole('button', { name: 'Generate missing outputs' }).click();
  await expect(upload).toContainText('All missing expected outputs have been filled in', { timeout: 60_000 });
  await upload.getByRole('button', { name: 'Import 4 questions' }).click();
  // The summary says what went in and repeats what was left out, with the reason.
  const finished = page.getByRole('dialog', { name: 'Import finished' });
  await expect(finished).toContainText('4 questions imported, 20 marks in total');
  await expect(finished.getByRole('row').filter({ hasText: 'MCQ, row 4' })).toContainText(
    'Correct Answer is required but the cell is empty.',
  );
  await finished.getByRole('button', { name: 'Done' }).click();
  await expect(finished).toBeHidden();
  await expect(page.getByText('Sum two numbers')).toBeVisible();

  const { questions } = await api.call('GET /api/admin/tests/:id/questions', { params: { id: testId } });
  expect(questions.map((question) => [question.type, question.section, question.marks])).toEqual([
    ['mcq', 'Aptitude', 2],
    ['mcq', 'Aptitude', 3],
    ['subjective', 'CS', 5],
    ['coding', 'Coding', 10],
  ]);
  const [first, second, , coding] = questions;
  if (first!.type !== 'mcq' || second!.type !== 'mcq' || coding!.type !== 'coding') {
    throw new Error('unexpected question types');
  }
  expect(first).toMatchObject({ negativeMarks: 0.5, config: { multiSelect: false } });
  expect(second.config.multiSelect).toBe(true);
  const correct = second.config.options.filter((option) =>
    second.config.correctOptionIds.includes(option.id),
  );
  expect(correct.map((option) => option.text)).toEqual(['2', '7']);
  expect(coding.testCases.map((c) => [c.input, c.expectedOutput, c.isSample])).toEqual([
    ['2 2\n', '4', true],
    ['20 22\n', '42', false],
  ]);

  // ── Publish ──
  await page.getByRole('link', { name: 'Overview' }).click();
  await expect(page.getByRole('heading', { name: 'Ready to publish' })).toBeVisible();
  await page.getByRole('button', { name: 'Publish test' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Publish “Authoring: campus drive”?' });
  await expect(confirm).toContainText('4 questions, 20 marks, 30 min');
  await confirm.getByRole('button', { name: 'Publish test' }).click();
  await expect(page.getByRole('heading', { name: 'Candidates can start now' })).toBeVisible();
  const shareLink = await page.getByLabel('Share link').inputValue();
  expect(shareLink).toMatch(/^https?:\/\/[^/]+\/t\/[\w-]{10,}$/);

  // ── A student opens the link ──
  const student = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const visit = await student.newPage();
  await visit.goto(new URL(shareLink).pathname);
  await expect(visit.getByRole('heading', { name: 'Authoring: campus drive' })).toBeVisible();
  await expect(
    visit.getByText('2 multiple choice, 1 written answer and 1 Python coding problem'),
  ).toBeVisible();
  await visit.getByLabel('Full name').fill('Meera Pillai');
  await visit.getByLabel('Email').fill('meera.pillai@example.com');
  await visit.getByLabel('Roll number').fill('21CS042');
  await visit.getByRole('button', { name: 'Register' }).click();
  await visit.waitForURL(/\/c\/[\w-]+$/);
  await expect(visit.getByRole('heading', { name: 'Hello, Meera Pillai' })).toBeVisible();
  await startTest(visit);
  await expect(visit.getByRole('heading', { name: 'Question 1 of 4' })).toBeVisible();
  await expect(visit.getByText('What is 2 + 2?')).toBeVisible();
  await student.close();

  // ── The organiser sees who registered and started ──
  await page.getByRole('link', { name: /^Candidates/ }).click();
  const row = page.getByRole('row').filter({ hasText: 'Meera Pillai' });
  await expect(row).toContainText('meera.pillai@example.com');
  await expect(row).toContainText('21CS042');
  const results = await api.results(testId);
  expect(results.stats).toMatchObject({ registered: 1, notStarted: 0, inProgress: 1, submitted: 0 });
});
