import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../../types';

/**
 * Bearer token authentication middleware.
 *
 * Reads the expected token from the AUTH_TOKEN environment variable.
 * All requests except GET /health must pass a valid Authorization: Bearer {token} header.
 *
 * Returns 401 { error, code } on missing or invalid token.
 * Spec §11 Authentication.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authToken = process.env['AUTH_TOKEN'];

  // AUTH_TOKEN must be configured in production
  if (!authToken) {
    const error: ApiError = {
      error: 'Server misconfiguration: AUTH_TOKEN not set',
      code: 'SERVER_ERROR',
    };
    res.status(500).json(error);
    return;
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    const error: ApiError = {
      error: 'Unauthorized',
      code: 'AUTH_REQUIRED',
    };
    res.status(401).json(error);
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();

  // Constant-time comparison to prevent timing attacks
  if (!timingSafeEqual(token, authToken)) {
    const error: ApiError = {
      error: 'Unauthorized',
      code: 'AUTH_REQUIRED',
    };
    res.status(401).json(error);
    return;
  }

  next();
}

/**
 * Constant-time string comparison to prevent timing-based token enumeration.
 */
function timingSafeEqual(a: string, b: string): boolean {
  // Pad both to the same length to avoid early exit on length mismatch
  const maxLen = Math.max(a.length, b.length);
  const aBuf = Buffer.alloc(maxLen);
  const bBuf = Buffer.alloc(maxLen);
  aBuf.write(a);
  bBuf.write(b);

  let result = 0;
  for (let i = 0; i < maxLen; i++) {
    // XOR: accumulate differences without branching
    result |= (aBuf[i] as number) ^ (bBuf[i] as number);
  }
  return result === 0;
}
