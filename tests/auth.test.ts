// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';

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
});
