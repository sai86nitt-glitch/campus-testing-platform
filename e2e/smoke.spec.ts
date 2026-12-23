import { expect, signInAsAdmin, test } from './support/test';

test('the server is up and serves the app', async ({ request, page }) => {
  const health = await request.get('/api/health');
  expect(health.ok()).toBe(true);

  await page.goto('/');
  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('an admin signs in and finds a test created through the API', async ({ page, api }) => {
  const { test: seeded } = await api.createTest({ title: 'Smoke test: campus drive' });
  await signInAsAdmin(page);
  await expect(page.getByText(seeded.title)).toBeVisible();
});
