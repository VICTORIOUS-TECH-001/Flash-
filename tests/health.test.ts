// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';

async function makeDatabase(migrated: boolean) {
  const pg = new PGlite();
  if (migrated) {
    let migration = await readFile(new URL('../apps/api/migrations/0001_engine.sql', import.meta.url), 'utf8');
    migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
    await pg.exec(migration);
  }
  const env = {
    APP_ENV: 'test',
    DATABASE_URL: 'pglite://in-memory-only',
    DB: drizzle(pg, { schema }),
  } as unknown as EngineBindings;
  return { pg, env };
}

afterEach(() => vi.restoreAllMocks());

describe('runtime database readiness and diagnostics', () => {
  it('reports the engine database ready only when its required schema is reachable', async () => {
    const { pg, env } = await makeDatabase(true);
    try {
      const response = await createApp().request('/health', {}, env);
      expect(response.status).toBe(200);
      const body = await response.json() as { status: string; configured: { database: boolean } };
      expect(body.status).toBe('ok');
      expect(body.configured.database).toBe(true);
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

  it('adds a reference id and safe error metadata for failed API requests', async () => {
    const { pg, env } = await makeDatabase(false);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await createApp().request('/api/auth/setup-status', {}, env);
      expect(response.status).toBe(500);
      const body = await response.json() as { error: { code: string }; requestId: string };
      expect(body.error.code).toBe('internal_error');
      expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(response.headers.get('X-Request-Id')).toBe(body.requestId);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0][1]).toMatchObject({ requestId: body.requestId, method: 'GET', path: '/api/auth/setup-status' });
      expect(JSON.stringify(log.mock.calls[0])).not.toContain('pglite://');
    } finally {
      await pg.close();
    }
  });
});
