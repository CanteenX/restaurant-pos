import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';

import { createClientAddress, parseTrustedProxies, readProxySecret } from './client-address.js';

function request(peer: string | undefined, forwarded?: string): IncomingMessage {
  return { socket: { remoteAddress: peer }, headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } } as unknown as IncomingMessage;
}
const proxied = createClientAddress({ CONTROL_TRUSTED_PROXIES: '172.16.0.0/12,127.0.0.1' });

void test('ignores X-Forwarded-For when no proxy is configured', () => {
  const direct = createClientAddress({});
  assert.equal(direct(request('172.18.0.5', '203.0.113.9')), '172.18.0.5');
});

void test('ignores X-Forwarded-For from an untrusted peer', () => {
  assert.equal(proxied(request('198.51.100.7', '203.0.113.9')), '198.51.100.7');
});

void test('uses the forwarded client when the peer is a trusted proxy', () => {
  assert.equal(proxied(request('172.18.0.5', '203.0.113.9')), '203.0.113.9');
  assert.equal(proxied(request('::ffff:172.18.0.5', '203.0.113.9')), '203.0.113.9');
});

void test('takes the right-most untrusted hop so spoofed left entries lose', () => {
  assert.equal(proxied(request('172.18.0.5', '1.2.3.4, 203.0.113.9, 172.18.0.4')), '203.0.113.9');
});

void test('falls back to the peer when the header is absent or has no usable hop', () => {
  assert.equal(proxied(request('172.18.0.5')), '172.18.0.5');
  assert.equal(proxied(request('172.18.0.5', 'garbage, , ')), '172.18.0.5');
  assert.equal(proxied(request(undefined)), 'unknown');
});

const caddyOnly = createClientAddress({ CONTROL_TRUSTED_PROXIES: '172.29.77.2' });

void test('does not trust any peer by default, so a spoofed header never wins', () => {
  const byDefault = createClientAddress({});
  assert.equal(byDefault(request('172.20.0.4', '9.9.9.9')), '172.20.0.4');
  assert.equal(byDefault(request('::ffff:172.20.0.4', '9.9.9.9, 10.1.2.3')), '172.20.0.4');
});

void test('never falls back to the client-chosen left-most hop when every hop is trusted', () => {
  assert.equal(proxied(request('172.18.0.5', '172.18.0.9, 172.18.0.4')), '172.18.0.5');
  assert.equal(proxied(request('172.18.0.5', '9.9.9.9, 192.168.1.50')), '192.168.1.50');
  assert.equal(createClientAddress({ CONTROL_TRUSTED_PROXIES: '10.0.0.0/8,172.16.0.0/12' })(
    request('172.18.0.5', '10.1.2.3, 10.4.5.6')), '172.18.0.5');
});

void test('a private LAN client behind the trusted proxy is the key, not a forged entry', () => {
  assert.equal(caddyOnly(request('172.29.77.2', '9.9.9.9, 192.168.1.50')), '192.168.1.50');
});

void test('handles hops written with a port or in brackets', () => {
  assert.equal(caddyOnly(request('172.29.77.2', '9.9.9.9, 203.0.113.7:5555')), '203.0.113.7');
  assert.equal(caddyOnly(request('172.29.77.2', '[2001:db8::1]:443')), '2001:db8::1');
  assert.equal(caddyOnly(request('172.29.77.2', '[2001:db8::2]')), '2001:db8::2');
});

void test('fails closed to the peer when any hop is malformed', () => {
  assert.equal(caddyOnly(request('172.29.77.2', 'garbage, 203.0.113.7')), '172.29.77.2');
  assert.equal(caddyOnly(request('172.29.77.2', '203.0.113.7, not-an-ip')), '172.29.77.2');
  assert.equal(caddyOnly(request('172.29.77.2', '')), '172.29.77.2');
});

void test('rejects malformed trusted proxy entries', () => {
  for (const bad of ['nope', '10.0.0.0/33', '10.0.0.0/x', '10.0.0.0/8/8', '::1/129']) {
    assert.throws(() => parseTrustedProxies(bad), /CONTROL_TRUSTED_PROXIES/);
  }
});

// Cloud path (Vercel web -> Render API): the peer is Render's edge, so peer
// trust cannot work. The web proxy instead vouches for the client address with
// the shared CONTROL_PROXY_SECRET and puts it in x-control-client-ip.
const SECRET = 'a1'.repeat(32);
function cloudRequest(peer: string, headers: Record<string, string>): IncomingMessage {
  return { socket: { remoteAddress: peer }, headers } as unknown as IncomingMessage;
}
const cloud = createClientAddress({ CONTROL_PROXY_SECRET: SECRET });

void test('ignores a spoofed client header that carries no proxy secret', () => {
  assert.equal(cloud(cloudRequest('10.20.0.1', { 'x-control-client-ip': '9.9.9.9', 'x-forwarded-for': '9.9.9.9' })), '10.20.0.1');
});

