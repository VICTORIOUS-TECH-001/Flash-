import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { engineInvitations, engineUsers } from '../db/schema';
import { currentUser, createSession, destroySession, requireEngineAdmin } from '../auth/session';
import { derivePassword, hashPassword, hashToken, randomToken, safeEqual, safeEqualDigest } from '../auth/crypto';
import { recordEvent } from '../services/events';
import { rateLimit, clientKey } from '../utils/ratelimit';
import { ApiError, safeErrorDiagnostics } from '../utils/errors';

export const authRoutes = new Hono<WorkerContext>();
const loginSchema = z.object({ email: z.email().max(254), password: z.string().min(1).max(200) });
const inviteSchema = z.object({ email: z.email().max(254), displayName: z.string().trim().min(2).max(100), role: z.enum(['engine_admin', 'editor']) });
const acceptSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(12).max(200) });
const normalizeEmail = (email: string) => email.trim().toLowerCase();

function publicUser(user: { id: string; email: string; displayName: string; role: 'engine_admin' | 'editor' }) {
  return { id: user.id, email: user.email, name: user.displayName, role: user.role };
}

// Sign-in readiness follows the New-engine- model: the administrator password
// and session signing secret are hosting secrets, so there is no first-run
// database write to prepare and the response never touches the database.
authRoutes.get('/setup-status', (c) => {
  const configured = Boolean(c.env.ADMIN_PASSWORD?.trim() && c.env.ADMIN_SESSION_SECRET?.trim());
  return c.json({ data: { bootstrapAvailable: false as const, blocker: configured ? null : ('admin_password_missing' as const) } });
});

// Retired: first-admin setup used to create the initial account (user, audit
// event and session) over Neon HTTP. Seed the engine_users administrator row
// instead (see apps/api/README.md), set ADMIN_PASSWORD and ADMIN_SESSION_SECRET,
// and sign in.
authRoutes.post('/bootstrap', () => {
  throw new ApiError(410, 'bootstrap_retired', 'First-admin setup has been retired. Set the ADMIN_PASSWORD and ADMIN_SESSION_SECRET Worker secrets, seed the administrator row, and sign in instead.');
});

authRoutes.post('/login', async (c) => {
  if (!rateLimit(clientKey(c, 'login'), 10, 60_000)) throw new ApiError(429, 'rate_limited', 'Too many sign-in attempts. Wait a moment and try again.');
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'validation_error', 'Enter your engine email and password.');
  const adminPassword = c.env.ADMIN_PASSWORD;
  if (!adminPassword?.trim() || !c.env.ADMIN_SESSION_SECRET?.trim()) {
    throw new ApiError(503, 'admin_auth_not_configured', 'Admin sign-in secrets are not configured. Set the ADMIN_PASSWORD and ADMIN_SESSION_SECRET Worker secrets, then reload this page.');
  }
  const email = normalizeEmail(parsed.data.email);
  const db = getDatabase(c.env);
  const [user] = await db.select().from(engineUsers).where(and(eq(engineUsers.email, email), eq(engineUsers.active, true))).limit(1);
  if (!user) {
    // Keep the failure timing similar to a wrong password.
    await derivePassword(parsed.data.password, '00000000000000000000000000000000');
    throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
  }
  // Accounts sign in with their stored password; engine administrators may also
  // use the ADMIN_PASSWORD hosting secret (constant-time digest comparison),
  // which is how the seeded row authenticates. Sign-in performs no database
  // writes at all — the session is an HMAC-signed cookie (see auth/session.ts).
  // Check the deployment-provided administrator password first. The seeded admin
  // account may have a legacy password verifier, and attempting PBKDF2 before this
  // comparison can fail on runtimes where that operation is unavailable—even when
  // the administrator entered the correct ADMIN_PASSWORD.
  const adminSecretValid = user.role === 'engine_admin'
    && await safeEqualDigest(parsed.data.password, adminPassword);
  const storedPasswordValid = adminSecretValid
    ? false
    : safeEqual(await derivePassword(parsed.data.password, user.passwordSalt), user.passwordHash);
  if (!adminSecretValid && !storedPasswordValid) throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
  await createSession(c, { id: user.id, email: user.email, displayName: user.displayName, role: user.role, active: user.active });
  return c.json({ data: { user: publicUser(user) } });
});

