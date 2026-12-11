import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';

import { createClientAddress, parseTrustedProxies } from './client-address.js';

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
