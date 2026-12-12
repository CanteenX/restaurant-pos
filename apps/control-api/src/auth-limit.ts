import { HttpException } from '@nestjs/common';

/**
 * Body of the sign-in limiter's 429. deploy/control/xff-check.mjs matches it
 * exactly, so a 429 from anything else (the hosting edge, a proxy) never
 * counts as proof that the app's per-address limit works.
 */
export const AUTH_LIMIT_MESSAGE = 'Too many attempts';
const TOO_MANY_REQUESTS = 429;

export class AuthLimitException extends HttpException {
  constructor() { super(AUTH_LIMIT_MESSAGE, TOO_MANY_REQUESTS); }
}

export function authLimitExceeded() { return new AuthLimitException(); }
