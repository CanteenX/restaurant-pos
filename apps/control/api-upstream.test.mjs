import assert from 'node:assert/strict';
import test from 'node:test';
import {
  apiRewrites, buildUpstreamHeaders, PROXY_CLIENT_HEADER, PROXY_SECRET_HEADER, readProxySecret, resolveApiUpstream,
  stripProxyHeaders,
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
  assert.equal(readProxySecret({ VERCEL: '1', CONTROL_PROXY_SECRET: 'a'.repeat(64) }), 'a'.repeat(64));
  assert.throws(() => readProxySecret({ VERCEL: '1', CONTROL_PROXY_SECRET: 'short' }), /CONTROL_PROXY_SECRET/);
  assert.throws(() => readProxySecret({ VERCEL: '1', CONTROL_PROXY_SECRET: 'a b'.repeat(20) }), /CONTROL_PROXY_SECRET/);
});

test('proxy secret is refused off Vercel, where x-real-ip is client-controlled, without echoing it', () => {
  const secret = 'do-not-echo-'.repeat(4);
  for (const env of [{ CONTROL_PROXY_SECRET: secret }, { CONTROL_PROXY_SECRET: secret, VERCEL: '' }]) {
    assert.throws(() => readProxySecret(env), (error) => /only on Vercel/.test(error.message) && !error.message.includes(secret));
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
  const out = buildUpstreamHeaders(incoming, 'good-secret');
  assert.equal(out.get(PROXY_SECRET_HEADER), 'good-secret');
  assert.equal(out.get('cookie'), '__Host-s=1');
  assert.equal(out.get('origin'), 'https://c.vercel.app');
  assert.equal(buildUpstreamHeaders(incoming, undefined).get(PROXY_SECRET_HEADER), null);
});

test('upstream headers pin the client address to one value', () => {
  const viaReal = buildUpstreamHeaders(new Headers({ 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }), undefined);
  assert.equal(viaReal.get('x-forwarded-for'), '203.0.113.9');
  const viaChain = buildUpstreamHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }), undefined);
  assert.equal(viaChain.get('x-forwarded-for'), '198.51.100.7');
  assert.equal(viaChain.get('x-real-ip'), '198.51.100.7');
  assert.equal(buildUpstreamHeaders(new Headers(), undefined).get('x-forwarded-for'), null);
});

test('proxy overwrites, never appends to, the client address header the API trusts', () => {
  const forged = { [PROXY_CLIENT_HEADER]: '9.9.9.9', 'x-forwarded-for': '9.9.9.9, 8.8.8.8' };
  const out = buildUpstreamHeaders(new Headers({ ...forged, 'x-real-ip': '203.0.113.9' }), 'a'.repeat(64));
  assert.equal(out.get(PROXY_CLIENT_HEADER), '203.0.113.9');
  assert.equal(out.get('x-forwarded-for'), '203.0.113.9');
  assert.equal(out.get('x-real-ip'), '203.0.113.9');
});

test('proxy drops a forged client address header when the platform gave none', () => {
  const out = buildUpstreamHeaders(new Headers({ [PROXY_CLIENT_HEADER]: '9.9.9.9' }), 'a'.repeat(64));
  assert.equal(out.get(PROXY_CLIENT_HEADER), null);
});
