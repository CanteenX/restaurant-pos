#!/usr/bin/env node
// Go-live gate for CONTROL_EDGE=render: proves that a client cannot choose its
// own rate-limit address by forging X-Forwarded-For or True-Client-IP (the web
// trusts True-Client-IP only when CF-Connecting-IP agrees; Render's Cloudflare
// edge overwrites both, and refuses a forged CF-Connecting-IP with 403, so the
// staff and portal passes never forge that one; the cf-pair pass does).
//
//   node deploy/control/xff-check.mjs https://<service>.onrender.com [staff|portal|cf-pair]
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
// A third pass, cf-pair (staff sign-in), forges True-Client-IP and
// CF-Connecting-IP with the same value, the pair the web trusts: safe only on
// Cloudflare's 403 refusal (body "error code: 1000") or the app limiter's 429;
// all 401 is spoofable, anything else inconclusive.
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
const EDGE_PAIR = 'cf-pair';
const KINDS = ['staff', 'portal', EDGE_PAIR];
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

/** Forged headers per attempt: X-Forwarded-For and True-Client-IP, never CF-Connecting-IP (Cloudflare refuses it). */
const forgeHops = (index) => ({ 'x-forwarded-for': `198.51.100.${index}`, 'true-client-ip': `203.0.113.${index}` });
/** The cf-pair pass: the web's trusted pair, forged identically, as if the edge passed it through. */
const forgePair = (index) => ({
  'x-forwarded-for': `198.51.100.${index}`, 'true-client-ip': `192.0.2.${index}`, 'cf-connecting-ip': `192.0.2.${index}`,
});
/** Cloudflare's refusal of a forged CF-Connecting-IP: 403 with body "error code: 1000". */
const CLOUDFLARE_REFUSAL = /^error code: 1000$/;

async function attempt({ baseUrl, path, forged, index, runId, fetchImpl }) {
  const body = JSON.stringify({
    email: `xff-${runId}-${index}@nventra-xff-check.test`,
    password: randomBytes(18).toString('hex'),
  });
  try {
    const res = await fetchImpl(baseUrl + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, ...forged },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = (await res.text().catch(() => '')).slice(0, MAX_BODY_CHARS).trim();
    const isText = (res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/plain');
    return {
      status: res.status,
      fromLimiter: res.status === 429 && isText && text === LIMITER_MESSAGE,
      fromCloudflare: res.status === 403 && CLOUDFLARE_REFUSAL.test(text),
    };
  } catch {
    return { status: 0, fromLimiter: false, fromCloudflare: false };
  }
}

/**
 * Up to 25 failed sign-ins, each with a new email and new forged headers.
 * `acceptCloudflare` makes Cloudflare's 403 refusal a safe answer (cf-pair).
 */
async function runAttempts({ baseUrl, label, path, forge, acceptCloudflare, log, fetchImpl }) {
  const runId = randomBytes(4).toString('hex');
  const statuses = [];
  for (let index = 1; index <= ATTEMPTS; index += 1) {
    const result = await attempt({ baseUrl, path, forged: forge(index), index, runId, fetchImpl });
    const { status } = result;
    statuses.push(status);
    log(`${label} attempt ${index}: ${String(status).padStart(3, '0')}`);
    if (acceptCloudflare && result.fromCloudflare) {
      log(`${label} verdict: safe (the edge refused a forged CF-Connecting-IP with its own 403)`);
      return { verdict: 'safe', statuses };
    }
    if (status === 429 && !result.fromLimiter) {
      log(`${label} verdict: inconclusive (429 without the app limiter message (text/plain, exact body); it came from something else, such as the hosting edge)`);
      return { verdict: 'inconclusive', statuses };
    }
    if (status === 429) {
      log(`${label} verdict: safe (429 at attempt ${index}; the address limit is ${PER_ADDRESS_LIMIT})`);
      return { verdict: 'safe', statuses };
    }
    if (status !== 401) {
      log(`${label} verdict: inconclusive (unexpected status; expected 401 or 429${acceptCloudflare ? ' or the edge 403' : ''})`);
      return { verdict: 'inconclusive', statuses };
    }
  }
  log(`${label} verdict: spoofable (no 429 after ${ATTEMPTS} attempts with forged ${acceptCloudflare ? 'True-Client-IP and CF-Connecting-IP' : 'X-Forwarded-For and True-Client-IP'})`);
  return { verdict: 'spoofable', statuses };
}

/**
 * @param {{ baseUrl: string, kind: 'staff' | 'portal', log: (line: string) => void, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ verdict: 'safe' | 'spoofable' | 'inconclusive', statuses: number[] }>}
 */
export function checkXff({ baseUrl, kind, log, fetchImpl = fetch }) {
  return runAttempts({ baseUrl, label: kind, path: PATHS[kind], forge: forgeHops, acceptCloudflare: false, log, fetchImpl });
}

/**
 * The cf-pair pass (staff sign-in): forges True-Client-IP and CF-Connecting-IP
 * with the same value, the pair the web trusts. Safe only if the edge refuses
 * it with Cloudflare's 403 or the app limiter answers 429; all 401 means the
 * forged pair got through and chose the bucket (spoofable).
 *
 * @param {{ baseUrl: string, log: (line: string) => void, fetchImpl?: typeof fetch }} options
 */
export function checkEdgePair({ baseUrl, log, fetchImpl = fetch }) {
  return runAttempts({ baseUrl, label: 'cf-pair', path: PATHS.staff, forge: forgePair, acceptCloudflare: true, log, fetchImpl });
}

/** Runs the check for each kind and returns the process exit code. */
export async function runChecks({ baseUrl, kinds, log, fetchImpl = fetch }) {
  const verdicts = [];
  for (const kind of kinds) {
    const check = kind === EDGE_PAIR ? checkEdgePair({ baseUrl, log, fetchImpl }) : checkXff({ baseUrl, kind, log, fetchImpl });
    verdicts.push((await check).verdict);
  }
  if (verdicts.includes('spoofable')) return EXIT.spoofable;
  return verdicts.every((v) => v === 'safe') ? EXIT.safe : EXIT.inconclusive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rawBase, rawKind] = process.argv.slice(2);
  const baseUrl = parseBaseUrl(rawBase);
  const kinds = rawKind === undefined ? KINDS : [rawKind];
  if (!baseUrl || !kinds.every((k) => KINDS.includes(k))) {
    process.stderr.write('usage: xff-check.mjs <base URL: exact https origin> [staff|portal|cf-pair]\n');
    process.exit(EXIT.inconclusive);
  }
  const log = (line) => process.stdout.write(line + '\n');
  process.exit(await runChecks({ baseUrl, kinds, log }));
}
