/** The rules a candidate meets during the test, and what the organiser finds afterwards. */
import { expect, signInAsAdmin, test } from './support/test';
import { openPersonalLink, startTest, switchToAnotherTab } from './support/exam';

test('pasting is blocked, leaving the tab is counted, and the test ends itself at the violation limit', async ({
  page,
  api,
  browser,
}) => {
  test.setTimeout(180_000);
  const { test: seeded } = await api.createTest({
    title: 'Proctoring: strict rules',
    proctoring: { maxViolations: 2 },
  });
  const ravi = await api.addCandidate(seeded.id, { name: 'Ravi Menon', email: 'ravi.menon@example.com' });

  const candidate = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const exam = await candidate.newPage();
  await openPersonalLink(exam, ravi.link, 'Ravi Menon');
  // The rules are spelled out before the start.
  await expect(exam.getByText('2 violations end the test')).toBeVisible();
  await startTest(exam);

  // An answer that has to survive everything below.
  await exam.getByRole('radio', { name: 'New Delhi' }).check();

  // Pasting into the written answer: nothing arrives, and the candidate is told why.
  await exam.getByRole('button', { name: 'Question 3,' }).click();
  const answer = exam.getByLabel('Your answer');
  await answer.fill('My own words.');
  await answer.evaluate((field) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Text copied from a website');
    field.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(answer).toHaveValue('My own words.');
  await expect(exam.getByRole('status').filter({ hasText: /[Pp]asting/ })).toBeVisible();

  // First time away: a warning that names the limit.
  await switchToAnotherTab(exam, 1_500);
  const warning = exam.getByRole('alertdialog', { name: 'Warning 1 of 2' });
  await expect(warning).toContainText('This is your final warning. The next violation will submit your test');
  await warning.getByRole('button', { name: 'I understand' }).click();

  // Second time: the test is over.
  await switchToAnotherTab(exam, 1_500);
  await expect(exam.getByRole('heading', { name: 'Your test was submitted automatically' })).toBeVisible();
  await candidate.close();

  // ── The organiser's view ──
  const results = await api.waitUntilGraded(seeded.id);
  const row = results.rows.find((r) => r.candidate.email === 'ravi.menon@example.com')!;
  expect(row.attempt).toMatchObject({
    status: 'submitted',
    submitReason: 'violation_limit',
    violationCount: 2,
    // The capital city (2 marks); the written answer waits for a mark.
    score: 2,
  });
  expect(row.attempt!.eventCounts).toMatchObject({ tab_switch: 2, paste_blocked: 1 });
  // The first absence in full; the second only until it counted, because that ended the test.
  expect(row.attempt!.awayMs).toBeGreaterThanOrEqual(1_500);
  expect(row.attempt!.awayMs).toBeLessThan(3_000);

  await signInAsAdmin(page);
  await page.goto(`/admin/tests/${seeded.id}/results`);
  const line = page.getByRole('row').filter({ hasText: 'Ravi Menon' });
  await expect(line).toContainText('Violation limit reached');
  await line.getByRole('link', { name: 'Ravi Menon' }).click();
  await page.getByRole('tab', { name: /Event timeline/ }).click();
  await expect(page.getByText('Switched tab or window').first()).toBeVisible();
  await expect(page.getByText('Paste blocked').first()).toBeVisible();
});

test('a candidate who reloads the page comes back to the same answers and the same clock', async ({
  api,
  browser,
}) => {
  test.setTimeout(120_000);
  const { test: seeded } = await api.createTest({ title: 'Proctoring: reload', durationMinutes: 30 });
  const sana = await api.addCandidate(seeded.id, { name: 'Sana Iyer', email: 'sana.iyer@example.com' });

  const candidate = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const exam = await candidate.newPage();
  await openPersonalLink(exam, sana.link, 'Sana Iyer');
  await startTest(exam);
  await exam.getByRole('radio', { name: 'New Delhi' }).check();
  await exam.getByRole('button', { name: 'Question 3,' }).click();
  await exam.getByLabel('Your answer').fill('Typed before the reload.');
  await expect(exam.getByText('All answers saved')).toBeVisible();

  await exam.reload();
  // The page picks the attempt up by itself. A page may not enter fullscreen without a click, so the
  // questions stay covered until the candidate presses the button.
  const cover = exam.getByRole('alertdialog', { name: 'Enter fullscreen to continue' });
  await expect(cover).toContainText('The timer is still running.');
  await expect(exam.getByRole('radio', { name: 'New Delhi' })).toBeHidden();
  await cover.getByRole('button', { name: 'Enter fullscreen' }).click();
  await exam.getByRole('button', { name: 'Question 1,' }).click();
  await expect(exam.getByRole('radio', { name: 'New Delhi' })).toBeChecked();
  await exam.getByRole('button', { name: 'Question 3,' }).click();
  await expect(exam.getByLabel('Your answer')).toHaveValue('Typed before the reload.');
  await candidate.close();

  const results = await api.results(seeded.id);
  const row = results.rows.find((r) => r.candidate.email === 'sana.iyer@example.com')!;
  expect(row.attempt).toMatchObject({ status: 'in_progress', answeredCount: 2 });
  expect(row.attempt!.eventCounts.page_reload).toBe(1);
  // A reload is noted, but it is not a violation and no time away.
  expect(row.attempt).toMatchObject({ violationCount: 0, awayMs: 0 });
});

test('a second screen stops the start, and hides the test when it is connected later', async ({
  api,
  browser,
}) => {
  test.setTimeout(120_000);
  const { test: seeded } = await api.createTest({ title: 'Proctoring: second screen' });
  const candidates = [
    await api.addCandidate(seeded.id, { name: 'Tara Bose', email: 'tara.bose@example.com' }),
    await api.addCandidate(seeded.id, { name: 'Uma Dutt', email: 'uma.dutt@example.com' }),
  ];
  // What Chrome and Edge report through screen.isExtended; a headless browser has one screen only.
  const withScreens = async (extended: boolean) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript((value) => {
      (window as unknown as { __extended: boolean }).__extended = value;
      Object.defineProperty(window.screen, 'isExtended', {
        configurable: true,
        get: () => (window as unknown as { __extended: boolean }).__extended,
      });
    }, extended);
    return context;
  };

  // Tara has a projector connected before the start: the check fails and Start stays off.
  const first = await withScreens(true);
  const tara = await first.newPage();
  await openPersonalLink(tara, candidates[0]!.link, 'Tara Bose');
  const check = tara.getByRole('listitem').filter({ hasText: 'Single screen' });
  await expect(check).toContainText(/extra|second|another/i);
  await expect(check).not.toContainText('Passed');
  await tara.getByRole('checkbox').check();
  await expect(tara.getByRole('button', { name: 'Start the test' })).toBeDisabled();
  await first.close();

  // Uma starts with one screen and plugs a second one in during the test.
  const second = await withScreens(false);
  const uma = await second.newPage();
  await openPersonalLink(uma, candidates[1]!.link, 'Uma Dutt');
  await startTest(uma);
  await expect(uma.getByRole('radio', { name: 'New Delhi' })).toBeVisible();
  await uma.evaluate(() => {
    (window as unknown as { __extended: boolean }).__extended = true;
  });
  const cover = uma.getByRole('alertdialog', { name: 'Disconnect your extra screen' });
  await expect(cover).toContainText('The timer is still running.');
  await expect(uma.getByRole('radio', { name: 'New Delhi' })).toBeHidden();
  await uma.evaluate(() => {
    (window as unknown as { __extended: boolean }).__extended = false;
  });
  await expect(cover).toBeHidden();
  await expect(uma.getByRole('radio', { name: 'New Delhi' })).toBeVisible();

  // The page reports the episode with its next save; the organiser then sees it as a violation.
  const umaAttempt = async () => {
    const results = await api.results(seeded.id);
    return results.rows.find((r) => r.candidate.email === 'uma.dutt@example.com')!.attempt!;
  };
  await expect
    .poll(async () => (await umaAttempt()).eventCounts.multiple_monitors, { timeout: 20_000 })
    .toBe(1);
  expect((await umaAttempt()).violationCount).toBe(1);
  await second.close();

  const results = await api.results(seeded.id);
  expect(results.rows.find((r) => r.candidate.email === 'tara.bose@example.com')!.attempt).toBeNull();
});

