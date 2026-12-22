import { describe, expect, it } from 'vitest';
import { loginPath, safeNextPath } from './session';

describe('safeNextPath()', () => {
  it('keeps console addresses with their query and hash', () => {
    expect(safeNextPath('/admin/tests/3/results?status=submitted#top')).toBe(
      '/admin/tests/3/results?status=submitted#top',
    );
    expect(safeNextPath('/admin')).toBe('/admin');
  });

  it.each([
    null,
    '',
    'https://evil.example/admin',
    '//evil.example/admin',
    '/\\evil.example/admin',
    'javascript:alert(1)',
    '/admin/../t/abc',
    '/administrator',
    '/admin/login?next=/admin/login',
  ])('falls back to the dashboard for %s', (next) => {
    expect(safeNextPath(next)).toBe('/admin');
  });

  it('round-trips through loginPath()', () => {
    const path = loginPath('/admin/tests/3?a=1&b=2');
    expect(safeNextPath(new URL(path, 'http://x').searchParams.get('next'))).toBe('/admin/tests/3?a=1&b=2');
    expect(loginPath('/admin')).toBe('/admin/login');
  });
});
