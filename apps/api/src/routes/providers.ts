import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { providerSettings } from '../db/schema';
import { requireEngineAdmin } from '../auth/session';
import { encryptSecret } from '../providers/vault';
import { verifyPage } from '../providers/router';
import { randomToken } from '../auth/crypto';
import { recordEvent } from '../services/events';
import { ApiError } from '../utils/errors';

export const providerRoutes = new Hono<WorkerContext>();
const providerSchema = z.object({
  provider: z.enum(['anthropic', 'gemini', 'openai_compatible']),
  displayName: z.string().trim().min(2).max(80),
  model: z.string().trim().min(2).max(140),
  baseUrl: z.string().url().max(300).optional().or(z.literal('')),
  apiKey: z.string().trim().min(8).max(500),
  allowPaid: z.boolean().default(false),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(1000).default(100),
});

providerRoutes.get('/', async (c) => {
  await requireEngineAdmin(c);
  const rows = await getDatabase(c.env).select().from(providerSettings).orderBy(asc(providerSettings.priority));
  return c.json({ data: rows.map(({ encryptedApiKey, ...row }) => ({ ...row, keyConfigured: Boolean(encryptedApiKey), keyPreview: '••••••••' })) });
});

providerRoutes.post('/', async (c) => {
  const admin = await requireEngineAdmin(c);
  const input = providerSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new ApiError(400, 'provider_config_invalid', 'Provide a valid provider, model, display name and API credential.');
  if (!c.env.CREDENTIAL_ENCRYPTION_KEY) throw new ApiError(503, 'encryption_key_missing', 'Set the engine credential-encryption secret before storing provider keys.');
  const id = randomToken(18);
  const encryptedApiKey = await encryptSecret(input.data.apiKey, c.env.CREDENTIAL_ENCRYPTION_KEY);
  const row = {
    id, provider: input.data.provider, displayName: input.data.displayName, model: input.data.model,
    baseUrl: input.data.provider === 'openai_compatible' ? input.data.baseUrl || null : null,
    encryptedApiKey, allowPaid: input.data.allowPaid, enabled: input.data.enabled,
    priority: input.data.priority, createdBy: admin.id,
  };
  await getDatabase(c.env).insert(providerSettings).values(row);
  await recordEvent(getDatabase(c.env), { actorId: admin.id, eventType: 'provider_configured', message: 'Engine document-AI provider configured.', details: { provider: row.provider, model: row.model, allowPaid: row.allowPaid } });
  return c.json({ data: { id, provider: row.provider, displayName: row.displayName, model: row.model, enabled: row.enabled, allowPaid: row.allowPaid, keyConfigured: true } }, 201);
});

providerRoutes.post('/test', async (c) => {
  const admin = await requireEngineAdmin(c);
  const started = Date.now();
  const result = await verifyPage(c.env, { pageNumber: 1, rawText: 'Synthetic provider check. Preserve the exact string: FC-TEST-104.' });
  await recordEvent(getDatabase(c.env), { actorId: admin.id, eventType: 'provider_tested', message: 'Synthetic document-AI provider test completed.', details: { provider: result.provider, model: result.model, latencyMs: Date.now() - started } });
  return c.json({ data: { success: true, provider: result.provider, model: result.model, latencyMs: Date.now() - started } });
});

providerRoutes.delete('/:id', async (c) => {
  const admin = await requireEngineAdmin(c);
  const id = c.req.param('id');
  const result = await getDatabase(c.env).delete(providerSettings).where(eq(providerSettings.id, id)).returning({ id: providerSettings.id, provider: providerSettings.provider });
  if (!result.length) throw new ApiError(404, 'provider_not_found', 'Provider configuration was not found.');
  await recordEvent(getDatabase(c.env), { actorId: admin.id, eventType: 'provider_removed', message: 'Engine document-AI provider configuration removed.', details: { provider: result[0].provider } });
  return c.body(null, 204);
});
