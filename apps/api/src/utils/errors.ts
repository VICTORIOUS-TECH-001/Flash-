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