test('the test ends by itself when the time is up, with the answers given so far', async ({
  api,
  browser,
}) => {
  // One real minute: the deadline is the server's, so there is no clock to wind forward.
  test.setTimeout(180_000);
  const { test: seeded } = await api.createTest({ title: 'Proctoring: time limit', durationMinutes: 1 });
  const vikram = await api.addCandidate(seeded.id, { name: 'Vikram Shah', email: 'vikram.shah@example.com' });

  const candidate = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const exam = await candidate.newPage();
  await openPersonalLink(exam, vikram.link, 'Vikram Shah');
  await startTest(exam);
  await exam.getByRole('radio', { name: 'New Delhi' }).check();
  await exam.getByRole('button', { name: 'Question 3,' }).click();
  // Still being typed when the time runs out: nothing presses Save or Submit.
  await exam.getByLabel('Your answer').fill('Half a sentence that was never fin');
  await expect(exam.getByRole('timer', { name: 'Time left' })).toContainText(/0:\d\d/);

  await expect(exam.getByRole('heading', { name: 'Time is up' })).toBeVisible({ timeout: 90_000 });
  await candidate.close();

  const results = await api.waitUntilGraded(seeded.id);
  const attempt = results.rows.find((r) => r.candidate.email === 'vikram.shah@example.com')!.attempt!;
  expect(attempt).toMatchObject({
    status: 'submitted',
    submitReason: 'time_expired',
    answeredCount: 2,
    score: 2,
  });
  // Submitted at the deadline, not when the page got round to it.
  expect(attempt.submittedAt).toBe(attempt.deadlineAt);
  expect(attempt.timeTakenMs).toBe(60_000);
  const report = await api.report(attempt.id);
  const written = report.answers.find((answer) => answer.question.type === 'subjective')!;
  expect(JSON.stringify(written)).toContain('Half a sentence that was never fin');
});
