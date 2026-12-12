import { neon } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import type { EngineBindings } from '../env';
import * as schema from './schema';

export type EngineDatabase = ReturnType<typeof getDatabase>;

export function getDatabase(env: Pick<EngineBindings, 'DATABASE_URL'>) {
  const url = env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is not configured.');
  return drizzle(neon(url), { schema });
}
