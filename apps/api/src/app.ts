import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import type { EngineBindings, WorkerContext } from './env';
import { documentRoutes } from './routes/documents';
import { authRoutes } from './routes/auth';
import { healthRoutes } from './routes/health';
import { integrationRoutes } from './routes/integration';
import { providerRoutes } from './routes/providers';
import { errorResponse, safeErrorDiagnostics } from './utils/errors';

export function createApp() {
  const app = new Hono<WorkerContext>();
  app.use('/api/*', async (c, next) => {
    const origins = (c.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    // When no explicit allow-list is configured we emit no CORS headers at all, so the
    // API refuses cross-origin access by default. Never reflect the request Origin:
    // doing so with `credentials: true` would turn the API into an open CORS proxy.
    if (!origins.length) return next();
    const middleware = cors({
      origin: origins,
      allowHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Fire-Counsel-Signature', 'X-Fire-Counsel-Timestamp'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      credentials: true,
      maxAge: 600,
    });
    return middleware(c, next);
  });
  app.use('/api/*', bodyLimit({
    maxSize: 26 * 1024 * 1024,
    onError: (c) => c.json({ error: { code: 'payload_too_large', message: 'Request is larger than the configured 26 MiB limit.' } }, 413),
  }));

  app.route('/health', healthRoutes);
  app.route('/api/auth', authRoutes);
  app.route('/api/documents', documentRoutes);
  app.route('/api/providers', providerRoutes);
  app.route('/api/integrations', integrationRoutes);

  app.notFound((c) => {
    if (c.env.ASSETS) return c.env.ASSETS.fetch(c.req.raw);
    return c.json({ error: { code: 'not_found', message: 'Route not found.' } }, 404);
  });

  app.onError((error, c) => {
    const safe = errorResponse(error);
    const requestId = crypto.randomUUID();
    c.header('X-Request-Id', requestId);
    if (safe.status >= 500) {
      console.error('Engine API error', {
        requestId,
        method: c.req.method,
        path: c.req.path,
        apiCode: safe.code,
        ...safeErrorDiagnostics(error),
      });
    }
    return c.json({ error: { code: safe.code, message: safe.message }, requestId }, safe.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503);
  });
  return app;
}

export type AppBindings = EngineBindings;
