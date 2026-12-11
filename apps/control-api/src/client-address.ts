import type { IncomingMessage } from 'node:http';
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

/**
 * The address rate limits and audit key on. X-Forwarded-For is honoured only
 * when the socket peer is a configured trusted proxy, and then the right-most
 * entry that is not itself a trusted proxy wins (entries to its left are
 * client-controlled). Any other peer is used as-is, so a direct caller cannot
 * pick its own identity.
 */
export function createClientAddress(env: NodeJS.ProcessEnv): (req: IncomingMessage) => string {
  const trusted = parseTrustedProxies(env.CONTROL_TRUSTED_PROXIES);
  return (req) => {
    const peer = normalize(req.socket.remoteAddress ?? 'unknown');
    const header = req.headers['x-forwarded-for'];
    if (!isTrusted(trusted, peer) || typeof header !== 'string') return peer;
    const hops = header.split(',').map(normalize).filter((hop) => ipFamily(hop) !== undefined);
    const client = [...hops].reverse().find((hop) => !isTrusted(trusted, hop));
    return client ?? hops[0] ?? peer;
  };
}

export const clientAddress = createClientAddress(process.env);
