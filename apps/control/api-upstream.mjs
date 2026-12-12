import { isIP } from 'node:net';

// Plain http only to loopback or to the compose service name `control-api`
// (a private, unpublished compose network). Anything else must be https.
const PLAIN_HTTP_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'control-api'];
const INVALID = 'Invalid Control API origin';

/**
 * Resolve where /api/control/v1 is proxied to.
 *
 * CONTROL_API_UPSTREAM is the cloud setting (the API's public HTTPS origin,
 * e.g. https://nventra-control-api.onrender.com). CONTROL_API_ORIGIN is the
 * older name used by the compose stack (http://control-api:4002).
 * Both follow one rule: an exact origin (no path, query, credentials or
 * trailing slash), https anywhere, http only to loopback or control-api. Anything else
 * throws, so a misconfigured build fails instead of proxying in the clear.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string | undefined} the validated origin, or undefined for "no proxy"
 */
export function resolveApiUpstream(env) {
  const candidates = [env.CONTROL_API_UPSTREAM, env.CONTROL_API_ORIGIN].filter((value) => value);
  if (candidates.length === 0) return undefined;
  if (candidates.length === 2 && candidates[0] !== candidates[1]) {
    throw new Error('Set only one of CONTROL_API_UPSTREAM and CONTROL_API_ORIGIN');
  }
  const [value] = candidates;
  if (!URL.canParse(value)) throw new Error(INVALID);
  const url = new URL(value);
  const secure = url.protocol === 'https:';
  const plainHttpOk = url.protocol === 'http:' && PLAIN_HTTP_HOSTS.includes(url.hostname);
  if (url.origin !== value || !(secure || plainHttpOk)) throw new Error(INVALID);
  return value;
}

/** Next.js rewrites that forward the Control API prefix to the upstream. */
export function apiRewrites(upstream) {
  return upstream ? [{ source: '/api/control/v1/:path*', destination: upstream + '/api/control/v1/:path*' }] : [];
}

export const PROXY_SECRET_HEADER = 'x-control-proxy-secret';
export const PROXY_CLIENT_HEADER = 'x-control-client-ip';
const MIN_PROXY_SECRET_LENGTH = 32;

/**
 * Which platform edge sits in front of the web, from CONTROL_EDGE. It decides
 * only which request header carries the real client address (see
 * clientAddress). An edge is honoured only on its own platform, which sets a
 * marker the client cannot: `vercel` needs VERCEL (set by Vercel), `render`
 * needs RENDER=true (set by Render on every service). Anywhere else (a
 * self-hosted `next start`, where any client-written header is passed through),
 * and when unset or unknown, the web trusts no client-address header.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {'vercel' | 'render' | undefined}
 */
export function readEdge(env) {
  if (env.CONTROL_EDGE === 'vercel' && env.VERCEL) return 'vercel';
  if (env.CONTROL_EDGE === 'render' && env.RENDER === 'true') return 'render';
  return undefined;
}

/**
 * The secret the web proxy presents to the API, or undefined when unset.
 * Always sent when set: without an honoured edge the web simply forwards no
 * client address, so the secret never makes a client-chosen header trusted.
 * Throws if set but too weak. Errors never contain the value.
 */
export function readProxySecret(env) {
  const secret = env.CONTROL_PROXY_SECRET;
  if (!secret) return undefined;
  if (secret.length < MIN_PROXY_SECRET_LENGTH || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new Error('Invalid CONTROL_PROXY_SECRET (use 32+ printable characters, e.g. openssl rand -hex 32)');
  }
  return secret;
}

const MAX_DECODE_PASSES = 3;

/**
 * False for a proxied path that could step outside its prefix once decoded:
 * a `.` or `..` segment, a backslash, or an encoded slash/backslash, checked
 * on the raw path and after each of up to three decoding passes (so `%2e%2e`
 * and `%252e%252e` are caught). Undecodable paths are refused too.
 *
 * @param {string} pathname
 */
export function isSafeProxyPath(pathname) {
  let current = pathname;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    if (current.includes('\\') || /%2f|%5c/i.test(current)) return false;
    if (current.split('/').some((segment) => segment === '.' || segment === '..')) return false;
    let decoded;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (decoded === current) return true;
    current = decoded;
  }
  return false;
}

/** One bare IPv4 or IPv6 address (trimmed, lower-cased), else undefined. */
function bareAddress(value) {
  const address = value?.trim().toLowerCase();
  return address && isIP(address) !== 0 ? address : undefined;
}