void test('ignores the client header when the proxy secret is wrong', () => {
  const wrong = { 'x-control-proxy-secret': 'b2'.repeat(32), 'x-control-client-ip': '9.9.9.9' };
  assert.equal(cloud(cloudRequest('10.20.0.1', wrong)), '10.20.0.1');
  const prefix = { 'x-control-proxy-secret': SECRET.slice(0, 40), 'x-control-client-ip': '9.9.9.9' };
  assert.equal(cloud(cloudRequest('10.20.0.1', prefix)), '10.20.0.1');
  const empty = { 'x-control-proxy-secret': '', 'x-control-client-ip': '9.9.9.9' };
  assert.equal(cloud(cloudRequest('10.20.0.1', empty)), '10.20.0.1');
});

void test('uses the vouched client address when the proxy secret matches', () => {
  const vouched = { 'x-control-proxy-secret': SECRET, 'x-control-client-ip': '203.0.113.9', 'x-forwarded-for': '1.1.1.1, 10.20.0.9' };
  assert.equal(cloud(cloudRequest('10.20.0.1', vouched)), '203.0.113.9');
  const v6 = { 'x-control-proxy-secret': SECRET, 'x-control-client-ip': '2001:DB8::7' };
  assert.equal(cloud(cloudRequest('10.20.0.1', v6)), '2001:db8::7');
});

void test('fails closed to the peer when the vouched address is missing or malformed', () => {
  for (const value of [undefined, '', 'not-an-ip', '1.2.3.4, 5.6.7.8']) {
    const headers: Record<string, string> = { 'x-control-proxy-secret': SECRET };
    if (value !== undefined) headers['x-control-client-ip'] = value;
    assert.equal(cloud(cloudRequest('10.20.0.1', headers)), '10.20.0.1');
  }
});

void test('ignores the proxy secret header entirely when CONTROL_PROXY_SECRET is unset', () => {
  const unset = createClientAddress({});
  for (const secret of [SECRET, '', 'undefined']) {
    assert.equal(unset(cloudRequest('10.20.0.1', { 'x-control-proxy-secret': secret, 'x-control-client-ip': '9.9.9.9' })), '10.20.0.1');
  }
});

void test('peer trust still works alongside the proxy secret', () => {
  const both = createClientAddress({ CONTROL_PROXY_SECRET: SECRET, CONTROL_TRUSTED_PROXIES: '172.29.77.2' });
  assert.equal(both(request('172.29.77.2', '9.9.9.9, 192.168.1.50')), '192.168.1.50');
  assert.equal(both(request('198.51.100.7', '203.0.113.9')), '198.51.100.7');
});

void test('proxy secret must be 32+ printable characters when set, and errors never echo it', () => {
  assert.equal(readProxySecret({}), undefined);
  assert.equal(readProxySecret({ CONTROL_PROXY_SECRET: '' }), undefined);
  assert.equal(readProxySecret({ CONTROL_PROXY_SECRET: SECRET }), SECRET);
  for (const bad of ['short-secret-value', 'x'.repeat(31), 'with space '.repeat(4), 'tab\t'.repeat(10)]) {
    assert.throws(() => readProxySecret({ CONTROL_PROXY_SECRET: bad }), (error: Error) =>
      /CONTROL_PROXY_SECRET/.test(error.message) && !error.message.includes(bad));
    assert.throws(() => createClientAddress({ CONTROL_PROXY_SECRET: bad }), /CONTROL_PROXY_SECRET/);
  }
});

// Rotation window: CONTROL_PROXY_SECRET_PREVIOUS is accepted alongside the current secret.
const NEXT_SECRET = 'd4'.repeat(32);
const rotating = createClientAddress({ CONTROL_PROXY_SECRET: NEXT_SECRET, CONTROL_PROXY_SECRET_PREVIOUS: SECRET });

void test('during rotation both the current and the previous secret vouch for the client', () => {
  for (const secret of [NEXT_SECRET, SECRET]) {
    assert.equal(rotating(cloudRequest('10.20.0.1', { 'x-control-proxy-secret': secret, 'x-control-client-ip': '203.0.113.9' })), '203.0.113.9');
  }
  assert.equal(rotating(cloudRequest('10.20.0.1', { 'x-control-proxy-secret': 'e5'.repeat(32), 'x-control-client-ip': '9.9.9.9' })), '10.20.0.1');
});

void test('the previous secret is validated like the current one and needs a current secret', () => {
  assert.throws(() => readProxySecret({ CONTROL_PROXY_SECRET: NEXT_SECRET, CONTROL_PROXY_SECRET_PREVIOUS: 'do-not-echo-prev' }),
    (error: Error) => /CONTROL_PROXY_SECRET_PREVIOUS/.test(error.message) && !error.message.includes('do-not-echo-prev'));
  assert.throws(() => readProxySecret({ CONTROL_PROXY_SECRET_PREVIOUS: SECRET }), /CONTROL_PROXY_SECRET_PREVIOUS/);
  assert.equal(readProxySecret({ CONTROL_PROXY_SECRET: NEXT_SECRET, CONTROL_PROXY_SECRET_PREVIOUS: '' }), NEXT_SECRET);
});
