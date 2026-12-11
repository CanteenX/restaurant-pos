import assert from 'node:assert/strict';
import test from 'node:test';
import {
  apiRewrites, buildUpstreamHeaders, PROXY_CLIENT_HEADER, PROXY_SECRET_HEADER, readProxySecret, resolveApiUpstream,
  isSafeProxyPath, readEdge, stripProxyHeaders, upstreamTarget, createRenderFallbackWarner, RENDER_FALLBACK_WARNING_INTERVAL_MS,
} from './api-upstream.mjs';

const REJECTED = 'Invalid Control API origin';

test('returns undefined when no upstream is configured', () => {
  assert.equal(resolveApiUpstream({}), undefined);
  assert.equal(resolveApiUpstream({ CONTROL_API_UPSTREAM: '' }), undefined);
});

test('accepts an https upstream on a public host', () => {
  const origin = 'https://nventra-control-api.onrender.com';
  assert.equal(resolveApiUpstream({ CONTROL_API_UPSTREAM: origin }), origin);
});

test('accepts https with an explicit port', () => {
  assert.equal(resolveApiUpstream({ CONTROL_API_UPSTREAM: 'https://api.example.com:8443' }), 'https://api.example.com:8443');
});

test('accepts plain http only for loopback hosts', () => {
  for (const origin of ['http://127.0.0.1:4002', 'http://localhost:4002', 'http://[::1]:4002']) {
    assert.equal(resolveApiUpstream({ CONTROL_API_UPSTREAM: origin }), origin);
  }
});

test('refuses plain http to a non-loopback host', () => {
  for (const origin of ['http://api.example.com', 'http://10.0.0.5:4002', 'http://127.0.0.1.example.com']) {
    assert.throws(() => resolveApiUpstream({ CONTROL_API_UPSTREAM: origin }), { message: REJECTED });
  }
});

test('refuses non-http schemes and unparsable values', () => {
  for (const value of ['ftp://api.example.com', 'api.example.com', 'ws://localhost:4002', 'not a url']) {
    assert.throws(() => resolveApiUpstream({ CONTROL_API_UPSTREAM: value }), { message: REJECTED });
  }
});

test('refuses anything that is not an exact origin', () => {
  const inexact = ['https://api.example.com/', 'https://api.example.com/api', 'https://api.example.com?x=1',
    'https://user:pw@api.example.com', 'https://api.example.com#frag', 'HTTPS://API.example.com'];
  for (const value of inexact) {
    assert.throws(() => resolveApiUpstream({ CONTROL_API_UPSTREAM: value }), { message: REJECTED });
  }
});

test('keeps the compose-era CONTROL_API_ORIGIN working with the same rules', () => {
  assert.equal(resolveApiUpstream({ CONTROL_API_ORIGIN: 'http://127.0.0.1:4002' }), 'http://127.0.0.1:4002');
  assert.equal(resolveApiUpstream({ CONTROL_API_ORIGIN: 'http://control-api:4002' }), 'http://control-api:4002');
  assert.throws(() => resolveApiUpstream({ CONTROL_API_ORIGIN: 'http://control-api.example.com' }), { message: REJECTED });
  assert.throws(() => resolveApiUpstream({ CONTROL_API_ORIGIN: 'http://api.example.com' }), { message: REJECTED });
});

test('refuses two different upstream settings but tolerates identical ones', () => {
  assert.throws(() => resolveApiUpstream({
    CONTROL_API_UPSTREAM: 'https://a.example.com', CONTROL_API_ORIGIN: 'http://127.0.0.1:4002',
  }), /only one/);
  assert.equal(resolveApiUpstream({
    CONTROL_API_UPSTREAM: 'https://a.example.com', CONTROL_API_ORIGIN: 'https://a.example.com',
  }), 'https://a.example.com');
});

test('builds the rewrite only for the Control API prefix', () => {
  assert.deepEqual(apiRewrites('https://a.example.com'), [
    { source: '/api/control/v1/:path*', destination: 'https://a.example.com/api/control/v1/:path*' },
  ]);
  assert.deepEqual(apiRewrites(undefined), []);
});

