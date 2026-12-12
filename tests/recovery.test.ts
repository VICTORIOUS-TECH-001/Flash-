// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings, ProcessingMessage } from '../apps/api/src/env';
import { recoverStaleJobs } from '../apps/api/src/services/recovery';

describe('scheduled stale-job recovery query', () => {
  it('runs against the shipped migration when there are no pending documents', async () => {
    const pg = new PGlite();
    let migration = await readFile(new URL('../apps/api/migrations/0001_engine.sql', import.meta.url), 'utf8');
    migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
    await pg.exec(migration);
    const sent: ProcessingMessage[] = [];
    const env = {
      APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: drizzle(pg, { schema }),
      DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { sent.push(message); } },
    } as unknown as EngineBindings;
    try {
      await expect(recoverStaleJobs(env)).resolves.toBe(0);
      expect(sent).toHaveLength(0);
    } finally {
      await pg.close();
    }
  });
});
