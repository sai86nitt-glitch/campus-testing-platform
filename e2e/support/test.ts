/**
 * The `test` every spec imports: Playwright's test plus an `api` fixture that is already signed in as the
 * admin, and `signInAsAdmin(page)` for specs that drive the admin console.
 *
 *   import { expect, test } from './support/test';
 *   test('…', async ({ page, api }) => { const { test: t } = await api.createTest(); … });
 */
import { test as base, expect, type Page } from '@playwright/test';
import { Api } from './api';
import { E2E_ADMIN } from './env';

export const test = base.extend<{ api: Api }>({
  // A request context of its own: it shares no cookies with `page`, so a candidate's browser never
  // carries the admin session.
  api: async ({ playwright, baseURL }, use) => {
    const context = await playwright.request.newContext({ baseURL });
    const api = new Api(context);
    await api.signIn();
    await use(api);
    await context.dispose();
  },
});

/** Signs in through the sign-in page and waits for the tests dashboard. */
export async function signInAsAdmin(page: Page): Promise<void> {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(E2E_ADMIN.email);
  // exact: the "Show password" button next to the field also has "password" in its label.
  await page.getByLabel('Password', { exact: true }).fill(E2E_ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/admin(\/tests)?$/);
}

export { expect };
export * from './api';
export { E2E_ADMIN, E2E_BASE_URL } from './env';
