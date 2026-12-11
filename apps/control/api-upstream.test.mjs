import assert from 'node:assert/strict';
import test from 'node:test';
import {
  apiRewrites, buildUpstreamHeaders, PROXY_CLIENT_HEADER, PROXY_SECRET_HEADER, readProxySecret, resolveApiUpstream,
  isSafeProxyPath, readEdge, stripProxyHeaders, upstreamTarget,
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
  const spoofy = new Headers({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '9.9.9.9, 8.8.8.8', [PROXY_CLIENT_HEADER]: '9.9.9.9' });
  const out = buildUpstreamHeaders(spoofy, secret, readEdge({ CONTROL_EDGE: 'vercel' }));
  assert.equal(out.get(PROXY_SECRET_HEADER), secret);
  assert.equal(out.get(PROXY_CLIENT_HEADER), null, 'off-platform edge must not forward a client-chosen address');
});

test('vercel edge trusts x-real-ip, else the first x-forwarded-for entry (both overwritten by Vercel)', () => {
  const viaReal = buildUpstreamHeaders(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1' }), 's', 'vercel');
  assert.equal(viaReal.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  const viaChain = buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }), 's', 'vercel');
  assert.equal(viaChain.get(PROXY_CLIENT_HEADER), '198.51.100.7');
});

test('render edge trusts only the right-most x-forwarded-for hop, so client-written entries lose', () => {
  const spoofed = new Headers({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8, 203.0.113.9', 'x-real-ip': '9.9.9.9',
    'true-client-ip': '9.9.9.9', 'cf-connecting-ip': '9.9.9.9', [PROXY_CLIENT_HEADER]: '9.9.9.9' });
  const out = buildUpstreamHeaders(spoofed, 's', 'render');
  assert.equal(out.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  assert.equal(out.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(out.get('x-real-ip'), '203.0.113.9');
  assert.equal(buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '203.0.113.9 ' }), 's', 'render').get(PROXY_CLIENT_HEADER), '203.0.113.9');
});

test('render edge ignores x-real-ip, true-client-ip and cf-connecting-ip, and sends no address without a hop', () => {
  for (const headers of [{ 'x-real-ip': '9.9.9.9' }, { 'true-client-ip': '9.9.9.9' }, { 'cf-connecting-ip': '9.9.9.9' },
    { 'x-forwarded-for': '' }, { 'x-forwarded-for': '9.9.9.9, ' }, { [PROXY_CLIENT_HEADER]: '9.9.9.9' }]) {
    assert.equal(buildUpstreamHeaders(new Headers(headers), 's', 'render').get(PROXY_CLIENT_HEADER), null, JSON.stringify(headers));
  }
});

test('an unknown or unset edge never forwards a client address, but still sends the secret', () => {
  const headers = new Headers({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '9.9.9.9', [PROXY_CLIENT_HEADER]: '9.9.9.9' });
  for (const edge of [undefined, 'heroku']) {
    const out = buildUpstreamHeaders(headers, 's'.repeat(44), edge);
    assert.equal(out.get(PROXY_CLIENT_HEADER), null);
    assert.equal(out.get(PROXY_SECRET_HEADER), 's'.repeat(44));
  }
});

test('no-secret branch still strips client-sent proxy headers and keeps the rest', () => {
  const incoming = new Headers({ [PROXY_SECRET_HEADER]: 'forged', [PROXY_CLIENT_HEADER]: '9.9.9.9', cookie: 'a=1' });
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
  const viaReal = buildUpstreamHeaders(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }), undefined, 'vercel');
  assert.equal(viaReal.get('x-forwarded-for'), '203.0.113.9');
  const viaChain = buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }), undefined, 'vercel');
  assert.equal(viaChain.get('x-forwarded-for'), '198.51.100.7');
  assert.equal(viaChain.get('x-real-ip'), '198.51.100.7');
  assert.equal(buildUpstreamHeaders(new Headers(), undefined, 'vercel').get('x-forwarded-for'), null);
});

test('proxy overwrites, never appends to, the client address header the API trusts', () => {
  const forged = { [PROXY_CLIENT_HEADER]: '9.9.9.9', 'x-forwarded-for': '9.9.9.9, 8.8.8.8' };
  const out = buildUpstreamHeaders(new Headers({ ...forged, 'x-real-ip': '203.0.113.9' }), 'a'.repeat(64), 'vercel');
  assert.equal(out.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  assert.equal(out.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(out.get('x-real-ip'), '203.0.113.9');
});

test('proxy drops a forged client address header when the platform gave none', () => {
  const out = buildUpstreamHeaders(new Headers({ [PROXY_CLIENT_HEADER]: '9.9.9.9' }), 'a'.repeat(64), 'vercel');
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
