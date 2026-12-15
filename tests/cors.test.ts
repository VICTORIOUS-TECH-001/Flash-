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
  for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
    let migration = await readFile(new URL(`../apps/api/migrations/${file}`, import.meta.url), 'utf8');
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

describe('CORS policy', () => {
  it('never reflects an arbitrary origin when ALLOWED_ORIGINS is empty', async () => {
    const { pg, env } = await makeDatabase();
    try {
      const response = await createApp().request(
        '/api/documents',
        { method: 'GET', headers: { Origin: 'https://evil.example.com' } },
        env,
      );
      // Unauthenticated -> 401, but the important part is that no CORS allow-origin
      // header is emitted for a cross-origin caller.
      expect(response.status).toBe(401);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    } finally {
      await pg.close();
    }
  });

  it('allows a configured origin and refuses to echo an unconfigured one', async () => {
    const { pg, env } = await makeDatabase();
    env.ALLOWED_ORIGINS = 'https://app.example.com';
    try {
      const allowed = await createApp().request(
        '/api/documents',
        { method: 'GET', headers: { Origin: 'https://app.example.com' } },
        env,
      );
      expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
      expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

      const refused = await createApp().request(
        '/api/documents',
        { method: 'GET', headers: { Origin: 'https://evil.example.com' } },
        env,
      );
      expect(refused.headers.get('access-control-allow-origin')).not.toBe('https://evil.example.com');
    } finally {
      await pg.close();
    }
  });
});
