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
 * The secret the web proxy presents to the API, or undefined when unset.
 * Throws if too weak, or if set anywhere but Vercel: the proxy takes the client
 * address from x-real-ip / x-forwarded-for, which only Vercel overwrites. A
 * self-hosted `next start` passes a client's own x-real-ip through, so there a
 * secret would let any caller choose its rate-limit key. Refusing to start is
 * clearer than silently ignoring it. Errors never contain the value.
 */
export function readProxySecret(env) {
  const secret = env.CONTROL_PROXY_SECRET;
  if (!secret) return undefined;
  if (!env.VERCEL) {
    throw new Error('CONTROL_PROXY_SECRET is supported only on Vercel (VERCEL is not set); unset it for self-hosted web');
  }
  if (secret.length < MIN_PROXY_SECRET_LENGTH || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new Error('Invalid CONTROL_PROXY_SECRET (use 32+ printable characters, e.g. openssl rand -hex 32)');
  }
  return secret;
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
 * replayed), sets the client address to a single value taken from the platform
 * (x-real-ip, else the first x-forwarded-for entry; Vercel overwrites both),
 * and adds the shared secret when configured. Every value is SET, never
 * appended. The API trusts x-control-client-ip only next to the right secret;
 * Render's edge may append to x-forwarded-for, so the API does not read that.
 *
 * @param {Headers} incoming
 * @param {string | undefined} secret
 * @returns {Headers}
 */
export function buildUpstreamHeaders(incoming, secret) {
  const headers = stripProxyHeaders(incoming);
  const client = incoming.get('x-real-ip')?.trim() || incoming.get('x-forwarded-for')?.split(',')[0]?.trim();
  if (client) {
    headers.set(PROXY_CLIENT_HEADER, client);
    headers.set('x-forwarded-for', client);
    headers.set('x-real-ip', client);
  }
  if (secret) headers.set(PROXY_SECRET_HEADER, secret);
  return headers;
}
