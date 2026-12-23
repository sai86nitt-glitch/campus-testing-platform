import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHarness, insertTestAdmin, TEST_ADMIN, type Harness } from '../testing';

describe('admin auth', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('rejects unauthenticated access to admin routes', async () => {
    const res = await h.anon.get('/api/admin/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
    const other = await h.anon.get('/api/admin/tests');
    expect(other.status).toBe(401);
  });

  it('signs in with an httpOnly SameSite cookie and returns the admin', async () => {
    const res = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: ' ADMIN@test.local ', password: TEST_ADMIN.password });
    expect(res.status).toBe(200);
    expect(res.body.admin).toMatchObject({ email: TEST_ADMIN.email, role: 'owner', isActive: true });
    expect(res.body.admin.password_hash).toBeUndefined();
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('ctp_admin=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    const stored = h.ctx.db.prepare('SELECT token_hash FROM admin_sessions').all() as {
      token_hash: string;
    }[];
    expect(cookie).not.toContain(stored[0]!.token_hash);
  });

  it('rejects wrong passwords and unknown emails with the same error', async () => {
    const a = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: TEST_ADMIN.email, password: 'wrong-password' });
    const b = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: 'nobody@test.local', password: 'wrong-password' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('locks an account after ten failed sign-ins, and never counts the successful ones', async () => {
    const signIn = (password: string) =>
      h.anon.post('/api/admin/auth/login').send({ email: TEST_ADMIN.email, password });
    // A team sharing one account signs in far more often than the limit allows guesses.
    for (let i = 0; i < 12; i++) expect((await signIn(TEST_ADMIN.password)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await signIn('wrong-password')).status).toBe(401);

    const locked = await signIn(TEST_ADMIN.password);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toMatchObject({
      code: 'rate_limited',
      message: 'Too many sign-in attempts for this account. Try again in 15 minutes.',
    });
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    // The lock is per account: a colleague is not affected by it.
    const other = await insertTestAdmin(h.ctx, { email: 'colleague@test.local' });
    const colleague = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: other.email, password: TEST_ADMIN.password });
    expect(colleague.status).toBe(200);
  });

  it('validates the login body', async () => {
    const res = await h.anon.post('/api/admin/auth/login').send({ email: 'not-an-email', password: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(res.body.error.details.issues[0].path).toBe('email');
  });

  it('me returns the signed-in admin; logout ends the session', async () => {
    const me = await h.agent.get('/api/admin/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.admin.email).toBe(TEST_ADMIN.email);
    expect(typeof me.body.appName).toBe('string');
    expect((await h.agent.post('/api/admin/auth/logout')).status).toBe(200);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(401);
  });

  it('expires sessions and slides the expiry on activity', async () => {
    h.clock.advance(6 * 24 * 3_600_000);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(200);
    h.clock.advance(6 * 24 * 3_600_000);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(200);
    h.clock.advance(8 * 24 * 3_600_000);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(401);
  });

  it('blocks cross-site state-changing requests', async () => {
    const res = await h.agent.post('/api/admin/auth/logout').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(200);
  });

  it('changes the password and signs out other sessions', async () => {
    const other = request.agent(h.app);
    await other
      .post('/api/admin/auth/login')
      .send({ email: TEST_ADMIN.email, password: TEST_ADMIN.password });
    const bad = await h.agent
      .post('/api/admin/auth/change-password')
      .send({ currentPassword: 'nope', newPassword: 'a-new-long-password' });
    expect(bad.status).toBe(401);
    const short = await h.agent
      .post('/api/admin/auth/change-password')
      .send({ currentPassword: TEST_ADMIN.password, newPassword: 'short' });
    expect(short.status).toBe(400);
    const ok = await h.agent
      .post('/api/admin/auth/change-password')
      .send({ currentPassword: TEST_ADMIN.password, newPassword: 'a-new-long-password' });
    expect(ok.status).toBe(200);
    expect((await h.agent.get('/api/admin/auth/me')).status).toBe(200);
    expect((await other.get('/api/admin/auth/me')).status).toBe(401);
    const relogin = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: TEST_ADMIN.email, password: 'a-new-long-password' });
    expect(relogin.status).toBe(200);
  });

  it('lets owners manage admins and protects the last owner', async () => {
    const created = await h.agent
      .post('/api/admin/admins')
      .send({ email: 'second@test.local', name: 'Second', password: 'second-password-1' });
    expect(created.status).toBe(201);
    expect(created.body.admin.role).toBe('admin');
    const dup = await h.agent
      .post('/api/admin/admins')
      .send({ email: 'SECOND@test.local', name: 'Dup', password: 'second-password-1' });
    expect(dup.status).toBe(409);

    const second = request.agent(h.app);
    await second
      .post('/api/admin/auth/login')
      .send({ email: 'second@test.local', password: 'second-password-1' });
    expect((await second.get('/api/admin/admins')).status).toBe(403);

    const selfDemote = await h.agent.patch(`/api/admin/admins/${h.admin.id}`).send({ role: 'admin' });
    expect(selfDemote.status).toBe(409);

    const deactivate = await h.agent
      .patch(`/api/admin/admins/${created.body.admin.id}`)
      .send({ isActive: false });
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.admin.isActive).toBe(false);
    expect((await second.get('/api/admin/auth/me')).status).toBe(401);
    const list = await h.agent.get('/api/admin/admins');
    expect(list.body.admins).toHaveLength(2);
  });

  it('refuses sign-in for deactivated admins', async () => {
    const extra = await insertTestAdmin(h.ctx, { email: 'off@test.local', role: 'admin' });
    h.ctx.db.prepare('UPDATE admins SET is_active = 0 WHERE id = ?').run(extra.id);
    const res = await h.anon
      .post('/api/admin/auth/login')
      .send({ email: 'off@test.local', password: TEST_ADMIN.password });
    expect(res.status).toBe(401);
  });

  it('answers unknown API routes with a JSON 404 and malformed JSON with 400', async () => {
    const res = await h.agent.get('/api/admin/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    const bad = await h.anon
      .post('/api/admin/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('bad_request');
  });

  it('sets security headers', async () => {
    const res = await h.anon.get('/api/public/app');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['permissions-policy']).toContain('window-management=(self)');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
