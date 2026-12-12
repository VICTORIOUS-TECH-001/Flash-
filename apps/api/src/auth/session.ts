import { and, eq, gt } from 'drizzle-orm';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { engineSessions, engineUsers } from '../db/schema';
import { hashToken, randomToken } from './crypto';
import { ApiError } from '../utils/errors';

const COOKIE = 'fc_engine_session';
const SESSION_HOURS = 12;
export type EngineUser = { id: string; email: string; displayName: string; role: 'engine_admin' | 'editor'; active: boolean };

type Ctx = Context<WorkerContext>;

export function setSessionCookie(c: Ctx, token: string, expiresAt: Date) {
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: c.env.APP_ENV !== 'development',
    sameSite: 'Lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function createSession(c: Ctx, user: EngineUser) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000);
  const db = getDatabase(c.env);
  await db.insert(engineSessions).values({ tokenHash: await hashToken(token), userId: user.id, expiresAt });
  setSessionCookie(c, token, expiresAt);
}

export async function currentUser(c: Ctx): Promise<EngineUser | null> {
  const token = getCookie(c, COOKIE);
  if (!token) return null;
  const db = getDatabase(c.env);
  const tokenHash = await hashToken(token);
  const [row] = await db.select({
    id: engineUsers.id, email: engineUsers.email, displayName: engineUsers.displayName,
    role: engineUsers.role, active: engineUsers.active,
  }).from(engineSessions)
    .innerJoin(engineUsers, eq(engineSessions.userId, engineUsers.id))
    .where(and(eq(engineSessions.tokenHash, tokenHash), gt(engineSessions.expiresAt, new Date()), eq(engineUsers.active, true)))
    .limit(1);
  return row || null;
}

export async function requireUser(c: Ctx): Promise<EngineUser> {
  const user = await currentUser(c);
  if (!user) throw new ApiError(401, 'authentication_required', 'Sign in to use the document engine.');
  return user;
}

export async function requireEngineAdmin(c: Ctx): Promise<EngineUser> {
  const user = await requireUser(c);
  if (user.role !== 'engine_admin') throw new ApiError(403, 'engine_admin_required', 'Engine administrator permission is required.');
  return user;
}

export async function destroySession(c: Ctx) {
  const token = getCookie(c, COOKIE);
  if (token) await getDatabase(c.env).delete(engineSessions).where(eq(engineSessions.tokenHash, await hashToken(token)));
  deleteCookie(c, COOKIE, { path: '/' });
}