test('proxy secret is optional but must be strong when set', () => {
  assert.equal(readProxySecret({}), undefined);
  assert.equal(readProxySecret({ CONTROL_EDGE: 'vercel', CONTROL_PROXY_SECRET: 'a'.repeat(64) }), 'a'.repeat(64));
  assert.equal(readProxySecret({ CONTROL_EDGE: 'render', CONTROL_PROXY_SECRET: 'a'.repeat(64) }), 'a'.repeat(64));
  assert.equal(readProxySecret({ CONTROL_PROXY_SECRET: 'a'.repeat(64) }), 'a'.repeat(64));
  for (const edge of ['vercel', 'render', undefined]) {
    assert.throws(() => readProxySecret({ CONTROL_EDGE: edge, CONTROL_PROXY_SECRET: 'short' }), /CONTROL_PROXY_SECRET/);
    assert.throws(() => readProxySecret({ CONTROL_EDGE: edge, CONTROL_PROXY_SECRET: 'a b'.repeat(20) }), /CONTROL_PROXY_SECRET/);
  }
});

test('CONTROL_EDGE is honoured only on its own platform; unset or unknown trusts none', () => {
  assert.equal(readEdge({}), undefined);
  assert.equal(readEdge({ CONTROL_EDGE: '' }), undefined);
  assert.equal(readEdge({ CONTROL_EDGE: 'vercel', VERCEL: '1' }), 'vercel');
  assert.equal(readEdge({ CONTROL_EDGE: 'render', RENDER: 'true' }), 'render');
  for (const unknown of ['Render', 'VERCEL', 'cloudflare', ' render', 'render ', 'constructor', '__proto__']) {
    assert.equal(readEdge({ CONTROL_EDGE: unknown, RENDER: 'true', VERCEL: '1' }), undefined);
  }
});

test('an edge is ignored off its platform, so a self-hosted web never trusts client-written headers', () => {
  for (const env of [{ CONTROL_EDGE: 'vercel' }, { CONTROL_EDGE: 'vercel', VERCEL: '' }, { CONTROL_EDGE: 'vercel', RENDER: 'true' },
    { CONTROL_EDGE: 'render' }, { CONTROL_EDGE: 'render', RENDER: '1' }, { CONTROL_EDGE: 'render', RENDER: 'TRUE' },
    { CONTROL_EDGE: 'render', VERCEL: '1' }]) {
    assert.equal(readEdge(env), undefined, JSON.stringify(env));
  }
});

test('the secret is sent whenever it is set; the edge only chooses where the client address comes from', () => {
  const secret = 'b'.repeat(64);
  for (const env of [{ CONTROL_PROXY_SECRET: secret }, { CONTROL_PROXY_SECRET: secret, CONTROL_EDGE: 'render' },
    { CONTROL_PROXY_SECRET: secret, CONTROL_EDGE: 'heroku' }]) {
    assert.equal(readProxySecret(env), secret);
  }
  const spoofy = new Headers({ 'x-real-ip': '192.0.2.9', 'x-forwarded-for': '192.0.2.9, 192.0.2.8', [PROXY_CLIENT_HEADER]: '192.0.2.9' });
  const out = buildUpstreamHeaders(spoofy, secret, readEdge({ CONTROL_EDGE: 'vercel' }));
  assert.equal(out.get(PROXY_SECRET_HEADER), secret);
  assert.equal(out.get(PROXY_CLIENT_HEADER), null, 'off-platform edge must not forward a client-chosen address');
});

test('vercel edge trusts x-real-ip, else the first x-forwarded-for entry (both overwritten by Vercel)', () => {
  const viaReal = buildUpstreamHeaders(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '192.0.2.1' }), 's', 'vercel');
  assert.equal(viaReal.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  const viaChain = buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7, 198.51.100.200' }), 's', 'vercel');
  assert.equal(viaChain.get(PROXY_CLIENT_HEADER), '198.51.100.7');
});

