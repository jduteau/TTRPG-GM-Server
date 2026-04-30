import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../../types';
import { ZodError } from 'zod';

/**
 * Express error handler middleware.
 * Must be registered LAST (after all routes) with 4 parameters.
 * Returns ApiError shape on all unhandled errors.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    const error: ApiError = {
      error: 'Validation error',
      code: 'VALIDATION_ERROR',
      details: err.flatten(),
    };
    res.status(400).json(error);
    return;
  }

  // Known operational errors with a status code attached
  if (isHttpError(err)) {
    const error: ApiError = {
      error: err.message,
      code: err.code ?? 'ERROR',
    };
    res.status(err.status).json(error);
    return;
  }

  // Unknown errors — log and return generic 500
  console.error('[ErrorHandler] Unhandled error:', err);
  const error: ApiError = {
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  };
  res.status(500).json(error);
}

interface HttpError {
  status: number;
  message: string;
  code?: string;
}

function isHttpError(err: unknown): err is HttpError {
  if (
    typeof err !== 'object' ||
    err === null ||
    !('status' in err) ||
    typeof (err as Record<string, unknown>)['status'] !== 'number'
  ) {
    return false;
  }
  const status = (err as Record<string, unknown>)['status'] as number;
  // Guard against child_process exit codes (e.g. git's 128) being used as HTTP statuses
  return status >= 100 && status < 600;
}

/**
 * Creates a simple HTTP error object for throwing in route handlers.
 */
export function createHttpError(status: number, message: string, code?: string): HttpError {
  return { status, message, code };
}
