import type { AppContext } from '../context';
import type { AdminRow } from '../db/rows';
import { toAdminUser } from '../db/queries';
import { hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto';
import { conflict, HttpError, notFound } from '../lib/errors';
import { LIMITS, type AdminRole } from '../../shared/constants';
import type { AdminUser } from '../../shared/types';

export const ADMIN_COOKIE = 'ctp_admin';
/** last_seen_at / expires_at are refreshed at most this often. */
const SESSION_TOUCH_MS = 5 * 60_000;
// A real hash to burn the same time when the email is unknown (avoids revealing which emails exist).
let dummyHash: Promise<string> | null = null;

export function getAdminRowByEmail(ctx: AppContext, email: string): AdminRow | undefined {
  return ctx.db.prepare('SELECT * FROM admins WHERE email = ?').get(email) as AdminRow | undefined;
}

export function getAdminRow(ctx: AppContext, id: number): AdminRow | undefined {
  return ctx.db.prepare('SELECT * FROM admins WHERE id = ?').get(id) as AdminRow | undefined;
}

export function countAdmins(ctx: AppContext): number {
  return (ctx.db.prepare('SELECT COUNT(*) AS n FROM admins').get() as { n: number }).n;
}

export async function createAdmin(
  ctx: AppContext,
  input: { email: string; name: string; password: string; role: AdminRole },
): Promise<AdminUser> {
  if (getAdminRowByEmail(ctx, input.email)) throw conflict('An admin with this email already exists');
  const passwordHash = await hashPassword(input.password);
  const info = ctx.db
    .prepare(
      'INSERT INTO admins (email, name, password_hash, role, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)',
    )
    .run(input.email, input.name, passwordHash, input.role, ctx.now());
  return toAdminUser(getAdminRow(ctx, Number(info.lastInsertRowid))!);
}

/** Verifies credentials and opens a session. Returns the raw session token for the cookie. */
export async function login(
  ctx: AppContext,
  email: string,
  password: string,
  meta: { ip: string | null; userAgent: string | null },
): Promise<{ admin: AdminUser; token: string }> {
  const row = getAdminRowByEmail(ctx, email);
  dummyHash ??= hashPassword('not-a-real-password');
  const ok = await verifyPassword(password, row?.password_hash ?? (await dummyHash));
  if (!row || !ok || row.is_active !== 1) {
    throw new HttpError('invalid_credentials', 'Incorrect email or password');
  }
  const now = ctx.now();
  const token = randomToken();
  ctx.db
    .prepare(
      `INSERT INTO admin_sessions (admin_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      sha256(token),
      now,
      now + ctx.config.sessionTtlMs,
      now,
      meta.ip,
      meta.userAgent?.slice(0, 400) ?? null,
    );
  ctx.db.prepare('UPDATE admins SET last_login_at = ? WHERE id = ?').run(now, row.id);
  ctx.db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now);
  return { admin: toAdminUser({ ...row, last_login_at: now }), token };
}

/** Resolves a session token to its admin, sliding the expiry. Returns null when invalid or expired. */
export function authenticate(ctx: AppContext, token: string): { admin: AdminUser; sessionId: number } | null {
  const now = ctx.now();
  const row = ctx.db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.last_seen_at, a.*
       FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ?`,
    )
    .get(sha256(token)) as
    (AdminRow & { session_id: number; expires_at: number; last_seen_at: number }) | undefined;
  if (!row || row.expires_at <= now || row.is_active !== 1) return null;
  if (now - row.last_seen_at > SESSION_TOUCH_MS) {
    ctx.db
      .prepare('UPDATE admin_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .run(now, now + ctx.config.sessionTtlMs, row.session_id);
  }
  return { admin: toAdminUser(row), sessionId: row.session_id };
}

export function logout(ctx: AppContext, sessionId: number): void {
  ctx.db.prepare('DELETE FROM admin_sessions WHERE id = ?').run(sessionId);
}

export async function changePassword(
  ctx: AppContext,
  adminId: number,
  keepSessionId: number,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const row = getAdminRow(ctx, adminId);
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
    throw new HttpError('invalid_credentials', 'Your current password is incorrect');
  }
  const passwordHash = await hashPassword(newPassword);
  ctx.db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(passwordHash, adminId);
  ctx.db.prepare('DELETE FROM admin_sessions WHERE admin_id = ? AND id <> ?').run(adminId, keepSessionId);
}

export function listAdmins(ctx: AppContext): AdminUser[] {
  return (ctx.db.prepare('SELECT * FROM admins ORDER BY created_at, id').all() as AdminRow[]).map(
    toAdminUser,
  );
}

export async function patchAdmin(
  ctx: AppContext,
  actorId: number,
  targetId: number,
  patch: { name?: string; role?: AdminRole; isActive?: boolean; password?: string },
): Promise<AdminUser> {
  const row = getAdminRow(ctx, targetId);
  if (!row) throw notFound('Admin');
  const nextRole = patch.role ?? row.role;
  const nextActive = patch.isActive ?? row.is_active === 1;
  const losesOwnership = row.role === 'owner' && row.is_active === 1 && (nextRole !== 'owner' || !nextActive);
  if (losesOwnership) {
    if (targetId === actorId) throw conflict('You cannot remove your own owner access');
    const owners = (
      ctx.db.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner' AND is_active = 1").get() as {
        n: number;
      }
    ).n;
    if (owners <= 1) throw conflict('At least one active owner is required');
  }
  const passwordHash = patch.password ? await hashPassword(patch.password) : row.password_hash;
  ctx.db
    .prepare('UPDATE admins SET name = ?, role = ?, is_active = ?, password_hash = ? WHERE id = ?')
    .run(patch.name ?? row.name, nextRole, nextActive ? 1 : 0, passwordHash, targetId);
  if (!nextActive || patch.password) {
    ctx.db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(targetId);
  }
  return toAdminUser(getAdminRow(ctx, targetId)!);
}

/** Creates the first admin when none exists (SPEC §3). */
export async function bootstrapAdmin(ctx: AppContext): Promise<void> {
  if (countAdmins(ctx) > 0) return;
  const { adminBootstrap, env } = ctx.config;
  if (adminBootstrap) {
    if (adminBootstrap.password.length < LIMITS.passwordMinChars) {
      throw new Error(`ADMIN_PASSWORD must be at least ${LIMITS.passwordMinChars} characters long`);
    }
    await createAdmin(ctx, { ...adminBootstrap, role: 'owner' });
    ctx.logger.info('Created the first admin account from ADMIN_EMAIL', { email: adminBootstrap.email });
  } else if (env === 'development') {
    await createAdmin(ctx, {
      email: 'admin@example.com',
      name: 'Dev Admin',
      password: 'admin12345',
      role: 'owner',
    });
    ctx.logger.warn('Created development admin admin@example.com / admin12345 — do not use in production');
  } else if (env === 'production') {
    ctx.logger.warn(
      'No admin account exists. Set ADMIN_EMAIL and ADMIN_PASSWORD, or run: npm run create-admin',
    );
  }
}
