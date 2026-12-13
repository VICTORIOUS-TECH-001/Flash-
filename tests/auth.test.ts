// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';
import { hashToken } from '../apps/api/src/auth/crypto';

async function makeDatabase() {
  const pg = new PGlite();
  let migration = await readFile(new URL('../apps/api/migrations/0001_engine.sql', import.meta.url), 'utf8');
  migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
  await pg.exec(migration);
  const env = {
    APP_ENV: 'test',
    DATABASE_URL: 'pglite://in-memory-only',
    DB: drizzle(pg, { schema }),
  } as unknown as EngineBindings;
  return { pg, env };
}

describe('authentication and authorization', () => {
  it('rejects unauthenticated access to the document list', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const response = await createApp().request('/api/documents', {}, env);
      expect(response.status).toBe(401);
    } finally {
      await pg.close();
    }
  });

  it('rejects unauthenticated provider configuration', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const response = await createApp().request('/api/providers', {}, env);
      expect(response.status).toBe(401);
    } finally {
      await pg.close();
    }
  });

  it('rejects unauthenticated Fire Counsel callbacks', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const response = await createApp().request('/api/integrations/fire-counsel/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentId: 'x', submissionId: 'y', status: 'published', occurredAt: new Date().toISOString() }),
      }, env);
      expect(response.status).toBe(503);
    } finally {
      await pg.close();
    }
  });

  it('reports an incorrect bootstrap secret instead of a fake route-not-found', async () => {
    const { pg, env } = await makeDatabase();
    try {
      env.BOOTSTRAP_TOKEN = 'configured-bootstrap-secret-for-tests';
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const response = await createApp().request('/api/auth/bootstrap', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong-bootstrap-secret-for-tests', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', displayName: 'Test Admin', password: 'test-admin-password-123' }),
      }, env);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: { code: 'bootstrap_secret_invalid', message: expect.stringContaining('bootstrap secret is incorrect') } });
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0][1]).toMatchObject({ errorType: 'BootstrapSecretError', errorCode: 'bootstrap_secret_mismatch' });
      // Never log either token value — only their lengths.
      expect(JSON.stringify(log.mock.calls)).not.toContain('configured-bootstrap-secret-for-tests');
      expect(JSON.stringify(log.mock.calls)).not.toContain('wrong-bootstrap-secret-for-tests');
      expect((await pg.query('SELECT id FROM engine_users')).rows).toHaveLength(0);
    } finally {
      await pg.close();
    }
  });

  it('logs in with the PBKDF2 password verifier created by bootstrap', async () => {
    const { pg, env } = await makeDatabase();
    try {
      env.BOOTSTRAP_TOKEN = 'synthetic-bootstrap-secret-for-login-test';
      const bootstrap = await createApp().request('/api/auth/bootstrap', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', displayName: 'Test Admin', password: 'test-admin-password-123' }),
      }, env);
      expect(bootstrap.status).toBe(201);

      const login = await createApp().request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', password: 'test-admin-password-123' }),
      }, env);
      expect(login.status).toBe(200);
      expect(await login.json()).toMatchObject({ data: { user: { email: 'admin@example.test', role: 'engine_admin' } } });
      expect(login.headers.get('set-cookie')).toContain('fc_engine_session=');
    } finally {
      await pg.close();
    }
  });

  it('keeps the bootstrap route hidden while no secret is configured', async () => {
    const { pg, env } = await makeDatabase();
    try {
      env.BOOTSTRAP_TOKEN = '';
      const response = await createApp().request('/api/auth/bootstrap', {
        method: 'POST',
        headers: { Authorization: 'Bearer some-token-longer-than-20-chars', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', displayName: 'Test Admin', password: 'test-admin-password-123' }),
      }, env);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: 'not_found' } });
    } finally {
      await pg.close();
    }
  });

  it('rolls back the invitation when the account already exists', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const token = 'duplicate-email-invitation-token-01';
      const tokenHash = await hashToken(token);
      await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('existing-user-1', 'taken@example.test', 'Taken Account', 'editor', 'hash-value', 'salt-value')`);
      await pg.query(`INSERT INTO engine_invitations (token_hash, email, display_name, role, invited_by, expires_at) VALUES ('${tokenHash}', 'taken@example.test', 'Taken Account', 'editor', 'existing-user-1', now() + interval '1 hour')`);
      const response = await createApp().request('/api/auth/accept-invitation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: 'brand-new-password-123' }),
      }, env);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: 'account_exists' } });
      // The single-statement claim must roll back: no half-created account, and the
      // invitation stays usable for the correct address later.
      expect((await pg.query('SELECT id FROM engine_users')).rows).toHaveLength(1);
      const invitation = await pg.query('SELECT accepted_at FROM engine_invitations');
      expect((invitation.rows[0] as { accepted_at: string | null }).accepted_at).toBeNull();
    } finally {
      await pg.close();
    }
  });

  it('accepts an invitation exactly once', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const token = 'single-use-invitation-token-0001';
      const tokenHash = await hashToken(token);
      await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('inviter-user-1', 'inviter@example.test', 'Inviter Account', 'engine_admin', 'hash-value', 'salt-value')`);
      await pg.query(`INSERT INTO engine_invitations (token_hash, email, display_name, role, invited_by, expires_at) VALUES ('${tokenHash}', 'invitee@example.test', 'Invitee Account', 'editor', 'inviter-user-1', now() + interval '1 hour')`);
      const first = await createApp().request('/api/auth/accept-invitation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: 'brand-new-password-123' }),
      }, env);
      expect(first.status).toBe(201);
      const second = await createApp().request('/api/auth/accept-invitation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password: 'another-password-12345' }),
      }, env);
      expect(second.status).toBe(400);
      expect((await pg.query('SELECT id FROM engine_users')).rows).toHaveLength(2);
    } finally {
      await pg.close();
    }
  });
});
