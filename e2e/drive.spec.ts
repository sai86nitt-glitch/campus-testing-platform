/**
 * The whole campus drive in one journey: a candidate takes a proctored test with all three question types
 * in a real browser, and the admin finds the scores and the integrity record in the console and in the
 * Excel report.
 */
import ExcelJS from 'exceljs';
import { CORRECT_SUM_PROGRAM, expect, signInAsAdmin, test } from './support/test';
import { answerCode, openPersonalLink, startTest, submitTest, switchToAnotherTab } from './support/exam';

test('a candidate takes the test and the admin sees scores, violations and the Excel report', async ({
  page,
  api,
  browser,
}) => {
  test.setTimeout(240_000);
  const { test: seeded } = await api.createTest({ title: 'Drive: graduate hiring 2026', passPercent: 40 });
  const asha = await api.addCandidate(seeded.id, { name: 'Asha Rao', email: 'asha.rao@example.com' });
  await api.addCandidate(seeded.id, { name: 'Bala Kumar', email: 'bala.kumar@example.com' });

  // ── The candidate, in a browser of their own ──
  const candidate = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const exam = await candidate.newPage();
  const received: string[] = [];
  exam.on('response', (response) => {
    if (response.url().includes('/api/'))
      void response.text().then(
        (body) => received.push(body),
        () => {},
      );
  });

  await openPersonalLink(exam, asha.link, 'Asha Rao');
  await startTest(exam);
  await expect(exam.getByRole('heading', { name: 'Question 1 of 4' })).toBeVisible();
  expect(await exam.evaluate(() => document.fullscreenElement !== null)).toBe(true);

  // Question 1, one answer: correct (+2).
  await exam.getByRole('radio', { name: 'New Delhi' }).check();
  await exam.getByRole('button', { name: 'Next' }).click();

  // Question 2, several answers: both correct ones (+3).
  await expect(exam.getByRole('heading', { name: 'Question 2 of 4' })).toBeVisible();
  await exam.getByRole('checkbox', { name: 'Four' }).check();
  await exam.getByRole('checkbox', { name: 'Ten' }).check();
  await exam.getByRole('button', { name: 'Next' }).click();

  // Question 3, written: marked later by the admin.
  await exam
    .getByLabel('Your answer')
    .fill('Two threads each hold a lock the other needs. Use one lock order.');
  await exam.getByRole('button', { name: 'Next' }).click();

  // Question 4, coding: write the program and check it against the sample case in the browser.
  await answerCode(exam, CORRECT_SUM_PROGRAM);
  await exam.getByRole('button', { name: 'Run sample tests' }).click();
  await expect(exam.getByText('1 of 1 sample test passed')).toBeVisible({ timeout: 90_000 });

  // The candidate looks at another tab for a moment: one violation.
  await switchToAnotherTab(exam, 2_000);
  const warning = exam.getByRole('alertdialog', { name: 'Warning 1 of 5' });
  await expect(warning).toContainText('You left the test window for 2 seconds.');
  await expect(warning).toContainText('After 4 more violations your test will be submitted automatically.');
  await warning.getByRole('button', { name: 'I understand' }).click();
  await expect(exam.getByText('1 of 5 warnings')).toBeVisible();

  await submitTest(exam);
  await expect(exam.getByRole('heading', { name: 'Your test has been submitted' })).toBeVisible();

  // Nothing the candidate's browser received gave away an answer key, a hidden test case or a score.
  const everything = received.join('\n');
  expect(everything).not.toContain('correctOptionIds');
  expect(everything).not.toContain('correctOptionIndexes');
  expect(everything).not.toContain('modelAnswer');
  expect(everything).not.toContain('-7 10'); // the input of a hidden test case
  expect(everything).not.toMatch(/"(score|autoScore|maxScore)"/);
  await candidate.close();

  // ── The admin ──
  const results = await api.waitUntilGraded(seeded.id);
  const row = results.rows.find((r) => r.candidate.email === 'asha.rao@example.com')!;
  expect(row.attempt).toMatchObject({
    status: 'submitted',
    submitReason: 'candidate',
    score: 15,
    maxScore: 20,
    gradingStatus: 'needs_review',
    answeredCount: 4,
    violationCount: 1,
  });
  expect(row.attempt!.eventCounts.tab_switch).toBe(1);

  await signInAsAdmin(page);
  await page.goto(`/admin/tests/${seeded.id}/results`);
  const line = page.getByRole('row').filter({ hasText: 'Asha Rao' });
  await expect(line).toContainText('15 / 20');
  await expect(line).toContainText('Submitted');
  await expect(page.getByRole('row').filter({ hasText: 'Bala Kumar' })).toContainText('Not started');

  // The candidate report: the violation is listed and the written answer waits for a mark.
  await line.getByRole('link', { name: 'Asha Rao' }).click();
  await expect(page.getByRole('heading', { name: 'Asha Rao' })).toBeVisible();
  await expect(page.getByText('Switched tab or window').first()).toBeVisible();
  await expect(page.getByText('Two threads each hold a lock the other needs.')).toBeVisible();

  // Give the written answer 4 of 5: the total becomes 19 of 20 and grading is complete.
  await api.call('PUT /api/admin/answers/:id/grade', {
    params: {
      id: (await api.report(row.attempt!.id)).answers.find((a) => a.question.type === 'subjective')!.answerId,
    },
    body: { score: 4, comment: 'Clear and correct.' },
  });
  await page.reload();
  await expect(page.getByText('19').first()).toBeVisible();
  const graded = (await api.results(seeded.id)).rows.find(
    (r) => r.candidate.email === 'asha.rao@example.com',
  )!;
  expect(graded.attempt).toMatchObject({ score: 19, percent: 95, passed: true, gradingStatus: 'complete' });

  // The Excel report, downloaded the way an admin does it.
  await page.goto(`/admin/tests/${seeded.id}/results`);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Excel report' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile((await download.path())!);
  expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
    'Summary',
    'Question Scores',
    'Violations',
    'Responses',
    'Questions',
    'About',
  ]);
  const cells = (name: string) => {
    const rows: string[] = [];
    workbook.getWorksheet(name)!.eachRow((excelRow) => {
      rows.push(
        (excelRow.values as unknown[])
          .slice(1)
          .map((value) => String(value ?? ''))
          .join(' | '),
      );
    });
    return rows;
  };
  const summary = cells('Summary').find((text) => text.includes('Asha Rao'))!;
  expect(summary).toContain('asha.rao@example.com');
  expect(summary).toContain('| 19 | 20 |');
  expect(cells('Summary').some((text) => text.includes('Bala Kumar'))).toBe(true);
  expect(cells('Violations').some((text) => text.includes('Asha Rao') && /tab/i.test(text))).toBe(true);
  expect(cells('Responses').some((text) => text.includes('print(a + b)'))).toBe(true);
});
