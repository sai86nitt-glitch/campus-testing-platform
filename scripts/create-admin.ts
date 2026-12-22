/**
 * Creates an admin account, or resets the password of an existing one.
 *
 *   npm run create-admin -- --email you@company.com --name "Your Name"            (prints a generated password)
 *   npm run create-admin -- --email you@company.com --password "a long passphrase" --role owner
 *   npm run create-admin -- --email you@company.com --reset                        (new password, re-activates)
 *
 * In a production install without dev dependencies: node dist/server/create-admin.js …
 * Uses the same DATA_DIR / DB_PATH environment as the server.
 */
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createAdmin, getAdminRowByEmail } from '../server/auth/service';
import { loadConfig } from '../server/config';
import type { AppContext } from '../server/context';
import { openDatabase } from '../server/db';
import { hashPassword } from '../server/lib/crypto';
import { silentLogger } from '../server/lib/logger';
import { ADMIN_ROLES, LIMITS, type AdminRole } from '../shared/constants';
import { emailSchema } from '../shared/schemas';

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string' },
    password: { type: 'string' },
    role: { type: 'string', default: 'owner' },
    reset: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help || !values.email) {
  console.log(
    'Usage: npm run create-admin -- --email <email> [--name <name>] [--password <password>] [--role owner|admin] [--reset]',
  );
  process.exit(values.help ? 0 : 1);
}

const email = emailSchema.safeParse(values.email);
if (!email.success) fail(`"${values.email}" is not a valid email address.`);
const role = values.role as AdminRole;
if (!ADMIN_ROLES.includes(role)) fail(`--role must be one of: ${ADMIN_ROLES.join(', ')}`);

let password = values.password;
const generated = !password;
if (!password) password = randomBytes(15).toString('base64url');
if (password.length < LIMITS.passwordMinChars)
  fail(`The password must be at least ${LIMITS.passwordMinChars} characters long.`);
if (password.length > LIMITS.passwordMaxChars)
  fail(`The password must be at most ${LIMITS.passwordMaxChars} characters long.`);

const config = loadConfig();
const db = openDatabase(config.dbPath);
const ctx = {
  config,
  db,
  now: () => Date.now(),
  logger: silentLogger,
  kickGrader: () => {},
} as unknown as AppContext;

const existing = getAdminRowByEmail(ctx, email.data);
if (existing && !values.reset) {
  fail(`An admin with the email ${email.data} already exists. Add --reset to set a new password for it.`);
}

if (existing) {
  const hash = await hashPassword(password);
  db.transaction(() => {
    db.prepare('UPDATE admins SET password_hash = ?, is_active = 1 WHERE id = ?').run(hash, existing.id);
    db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(existing.id);
  })();
  console.log(
    `Password reset for ${existing.email} (role: ${existing.role}). All of their sessions were signed out.`,
  );
} else {
  const admin = await createAdmin(ctx, {
    email: email.data,
    name: values.name?.trim() || 'Administrator',
    password,
    role,
  });
  console.log(`Created ${admin.role} account ${admin.email} in ${config.dbPath}`);
}
if (generated)
  console.log(
    `Password: ${password}\nStore it now — it is not shown again. Change it after signing in (Account → Change password).`,
  );
db.close();
