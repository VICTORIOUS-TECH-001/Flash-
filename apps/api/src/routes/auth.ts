import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { engineInvitations, engineUsers } from '../db/schema';
import { currentUser, createSession, destroySession, requireEngineAdmin, setSessionCookie } from '../auth/session';
import { derivePassword, hashPassword, hashToken, randomToken, safeEqual } from '../auth/crypto';
import { recordEvent } from '../services/events';
import { rateLimit, clientKey } from '../utils/ratelimit';
import { ApiError, safeErrorDiagnostics } from '../utils/errors';

export const authRoutes = new Hono<WorkerContext>();
const bootstrapSchema = z.object({ email: z.email().max(254), displayName: z.string().trim().min(2).max(100), password: z.string().min(12).max(200) });
const loginSchema = z.object({ email: z.email().max(254), password: z.string().min(1).max(200) });
const inviteSchema = z.object({ email: z.email().max(254), displayName: z.string().trim().min(2).max(100), role: z.enum(['engine_admin', 'editor']) });
const acceptSchema = z.object({ token: z.string().min(20).max(200), password: z.string().min(12).max(200) });
const normalizeEmail = (email: string) => email.trim().toLowerCase();

function publicUser(user: { id: string; email: string; displayName: string; role: 'engine_admin' | 'editor' }) {
  return { id: user.id, email: user.email, name: user.displayName, role: user.role };
}

authRoutes.get('/setup-status', async (c) => {
  const tokenConfigured = Boolean(c.env.BOOTSTRAP_TOKEN?.trim());
  const db = getDatabase(c.env);
  const users = await db.select({ id: engineUsers.id }).from(engineUsers).limit(1);
  if (users.length) return c.json({ data: { bootstrapAvailable: false, blocker: 'already_initialized' as const } });
  if (!tokenConfigured) return c.json({ data: { bootstrapAvailable: false, blocker: 'bootstrap_token_missing' as const } });

  // Read-only permission preflight. An explicit denial can explain why setup is
  // unavailable; missing/null metadata is treated as unknown and may be tested by
  // the protected bootstrap write instead of hiding the form.
  const result = await db.execute(sql`SELECT
    has_table_privilege(current_user, 'public.engine_users', 'INSERT') AS can_insert_user,
    has_table_privilege(current_user, 'public.engine_sessions', 'INSERT') AS can_insert_session,
    has_table_privilege(current_user, 'public.engine_document_events', 'INSERT') AS can_insert_event
  `);
  const access = result.rows[0] as { can_insert_user?: boolean | null; can_insert_session?: boolean | null; can_insert_event?: boolean | null } | undefined;
  // Treat an absent/null privilege result as unknown, not as an explicit denial.
  // The bootstrap write itself remains authoritative and reports permission errors.
  const canPersistBootstrap = access?.can_insert_user !== false
    && access?.can_insert_session !== false
    && access?.can_insert_event !== false;
  return c.json({ data: {
    bootstrapAvailable: canPersistBootstrap,
    blocker: canPersistBootstrap ? null : 'database_write_permissions_missing' as const,
  } });
});