authRoutes.post('/logout', async (c) => { await destroySession(c); return c.body(null, 204); });
authRoutes.get('/me', async (c) => {
  const user = await currentUser(c);
  if (!user) throw new ApiError(401, 'authentication_required', 'Sign in to use the document engine.');
  return c.json({ user: publicUser(user), demo: false });
});

authRoutes.get('/users', async (c) => {
  const admin = await requireEngineAdmin(c);
  const users = await getDatabase(c.env).select({ id: engineUsers.id, email: engineUsers.email, displayName: engineUsers.displayName, role: engineUsers.role, active: engineUsers.active, createdAt: engineUsers.createdAt }).from(engineUsers).orderBy(engineUsers.createdAt);
  return c.json({ data: users, viewer: admin.id });
});

authRoutes.post('/invitations', async (c) => {
  const admin = await requireEngineAdmin(c);
  const parsed = inviteSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'validation_error', 'Enter a valid name, email and role.');
  const email = normalizeEmail(parsed.data.email);
  const db = getDatabase(c.env);
  const existing = await db.select({ id: engineUsers.id }).from(engineUsers).where(eq(engineUsers.email, email)).limit(1);
  if (existing.length) throw new ApiError(409, 'account_exists', 'An engine account already exists for that email.');
  const token = randomToken(36);
  // Compute the expiry inside SQL so the write never binds a JavaScript Date;
  // the response still reports the equivalent instant to the operator.
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await db.insert(engineInvitations).values({ tokenHash: await hashToken(token), email, displayName: parsed.data.displayName.trim(), role: parsed.data.role, invitedBy: admin.id, expiresAt: sql`now() + interval '48 hours'` });
  await recordEvent(db, { actorId: admin.id, eventType: 'user_invited', message: `Invited an engine ${parsed.data.role === 'engine_admin' ? 'administrator' : 'editor'}.`, details: { email, role: parsed.data.role } });
  const base = new URL(c.req.url).origin;
  return c.json({ data: { email, role: parsed.data.role, inviteUrl: `${base}/accept-invite?token=${encodeURIComponent(token)}`, expiresAt } }, 201);
});

authRoutes.post('/accept-invitation', async (c) => {
  if (!rateLimit(clientKey(c, 'accept'), 10, 60_000)) throw new ApiError(429, 'rate_limited', 'Too many invitation attempts. Wait a moment and try again.');
  const parsed = acceptSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'validation_error', 'Use a valid invitation and a password with at least 12 characters.');
  const db = getDatabase(c.env);
  const tokenHash = await hashToken(parsed.data.token);
  const [invitation] = await db.select().from(engineInvitations).where(and(eq(engineInvitations.tokenHash, tokenHash), gt(engineInvitations.expiresAt, new Date()), isNull(engineInvitations.acceptedAt))).limit(1);
  if (!invitation) throw new ApiError(400, 'invitation_invalid', 'This invitation is invalid, expired or already used.');
  const credentials = await hashPassword(parsed.data.password);
  const user = { id: crypto.randomUUID(), email: invitation.email, displayName: invitation.displayName, role: invitation.role };
  // Claim the invitation and create the account in one data-modifying statement: a
  // concurrent accept must not double-create the user, and a failed account insert
  // (for example a duplicate email) must not consume the invitation. Neon HTTP has no
  // interactive transactions, so both changes share one statement.
  try {
    const created = await db.execute(sql`WITH claimed AS (
      UPDATE public.engine_invitations SET accepted_at = now()
      WHERE token_hash = ${tokenHash} AND accepted_at IS NULL
      RETURNING token_hash
    ), created_user AS (
      INSERT INTO public.engine_users (id, email, display_name, role, password_hash, password_salt, created_by)
      SELECT ${user.id}, ${user.email}, ${user.displayName}, ${user.role}, ${credentials.hash}, ${credentials.salt}, ${invitation.invitedBy}
      FROM claimed
      RETURNING id
    )
    SELECT id FROM created_user`);
    if (!created.rows.length) throw new ApiError(409, 'invitation_used', 'This invitation was already accepted.');
  } catch (error) {
    if (safeErrorDiagnostics(error).errorCode === '23505') {
      throw new ApiError(409, 'account_exists', 'An engine account already exists for that email.', { cause: error });
    }
    throw error;
  }
  await recordEvent(db, { actorId: user.id, eventType: 'invitation_accepted', message: 'Invited engine account activated.', details: { role: user.role } });
  await createSession(c, { ...user, active: true });
  return c.json({ data: { user: publicUser(user) } }, 201);
});
