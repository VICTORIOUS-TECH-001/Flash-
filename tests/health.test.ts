// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';
import { errorResponse } from '../apps/api/src/utils/errors';

async function makeDatabase(migrated: boolean) {
  const pg = new PGlite();
  if (migrated) {
    for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
      let migration = await readFile(new URL(`../apps/api/migrations/${file}`, import.meta.url), 'utf8');
      migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
      await pg.exec(migration);
    }
  }
  const env = {
    APP_ENV: 'test',
    DATABASE_URL: 'pglite://in-memory-only',
    ADMIN_PASSWORD: 'synthetic-admin-password-01',
    ADMIN_SESSION_SECRET: 'synthetic-session-secret-01',
    DOCUMENTS: {} as EngineBindings['DOCUMENTS'],
    DOCUMENT_QUEUE: {} as EngineBindings['DOCUMENT_QUEUE'],
    DB: drizzle(pg, { schema }),
  } as unknown as EngineBindings;
  return { pg, env };
}

afterEach(() => vi.restoreAllMocks());

describe('runtime database readiness and diagnostics', () => {
  it('turns unsupported cryptography into a safe actionable sign-in error', () => {
    const response = errorResponse(new DOMException('provider detail should not be exposed', 'NotSupportedError'));
    expect(response).toMatchObject({ status: 503, code: 'crypto_operation_unsupported' });
    expect(response.message).not.toContain('provider detail');
  });

  it('reports the engine database ready only when its required schema is reachable', async () => {
    const { pg, env } = await makeDatabase(true);
    try {
      const response = await createApp().request('/health', {}, env);
      expect(response.status).toBe(200);
      const body = await response.json() as { status: string; configured: { database: boolean }; checks: Record<string, { status: string }> };
      expect(body.status).toBe('ok');
      expect(body.configured.database).toBe(true);
      expect(body.checks).toMatchObject({
        database: { status: 'ok' }, schema: { status: 'ok' }, adminAuth: { status: 'ok' },
        passwordCrypto: { status: 'ok' }, sessionCrypto: { status: 'ok' },
      });
    } finally {
      await pg.close();
    }
  });

  it('returns degraded readiness when only the first migration is applied (0002 objects missing)', async () => {
    const pg = new PGlite();
    try {
      let migration = await readFile(new URL('../apps/api/migrations/0001_engine.sql', import.meta.url), 'utf8');
      migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
      await pg.exec(migration);
      const env = {
        APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only',
        ADMIN_PASSWORD: 'synthetic-admin-password-01', ADMIN_SESSION_SECRET: 'synthetic-session-secret-01',
        DOCUMENTS: {} as EngineBindings['DOCUMENTS'], DOCUMENT_QUEUE: {} as EngineBindings['DOCUMENT_QUEUE'],
        DB: drizzle(pg, { schema }),
      } as unknown as EngineBindings;
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const response = await createApp().request('/health', {}, env);
      expect(response.status).toBe(503);
      const body = await response.json() as { status: string; configured: { database: boolean } };
      expect(body.status).toBe('degraded');
      expect(body.configured.database).toBe(false);
    } finally {
      await pg.close();
    }
  });

  it('returns degraded readiness when the engine migration is missing', async () => {
    const { pg, env } = await makeDatabase(false);
    try {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const response = await createApp().request('/health', {}, env);
      expect(response.status).toBe(503);
      const body = await response.json() as { status: string; configured: { database: boolean } };
      expect(body.status).toBe('degraded');
      expect(body.configured.database).toBe(false);
    } finally {
      await pg.close();
    }
  });

  it('reports sign-in readiness from the administrator secrets', async () => {
    const { pg, env } = await makeDatabase(true);
    try {
      const app = createApp();
      const ready = await app.request('/api/auth/setup-status', {}, env);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({ data: { bootstrapAvailable: false, blocker: null } });

      delete env.ADMIN_PASSWORD;
      const missingSecret = await app.request('/api/auth/setup-status', {}, env);
      expect(await missingSecret.json()).toMatchObject({ data: { bootstrapAvailable: false, blocker: 'admin_password_missing' } });
    } finally {
      await pg.close();
    }
  });

  it('reports exact missing auth secret names in health diagnostics without exposing values', async () => {
    const { pg, env } = await makeDatabase(true);
    try {
      delete env.ADMIN_PASSWORD;
      const response = await createApp().request('/health', {}, env);
      expect(response.status).toBe(503);
      const body = await response.json() as { checks: Record<string, { status: string; missing?: string[] }> };
      expect(body.checks.adminAuth).toMatchObject({ status: 'missing', missing: ['ADMIN_PASSWORD'] });
    } finally {
      await pg.close();
    }
  });

  it('adds a reference id and safe error metadata for failed API requests', async () => {
    const { pg, env } = await makeDatabase(false);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      // Without a migrated schema the sign-in lookup fails, exercising the
      // same safe error path the retired bootstrap flow used to.
      const response = await createApp().request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.test', password: 'synthetic-admin-password-01' }),
      }, env);
      expect(response.status).toBe(503);
      const body = await response.json() as { error: { code: string }; requestId: string };
      expect(body.error.code).toBe('database_schema_mismatch');
      expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(response.headers.get('X-Request-Id')).toBe(body.requestId);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0][1]).toMatchObject({ requestId: body.requestId, method: 'POST', path: '/api/auth/login' });
      expect(JSON.stringify(log.mock.calls[0])).not.toContain('pglite://');
    } finally {
      await pg.close();
    }
  });
});
