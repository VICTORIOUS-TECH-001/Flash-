type WaitUntilContext = { executionCtx?: { waitUntil(promise: Promise<unknown>): void } };

/**
 * Runs ancillary work (status email, audit) without letting it block or fail the
 * request. When a Worker ExecutionContext is available the promise is registered with
 * `waitUntil`, otherwise (local tests, dev server) it simply runs in the background.
 * The promise is isolated so a rejected notification can never surface as an unhandled
 * rejection or roll back the request that triggered it.
 */
export function runInBackground(c: WaitUntilContext, promise: Promise<unknown>): void {
  const guarded = promise.catch(() => undefined);
  try {
    c.executionCtx?.waitUntil(guarded);
  } catch {
    void guarded;
  }
}