// Measured on a Render free web service in Singapore (11 Dec 2026, runbook
// "Client address and the proxy secret"): Render's Cloudflare edge OVERWRITES
// true-client-ip and cf-connecting-ip with the connecting address (a forged
// cf-connecting-ip is refused with 403), while x-forwarded-for keeps whatever
// the client sent and appends "<client>, <Cloudflare edge>, <Render balancer>".
const RENDER_CLIENT = '203.0.113.9';
const renderEdge = (extra = {}) => new Headers({
  'true-client-ip': RENDER_CLIENT, 'cf-connecting-ip': RENDER_CLIENT,
  'x-forwarded-for': `${RENDER_CLIENT}, 198.51.100.20, 192.0.2.10`, ...extra,
});
const renderClient = (headers) => buildUpstreamHeaders(headers, 's', 'render').get(PROXY_CLIENT_HEADER);

test('render edge trusts the Cloudflare-set true-client-ip when cf-connecting-ip agrees', () => {
  const out = buildUpstreamHeaders(renderEdge(), 's', 'render');
  assert.equal(out.get(PROXY_CLIENT_HEADER), RENDER_CLIENT);
  assert.equal(out.get('x-forwarded-for'), RENDER_CLIENT);
  assert.equal(out.get('x-real-ip'), RENDER_CLIENT);
  assert.equal(renderClient(renderEdge({ 'true-client-ip': ` ${RENDER_CLIENT} ` })), RENDER_CLIENT);
});

test('render edge ignores every forged x-forwarded-for chain, including its right-most hop', () => {
  for (const chain of ['192.0.2.9', '192.0.2.9, 192.0.2.8', `192.0.2.9,${RENDER_CLIENT}, 198.51.100.21, 192.0.2.11`, '192.0.2.9, 192.0.2.10']) {
    const headers = renderEdge({ 'x-forwarded-for': chain, 'x-real-ip': '192.0.2.9', [PROXY_CLIENT_HEADER]: '192.0.2.9' });
    const out = buildUpstreamHeaders(headers, 's', 'render');
    assert.equal(out.get(PROXY_CLIENT_HEADER), RENDER_CLIENT, chain);
    assert.equal(out.get('x-forwarded-for'), RENDER_CLIENT, chain);
  }
  assert.equal(renderClient(new Headers({ 'x-forwarded-for': '192.0.2.9, 203.0.113.9, 192.0.2.10' })), null);
});

test('render edge accepts IPv6 client addresses', () => {
  assert.equal(renderClient(renderEdge({ 'true-client-ip': '2001:db8::7', 'cf-connecting-ip': '2001:db8::7' })), '2001:db8::7');
  assert.equal(renderClient(renderEdge({ 'true-client-ip': '2001:DB8::7', 'cf-connecting-ip': '2001:db8::7' })), '2001:db8::7');
});

test('render edge forwards no address when the trusted pair is missing, malformed or disagrees (fail closed)', () => {
  const cases = [
    {}, { 'x-forwarded-for': RENDER_CLIENT }, { 'x-real-ip': RENDER_CLIENT },
    { 'true-client-ip': RENDER_CLIENT }, { 'cf-connecting-ip': RENDER_CLIENT },
    { 'true-client-ip': '', 'cf-connecting-ip': '' },
    { 'true-client-ip': '192.0.2.9', 'cf-connecting-ip': RENDER_CLIENT },
    { 'true-client-ip': `${RENDER_CLIENT}, 192.0.2.9`, 'cf-connecting-ip': `${RENDER_CLIENT}, 192.0.2.9` },
    { 'true-client-ip': 'unknown', 'cf-connecting-ip': 'unknown' },
    { 'true-client-ip': '203.0.113.9:443', 'cf-connecting-ip': '203.0.113.9:443' },
    { 'true-client-ip': '[2001:db8::7]', 'cf-connecting-ip': '[2001:db8::7]' },
    { 'true-client-ip': '203.0.113.256', 'cf-connecting-ip': '203.0.113.256' },
    { [PROXY_CLIENT_HEADER]: '192.0.2.9' },
  ];
  for (const headers of cases) {
    assert.equal(renderClient(new Headers(headers)), null, JSON.stringify(headers));
  }
});

