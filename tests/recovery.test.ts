// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings, ProcessingMessage } from '../apps/api/src/env';
import { purgeExpiredSessions, recoverStaleJobs } from '../apps/api/src/services/recovery';

describe('scheduled stale-job recovery query', () => {
  it('runs against the shipped migration when there are no pending documents', async () => {
    const pg = new PGlite();
    for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
      let migration = await readFile(new URL(`../apps/api/migrations/${file}`, import.meta.url), 'utf8');
      migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
      await pg.exec(migration);
    }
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

  it('re-queues a processing document whose lease has expired', async () => {
    const pg = new PGlite();
    for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
      let migration = await readFile(new URL(`../apps/api/migrations/${file}`, import.meta.url), 'utf8');
      migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
      await pg.exec(migration);
    }
    const db = drizzle(pg, { schema });
    const sent: ProcessingMessage[] = [];
    const env = {
      APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db,
      DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { sent.push(message); } },
    } as unknown as EngineBindings;
    try {
      await db.insert(schema.engineUsers).values({ id: 'stale-user-1', email: 'stale@example.test', displayName: 'Stale Tester', role: 'editor', passwordHash: 'hash-value', passwordSalt: 'salt-value' });
      await db.insert(schema.documents).values({
        id: 'doc-stale-lease', title: 'Stale document', fileName: 'stale.pdf', mimeType: 'application/pdf',
        sizeBytes: 12, sha256: 'a'.repeat(64), storageKey: 'sources/doc-stale-lease/original', category: 'Other',
        status: 'processing', progress: 40, createdBy: 'stale-user-1', leaseToken: 'expired-lease', leaseUntil: new Date(Date.now() - 60_000),
      });
      expect(await recoverStaleJobs(env)).toBe(1);
      expect(sent).toHaveLength(1);
      const [requeued] = await db.select().from(schema.documents);
      expect(requeued.status).toBe('queued');
      expect(requeued.leaseToken).toBeNull();
    } finally {
      await pg.close();
    }
  });
});

describe('scheduled session cleanup', () => {
  it('removes expired sessions and keeps live ones', async () => {
    const pg = new PGlite();
    for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
      let migration = await readFile(new URL(`../apps/api/migrations/${file}`, import.meta.url), 'utf8');
      migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
      await pg.exec(migration);
    }
    const db = drizzle(pg, { schema });
    const env = { APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db } as unknown as EngineBindings;
    try {
      await db.insert(schema.engineUsers).values({ id: 'session-user-1', email: 'sessions@example.test', displayName: 'Session Tester', role: 'editor', passwordHash: 'hash-value', passwordSalt: 'salt-value' });
      await db.insert(schema.engineSessions).values([
        { tokenHash: 'expired-session-hash', userId: 'session-user-1', expiresAt: new Date(Date.now() - 60_000) },
        { tokenHash: 'live-session-hash', userId: 'session-user-1', expiresAt: new Date(Date.now() + 60 * 60_000) },
      ]);
      expect(await purgeExpiredSessions(env)).toBe(1);
      const remaining = await db.select().from(schema.engineSessions);
      expect(remaining.map((row) => row.tokenHash)).toEqual(['live-session-hash']);
    } finally {
      await pg.close();
    }
  });
});
