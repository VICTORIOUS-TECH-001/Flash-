import { neon } from '@neondatabase/serverless';
import { drizzle, type NeonHttpDatabase } from 'drizzle-orm/neon-http';
import type { EngineBindings } from '../env';
import * as schema from './schema';

export type EngineDatabase = NeonHttpDatabase<typeof schema>;

export function getDatabase(env: Pick<EngineBindings, 'DATABASE_URL' | 'APP_ENV' | 'DB'>): EngineDatabase {
  if (env.APP_ENV === 'test' && env.DB) return env.DB as EngineDatabase;
  const url = env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is not configured.');
  return drizzle(neon(url), { schema });
}