/**
 * Render: the address Render's Cloudflare edge vouches for, or undefined.
 * Measured on a live Render service (runbook, "Client address and the proxy
 * secret"): Cloudflare OVERWRITES true-client-ip and cf-connecting-ip with
 * the connecting address and refuses a request carrying a forged
 * cf-connecting-ip (403), while x-forwarded-for keeps everything the client
 * wrote and then appends "<client>, <Cloudflare edge>, <Render balancer>", so
 * no position in it is safe (the right-most hop is one of Render's internal
 * balancers). Both edge headers must hold the same single bare IP; anything
 * else (absent, repeated, malformed, disagreeing) forwards no address, and the
 * API falls back to its socket peer, one fixed bucket.
 *
 * @param {Headers} incoming
 */
function renderClientAddress(incoming) {
  const trueClient = bareAddress(incoming.get('true-client-ip'));
  return trueClient !== undefined && trueClient === bareAddress(incoming.get('cf-connecting-ip')) ? trueClient : undefined;
}

/**
 * The client address the configured edge vouches for, or undefined.
 * - vercel: x-real-ip, else the first x-forwarded-for entry. Vercel overwrites
 *   both, so a client cannot choose them.
 * - render: true-client-ip when cf-connecting-ip agrees (renderClientAddress).
 *   x-forwarded-for and x-real-ip are never read.
 * - none: undefined.
 *
 * @param {'vercel' | 'render' | undefined} edge
 * @param {Headers} incoming
 */
function clientAddress(edge, incoming) {
  if (edge === 'vercel') {
    return incoming.get('x-real-ip')?.trim() || incoming.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
  }
  if (edge === 'render') return renderClientAddress(incoming);
  return undefined;
}

/** A copy of the request headers without any client-sent proxy secret or client address. */
export function stripProxyHeaders(incoming) {
  const headers = new Headers(incoming);
  headers.delete(PROXY_SECRET_HEADER);
  headers.delete(PROXY_CLIENT_HEADER);
  return headers;
}

/**
 * Request headers for the upstream call. Always drops any client-supplied
 * proxy-secret and client-address headers (so they cannot be forged or
 * replayed), sets the client address to the single value the edge vouches
 * for (see clientAddress), and adds the shared secret when configured. Every
 * value is SET, never appended. The API trusts x-control-client-ip only next
 * to the right secret.
 *
 * @param {Headers} incoming
 * @param {string | undefined} secret
 * @param {'vercel' | 'render' | undefined} edge
 * @returns {Headers}
 */
export function buildUpstreamHeaders(incoming, secret, edge) {
  const headers = stripProxyHeaders(incoming);
  const client = clientAddress(edge, incoming);
  if (client) {
    headers.set(PROXY_CLIENT_HEADER, client);
    headers.set('x-forwarded-for', client);
    headers.set('x-real-ip', client);
  }
  if (secret) headers.set(PROXY_SECRET_HEADER, secret);
  return headers;
}

export const RENDER_FALLBACK_WARNING_INTERVAL_MS = 10 * 60 * 1000;
const RENDER_FALLBACK_WARNING = 'CONTROL_EDGE=render: a request arrived without an agreeing True-Client-IP and '
  + 'CF-Connecting-IP, so it used the shared rate-limit bucket (fail closed). If this repeats, re-run '
  + 'deploy/control/xff-check.mjs: the edge may have changed. Header values are not logged.';

/**
 * A warner for the Render fallback: when the render edge vouched for no client
 * (see renderClientAddress), the request shares one rate-limit bucket. Logs a
 * fixed message (never a header value) at most once per interval.
 *
 * @param {(line: string) => void} warn
 * @param {() => number} [now]
 * @returns {(edge: 'vercel' | 'render' | undefined, upstreamHeaders: Headers) => boolean} true when it warned
 */
export function createRenderFallbackWarner(warn, now = Date.now) {
  let lastWarnedAt;
  return (edge, upstreamHeaders) => {
    if (edge !== 'render' || upstreamHeaders.has(PROXY_CLIENT_HEADER)) return false;
    const at = now();
    if (lastWarnedAt !== undefined && at - lastWarnedAt < RENDER_FALLBACK_WARNING_INTERVAL_MS) return false;
    lastWarnedAt = at;
    warn(RENDER_FALLBACK_WARNING);
    return true;
  };
}

/**
 * The upstream URL for a proxied request: the upstream origin with the
 * request's raw path and query set on it (never resolved as a relative URL, so
 * a `//host` path cannot change the origin). GET /api/control/v1/health
 * arrives at the API as exactly that raw URL.
 *
 * @param {{ pathname: string, search: string }} requestUrl
 * @param {string} upstream validated origin from resolveApiUpstream
 */
export function upstreamTarget(requestUrl, upstream) {
  const target = new URL(upstream);
  target.pathname = requestUrl.pathname;
  target.search = requestUrl.search;
  return target;
}