// One-time, secret-protected first administrator setup; it closes after the first account.
authRoutes.post('/bootstrap', async (c) => {
  if (!rateLimit(clientKey(c, 'bootstrap'), 5, 60_000)) throw new ApiError(429, 'rate_limited', 'Too many setup attempts. Wait a moment and try again.');
  const expected = c.env.BOOTSTRAP_TOKEN?.trim();
  const supplied = (c.req.header('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  // Without a configured secret the route is intentionally indistinguishable from a
  // missing one. When a secret IS configured, the setup form is already public, so a
  // fake 404 only hides the real operator mistake (wrong or rotated secret). Report it
  // clearly and log safe diagnostics — never either token value.
  if (!expected) throw new ApiError(404, 'not_found', 'Route not found.');
  if (!safeEqual(expected, supplied)) {
    console.error('Engine bootstrap attempt rejected', {
      errorType: 'BootstrapSecretError',
      errorCode: 'bootstrap_secret_mismatch',
      expectedLength: expected.length,
      suppliedLength: supplied.length,
    });
    throw new ApiError(403, 'bootstrap_secret_invalid', 'The one-time bootstrap secret is incorrect. Check the BOOTSTRAP_TOKEN Worker secret (npx wrangler secret put BOOTSTRAP_TOKEN) and try again.');
  }
  const parsed = bootstrapSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'validation_error', 'Enter a valid name, email and password of at least 12 characters.');
  const db = getDatabase(c.env);
  const existing = await db.select({ id: engineUsers.id }).from(engineUsers).limit(1);
  if (existing.length) throw new ApiError(409, 'bootstrap_closed', 'The first administrator has already been created.');
  const credentials = await hashPassword(parsed.data.password);
  const id = crypto.randomUUID();
  const email = normalizeEmail(parsed.data.email);
  const displayName = parsed.data.displayName.trim();
  const sessionToken = randomToken();
  const sessionTokenHash = await hashToken(sessionToken);
  const sessionExpiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);

  // Neon HTTP does not support Drizzle's interactive transaction API. Use one
  // data-modifying statement so the account, audit event, and session either all
  // commit or all roll back; never leave a half-created first administrator.
  try {
    await db.execute(sql`WITH created_user AS (
      INSERT INTO public.engine_users (id, email, display_name, role, password_hash, password_salt)
      VALUES (${id}, ${email}, ${displayName}, 'engine_admin', ${credentials.hash}, ${credentials.salt})
      RETURNING id
    ), created_event AS (
      INSERT INTO public.engine_document_events (id, actor_id, event_type, message, details)
      SELECT ${randomToken(18)}, id, 'engine_bootstrapped', 'Initial engine administrator created.', '{}'::jsonb
      FROM created_user
      RETURNING id
    ), created_session AS (
      INSERT INTO public.engine_sessions (token_hash, user_id, expires_at)
      SELECT ${sessionTokenHash}, id, ${sessionExpiresAt}
      FROM created_user
      RETURNING token_hash
    )
    SELECT id FROM created_user`);
  } catch (error) {
    if (safeErrorDiagnostics(error).errorCode === '42501') {
      throw new ApiError(503, 'database_write_denied', 'The engine database role lacks permission to finish account setup.', { cause: error });
    }
    throw error;
  }

  const user = { id, email, displayName, role: 'engine_admin' as const };
  setSessionCookie(c, sessionToken, sessionExpiresAt);
  return c.json({ data: { user: publicUser(user) } }, 201);
});

authRoutes.post('/login', async (c) => {
  if (!rateLimit(clientKey(c, 'login'), 10, 60_000)) throw new ApiError(429, 'rate_limited', 'Too many sign-in attempts. Wait a moment and try again.');
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, 'validation_error', 'Enter your engine email and password.');
  const email = normalizeEmail(parsed.data.email);
  const db = getDatabase(c.env);
  const [user] = await db.select().from(engineUsers).where(and(eq(engineUsers.email, email), eq(engineUsers.active, true))).limit(1);
  const candidate = user ? await derivePassword(parsed.data.password, user.passwordSalt) : await derivePassword(parsed.data.password, '00000000000000000000000000000000');
  if (!user || !safeEqual(candidate, user.passwordHash)) throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
  await createSession(c, { id: user.id, email: user.email, displayName: user.displayName, role: user.role, active: user.active });
  await recordEvent(db, { actorId: user.id, eventType: 'user_signed_in', message: 'Engine account signed in.' });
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
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
  await db.insert(engineInvitations).values({ tokenHash: await hashToken(token), email, displayName: parsed.data.displayName.trim(), role: parsed.data.role, invitedBy: admin.id, expiresAt });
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
  // interactive transactions, so this mirrors the bootstrap CTE.
  try {
    const created = await db.execute(sql`WITH claimed AS (
      UPDATE public.engine_invitations SET accepted_at = ${new Date()}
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
