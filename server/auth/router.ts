import { Router } from 'express';
import type { AppContext } from '../context';
import { audit } from '../db/queries';
import { clientIp, cookieOptions } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { idParam, parse } from '../lib/validate';
import { changePasswordSchema, createAdminSchema, loginSchema, patchAdminSchema } from '../../shared/schemas';
import type { RouteResponse } from '../../shared/api';
import { currentAdmin, requireAdmin, requireOwner } from './middleware';
import { ADMIN_COOKIE, changePassword, createAdmin, listAdmins, login, logout, patchAdmin } from './service';

/** Routes under /api/admin/auth and /api/admin/admins. Mounted at /api/admin by app.ts. */
export function createAuthRouter(ctx: AppContext): Router {
  const router = Router();
  const admin = requireAdmin(ctx);

  // Both limits count failed attempts only (see the refunds below): they are there to stop password
  // guessing, and a team that shares an account and signs in on many computers is not guessing.
  const loginIpLimit = rateLimit({
    windowMs: 15 * 60_000,
    max: 50,
    message: 'Too many sign-in attempts. Try again later.',
  });
  const loginEmailLimit = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    key: (req) =>
      typeof req.body?.email === 'string' ? `email:${req.body.email.trim().toLowerCase()}` : null,
    message: 'Too many sign-in attempts for this account. Try again in 15 minutes.',
  });

  router.post('/auth/login', loginIpLimit, loginEmailLimit, async (req, res) => {
    const body = parse(loginSchema, req.body);
    const result = await login(ctx, body.email, body.password, {
      ip: clientIp(req),
      userAgent: req.get('user-agent') ?? null,
    });
    loginIpLimit.refund(req);
    loginEmailLimit.refund(req);
    res.cookie(ADMIN_COOKIE, result.token, cookieOptions(ctx, req, ctx.config.sessionTtlMs));
    audit(ctx.db, ctx.now(), result.admin.id, 'admin.login', 'admin', result.admin.id);
    const response: RouteResponse<'POST /api/admin/auth/login'> = { admin: result.admin };
    res.json(response);
  });

  router.post('/auth/logout', admin, (req, res) => {
    logout(ctx, req.adminSessionId!);
    res.clearCookie(ADMIN_COOKIE, cookieOptions(ctx, req));
    const response: RouteResponse<'POST /api/admin/auth/logout'> = { ok: true };
    res.json(response);
  });

  router.get('/auth/me', admin, (req, res) => {
    const response: RouteResponse<'GET /api/admin/auth/me'> = {
      admin: currentAdmin(req),
      appName: ctx.config.appName,
    };
    res.json(response);
  });

  router.post('/auth/change-password', admin, async (req, res) => {
    const body = parse(changePasswordSchema, req.body);
    await changePassword(
      ctx,
      currentAdmin(req).id,
      req.adminSessionId!,
      body.currentPassword,
      body.newPassword,
    );
    audit(ctx.db, ctx.now(), currentAdmin(req).id, 'admin.change_password', 'admin', currentAdmin(req).id);
    const response: RouteResponse<'POST /api/admin/auth/change-password'> = { ok: true };
    res.json(response);
  });

  router.get('/admins', admin, requireOwner, (_req, res) => {
    const response: RouteResponse<'GET /api/admin/admins'> = { admins: listAdmins(ctx) };
    res.json(response);
  });

  router.post('/admins', admin, requireOwner, async (req, res) => {
    const body = parse(createAdminSchema, req.body);
    const created = await createAdmin(ctx, body);
    audit(ctx.db, ctx.now(), currentAdmin(req).id, 'admin.create', 'admin', created.id, {
      email: created.email,
    });
    const response: RouteResponse<'POST /api/admin/admins'> = { admin: created };
    res.status(201).json(response);
  });

  router.patch('/admins/:id', admin, requireOwner, async (req, res) => {
    const id = idParam(req.params.id, 'Admin');
    const body = parse(patchAdminSchema, req.body);
    const updated = await patchAdmin(ctx, currentAdmin(req).id, id, body);
    audit(ctx.db, ctx.now(), currentAdmin(req).id, 'admin.update', 'admin', id, {
      fields: Object.keys(body).filter((k) => k !== 'password'),
      passwordChanged: body.password != null,
    });
    const response: RouteResponse<'PATCH /api/admin/admins/:id'> = { admin: updated };
    res.json(response);
  });

  return router;
}
