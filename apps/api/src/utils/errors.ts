export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorResponse(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof ApiError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof Error && error.name === 'ZodError') return { status: 400, code: 'validation_error', message: 'The request is invalid.' };
  return { status: 500, code: 'internal_error', message: 'The request could not be completed.' };
}

/** Safe diagnostics for logs: intentionally excludes exception messages, which can
 * contain SQL text, request data, or connection details. */
export function safeErrorDiagnostics(error: unknown): { errorType: string; errorCode?: string } {
  const errorType = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(error.name)
    ? error.name
    : 'UnknownError';
  const code = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  return {
    errorType,
    ...(typeof code === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(code) ? { errorCode: code } : {}),
  };
}
