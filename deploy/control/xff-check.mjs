#!/usr/bin/env node
// Go-live gate for CONTROL_EDGE=render: proves that a client cannot choose its
// own rate-limit address by forging X-Forwarded-For or True-Client-IP (the web
// trusts True-Client-IP only when CF-Connecting-IP agrees; Render's Cloudflare
// edge overwrites both, and refuses a forged CF-Connecting-IP with 403, so the
// check never forges that one).
//
//   node deploy/control/xff-check.mjs https://<service>.onrender.com [staff|portal]
//
// For each sign-in (staff and portal by default) it makes 25 FAILED attempts,
// each with a different, non-existent .test email (so the per-account limit of
// 8 never trips) and a different forged X-Forwarded-For and True-Client-IP.
// The per-address limit is 24 per 10 minutes, so:
//   - safe:         attempt 25 (or earlier) returns the app's own limiter 429
//                   (Content-Type text/plain, body exactly "Too many attempts"): every attempt landed in
//                   the same address bucket, whatever the forged header said.
//   - spoofable:    all 25 return 401: each forged hop got its own bucket.
//   - inconclusive: anything else (404 gate, any 3xx (redirects are not followed), 403 origin, 5xx, network error,
//                   or a 429 from something other than the app limiter, such
//                   as the hosting edge: that says nothing about the app).
// Output is status codes and verdicts only: never emails or passwords.
// Running it locks the tester's own address out of sign-in for 10 minutes.
// Exit code: 0 all safe, 1 any spoofable, 2 otherwise.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ATTEMPTS = 25;
const PER_ADDRESS_LIMIT = 24;
const REQUEST_TIMEOUT_MS = 30_000;
const PATHS = {
  staff: '/api/control/v1/staff/session/challenge',
  portal: '/api/control/v1/portal/session',
};
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const EXIT = { safe: 0, spoofable: 1, inconclusive: 2 };
const MAX_BODY_CHARS = 200;
/** The body control-api sends with its sign-in limiter 429 (apps/control-api/src/auth-limit.ts). */
export const LIMITER_MESSAGE = 'Too many attempts';

/** Exact https origin, or http on loopback (tests). Returns undefined when unsafe. */
export function parseBaseUrl(value) {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  const ok = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.includes(url.hostname));
  return ok && url.origin === value.replace(/\/$/, '') ? url.origin : undefined;
}

async function attempt(baseUrl, kind, index, runId, fetchImpl) {
  const body = JSON.stringify({
    email: `xff-${runId}-${index}@nventra-xff-check.test`,
    password: randomBytes(18).toString('hex'),
  });
  try {
    const res = await fetchImpl(baseUrl + PATHS[kind], {
      method: 'POST',
      headers: {
        'content-type': 'application/json', origin: baseUrl,
        'x-forwarded-for': `198.51.100.${index}`, 'true-client-ip': `203.0.113.${index}`,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    const isText = (res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/plain');
    return { status: res.status, fromLimiter: res.status === 429 && isText && text.slice(0, MAX_BODY_CHARS).trim() === LIMITER_MESSAGE };
  } catch {
    return { status: 0, fromLimiter: false };
  }
}

/**
 * @param {{ baseUrl: string, kind: 'staff' | 'portal', log: (line: string) => void, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ verdict: 'safe' | 'spoofable' | 'inconclusive', statuses: number[] }>}
 */
export async function checkXff({ baseUrl, kind, log, fetchImpl = fetch }) {
  const runId = randomBytes(4).toString('hex');
  const statuses = [];
  for (let index = 1; index <= ATTEMPTS; index += 1) {
    const { status, fromLimiter } = await attempt(baseUrl, kind, index, runId, fetchImpl);
    statuses.push(status);
    log(`${kind} attempt ${index}: ${String(status).padStart(3, '0')}`);
    if (status === 429 && !fromLimiter) {
      log(`${kind} verdict: inconclusive (429 without the app limiter message (text/plain, exact body); it came from something else, such as the hosting edge)`);
      return { verdict: 'inconclusive', statuses };
    }
    if (status === 429) {
      log(`${kind} verdict: safe (429 at attempt ${index}; the address limit is ${PER_ADDRESS_LIMIT})`);
      return { verdict: 'safe', statuses };
    }
    if (status !== 401) {
      log(`${kind} verdict: inconclusive (unexpected status; expected 401 or 429)`);
      return { verdict: 'inconclusive', statuses };
    }
  }
  log(`${kind} verdict: spoofable (no 429 after ${ATTEMPTS} attempts with forged X-Forwarded-For and True-Client-IP)`);
  return { verdict: 'spoofable', statuses };
}

/** Runs the check for each kind and returns the process exit code. */
export async function runChecks({ baseUrl, kinds, log, fetchImpl = fetch }) {
  const verdicts = [];
  for (const kind of kinds) verdicts.push((await checkXff({ baseUrl, kind, log, fetchImpl })).verdict);
  if (verdicts.includes('spoofable')) return EXIT.spoofable;
  return verdicts.every((v) => v === 'safe') ? EXIT.safe : EXIT.inconclusive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rawBase, rawKind] = process.argv.slice(2);
  const baseUrl = parseBaseUrl(rawBase);
  const kinds = rawKind === undefined ? ['staff', 'portal'] : [rawKind];
  if (!baseUrl || !kinds.every((k) => k in PATHS)) {
    process.stderr.write('usage: xff-check.mjs <base URL: exact https origin> [staff|portal]\n');
    process.exit(EXIT.inconclusive);
  }
  const log = (line) => process.stdout.write(line + '\n');
  process.exit(await runChecks({ baseUrl, kinds, log }));
}
