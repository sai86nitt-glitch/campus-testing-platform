/** Settings shared by playwright.config.ts (which starts the server) and the tests. */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3300);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const E2E_ADMIN = { email: 'e2e-admin@example.com', password: 'e2e-password-123', name: 'E2E Admin' };
