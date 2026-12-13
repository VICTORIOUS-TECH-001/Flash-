export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApiError';
  }
}

export function errorResponse(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof ApiError) return { status: error.status, code: error.code, message: error.message };
  if (error instanceof Error && error.name === 'ZodError') return { status: 400, code: 'validation_error', message: 'The request is invalid.' };
  if (error instanceof Error && error.name === 'NotSupportedError') {
    return { status: 503, code: 'crypto_operation_unsupported', message: 'This Worker runtime cannot complete a required secure sign-in operation. Check the deployed Worker compatibility and crypto support.' };
  }
  const diagnosticCode = safeErrorDiagnostics(error).errorCode;
  if (diagnosticCode === '42501') {
    return { status: 503, code: 'database_permission_denied', message: 'The Worker database role lacks permission for this operation. Check the Neon role grants.' };
  }
  if (diagnosticCode === '42P01' || diagnosticCode === '42703') {
    return { status: 503, code: 'database_schema_mismatch', message: 'The Neon database is missing a required table or column. Check that the current engine migration was applied.' };
  }
  if (diagnosticCode?.startsWith('08')) {
    return { status: 503, code: 'database_unavailable', message: 'The Worker could not complete its Neon database request. Check the Worker DATABASE_URL and Neon availability.' };
  }
  return { status: 500, code: 'internal_error', message: 'The request could not be completed.' };
}

/** Safe diagnostics for logs: intentionally excludes exception messages, which can
 * contain SQL text, request data, or connection details. */
export function safeErrorDiagnostics(error: unknown): { errorType: string; errorCode?: string } {
  const errorType = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(error.name)
    ? error.name
    : 'UnknownError';
  let current: unknown = error;
  let errorCode: string | undefined;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = 'code' in current ? (current as { code?: unknown }).code : undefined;
    if (typeof candidate === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(candidate)) {
      errorCode = candidate;
      // Prefer a nested SQLSTATE (for example 42501) over a translated API code.
      if (/^[0-9A-Z]{5}$/.test(candidate)) break;
    }
    current = 'cause' in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return { errorType, ...(errorCode ? { errorCode } : {}) };
}