test('render edge rejects repeated trusted headers, which arrive comma-joined', () => {
  const repeated = new Headers();
  repeated.append('true-client-ip', RENDER_CLIENT);
  repeated.append('true-client-ip', '192.0.2.9');
  repeated.append('cf-connecting-ip', RENDER_CLIENT);
  assert.equal(renderClient(repeated), null);
});

test('render fallback to the shared bucket warns at most once per interval, with no header values', () => {
  let clock = 1_000_000;
  const lines = [];
  const warnFallback = createRenderFallbackWarner((line) => lines.push(line), () => clock);
  const forged = new Headers({ 'true-client-ip': '192.0.2.77', 'cf-connecting-ip': '198.51.100.77', 'x-forwarded-for': '192.0.2.78' });
  const fallback = buildUpstreamHeaders(forged, 's', 'render');
  assert.equal(warnFallback('render', fallback), true);
  assert.equal(warnFallback('render', fallback), false, 'second fallback inside the interval is silent');
  clock += RENDER_FALLBACK_WARNING_INTERVAL_MS - 1;
  assert.equal(warnFallback('render', fallback), false);
  clock += 1;
  assert.equal(warnFallback('render', fallback), true, 'warns again once the interval has passed');
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /shared rate-limit bucket/);
    for (const value of ['192.0.2.77', '198.51.100.77', '192.0.2.78']) assert.ok(!line.includes(value), line);
  }
});

test('render fallback warner stays silent when the edge vouched for a client or the edge is not render', () => {
  const lines = [];
  const warnFallback = createRenderFallbackWarner((line) => lines.push(line), () => 0);
  assert.equal(warnFallback('render', buildUpstreamHeaders(renderEdge(), 's', 'render')), false);
  assert.equal(warnFallback('vercel', buildUpstreamHeaders(new Headers(), 's', 'vercel')), false);
  assert.equal(warnFallback(undefined, buildUpstreamHeaders(new Headers(), 's', undefined)), false);
  assert.equal(RENDER_FALLBACK_WARNING_INTERVAL_MS, 10 * 60 * 1000);
  assert.deepEqual(lines, []);
});

test('an unknown or unset edge never forwards a client address, but still sends the secret', () => {
  const headers = new Headers({ 'x-real-ip': '192.0.2.9', 'x-forwarded-for': '192.0.2.9', [PROXY_CLIENT_HEADER]: '192.0.2.9' });
  for (const edge of [undefined, 'heroku']) {
    const out = buildUpstreamHeaders(headers, 's'.repeat(44), edge);
    assert.equal(out.get(PROXY_CLIENT_HEADER), null);
    assert.equal(out.get(PROXY_SECRET_HEADER), 's'.repeat(44));
  }
});

test('no-secret branch still strips client-sent proxy headers and keeps the rest', () => {
  const incoming = new Headers({ [PROXY_SECRET_HEADER]: 'forged', [PROXY_CLIENT_HEADER]: '192.0.2.9', cookie: 'a=1' });
  const out = stripProxyHeaders(incoming);
  assert.equal(out.get(PROXY_SECRET_HEADER), null);
  assert.equal(out.get(PROXY_CLIENT_HEADER), null);
  assert.equal(out.get('cookie'), 'a=1');
  assert.equal(incoming.get(PROXY_SECRET_HEADER), 'forged');
});

