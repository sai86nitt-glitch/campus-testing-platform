/** Steps of the candidate's journey, shared by the specs that take a test in the browser. */
import { expect, type Page } from '@playwright/test';

/** Opens the personal link and waits for the candidate's own page. */
export async function openPersonalLink(page: Page, link: string, name: string): Promise<void> {
  await page.goto(link);
  await expect(page.getByRole('heading', { name: `Hello, ${name}` })).toBeVisible();
}

/** Accepts the declaration and starts (or resumes) the test; resolves on the exam screen. */
export async function startTest(page: Page): Promise<void> {
  const declaration = page.getByRole('checkbox');
  if (await declaration.count()) await declaration.check();
  await page.getByRole('button', { name: /^(Start|Resume) the test$/ }).click();
  await page.waitForURL(/\/exam$/);
  await expect(page.getByRole('button', { name: 'Submit test' })).toBeVisible();
}

/** Replaces the program in the code editor of the coding question on screen. */
export async function answerCode(page: Page, code: string): Promise<void> {
  const editor = page.getByRole('textbox', { name: /^Your Python code/ });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  // insertText arrives as one input, so the editor's auto-indent and bracket closing do not alter it.
  await page.keyboard.insertText(code);
}

/**
 * The page is hidden for a while and shown again: what the browser reports when the candidate switches to
 * another tab. A headless browser keeps every page visible and focused, whatever is in front, so the signal
 * itself is produced here; everything from the visibilitychange event onwards is the product's own code.
 */
export async function switchToAnotherTab(page: Page, awayMs: number): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('blur'));
  });
  // Real waiting: the length of the absence is what the product measures.
  await page.waitForTimeout(awayMs);
  await page.evaluate(() => {
    // Removing the overrides brings the browser's own values back.
    delete (document as unknown as Record<string, unknown>).visibilityState;
    delete (document as unknown as Record<string, unknown>).hidden;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
}

/** Presses Submit and confirms in the dialog. */
export async function submitTest(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Submit test' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Submit your test?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Submit test' }).click();
}
