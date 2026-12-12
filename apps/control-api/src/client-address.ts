import type { IncomingMessage } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

const MAPPED_PREFIX = '::ffff:';

function normalize(address: string): string {
  const lower = address.trim().toLowerCase();
  return lower.startsWith(MAPPED_PREFIX) && isIP(lower.slice(MAPPED_PREFIX.length)) === 4
    ? lower.slice(MAPPED_PREFIX.length)
    : lower;
}

function ipFamily(address: string): 'ipv4' | 'ipv6' | undefined {
  const kind = isIP(address);
  return kind === 4 ? 'ipv4' : kind === 6 ? 'ipv6' : undefined;
}

/** Parses "10.0.0.0/8,127.0.0.1" style lists. Throws on any malformed entry. */
export function parseTrustedProxies(value: string | undefined): BlockList {
  const list = new BlockList();
  for (const raw of (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [address, prefix, extra] = raw.split('/');
    const family = address === undefined ? undefined : ipFamily(address);
    const max = family === 'ipv4' ? 32 : 128;
    const bits = prefix === undefined ? max : Number(prefix);
    if (!family || extra !== undefined || !Number.isInteger(bits) || bits < 0 || bits > max ||
      (prefix !== undefined && !/^[0-9]{1,3}$/.test(prefix))) {
      throw new Error('Invalid CONTROL_TRUSTED_PROXIES entry');
    }
    if (prefix === undefined) list.addAddress(address, family);
    else list.addSubnet(address, bits, family);
  }
  return list;
}

function isTrusted(list: BlockList, address: string): boolean {
  const family = ipFamily(address);
  return family !== undefined && list.check(address, family);
}

/** "1.2.3.4", "1.2.3.4:80", "2001:db8::1", "[2001:db8::1]" or "[2001:db8::1]:443" -> bare address, else undefined. */
function parseHop(raw: string): string | undefined {
  const hop = raw.trim();
  const bracketed = /^\[([^\]]+)\](?::[0-9]{1,5})?$/.exec(hop);
  const v4WithPort = /^([0-9.]+):[0-9]{1,5}$/.exec(hop);
  const candidate = normalize(bracketed?.[1] ?? v4WithPort?.[1] ?? hop);
  return ipFamily(candidate) === undefined ? undefined : candidate;
}

export const PROXY_SECRET_HEADER = 'x-control-proxy-secret';
export const PROXY_CLIENT_HEADER = 'x-control-client-ip';
const MIN_PROXY_SECRET_LENGTH = 32;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

function validSecret(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  if (value.length < MIN_PROXY_SECRET_LENGTH || !PRINTABLE_ASCII.test(value)) {
    throw new Error(`Invalid ${name} (use 32+ printable characters, e.g. openssl rand -hex 32)`);
  }
  return value;
}

/**
 * CONTROL_PROXY_SECRET, shared with the cloud web proxy (apps/control/proxy.ts),
 * or undefined when unset. Also validates the optional rotation-window value
 * CONTROL_PROXY_SECRET_PREVIOUS, which needs a current secret. Throws at
 * startup when either is set but too weak. Errors never contain a value.
 */
export function readProxySecret(env: NodeJS.ProcessEnv): string | undefined {
  const current = validSecret(env.CONTROL_PROXY_SECRET, 'CONTROL_PROXY_SECRET');
  const previous = validSecret(env.CONTROL_PROXY_SECRET_PREVIOUS, 'CONTROL_PROXY_SECRET_PREVIOUS');
  if (previous !== undefined && current === undefined) {
    throw new Error('Invalid CONTROL_PROXY_SECRET_PREVIOUS (needs CONTROL_PROXY_SECRET)');
  }
  return current;
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/**
 * The one secret comparison, shared by the client-address vouch and the
 * lockdown gate (proxy-gate.ts). True when x-control-proxy-secret equals the
 * current or, during a rotation window, the previous secret. Constant time:
 * SHA-256 digests are compared with timingSafeEqual against every accepted
 * secret (no short-circuit), so neither content nor length leaks. Undefined
 * when no secret is configured.
 */
export function createProxySecretCheck(env: NodeJS.ProcessEnv): ((req: IncomingMessage) => boolean) | undefined {
  const current = readProxySecret(env);
  if (current === undefined) return undefined;
  const previous = env.CONTROL_PROXY_SECRET_PREVIOUS;
  const accepted = [current, ...(previous ? [previous] : [])].map(digest);
  return (req) => {
    const presented = req.headers[PROXY_SECRET_HEADER];
    if (typeof presented !== 'string') return false;
    const given = digest(presented);
    return accepted.reduce((match, expected) => timingSafeEqual(given, expected) || match, false);
  };
}

/**
 * The client address the web proxy vouches for, or undefined: only with a
 * matching secret and when x-control-client-ip is one bare IP.
 */
function createProxyVouch(env: NodeJS.ProcessEnv): (req: IncomingMessage) => string | undefined {
  const secretMatches = createProxySecretCheck(env);
  if (secretMatches === undefined) return () => undefined;
  return (req) => {
    if (!secretMatches(req)) return undefined;
    const client = req.headers[PROXY_CLIENT_HEADER];
    if (typeof client !== 'string') return undefined;
    const address = normalize(client);
    return ipFamily(address) === undefined ? undefined : address;
  };
}

/**
 * The address rate limits key on. By default (no CONTROL_TRUSTED_PROXIES) it is
 * the socket peer, full stop. X-Forwarded-For is honoured only when the peer is
 * a configured trusted proxy that is known to overwrite the header (the bundled
 * Caddy at its pinned address). Then the right-most hop that is not itself a
 * trusted proxy wins. It fails closed to the peer address, never to a
 * client-chosen entry: a malformed hop, an empty header or all hops trusted all
 * return the peer. Entries left of the first untrusted hop are never read.
 *
 * Peer trust is decided in one place (`peerIsTrusted`). Next to it, the cloud
 * path (Vercel web -> Render API, where the peer is Render's edge and cannot
 * be trusted by address) uses `vouchedClient`: with CONTROL_PROXY_SECRET set,
 * a request carrying that secret in x-control-proxy-secret may name the client
 * in x-control-client-ip, which the proxy overwrites. Wrong or missing secret,
 * or a malformed address, falls through to the peer rules unchanged.
 */
export function createClientAddress(env: NodeJS.ProcessEnv): (req: IncomingMessage) => string {
  const trusted = parseTrustedProxies(env.CONTROL_TRUSTED_PROXIES);
  const peerIsTrusted = (peer: string): boolean => isTrusted(trusted, peer);
  const vouchedClient = createProxyVouch(env);
  return (req) => {
    const vouched = vouchedClient(req);
    if (vouched !== undefined) return vouched;
    const peer = normalize(req.socket.remoteAddress ?? 'unknown');
    const header = req.headers['x-forwarded-for'];
    if (!peerIsTrusted(peer) || typeof header !== 'string') return peer;
    const hops = header.split(',').map(parseHop);
    if (hops.some((hop) => hop === undefined)) return peer;
    const client = [...(hops as string[])].reverse().find((hop) => !isTrusted(trusted, hop));
    return client ?? peer;
  };
}

export const clientAddress = createClientAddress(process.env);
