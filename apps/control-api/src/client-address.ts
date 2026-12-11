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

/** "1.2.3.4", "1.2.3.4:80", "2001:db8::1", "[2001:db8::1]" or "[2001:db8::1]:443" -> bare address, else undefined. */
function parseHop(raw: string): string | undefined {
  const hop = raw.trim();
  const bracketed = /^\[([^\]]+)\](?::[0-9]{1,5})?$/.exec(hop);
  const v4WithPort = /^([0-9.]+):[0-9]{1,5}$/.exec(hop);
  const candidate = normalize(bracketed?.[1] ?? v4WithPort?.[1] ?? hop);
  return ipFamily(candidate) === undefined ? undefined : candidate;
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
 * Trust is decided in one place (`peerIsTrusted`) so another vouching mechanism
 * (for example a shared-secret header from a cloud front end) can be added
 * there without touching the walk.
 */
export function createClientAddress(env: NodeJS.ProcessEnv): (req: IncomingMessage) => string {
  const trusted = parseTrustedProxies(env.CONTROL_TRUSTED_PROXIES);
  const peerIsTrusted = (peer: string): boolean => isTrusted(trusted, peer);
  return (req) => {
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