test('upstream headers carry the secret and drop a forged one', () => {
  const incoming = new Headers({ [PROXY_SECRET_HEADER]: 'forged', cookie: '__Host-s=1', origin: 'https://c.vercel.app' });
  const out = buildUpstreamHeaders(incoming, 'good-secret', 'vercel');
  assert.equal(out.get(PROXY_SECRET_HEADER), 'good-secret');
  assert.equal(out.get('cookie'), '__Host-s=1');
  assert.equal(out.get('origin'), 'https://c.vercel.app');
  assert.equal(buildUpstreamHeaders(incoming, undefined, 'vercel').get(PROXY_SECRET_HEADER), null);
});

test('upstream headers pin the client address to one value', () => {
  const viaReal = buildUpstreamHeaders(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '192.0.2.1, 192.0.2.2' }), undefined, 'vercel');
  assert.equal(viaReal.get('x-forwarded-for'), '203.0.113.9');
  const viaChain = buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7, 198.51.100.200' }), undefined, 'vercel');
  assert.equal(viaChain.get('x-forwarded-for'), '198.51.100.7');
  assert.equal(viaChain.get('x-real-ip'), '198.51.100.7');
  assert.equal(buildUpstreamHeaders(new Headers(), undefined, 'vercel').get('x-forwarded-for'), null);
});

test('proxy overwrites, never appends to, the client address header the API trusts', () => {
  const forged = { [PROXY_CLIENT_HEADER]: '192.0.2.9', 'x-forwarded-for': '192.0.2.9, 192.0.2.8' };
  const out = buildUpstreamHeaders(new Headers({ ...forged, 'x-real-ip': '203.0.113.9' }), 'a'.repeat(64), 'vercel');
  assert.equal(out.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  assert.equal(out.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(out.get('x-real-ip'), '203.0.113.9');
});

test('proxy drops a forged client address header when the platform gave none', () => {
  const out = buildUpstreamHeaders(new Headers({ [PROXY_CLIENT_HEADER]: '192.0.2.9' }), 'a'.repeat(64), 'vercel');
  assert.equal(out.get(PROXY_CLIENT_HEADER), null);
});

test('the health check reaches the API with exactly the raw liveness URL the gate exempts', () => {
  const target = upstreamTarget({ pathname: '/api/control/v1/health', search: '' }, 'http://127.0.0.1:4002');
  assert.equal(target.href, 'http://127.0.0.1:4002/api/control/v1/health');
  assert.equal(target.pathname + target.search, '/api/control/v1/health');
});

test('the rewrite target keeps path and query as sent and never leaves the upstream origin', () => {
  const upstream = 'http://127.0.0.1:4002';
  assert.equal(upstreamTarget({ pathname: '/api/control/v1/health', search: '?x=1' }, upstream).href,
    'http://127.0.0.1:4002/api/control/v1/health?x=1');
  assert.equal(upstreamTarget({ pathname: '/api/control/v1%2Fhealth', search: '' }, upstream).pathname, '/api/control/v1%2Fhealth');
  for (const pathname of ['//evil.example/api/control/v1/x', '/\\evil.example/api', '/api/control/v1/../../x']) {
    assert.equal(upstreamTarget({ pathname, search: '' }, upstream).origin, upstream);
  }
});

test('proxied paths with dot-segments, encoded dots or encoded slashes are refused', () => {
  assert.equal(isSafeProxyPath('/api/control/v1/health'), true);
  assert.equal(isSafeProxyPath('/api/control/v1/staff/session/challenge'), true);
  assert.equal(isSafeProxyPath('/api/control/v1/tickets/a.b/replies'), true);
  for (const path of ['/api/control/v1/../health', '/api/control/v1/./health', '/api/control/v1/..', '/api/control/v1/.',
    '/api/control/v1/%2e%2e/health', '/api/control/v1/%2E%2E/health', '/api/control/v1/.%2e/x', '/api/control/v1/%2e/x',
    '/api/control/v1%2fhealth', '/api/control/v1%2Fhealth', '/api/control/v1/a%5cb', '/api/control/v1/a\\b',
    '/api/control/v1/%252e%252e/x']) {
    assert.equal(isSafeProxyPath(path), false, path);
  }
});
