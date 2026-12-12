import type { IncomingMessage, ServerResponse } from 'node:http';

import { createProxySecretCheck } from './client-address.js';

/** The DB-free liveness route used by Render's health check and the keep-alive. */
const LIVENESS_METHOD = 'GET';
const LIVENESS_URL = '/api/control/v1/health';
const NOT_FOUND_BODY = '{"statusCode":404,"message":"Not Found"}';
const FLAG_VALUES: Readonly<Record<string, boolean>> = { true: true, '1': true, false: false, '0': false };

/** CONTROL_REQUIRE_PROXY_SECRET: off when unset; "true"/"1" or "false"/"0" only. Never echoes the value. */
export function readRequireProxySecret(env: NodeJS.ProcessEnv): boolean {
  const value = env.CONTROL_REQUIRE_PROXY_SECRET;
  if (value === undefined || value === '') return false;
  const parsed = FLAG_VALUES[value];
  if (!Object.hasOwn(FLAG_VALUES, value) || parsed === undefined) {
    throw new Error('Invalid CONTROL_REQUIRE_PROXY_SECRET (allowed: "true"/"1" or "false"/"0")');
  }
  return parsed;
}

/**
 * Cloud lockdown. With CONTROL_REQUIRE_PROXY_SECRET on, every request that does
 * not carry the proxy secret is answered with a fixed 404 before routing, body
 * parsing or any database work, so only the web proxy can use the API. The
 * reply looks like an ordinary not-found and never names the secret (a
 * determined caller may still infer a gate from its fixed body). The single exception is GET
 * on the exact raw liveness URL: no prefix match, no trailing slash, no case
 * folding, no query string, no encoded or dot-segment forms (those are all
 * refused, since Express would otherwise route some of them to /health).
 * Returns undefined when the flag is off (compose and self-host default).
 */
export function createProxyGate(env: NodeJS.ProcessEnv):
  ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | undefined {
  if (!readRequireProxySecret(env)) return undefined;
  const secretMatches = createProxySecretCheck(env);
  if (secretMatches === undefined) {
    throw new Error('CONTROL_REQUIRE_PROXY_SECRET is on but CONTROL_PROXY_SECRET is not set');
  }
  return (req, res, next) => {
    if (secretMatches(req) || (req.method === LIVENESS_METHOD && req.url === LIVENESS_URL)) {
      next();
      return;
    }
    res.statusCode = 404;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(NOT_FOUND_BODY);
  };
}
